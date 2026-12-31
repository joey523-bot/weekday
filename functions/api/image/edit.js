import { requireSession } from "../../_utils/auth.js";
import { json } from "../../_utils/http.js";

const PRIVATE = { "Cache-Control": "no-store, private, max-age=0", Pragma: "no-cache" };
const reply = (data, status = 200) => json(data, { status, headers: PRIVATE });
const error = (message, status = 400) => reply({ error: message }, status);
const MB = 1024 * 1024;

function allowed(env, phone) {
  const raw = String(env.IMAGE_EDIT_ALLOWED_PHONES || env.WATERMARK_ALLOWED_PHONES || "").trim();
  return !raw || raw.split(/[,\s]+/).some((item) => item.replace(/\D/g, "") === String(phone).replace(/\D/g, ""));
}

function provider(env) {
  const configured = String(env.IMAGE_EDIT_PROVIDER || env.WATERMARK_PROVIDER || "dashscope")
    .trim()
    .toLowerCase();
  const key = env.DASHSCOPE_API_KEY?.trim();
  if (!key || configured !== "dashscope") return null;
  return {
    id: "dashscope",
    key,
    base: (env.DASHSCOPE_BASE_URL || "https://dashscope.aliyuncs.com").replace(/\/+$/, ""),
    vl: env.DASHSCOPE_VL_MODEL || "qwen3-vl-plus",
  };
}

export async function onRequestGet(context) {
  const auth = await requireSession(context);
  if (auth.response) return auth.response;
  const ok = allowed(context.env, auth.session.phone);
  const p = ok ? provider(context.env) : null;
  return reply({ allowed: ok, configured: !!p, stateless: true, provider: p?.id || "", detect: !!p?.vl });
}

function base64(bytes) {
  if (bytes.toBase64) return bytes.toBase64();
  let binary = "";
  for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(binary);
}
async function dataUrl(file) {
  return "data:" + file.type + ";base64," + base64(new Uint8Array(await file.arrayBuffer()));
}

async function api(p, path, signal, payload, asyncTask = false) {
  const headers = { Authorization: "Bearer " + p.key, "Content-Type": "application/json" };
  if (asyncTask) headers["X-DashScope-Async"] = "enable";
  const response = await fetch(p.base + path, {
    method: payload ? "POST" : "GET",
    headers,
    signal,
    redirect: "manual",
    body: payload && JSON.stringify(payload),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data || data.code || data.output?.task_status === "FAILED") {
    const code = String(data?.output?.code || data?.code || "");
    const reason = String(data?.output?.message || data?.message || "");
    throw Object.assign(Error(), { status: response.status, code, reason });
  }
  return data;
}

// Bind the opaque task ID to the requesting account without storing photos or jobs in D1.
async function ticket(p, user, id, expires) {
  const encode = (s) => new TextEncoder().encode(s);
  const key = await crypto.subtle.importKey("raw", encode(p.key), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const sig = await crypto.subtle.sign("HMAC", key, encode(JSON.stringify(["studio", user, id, expires])));
  return [id, expires, base64(new Uint8Array(sig))].join(".");
}

async function poll(p, user, token, signal) {
  const [id, expires] = token.split(".");
  if (
    !/^[a-zA-Z0-9_-]{1,128}$/.test(id) ||
    !/^\d{13}$/.test(expires) ||
    Date.now() >= Number(expires) ||
    token !== (await ticket(p, user, id, expires))
  )
    return error("任务无效或已过期。", 403);
  const { output } = await api(p, "/api/v1/tasks/" + id, signal);
  if (["PENDING", "RUNNING"].includes(output?.task_status))
    return reply({ task: token, state: output.task_status }, 202);
  if (output?.task_status !== "SUCCEEDED") return error("任务已取消或过期，原图已保留。", 410);
  return resultImage(output, signal);
}

async function resultImage(output, signal) {
  const url = output?.choices?.[0]?.message?.content?.find((v) => v.image)?.image || output?.results?.[0]?.url;
  if (!url || new URL(url).protocol !== "https:") return error("百炼没有返回有效图片。", 502);
  // Never forward the API key to the object store.
  const out = await fetch(url, { signal, redirect: "manual" });
  const mime = out.headers.get("content-type")?.split(";")[0];
  if (
    !out.ok ||
    !out.body ||
    !["image/png", "image/webp", "image/jpeg", "application/octet-stream"].includes(mime)
  )
    return error("处理完成，但下载图片失败。", 502);
  return new Response(out.body, {
    headers: { "Content-Type": mime === "application/octet-stream" ? "image/png" : mime, ...PRIVATE },
  });
}

// A failed localization must not escalate a small repair to a full photo rewrite.
async function detect(p, file, signal, target, instruction) {
  const people = target === "erase";
  const task = people
    ? "只定位要求消除的具体人物或物体，排除前景主体。消除路人时保留主角，包含需要消除的人的四肢、随身物和投影。"
    : "只定位要求移除的叠加水印、账号角标和平台标志，排除字幕、招牌与正常配文。";
  const data = await api(p, "/compatible-mode/v1/chat/completions", signal, {
    model: p.vl,
    temperature: 0,
    max_tokens: 512,
    messages: [
      {
        role: "user",
        content: [
          { type: "image_url", image_url: { url: await dataUrl(file) } },
          {
            type: "text",
            text:
              task +
              '每个目标给出紧贴边缘的框，坐标相对图片宽高归一化至0到1000。仅输出JSON {"boxes":[[左,上,右,下]]}。不确定时返回空数组。用户要求：' +
              instruction,
          },
        ],
      },
    ],
  });
  const text = data.choices?.[0]?.message?.content || "";
  const boxes = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)).boxes;
  if (!Array.isArray(boxes)) throw Error();
  return reply({
    boxes: boxes
      .filter(
        (b) =>
          Array.isArray(b) &&
          b.length === 4 &&
          b.every((v) => Number.isFinite(v) && v >= 0 && v <= 1000) &&
          b[2] > b[0] &&
          b[3] > b[1] &&
          (b[2] - b[0]) * (b[3] - b[1]) <= (people ? 550000 : 180000),
      )
      .slice(0, 8),
  });
}

function prompt(tool, instruction, local) {
  if (tool === "idphoto")
    return "提取照片中的完整证件照人物，输出带真实透明通道的透明背景 PNG（RGBA）。保留发丝、耳朵和衣领，人物内部完全不透明。保持原图画布、边缘位置和大小，不移动、不缩放、不裁切、不美化。不要绘制棋盘格或纯色底。";
  const task =
    tool === "custom"
      ? instruction
      : tool === "erase"
        ? "移除选区中的人物或物品及其投影，用周围环境自然补全空缺，保持透视和纹理连贯。具体目标：" + instruction
        : "只去掉选区内的叠加水印，补回原来的纹理，保留原配文和字幕。" + instruction;
  const area = local
    ? "图一是原图，图二是独立黑白蒙版。只编辑图一中对应白色的区域，黑色对应区域保持原样，不要画出蒙版。"
    : "";
  return area + "保持原图画幅、位置与比例，除明确要求外保留光线、色彩、人物五官和原有文字。" + task;
}

async function submit(p, user, file, mask, tool, instruction, size, signal, useAsync) {
  const content = [{ image: await dataUrl(file) }];
  if (mask) content.push({ image: await dataUrl(mask) });
  content.push({ text: prompt(tool, instruction, !!mask) });
  const { output } = await api(
    p,
    useAsync
      ? "/api/v1/services/aigc/image-generation/generation"
      : "/api/v1/services/aigc/multimodal-generation/generation",
    signal,
    {
      model: "qwen-image-2.1-pro",
      input: { messages: [{ role: "user", content }] },
      parameters: { n: 1, prompt_extend: tool === "idphoto", watermark: false, size },
    },
    useAsync,
  );
  if (!useAsync) return resultImage(output, signal);
  if (!output?.task_id) return error("百炼没有返回任务编号，请检查模型权限。", 502);
  const token = await ticket(p, user, output.task_id, String(Date.now() + 15 * 60000));
  return reply({ task: token, state: "PENDING" }, 202);
}

function diagnostic(e) {
  // No error payloads, signed URLs or provider messages in the response.
  const code = /^[a-zA-Z][a-zA-Z.0-9_]{1,64}$/.test(e.code || "") ? e.code : e.status;
  return code ? " (" + code + ")" : "";
}

function failure(e) {
  if (e.name === "TimeoutError" || e.name === "AbortError") return error("百炼请求超时，原图已保留。", 504);
  const cause = [e.code, e.reason].join(" ");
  if (/free.?tier|free.?quota/i.test(cause))
    return error("百炼免费额度已用尽或受限，请检查计费设置。" + diagnostic(e), 429);
  if (/arrear|insufficient.balance|overdue/i.test(cause) || e.status === 402)
    return error("百炼账户余额不足或欠费。" + diagnostic(e), 429);
  if (/quota|allocat|budget/i.test(cause)) return error("百炼模型配额不足，请检查用量限制。" + diagnostic(e), 429);
  if (e.status === 429) return error("百炼暂时限制了请求，请稍后再试。" + diagnostic(e), 429);
  if ([401, 403].includes(e.status) || /accessdenied|invalidapikey/i.test(e.code))
    return error("百炼密钥、地域或模型权限不可用。" + diagnostic(e), 403);
  if (/inappropriate|inspection|sensitive/i.test(e.code)) return error("图片或描述未通过内容审核。", 422);
  if (e.status === 400 || /invalidparameter|modelnotfound/i.test(e.code))
    return error("百炼未接受图片或请求参数，请检查尺寸及模型配置。" + diagnostic(e), 422);
  return error("百炼未返回可用结果，原图已保留。" + diagnostic(e), 502);
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const auth = await requireSession(context);
  if (auth.response) return auth.response;
  if (!allowed(env, auth.session.phone)) return error("该账号没有云端修图权限。", 403);
  const p = provider(env);
  if (!p) return error("暂未配置云端修图。", 503);
  if (Number(request.headers.get("content-length")) > 13 * MB) return error("图片过大。", 413);
  const form = await request.formData().catch(() => null);
  const user = auth.session.user_id;
  const signal = AbortSignal.timeout(form?.has("task") || form?.get("tool") === "detect" ? 35000 : 105000);
  if (form?.has("task")) {
    try {
      return await poll(p, user, String(form.get("task")), signal);
    } catch (e) {
      return failure(e);
    }
  }
  const file = form?.get("image"),
    mask = form?.get("mask"),
    tool = form?.get("tool");
  const instruction = String(form?.get("instruction") || "").trim();
  if (!["detect", "watermark", "erase", "custom", "idphoto"].includes(tool)) return error("不支持该云端操作。");
  if (!file?.size || !["image/png", "image/jpeg", "image/webp"].includes(file.type))
    return error("请上传有效图片。");
  if (file.size > 10 * MB || mask?.size > 2 * MB) return error("图片过大，请缩小选区。", 413);
  if ((tool === "custom" && !instruction) || instruction.length > 500)
    return error("请输入 1 至 500 字修图要求。");
  const local = !["detect", "idphoto"].includes(tool) && !(tool === "custom" && form.get("scope") === "all");
  if (local && (!mask?.size || mask.type !== "image/png")) return error("请先选择修改范围。");
  if (!local && mask) return error("操作与选区不匹配。");
  if (tool !== "detect" && form.get("provider") !== p.id) return error("服务已变更，请重新打开图片处理。", 409);
  const size = form.get("size") || undefined;
  if (size) {
    const [w, h] = String(size).split("*").map(Number);
    if (!/^\d{2,4}\*\d{2,4}$/.test(size) || w * h < 512 ** 2 || w * h > 2048 ** 2 || Math.max(w / h, h / w) > 8)
      return error("图片比例或尺寸超出支持范围。");
  }
  const target = form.get("target") || "watermark";
  if (!["watermark", "erase"].includes(target)) return error("不支持的定位目标。");
  try {
    if (tool === "detect") return await detect(p, file, signal, target, instruction);
    return await submit(
      p,
      user,
      file,
      mask,
      tool,
      instruction,
      size,
      signal,
      env.DASHSCOPE_IMAGE_ASYNC === "true",
    );
  } catch (e) {
    return failure(e);
  }
}

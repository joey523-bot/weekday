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

// Explicit selection never silently sends a photo to a different provider.
function provider(env) {
  const choices = {
    dashscope: {
      key: env.DASHSCOPE_API_KEY,
      base: env.DASHSCOPE_BASE_URL || "https://dashscope.aliyuncs.com",
      model: env.DASHSCOPE_MODEL || "qwen-image-2.0-pro",
      vl: env.DASHSCOPE_VL_MODEL || "qwen3-vl-plus",
      run: dashscope,
    },
    gemini: {
      key: env.GEMINI_API_KEY,
      base: env.GEMINI_BASE_URL || "https://generativelanguage.googleapis.com",
      model: env.GEMINI_MODEL || "gemini-2.5-flash-image",
      run: gemini,
    },
    openai: {
      key: env.OPENAI_API_KEY,
      base: "https://api.openai.com",
      model: env.OPENAI_IMAGE_MODEL || "gpt-image-2",
      run: openai,
    },
  };
  const id =
    String(env.IMAGE_EDIT_PROVIDER || env.WATERMARK_PROVIDER || "")
      .trim()
      .toLowerCase() || Object.keys(choices).find((k) => choices[k].key?.trim());
  const p = choices[id];
  return p?.key?.trim() ? { ...p, id, base: p.base.replace(/\/+$/, "") } : null;
}

export async function onRequestGet(context) {
  const auth = await requireSession(context);
  if (auth.response) return auth.response;
  const ok = allowed(context.env, auth.session.phone);
  const p = ok ? provider(context.env) : null;
  return reply({ allowed: ok, configured: !!p, stateless: true, provider: p?.id || "", detect: !!p?.vl });
}

function base64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(binary);
}
async function dataUrl(file) {
  return "data:" + file.type + ";base64," + base64(new Uint8Array(await file.arrayBuffer()));
}

async function post(p, path, payload, signal) {
  const headers = {};
  let body = payload;
  if (!(body instanceof FormData)) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(payload);
  }
  if (p.id === "gemini") headers["x-goog-api-key"] = p.key;
  else headers.Authorization = "Bearer " + p.key;
  const response = await fetch(p.base + path, { method: "POST", headers, body, signal });
  if (!response.ok) throw Object.assign(Error(), { status: response.status });
  return response.json();
}

function image(body, mime = "image/png") {
  if (!body || !["image/png", "image/jpeg", "image/webp"].includes(mime)) throw Error();
  return new Response(body, { headers: { "Content-Type": mime, ...PRIVATE } });
}
function inline(data, mime) {
  if (!data || data.length > 24 * MB) throw Error();
  const s = atob(data),
    bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  return image(bytes, mime);
}

// Only locate candidate boxes. The user sees and can correct them before any edit.
async function detect(p, file, signal) {
  const data = await post(
    p,
    "/compatible-mode/v1/chat/completions",
    {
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
              text: '仅定位叠加的平台水印、账号角标、平台logo，排除原图配文、字幕、正文和正常招牌。仅返回 JSON {"boxes":[[左,上,右,下]]}，坐标相对图片宽高归一化到0至1000，紧贴水印边缘，不确定时返回空数组。',
            },
          ],
        },
      ],
    },
    signal,
  );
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
          (b[2] - b[0]) * (b[3] - b[1]) <= 180000,
      )
      .slice(0, 8),
  });
}

export function buildFinalEditPrompt({ tool, instruction, local, native }) {
  const task =
    tool === "custom"
      ? instruction
      : tool === "erase"
        ? "移除选区中的指定人物或物品，用周围环境自然补全空缺。"
        : "只去掉选区内的叠加水印，延续周围纹理并保留原配文和字幕。";
  const area = local
    ? native
      ? "仅修改蒙版透明区域。"
      : "图一是原图，图二仅为位置蒙版。只编辑图一中对应白色的区域，黑色对应区域保持原样，不要画出蒙版。"
    : "";
  return (
    area + "按原图比例和原有位置输出一张图片，除明确要求外保留曝光、色彩、人物五官和原有文字。用户要求：" + task
  );
}

async function dashscope(p, { file, mask, prompt, signal }) {
  const content = [{ image: await dataUrl(file) }];
  if (mask) content.push({ image: await dataUrl(mask) });
  content.push({ text: prompt });
  const data = await post(
    p,
    "/api/v1/services/aigc/multimodal-generation/generation",
    {
      model: p.model,
      input: { messages: [{ role: "user", content }] },
      parameters: { n: 1, prompt_extend: false, watermark: false },
    },
    signal,
  );
  const url = data.output?.choices?.[0]?.message?.content?.find((v) => v.image)?.image;
  if (!url) throw Error();
  if (url.startsWith("data:image/")) return inline(url.split(",")[1], url.slice(5, url.indexOf(";")));
  if (new URL(url).protocol !== "https:") throw Error();
  const out = await fetch(url, { signal, redirect: "error" });
  if (!out.ok) throw Error();
  return image(out.body, (out.headers.get("content-type") || "image/png").split(";")[0]);
}

async function gemini(p, { file, mask, prompt, signal }) {
  const parts = [];
  for (const f of [file, mask].filter(Boolean))
    parts.push({ inline_data: { mime_type: f.type, data: (await dataUrl(f)).split(",")[1] } });
  parts.push({ text: prompt });
  const data = await post(
    p,
    "/v1beta/models/" + encodeURIComponent(p.model) + ":generateContent",
    {
      contents: [{ parts }],
      generationConfig: { responseModalities: ["IMAGE"] },
    },
    signal,
  );
  const part = data.candidates?.[0]?.content?.parts?.find((v) => v.inlineData || v.inline_data);
  const value = part?.inlineData || part?.inline_data;
  return inline(value?.data, value?.mimeType || value?.mime_type);
}

async function openai(p, { file, mask, prompt, signal }) {
  const form = new FormData();
  form.set("model", p.model);
  form.set("image", file, "input.png");
  if (mask) form.set("mask", mask, "mask.png");
  form.set("prompt", prompt);
  form.set("output_format", "png");
  const data = await post(p, "/v1/images/edits", form, signal);
  return inline(data.data?.[0]?.b64_json);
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
  const file = form?.get("image"),
    mask = form?.get("mask"),
    tool = form?.get("tool");
  const instruction = String(form?.get("instruction") || "").trim();
  if (!["detect", "watermark", "erase", "custom"].includes(tool)) return error("不支持该云端操作。");
  if (!file?.size || !["image/png", "image/jpeg", "image/webp"].includes(file.type))
    return error("请上传有效图片。");
  if (file.size > 10 * MB || mask?.size > 2 * MB) return error("图片过大，请缩小选区。", 413);
  if (tool === "custom" && (!instruction || instruction.length > 500)) return error("请输入 1 至 500 字修图要求。");
  if (tool === "detect" && !p.vl) return error("当前服务不支持自动定位，请手动框选。");
  const local = tool !== "detect" && !(tool === "custom" && form.get("scope") === "all");
  if (local && (!mask?.size || mask.type !== "image/png")) return error("请先选择修改范围。");
  if (!local && mask) return error("操作与选区不匹配。");
  if (tool !== "detect" && form.get("provider") !== p.id) return error("服务已变更，请重新打开图片处理。", 409);
  const ctrl = new AbortController(),
    abort = () => ctrl.abort();
  const timer = setTimeout(abort, tool === "detect" ? 25000 : 110000);
  request.signal?.addEventListener("abort", abort, { once: true });
  try {
    if (tool === "detect") return await detect(p, file, ctrl.signal);
    const prompt = buildFinalEditPrompt({ tool, instruction, local, native: p.id === "openai" });
    return await p.run(p, { file, mask, prompt, signal: ctrl.signal });
  } catch (e) {
    if (ctrl.signal.aborted) return error("云端处理超时，请稍后重试。", 504);
    if (e.status === 429) return error("云端请求频繁或额度不足。", 429);
    if ([401, 403].includes(e.status)) return error("云端密钥或模型权限不可用。", 502);
    return error("云端未返回有效结果，原图未修改。请调整选区或重试。", 502);
  } finally {
    clearTimeout(timer);
    request.signal?.removeEventListener("abort", abort);
  }
}

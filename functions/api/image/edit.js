import { requireSession } from "../../_utils/auth.js";
import { badRequest, json } from "../../_utils/http.js";

const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_GUIDE_BYTES = 6 * 1024 * 1024;
const DEFAULT_DASHSCOPE_BASE = "https://dashscope.aliyuncs.com";
const DEFAULT_DASHSCOPE_MODEL = "qwen-image-2.0-pro";
const DEFAULT_DASHSCOPE_VL_MODEL = "qwen3-vl-plus";
const DEFAULT_GEMINI_BASE = "https://generativelanguage.googleapis.com";
const DEFAULT_GEMINI_MODEL = "gemini-2.5-flash-image";

const ALLOWED_TOOLS = new Set(["watermark", "erase", "idphoto", "custom"]);
const IDPHOTO_BG_MAP = {
  keep: "",
  blue: "标准证件照纯蓝底（清爽均匀的亮蓝色背景，参考 #00A0E9）",
  white: "标准证件照纯白底（干净均匀的纯白色背景）",
  red: "标准证件照纯红底（端庄均匀的正红色背景，参考 #D92626）"
};

const PRIVATE_NO_STORE = {
  "Cache-Control": "no-store, private, max-age=0",
  "Pragma": "no-cache"
};

function isAllowedUser(env, phone) {
  const raw = String(env?.IMAGE_EDIT_ALLOWED_PHONES || env?.WATERMARK_ALLOWED_PHONES || "").trim();
  if (!raw) return true;
  const allowlist = raw
    .split(/[,\s]+/)
    .map((entry) => entry.replace(/[^0-9]/g, ""))
    .filter(Boolean);
  if (!allowlist.length) return true;
  return allowlist.includes(String(phone || "").replace(/[^0-9]/g, ""));
}

function resolveProvider(env) {
  const explicit = String(env?.IMAGE_EDIT_PROVIDER || env?.WATERMARK_PROVIDER || "").trim().toLowerCase();
  const dashscopeKey = String(env?.DASHSCOPE_API_KEY || "").trim();
  const geminiKey = String(env?.GEMINI_API_KEY || "").trim();

  const makeDashscope = () => ({
    provider: "dashscope",
    apiKey: dashscopeKey,
    model: String(env?.DASHSCOPE_MODEL || DEFAULT_DASHSCOPE_MODEL).trim() || DEFAULT_DASHSCOPE_MODEL,
    vlModel: String(env?.DASHSCOPE_VL_MODEL || DEFAULT_DASHSCOPE_VL_MODEL).trim() || DEFAULT_DASHSCOPE_VL_MODEL,
    baseUrl: String(env?.DASHSCOPE_BASE_URL || DEFAULT_DASHSCOPE_BASE).trim().replace(/\/+$/, "")
  });

  const makeGemini = () => ({
    provider: "gemini",
    apiKey: geminiKey,
    model: String(env?.GEMINI_MODEL || DEFAULT_GEMINI_MODEL).trim() || DEFAULT_GEMINI_MODEL,
    baseUrl: String(env?.GEMINI_BASE_URL || DEFAULT_GEMINI_BASE).trim().replace(/\/+$/, "")
  });

  if (explicit === "dashscope" && dashscopeKey) return makeDashscope();
  if (explicit === "gemini" && geminiKey) return makeGemini();
  if (dashscopeKey) return makeDashscope();
  if (geminiKey) return makeGemini();
  return null;
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToUint8Array(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function sanitizePins(rawPins) {
  if (!rawPins) return [];
  let list = rawPins;
  if (typeof rawPins === "string") {
    try {
      list = JSON.parse(rawPins);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  return list
    .slice(0, 8)
    .map((p) => ({
      x: Math.max(0, Math.min(1, Number(p?.x))),
      y: Math.max(0, Math.min(1, Number(p?.y)))
    }))
    .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
}

function describePinPositions(pins) {
  return pins
    .map((p, idx) => {
      const h = p.x < 0.35 ? "偏左" : p.x > 0.65 ? "偏右" : "中间";
      const v = p.y < 0.35 ? "偏上" : p.y > 0.65 ? "偏下" : "中部";
      return `标记${idx + 1}（画面${h}${v}，坐标约 x=${Math.round(p.x * 100)}%, y=${Math.round(p.y * 100)}%）`;
    })
    .join("；");
}

function buildVLAnalysisPrompt({ tool, instruction, bgColor, pins, hasGuide }) {
  if (tool === "watermark") {
    return '仔细观察这张图片，区分两类元素：1）需要去除的平台水印（如抖音音符图标、抖音号、小红书号、微博角标、快手、B站、知乎、@账号、时间戳、平台logo等）；2）原图本身必须完整保留的配文/字幕/正文字样。只输出严格JSON，不要markdown代码块：{"watermarks":["精确写出水印位置与文字"],"keep_texts":["逐字精确列出原图里必须保留的每一行配文/字幕，如果水印遮挡了部分笔画请结合语境补全完整原句"]}';
  }

  if (tool === "erase") {
    if (hasGuide && pins.length > 0) {
      return `图中带有带数字的红色圆点标记（${describePinPositions(pins)}），这些红点标出了用户想要【完全消除/P掉】的人物或杂物。${instruction ? `用户补充说明：“${instruction}”。` : ""}请仔细识别：1）每个红点具体落在了哪个人物或物体上（写清位置、衣着、特征、是否包含阴影/随身物品）；2）画面中未被红点标记、必须完整保留的人物或主体（写清位置与外观）。只输出严格JSON，不要markdown代码块：{"targets":["精确描述要彻底消除的对象"],"keep":["精确描述必须原样保留的主体"],"keep_texts":["如有需要保留的原图文字则列出，否则空数组"]}`;
    }
    if (instruction) {
      return `用户想在这张照片中消除指定的人物或杂物，用户描述：“${instruction}”。请精准识别要消除的目标特征与位置，以及必须完整保留的主体人物/物体。只输出严格JSON，不要markdown代码块：{"targets":["精确描述要彻底消除的对象"],"keep":["精确描述必须原样保留的主体"],"keep_texts":["如有需要保留的原图文字则列出，否则空数组"]}`;
    }
    return '用户想自动消除这张照片里的背景路人或多余杂物，只保留核心主体。请判断画面中的核心主体（必须完整保留）和背景/边缘明显多余的路人或杂物（需要消除）。只输出严格JSON，不要markdown代码块：{"targets":["精确描述要消除的背景路人或杂物"],"keep":["精确描述核心主体"],"keep_texts":[]}';
  }

  if (tool === "idphoto") {
    const pinNote =
      hasGuide && pins.length > 0
        ? `图中红色圆点标出了用户希望修掉的小瑕疵位置（${describePinPositions(pins)}）。`
        : "";
    return `这是一张人像/证件照。${pinNote}${instruction ? `用户说明：“${instruction}”。` : ""}${bgColor && bgColor !== "keep" ? `用户希望将背景换为${IDPHOTO_BG_MAP[bgColor]}。` : ""}请精准描述需要微修的局部小瑕疵（如耳垂红印、痘印、杂毛、污渍等，不要编造不存在的瑕疵）。只输出严格JSON，不要markdown代码块：{"blemishes":["精确描述红点处或画面中需要自然修掉的局部小瑕疵"],"keep":["人像五官、脸型、神态、发型、服装等保持不变"]}`;
  }

  // custom
  return `用户希望按以下要求编辑这张照片：“${instruction}”。请结合图片内容，写出清晰具体的中文修图说明，明确指出要改什么、哪些主体/人脸/原有文字必须保持完全不变。只输出严格JSON，不要markdown代码块：{"edit_plan":"一句清晰精准的中文修图指令","keep_texts":["如果原图有应保留的文字则逐字列出，否则空数组"]}`;
}

async function analyzeWithVL({ apiKey, vlModel, baseUrl, mimeType, base64, prompt }) {
  try {
    const endpoint = `${baseUrl}/compatible-mode/v1/chat/completions`;
    const resp = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model: vlModel,
        temperature: 0.1,
        messages: [
          {
            role: "user",
            content: [
              { type: "image_url", image_url: { url: `data:${mimeType};base64,${base64}` } },
              { type: "text", text: prompt }
            ]
          }
        ]
      })
    });
    if (!resp.ok) return null;
    const data = await resp.json().catch(() => null);
    const raw = String(data?.choices?.[0]?.message?.content || "")
      .trim()
      .replace(/^```json\s*/i, "")
      .replace(/^```\s*/i, "")
      .replace(/```$/i, "")
      .trim();
    if (!raw) return null;
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    return JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
}

function toStringList(value) {
  return Array.isArray(value) ? value.map((v) => String(v || "").trim()).filter(Boolean) : [];
}

export function buildFinalEditPrompt({ tool, instruction, bgColor, pins, analysis }) {
  if (tool === "watermark") {
    const watermarks = toStringList(analysis?.watermarks);
    const keepTexts = toStringList(analysis?.keep_texts);
    if (!watermarks.length && !keepTexts.length) {
      return "仅去除图片中的平台水印、音符图标、抖音号、小红书号、微博角标、@账号ID等叠加水印。务必完整保留原图中的所有表情包配文、字幕和原有文字，如水印遮挡了原文字请自然补全笔画并保持原字体一致，自然修复被遮挡的背景，其余画面、构图和色调保持完全不变。";
    }
    const wmDesc = watermarks.length ? watermarks.join("、") : "所有平台水印、角标、图标和账号文字";
    let prompt = `仅精准去除图片中的以下水印：${wmDesc}。`;
    if (keepTexts.length) {
      prompt += `必须完整、逐字准确保留原图中的所有配文/字幕，绝对不要改动、删减或写错任何一个字，原图必须保留的全部文字依次为：${keepTexts
        .map((t) => `“${t}”`)
        .join("、")}。若水印遮挡了上述文字的部分笔画，请按原字体、字号、颜色与位置完整补全。`;
    }
    prompt += "自然修复被水印遮挡的背景，其余画面、人物、动物、色彩、边框和构图保持完全不变。";
    return prompt;
  }

  if (tool === "erase") {
    const targets = toStringList(analysis?.targets);
    const keep = toStringList(analysis?.keep);
    const keepTexts = toStringList(analysis?.keep_texts);

    let prompt = "";
    if (targets.length) {
      prompt += `请彻底消除并移走图片中的以下对象（包括其肢体、随身物品和地面/墙面投影）：${targets.join("、")}。`;
    } else if (instruction) {
      prompt += `请按照要求彻底消除图片中的指定人物或杂物（包括其投影）：${instruction}。`;
    } else if (pins.length) {
      prompt += `请彻底消除位于${describePinPositions(pins)}的人物或杂物（包括其投影）。`;
    } else {
      prompt += "请自动消除图片背景和边缘多余的路人与杂物，只保留核心主体。";
    }

    if (keep.length) {
      prompt += `务必完整保留以下主体，不得改动其五官、表情、姿势、服装与比例：${keep.join("、")}。`;
    } else {
      prompt += "其余未被消除的人物五官、表情、姿势、服装与画面比例必须保持完全不变。";
    }
    if (keepTexts.length) {
      prompt += `原图文字保持不变：${keepTexts.map((t) => `“${t}”`).join("、")}。`;
    }
    prompt += "被消除区域请根据周围真实环境、光影、透视与纹理自然无缝补全背景，不要出现模糊色块、伪影或多余物体，不要添加任何文字或红点标记。";
    return prompt;
  }

  if (tool === "idphoto") {
    const blemishes = toStringList(analysis?.blemishes);
    const tasks = [];
    if (bgColor && bgColor !== "keep" && IDPHOTO_BG_MAP[bgColor]) {
      tasks.push(
        `将人物背后的背景干净均匀地替换为${IDPHOTO_BG_MAP[bgColor]}，发丝边缘、耳廓与衣领抠图自然干净，无白边、无色溢`
      );
    }
    if (blemishes.length) {
      tasks.push(`仅自然修掉以下局部小瑕疵并恢复周围真实肤色与平滑轮廓：${blemishes.join("、")}`);
    } else if (instruction) {
      tasks.push(`自然完成以下微调：${instruction}`);
    } else if (pins.length) {
      tasks.push(`仅自然修掉位于${describePinPositions(pins)}的小瑕疵、红印或污渍，恢复周围自然肤色`);
    } else if (!tasks.length) {
      tasks.push("轻微自然清理面部与耳部明显的红点、痘印或杂物污渍，保持真实皮肤质感");
    }

    return `这是一张正式证件照精修任务：${tasks.join("；")}。严格要求：绝对不要改变人物的五官、脸型、眼神、眉毛、鼻子、嘴巴、发型、服装、构图比例和整体光线，确保与本人完全一致，不要过度磨皮或塑料感，不要添加任何红点或标记。`;
  }

  // custom
  const plan = String(analysis?.edit_plan || "").trim();
  const keepTexts = toStringList(analysis?.keep_texts);
  let prompt = plan
    ? `请按以下修图方案精准编辑这张照片：${plan}。`
    : `请按用户的修图要求自然编辑这张照片：${instruction}。`;
  if (keepTexts.length) {
    prompt += `除非用户明确要求修改文字，否则保持原图文字不变：${keepTexts.map((t) => `“${t}”`).join("、")}。`;
  }
  prompt += "保持人物身份、五官神态与未提及区域的自然真实，画面过渡自然无明显修图痕迹。";
  return prompt;
}

async function runDashscopeEdit({ apiKey, model, baseUrl, mimeType, base64, prompt }) {
  const endpoint = `${baseUrl}/api/v1/services/aigc/multimodal-generation/generation`;

  let upstreamResp;
  let upstreamData;
  try {
    upstreamResp = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model,
        input: {
          messages: [
            {
              role: "user",
              content: [
                { image: `data:${mimeType};base64,${base64}` },
                { text: prompt }
              ]
            }
          ]
        },
        parameters: {
          n: 1,
          prompt_extend: false,
          watermark: false
        }
      })
    });
    upstreamData = await upstreamResp.json().catch(() => null);
  } catch {
    return json(
      { error: "图片处理服务暂时不可用，请稍后重试。" },
      { status: 502, headers: PRIVATE_NO_STORE }
    );
  }

  if (!upstreamResp.ok) {
    const upstreamMsg = upstreamData?.message || upstreamData?.code || `上游返回 ${upstreamResp.status}`;
    const status = upstreamResp.status === 429 ? 429 : 502;
    return json(
      { error: status === 429 ? "当前请求较多，请稍后再试。" : `处理失败：${upstreamMsg}` },
      { status, headers: PRIVATE_NO_STORE }
    );
  }

  const content = upstreamData?.output?.choices?.[0]?.message?.content || [];
  const imageItem = content.find((item) => typeof item?.image === "string" && item.image.length > 0);
  if (!imageItem) {
    return json(
      { error: "未获取到处理后的图片，请换一张图或稍后重试。" },
      { status: 502, headers: PRIVATE_NO_STORE }
    );
  }

  const imageVal = imageItem.image;
  if (imageVal.startsWith("data:image/")) {
    const commaIdx = imageVal.indexOf(",");
    const header = imageVal.slice(5, commaIdx);
    const outMime = header.split(";")[0] || "image/png";
    const outBytes = base64ToUint8Array(imageVal.slice(commaIdx + 1));
    return new Response(outBytes, {
      status: 200,
      headers: { "Content-Type": outMime, ...PRIVATE_NO_STORE }
    });
  }

  let parsedImageUrl;
  try {
    parsedImageUrl = new URL(imageVal);
  } catch {
    return json({ error: "返回的图片地址无效，请重试。" }, { status: 502, headers: PRIVATE_NO_STORE });
  }
  if (parsedImageUrl.protocol !== "https:") {
    return json({ error: "返回的图片地址协议不受支持。" }, { status: 502, headers: PRIVATE_NO_STORE });
  }

  let imgResp;
  try {
    imgResp = await fetch(parsedImageUrl.toString());
  } catch {
    return json({ error: "下载处理结果失败，请稍后重试。" }, { status: 502, headers: PRIVATE_NO_STORE });
  }
  if (!imgResp.ok) {
    return json({ error: "获取处理结果失败，请稍后重试。" }, { status: 502, headers: PRIVATE_NO_STORE });
  }

  const outBytes = await imgResp.arrayBuffer();
  const outMime = String(imgResp.headers.get("Content-Type") || "image/png").split(";")[0].trim();
  return new Response(outBytes, {
    status: 200,
    headers: { "Content-Type": outMime.startsWith("image/") ? outMime : "image/png", ...PRIVATE_NO_STORE }
  });
}

async function runGeminiEdit({ apiKey, model, baseUrl, mimeType, base64, prompt }) {
  const endpoint = `${baseUrl}/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  let upstreamResp;
  let upstreamData;
  try {
    upstreamResp = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              { text: prompt },
              {
                inline_data: {
                  mime_type: mimeType,
                  data: base64
                }
              }
            ]
          }
        ],
        generationConfig: {
          responseModalities: ["IMAGE"]
        }
      })
    });
    upstreamData = await upstreamResp.json().catch(() => null);
  } catch {
    return json(
      { error: "图片处理服务暂时不可用，请稍后重试。" },
      { status: 502, headers: PRIVATE_NO_STORE }
    );
  }

  if (!upstreamResp.ok) {
    const upstreamMsg = upstreamData?.error?.message || `上游返回 ${upstreamResp.status}`;
    const status = upstreamResp.status === 429 ? 429 : 502;
    return json(
      { error: status === 429 ? "当前请求较多，请稍后再试。" : `处理失败：${upstreamMsg}` },
      { status, headers: PRIVATE_NO_STORE }
    );
  }

  const parts = upstreamData?.candidates?.[0]?.content?.parts || [];
  const imagePart = parts.find((part) => part?.inlineData || part?.inline_data);
  if (!imagePart) {
    return json(
      { error: "未获取到处理后的图片，请换一张图或稍后重试。" },
      { status: 502, headers: PRIVATE_NO_STORE }
    );
  }

  const inline = imagePart.inlineData || imagePart.inline_data;
  const outMime = inline.mimeType || inline.mime_type || "image/png";
  const outBytes = base64ToUint8Array(inline.data);

  return new Response(outBytes, {
    status: 200,
    headers: { "Content-Type": outMime, ...PRIVATE_NO_STORE }
  });
}

export async function onRequestGet(context) {
  const auth = await requireSession(context);
  if (auth.response) return auth.response;

  const allowed = isAllowedUser(context.env, auth.session.phone);
  const resolved = resolveProvider(context.env);
  return json(
    {
      configured: Boolean(resolved),
      allowed,
      stateless: true,
      provider: resolved?.provider || ""
    },
    { headers: PRIVATE_NO_STORE }
  );
}

export async function onRequestPost(context) {
  // 复用多用户会话鉴权；全程纯内存处理，不写入 D1/R2/缓存，不留存任何图片或提示词记录。
  const auth = await requireSession(context);
  if (auth.response) return auth.response;

  if (!isAllowedUser(context.env, auth.session.phone)) {
    return json(
      { error: "当前账号暂未开启图片处理权限。" },
      { status: 403, headers: PRIVATE_NO_STORE }
    );
  }

  const resolved = resolveProvider(context.env);
  if (!resolved) {
    return json(
      { error: "图片处理服务暂未开启，请稍后再试。" },
      { status: 503, headers: PRIVATE_NO_STORE }
    );
  }

  const url = new URL(context.request.url);
  let tool = String(url.searchParams.get("tool") || "watermark").trim().toLowerCase();
  let instruction = String(url.searchParams.get("instruction") || "").trim().slice(0, 300);
  let bgColor = String(url.searchParams.get("bgColor") || "keep").trim().toLowerCase();
  let pins = [];

  let imageBytes = null;
  let mimeType = String(context.request.headers.get("Content-Type") || "image/jpeg")
    .split(";")[0]
    .trim()
    .toLowerCase();
  let guideBytes = null;
  let guideMime = "image/jpeg";

  try {
    if (mimeType === "multipart/form-data") {
      const form = await context.request.formData();
      const file = form.get("image") || form.get("file");
      if (!file || typeof file === "string") {
        return badRequest("请上传图片文件");
      }
      imageBytes = await file.arrayBuffer();
      mimeType = String(file.type || "image/jpeg").toLowerCase();

      const guide = form.get("guide");
      if (guide && typeof guide !== "string") {
        guideBytes = await guide.arrayBuffer();
        guideMime = String(guide.type || "image/jpeg").toLowerCase();
      }
      if (form.get("tool")) tool = String(form.get("tool")).trim().toLowerCase();
      if (form.get("instruction")) instruction = String(form.get("instruction")).trim().slice(0, 300);
      if (form.get("bgColor")) bgColor = String(form.get("bgColor")).trim().toLowerCase();
      if (form.get("pins")) pins = sanitizePins(form.get("pins"));
    } else {
      imageBytes = await context.request.arrayBuffer();
      if (!mimeType.startsWith("image/")) mimeType = "image/jpeg";
    }
  } catch {
    return badRequest("无法读取上传的图片内容");
  }

  if (!ALLOWED_TOOLS.has(tool)) {
    return badRequest("不支持的处理类型");
  }
  if (!Object.hasOwn(IDPHOTO_BG_MAP, bgColor)) {
    bgColor = "keep";
  }
  if (tool === "custom" && !instruction) {
    return badRequest("请输入你想修改的内容");
  }
  if (!imageBytes || imageBytes.byteLength === 0) {
    return badRequest("上传的图片为空");
  }
  if (imageBytes.byteLength > MAX_IMAGE_BYTES) {
    return badRequest("图片体积超过 10MB，请换一张再试", 413);
  }
  if (guideBytes && guideBytes.byteLength > MAX_GUIDE_BYTES) {
    guideBytes = null;
  }
  if (!["image/jpeg", "image/png", "image/webp"].includes(mimeType)) {
    mimeType = "image/jpeg";
  }
  if (!["image/jpeg", "image/png", "image/webp"].includes(guideMime)) {
    guideMime = "image/jpeg";
  }

  const cleanBase64 = arrayBufferToBase64(imageBytes);
  const guideBase64 = guideBytes && guideBytes.byteLength > 0 ? arrayBufferToBase64(guideBytes) : null;

  let analysis = null;
  if (resolved.provider === "dashscope") {
    // Stage 1: Use Qwen3-VL on the guide image (with red pins when present) or clean image
    // so Stage 2 receives the 100% CLEAN original image + hyper-specific Chinese prompt!
    const vlBase64 = guideBase64 || cleanBase64;
    const vlMime = guideBase64 ? guideMime : mimeType;
    const vlPrompt = buildVLAnalysisPrompt({
      tool,
      instruction,
      bgColor,
      pins,
      hasGuide: Boolean(guideBase64)
    });
    analysis = await analyzeWithVL({
      apiKey: resolved.apiKey,
      vlModel: resolved.vlModel,
      baseUrl: resolved.baseUrl,
      mimeType: vlMime,
      base64: vlBase64,
      prompt: vlPrompt
    });
  }

  const finalPrompt = buildFinalEditPrompt({
    tool,
    instruction,
    bgColor,
    pins,
    analysis
  });

  if (resolved.provider === "dashscope") {
    return runDashscopeEdit({
      apiKey: resolved.apiKey,
      model: resolved.model,
      baseUrl: resolved.baseUrl,
      mimeType,
      base64: cleanBase64,
      prompt: finalPrompt
    });
  }
  return runGeminiEdit({
    apiKey: resolved.apiKey,
    model: resolved.model,
    baseUrl: resolved.baseUrl,
    mimeType,
    base64: cleanBase64,
    prompt: finalPrompt
  });
}

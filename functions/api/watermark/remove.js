import { requireSession } from "../../_utils/auth.js";
import { badRequest, json } from "../../_utils/http.js";

const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB
const DEFAULT_DASHSCOPE_BASE = "https://dashscope.aliyuncs.com";
const DEFAULT_DASHSCOPE_MODEL = "qwen-image-2.0-pro";
const DEFAULT_DASHSCOPE_VL_MODEL = "qwen3-vl-plus";
const DEFAULT_GEMINI_BASE = "https://generativelanguage.googleapis.com";
const DEFAULT_GEMINI_MODEL = "gemini-2.5-flash-image";

const GEMINI_PROMPTS = {
  meme:
    "Remove ONLY platform watermarks, logos, Douyin/TikTok/Xiaohongshu/Weibo icons, account IDs (e.g. 抖音号, 小红书号, @username), and overlay watermarks from this image. KEEP ALL original meme captions, subtitles, and intentional Chinese/English text completely intact, crisp, and accurately reconstructed where the watermark overlapped them. Seamlessly restore the background behind the removed watermark and keep the exact framing, colors, and style unchanged.",
  corner:
    "Cleanly remove all corner or edge watermarks, platform logos, timestamps, and user IDs from this photo. Seamlessly reconstruct the natural background behind the removed watermarks while keeping every other part of the image completely unchanged.",
  all:
    "Cleanly remove all watermarks, logos, captions, and overlaid text from this image, seamlessly reconstructing the original clean photo background behind them without changing the subject, framing, or colors."
};

const DASHSCOPE_FALLBACK_PROMPTS = {
  meme:
    "仅去除图片中的平台水印、音符图标、抖音号、小红书号、微博角标、@账号ID等叠加水印。务必完整保留原图中的所有表情包配文、字幕和原有文字，如水印遮挡了原文字请自然补全笔画并保持原字体一致，自然修复被遮挡的背景，其余画面、构图和色调保持完全不变。",
  corner:
    "干净去除图片角落或边缘的平台水印、角标、时间戳和账号文字，自然修复被遮挡处的背景纹理，图片主体、人物、色彩、文字内容和构图保持完全不变。",
  all:
    "干净去除图片中的所有水印、平台图标、字幕和叠加文字，自然无缝还原干净的原始画面背景，保持主体内容、构图与色调不变。"
};

const VL_ANALYSIS_PROMPT =
  '仔细观察这张图片，区分两类元素：1）需要去除的平台水印（如抖音音符图标、抖音号、小红书号、微博角标、快手、B站、知乎、@账号、时间戳、平台logo等）；2）原图本身必须完整保留的配文/字幕/正文字样。只输出严格JSON，不要markdown代码块：{"watermarks":["精确写出水印位置与文字"],"keep_texts":["逐字精确列出原图里必须保留的每一行配文/字幕，如果水印遮挡了部分笔画请结合语境补全完整原句"]}';

const PRIVATE_NO_STORE = {
  "Cache-Control": "no-store, private, max-age=0",
  "Pragma": "no-cache"
};

function isAllowedUser(env, phone) {
  const raw = String(env?.WATERMARK_ALLOWED_PHONES || "").trim();
  if (!raw) return true;
  const allowlist = raw
    .split(/[,\s]+/)
    .map((entry) => entry.replace(/[^0-9]/g, ""))
    .filter(Boolean);
  if (!allowlist.length) return true;
  return allowlist.includes(String(phone || "").replace(/[^0-9]/g, ""));
}

function resolveProvider(env) {
  const explicit = String(env?.WATERMARK_PROVIDER || "").trim().toLowerCase();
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

async function analyzeWatermarkWithVL({ apiKey, vlModel, baseUrl, mimeType, base64 }) {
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
              { type: "text", text: VL_ANALYSIS_PROMPT }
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
    const parsed = JSON.parse(raw.slice(start, end + 1));
    const watermarks = Array.isArray(parsed?.watermarks)
      ? parsed.watermarks.map((v) => String(v || "").trim()).filter(Boolean)
      : [];
    const keepTexts = Array.isArray(parsed?.keep_texts)
      ? parsed.keep_texts.map((v) => String(v || "").trim()).filter(Boolean)
      : [];
    return { watermarks, keepTexts };
  } catch {
    return null;
  }
}

function buildDashscopePrompt({ mode, hint, analysis }) {
  if (mode === "all") {
    return hint ? `${DASHSCOPE_FALLBACK_PROMPTS.all} 补充要求：${hint}` : DASHSCOPE_FALLBACK_PROMPTS.all;
  }
  if (!analysis || (!analysis.watermarks.length && !analysis.keepTexts.length)) {
    return hint ? `${DASHSCOPE_FALLBACK_PROMPTS[mode]} 补充要求：${hint}` : DASHSCOPE_FALLBACK_PROMPTS[mode];
  }

  const wmDesc = analysis.watermarks.length
    ? analysis.watermarks.join("、")
    : "所有平台水印、角标、图标和账号文字";
  let prompt = `仅精准去除图片中的以下水印：${wmDesc}。`;
  if (analysis.keepTexts.length > 0) {
    prompt += `必须完整、逐字准确保留原图中的所有配文/字幕，绝对不要改动、删减或写错任何一个字，原图必须保留的全部文字依次为：${analysis.keepTexts
      .map((t) => `“${t}”`)
      .join("、")}。若水印遮挡了上述文字的部分笔画，请按原字体、字号、颜色与位置完整补全。`;
  }
  prompt += "自然修复被水印遮挡的背景，其余画面、人物、动物、色彩、边框和构图保持完全不变。";
  if (hint) prompt += `补充要求：${hint}`;
  return prompt;
}

async function runDashscopeEdit({ apiKey, model, vlModel, baseUrl, mimeType, base64, mode, hint }) {
  const analysis =
    mode === "all"
      ? null
      : await analyzeWatermarkWithVL({ apiKey, vlModel, baseUrl, mimeType, base64 });
  const prompt = buildDashscopePrompt({ mode, hint, analysis });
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

async function runGeminiEdit({ apiKey, model, baseUrl, mimeType, base64, mode, hint }) {
  const prompt = hint
    ? `${GEMINI_PROMPTS[mode]}\nAdditional user instruction: ${hint}`
    : GEMINI_PROMPTS[mode];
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
  // 复用多用户会话鉴权；本接口全程纯内存处理，不写入 D1/R2/缓存，不留存任何图片记录。
  const auth = await requireSession(context);
  if (auth.response) return auth.response;

  if (!isAllowedUser(context.env, auth.session.phone)) {
    return json(
      { error: "当前账号暂未开启图片去水印权限。" },
      { status: 403, headers: PRIVATE_NO_STORE }
    );
  }

  const resolved = resolveProvider(context.env);
  if (!resolved) {
    return json(
      { error: "图片去水印服务暂未开启，请稍后再试。" },
      { status: 503, headers: PRIVATE_NO_STORE }
    );
  }

  const url = new URL(context.request.url);
  const mode = Object.hasOwn(GEMINI_PROMPTS, url.searchParams.get("mode"))
    ? url.searchParams.get("mode")
    : "meme";
  const hint = String(url.searchParams.get("hint") || "").trim().slice(0, 200);

  let imageBytes;
  let mimeType = String(context.request.headers.get("Content-Type") || "image/jpeg")
    .split(";")[0]
    .trim()
    .toLowerCase();

  try {
    if (mimeType === "multipart/form-data") {
      const form = await context.request.formData();
      const file = form.get("image") || form.get("file");
      if (!file || typeof file === "string") {
        return badRequest("请上传图片文件");
      }
      imageBytes = await file.arrayBuffer();
      mimeType = String(file.type || "image/jpeg").toLowerCase();
    } else {
      imageBytes = await context.request.arrayBuffer();
      if (!mimeType.startsWith("image/")) {
        mimeType = "image/jpeg";
      }
    }
  } catch {
    return badRequest("无法读取上传的图片内容");
  }

  if (!imageBytes || imageBytes.byteLength === 0) {
    return badRequest("上传的图片为空");
  }
  if (imageBytes.byteLength > MAX_IMAGE_BYTES) {
    return badRequest("图片体积超过 10MB，请压缩后再试", 413);
  }
  if (!["image/jpeg", "image/png", "image/webp"].includes(mimeType)) {
    mimeType = "image/jpeg";
  }

  const base64 = arrayBufferToBase64(imageBytes);
  if (resolved.provider === "dashscope") {
    return runDashscopeEdit({ ...resolved, mimeType, base64, mode, hint });
  }
  return runGeminiEdit({ ...resolved, mimeType, base64, mode, hint });
}

import { subtitlePatch } from "../utils/subtitle-repair.js";
import { portraitMatte } from "./portrait-model.js";
import { compositeRemoval } from "../utils/local-repair.js";
import { stampPatch } from "../utils/stamp-repair.js";
import {
  blobOf,
  canvas2d,
  checkAspect,
  portraitCrop,
  release,
  workingSize,
  applyPortraitMatte,
  repairBounds,
  brushBounds,
  binaryMask,
  studioBackdrop,
  keyPortrait,
} from "../utils/image-studio.js";

const ENDPOINT = "/api/image/edit";

function pause(signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, 2000);
    signal.addEventListener("abort", stop, { once: true });
  });
}

// Retry status reads only. Repeating the original POST could bill the same edit twice.
async function request(fields, signal, status) {
  let body = new FormData();
  for (const [k, v] of Object.entries(fields)) body.set(k, v);
  let failures = 0;
  const deadline = Date.now() + 180000;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    let resp;
    try {
      resp = await fetch(ENDPOINT, {
        method: "POST",
        body,
        signal: AbortSignal.any([
          signal,
          AbortSignal.timeout(body.has("task") ? 45000 : 120000),
        ]),
        cache: "no-store",
      });
    } catch (e) {
      signal.throwIfAborted();
      if (body.has("task") && ++failures <= 2) {
        status("网络不稳，正在重新查询");
        await pause(signal);
        continue;
      }
      throw Error("网络中断，无法确认云端结果。请稍后再试，未自动重复提交。");
    }
    if (!resp.ok) {
      if (body.has("task") && resp.status >= 500 && ++failures <= 2) {
        status("正在重新查询结果");
        await pause(signal);
        continue;
      }
      throw Error((await resp.json().catch(() => null))?.error || "修图服务暂时不可用，已保留原图。");
    }
    if (resp.status === 202) {
      const { task, state } = await resp.json();
      if (!task) throw Error("缺少修图任务编号。");
      status(state === "PENDING" ? "正在排队" : "AI 正在修图");
      body = new FormData();
      body.set("task", task);
      await pause(signal);
      continue;
    }
    if (!resp.headers.get("Content-Type")?.startsWith("image/")) throw Error("没有收到图片，请刷新应用。");
    status("正在合成图片");
    const blob = await resp.blob();
    if (blob.size > 24 * 1024 * 1024) throw Error("返回图片过大。");
    const bitmap = await createImageBitmap(blob);
    if (signal.aborted) {
      release(bitmap);
      signal.throwIfAborted();
    }
    return bitmap;
  }
  throw Error("等待超过 3 分钟，已停止查询。已提交的任务可能仍会计费。");
}

async function generate(source, tool, instruction, signal, status, mask, region) {
  const wan = tool === "watermark" || !!mask;
  const { width, height } = workingSize(region.width, region.height, wan);
  const input = canvas2d(width, height);
  const fields = { tool, instruction };
  let guide;
  try {
    input.fillStyle = "#fff";
    input.fillRect(0, 0, width, height);
    input.drawImage(source, region.x, region.y, region.width, region.height, 0, 0, width, height);
    const format = !wan && tool !== "idphoto" ? "image/jpeg" : "image/png";
    let image = await blobOf(input.canvas, format);
    if (image.size > 10 * 1024 * 1024) image = await blobOf(input.canvas, "image/jpeg");
    fields.image = image;
    if (!wan) fields.size = width + "*" + height;
    if (mask) {
      guide = canvas2d(width, height);
      guide.drawImage(mask, region.x, region.y, region.width, region.height, 0, 0, width, height);
      const selection = guide.getImageData(0, 0, width, height);
      binaryMask(selection.data);
      guide.putImageData(selection, 0, 0);
      fields.mask = await blobOf(guide.canvas);
    }
  } finally {
    release(input.canvas, guide?.canvas);
  }
  signal.throwIfAborted();
  status("正在上传并处理照片");
  const bitmap = await request(fields, signal, status);
  try {
    checkAspect(width, height, bitmap.width, bitmap.height);
    return bitmap;
  } catch (error) {
    release(bitmap);
    throw error;
  }
}

export async function extractPortrait(source, signal, status) {
  const { width, height } = source;
  const region = { x: 0, y: 0, width, height };
  let layer, strip, bitmap;
  try {
    try {
      bitmap = await portraitMatte(source, signal, status);
    } catch {
      signal.throwIfAborted();
      status("本机模型不可用，正在尝试备用方式…");
    }
    const original = source.getContext("2d");
    if (width * height <= 6000000) {
      const pixels = original.getImageData(0, 0, width, height);
      const backdrop = studioBackdrop(pixels.data, width, height);
      if (backdrop) {
        layer = canvas2d(width, height);
        let matte;
        if (bitmap) {
          layer.drawImage(bitmap, 0, 0, width, height);
          matte = layer.getImageData(0, 0, width, height).data;
        }
        status(matte ? "正在清理发丝和衣领的底色…" : "正在按纯色背景提取人像…");
        keyPortrait(pixels.data, width, height, backdrop, matte);
        layer.putImageData(pixels, 0, 0);
        return { layer: layer.canvas, method: matte ? "MODNet 本机抠图" : "本机纯色抠图" };
      }
    }
    const method = bitmap ? "MODNet 本机抠图" : "百炼云端抠图";
    if (!bitmap) bitmap = await generate(source, "idphoto", "", signal, status, null, region);
    layer = canvas2d(width, height);
    strip = canvas2d(width, Math.min(268, height));
    let clear = 0, solid = 0;
    // Overlap the strips so edge samples can cross a strip boundary.
    for (let row = 0; row < height; row += 256) {
      const top = Math.max(0, row - 6);
      const rows = Math.min(height, row + 262) - top;
      const start = row - top;
      const count = Math.min(256, height - row);
      strip.clearRect(0, 0, width, rows);
      strip.drawImage(bitmap, 0, -top, width, height);
      const matte = strip.getImageData(0, 0, width, rows);
      const pixels = original.getImageData(0, top, width, rows);
      const stats = applyPortraitMatte(pixels.data, matte.data, width, start, start + count);
      clear += stats.clear;
      solid += stats.solid;
      layer.putImageData(pixels, 0, top, 0, start, width, count);
    }
    if (clear < width * height * 0.01 || solid < width * height * 0.04) {
      throw Error("没有得到有效的人像透明轮廓，已保留原图。");
    }
    return { layer: layer.canvas, method };
  } catch (error) {
    release(layer?.canvas);
    throw error;
  } finally {
    release(bitmap, strip?.canvas);
  }
}

export function portraitOutput(layer, sourceWidth, sourceHeight, color, size) {
  const [x, y, w, h, , , tw, th] = portraitCrop(sourceWidth, sourceHeight, size);
  const ctx = canvas2d(tw, th);
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, tw, th);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(layer, x, y, w, h, 0, 0, tw, th);
  return ctx.canvas;
}

// Only the overlapping line and its immediate context go to vision OCR.
// Never substitute a generative full-frame edit when a caption is detected.
async function recognizeCaption(source, badge, offset, grid, signal, status) {
  status("正在识别重叠字幕…");
  // Exclude the platform logo and trailing account characters when possible.
  const { start, end, top, s } = badge;
  const pad = Math.round(0.25 * s);
  const right = grid ? start + grid.count * grid.step : end;
  const x = Math.max(0, start - pad);
  const y = Math.max(0, offset + top - Math.round(1.6 * s));
  const w = Math.min(source.width, right + pad) - x;
  const h = Math.min(source.height, offset + top + Math.round(1.1 * s)) - y;
  const scale = Math.min(3, 1280 / Math.max(w, h));
  const ctx = canvas2d(Math.round(w * scale), Math.round(h * scale));
  const body = new FormData();
  try {
    ctx.drawImage(source, x, y, w, h, 0, 0, ctx.canvas.width, ctx.canvas.height);
    body.set("image", await blobOf(ctx.canvas, "image/jpeg"));
    body.set("tool", "caption");
  } finally {
    release(ctx.canvas);
  }
  const response = await fetch(ENDPOINT, {
    method: "POST",
    body,
    cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(40000)]),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) throw Error(result?.error || "字幕识别失败，已保留原图。");
  return result?.line || "";
}

export async function editImage(source, tool, instruction, signal, status, mask = null) {
  const { width, height } = source;
  if (mask && (mask.width !== width || mask.height !== height)) throw Error("选区与原图尺寸不一致。");
  const bounds = mask && brushBounds(mask);
  if (tool === "watermark") {
    status("正在区分水印和字幕…");
    const patch =
      (!mask &&
        (await subtitlePatch(source, instruction, signal, (badge, offset, grid) =>
          recognizeCaption(source, badge, offset, grid, signal, status),
        ))) ||
      stampPatch(source, instruction, mask, bounds);
    signal.throwIfAborted();
    if (patch) {
      status("正在本机修复水印");
      const output = canvas2d(width, height);
      output.drawImage(source, 0, 0);
      output.putImageData(patch.image, patch.x, patch.y);
      return output.canvas;
    }
  }
  const region = mask ? repairBounds(mask, bounds) : { x: 0, y: 0, width, height };
  // With a painted selection, Wan needs the desired background, not another object to remove.
  const description = mask ? "" : instruction;
  const bitmap = await generate(source, tool, description, signal, status, mask, region);
  let result;
  try {
    result = canvas2d(width, height);
    if (!mask && tool === "erase") {
      compositeRemoval(source, bitmap, result, instruction);
    } else if (!mask) {
      result.drawImage(bitmap, 0, 0, width, height);
    } else {
      const { x, y, width: w, height: h } = region;
      result.drawImage(bitmap, x, y, w, h);
      result.globalCompositeOperation = "destination-in";
      result.drawImage(mask, 0, 0);
      result.globalCompositeOperation = "destination-over";
      result.drawImage(source, 0, 0);
      result.globalCompositeOperation = "source-over";
    }
    return result.canvas;
  } catch (error) {
    release(result?.canvas);
    throw error;
  } finally {
    release(bitmap);
  }
}

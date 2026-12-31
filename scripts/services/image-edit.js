import {
  matchRepairLight,
  completeRepairMask,
  blobOf,
  canvas2d,
  checkAspect,
  compositePatch,
  fitImageDimensions,
  maskBounds,
  release,
  repairRegion,
  outputSize,
  portraitCrop,
  refineMatte,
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
          AbortSignal.timeout(body.has("task") || fields.tool === "detect" ? 45000 : 120000),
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
    if (fields.tool === "detect") return (await resp.json()).boxes;
    if (!resp.headers.get("Content-Type")?.startsWith("image/")) throw Error("没有收到图片，请刷新应用。");
    status("正在合成图片");
    const blob = await resp.blob();
    if (blob.size > 24 * 1024 * 1024) throw Error("返回图片过大。");
    return createImageBitmap(blob);
  }
  throw Error("等待超过 3 分钟，已停止查询。已提交的任务可能仍会计费。");
}

function scaled(source, maxEdge) {
  const { width, height } = fitImageDimensions(source.width, source.height, maxEdge);
  const ctx = canvas2d(width, height);
  ctx.drawImage(source, 0, 0, width, height);
  return ctx;
}

async function generate(tool, canvas, instruction, signal, status, mask) {
  const size = outputSize(canvas.width, canvas.height);
  const fields = { tool, provider: "dashscope", size, instruction, image: await blobOf(canvas) };
  if (mask) fields.mask = await blobOf(mask);
  else fields.scope = "all";
  status("AI 正在修图…");
  const bitmap = await request(fields, signal, status);
  try {
    signal.throwIfAborted();
    checkAspect(canvas.width, canvas.height, bitmap.width, bitmap.height);
    return bitmap;
  } catch (e) {
    bitmap.close();
    throw e;
  }
}

export async function extractPortrait(source, signal, status) {
  const input = scaled(source, 1536);
  let bitmap, matte;
  try {
    bitmap = await generate("idphoto", input.canvas, "", signal, status);
    const { width: w, height: h } = input.canvas;
    matte = canvas2d(w, h);
    matte.drawImage(bitmap, 0, 0, w, h);
    const alpha = matte.getImageData(0, 0, w, h);
    const original = input.getImageData(0, 0, w, h);
    refineMatte(original.data, alpha.data, w, h);
    input.putImageData(original, 0, 0);
    return input.canvas;
  } catch (e) {
    release(input.canvas);
    throw e;
  } finally {
    release(bitmap, matte?.canvas);
  }
}

export function portraitOutput(layer, sourceWidth, sourceHeight, color, size) {
  const [x, y, w, h, , , tw, th] = portraitCrop(sourceWidth, sourceHeight, size);
  const ctx = canvas2d(tw, th);
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, tw, th);
  const sx = layer.width / sourceWidth,
    sy = layer.height / sourceHeight;
  ctx.drawImage(layer, x * sx, y * sy, w * sx, h * sy, 0, 0, tw, th);
  return ctx.canvas;
}

async function locate(source, target, instruction, signal, status) {
  status(target === "watermark" ? "正在定位水印" : "正在寻找要消除的对象");
  const thumb = scaled(source, 1280);
  try {
    const boxes = await request(
      { tool: "detect", target, instruction, image: await blobOf(thumb.canvas) },
      signal,
      status,
    );
    const { width: w, height: h } = thumb.canvas;
    thumb.clearRect(0, 0, w, h);
    const margin = Math.max(3, Math.round(Math.max(w, h) * 0.006));
    for (const [x, y, right, bottom] of boxes) {
      thumb.fillRect(
        (x * w) / 1000 - margin,
        (y * h) / 1000 - margin,
        ((right - x) * w) / 1000 + 2 * margin,
        ((bottom - y) * h) / 1000 + 2 * margin,
      );
    }
    const bounds = maskBounds(thumb.getImageData(0, 0, w, h).data, w, h);
    if (!bounds || bounds.count > w * h * (target === "watermark" ? 0.35 : 0.65))
      throw Error("没有可靠定位到目标，请描述目标的位置和外观再试。");
    // Keep the outside transparent for the final composite.
    thumb.globalCompositeOperation = "source-in";
    thumb.fillStyle = "white";
    thumb.fillRect(0, 0, w, h);
    return {
      mask: thumb.canvas,
      boxes,
      region: repairRegion(bounds, source.width, source.height, source.width / w, source.height / h),
    };
  } catch (e) {
    release(thumb.canvas);
    throw e;
  }
}

export async function editImage(source, tool, instruction, signal, status) {
  const { width: w, height: h } = source;
  let patch, guide, bitmap, mask, result, band, boxes;
  try {
    let region = { x: 0, y: 0, width: w, height: h };
    if (tool !== "custom") ({ mask, region, boxes } = await locate(source, tool, instruction, signal, status));
    const { x, y, width: rw, height: rh } = region;
    const { width, height } = fitImageDimensions(rw, rh, 1536);
    patch = canvas2d(width, height);
    patch.drawImage(source, x, y, rw, rh, 0, 0, width, height);
    if (mask) {
      guide = canvas2d(width, height);
      guide.drawImage(mask, (-x * width) / rw, (-y * height) / rh, (w * width) / rw, (h * height) / rh);
      guide.globalCompositeOperation = "destination-over";
      guide.fillStyle = "black";
      guide.fillRect(0, 0, width, height);
    }
    bitmap = await generate(tool, patch.canvas, instruction, signal, status, guide?.canvas);
    const before = mask && patch.getImageData(0, 0, width, height);
    patch.clearRect(0, 0, width, height);
    patch.drawImage(bitmap, 0, 0, width, height);
    result = canvas2d(w, h);
    if (!mask) {
      result.drawImage(patch.canvas, 0, 0, w, h);
      return result.canvas;
    }
    const after = patch.getImageData(0, 0, width, height);
    const matte = guide.getImageData(0, 0, width, height);
    const selection = matte.data;
    for (let i = 0; i < selection.length; i += 4) selection[i + 3] = selection[i];
    matchRepairLight(before.data, after.data, selection);
    const localBoxes = boxes.map((box) =>
      box.map((v, i) => (i % 2 ? (((v * h) / 1000 - y) * height) / rh : (((v * w) / 1000 - x) * width) / rw)),
    );
    completeRepairMask(before.data, after.data, selection, width, height, localBoxes, tool);
    guide.putImageData(matte, 0, 0);
    patch.putImageData(after, 0, 0);
    result.drawImage(source, 0, 0);
    band = canvas2d(rw, Math.min(256, rh));
    for (let row = 0; row < rh; row += 256) {
      const rows = Math.min(256, rh - row);
      band.clearRect(0, 0, rw, rows);
      band.drawImage(patch.canvas, 0, -row, rw, rh);
      const change = band.getImageData(0, 0, rw, rows);
      band.clearRect(0, 0, rw, rows);
      band.drawImage(guide.canvas, 0, -row, rw, rh);
      const original = result.getImageData(x, y + row, rw, rows);
      compositePatch(original.data, change.data, band.getImageData(0, 0, rw, rows).data);
      result.putImageData(original, x, y + row);
    }
    return result.canvas;
  } catch (e) {
    release(result?.canvas);
    throw e;
  } finally {
    release(patch?.canvas, guide?.canvas, mask, bitmap, band?.canvas);
  }
}

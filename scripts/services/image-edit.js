import {
  matchRepairLight,
  adjustLight,
  blobOf,
  canvas2d,
  checkAspect,
  compositePatch,
  fitImageDimensions,
  maskBounds,
  release,
  repairRegion,
} from "../utils/image-studio.js";

const ENDPOINT = "/api/image/edit";
export async function imageCapabilities(signal) {
  const resp = await fetch(ENDPOINT, { signal, cache: "no-store" });
  return resp.ok ? resp.json() : {};
}

async function request(tool, canvas, options, signal, mask) {
  const body = new FormData();
  body.set("tool", tool);
  for (const [k, v] of Object.entries(options)) body.set(k, v);
  body.set("image", await blobOf(canvas), "input.png");
  if (mask) body.set("mask", await blobOf(mask), "mask.png");
  const resp = await fetch(ENDPOINT, { method: "POST", body, signal, cache: "no-store" });
  if (!resp.ok) throw Error((await resp.json().catch(() => null))?.error || "云端服务暂不可用。");
  if (tool === "detect") return (await resp.json()).boxes;
  if (!resp.headers.get("Content-Type")?.startsWith("image/")) throw Error("返回结果不是图片。");
  const blob = await resp.blob();
  if (blob.size > 24 * 1024 * 1024) throw Error("返回图片过大。");
  return createImageBitmap(blob);
}

export async function detectWatermarks(source, signal) {
  const { width, height } = fitImageDimensions(source.width, source.height, 1280);
  const thumb = canvas2d(width, height);
  thumb.drawImage(source, 0, 0, width, height);
  try {
    return await request("detect", thumb.canvas, {}, signal);
  } finally {
    release(thumb.canvas);
  }
}

function localRepair(pixels, mask, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const worker = new Worker(new URL("../utils/repair-worker.js", import.meta.url), { type: "module" });
    function done(result) {
      signal.removeEventListener("abort", stop);
      worker.terminate();
      if (result) resolve(result);
      else reject(Error("本地处理未完成，请缩小选区重试。"));
    }
    const stop = () => done(null);
    signal.addEventListener("abort", stop, { once: true });
    worker.onmessage = (e) => done(e.data);
    worker.onerror = stop;
    worker.postMessage({ pixels: pixels.data, mask: mask.data, width: pixels.width, height: pixels.height }, [
      pixels.data.buffer,
      mask.data.buffer,
    ]);
  });
}

function uploadMask(mask, native) {
  const ctx = canvas2d(mask.width, mask.height);
  const bytes = mask.data;
  for (let i = 0; i < bytes.length; i += 4) {
    const selected = bytes[i + 3] > 0;
    bytes[i] = bytes[i + 1] = bytes[i + 2] = selected ? 255 : 0;
    bytes[i + 3] = native && selected ? 0 : 255;
  }
  ctx.putImageData(mask, 0, 0);
  return ctx.canvas;
}

// Provider output is untrusted. Always composite against the untouched working image.
export async function editImage({
  source,
  selection,
  tool,
  engine,
  provider,
  instruction,
  brightness,
  contrast,
  signal,
}) {
  const w = source.width,
    h = source.height;
  let region = { x: 0, y: 0, width: w, height: h };
  if (selection) {
    const { width, height } = selection.canvas;
    const box = maskBounds(selection.getImageData(0, 0, width, height).data, width, height);
    if (!box) throw Error("请先点选、框选或涂抹要修改的区域。");
    if (box.count >= 0.95 * width * height) throw Error("选区几乎覆盖全图，请缩小范围。");
    region = repairRegion(box, w, h, w / width, h / height);
  }
  const { x, y, width: rw, height: rh } = region;
  const result = canvas2d(w, h);
  result.drawImage(source, 0, 0);
  let patch, mask, guide, bitmap, band;
  try {
    if (engine === "light") {
      // Work in strips at full resolution without allocating another full photo.
      if (selection) band = canvas2d(rw, Math.min(256, rh));
      for (let row = 0; row < rh; row += 256) {
        const rows = Math.min(256, rh - row);
        const pixels = result.getImageData(x, y + row, rw, rows);
        if (band) {
          const light = pixels.data.slice();
          adjustLight(light, brightness, contrast);
          band.clearRect(0, 0, rw, rows);
          band.drawImage(selection.canvas, -x, -y - row, w, h);
          compositePatch(pixels.data, light, band.getImageData(0, 0, rw, rows).data);
        } else adjustLight(pixels.data, brightness, contrast);
        result.putImageData(pixels, x, y + row);
      }
      return result.canvas;
    }
    const { width, height } = fitImageDimensions(rw, rh, engine === "local" ? 1200 : 1536);
    patch = canvas2d(width, height);
    patch.drawImage(source, x, y, rw, rh, 0, 0, width, height);
    if (selection) {
      mask = canvas2d(width, height);
      mask.drawImage(selection.canvas, (-x * width) / rw, (-y * height) / rh, (w * width) / rw, (h * height) / rh);
    }
    if (engine === "local") {
      const fixed = await localRepair(
        patch.getImageData(0, 0, width, height),
        mask.getImageData(0, 0, width, height),
        signal,
      );
      patch.putImageData(new ImageData(fixed, width, height), 0, 0);
    } else if (engine === "cloud") {
      if (mask) guide = uploadMask(mask.getImageData(0, 0, width, height), provider === "openai");
      bitmap = await request(
        tool,
        patch.canvas,
        { scope: mask ? "local" : "all", provider, instruction },
        signal,
        guide,
      );
      signal.throwIfAborted();
      checkAspect(width, height, bitmap.width, bitmap.height);
      const before = mask && tool !== "custom" ? patch.getImageData(0, 0, width, height) : null;
      patch.clearRect(0, 0, width, height);
      patch.drawImage(bitmap, 0, 0, width, height);
      if (before) {
        const after = patch.getImageData(0, 0, width, height);
        matchRepairLight(before.data, after.data, mask.getImageData(0, 0, width, height).data);
        patch.putImageData(after, 0, 0);
      }
    } else throw Error("不支持的处理方式");
    if (!selection) result.drawImage(patch.canvas, 0, 0, w, h);
    else {
      // Use strips to bound peak memory, and the original mask, not a resized model response.
      band = canvas2d(rw, Math.min(256, rh));
      for (let row = 0; row < rh; row += 256) {
        const rows = Math.min(256, rh - row);
        band.clearRect(0, 0, rw, rows);
        band.drawImage(patch.canvas, 0, -row, rw, rh);
        const change = band.getImageData(0, 0, rw, rows);
        band.clearRect(0, 0, rw, rows);
        band.drawImage(selection.canvas, -x, -y - row, w, h);
        const original = result.getImageData(x, y + row, rw, rows);
        compositePatch(original.data, change.data, band.getImageData(0, 0, rw, rows).data);
        result.putImageData(original, x, y + row);
      }
    }
    return result.canvas;
  } catch (e) {
    release(result.canvas);
    throw e;
  } finally {
    bitmap?.close();
    release(patch?.canvas, mask?.canvas, guide, band?.canvas);
  }
}

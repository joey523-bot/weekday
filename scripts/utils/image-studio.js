// The same drawing surface and exporter serve every tool. No remote plugin code.
export const STUDIO_TOOLS = [
  {
    id: "watermark",
    title: "去水印",
    intro: "识别角标或涂抹水印，保留原图配文",
    mode: "box",
    panel: "repair",
    detect: true,
    icon: "spark",
  },
  {
    id: "erase",
    title: "消路人 / 杂物",
    intro: "点选人物和物品，修补选中的区域",
    mode: "point",
    panel: "repair",
    point: true,
    icon: "eraser",
  },
  {
    id: "idphoto",
    title: "证件照",
    intro: "本机抠图、换底色、调整尺寸与修瑕",
    mode: "pen",
    panel: "portrait",
    icon: "portrait",
  },
  {
    id: "custom",
    title: "自由修图",
    intro: "局部或全图调光，也可以用文字修图",
    mode: "pen",
    panel: "custom",
    point: true,
    icon: "sliders",
  },
];

export const PHOTO_SIZES = { original: null, one: [295, 413], two: [413, 579] };
export const BACKGROUNDS = { blue: "#1698e8", white: "#ffffff", red: "#d92b2b" };

export function fitImageDimensions(w, h, maxEdge = 2048) {
  const ratio = Math.min(1, maxEdge / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * ratio)), height: Math.max(1, Math.round(h * ratio)) };
}

// Cropping is explicit. Background changes alone never move the subject.
export function portraitCrop(w, h, size, zoom, x, y) {
  const [tw, th] = PHOTO_SIZES[size] || [w, h];
  const scale = Math.min(w / tw, h / th) / zoom;
  const width = tw * scale,
    height = th * scale;
  return [(w - width) * x, (h - height) * y, width, height, 0, 0, tw, th];
}

export function maskBounds(rgba, w, h) {
  let x0 = w,
    y0 = h,
    x1 = -1,
    y1 = -1,
    count = 0;
  for (let i = 0; i < w * h; i++) {
    if (!rgba[i * 4 + 3]) continue;
    const x = i % w,
      y = Math.floor(i / w);
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
    count++;
  }
  return count ? { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1, count } : null;
}

export function repairRegion(box, w, h, scaleX, scaleY) {
  const bw = box.width * scaleX,
    bh = box.height * scaleY;
  const edge = Math.max(512, Math.ceil(Math.max(bw, bh) * 1.7));
  const width = Math.min(w, edge),
    height = Math.min(h, edge);
  const x = Math.max(0, Math.min(w - width, Math.floor(box.x * scaleX + (bw - width) / 2)));
  const y = Math.max(0, Math.min(h - height, Math.floor(box.y * scaleY + (bh - height) / 2)));
  return { x, y, width, height };
}

export function checkAspect(w, h, actualW, actualH) {
  if (!actualW || !actualH || Math.abs((actualW * h) / (actualH * w) - 1) > 0.015)
    throw Error("返回图片比例与原图不符，已保留原图。请缩小选区或重试。");
}

// Apply the mask a second time ourselves. A provider may ignore even a native mask.
export function compositePatch(original, patch, mask) {
  if (patch.length !== original.length || mask.length !== original.length) throw Error("选区尺寸不符");
  for (let i = 0; i < original.length; i += 4) {
    const t = mask[i + 3] / 255;
    if (!t) continue;
    for (let k = 0; k < 3; k++) original[i + k] = Math.round(original[i + k] * (1 - t) + patch[i + k] * t);
  }
  return original;
}

export function adjustLight(data, brightness, contrast) {
  const factor = 1 + contrast / 100;
  for (let i = 0; i < data.length; i += 4)
    for (let k = 0; k < 3; k++) data[i + k] = Math.round((data[i + k] - 128) * factor + 128 + brightness);
}

export function canvas2d(width, height) {
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw Error("设备可用画布不足，请换一张较小的照片。");
  return ctx;
}

export function blobOf(canvas, format = "image/png") {
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(Error("图片编码失败，请换较小的照片。"))), format, 0.95),
  );
}

export function release(...canvases) {
  for (const canvas of canvases) {
    if (canvas?.close) canvas.close();
    else if (canvas) canvas.width = canvas.height = 1;
  }
}

// Paint normalized strokes so zoom and device pixel ratio cannot move the selection.
export function paintStroke(ctx, op) {
  const { width: w, height: h } = ctx.canvas;
  ctx.save();
  ctx.globalCompositeOperation = op.kind === "subtract" ? "destination-out" : "source-over";
  ctx.fillStyle = ctx.strokeStyle = "#ff704e";
  const [x, y] = op.points?.[0] || [];
  if (op.bitmap) ctx.drawImage(op.bitmap, 0, 0, w, h);
  else if (op.kind === "box") {
    const [right, bottom] = op.points.at(-1);
    ctx.fillRect(x * w, y * h, (right - x) * w, (bottom - y) * h);
  } else {
    ctx.lineCap = ctx.lineJoin = "round";
    ctx.lineWidth = op.radius * w;
    ctx.beginPath();
    ctx.moveTo(x * w, y * h);
    for (const [a, b] of op.points) ctx.lineTo(a * w, b * h);
    const [a, b] = op.points.at(-1);
    ctx.lineTo(a * w + 0.01, b * h);
    ctx.stroke();
  }
  ctx.restore();
}

// Draw the original foreground over a solid color. Corrections apply only to alpha.
export function drawPortrait(ctx, source, matte, color, crop) {
  ctx.save();
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  const [x, y, w, h] = crop;
  ctx.drawImage(source, x, y, w, h, 0, 0, ctx.canvas.width, ctx.canvas.height);
  if (color) {
    ctx.globalCompositeOperation = "destination-in";
    const sx = matte.width / source.width,
      sy = matte.height / source.height;
    ctx.drawImage(matte, x * sx, y * sy, w * sx, h * sy, 0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.globalCompositeOperation = "destination-over";
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  }
  ctx.restore();
}

// Estimate a global lighting shift only from pixels the provider was meant
// to preserve. Reject a mask returned as a photo, a displaced crop or a
// strongly different scene rather than pasting a bright rectangle into it.
export function matchRepairLight(before, after, mask) {
  const diffs = [];
  const luma = (a, i) => (a[i] * 54 + a[i + 1] * 183 + a[i + 2] * 19) / 256;
  const step = 4 * Math.max(1, Math.floor(before.length / 65536));
  for (let i = 0; i < before.length; i += step) {
    if (mask[i + 3] || before[i + 3] !== 255) continue;
    diffs.push(luma(after, i) - luma(before, i));
  }
  if (diffs.length < 64) return;
  diffs.sort((a, b) => a - b);
  const delta = diffs[diffs.length >> 1];
  const changed = diffs.filter((d) => Math.abs(d - delta) > 38).length / diffs.length;
  if (Math.abs(delta) > 50 || changed > 0.24)
    throw Error("云端结果的光线或构图变化过大，已保留原图。请缩小选区重试。");
  if (Math.abs(delta) < 2) return;
  for (let i = 0; i < after.length; i += 4)
    if (mask[i + 3]) {
      for (let k = 0; k < 3; k++) after[i + k] -= delta;
    }
}

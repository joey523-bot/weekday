export const STUDIO_TOOLS = [
  { id: "watermark", title: "去水印", prompt: "去掉水印，保留原有文字和光线" },
  { id: "erase", title: "消路人", prompt: "消除背景里的路人，保留主角" },
  { id: "idphoto", title: "证件照", prompt: "证件照换红底" },
  { id: "custom", title: "自由修图", prompt: "" },
];

const colors = { 红: "#d92b2b", 蓝: "#1698e8", 白: "#ffffff", 灰: "#b8bbbe", 绿: "#279674", 黑: "#141414" };
export function intent(text, previousPortrait = false) {
  const match =
    text.match(/([红蓝白灰绿黑])色?(?:纯色)?(?:底|背[景板])/) ||
    ((/(证件照|底色|背景|换底)/.test(text) || previousPortrait) && text.match(/([红蓝白灰绿黑])色?$/));
  const size = /(?:一|1)寸/.test(text) ? "one" : /(?:二|两|2)寸/.test(text) ? "two" : "";
  if (/水印|角标/.test(text) && !/保留水印|添加水印/.test(text)) return { tool: "watermark" };
  if (/(去掉|清除|移除|抹掉|去除|消除|删掉|消掉|删除|擦掉|消路人|P掉|p掉)/.test(text)) return { tool: "erase" };
  if (match || /证件照|换底/.test(text) || (size && previousPortrait))
    return { tool: "idphoto", color: colors[match?.[1]], size };
  return { tool: "custom" };
}

export function outputSize(w, h) {
  if (Math.max(w / h, h / w) > 8) throw Error("照片过于狭长，请换一张比例在 1:8 到 8:1 之间的照片。");
  const scale = Math.max(1, 768 / Math.sqrt(w * h));
  return Math.round(w * scale) + "*" + Math.round(h * scale);
}
export const PHOTO_SIZES = { original: null, one: [295, 413], two: [413, 579] };

export function fitImageDimensions(w, h, maxEdge = 2048) {
  const ratio = Math.min(1, maxEdge / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * ratio)), height: Math.max(1, Math.round(h * ratio)) };
}

// Cropping is explicit. Background changes alone never move the subject.
export function portraitCrop(w, h, size) {
  const [tw, th] = PHOTO_SIZES[size] || [w, h];
  const scale = Math.min(w / tw, h / th);
  const width = tw * scale,
    height = th * scale;
  return [(w - width) / 2, (h - height) / 2, width, height, 0, 0, tw, th];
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
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(Error("图片编码失败，请换较小的照片。"))),
      format,
      0.95,
    ),
  );
}

export function release(...canvases) {
  for (const canvas of canvases) {
    if (canvas?.close) canvas.close();
    else if (canvas) canvas.width = canvas.height = 1;
  }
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
  if (diffs.length < 64) throw Error("缺少可对比的背景，已保留原图。");
  diffs.sort((a, b) => a - b);
  const delta = diffs[diffs.length >> 1];
  const changed = diffs.filter((d) => Math.abs(d - delta) > 38).length / diffs.length;
  if (Math.abs(delta) > 50 || changed > 0.24)
    throw Error("云端结果的光线或构图变化过大，已保留原图，请尝试更具体的描述。");
  if (Math.abs(delta) < 2) return;
  // Correct the entire candidate before checking for changes beyond the initial box.
  for (let i = 0; i < after.length; i += 4) for (let k = 0; k < 3; k++) after[i + k] -= delta;
}

// Use the extracted alpha only. Never use generated facial pixels for an ID photo.
// At the border, estimate the old background from a nearby fully transparent sample.
export function refineMatte(rgba, alpha, w, h) {
  let empty = 0,
    solid = 0;
  for (let i = 3; i < alpha.length; i += 4) {
    if (alpha[i] < 8) empty++;
    if (alpha[i] > 245) solid++;
  }
  const recovered = !empty && solid === w * h && whiteMatte(rgba, alpha, w, h);
  if (!recovered && (empty < w * h * 0.01 || solid < w * h * 0.04))
    throw Error("没有得到清晰的透明人像，已保留原图。请使用主体清晰的正面照片。");
  const reach = Math.max(2, Math.round(Math.max(w, h) / 320));
  const offsets = [1, -1, w, -w, w + 1, w - 1, -w + 1, -w - 1];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const a = alpha[i + 3] / 255;
      if (!a) {
        rgba[i + 3] = 0;
        continue;
      }
      // Skip the interior. Avoid treating the canvas edge as transparent.
      let bg = -1,
        fg = -1;
      for (const d of offsets) {
        const edge = i + 4 * reach * d;
        if (edge < 0 || edge >= rgba.length || Math.abs(((edge / 4) % w) - x) > reach) continue;
        if (alpha[edge + 3] < 8) bg = edge;
        else if (alpha[edge + 3] > 248) fg = edge;
      }
      if (bg >= 0 && fg >= 0) {
        let dot = 0,
          length = 0;
        for (let c = 0; c < 3; c++) {
          const v = rgba[bg + c] - rgba[fg + c];
          dot += (rgba[i + c] - rgba[fg + c]) * v;
          length += v * v;
        }
        // Remove only color consistent with spill from the previous backdrop.
        const spill = length > 1800 ? Math.max(0, Math.min(1, dot / length)) : 0;
        let residual = 0;
        for (let c = 0; c < 3; c++)
          residual += (rgba[i + c] - rgba[fg + c] - spill * (rgba[bg + c] - rgba[fg + c])) ** 2;
        if (spill > 0.04 && residual < 1600) {
          for (let c = 0; c < 3; c++) rgba[i + c] = rgba[fg + c];
          rgba[i + 3] = Math.round(255 * Math.min(a, 1 - spill));
          continue;
        }
      }
      rgba[i + 3] = alpha[i + 3];
    }
}

// Some extractions have a nearly uniform white backing instead of transparency.
// Protect the face and clothing by following light pixels from the canvas border.
function whiteMatte(original, layer, w, h) {
  const distance = (i) => 255 - Math.min(layer[i], layer[i + 1], layer[i + 2]);
  const area = w * h;
  let flat = 0,
    changed = 0,
    matching = 0;
  for (let i = 0; i < layer.length; i += 4) {
    const d = Math.max(
      Math.abs(original[i] - layer[i]),
      Math.abs(original[i + 1] - layer[i + 1]),
      Math.abs(original[i + 2] - layer[i + 2]),
    );
    if (distance(i) < 12) {
      flat++;
      if (d > 40) changed++;
    } else if (distance(i) > 55 && d < 32) matching++;
  }
  if (flat < area * 0.05 || changed < area * 0.04 || matching < area * 0.08) return false;
  const queue = new Int32Array(area);
  let head = 0,
    tail = 0;
  function visit(p) {
    const i = p * 4;
    if (layer[i + 3] !== 255) return;
    const d = distance(i);
    const source = 255 - Math.min(original[i], original[i + 1], original[i + 2]);
    // A light shirt can touch the backdrop. Retain highlights shared with the input.
    const nearShoulders = p >= area * 0.5;
    if (d > 100 || (nearShoulders && source - d < 35) || (d > 14 && source - d < 25)) return;
    const covered = Math.max(0, d - 7) / Math.max(15, Math.min(118, source - 7));
    layer[i + 3] = Math.min(254, Math.round(255 * covered));
    queue[tail++] = p;
  }
  for (let i = 3; i < layer.length; i += 4) layer[i] = 255;
  for (let x = 0; x < w; x++) {
    visit(x);
    visit(area - w + x);
  }
  for (let y = 0; y < h; y++) {
    visit(y * w);
    visit(y * w + w - 1);
  }
  while (head < tail) {
    const p = queue[head++];
    if (p >= w) visit(p - w);
    if (p < area - w) visit(p + w);
    if (p % w) visit(p - 1);
    if ((p + 1) % w) visit(p + 1);
  }
  if (tail < area * 0.04 || tail > area * 0.94) return false;
  // Background can also be visible between two strands of hair.
  for (let i = 0; i < layer.length; i += 4) {
    if (distance(i) < 22 && Math.min(original[i], original[i + 1], original[i + 2]) < 150) layer[i + 3] = 0;
  }
  return true;
}

// Extend a clipped detection only along nearby tiles with a substantial visible change.
// The image model can remove the last letters of a word even when the box misses them.
export function completeRepairMask(before, after, selection, w, h, boxes, tool) {
  const step = Math.max(4, Math.round(Math.max(w, h) / 100));
  for (const [x, y, right, bottom] of boxes) {
    const padX = Math.min(w * 0.13, (right - x) * 0.5);
    const padY = Math.min(h * 0.08, (bottom - y) * 0.25);
    const left = Math.max(0, Math.floor(x - padX)),
      top = Math.max(0, Math.floor(y - padY));
    const endX = Math.min(w, Math.ceil(right + padX)),
      endY = Math.min(h, Math.ceil(bottom + padY));
    for (let v = top; v < endY; v += step)
      for (let u = left; u < endX; u += step) {
        const ex = Math.min(u + step, endX),
          ey = Math.min(v + step, endY);
        let pixels = 0;
        for (let py = v; py < ey; py++)
          for (let px = u; px < ex; px++) {
            const i = 4 * (py * w + px);
            if (
              Math.abs(before[i] - after[i]) +
                Math.abs(before[i + 1] - after[i + 1]) +
                Math.abs(before[i + 2] - after[i + 2]) >
              (tool === "watermark" ? 205 : 115)
            )
              pixels++;
          }
        if (pixels < (ex - u) * (ey - v) * 0.13) continue;
        for (let py = Math.max(0, v - step); py < Math.min(h, ey + step); py++)
          for (let px = Math.max(0, u - step); px < Math.min(w, ex + step); px++) {
            const i = 4 * (py * w + px) + 3;
            const weight = 1 - Math.max(0, u - px, px - ex, v - py, py - ey) / step;
            selection[i] = Math.max(selection[i], Math.round(255 * weight));
          }
      }
  }
}

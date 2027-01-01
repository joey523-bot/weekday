export const STUDIO_TOOLS = [
  { id: "watermark", title: "去水印" },
  { id: "erase", title: "消路人" },
  { id: "idphoto", title: "证件照" },
  { id: "custom", title: "自由修图" },
];

const colors = { 红: "#d92b2b", 蓝: "#1698e8", 白: "#ffffff", 灰: "#b8bbbe", 绿: "#279674", 黑: "#141414" };
export function intent(text, previousPortrait = false) {
  const match =
    text.match(/([红蓝白灰绿黑])色?(?:纯色)?(?:底|背[景板])/) ||
    ((/(证件照|底色|背景|换底)/.test(text) || previousPortrait) && text.match(/([红蓝白灰绿黑])色?$/));
  const size = /(?:一|1)寸/.test(text) ? "one" : /(?:二|两|2)寸/.test(text) ? "two" : "";
  const goal = text.split(/[，。；,;\n]/, 1)[0];
  if (/水印|角标/.test(goal) && !/(保留|添加|别删|不要删|不去除).*?(水印|角标)/.test(goal)) return { tool: "watermark" };
  if (/^(?:保留|保护)(?:原有|原来|原)?字幕/.test(goal)) return { tool: "watermark" };
  if (match || /证件照|换底/.test(text) || (size && previousPortrait))
    return { tool: "idphoto", color: colors[match?.[1]], size };
  if (/(去掉|清除|移除|抹掉|去除|消除|删掉|消掉|删除|擦掉|消路人|P掉|p掉)/.test(goal)) return { tool: "erase" };
  return { tool: "custom" };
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

export function checkAspect(w, h, actualW, actualH) {
  if (!actualW || !actualH || Math.abs((actualW * h) / (actualH * w) - 1) > 0.015)
    throw Error("返回图片比例与原图不符，已保留原图。请缩小选区或重试。");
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

// Qwen limits the total pixel count. Wan also requires both sides to be at least 512px.
export function workingSize(width, height, wan = false) {
  if (Math.max(width, height) > 8 * Math.min(width, height)) {
    throw Error("照片比例过于狭长，请先裁剪照片。");
  }
  const scale = Math.min(1, 2048 / Math.max(width, height));
  const minimum = wan ? 512 / Math.min(width, height) : 512 / Math.sqrt(width * height);
  const ratio = Math.max(scale, minimum);
  const round = ratio > 1 ? Math.ceil : Math.round;
  const w = round(width * ratio);
  const h = round(height * ratio);
  return { width: w, height: h };
}

// The API accepts only pure black and white, including at antialiased brush edges.
export function binaryMask(pixels) {
  let selected = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const value = pixels[i + 3] && Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) >= 128 ? 255 : 0;
    pixels[i] = pixels[i + 1] = pixels[i + 2] = value;
    pixels[i + 3] = 255;
    if (value) selected++;
  }
  if (!selected) throw Error("请先涂抹需要修复的区域。");
}

// Keep a small repair at native resolution, with enough surrounding texture for inpainting.
export function brushBounds(mask) {
  const { width, height } = mask;
  const ctx = mask.getContext("2d");
  let left = width, top = height, right = 0, bottom = 0;
  for (let row = 0; row < height; row += 256) {
    const data = ctx.getImageData(0, row, width, Math.min(256, height - row)).data;
    for (let i = 0; i < data.length; i += 4) {
      if (!data[i + 3] || !Math.max(data[i], data[i + 1], data[i + 2])) continue;
      const x = (i / 4) % width;
      const y = row + Math.floor(i / 4 / width);
      left = Math.min(left, x);
      right = Math.max(right, x + 1);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y + 1);
    }
  }
  if (right <= left || bottom <= top) throw Error("请先涂抹需要修复的区域。");
  return { left, top, right, bottom };
}

export function repairBounds(mask, bounds = brushBounds(mask)) {
  const { width, height } = mask;
  const { left, top, right, bottom } = bounds;
  const side = Math.max(768, Math.ceil(Math.max(right - left, bottom - top) * 1.7));
  const w = Math.min(width, side);
  const h = Math.min(height, side);
  return {
    x: Math.max(0, Math.min(width - w, Math.floor((left + right - w) / 2))),
    y: Math.max(0, Math.min(height - h, Math.floor((top + bottom - h) / 2))),
    width: w,
    height: h,
  };
}

// Only the alpha channel comes from the model. At translucent edges, remove
// the old backdrop's contribution using nearby, fully transparent samples.
export function applyPortraitMatte(original, matte, width, start, end) {
  let clear = 0, solid = 0;
  const offsets = [1, -1, width, -width, width + 1, width - 1, 1 - width, -width - 1];
  for (let i = start * width * 4; i < end * width * 4; i += 4) {
    const alpha = matte[i + 3];
    if (alpha < 8) clear++;
    if (alpha > 247) solid++;
    original[i + 3] = Math.round(original[i + 3] * alpha / 255);
    if (alpha === 0 || alpha === 255) continue;
    const x = (i / 4) % width;
    let bg = -1;
    for (let distance = 1; distance <= 6 && bg < 0; distance++) {
      for (const offset of offsets) {
        const j = i + offset * distance * 4;
        if (j < 0 || j >= matte.length || Math.abs((j / 4) % width - x) > distance) continue;
        if (matte[j + 3] === 0) {
          bg = j;
          break;
        }
      }
    }
    if (bg < 0) continue;
    for (let c = 0; c < 3; c++) {
      const difference = original[i + c] - original[bg + c];
      original[i + c] = original[bg + c] + difference * 255 / Math.max(32, alpha);
    }
  }
  return { clear, solid };
}

// For a saturated studio backdrop the original pixels are a better guide than
// a resized, generated silhouette. Reject mixed backgrounds and ambiguous crops.
export function studioBackdrop(data, width, height) {
  if (Math.min(width, height) < 96 || height < width || height > width * 2.2) return null;
  const sample = (u, v) => {
    const center = Math.floor(v * height) * width + Math.floor(u * width);
    const rgb = [0, 0, 0];
    for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) {
      const p = (center + y * width + x) * 4;
      if (data[p + 3] !== 255) return null;
      for (let c = 0; c < 3; c++) rgb[c] += data[p + c] / 25;
    }
    return rgb;
  };
  const ref = sample(0.05, 0.04);
  if (!ref || Math.max(...ref) - Math.min(...ref) < 125 || Math.max(...ref) < 175) return null;
  const hi = ref.indexOf(Math.max(...ref)), lo = ref.indexOf(Math.min(...ref));
  for (const y of [0.04, 0.18, 0.34, 0.51, 0.65]) {
    for (const x of [0.05, 0.95]) {
      const rgb = sample(x, y);
      if (!rgb || rgb[hi] - rgb[lo] < 105 || rgb.some((v, c) => Math.abs(v - ref[c]) > 78)) return null;
    }
  }
  for (const y of [0.3, 0.5, 0.85]) {
    const center = sample(0.5, y);
    if (!center || center[hi] - center[lo] > 85) return null;
  }
  return { hi, lo, ref };
}

// Build a narrow band on both sides of the transition. Estimate the local
// backdrop and foreground separately to handle gradients and JPEG colour bleed.
export function keyPortrait(data, width, height, { hi, lo, ref }) {
  const n = width * height;
  const labels = new Uint8Array(n);
  const radius = Math.max(8, Math.min(36, Math.round(width / 40)));
  const saturation = ref[hi] - ref[lo];
  const bgThreshold = Math.max(89, saturation * 0.59);
  for (let p = 0; p < n; p++) {
    const i = 4 * p;
    const chroma = data[i + hi] - data[i + lo];
    if (chroma > bgThreshold && data[i + hi] > ref[hi] - 60) labels[p] = 1;
    else if (chroma < 52) labels[p] = 2;
  }
  // Ignore disconnected patches of the same colour on clothing.
  const queue = new Uint32Array(n);
  let tail = 0;
  function connect(p) {
    if (labels[p] !== 1) return;
    labels[p] = 3;
    queue[tail++] = p;
  }
  for (let x = 0; x < width; x++) connect(x);
  for (let y = 0; y < height; y++) {
    connect(y * width);
    connect((y + 1) * width - 1);
  }
  for (let head = 0; head < tail; head++) {
    const p = queue[head];
    if (p % width) connect(p - 1);
    if ((p + 1) % width) connect(p + 1);
    connect(p - width);
    connect(p + width);
  }
  for (let p = 0; p < n; p++) {
    if (labels[p] === 1) labels[p] = 0;
    else if (labels[p] === 3) labels[p] = 1;
  }
  // Distance inside the silhouette. A sample just inside a JPEG boundary
  // can still contain colour from the old backdrop.
  const depth = new Uint8Array(n);
  for (let p = 0; p < n; p++) {
    if (labels[p] !== 1) depth[p] = Math.min(254,
      p % width ? depth[p - 1] : 254, p >= width ? depth[p - width] : 254) + 1;
  }
  for (let p = n - 1; p >= 0; p--) {
    depth[p] = Math.min(depth[p], (p + 1) % width ? 1 + depth[p + 1] : 255,
      p + width < n ? 1 + depth[p + width] : 255);
  }
  const inset = Math.max(5, Math.round(radius * 0.48));
  const directions = [1, -1, width, -width, width + 1, width - 1, 1 - width, -1 - width];
  function find(p, x, foreground) {
    for (let d = 1; d <= radius; d++) {
      for (const step of directions) {
        const q = p + d * step;
        if (foreground ? !(depth[q] >= inset && labels[q] === 2) : labels[q] !== 1) continue;
        if (Math.abs(q % width - x) > d) continue;
        const deeper = q + step * Math.min(5, Math.ceil(radius / 4));
        return labels[deeper] === labels[q] && Math.abs(deeper % width - x) <= d + 5 ? deeper : q;
      }
    }
    return -1;
  }
  const result = new Uint8ClampedArray(data);
  for (let p = 0; p < n; p++) {
    if (depth[p] >= radius) continue;
    if (depth[p] >= inset && data[4 * p + hi] - data[4 * p + lo] < 58) continue;
    const i = 4 * p;
    const x = p % width;
    if (labels[p] === 1 && Math.abs(data[i + hi] - ref[hi]) < 22 &&
        data[i + hi] - data[i + lo] > saturation * 0.8) {
      result[i + 3] = 0;
      continue;
    }
    const f = find(p, x, true) * 4;
    if (f < 0) {
      if (labels[p] === 1) result[i + 3] = 0;
      continue;
    }
    const b = find(p, x, false) * 4;
    if (b < 0) continue;
    let dot = 0, norm = 0;
    for (let c = 0; c < 3; c++) {
      const diff = data[f + c] - data[b + c];
      dot += (data[i + c] - data[b + c]) * diff;
      norm += diff * diff;
    }
    const chroma = j => data[j + hi] - data[j + lo];
    const ratio = (chroma(b) - chroma(i)) / Math.max(1, chroma(b) - chroma(f));
    const coverage = 0.65 * (dot / Math.max(1, norm)) + 0.35 * ratio;
    const a = Math.min(1, Math.max(0, (coverage - 0.16) / 0.73));
    result[i + 3] = Math.round(data[i + 3] * a);
    const tint = Math.max(0, chroma(i) - Math.max(0, chroma(f)));
    const keep = Math.min(1, Math.max(0, (depth[p] / inset - 0.5) / 0.5)) * Math.max(0, 1 - tint / 52);
    for (let c = 0; c < 3; c++) result[i + c] = data[f + c] * (1 - keep) + data[i + c] * keep;
  }
  // Reuse the caller’s scratch ImageData. The canvas still holds the original.
  const output = data;
  // Smooth isolated JPEG specks along the contour in premultiplied colour.
  for (let p = 0; p < n; p++) {
    if (depth[p] >= radius) continue;
    const i = 4 * p;
    if (depth[p] >= inset || p <= width || p >= n - width - 1 || p % width === 0 ||
        (p + 1) % width === 0 || (result[i+3] === 255 && depth[p] > inset / 2)) {
      for (let c = 0; c < 4; c++) output[i+c] = result[i+c];
      continue;
    }
    let a = 0, r = 0, g = 0, b = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const j = i + 4 * (dy * width + dx);
      const weight = (dx ? 1 : 2) * (dy ? 1 : 2) * result[j + 3];
      a += weight;
      r += weight * result[j];
      g += weight * result[j + 1];
      b += weight * result[j + 2];
    }
    if (a) {
      output[i] = r / a;
      output[i + 1] = g / a;
      output[i + 2] = b / a;
    }
    output[i + 3] = a / 16;
  }
  return output;
}

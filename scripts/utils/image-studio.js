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

function connectedBackdrop(labels, width, height) {
  const n = labels.length;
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
    if (labels[p] === 1) labels[p] = 4;
    else if (labels[p] === 3) labels[p] = 1;
  }
  return new Uint8Array(queue.buffer, 0, n);
}

// Build a narrow band on both sides of the transition. Estimate the local
// backdrop and foreground separately to handle gradients and JPEG colour bleed.
export function keyPortrait(data, width, height, { hi, lo, ref }, matte = null) {
  const n = width * height;
  const labels = new Uint8Array(n);
  const radius = Math.max(8, Math.min(36, Math.round(width / 40)));
  const saturation = ref[hi] - ref[lo];
  const bgThreshold = Math.max(89, saturation * 0.59);
  for (let p = 0; p < n; p++) {
    const i = 4 * p;
    const chroma = data[i + hi] - data[i + lo];
    // With MODNet the silhouette comes from the alpha map. The colour key
    // alone cannot tell the difference between a blue shirt and a blue wall.
    if (matte ? matte[i + 3] < 128 : chroma > bgThreshold && data[i + hi] > ref[hi] - 60) labels[p] = 1;
    else if (chroma < 52) labels[p] = 2;
  }
  const depth = matte ? new Uint8Array(n) : connectedBackdrop(labels, width, height);
  const distance = (p, q) => ((labels[p] === 1) === (labels[q] === 1) ? depth[q] : 0);
  for (let p = 0; p < n; p++) {
    depth[p] = 1 + Math.min(p % width ? distance(p, p - 1) : 254, p >= width ? distance(p, p - width) : 254, 254);
  }
  for (let p = n - 1; p >= 0; p--) {
    depth[p] = Math.min(
      depth[p],
      (p + 1) % width ? 1 + distance(p, p + 1) : 255,
      p + width < n ? 1 + distance(p, p + width) : 255,
    );
  }

  // A JPEG edge can contain contributions from both the person and the
  // backdrop over several pixels. Estimate both from uncontaminated samples.
  const inset = Math.max(5, Math.round(radius * 0.48));
  const stride = Math.max(1, Math.round(radius / 6));
  const clamp = (value) => Math.max(0, Math.min(1, value));
  const result = new Uint8ClampedArray(data);
  for (let p = 0; p < n; p++) {
    const i = p * 4;
    const outside = labels[p] === 1;
    const spill = data[i + hi] - data[i + lo];
    const fringe = !outside && spill > 44 && depth[p] < radius * 1.5 && (!matte || matte[i + 3] < 251);
    if (labels[p] === 4 || (!fringe && depth[p] > inset * 1.5)) {
      if (outside) result[i + 3] = 0;
      continue;
    }
    const x = p % width,
      y = (p / width) | 0;
    // Reach beyond fine strands to sample the opaque hair underneath.
    const reach = matte ? 9 : 6;
    const left = -Math.min(reach, Math.floor(x / stride));
    const right = Math.min(reach, Math.floor((width - 1 - x) / stride));
    const top = -Math.min(reach, Math.floor(y / stride));
    const bottom = Math.min(reach, Math.floor((height - 1 - y) / stride));
    let br = 0,
      bg = 0,
      bb = 0,
      weights = 0;
    for (let v = top; v <= bottom; v++)
      for (let u = left; u <= right; u++) {
        const q = p + (v * width + u) * stride;
        if (labels[q] !== 1 || depth[q] < inset) continue;
        const weight = 1 / (4 + u * u + v * v);
        weights += weight;
        br += weight * data[4 * q];
        bg += weight * data[4 * q + 1];
        bb += weight * data[4 * q + 2];
      }
    if (!weights && (fringe || matte)) {
      // In narrow gaps between strands the nearest background can be mixed.
      [br, bg, bb] = ref;
      weights = 1;
    }
    if (!weights) {
      if (outside) result[i + 3] = 0;
      continue;
    }
    br /= weights;
    bg /= weights;
    bb /= weights;
    const dr = data[i] - br,
      dg = data[i + 1] - bg,
      db = data[i + 2] - bb;
    let fr = 0,
      fg = 0,
      fb = 0,
      coverage = 0;
    weights = 0;
    // Prefer samples that explain this pixel as a blend with the backdrop.
    // At a temple, a nearby skin sample should not paint over a dark hair.
    for (let v = top; v <= bottom; v++)
      for (let u = left; u <= right; u++) {
        const q = p + (v * width + u) * stride;
        if (labels[q] !== 2 || depth[q] < inset) continue;
        const j = 4 * q;
        const r = data[j] - br,
          g = data[j + 1] - bg,
          b = data[j + 2] - bb;
        const a = clamp((dr * r + dg * g + db * b) / Math.max(1, r * r + g * g + b * b));
        const error = (dr - a * r) ** 2 + (dg - a * g) ** 2 + (db - a * b) ** 2;
        const weight = 1 / ((4 + u * u + v * v) * (225 + error) ** 2);
        weights += weight;
        fr += weight * data[j];
        fg += weight * data[j + 1];
        fb += weight * data[j + 2];
        coverage += weight * a;
      }
    if (!weights) {
      if (matte) {
        // A detached wisp can be too far from any opaque foreground sample.
        // Invert the background blend instead of leaving a solid blue speck.
        const a = clamp((matte[i + 3] - 24) / 207);
        result[i + 3] = data[i + 3] * a;
        result[i] = br + dr / Math.max(a, 0.18);
        result[i + 1] = bg + dg / Math.max(a, 0.18);
        result[i + 2] = bb + db / Math.max(a, 0.18);
      } else if (outside) result[i + 3] = 0;
      continue;
    }
    fr /= weights;
    fg /= weights;
    fb /= weights;
    coverage /= weights;
    const inner = outside ? 0 : clamp((depth[p] - inset * 0.45) / inset);
    const tint = clamp((spill - 44) / 24) * clamp((radius * 1.5 - depth[p]) / inset);
    const fade = inner * (1 - tint);
    // Keep wispy dark hair translucent. A broad semi-transparent border on
    // pale skin or clothing would instead tint it with the new backdrop.
    const dark = clamp((135 - (fr + fg + fb) / 3) / 55);
    const a = clamp((coverage - 0.24 + 0.19 * dark) / (0.55 + 0.36 * dark));
    const local = a + inner * (1 - a) * (1 - dark * tint * 0.45);
    // Follow the model at normal edges and the higher resolution source
    // where individual dark strands are thinner than a model pixel.
    const model = matte ? clamp((matte[i + 3] - 38) / 179) : local;
    const detail = 0.32 + dark * 0.42;
    result[i + 3] = data[i + 3] * (model + (local - model) * detail);
    result[i] = fr + fade * (data[i] - fr);
    result[i + 1] = fg + fade * (data[i + 1] - fg);
    result[i + 2] = fb + fade * (data[i + 2] - fb);
    if (matte && dark > 0) {
      // Reduce reflected studio colour on dark edge pixels without changing
      // their brightness. Taper off inside the subject.
      const luma = 0.299 * result[i] + 0.587 * result[i + 1] + 0.114 * result[i + 2];
      const reflected = clamp((result[i + hi] - result[i + lo] - 8) / 36);
      const strength = dark * reflected * clamp(1 - depth[p] / (inset * 1.5));
      for (let c = 0; c < 3; c++) result[i + c] += strength * (luma - result[i + c]);
    }
  }
  // Reuse the caller’s scratch ImageData. The canvas still holds the original.
  const output = data;
  // Smooth isolated JPEG specks along the contour in premultiplied colour.
  for (let p = 0; p < n; p++) {
    const i = 4 * p;
    if (
      labels[p] === 4 ||
      depth[p] >= inset ||
      p < width ||
      p >= n - width - 1 ||
      p % width === 0 ||
      (p + 1) % width === 0 ||
      (result[i + 3] === 255 && depth[p] > inset / 2)
    ) {
      for (let c = 0; c < 4; c++) output[i + c] = result[i + c];
      continue;
    }
    let a = 0,
      r = 0,
      g = 0,
      b = 0;
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const j = i + 4 * (dy * width + dx);
        const weight = (dx ? 1 : 4) * (dy ? 1 : 4) * result[j + 3];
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
    output[i + 3] = a / 36;
  }
  return output;
}

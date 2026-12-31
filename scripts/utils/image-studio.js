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
export function repairBounds(mask) {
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

import { captionLayout, readCaption } from "./caption-reader.js";
import { canvas2d, release } from "./image-studio.js";

// Locate a separate white music-note badge and the adjoining single-line ID.
// Do not erase an entire text row just because it happens to be near an edge.
export function locateBadge(data, w, h) {
  const ink = new Uint8Array(w * h);
  for (let p = 0; p < ink.length; p++) {
    const i = p * 4;
    if (Math.min(data[i], data[i + 1], data[i + 2]) > 170 && data[i + 3] > 230) ink[p] = 1;
  }
  const visited = ink.slice(),
    queue = new Int32Array(w * h);
  for (let p = 0; p < ink.length; p++) {
    if (!visited[p]) continue;
    let l = w,
      t = h,
      r = 0,
      b = 0,
      count = 1;
    queue[0] = p;
    visited[p] = 0;
    for (let head = 0; head < count; head++) {
      const q = queue[head],
        x = q % w,
        y = (q / w) | 0;
      l = Math.min(x, l);
      r = Math.max(x, r);
      t = Math.min(y, t);
      b = Math.max(y, b);
      for (const k of [q - 1, q + 1, q - w, q + w, q - w - 1, q - w + 1, q + w - 1, q + w + 1])
        if (visited[k] && Math.abs((k % w) - x) <= 1) {
          queue[count++] = k;
          visited[k] = 0;
        }
    }
    const s = b - t + 1,
      aspect = (r - l + 1) / s;
    if (
      s < 18 ||
      s > 160 ||
      s > h * 0.6 ||
      aspect < 0.75 ||
      aspect > 1.05 ||
      count < s * s * 0.21 ||
      count > s * s * 0.54
    )
      continue;
    // Test the stem, foot and counter of the note in normalized coordinates.
    const at = (x, y) => ink[(t + Math.round(y * (s - 1))) * w + l + Math.round(x * (r - l))];
    if (
      !at(0.57, 0.12) ||
      !at(0.58, 0.48) ||
      !at(0.1, 0.7) ||
      !at(0.32, 0.94) ||
      at(0.15, 0.2) ||
      at(0.32, 0.7) ||
      at(0.86, 0.7)
    )
      continue;
    let start = -1,
      end = -1;
    for (let x = r + 1; x < w; x++) {
      if (x - (end < 0 ? r : end) > s * 0.75) break;
      for (let y = t; y <= b; y++)
        if (ink[y * w + x]) {
          if (start < 0) start = x;
          end = x;
          break;
        }
    }
    if (start - r < s * 0.12 || end - start < s * 3 || end - start > s * 22) continue;
    const rowCount = (y) => {
      let n = 0;
      for (let x = start; x <= end; x++) n += ink[y * w + x];
      return n;
    };
    let top = t;
    while (top > 0 && rowCount(top - 1) > 1 && top > t - s) top--;
    return { l, r, t, b, start, end, top, s, ink };
  }
  return null;
}

// Fit a protected line using the visible parts of its strokes. The templates
// are used as masks only, never to replace the picture with freshly typeset text.
function fitCaption(badge, w, h, text) {
  const { start, top, s, ink, end } = badge;
  const chars = Array.from(text);
  if (chars.length > 20 || chars.length < 2 || s > 104) return null;
  const ctx = canvas2d(s * 2, s * 2);
  let best = null;
  try {
    for (const font of ['"PingFang SC"', '"Heiti SC"', "sans-serif"]) {
      for (let size = Math.round(s * 0.8); size <= s * 1.12; size++) {
        if (start + size * chars.length > end + s * 0.5) continue;
        let total = 0,
          glyphs = [];
        for (let k = 0; k < chars.length; k++) {
          ctx.clearRect(0, 0, s * 2, s * 2);
          ctx.font = "400 " + size + "px " + font;
          ctx.fillText(chars[k], s * 0.25, s * 1.25);
          const alpha = ctx.getImageData(0, 0, s * 2, s * 2).data;
          const pts = [];
          let left = s * 2,
            topY = s * 2,
            right = 0;
          for (let p = 0; p < alpha.length / 4; p++) {
            if (alpha[4 * p + 3] < 96) continue;
            const x = p % (2 * s),
              y = (p / (2 * s)) | 0;
            left = Math.min(left, x);
            topY = Math.min(topY, y);
            right = Math.max(right, x);
            pts.push(y * w + x);
          }
          if (!pts.length) return null;
          const x0 = Math.round(start + size * (k + 0.5) - (left + right) / 2),
            y0 = top - topY;
          let score = -Infinity,
            pos;
          const radius = Math.ceil(s * 0.14);
          const stride = Math.max(1, Math.floor(pts.length / 300));
          for (let dy = -radius; dy <= radius; dy++)
            for (let dx = -radius; dx <= radius; dx++) {
              const off = (y0 + dy) * w + x0 + dx;
              let hits = 0;
              for (let i = 0; i < pts.length; i += stride) hits += ink[off + pts[i]] || 0;
              const match = hits / Math.ceil(pts.length / stride) - 0.003 * (Math.abs(dx) + Math.abs(dy));
              if (match > score) {
                score = match;
                pos = { x: x0 + dx, y: y0 + dy };
              }
            }
          total += score;
          glyphs.push({ ...pos, alpha, score });
        }
        if (!best || total > best.total) best = { total, glyphs };
      }
    }
  } finally {
    release(ctx.canvas);
  }
  if (!best || best.total < chars.length * 0.73 || best.glyphs.some((g) => g.score < 0.52)) return null;
  const protect = new Uint8ClampedArray(w * h);
  for (const { x, y, alpha } of best.glyphs) {
    for (let p = 0; p < alpha.length / 4; p++) {
      const u = x + (p % (2 * s)),
        v = y + Math.floor(p / (2 * s));
      if (u < 0 || u >= w || v < 0 || v >= h) continue;
      const q = v * w + u;
      protect[q] = Math.max(protect[q], alpha[p * 4 + 3]);
    }
  }
  return protect;
}

export function cleanBadge(image, badge, text) {
  const { width: w, height: h, data } = image;
  const { l, t, b, start, end, top, s, ink } = badge;
  const protect = text ? fitCaption(badge, w, h, text) : null;
  if (!protect && (text || top < t - s * 0.1))
    throw Error("无法可靠分离字幕和水印，已保留原图。");
  // Sample vertically, so that frames, panel dividers and window edges
  // passing behind a horizontal stamp stay aligned.
  const pad = Math.max(2, Math.round(s * 0.06));
  // Mark bright ink outside the caption. Leave strokes away from the ID untouched.
  const opacity = new Uint8Array(w * h);
  for (let y = t - 1; y <= b; y++)
    for (let x = l; x <= end; x++) {
      const p = y * w + x;
      if (y < 0 || !ink[p] || (protect && protect[p] > 125)) continue;
      if (protect && x >= start && y < t + s * 0.06) continue;
      for (let j = -pad * 2; j <= pad * 2; j++)
        for (let i = -pad * 2; i <= pad * 2; i++) {
          if (x + i < 0 || x + i >= w || y + j < 0 || y + j >= h) continue;
          const q = p + j * w + i,
            strength = Math.min(1, 2 - Math.hypot(i, j) / pad);
          opacity[q] = Math.max(opacity[q], 255 * strength);
        }
    }
  const sample = (x, y, c) => {
    let total = 0,
      count = 0;
    for (let j = Math.max(0, y - 1); j <= Math.min(h - 1, y + 1); j++) {
      if (ink[j * w + x]) continue;
      total += data[4 * (j * w + x) + c];
      count++;
    }
    return count ? total / count : data[4 * (y * w + x) + c];
  };
  const a = Math.max(0, top - pad),
    z = Math.min(h - 1, b + pad + 2);
  for (let x = Math.max(0, l - pad * 2); x <= Math.min(w - 1, end + pad * 2); x++) {
    const upper = [0, 1, 2].map((c) => sample(x, a, c)),
      lower = [0, 1, 2].map((c) => sample(x, z, c));
    for (let y = Math.max(0, t - pad * 2); y <= Math.min(h - 1, b + pad * 2); y++) {
      const p = y * w + x;
      const feather = opacity[p] / 255;
      if (!feather) continue;
      const mix = Math.max(0, Math.min(1, (y - a) / (z - a)));
      let keep = 0;
      if (protect) {
        let max = 0,
          blur = 0;
        for (let j = -1; j <= 1; j++)
          for (let i = -1; i <= 1; i++) {
            const val = protect[p + j * w + i] || 0;
            blur += val;
            max = Math.max(max, val);
          }
        keep = Math.min(1, (0.47 * protect[p] + (0.59 * blur) / 9 + 0.17 * max) / 255);
      }
      for (let c = 0; c < 3; c++) {
        const i = 4 * p + c;
        const bg = upper[c] * (1 - mix) + lower[c] * mix;
        const stroke = keep === 1 ? data[i] : Math.min(data[i] * 0.55 + 255 * 0.45, bg + (255 - bg) * keep);
        data[i] = data[i] + feather * (stroke - data[i]);
      }
    }
  }
  return image;
}

export async function subtitlePatch(source, instruction, signal, recognize) {
  const { width, height } = source;
  const explicit = /(?:保留|保护).*字幕/.test(instruction);
  if (!explicit && instruction && !/抖音|底部|下方|^(?:去掉|去除|移除|删除)?水印$/.test(instruction)) return null;
  const h = Math.min(height, Math.max(165, Math.round(height * 0.32)));
  if (width * h <= 3000000) {
    const y = height - h;
    const image = source.getContext("2d").getImageData(0, y, width, h);
    const badge = locateBadge(image.data, width, h);
    if (badge) {
      const { top, t, s } = badge;
      let line = "";
      if (top < t - s * 0.1) {
        const grid = captionLayout(badge, width);
        line = await readCaption(badge, width, signal, grid);
        signal?.throwIfAborted();
        if (!line && recognize) line = await recognize(badge, y, grid);
        signal?.throwIfAborted();
        if (grid && Array.from(line).length !== grid.count) line = "";
      }
      return { image: cleanBadge(image, badge, line), x: 0, y };
    }
  }
  if (explicit) throw Error("无法确认字幕和水印的位置，已保留原图。");
  return null;
}

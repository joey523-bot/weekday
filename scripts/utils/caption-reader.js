import { canvas2d, release } from "./image-studio.js";

// Estimate pitch from the neighboring unobstructed line, not the account ID.
// A line can be wider or shorter than the previous one, so count cells with
// visible ink above the ID before scoring their remaining strokes.
export function captionLayout({ top, start, end, ink, s, t }, w) {
  const hasInk = (y) => {
    let hits = 0;
    for (let x = start; x <= end; x++) if (ink[y * w + x] && ++hits >= 3) return true;
    return false;
  };
  let bottom = top - 1;
  while (bottom >= 0 && !hasInk(bottom)) bottom--;
  let first = bottom;
  while (first > 0 && hasInk(first - 1)) first--;
  const pitch = top - first;
  if (bottom < 0 || pitch < 0.72 * s || pitch > 1.3 * s || bottom - first < 0.6 * pitch) return null;
  let left = end,
    right = start;
  for (let y = first; y <= bottom; y++)
    for (let x = start; x <= end; x++) {
      if (!ink[y * w + x]) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
    }
  const columns = Math.round((right - left + 1) / pitch);
  if (columns < 2 || columns > 20) return null;
  const step = Math.round((right - left + 1 + pitch * 0.09) / columns);
  if (step < 20 || step > 72 || Math.abs(step - pitch) > pitch * 0.13) return null;
  let x0 = end,
    x1 = start;
  for (let y = top; y < t + s * 0.1; y++)
    for (let x = start; x <= end; x++)
      if (ink[y * w + x]) {
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
      }
  const count = Math.ceil((x1 - left + 1) / step);
  if (count < 2 || count > 20 || x0 > x1) return null;
  return { left, step, count };
}

// GB2312 first-level characters, rendered in batches using the device font.
// Store only the two strongest scores per position. No photo or font cache.
function characters() {
  const bytes = new Uint8Array(3755 * 2);
  for (let i = 0; i < 3755; i++) {
    bytes[2 * i] = 0xb0 + Math.floor(i / 94);
    bytes[2 * i + 1] = 0xa1 + (i % 94);
  }
  return new TextDecoder("gb18030").decode(bytes);
}

export async function readCaption(badge, w, signal, grid = captionLayout(badge, w)) {
  if (!grid || typeof document === "undefined") return "";
  const { ink, top } = badge;
  const { left, step, count } = grid;
  const pad = 5,
    tile = step + 2 * pad,
    cols = Math.min(20, Math.floor(1024 / tile));
  const chars = characters();
  const candidates = Array.from({ length: count }, () => ({ score: 0, second: 0, char: "" }));
  const ctx = canvas2d(tile * cols, tile * cols);
  try {
    ctx.font = "400 " + step + 'px "PingFang SC",sans-serif';
    const pts = new Int32Array(tile * tile);
    for (let block = 0; block < chars.length; block += cols * cols) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      signal?.throwIfAborted();
      ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
      const size = Math.min(chars.length - block, cols * cols);
      for (let i = 0; i < size; i++)
        ctx.fillText(chars[block + i], (i % cols) * tile + pad, Math.floor(i / cols) * tile + step + pad);
      const raster = ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height).data;
      for (let i = 0; i < size; i++) {
        const x0 = (i % cols) * tile + pad,
          y0 = Math.floor(i / cols) * tile + pad;
        let points = 0;
        for (let y = 0; y < tile - pad; y++)
          for (let x = 0; x < step; x++) {
            if (raster[4 * ((y0 + y) * ctx.canvas.width + x + x0) + 3] > 112) pts[points++] = y * w + x;
          }
        if (!points) continue;
        const stride = Math.max(1, Math.round((step * step) / 590));
        const samples = Math.ceil(points / stride);
        for (let k = 0; k < count; k++) {
          const baseY = top - Math.round(step * 0.24),
            baseX = left + k * step - 1;
          let best = 0;
          for (let dy = -2; dy <= 4; dy++)
            for (let dx = -3; dx <= 3; dx++) {
              const off = (baseY + dy) * w + baseX + dx;
              let hits = 0;
              for (let j = 0; j < points; j += stride) hits += ink[off + pts[j]] || 0;
              best = Math.max(best, hits);
            }
          // Penalize incidental matches to the overlaid strokes and very thin glyphs.
          const score = ((best / samples - 0.5) * Math.sqrt(points)) / step;
          const c = candidates[k];
          if (score > c.score) {
            c.second = c.score;
            c.score = score;
            c.char = chars[block + i];
          } else c.second = Math.max(c.second, score);
        }
      }
    }
  } finally {
    release(ctx.canvas);
  }
  if (
    candidates.some((c) => c.score < 0.11 || c.score - c.second < 0.005) ||
    candidates.reduce((sum, c) => sum + c.score - c.second, 0) / count < 0.018
  )
    return "";
  return candidates.map((c) => c.char).join("");
}

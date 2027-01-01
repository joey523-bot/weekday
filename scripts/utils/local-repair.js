// Align a generated candidate to the source before isolating the main change.
// The small comparison grid keeps memory independent of camera resolution.
import { canvas2d, release } from "./image-studio.js";

export function requestedSide(instruction) {
  const target = instruction.split(/保留|不要动|不改变|别动|不要改|[，。；,;]/)[0];
  const side = target.match(/([左右])(?:边|侧|方|面|端)/g);
  if (!side || side.some((s) => s[0] !== side[0][0])) return 0;
  return side[0][0] === "右" ? 1 : -1;
}

function displacement(src, dst, w, h) {
  const radius = Math.ceil(Math.min(w, h) * 0.028);
  let best = Infinity,
    offset = 0;
  for (let dy = -radius; dy <= radius; dy++)
    for (let dx = -radius; dx <= radius; dx++) {
      const delta = dy * w + dx;
      let cost = 0.01 * (dx * dx + dy * dy);
      for (let y = radius; y < h - radius; y += 4)
        for (let x = radius; x < w - radius; x += 4) {
          const i = 4 * (y * w + x) + 1;
          cost += Math.min(35, Math.abs(src[i] - dst[i + 4 * delta]));
        }
      if (cost < best) {
        best = cost;
        offset = delta;
      }
    }
  // Fit residual vertical scaling (e.g. a model adding top padding).
  const dy = Math.round(offset / w),
    dx = offset - dy * w;
  let slope = 0;
  best = Infinity;
  for (let change = -radius; change <= radius; change++) {
    let cost = Math.abs(change);
    for (let y = radius * 2; y < h - radius * 2; y += 3) {
      const shift = dx + Math.round(dy + (change * y) / h) * w;
      for (let x = radius; x < w - radius; x += 3) {
        const i = 4 * (y * w + x) + 1;
        cost += Math.min(35, Math.abs(src[i] - dst[i + 4 * shift]));
      }
    }
    if (cost < best) {
      best = cost;
      slope = change;
    }
  }
  return { dx, dy, slope };
}

export function changedRegion(src, dst, w, h, side) {
  const { dx, dy, slope } = displacement(src, dst, w, h);
  const n = w * h,
    active = new Uint8Array(n),
    queue = new Int32Array(n);
  const left = Math.max(0, -dx, side > 0 ? Math.ceil(w / 2) : 0);
  const right = Math.min(w, w - dx, side < 0 ? Math.floor(w / 2) : w);
  // Average signed changes so leaf texture and JPEG noise cancel.
  const deltaMap = new Float32Array(n);
  for (let y = Math.max(0, -dy); y < Math.min(h, h - dy); y++)
    for (let x = left; x < right; x++) {
      const offset = dx + Math.round(dy + (slope * y) / h) * w;
      const p = y * w + x,
        i = p * 4,
        j = i + offset * 4;
      if (j < 0 || j >= dst.length) continue;
      const change = src[i] - dst[j] + (src[i + 1] - dst[j + 1]) + (src[i + 2] - dst[j + 2]);
      deltaMap[p] = change;
    }
  for (let y = 3; y < h - 3; y++)
    for (let x = Math.max(left, 3); x < Math.min(right, w - 3); x++) {
      const p = y * w + x;
      let sum = 0;
      for (let v = -3; v <= 3; v++) for (let u = -3; u <= 3; u++) sum += deltaMap[p + v * w + u];
      if (Math.abs(sum) > 49 * 88) active[p] = 1;
    }
  // Join nearby changes, leaving isolated shifts in foliage and faces out.
  const reach = Math.max(2, Math.round(Math.min(w, h) / 70));
  let size = 0,
    best;
  for (let i = 0; i < n; i++) {
    if (!active[i]) continue;
    let count = 1;
    queue[0] = i;
    active[i] = 0;
    for (let head = 0; head < count; head++) {
      const p = queue[head],
        px = p % w;
      for (let r = -reach; r <= reach; r++) {
        const start = p + r * w;
        for (let q = start - reach; q <= start + reach; q++) {
          if (!active[q] || Math.abs((q % w) - px) > reach) continue;
          active[q] = 0;
          queue[count++] = q;
        }
      }
    }
    if (count > size) {
      size = count;
      best = queue.slice(0, count);
    }
  }
  if (size < n * 0.001 || size > (right - left) * h * 0.5)
    throw Error("没有定位到单独的消除区域，请涂抹目标后重试。");
  // Distance to the changed pixels. Preserve untouched pixels exactly.
  const distance = new Uint16Array(n).fill(65534);
  for (const p of best) distance[p] = 0;
  for (let p = 0; p < n; p++)
    distance[p] = Math.min(distance[p], p % w ? distance[p - 1] + 1 : 65535, p >= w ? distance[p - w] + 1 : 65535);
  for (let p = n - 1; p >= 0; p--)
    distance[p] = Math.min(
      distance[p],
      (p + 1) % w ? distance[p + 1] + 1 : 65535,
      p + w < n ? distance[p + w] + 1 : 65535,
    );
  const alpha = new Uint8ClampedArray(n);
  for (let p = 0; p < n; p++) {
    const x = p % w;
    if (x >= left && x < right) alpha[p] = (255 * (5 * reach - distance[p])) / (2.3 * reach);
  }
  return { alpha, dx, dy, slope };
}

export function compositeRemoval(source, candidate, output, instruction) {
  const { width, height } = source;
  const scale = Math.min(1, 480 / Math.max(width, height));
  const w = Math.round(width * scale),
    h = Math.round(height * scale);
  if (Math.min(w, h) < 12) throw Error("照片太小，无法定位消除区域。");
  const sample = canvas2d(w, h);
  try {
    const pixels = (image) => {
      sample.clearRect(0, 0, w, h);
      sample.drawImage(image, 0, 0, w, h);
      return sample.getImageData(0, 0, w, h);
    };
    const original = pixels(source),
      patch = pixels(candidate);
    const side = requestedSide(instruction);
    const { alpha, dx, dy, slope } = changedRegion(original.data, patch.data, w, h, side);
    for (let p = 0; p < alpha.length; p++) patch.data[4 * p + 3] = alpha[p];
    sample.putImageData(patch, 0, 0);
    output.save();
    if (side) {
      output.beginPath();
      output.rect(side > 0 ? Math.ceil(width / 2) : 0, 0, Math.floor(width / 2), height);
      output.clip();
    }
    output.drawImage(candidate, (-dx * width) / w, (-dy * height) / h, width, height - (slope * height) / h);
    output.globalCompositeOperation = "destination-in";
    output.drawImage(sample.canvas, 0, 0, width, height);
    output.restore();
    output.globalCompositeOperation = "destination-over";
    output.drawImage(source, 0, 0);
    output.globalCompositeOperation = "source-over";
  } finally {
    release(sample.canvas);
  }
}

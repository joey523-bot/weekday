export const WATERMARK_PRESETS = [
  { id: "meme", label: "去水印・保留原配文" },
  { id: "corner", label: "仅去角落水印" },
  { id: "all", label: "去除全部文字与水印" }
];

export function fitImageDimensions(width, height, maxEdge = 2048) {
  const w = Math.max(1, Math.round(Number(width) || 1));
  const h = Math.max(1, Math.round(Number(height) || 1));
  const longest = Math.max(w, h);
  if (longest <= maxEdge) return { width: w, height: h };
  const ratio = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(w * ratio)),
    height: Math.max(1, Math.round(h * ratio))
  };
}

/**
 * Pure client-side multi-scale pyramid SOR harmonic inpainting.
 * Operates strictly on the bounding box around painted mask pixels so it runs
 * in milliseconds on iPhone Safari without uploading any image data.
 *
 * Returns a new Uint8ClampedArray (length = width * height * 4) or null if mask is empty.
 */
export function localInpaintPixels(imgData, maskData, width, height, { addGrain = true } = {}) {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y += 1) {
    const rowOff = y * width;
    for (let x = 0; x < width; x += 1) {
      if (maskData[(rowOff + x) * 4 + 3] > 20) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null;

  const span = Math.max(maxX - minX, maxY - minY);
  const pad = Math.min(48, Math.max(24, Math.round(span * 0.25)));
  const x0 = Math.max(0, minX - pad);
  const y0 = Math.max(0, minY - pad);
  const x1 = Math.min(width - 1, maxX + pad);
  const y1 = Math.min(height - 1, maxY + pad);
  const rw = x1 - x0 + 1;
  const rh = y1 - y0 + 1;

  const rgb = new Float32Array(rw * rh * 3);
  const mask = new Uint8Array(rw * rh);

  for (let y = 0; y < rh; y += 1) {
    for (let x = 0; x < rw; x += 1) {
      const si = ((y0 + y) * width + (x0 + x)) * 4;
      const di = y * rw + x;
      rgb[di * 3] = imgData[si];
      rgb[di * 3 + 1] = imgData[si + 1];
      rgb[di * 3 + 2] = imgData[si + 2];
      mask[di] = maskData[si + 3] > 20 ? 1 : 0;
    }
  }

  // Dilate mask by 2px to cover anti-aliased edges around watermarks
  const mDil = new Uint8Array(mask);
  for (let pass = 0; pass < 2; pass += 1) {
    const src = new Uint8Array(mDil);
    for (let y = 1; y < rh - 1; y += 1) {
      for (let x = 1; x < rw - 1; x += 1) {
        const i = y * rw + x;
        if (src[i] || src[i - 1] || src[i + 1] || src[i - rw] || src[i + rw]) {
          mDil[i] = 1;
        }
      }
    }
  }

  // Build coarse-to-fine pyramid
  const levels = [{ w: rw, h: rh, rgb, m: mDil }];
  while (levels[levels.length - 1].w > 24 && levels[levels.length - 1].h > 24 && levels.length < 5) {
    const prev = levels[levels.length - 1];
    const nw = Math.max(2, prev.w >> 1);
    const nh = Math.max(2, prev.h >> 1);
    const nrgb = new Float32Array(nw * nh * 3);
    const nm = new Uint8Array(nw * nh);

    for (let y = 0; y < nh; y += 1) {
      for (let x = 0; x < nw; x += 1) {
        let sr = 0;
        let sg = 0;
        let sb = 0;
        let valid = 0;
        for (let dy = 0; dy < 2; dy += 1) {
          const py = Math.min(prev.h - 1, y * 2 + dy);
          for (let dx = 0; dx < 2; dx += 1) {
            const px = Math.min(prev.w - 1, x * 2 + dx);
            const pi = py * prev.w + px;
            if (!prev.m[pi]) {
              sr += prev.rgb[pi * 3];
              sg += prev.rgb[pi * 3 + 1];
              sb += prev.rgb[pi * 3 + 2];
              valid += 1;
            }
          }
        }
        const ni = y * nw + x;
        if (valid > 0) {
          nrgb[ni * 3] = sr / valid;
          nrgb[ni * 3 + 1] = sg / valid;
          nrgb[ni * 3 + 2] = sb / valid;
          nm[ni] = 0;
        } else {
          nm[ni] = 1;
        }
      }
    }
    levels.push({ w: nw, h: nh, rgb: nrgb, m: nm });
  }

  function solveSOR(lvl, iters, omega) {
    const { w, h, rgb: buf, m } = lvl;
    for (let it = 0; it < iters; it += 1) {
      for (let y = 0; y < h; y += 1) {
        const yUp = y > 0 ? y - 1 : 0;
        const yDn = y < h - 1 ? y + 1 : h - 1;
        for (let x = 0; x < w; x += 1) {
          const idx = y * w + x;
          if (!m[idx]) continue;
          const xLt = x > 0 ? x - 1 : 0;
          const xRt = x < w - 1 ? x + 1 : w - 1;
          const iU = (yUp * w + x) * 3;
          const iD = (yDn * w + x) * 3;
          const iL = (y * w + xLt) * 3;
          const iR = (y * w + xRt) * 3;
          const iC = idx * 3;
          for (let c = 0; c < 3; c += 1) {
            const avg = 0.25 * (buf[iU + c] + buf[iD + c] + buf[iL + c] + buf[iR + c]);
            buf[iC + c] = buf[iC + c] + omega * (avg - buf[iC + c]);
          }
        }
      }
    }
  }

  // Onion-peel initialization at coarsest scale
  const coarsest = levels[levels.length - 1];
  const known = new Uint8Array(coarsest.w * coarsest.h);
  for (let i = 0; i < known.length; i += 1) known[i] = coarsest.m[i] ? 0 : 1;

  for (let step = 0; step < Math.max(coarsest.w, coarsest.h); step += 1) {
    let remaining = 0;
    const nextKnown = new Uint8Array(known);
    for (let y = 0; y < coarsest.h; y += 1) {
      for (let x = 0; x < coarsest.w; x += 1) {
        const idx = y * coarsest.w + x;
        if (known[idx]) continue;
        let sr = 0;
        let sg = 0;
        let sb = 0;
        let cnt = 0;
        if (x > 0 && known[idx - 1]) {
          sr += coarsest.rgb[(idx - 1) * 3];
          sg += coarsest.rgb[(idx - 1) * 3 + 1];
          sb += coarsest.rgb[(idx - 1) * 3 + 2];
          cnt += 1;
        }
        if (x + 1 < coarsest.w && known[idx + 1]) {
          sr += coarsest.rgb[(idx + 1) * 3];
          sg += coarsest.rgb[(idx + 1) * 3 + 1];
          sb += coarsest.rgb[(idx + 1) * 3 + 2];
          cnt += 1;
        }
        if (y > 0 && known[idx - coarsest.w]) {
          sr += coarsest.rgb[(idx - coarsest.w) * 3];
          sg += coarsest.rgb[(idx - coarsest.w) * 3 + 1];
          sb += coarsest.rgb[(idx - coarsest.w) * 3 + 2];
          cnt += 1;
        }
        if (y + 1 < coarsest.h && known[idx + coarsest.w]) {
          sr += coarsest.rgb[(idx + coarsest.w) * 3];
          sg += coarsest.rgb[(idx + coarsest.w) * 3 + 1];
          sb += coarsest.rgb[(idx + coarsest.w) * 3 + 2];
          cnt += 1;
        }
        if (cnt > 0) {
          coarsest.rgb[idx * 3] = sr / cnt;
          coarsest.rgb[idx * 3 + 1] = sg / cnt;
          coarsest.rgb[idx * 3 + 2] = sb / cnt;
          nextKnown[idx] = 1;
        } else {
          remaining += 1;
        }
      }
    }
    known.set(nextKnown);
    if (remaining === 0) break;
  }
  solveSOR(coarsest, 120, 1.5);

  // Coarse-to-fine upsample & refine
  for (let l = levels.length - 2; l >= 0; l -= 1) {
    const fine = levels[l];
    const coarse = levels[l + 1];
    for (let y = 0; y < fine.h; y += 1) {
      const cy = Math.min(coarse.h - 1, y / 2);
      const cy0 = Math.floor(cy);
      const cy1 = Math.min(coarse.h - 1, cy0 + 1);
      const fy = cy - cy0;
      for (let x = 0; x < fine.w; x += 1) {
        const idx = y * fine.w + x;
        if (!fine.m[idx]) continue;
        const cx = Math.min(coarse.w - 1, x / 2);
        const cx0 = Math.floor(cx);
        const cx1 = Math.min(coarse.w - 1, cx0 + 1);
        const fx = cx - cx0;
        const i00 = (cy0 * coarse.w + cx0) * 3;
        const i10 = (cy0 * coarse.w + cx1) * 3;
        const i01 = (cy1 * coarse.w + cx0) * 3;
        const i11 = (cy1 * coarse.w + cx1) * 3;
        for (let c = 0; c < 3; c += 1) {
          const top = coarse.rgb[i00 + c] * (1 - fx) + coarse.rgb[i10 + c] * fx;
          const bot = coarse.rgb[i01 + c] * (1 - fx) + coarse.rgb[i11 + c] * fx;
          fine.rgb[idx * 3 + c] = top * (1 - fy) + bot * fy;
        }
      }
    }
    solveSOR(fine, l === 0 ? 75 : 65, 1.65);
  }

  // Subtle surrounding micro-grain matching so inpainted patches look natural
  let grainAmp = 0;
  if (addGrain) {
    let diffSum = 0;
    let ringCount = 0;
    for (let y = 1; y < rh - 1; y += 1) {
      for (let x = 1; x < rw - 1; x += 1) {
        const i = y * rw + x;
        if (!mDil[i] && (mDil[i - 1] || mDil[i + 1] || mDil[i - rw] || mDil[i + rw])) {
          const lumC = (rgb[i * 3] + rgb[i * 3 + 1] + rgb[i * 3 + 2]) / 3;
          const j = i + (mDil[i - 1] ? 1 : -1);
          const lumN = (rgb[j * 3] + rgb[j * 3 + 1] + rgb[j * 3 + 2]) / 3;
          diffSum += Math.abs(lumC - lumN);
          ringCount += 1;
        }
      }
    }
    grainAmp = Math.min(4.0, ringCount > 0 ? (diffSum / ringCount) * 0.4 : 0);
  }

  const out = new Uint8ClampedArray(imgData);
  for (let y = 0; y < rh; y += 1) {
    for (let x = 0; x < rw; x += 1) {
      const i = y * rw + x;
      if (!mDil[i]) continue;
      const di = ((y0 + y) * width + (x0 + x)) * 4;
      const n = grainAmp > 0 ? (Math.random() - 0.5) * 2 * grainAmp : 0;
      out[di] = Math.max(0, Math.min(255, Math.round(rgb[i * 3] + n)));
      out[di + 1] = Math.max(0, Math.min(255, Math.round(rgb[i * 3 + 1] + n)));
      out[di + 2] = Math.max(0, Math.min(255, Math.round(rgb[i * 3 + 2] + n)));
    }
  }
  return out;
}

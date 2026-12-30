// Multiscale patch synthesis. Keep a field of displacements into known pixels,
// refine it from the coarsest scale and combine overlapping patches by voting.
// Work on a copy: the final composition always uses the original selection.
export function localInpaintPixels(input, mask, width, height) {
  const holes = new Uint8Array(width * height);
  let total = 0;
  for (let i = 0; i < holes.length; i++)
    if (mask[4 * i + 3]) {
      holes[i] = 1;
      total++;
    }
  if (!total || total >= holes.length * 0.94) return null;
  let seed = 3569;
  function random(n) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return Math.floor((seed / 4294967296) * n);
  }
  function fill(rgb, missing, w, h) {
    const length = w * h;
    const known = [],
      targets = [];
    for (let i = 0; i < length; i++) (missing[i] ? targets : known).push(i);
    const offsets = new Int32Array(length);
    const smallW = Math.ceil(w / 2),
      smallH = Math.ceil(h / 2);
    const coarse = Math.min(w, h) > 28 && targets.length > 40;
    if (coarse) {
      const pixels = new Uint8ClampedArray(smallW * smallH * 4);
      const gaps = new Uint8Array(smallW * smallH);
      for (let i = 0; i < gaps.length; i++) {
        const x = (i % smallW) * 2,
          y = Math.floor(i / smallW) * 2;
        let r = 0,
          g = 0,
          b = 0,
          n = 0;
        for (let dy = 0; dy < 2 && y + dy < h; dy++)
          for (let dx = 0; dx < 2 && x + dx < w; dx++) {
            const j = (y + dy) * w + x + dx;
            if (missing[j]) continue;
            n++;
            r += rgb[j * 4];
            g += rgb[j * 4 + 1];
            b += rgb[j * 4 + 2];
          }
        if (!n) gaps[i] = 1;
        else {
          pixels[i * 4] = r / n;
          pixels[i * 4 + 1] = g / n;
          pixels[i * 4 + 2] = b / n;
        }
      }
      const field = fill(pixels, gaps, smallW, smallH);
      for (const i of targets) {
        const x = i % w,
          y = Math.floor(i / w),
          j = (y >> 1) * smallW + (x >> 1);
        const k = j + field[j];
        offsets[i] = 2 * ((Math.floor(k / smallW) - Math.floor(j / smallW)) * w + (k % smallW) - (j % smallW));
        for (let c = 0; c < 3; c++) rgb[i * 4 + c] = pixels[j * 4 + c];
      }
    } else {
      // Seed from the nearest boundary along both axes.
      const distance = new Int32Array(length);
      distance.fill(length + 1);
      for (const i of known) distance[i] = 0;
      function relax(i, j) {
        if (distance[j] + 1 < distance[i]) {
          distance[i] = distance[j] + 1;
          offsets[i] = j + offsets[j] - i;
        }
      }
      for (const i of targets) {
        if (i % w) relax(i, i - 1);
        if (i >= w) relax(i, i - w);
      }
      for (let t = targets.length - 1; t >= 0; t--) {
        const i = targets[t];
        if (i % w < w - 1) relax(i, i + 1);
        if (i + w < length) relax(i, i + w);
        for (let c = 0; c < 3; c++) rgb[i * 4 + c] = rgb[(i + offsets[i]) * 4 + c];
      }
    }
    if (!known.length || !targets.length) return offsets;
    // A clipped subject leaves no context on one side. Continue the intact
    // columns/rows into that gap so straight lines are not bent around it.
    function extend(start, stride, span) {
      if (!missing[start]) return;
      let end = 1;
      while (end < span && missing[start + end * stride]) end++;
      if (end + 2 >= span) return;
      for (let i = 0; i < end; i++) {
        const dst = start + i * stride;
        const src = start + (end + Math.min(end - i, span - end - 1)) * stride;
        if (missing[src]) continue;
        if (!coarse) offsets[dst] = src - dst;
        const mix = coarse ? 0.14 : 0.94;
        for (let c = 0; c < 3; c++) rgb[dst * 4 + c] = rgb[src * 4 + c] * mix + rgb[dst * 4 + c] * (1 - mix);
      }
    }
    for (let y = 0; y < h; y++) {
      extend(y * w, 1, w);
      extend(y * w + w - 1, -1, w);
    }
    for (let x = 0; x < w; x++) {
      extend(x, w, h);
      extend((h - 1) * w + x, -w, h);
    }
    const radius = 2,
      rounds = !coarse ? 12 : w * h < 90000 ? 6 : 3;
    const sums = new Float32Array(length * 4);
    const max = Math.max(w, h);
    for (let round = 0; round < rounds; round++) {
      const step = round % 2 ? -1 : 1;
      sums.fill(0);
      for (let t = 0; t < targets.length; t++) {
        const i = targets[step > 0 ? t : targets.length - 1 - t],
          x = i % w,
          y = Math.floor(i / w);
        let best = Infinity,
          donor = -1;
        function consider(j) {
          if (j === donor || j < 0 || j >= length || missing[j]) return;
          const u = j % w,
            v = Math.floor(j / w);
          let cost = (50 * ((x - u) ** 2 + (y - v) ** 2)) / (max * max);
          for (let dy = -radius; dy <= radius; dy += 2)
            for (let dx = -radius; dx <= radius; dx += 2) {
              if (x + dx < 0 || x + dx >= w || y + dy < 0 || y + dy >= h) continue;
              const a = i + dy * w + dx,
                b = j + dy * w + dx;
              if (u + dx < 0 || u + dx >= w || v + dy < 0 || v + dy >= h || missing[b]) cost += 9000;
              else {
                const dr = rgb[a * 4] - rgb[b * 4],
                  dg = rgb[a * 4 + 1] - rgb[b * 4 + 1],
                  db = rgb[a * 4 + 2] - rgb[b * 4 + 2];
                cost += (dr * dr + dg * dg + db * db) * (missing[a] ? 1 : 4);
              }
              if (cost >= best) return;
            }
          best = cost;
          donor = j;
        }
        consider(i + offsets[i]);
        if (x - step >= 0 && x - step < w) consider(i + offsets[i - step]);
        if (y - step >= 0 && y - step < h) consider(i + offsets[i - step * w]);
        if (donor < 0 || round === 0) consider(known[random(known.length)]);
        for (let range = round === 0 ? max : Math.min(24, max); range >= 2; range >>= 1) {
          const dx = random(2 * range + 1) - range,
            dy = random(2 * range + 1) - range;
          const anchor = donor < 0 ? i : donor;
          if (round === 0) {
            consider(i + dy * w);
            if (x + dx >= 0 && x + dx < w) consider(i + dx);
          }
          if ((anchor % w) + dx >= 0 && (anchor % w) + dx < w) consider(anchor + dx + dy * w);
        }
        if (donor < 0) continue;
        offsets[i] = donor - i;
        const weight = 1 / (1 + best / 1200),
          u = donor % w;
        for (let dy = -radius; dy <= radius; dy++)
          for (let dx = -radius; dx <= radius; dx++) {
            const a = i + dy * w + dx,
              b = donor + dy * w + dx;
            if (
              x + dx < 0 ||
              x + dx >= w ||
              u + dx < 0 ||
              u + dx >= w ||
              !missing[a] ||
              b < 0 ||
              b >= length ||
              missing[b]
            )
              continue;
            for (let c = 0; c < 3; c++) sums[4 * a + c] += rgb[4 * b + c] * weight;
            sums[4 * a + 3] += weight;
          }
      }
      for (const i of targets)
        if (sums[i * 4 + 3]) {
          for (let c = 0; c < 3; c++) rgb[i * 4 + c] = sums[i * 4 + c] / sums[i * 4 + 3];
        }
    }
    return offsets;
  }
  const out = input.slice();
  fill(out, holes, width, height);
  return out;
}

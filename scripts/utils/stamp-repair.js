// A text stamp on sky or a studio backdrop can be filled without inventing
// details. Reject the fit if an object crosses the patch or the texture varies.
function fitPatch(image, brush) {
  const { width: w, height: h, data } = image;
  const n = w * h;
  const pad = Math.max(3, Math.round(h / 14));
  if (w < 45 || h < 20 || n > 1500000 || pad * 4 > w) return false;
  const corner = (x, y) => {
    const channels = [[], [], []];
    for (let v = y; v < y + pad; v++)
      for (let u = x; u < x + pad; u++) {
        const i = 4 * (v * w + u);
        for (let c = 0; c < 3; c++) channels[c].push(data[i + c]);
      }
    return channels.map(
      (values) => values.sort((a, b) => a - b)[values.length >> 1],
    );
  };
  const tl = corner(0, 0),
    tr = corner(w - pad, 0);
  const bl = corner(0, h - pad),
    br = corner(w - pad, h - pad);
  const estimate = new Uint8ClampedArray(3 * n);
  const errors = new Uint8Array(n);
  let changed = 0,
    strong = 0,
    noise = 0,
    runs = 0,
    bestRuns = 0;
  let minX = w,
    minY = h,
    maxX = 0,
    maxY = 0;
  for (let y = 0; y < h; y++) {
    const v = (y - (pad - 1) / 2) / (h - pad);
    runs = 0;
    for (let x = 0; x < w; x++) {
      const u = (x - (pad - 1) / 2) / (w - pad);
      const p = y * w + x;
      if (data[4 * p + 3] !== 255) return false;
      let err = 0;
      for (let c = 0; c < 3; c++) {
        const top = tl[c] + (tr[c] - tl[c]) * u;
        const bottom = bl[c] + (br[c] - bl[c]) * u;
        estimate[3 * p + c] = top + (bottom - top) * v;
        err = Math.max(err, Math.abs(estimate[3 * p + c] - data[4 * p + c]));
      }
      errors[p] = err;
      if (err > 20) {
        if (
          x < pad ||
          y < pad ||
          x >= w - pad ||
          y >= h - pad ||
          (brush && !brush[4 * p + 3])
        )
          return false;
        changed++;
        if (err > 45) strong++;
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
        if (errors[p - 1] <= 20) runs++;
      } else noise += err;
    }
    bestRuns = Math.max(bestRuns, runs);
  }
  if (
    noise > (n - changed) * 6 ||
    changed > n * 0.4 ||
    strong < 24 ||
    bestRuns < 4 ||
    maxX - minX < 1.4 * (maxY - minY) ||
    maxY - minY < 6
  )
    return false;
  // Cover low-contrast antialiasing and soft shadows as well as the letter
  // cores. Feather into the intact surround, never outside a manual brush.
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      const distance = Math.max(minX - x, x - maxX, minY - y, y - maxY, 0);
      const opacity =
        Math.max(0, 1 - distance / pad) * (brush ? brush[4 * p + 3] / 255 : 1);
      if (!opacity) continue;
      for (let c = 0; c < 3; c++)
        data[4 * p + c] += (estimate[3 * p + c] - data[4 * p + c]) * opacity;
    }
  return true;
}

export function stampPatch(source, instruction, mask, bounds) {
  const { width, height } = source;
  const ctx = source.getContext("2d");
  const edge = Math.min(width, height);
  if (mask) {
    const selection = mask.getContext("2d");
    const { left: l, top: t, right: r, bottom: b } = bounds;
    const pad = Math.max(6, Math.round(edge * 0.015));
    const x = Math.max(0, l - pad),
      y = Math.max(0, t - pad);
    const w = Math.min(width, r + pad) - x,
      h = Math.min(height, b + pad) - y;
    if (w <= 0 || h <= 0 || w * h > 1500000) return null;
    const image = ctx.getImageData(x, y, w, h);
    return fitPatch(image, selection.getImageData(x, y, w, h).data)
      ? { image, x, y }
      : null;
  }
  const location = instruction.match(
    /^(?:请)?(?:去掉|去除|移除|消除|删除|清除)?(左上|右上|左下|右下)?(?:角)?(?:的)?(?:文字)?(?:水印|角标)?[。！]?$/,
  );
  if (!location) return null;
  const wanted = location[1];
  const found = [];
  for (const corner of ["左上", "右上", "左下", "右下"]) {
    if (wanted && wanted !== corner) continue;
    for (const [rw, rh] of [
      [0.38, 0.1],
      [0.45, 0.16],
      [0.26, 0.08],
    ]) {
      const w = Math.round(width * rw),
        h = Math.round(edge * rh);
      if (w * h > 1500000) continue;
      const x = corner[0] === "左" ? 0 : width - w;
      const y = corner[1] === "上" ? 0 : height - h;
      const image = ctx.getImageData(x, y, w, h);
      if (fitPatch(image)) {
        found.push({ image, x, y });
        break;
      }
    }
  }
  return found.length === 1 ? found[0] : null;
}

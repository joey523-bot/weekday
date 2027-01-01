import test from "node:test";
import assert from "node:assert/strict";
import { changedRegion, requestedSide } from "../scripts/utils/local-repair.js";
import { cleanBadge, locateBadge, subtitlePatch } from "../scripts/utils/subtitle-repair.js";
import { intent } from "../scripts/utils/image-studio.js";

function scene(w, h) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let p = 0; p < w * h; p++) data.set([40, 65, 80, 255], 4 * p);
  const rect = (x, y, width, height, value = 255) => {
    for (let i = y; i < y + height; i++)
      for (let j = x; j < x + width; j++) data.set([value, value, value, 255], 4 * (i * w + j));
  };
  return { data, width: w, height: h, rect };
}

test("target side is read from the removal request, not the person to protect", () => {
  assert.equal(requestedSide("去掉右侧的游客，保留左边的同伴"), 1);
  assert.equal(requestedSide("消除左边的人保留右侧女士"), -1);
  assert.equal(requestedSide("去掉路人，保留左边的人"), 0);
  assert.equal(requestedSide("去掉左边和右边的路人"), 0);
});

test("changes to the opposite face and distant texture do not leak through the removal mask", () => {
  const w = 256,
    h = 320;
  for (const side of [1, -1]) {
    const original = scene(w, h),
      dst = scene(w, h);
    const x = side > 0 ? 190 : 65;
    original.rect(x - 18, 80, 36, 140, 0);
    dst.rect(w - x - 22, 82, 44, 55, 184);
    dst.rect(x, 16, 8, 8, 191);
    const { alpha } = changedRegion(original.data, dst.data, w, h, side);
    assert.equal(alpha[160 * w + x], 255);
    assert.equal(alpha[20 * w + x], 0);
    for (let p = 0; p < alpha.length; p++)
      if (side > 0 ? p % w < w / 2 : p % w >= w / 2) assert.equal(alpha[p], 0);
  }
  const same = scene(w, h);
  assert.throws(() => changedRegion(same.data, same.data, w, h, 1), /涂抹/);
});

test("a protected subtitle can never fall through to whole-image editing if the badge is missing", async () => {
  const source = scene(270, 140);
  source.getContext = () => ({ getImageData: () => source });
  assert.equal(intent("保留字幕“沿途风景”").tool, "watermark");
  assert.equal(locateBadge(source.data, source.width, source.height), null);
  await assert.rejects(subtitlePatch(source, "去水印，保留字幕"), /已保留原图/);
});

test("uncertain overlap preserves the original, and isolated stamps leave other captions intact", () => {
  const { width: w, height: h, data, rect } = scene(320, 100);
  rect(15, 15, 50, 6);
  // A stylized music note and separate ID strokes on a flat background.
  rect(49, 45, 7, 33);
  rect(54, 50, 16, 6);
  rect(30, 67, 22, 5);
  rect(30, 68, 6, 14);
  rect(32, 80, 21, 5);
  rect(49, 74, 6, 9);
  for (let i = 85; i < 265; i += 11) rect(i, 54, 5, 26);
  const badge = locateBadge(data, w, h);
  assert.ok(badge);
  const copy = data.slice();
  cleanBadge({ data, width: w, height: h }, badge);
  assert.deepEqual(data.slice(0, 30 * w * 4), copy.slice(0, 30 * w * 4));
  assert.equal(data[(60 * w + 85) * 4], 40);
  data.set(copy);
  rect(90, 37, 9, 24);
  const overlap = locateBadge(data, w, h);
  const marked = data.slice();
  assert.throws(() => cleanBadge({ data, width: w, height: h }, overlap), /已保留原图/);
  assert.deepEqual(data, marked);
});

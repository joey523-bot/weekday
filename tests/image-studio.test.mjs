import test from "node:test";
import assert from "node:assert/strict";
import {
  applyPortraitMatte, binaryMask, checkAspect, intent, portraitCrop, repairBounds, workingSize,
} from "../scripts/utils/image-studio.js";

test("a translucent hair edge loses the old background tint, without using generated skin or clothing colors", () => {
  const original = new Uint8ClampedArray([
    0, 0, 200, 255, 50, 20, 110, 255, 100, 40, 20, 255, 249, 249, 249, 255,
  ]);
  const matte = new Uint8ClampedArray([
    0, 0, 0, 0, 255, 255, 255, 128, 255, 255, 255, 255, 255, 255, 255, 255,
  ]);
  const stats = applyPortraitMatte(original, matte, 4, 0, 1);
  assert.deepEqual(stats, { clear: 1, solid: 2 });
  assert.equal(original[3], 0);
  assert.deepEqual([...original.slice(4, 8)], [100, 40, 21, 128]);
  assert.deepEqual([...original.slice(8)], [100, 40, 20, 255, 249, 249, 249, 255]);
});

test("only painted pixels are sent to Wan, and a fully erased selection cannot trigger an automatic edit", () => {
  const pixels = new Uint8ClampedArray([
    255, 255, 255, 0, 0, 0, 0, 255, 255, 255, 255, 64, 255, 255, 255, 255,
  ]);
  binaryMask(pixels);
  assert.deepEqual([...pixels], [
    0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255, 255, 255, 255, 255, 255,
  ]);
  assert.throws(() => binaryMask(pixels.subarray(0, 8)), /涂抹/);
});

test("a repair spanning two strips at the bottom right keeps the full selection and its context", () => {
  const width = 1600, height = 1200;
  const mask = {
    width, height,
    getContext: () => ({
      getImageData(x, y, w, h) {
        const data = new Uint8ClampedArray(w * h * 4);
        for (const row of [1023, 1024, 1199]) {
          if (row < y || row >= y + h) continue;
          const index = ((row - y) * width + 1599) * 4;
          data.set([255, 255, 255, 255], index);
        }
        return { data };
      },
    }),
  };
  assert.deepEqual(repairBounds(mask), { x: 832, y: 432, width: 768, height: 768 });
});

test("provider sizes respect pixel and aspect limits, and only requested crops change ID photo dimensions", () => {
  assert.deepEqual(workingSize(4032, 3024), { width: 2048, height: 1536 });
  assert.deepEqual(workingSize(300, 450, true), { width: 512, height: 768 });
  const small = workingSize(200, 300);
  assert.ok(small.width * small.height >= 512 ** 2);
  assert.throws(() => workingSize(3000, 200), /狭长/);
  assert.throws(() => checkAspect(640, 800, 640, 640), /比例/);
  assert.deepEqual(portraitCrop(640, 800, "original"), [0, 0, 640, 800, 0, 0, 640, 800]);
  assert.deepEqual(portraitCrop(640, 800, "two").slice(-2), [413, 579]);
  assert.deepEqual(intent("证件照换红底一寸"), { tool: "idphoto", color: "#d92b2b", size: "one" });
  assert.deepEqual(intent("去掉右侧路人"), { tool: "erase" });
  assert.deepEqual(intent("去掉右侧路人，保留水印"), { tool: "erase" });
  assert.deepEqual(intent("去掉水印"), { tool: "watermark" });
  assert.equal(intent("移除背景换成红底").tool, "idphoto");
});

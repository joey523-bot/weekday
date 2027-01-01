import { stampPatch } from "../scripts/utils/stamp-repair.js";
import test from "node:test";
import assert from "node:assert/strict";
import {
  studioBackdrop, keyPortrait, applyPortraitMatte, binaryMask, checkAspect, intent, portraitCrop, repairBounds, workingSize,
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

test("saturated portrait key preserves skin, white shirt and isolated blue fabric while removing the old fringe", () => {
  const w = 200, h = 280;
  const data = new Uint8ClampedArray(w*h*4);
  const pixel = (x,y) => 4*(x+y*w);
  const blue = [10,175,240,255];
  const skin = [220,177,168,255];
  const shirt = [250,249,248,255];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const body = y >= 30 && x >= 44 && x <= 156;
    data.set(!body ? blue : y < 200 ? skin : shirt, pixel(x,y));
    if (x === 157 && y < 200 && y > 30) data.set([115,176,204,255], pixel(x,y));
    if (x > 116 && x < 136 && y > 240) data.set(blue, pixel(x,y));
  }
  const bg = studioBackdrop(data,w,h);
  assert.ok(bg);
  const keyed = keyPortrait(data,w,h,bg);
  const read = (x,y) => [...keyed.slice(pixel(x,y), pixel(x,y)+4)];
  assert.deepEqual(read(125,252), blue);
  assert.deepEqual(read(100,252), shirt);
  assert.deepEqual(read(100,111), skin);
  assert.equal(read(165,105)[3],0);
  const edge = read(157,105);
  assert.ok(edge[3] > 75 && edge[3] < 175);
  assert.ok(edge[0] > edge[2]);
  assert.equal(studioBackdrop(new Uint8ClampedArray(data.length).fill(255),w,h),null);
});

test("local stamp repair requires a quiet surround and respects corner instructions and brush limits", () => {
  const source = {
    width: 400, height: 400,
    getContext: () => ({
      getImageData: (x,y,width,height) => {
        const data = new Uint8ClampedArray(width*height*4);
        for (let i = 0; i < width * height; i++) {
          const u = x + i%width, v = y + Math.floor(i/width);
          const letter = v>=12 && v<=23 && u>12 && u<110 && u%10<5;
          data.set(letter ? [184,202,255,255] : [24,90,155,255], 4*i);
        }
        return {data,width,height};
      }
    })
  };
  const patch = stampPatch(source,"去除左上角的水印");
  assert.ok(patch);
  assert.ok(patch.image.data.every((c,i) => c === [24,90,155,255][i%4]));
  assert.equal(stampPatch(source,"右下角"),null);
  assert.equal(stampPatch(source,"保留左上角的字"),null);
  const mask = { getContext: () => ({ getImageData: (x,y,w,h) => ({data:new Uint8ClampedArray(w*h*4)}) }) };
  assert.equal(stampPatch(source,"",mask,{left:6,right:120,top:6,bottom:31}),null);
});

test("mixed hair, skin and shirt edges retain fine strands and stay distinct at junctions", () => {
  const w = 360,
    h = 450;
  const data = new Uint8ClampedArray(w * h * 4);
  const pixel = (x, y) => 4 * (x + y * w);
  const blue = [7, 181, 241],
    hair = [30, 37, 61],
    skin = [226, 181, 178],
    shirt = [246, 244, 244];
  const blend = (rgb, a) => [...rgb.map((v, i) => Math.round(v * a + blue[i] * (1 - a))), 255];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const color = y < 175 ? hair : y < 320 ? skin : shirt;
      const alpha = y < 55 || x < 80 ? 0 : x < 280 ? 1 : x === 280 ? 0.55 : 0;
      data.set(blend(color, alpha), pixel(x, y));
    }
  for (let y = 80; y < 135; y++) data.set(blend(hair, 0.17), pixel(282, y));
  data.set([...blue, 255], pixel(274, 365));
  const out = keyPortrait(data, w, h, studioBackdrop(data, w, h));
  const read = (x, y) => [...out.slice(pixel(x, y), pixel(x, y) + 4)];
  const strand = read(282, 110);
  assert.ok(strand[3] > 10 && strand[3] < 70);
  assert.ok(strand[2] - strand[0] < 45);
  assert.ok(read(280, 174)[0] < 90);
  assert.ok(read(280, 175)[0] > 170);
  assert.ok(read(280, 319)[1] < 215);
  assert.ok(read(280, 320)[1] > 220);
  assert.deepEqual(read(274, 365), [...blue, 255]);
  for (const y of [174, 175, 319, 320]) {
    assert.ok(read(280, y)[3] > 95 && read(280, y)[3] < 175);
    assert.equal(read(290, y)[3], 0);
  }
});

test("portrait inference keeps the aspect ratio and bounds the WASM input size", async () => {
  const { portraitInputSize } = await import("../scripts/services/portrait-model.js");
  assert.deepEqual(portraitInputSize(750, 1050), [512, 704]);
  assert.deepEqual(portraitInputSize(4096, 2048), [768, 384]);
  assert.deepEqual(portraitInputSize(90, 90), [512, 512]);
});

test("a model silhouette preserves blue fabric touching the backdrop and matte-defined openings", () => {
  const w = 200, h = 280;
  const data = new Uint8ClampedArray(w * h * 4);
  const mask = new Uint8ClampedArray(data.length);
  const pixel = (x, y) => 4 * (x + y * w);
  const blue = [10, 175, 240, 255];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const person = y > 30 && x >= 40 && x <= 160;
    const shirt = y > 195 && x <= 82;
    const opening = x >= 95 && x <= 128 && y >= 110 && y <= 148;
    const i = pixel(x, y);
    data.set(!person || shirt ? blue : [226, 181, 178, 255], i);
    mask[i + 3] = person && !opening ? 255 : 0;
  }
  const output = keyPortrait(data, w, h, studioBackdrop(data, w, h), mask);
  const read = (x, y) => [...output.slice(pixel(x, y), pixel(x, y) + 4)];
  assert.deepEqual(read(60, 240), blue);
  assert.equal(read(110, 130)[3], 0);
  assert.deepEqual(read(100, 86), [226, 181, 178, 255]);
  assert.equal(read(8, 90)[3], 0);
});

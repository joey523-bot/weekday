import test from "node:test";
import assert from "node:assert/strict";
import { fitImageDimensions, STUDIO_TOOLS } from "../scripts/utils/image-studio.js";
import { onRequestGet, onRequestPost } from "../functions/api/image/edit.js";

function makeFakeSessionDB({ validToken = true, phone = "13800138000" } = {}) {
  let writeQueries = 0;
  return {
    get writeQueries() {
      return writeQueries;
    },
    prepare(sql) {
      if (/INSERT|UPDATE|DELETE/i.test(sql)) writeQueries += 1;
      return {
        bind() {
          return {
            async first() {
              if (!validToken) return null;
              return { id: "sess-1", user_id: "user-1", username: phone };
            },
          };
        },
      };
    },
  };
}

const VALID_COOKIE = "yoyuan_session=" + "A".repeat(43);

test("studio tool catalog and fitImageDimensions behave correctly", () => {
  assert.deepEqual(
    STUDIO_TOOLS.map((t) => t.id),
    ["watermark", "erase", "idphoto", "custom"],
  );
  assert.deepEqual(fitImageDimensions(800, 600, 2048), { width: 800, height: 600 });
  assert.deepEqual(fitImageDimensions(4000, 2000, 2000), { width: 2000, height: 1000 });
});

import {
  completeRepairMask,
  compositePatch,
  checkAspect,
  portraitCrop,
  repairRegion,
  maskBounds,
} from "../scripts/utils/image-studio.js";
import { intent, refineMatte, outputSize } from "../scripts/utils/image-studio.js";

const credentials = { DASHSCOPE_API_KEY: "mock" };
function edit(values = {}, env = credentials, cookie = VALID_COOKIE) {
  const form = new FormData();
  form.set("tool", "watermark");
  form.set("provider", "dashscope");
  form.set("image", new Blob(["original"], { type: "image/png" }), "input.png");
  form.set("mask", new Blob(["selection"], { type: "image/png" }), "mask.png");
  for (const [key, value] of Object.entries(values)) value === null ? form.delete(key) : form.set(key, value);
  return onRequestPost({
    env: { DB: makeFakeSessionDB(), ...env },
    request: new Request("https://test.local/api/image/edit", {
      method: "POST",
      headers: { Cookie: cookie },
      body: form,
    }),
  });
}

test("cloud scope is explicit, masks required, ID extraction rejects masks", async () => {
  for (const args of [
    { mask: null },
    { tool: "idphoto" },
    { tool: "custom", instruction: "" },
    { tool: "custom", instruction: "x", mask: null },
    { tool: "erase", scope: "all", mask: null },
    { tool: "custom", scope: "all", instruction: "x", mask: "invalid" },
  ]) {
    const response = await edit(args);
    assert.equal(response.status, 400);
    assert.match(response.headers.get("Cache-Control"), /no-store/);
  }
  assert.equal((await edit({ provider: "openai" })).status, 409);
  assert.equal((await edit({}, credentials, "")).status, 401);
  assert.equal((await edit({}, { ...credentials, IMAGE_EDIT_ALLOWED_PHONES: "13900001111" })).status, 403);
  assert.equal((await edit({}, {})).status, 503);
  assert.equal((await edit({}, { ...credentials, IMAGE_EDIT_PROVIDER: "openai" })).status, 503);
});

test("watermark detection is optional and rejects malformed or oversized suggestions", async (t) => {
  const boxes = [[42, 80, 310, 144], [5, 10, 2, 0], [-1, 4, 8, 9], [0, 0, 990, 999], "words"];
  const spy = t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(JSON.parse(init.body).model, "qwen3-vl-plus");
    return Response.json({ choices: [{ message: { content: JSON.stringify({ boxes }) } }] });
  });
  const response = await edit({ tool: "detect", mask: null });
  assert.deepEqual((await response.json()).boxes, [boxes[0]]);
  assert.equal(spy.mock.callCount(), 1);
});

test("private status reports provider capabilities but never API keys", async () => {
  const env = { ...credentials, DB: makeFakeSessionDB() };
  const result = await onRequestGet({
    env,
    request: new Request("https://test.local/api/image/edit", { headers: { Cookie: VALID_COOKIE } }),
  });
  assert.deepEqual(await result.json(), {
    provider: "dashscope",
    configured: true,
    detect: true,
    allowed: true,
    stateless: true,
  });
});

test("a blown-out provider result cannot affect unselected pixels or alpha", () => {
  const raw = new Uint8ClampedArray([12, 34, 56, 255, 10, 15, 20, 229, 0, 0, 0, 0]);
  const mask = new Uint8ClampedArray(12);
  mask[7] = 255;
  const out = compositePatch(raw, new Uint8ClampedArray(12).fill(255), mask);
  assert.deepEqual([...out], [12, 34, 56, 255, 255, 255, 255, 229, 0, 0, 0, 0]);
  assert.deepEqual(maskBounds(mask, 3, 1), { x: 1, y: 0, width: 1, height: 1, count: 1 });
  assert.throws(() => checkAspect(1024, 1536, 512, 512), /比例/);
  checkAspect(1024, 1536, 512, 768);
  assert.deepEqual(repairRegion({ x: 12, y: 20, width: 10, height: 10 }, 2048, 1400, 1, 1), {
    x: 0,
    y: 0,
    width: 512,
    height: 512,
  });
  assert.deepEqual(portraitCrop(1200, 1600, "original", 1, 0.5, 0.5), [0, 0, 1200, 1600, 0, 0, 1200, 1600]);
});

test("local AI repair compensates uniform light shifts and rejects large drift", async () => {
  const { matchRepairLight } = await import("../scripts/utils/image-studio.js");
  const before = new Uint8ClampedArray(400),
    mask = before.slice();
  for (let i = 3; i < before.length; i += 4) before[i] = 255;
  mask[3] = 255;
  const after = before.map((v) => v + 17);
  matchRepairLight(before, after, mask);
  assert.deepEqual([...after.slice(0, 4)], [0, 0, 0, 255]);
  assert.throws(() => matchRepairLight(before, after.fill(255), mask), /光线或构图/);
});

test("async task isolated by user, no credentials forwarded to storage", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.redirect, "manual", "workerd supports manual and follow only");
    if (url === "https://results.test/image.png") {
      assert.equal(init.headers, undefined);
      return new Response("image", { headers: { "Content-Type": "image/png" } });
    }
    assert.equal(init.headers.Authorization, "Bearer mock");
    if (url.endsWith("/tasks/job-id"))
      return Response.json({
        output: {
          task_status: "SUCCEEDED",
          choices: [{ message: { content: [{ image: "https://results.test/image.png" }] } }],
        },
      });
    assert.ok(url.endsWith("/aigc/image-generation/generation"));
    assert.equal(init.headers["X-DashScope-Async"], "enable");
    const body = JSON.parse(init.body);
    assert.equal(body.model, "qwen-image-2.1-pro");
    assert.equal(body.parameters.n, 1);
    calls.push(body);
    return Response.json({ output: { task_id: "job-id" } });
  });
  for (const params of [
    {},
    { tool: "erase" },
    { tool: "custom", scope: "all", mask: null, instruction: "换蓝衣" },
    { tool: "idphoto", mask: null },
  ]) {
    const r = await edit({ ...params, size: "1024*1024" }, { ...credentials, DASHSCOPE_IMAGE_ASYNC: "true" });
    assert.equal(r.status, 202);
    const { task } = await r.json();
    const other = makeFakeSessionDB();
    other.prepare = () => ({ bind: () => ({ first: async () => ({ user_id: "other", username: "guest" }) }) });
    assert.equal((await edit({ task }, { ...credentials, DB: other })).status, 403);
    assert.equal((await edit({ task: task + "x" })).status, 403);
    const result = await edit({ task });
    assert.equal(await result.text(), "image");
    assert.match(result.headers.get("Cache-Control"), /no-store/);
  }
  assert.deepEqual(
    calls.map((b) => b.input.messages[0].content.length),
    [3, 3, 2, 2],
  );
  assert.match(calls[3].input.messages[0].content.at(-1).text, /透明/);
  assert.match(calls[2].input.messages[0].content.at(-1).text, /换蓝衣/);
  assert.equal((await edit({ size: "1*1" })).status, 400);
});
test("no provider secrets in errors", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ code: "InvalidApiKey", message: "secret" }, { status: 401 }),
  );
  const result = await edit();
  assert.equal(result.status, 403);
  assert.doesNotMatch(await result.text(), /secret/);
});
test("automatic intent, reuse and dimensions", () => {
  assert.deepEqual(intent("证件照换成红底一寸"), { tool: "idphoto", color: "#d92b2b", size: "one" });
  assert.equal(intent("换成白色", true).color, "#ffffff");
  assert.equal(intent("去掉水印").tool, "watermark");
  assert.equal(intent("移除左边的人").tool, "erase");
  assert.equal(intent("把衣服换成蓝色").tool, "custom");
  assert.throws(() => outputSize(500, 6000));
  assert.equal(outputSize(300, 300), "768*768");
});
test("matte uses original interior and rejects flat opaque output", () => {
  const input = new Uint8ClampedArray(20 * 20 * 4).fill(255),
    alpha = input.slice();
  assert.throws(() => refineMatte(input, alpha, 20, 20), /透明/);
  for (let i = 0; i < input.length; i += 4) {
    const x = (i / 4) % 20;
    input.set(x < 10 ? [0, 0, 250, 255] : x === 10 ? [0, 0, 125, 255] : [0, 0, 0, 255], i);
    alpha[i + 3] = x < 10 ? 0 : 255;
  }
  refineMatte(input, alpha, 20, 20);
  assert.deepEqual([...input.slice(60, 64)], [0, 0, 0, 255]);
  assert.equal(input[3], 0);
  assert.equal(input[42], 0);
});

test("synchronous Qwen returns the downloaded result once and reports quota details safely", async (t) => {
  const spy = t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url === "https://results.test/a") return new Response("png", { headers: { "Content-Type": "image/png" } });
    assert.ok(url.endsWith("/multimodal-generation/generation"));
    assert.equal(init.headers["X-DashScope-Async"], undefined);
    return Response.json({
      output: { choices: [{ message: { content: [{ image: "https://results.test/a" }] } }] },
    });
  });
  assert.equal(await (await edit()).text(), "png");
  assert.equal(spy.mock.callCount(), 2);
  spy.mock.mockImplementation(async () =>
    Response.json({ code: "Throttling.AllocationQuota", message: "confidential" }, { status: 429 }),
  );
  const err = await edit();
  const msg = await err.text();
  assert.match(msg, /AllocationQuota/);
  assert.doesNotMatch(msg, /confidential/);
});

test("white-backed extraction keeps the original face and a white shirt touching the background", () => {
  const w = 64,
    h = 64;
  const input = new Uint8ClampedArray(w * h * 4),
    layer = input.slice();
  const index = (x, y) => 4 * (w * y + x);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const person = x >= 16 && x < 48 && y >= 10;
      const shirt = y > 40;
      const i = index(x, y);
      input.set(person ? (shirt ? [249, 249, 249, 255] : [150, 104, 91, 255]) : [12, 107, 180, 255], i);
      layer.set(person && !shirt ? [160, 97, 92, 255] : [255, 255, 255, 255], i);
    }
  const original = input.slice();
  refineMatte(input, layer, w, h);
  assert.equal(input[index(4, 20) + 3], 0);
  for (const i of [index(32, 24), index(32, 63)]) {
    assert.deepEqual(input.slice(i, i + 4), original.slice(i, i + 4));
  }
  assert.throws(() => refineMatte(original, original.slice(), w, h), /透明/);
});

test("repair includes nearby missed detail, leaves distant changes and slight variations alone", () => {
  const w = 100,
    h = 100;
  const before = new Uint8ClampedArray(w * h * 4),
    after = before.slice(),
    mask = before.slice();
  const index = (x, y) => 4 * (w * y + x);
  for (let y = 40; y < 50; y++)
    for (let x = 45; x < 50; x++) {
      for (const [dx, value] of [
        [0, 220],
        [35, 255],
        [-32, 9],
      ]) {
        after.fill(value, index(x + dx, y), index(x + dx, y) + 3);
      }
    }
  completeRepairMask(before, after, mask, w, h, [[20, 40, 45, 60]], "watermark");
  assert.equal(mask[index(47, 44) + 3], 255);
  assert.equal(mask[index(82, 44) + 3], 0);
  assert.equal(mask[index(15, 44) + 3], 0);
});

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
  compositePatch,
  checkAspect,
  portraitCrop,
  repairRegion,
  maskBounds,
} from "../scripts/utils/image-studio.js";
import { localInpaintPixels } from "../scripts/utils/local-inpaint.js";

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

test("cloud scope is explicit, masks required, ID photos never generated", async () => {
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

test("Qwen gets clean photo plus separate mask without a VL rewrite, no database writes", async (t) => {
  const calls = [],
    db = makeFakeSessionDB();
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push(url);
    if (url === "https://results.test/image.png")
      return new Response("sample", { headers: { "Content-Type": "image/png" } });
    const body = JSON.parse(init.body),
      items = body.input.messages[0].content;
    assert.equal(body.model, "qwen-image-2.0-pro");
    assert.deepEqual(
      items.slice(0, 2),
      ["original", "selection"].map((s) => ({ image: "data:image/png;base64," + btoa(s) })),
    );
    assert.deepEqual(body.parameters, { n: 1, prompt_extend: false, watermark: false });
    assert.match(items[2].text, /只编辑图一/);
    return Response.json({
      output: { choices: [{ message: { content: [{ image: "https://results.test/image.png" }] } }] },
    });
  });
  const response = await edit({ tool: "erase" }, { ...credentials, DB: db });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("Cache-Control"), /private/);
  assert.equal(await response.text(), "sample");
  assert.equal(db.writeQueries, 0);
  assert.equal(calls.length, 2);
  assert.ok(calls[0].includes("multimodal-generation"));
});

test("custom edits keep constraints, including explicit whole-image instructions", async (t) => {
  const instruction = "只去掉右侧反光，不要提亮，不要换脸";
  const captured = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    captured.push(JSON.parse(init.body).input.messages[0].content);
    return Response.json({
      output: { choices: [{ message: { content: [{ image: "data:image/png;base64,AQID" }] } }] },
    });
  });
  for (const values of [{}, { mask: null, scope: "all" }]) {
    assert.equal((await edit({ tool: "custom", instruction, ...values })).status, 200);
  }
  assert.deepEqual(
    captured.map((c) => c.length),
    [3, 2],
  );
  for (const c of captured) assert.ok(c.at(-1).text.endsWith(instruction));
  assert.doesNotMatch(captured[1].at(-1).text, /蒙版/);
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

test("GPT multipart and Gemini use their own wire formats and correct image parts", async (t) => {
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.includes("openai.com")) {
      assert.match(url, /images\/edits$/);
      assert.ok(init.body instanceof FormData);
      assert.equal(await init.body.get("mask").text(), "selection");
      assert.equal(await init.body.get("image").text(), "original");
      assert.match(init.body.get("prompt"), /透明区域/);
      return Response.json({ data: [{ b64_json: "AQID" }] });
    }
    const parts = JSON.parse(init.body).contents[0].parts;
    assert.equal(parts.length, 3);
    assert.equal(parts[0].inline_data.data, btoa("original"));
    assert.equal(parts[1].inline_data.data, btoa("selection"));
    assert.equal(init.headers["x-goog-api-key"], "gemini-test");
    return Response.json({
      candidates: [{ content: { parts: [{ inlineData: { data: "AQID", mimeType: "image/png" } }] } }],
    });
  });
  for (const provider of ["openai", "gemini"]) {
    const result = await edit(
      { provider },
      { OPENAI_API_KEY: "gpt-test", GEMINI_API_KEY: "gemini-test", IMAGE_EDIT_PROVIDER: provider },
    );
    assert.equal(result.status, 200);
    assert.deepEqual([...new Uint8Array(await result.arrayBuffer())], [1, 2, 3]);
  }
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

test("local repair recovers a solid background, leaves unselected bytes untouched", () => {
  const w = 121,
    h = 107,
    input = new Uint8ClampedArray(w * h * 4).fill(255),
    mask = new Uint8ClampedArray(input.length);
  assert.equal(localInpaintPixels(input, mask, w, h), null);
  for (let x = 3; x < 40; x++)
    for (let y = 12; y < 46; y++) {
      const i = (x + y * w) * 4;
      mask[i + 3] = 255;
      input[i] = input[i + 1] = input[i + 2] = 0;
    }
  const output = localInpaintPixels(input, mask, w, h);
  assert.ok(output.every((v) => v === 255));
  assert.equal(input[(3 + 12 * w) * 4], 0);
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

test("vision downloads survive a canceled selection and are shared by retries", async () => {
  const { runInNewContext } = await import("node:vm");
  const { readFileSync } = await import("node:fs");
  const handlers = {};
  const origin = "https://app.test";
  const url = origin + "/assets/vision/vision_wasm_internal.wasm";
  const gate = Promise.withResolvers();
  let downloads = 0,
    cached;
  const cache = {
    async match() {
      return cached?.clone();
    },
    async put(req, response) {
      cached = response;
    },
  };
  runInNewContext(readFileSync(new URL("../sw.js", import.meta.url), "utf8"), {
    URL,
    AbortSignal,
    self: {
      location: { origin },
      addEventListener(name, fn) {
        handlers[name] = fn;
      },
    },
    caches: { open: async () => cache },
    fetch: async (target, { signal }) => {
      assert.equal(target, url);
      downloads++;
      await gate.promise;
      signal.throwIfAborted();
      return new Response("runtime");
    },
  });
  const request = (signal) => {
    let result;
    handlers.fetch({
      request: new Request(url, { signal }),
      waitUntil() {},
      respondWith(response) {
        result = response;
      },
    });
    return result.then((response) => response.text());
  };
  const first = new AbortController();
  const pending = request(first.signal);
  await new Promise((resolve) => setImmediate(resolve));
  first.abort();
  const retry = request();
  await new Promise((resolve) => setImmediate(resolve));
  gate.resolve();
  assert.deepEqual(await Promise.all([pending, retry]), ["runtime", "runtime"]);
  assert.equal(await request(), "runtime");
  assert.equal(downloads, 1);
});

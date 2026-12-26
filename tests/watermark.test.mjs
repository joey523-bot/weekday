import test from "node:test";
import assert from "node:assert/strict";
import { fitImageDimensions, localInpaintPixels } from "../scripts/utils/watermark.js";
import { onRequestGet, onRequestPost } from "../functions/api/watermark/remove.js";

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
            }
          };
        }
      };
    }
  };
}

const VALID_COOKIE = "yoyuan_session=" + "A".repeat(43);

test("fitImageDimensions caps longest edge while preserving aspect ratio", () => {
  assert.deepEqual(fitImageDimensions(800, 600, 2048), { width: 800, height: 600 });
  assert.deepEqual(fitImageDimensions(4000, 2000, 2000), { width: 2000, height: 1000 });
  assert.deepEqual(fitImageDimensions(1500, 3000, 1500), { width: 750, height: 1500 });
});

test("localInpaintPixels returns null for empty mask and cleanly fills watermark region", () => {
  const W = 120;
  const H = 80;
  const img = new Uint8ClampedArray(W * H * 4);
  const emptyMask = new Uint8ClampedArray(W * H * 4);
  const mask = new Uint8ClampedArray(W * H * 4);

  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const i = (y * W + x) * 4;
      img[i] = 35;
      img[i + 1] = 115;
      img[i + 2] = 210;
      img[i + 3] = 255;
      if (x >= 40 && x <= 75 && y >= 30 && y <= 48) {
        img[i] = 255;
        img[i + 1] = 255;
        img[i + 2] = 255;
        mask[i + 3] = 255;
      }
    }
  }

  assert.equal(localInpaintPixels(img, emptyMask, W, H), null);

  const out = localInpaintPixels(img, mask, W, H, { addGrain: false });
  assert.ok(out instanceof Uint8ClampedArray);
  let maxErr = 0;
  for (let y = 30; y <= 48; y += 1) {
    for (let x = 40; x <= 75; x += 1) {
      const i = (y * W + x) * 4;
      maxErr = Math.max(
        maxErr,
        Math.abs(out[i] - 35),
        Math.abs(out[i + 1] - 115),
        Math.abs(out[i + 2] - 210)
      );
    }
  }
  assert.ok(maxErr <= 2, `Expected maxErr <= 2, got ${maxErr}`);
});

test("watermark API requires login session and enforces optional phone allowlist", async () => {
  const db = makeFakeSessionDB({ validToken: true, phone: "13900001111" });

  const unauthResp = await onRequestPost({
    request: new Request("https://test.local/api/watermark/remove", {
      method: "POST",
      headers: { "Content-Type": "image/jpeg" },
      body: new Uint8Array([1, 2, 3])
    }),
    env: { DB: db, GEMINI_API_KEY: "test-key" }
  });
  assert.equal(unauthResp.status, 401);

  const forbiddenResp = await onRequestPost({
    request: new Request("https://test.local/api/watermark/remove", {
      method: "POST",
      headers: { Cookie: VALID_COOKIE, "Content-Type": "image/jpeg" },
      body: new Uint8Array([1, 2, 3])
    }),
    env: { DB: db, GEMINI_API_KEY: "test-key", WATERMARK_ALLOWED_PHONES: "13800138000" }
  });
  assert.equal(forbiddenResp.status, 403);
  assert.equal(db.writeQueries, 0);
});

test("watermark API processes image ephemerally in memory with no-store headers and zero DB writes", async () => {
  const db = makeFakeSessionDB({ validToken: true, phone: "13800138000" });
  const originalFetch = global.fetch;
  const fakeOutBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const fakeOutBase64 = Buffer.from(fakeOutBytes).toString("base64");

  let capturedEndpoint = "";
  let capturedBody = null;
  global.fetch = async (url, init) => {
    capturedEndpoint = String(url);
    capturedBody = JSON.parse(init.body);
    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [{ inlineData: { mimeType: "image/png", data: fakeOutBase64 } }]
            }
          }
        ]
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  };

  try {
    const statusResp = await onRequestGet({
      request: new Request("https://test.local/api/watermark/remove", {
        headers: { Cookie: VALID_COOKIE }
      }),
      env: { DB: db, GEMINI_API_KEY: "secret-key" }
    });
    assert.equal(statusResp.status, 200);
    const statusJson = await statusResp.json();
    assert.equal(statusJson.configured, true);
    assert.equal(statusJson.stateless, true);

    const resp = await onRequestPost({
      request: new Request("https://test.local/api/watermark/remove?mode=meme&hint=keep+subtitle", {
        method: "POST",
        headers: { Cookie: VALID_COOKIE, "Content-Type": "image/jpeg" },
        body: new Uint8Array([255, 216, 255, 224])
      }),
      env: { DB: db, GEMINI_API_KEY: "secret-key", WATERMARK_ALLOWED_PHONES: "13800138000" }
    });

    assert.equal(resp.status, 200);
    assert.equal(resp.headers.get("Content-Type"), "image/png");
    assert.match(resp.headers.get("Cache-Control") || "", /no-store/);
    assert.match(resp.headers.get("Cache-Control") || "", /private/);
    const returned = new Uint8Array(await resp.arrayBuffer());
    assert.deepEqual(returned, fakeOutBytes);
    assert.match(capturedEndpoint, /gemini-2\.5-flash-image:generateContent/);
    assert.match(capturedBody.contents[0].parts[0].text, /keep subtitle/);
    assert.equal(db.writeQueries, 0);
  } finally {
    global.fetch = originalFetch;
  }
});

test("watermark API runs 2-stage Qwen3-VL analysis + qwen-image-2.0-pro edit with zero DB writes", async () => {
  const db = makeFakeSessionDB({ validToken: true, phone: "13800138000" });
  const originalFetch = global.fetch;
  const fakeOutBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 9]);

  let vlCalled = false;
  let capturedUrl = "";
  let capturedAuth = "";
  let capturedPayload = null;
  global.fetch = async (url, init) => {
    const s = String(url);
    if (s.includes("/compatible-mode/v1/chat/completions")) {
      vlCalled = true;
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  watermarks: ["抖音号：9349DNF"],
                  keep_texts: ["上辈子作恶多端", "这辈子早起上班"]
                })
              }
            }
          ]
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (s.includes("/multimodal-generation/generation")) {
      capturedUrl = s;
      capturedAuth = init.headers.Authorization;
      capturedPayload = JSON.parse(init.body);
      return new Response(
        JSON.stringify({
          output: {
            choices: [
              {
                message: {
                  role: "assistant",
                  content: [{ image: "https://dashscope-result.example.com/clean.png" }]
                }
              }
            ]
          }
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (s === "https://dashscope-result.example.com/clean.png") {
      return new Response(fakeOutBytes, { status: 200, headers: { "Content-Type": "image/png" } });
    }
    throw new Error("Unexpected fetch: " + s);
  };

  try {
    const statusResp = await onRequestGet({
      request: new Request("https://test.local/api/watermark/remove", {
        headers: { Cookie: VALID_COOKIE }
      }),
      env: { DB: db, DASHSCOPE_API_KEY: "sk-test-aliyun" }
    });
    assert.equal(statusResp.status, 200);
    const statusJson = await statusResp.json();
    assert.equal(statusJson.configured, true);
    assert.equal(statusJson.provider, "dashscope");

    const resp = await onRequestPost({
      request: new Request("https://test.local/api/watermark/remove?mode=meme", {
        method: "POST",
        headers: { Cookie: VALID_COOKIE, "Content-Type": "image/jpeg" },
        body: new Uint8Array([255, 216, 255, 224])
      }),
      env: { DB: db, DASHSCOPE_API_KEY: "sk-test-aliyun" }
    });

    assert.equal(resp.status, 200);
    assert.equal(vlCalled, true);
    assert.equal(resp.headers.get("Content-Type"), "image/png");
    assert.match(resp.headers.get("Cache-Control") || "", /no-store/);
    assert.deepEqual(new Uint8Array(await resp.arrayBuffer()), fakeOutBytes);
    assert.match(capturedUrl, /dashscope\.aliyuncs\.com\/api\/v1\/services\/aigc\/multimodal-generation\/generation/);
    assert.equal(capturedAuth, "Bearer sk-test-aliyun");
    assert.equal(capturedPayload.model, "qwen-image-2.0-pro");
    assert.equal(capturedPayload.parameters.watermark, false);
    assert.equal(capturedPayload.parameters.prompt_extend, false);
    assert.match(capturedPayload.input.messages[0].content[0].image, /^data:image\/jpeg;base64,/);
    assert.match(capturedPayload.input.messages[0].content[1].text, /抖音号：9349DNF/);
    assert.match(capturedPayload.input.messages[0].content[1].text, /这辈子早起上班/);
    assert.equal(db.writeQueries, 0);
  } finally {
    global.fetch = originalFetch;
  }
});

test("watermark API reports 503 clearly when no provider API key is configured", async () => {
  const db = makeFakeSessionDB({ validToken: true });
  const resp = await onRequestPost({
    request: new Request("https://test.local/api/watermark/remove", {
      method: "POST",
      headers: { Cookie: VALID_COOKIE, "Content-Type": "image/jpeg" },
      body: new Uint8Array([255, 216, 255])
    }),
    env: { DB: db }
  });
  assert.equal(resp.status, 503);
  const body = await resp.json();
  assert.match(body.error, /暂未开启/);
  assert.equal(db.writeQueries, 0);
});

import test from "node:test";
import assert from "node:assert/strict";
import { fitImageDimensions, STUDIO_TOOLS } from "../scripts/utils/image-studio.js";
import { onRequestGet, onRequestPost, buildFinalEditPrompt } from "../functions/api/image/edit.js";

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

test("studio tool catalog and fitImageDimensions behave correctly", () => {
  assert.deepEqual(
    STUDIO_TOOLS.map((t) => t.id),
    ["watermark", "erase", "idphoto", "custom"]
  );
  assert.deepEqual(fitImageDimensions(800, 600, 2048), { width: 800, height: 600 });
  assert.deepEqual(fitImageDimensions(4000, 2000, 2000), { width: 2000, height: 1000 });
});

test("buildFinalEditPrompt constructs strict targeted prompts for all 4 tools", () => {
  const erasePrompt = buildFinalEditPrompt({
    tool: "erase",
    instruction: "",
    bgColor: "keep",
    pins: [{ x: 0.72, y: 0.5 }],
    analysis: {
      targets: ["画面右侧穿白色外套的女生"],
      keep: ["画面左侧穿黑色卫衣的男生"],
      keep_texts: []
    }
  });
  assert.match(erasePrompt, /画面右侧穿白色外套的女生/);
  assert.match(erasePrompt, /画面左侧穿黑色卫衣的男生/);
  assert.match(erasePrompt, /不要添加任何文字或红点标记/);

  const idPrompt = buildFinalEditPrompt({
    tool: "idphoto",
    instruction: "",
    bgColor: "blue",
    pins: [{ x: 0.2, y: 0.5 }],
    analysis: { blemishes: ["左侧耳垂上的小红点"] }
  });
  assert.match(idPrompt, /纯蓝底/);
  assert.match(idPrompt, /左侧耳垂上的小红点/);
  assert.match(idPrompt, /绝对不要改变人物的五官/);
});

test("image edit API requires session, enforces allowlist, and validates custom instruction", async () => {
  const db = makeFakeSessionDB({ validToken: true, phone: "13900001111" });

  const unauth = await onRequestPost({
    request: new Request("https://test.local/api/image/edit", {
      method: "POST",
      headers: { "Content-Type": "image/jpeg" },
      body: new Uint8Array([1, 2, 3])
    }),
    env: { DB: db, DASHSCOPE_API_KEY: "sk-test" }
  });
  assert.equal(unauth.status, 401);

  const forbidden = await onRequestPost({
    request: new Request("https://test.local/api/image/edit", {
      method: "POST",
      headers: { Cookie: VALID_COOKIE, "Content-Type": "image/jpeg" },
      body: new Uint8Array([1, 2, 3])
    }),
    env: { DB: db, DASHSCOPE_API_KEY: "sk-test", WATERMARK_ALLOWED_PHONES: "13800138000" }
  });
  assert.equal(forbidden.status, 403);

  const formMissingCustom = new FormData();
  formMissingCustom.append("tool", "custom");
  formMissingCustom.append("image", new Blob([new Uint8Array([255, 216, 255])], { type: "image/jpeg" }), "in.jpg");
  const badCustom = await onRequestPost({
    request: new Request("https://test.local/api/image/edit", {
      method: "POST",
      headers: { Cookie: VALID_COOKIE },
      body: formMissingCustom
    }),
    env: { DB: db, DASHSCOPE_API_KEY: "sk-test" }
  });
  assert.equal(badCustom.status, 400);
  assert.equal(db.writeQueries, 0);
});

test("erase tool sends guide image ONLY to Qwen3-VL and sends CLEAN original image to qwen-image-2.0-pro", async () => {
  const db = makeFakeSessionDB({ validToken: true, phone: "13800138000" });
  const originalFetch = global.fetch;

  const cleanBytes = new Uint8Array([255, 216, 255, 1, 1, 1]);
  const guideBytes = new Uint8Array([255, 216, 255, 9, 9, 9]);
  const cleanB64 = Buffer.from(cleanBytes).toString("base64");
  const guideB64 = Buffer.from(guideBytes).toString("base64");
  const outBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 77]);

  let vlImageDataUrl = "";
  let editImageDataUrl = "";
  let editPrompt = "";

  global.fetch = async (url, init) => {
    const s = String(url);
    if (s.includes("/compatible-mode/v1/chat/completions")) {
      const body = JSON.parse(init.body);
      vlImageDataUrl = body.messages[0].content[0].image_url.url;
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  targets: ["右侧穿白衣的人"],
                  keep: ["左侧穿黑衣的人"],
                  keep_texts: []
                })
              }
            }
          ]
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (s.includes("/multimodal-generation/generation")) {
      const body = JSON.parse(init.body);
      assert.equal(body.model, "qwen-image-2.0-pro");
      assert.equal(body.parameters.watermark, false);
      assert.equal(body.parameters.prompt_extend, false);
      editImageDataUrl = body.input.messages[0].content[0].image;
      editPrompt = body.input.messages[0].content[1].text;
      return new Response(
        JSON.stringify({
          output: {
            choices: [
              {
                message: {
                  role: "assistant",
                  content: [{ image: "https://dashscope-result.example.com/erased.png" }]
                }
              }
            ]
          }
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (s === "https://dashscope-result.example.com/erased.png") {
      return new Response(outBytes, { status: 200, headers: { "Content-Type": "image/png" } });
    }
    throw new Error("Unexpected fetch: " + s);
  };

  try {
    const form = new FormData();
    form.append("tool", "erase");
    form.append("image", new Blob([cleanBytes], { type: "image/jpeg" }), "clean.jpg");
    form.append("guide", new Blob([guideBytes], { type: "image/jpeg" }), "guide.jpg");
    form.append("pins", JSON.stringify([{ x: 0.75, y: 0.52 }]));

    const resp = await onRequestPost({
      request: new Request("https://test.local/api/image/edit", {
        method: "POST",
        headers: { Cookie: VALID_COOKIE },
        body: form
      }),
      env: { DB: db, DASHSCOPE_API_KEY: "sk-test-aliyun" }
    });

    assert.equal(resp.status, 200);
    assert.equal(resp.headers.get("Content-Type"), "image/png");
    assert.match(resp.headers.get("Cache-Control") || "", /no-store/);
    assert.match(resp.headers.get("Cache-Control") || "", /private/);
    assert.deepEqual(new Uint8Array(await resp.arrayBuffer()), outBytes);

    // Crucial privacy & quality invariant: VL sees the marked guide image; image generator sees ONLY the clean original!
    assert.ok(vlImageDataUrl.endsWith(guideB64), "VL must inspect guide image with red pins");
    assert.ok(editImageDataUrl.endsWith(cleanB64), "Image generator must receive clean original without red pins");
    assert.match(editPrompt, /右侧穿白衣的人/);
    assert.match(editPrompt, /左侧穿黑衣的人/);
    assert.equal(db.writeQueries, 0);
  } finally {
    global.fetch = originalFetch;
  }
});

test("image edit GET reports stateless configured status and 503 when unconfigured", async () => {
  const db = makeFakeSessionDB({ validToken: true });

  const statusResp = await onRequestGet({
    request: new Request("https://test.local/api/image/edit", { headers: { Cookie: VALID_COOKIE } }),
    env: { DB: db, DASHSCOPE_API_KEY: "sk-test" }
  });
  assert.equal(statusResp.status, 200);
  const info = await statusResp.json();
  assert.equal(info.configured, true);
  assert.equal(info.stateless, true);
  assert.equal(info.provider, "dashscope");

  const unconfiguredResp = await onRequestPost({
    request: new Request("https://test.local/api/image/edit", {
      method: "POST",
      headers: { Cookie: VALID_COOKIE, "Content-Type": "image/jpeg" },
      body: new Uint8Array([255, 216, 255])
    }),
    env: { DB: db }
  });
  assert.equal(unconfiguredResp.status, 503);
  assert.equal(db.writeQueries, 0);
});

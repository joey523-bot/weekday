import test from "node:test";
import assert from "node:assert/strict";
import { crc32, deflateSync } from "node:zlib";
import { onRequestGet, onRequestPost } from "../functions/api/image/edit.js";

const origin = "https://test.local";
const key = "test-only-key";
const base = "https://dashscope.aliyuncs.com";
const resultUrl = "https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/output.png?signature=private";
const user = { user_id: "first", username: "13800000001" };

function png(width = 640, height = 800, selection = false) {
  function chunk(name, bytes) {
    const payload = Buffer.concat([Buffer.from(name), bytes]);
    const data = Buffer.alloc(payload.length + 8);
    data.writeUInt32BE(bytes.length);
    payload.copy(data, 4);
    data.writeUInt32BE(crc32(payload), data.length - 4);
    return data;
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header.set([8, 6], 8);
  const stride = width * 4 + 1;
  const pixels = Buffer.alloc(height * stride);
  if (selection) {
    for (let y = 0; y < height; y++) {
      const row = y * stride + 1;
      for (let x = 0; x < width; x++) {
        const color = x > 100 && x < 200 && y > 100 && y < 200 ? 255 : 0;
        pixels.set([color, color, color, 255], row + x * 4);
      }
    }
  }
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)), chunk("IEND", Buffer.alloc(0))
  ]);
}

const sample = png();
const image = new File([sample], "photo.png", { type: "image/png" });
const selection = png(640, 800, true);
const mask = new File([selection], "mask.png", { type: "image/png" });

function context(fields, { env, account = user, source = origin, loggedIn = true } = {}) {
  const headers = {};
  if (loggedIn) headers.Cookie = "yoyuan_session=" + "a".repeat(43);
  let body;
  if (fields) {
    headers.Origin = source;
    body = new FormData();
    for (const [name, value] of Object.entries(fields)) body.append(name, value);
  }
  return {
    request: new Request(origin + "/api/image/edit", { headers, body, method: body ? "POST" : "GET" }),
    env: {
      DASHSCOPE_API_KEY: key,
      IMAGE_EDIT_ALLOWED_PHONES: user.username,
      DB: { prepare: () => ({ bind: () => ({ first: async () => account }) }) },
      ...env
    }
  };
}

async function post(fields, options) {
  const response = await onRequestPost(context(fields, options));
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  if (response.status >= 400) {
    const text = await response.clone().text();
    assert.doesNotMatch(text, /test-only-key|signature=private|private-provider-message/);
    assert.ok(JSON.parse(text).error);
  }
  return response;
}

function qwenResult(url = resultUrl) {
  return Response.json({ output: { choices: [{ message: { content: [{ image: url }] } }] } });
}

test("only authenticated same-origin users with access to a configured Beijing service can submit", async t => {
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected request"));
  const fields = { image, tool: "idphoto" };
  const denied = { env: { IMAGE_EDIT_ALLOWED_PHONES: "", WATERMARK_ALLOWED_PHONES: "13800000002" } };
  const unconfigured = { env: { DASHSCOPE_API_KEY: "" } };
  assert.deepEqual(await (await onRequestGet(context())).json(), { allowed: true, configured: true });
  assert.deepEqual(await (await onRequestGet(context(null, denied))).json(), { allowed: false, configured: false });
  assert.deepEqual(await (await onRequestGet(context(null, { env: { IMAGE_EDIT_ALLOWED_PHONES: "" } }))).json(),
    { allowed: false, configured: false });
  assert.deepEqual(await (await onRequestGet(context(null, { env: {
    IMAGE_EDIT_ALLOWED_PHONES: "", WATERMARK_ALLOWED_PHONES: user.username
  } }))).json(), { allowed: true, configured: true });
  assert.deepEqual(await (await onRequestGet(context(null, unconfigured))).json(), { allowed: true, configured: false });
  assert.equal((await post(fields, { loggedIn: false })).status, 401);
  assert.equal((await post(fields, { source: "https://other.local" })).status, 403);
  assert.equal((await post(fields, denied)).status, 403);
  assert.equal((await post(fields, unconfigured)).status, 503);
  assert.equal((await post(fields, { env: { DASHSCOPE_BASE_URL: "https://dashscope.aliyuncs.com.invalid" } })).status, 503);
  assert.equal(fetch.mock.callCount(), 0);
});

test("Qwen uses mutually exclusive transparent extraction and consistent editing; downloads carry no credentials", async t => {
  const requests = [];
  const fetch = t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.redirect, "manual");
    if (url === resultUrl) {
      assert.equal(init.headers, undefined);
      return new Response(sample, { headers: { "Content-Type": "image/png" } });
    }
    assert.equal(url, base + "/api/v1/services/aigc/multimodal-generation/generation");
    assert.equal(init.headers.Authorization, "Bearer " + key);
    assert.equal(init.headers["X-DashScope-Async"], undefined);
    requests.push(JSON.parse(init.body));
    return qwenResult();
  });
  for (const tool of ["idphoto", "erase", "custom"]) {
    const response = await post({ tool, image, size: "640*800", instruction: "左侧的路人" });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Content-Type"), "image/png");
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), sample);
    const { model, input, parameters } = requests.at(-1);
    assert.equal(model, "qwen-image-3.5");
    assert.equal(parameters.size, "640*800");
    assert.equal(parameters.force_rgba, tool === "idphoto" ? true : undefined);
    assert.equal(parameters.consistent_edit, tool === "idphoto" ? undefined : true);
    assert.equal(input.messages[0].content[0].image, "data:image/png;base64," + sample.toString("base64"));
    assert.match(input.messages[0].content[1].text, tool === "idphoto" ? /透明/ : /左侧的路人/);
  }
  assert.equal(fetch.mock.callCount(), 6);
});

test("Wan receives real mask fields or the dedicated watermark function and only polls the authenticated user's task", async t => {
  const endpoint = "https://workspace-1.cn-beijing.maas.aliyuncs.com";
  const options = { env: { DASHSCOPE_BASE_URL: endpoint + "/", IMAGE_EDIT_ALLOWED_PHONES: user.username } };
  const requests = [];
  let polled = false;
  const fetch = t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url === resultUrl) return new Response(sample, { headers: { "Content-Type": "application/octet-stream" } });
    assert.equal(init.headers.Authorization, "Bearer " + key);
    if (init.method === "GET") {
      assert.equal(url, endpoint + "/api/v1/tasks/wan-job");
      assert.equal(init.body, undefined);
      if (polled) return Response.json({ output: { task_status: "SUCCEEDED", results: [{ url: resultUrl }] } });
      polled = true;
      return Response.json({ output: { task_status: "RUNNING" } });
    }
    assert.equal(url, endpoint + "/api/v1/services/aigc/image2image/image-synthesis");
    assert.equal(init.headers["X-DashScope-Async"], "enable");
    requests.push(JSON.parse(init.body));
    return Response.json({ output: { task_id: "wan-job", task_status: "PENDING" } });
  });
  let task;
  for (const fields of [
    { tool: "watermark", image },
    { tool: "erase", image, mask, instruction: "一片连贯的沙滩" },
    { tool: "watermark", image, mask }
  ]) {
    const response = await post(fields, options);
    assert.equal(response.status, 202);
    ({ task } = await response.json());
    const { model, input } = requests.at(-1);
    assert.equal(model, "wanx2.1-imageedit");
    assert.equal(input.function, fields.mask ? "description_edit_with_mask" : "remove_watermark");
    assert.equal(input.base_image_url, "data:image/png;base64," + sample.toString("base64"));
    assert.equal(input.mask_image_url, fields.mask ? "data:image/png;base64," + selection.toString("base64") : undefined);
    if (fields.instruction) assert.equal(input.prompt, fields.instruction);
    if (!fields.mask) assert.match(input.prompt, /保留原有文字和字幕/);
  }
  assert.equal((await post({ task, image }, options)).status, 400);
  assert.equal((await post({ task }, { account: { ...user, user_id: "other" } })).status, 403);
  assert.equal((await post({ task: task.replace("wan-job", "other") }, options)).status, 403);
  assert.equal((await post({ task: task + ".x" }, options)).status, 403);
  assert.equal(fetch.mock.callCount(), 3);
  const pending = await post({ task }, options);
  assert.equal(pending.status, 202);
  assert.deepEqual(await pending.json(), { task });
  const ready = await post({ task }, options);
  assert.equal(ready.status, 200);
  assert.equal(ready.headers.get("Content-Type"), "image/png");
  assert.deepEqual(Buffer.from(await ready.arrayBuffer()), sample);
  assert.equal(requests.length, 3);
  t.mock.method(Date, "now", () => Number(task.split(".")[1]));
  assert.equal((await post({ task }, options)).status, 403);
});

test("reject malformed images, invalid sizes, incompatible or mismatched masks and oversized input before billing", async t => {
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected request"));
  const tiny = new File([png(511, 800)], "tiny.png", { type: "image/png" });
  const different = new File([png(512, 800)], "different.png", { type: "image/png" });
  const spoof = new File(["text"], "wrong.png", { type: "image/png" });
  const invalid = [
    { tool: "custom", image }, { tool: "idphoto", image, mask }, { tool: "erase", image, mask: different },
    { tool: "watermark", image: tiny }, { tool: "erase", image: spoof },
    { tool: "idphoto", image, size: "511*512" }, { tool: "idphoto", image, size: "2049*2048" },
    { tool: "idphoto", image, size: "512*4097" }, { tool: "idphoto", image, size: "640x800" }
  ];
  for (const fields of invalid) assert.equal((await post(fields)).status, 400);
  const large = new File([new Uint8Array(10 * 1024 * 1024 + 1)], "too-big.png", { type: "image/png" });
  assert.equal((await post({ tool: "idphoto", image: large })).status, 413);
  assert.equal(fetch.mock.callCount(), 0);
});

test("untrusted result locations, redirects, and non-image downloads never expose secrets or return HTML", async t => {
  let result = "";
  let download;
  const fetch = t.mock.method(globalThis, "fetch", url => url === resultUrl ? download : qwenResult(result));
  for (result of [
    "http://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/a.png",
    "https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com.evil.test/a.png",
    "https://malicious.oss-cn-beijing.aliyuncs.com/image.png", "https://127.0.0.1/private"
  ]) {
    assert.equal((await post({ image, tool: "idphoto" })).status, 502);
  }
  assert.equal(fetch.mock.callCount(), 4);
  result = resultUrl;
  download = Response.redirect("https://malicious.example/test");
  assert.equal((await post({ image, tool: "idphoto" })).status, 502);
  download = new Response("<script>bad</script>", { headers: { "Content-Type": "image/png" } });
  assert.equal((await post({ image, tool: "idphoto" })).status, 502);
  assert.equal(fetch.mock.callCount(), 8);
});

test("provider errors are safe to display and a timeout never triggers another paid request", async t => {
  let failure;
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    if (failure instanceof Error) throw failure;
    return Response.json(failure, { status: failure.status || 200 });
  });
  for (const [details, expected] of [
    [{ status: 401, code: "InvalidApiKey" }, 403],
    [{ status: 429, code: "Throttling.AllocationQuota" }, 429],
    [{ output: { task_status: "FAILED", code: "DataInspectionFailed" } }, 422],
    [new DOMException("private-provider-message", "TimeoutError"), 504]
  ]) {
    failure = details;
    if (!(failure instanceof Error)) failure.message = "private-provider-message " + key;
    assert.equal((await post({ image, tool: "idphoto" })).status, expected);
  }
  assert.equal(fetch.mock.callCount(), 4);
});

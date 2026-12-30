// Standalone local browser acceptance. No cloud service receives images.
import { createRequire } from "node:module";
import { readFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { createServer } from "node:http";
import assert from "node:assert/strict";
import { DEFAULT_STATE } from "../scripts/config.js";
const { chromium, webkit } = createRequire(import.meta.url)(process.env.WEEKDAY_PLAYWRIGHT_PATH || "playwright");
const dir = "output/playwright/studio" + (process.env.WEEKDAY_WEBKIT ? "-webkit" : "");
await mkdir(dir, { recursive: true });
const errors = [],
  calls = [];
let wrong = false,
  wasmRequests = 0,
  holdWasm,
  page;
const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://localhost").pathname;
  if (path.endsWith(".wasm")) {
    wasmRequests++;
    await holdWasm;
  }
  if (path === "/api/image/edit") {
    if (req.method === "GET")
      return res.end(JSON.stringify({ configured: true, allowed: true, provider: "dashscope", detect: true }));
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const form = await new Request(origin + req.url, {
      method: "POST",
      headers: { "Content-Type": req.headers["content-type"] },
      body: Buffer.concat(chunks),
    }).formData();
    calls.push({ tool: form.get("tool"), instruction: form.get("instruction"), masked: !!form.get("mask") });
    if (form.get("tool") === "detect") return res.end(JSON.stringify({ boxes: [[100, 100, 400, 200]] }));
    const bytes = Buffer.from(await form.get("image").arrayBuffer());
    const size = wrong ? [700, 300] : [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
    const white = await page.evaluate(([w, h]) => {
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const g = c.getContext("2d");
      g.fillStyle = "white";
      g.fillRect(0, 0, w, h);
      return c.toDataURL().split(",")[1];
    }, size);
    res.setHeader("Content-Type", "image/png");
    return res.end(Buffer.from(white, "base64"));
  }
  const file = resolve("." + (path === "/" ? "/index.html" : path));
  try {
    if (!file.startsWith(process.cwd() + "/")) throw Error();
    const buf = await readFile(file);
    res.setHeader(
      "Content-Type",
      {
        js: "text/javascript",
        wasm: "application/wasm",
        html: "text/html",
        jpg: "image/jpeg",
        css: "text/css",
        png: "image/png",
      }[file.split(".").pop()] || "application/octet-stream",
    );
    res.end(buf);
  } catch {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = "http://127.0.0.1:" + server.address().port;
let browser;
try {
  browser = await (process.env.WEEKDAY_WEBKIT ? webkit : chromium).launch({
    executablePath: process.env.WEEKDAY_BROWSER_EXECUTABLE,
    headless: true,
  });
  page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    serviceWorkers: "block",
    timezoneId: "Asia/Shanghai",
  });
  page.setDefaultTimeout(8500);

  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.error(e);
  });
  await page.route("http*://**/*", async (route) => {
    const req = route.request(),
      u = new URL(req.url()),
      path = u.pathname;
    if (u.origin !== origin) return route.abort();
    if (!path.startsWith("/api/")) return route.continue();
    if (path === "/api/auth/session")
      return route.fulfill({ json: { user: { id: "fixture", phone: "10000000000" } } });
    if (path === "/api/account/sync") return route.fulfill({ json: { snapshot: DEFAULT_STATE, revision: 1 } });
    if (path === "/api/image/edit") return route.continue();
    return route.fulfill({ status: 503, json: {} });
  });
  const q = (s) => page.locator("#imageStudioDialog " + s),
    a = (k) => q('[data-act="' + k + '"]'),
    f = (k) => q('[data-field="' + k + '"]');
  const shot = async (name) => {
    await page.waitForTimeout(140);
    await page.screenshot({ path: dir + "/" + name + ".png" });
  };
  const layer = q("[data-layer=view]"),
    mask = q("[data-layer=mask]");
  const pixel = (x, y, el = layer) =>
    el.evaluate(
      (c, [x, y]) => [
        ...c.getContext("2d").getImageData(Math.floor(c.width * x), Math.floor(c.height * y), 1, 1).data,
      ],
      [x, y],
    );
  const click = async (x, y) => {
    const r = await layer.boundingBox();
    await page.mouse.click(r.x + r.width * x, r.y + r.height * y);
  };
  const wait = async () => {
    await q(".st-busy").waitFor({ state: "hidden" });
    await q(".st-recognition").waitFor({ state: "hidden" });
  };
  const open = async (tool, file) => {
    const chooser = page.waitForEvent("filechooser");
    await q('[data-tool="' + tool + '"]').click();
    await (await chooser).setFiles(file);
    await layer.waitFor();
    await wait();
  };
  await page.addInitScript(() => Object.defineProperty(navigator, "canShare", { value: () => false }));
  await page.goto(origin);
  await page.locator("[data-tab-button][data-switch-view=settings]").click();
  await page.locator("[data-open-dialog=imageStudioDialog]").click();
  await shot("tools");
  const fixture = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 640;
    c.height = 800;
    const g = c.getContext("2d");
    g.fillStyle = "#28465a";
    g.fillRect(0, 0, 640, 800);
    g.fillStyle = "white";
    g.font = "30px sans-serif";
    g.fillText("WEEKDAY", 75, 126);
    return c.toDataURL().split(",")[1];
  });
  const sample = { name: "sample.png", mimeType: "image/png", buffer: Buffer.from(fixture, "base64") };
  await open("watermark", sample);
  const r = await layer.boundingBox();
  await page.mouse.move(r.x + 0.1 * r.width, r.y + 0.1 * r.height);
  await page.mouse.down();
  await page.mouse.move(r.x + 0.4 * r.width, r.y + 0.2 * r.height, { steps: 5 });
  await page.mouse.up();
  await shot("watermark");
  await a("undo").click();
  assert.equal((await pixel(0.25, 0.15, mask))[3], 0);
  await a("redo").click();
  await a("apply").click();
  await wait();
  await shot("repair");
  await a("continue").waitFor();
  assert.deepEqual(await pixel(0.8, 0.7), [40, 70, 90, 255]);
  const diff = await layer.evaluate((c) => {
    const bytes = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    let inside = 0,
      outside = 0;
    for (let i = 0; i < bytes.length; i += 4) {
      const x = (i / 4) % c.width,
        y = Math.floor(i / 4 / c.width);
      const d = Math.max(Math.abs(bytes[i] - 40), Math.abs(bytes[i + 1] - 70), Math.abs(bytes[i + 2] - 90));
      if (x >= 63 && x < 257 && y >= 79 && y < 161) inside = Math.max(inside, d);
      else if (d) outside++;
    }
    return { inside, outside };
  });
  console.log("local watermark", diff);
  assert.equal(diff.outside, 0);
  assert.ok(diff.inside < 8);
  const download = page.waitForEvent("download", { timeout: 20000 });
  await a("save").click();
  assert.equal(await (await download).failure(), null);
  await a("adjust").click();
  await a("clear").click();
  await a("detect").click();
  await a("cancel").click();
  assert.equal(calls.length, 0);
  await a("detect").click();
  await a("confirm").click();
  await wait();
  assert.equal((await pixel(0.25, 0.15, mask))[3], 255);
  await a("cloud").click();
  await a("apply").click();
  await a("confirm").click();
  await wait();
  assert.match(await q(".st-message").innerText(), /光线或构图/);
  assert.deepEqual(await pixel(0.7, 0.7), [40, 70, 90, 255]);
  await a("device").click();
  await a("apply").click();
  await wait();
  await a("continue").click();
  await a("forget").click();
  const portrait = "assets/themes/jay-theme.jpg";
  // Loading a photo must never wait for an inference runtime, even on a cold cache.
  await open("idphoto", portrait);
  assert.equal(wasmRequests, 0);
  assert.equal(await q("[data-bg=keep]").getAttribute("aria-pressed"), "true");
  const originalFace = await pixel(0.69, 0.55);
  let unblock;
  holdWasm = new Promise((resolve) => {
    unblock = resolve;
  });
  await q("[data-bg=red]").click();
  await q(".st-recognition").waitFor();
  assert.equal(await q(".st-busy").isVisible(), false);
  assert.equal(await a("save").isDisabled(), true);
  await f("size").selectOption("two");
  await q("[data-bg=white]").click();
  await shot("loading");
  await a("stop-recognition").click();
  assert.equal(await a("save").isDisabled(), false);
  await f("size").selectOption("original");
  await q("[data-bg=red]").click();
  await a("retouch").click();
  await wait();
  await a("bg").click();
  assert.equal(await q("[data-bg=keep]").getAttribute("aria-pressed"), "true");
  const replace = async (image, width) => {
    const chooser = page.waitForEvent("filechooser");
    await a("pick").click();
    await (await chooser).setFiles(image);
    await page.waitForFunction(
      (w) => document.querySelector("#imageStudioDialog [data-layer=view]").width === w,
      width,
    );
    await wait();
  };
  await q("[data-bg=red]").click();
  await replace(sample, 640);
  assert.deepEqual(await pixel(0.8, 0.7), [40, 70, 90, 255]);
  await replace(portrait, 1024);
  await q("[data-bg=red]").click();
  await a("manual").click();
  await click(0.06, 0.08);
  assert.deepEqual(await pixel(0.06, 0.08), [217, 43, 43, 255]);
  await replace(sample, 640);
  await replace(portrait, 1024);
  await q("[data-bg=white]").click();
  await q("[data-bg=blue]").click();
  unblock();
  await wait();
  await shot("portrait");
  await page.setViewportSize({ width: 320, height: 640 });
  await f("size").selectOption("two");
  await shot("portrait-small");
  assert.ok(await q(".st-controls").evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await f("size").selectOption("original");
  await page.setViewportSize({ width: 390, height: 844 });
  const face = await pixel(0.69, 0.55);
  assert.deepEqual(face, originalFace);
  assert.deepEqual(await pixel(0.06, 0.08), [22, 152, 232, 255]);
  for (const [color, rgb] of [
    ["red", [217, 43, 43, 255]],
    ["white", [255, 255, 255, 255]],
  ]) {
    await q('[data-bg="' + color + '"]').click();
    assert.deepEqual(await pixel(0.06, 0.08), rgb);
    assert.deepEqual(await pixel(0.69, 0.55), face);
    await shot("portrait-" + color);
  }
  await q("[data-bg=keep]").click();
  assert.deepEqual(await pixel(0.69, 0.55), face);
  await q("[data-bg=red]").click();
  await f("size").selectOption("one");
  await a("apply").click();
  assert.deepEqual(await layer.evaluate((c) => [c.width, c.height]), [295, 413]);
  await a("adjust").click();
  await f("size").selectOption("original");
  await a("retouch").click();
  await click(0.68, 0.57);
  await a("apply").click();
  await wait();
  await a("adjust").click();
  assert.equal(calls.length, 2);
  await a("back").click();
  await a("forget").click();
  await open("erase", portrait);
  await click(0.7, 0.55);
  await wait();
  await shot("point");
  assert.equal((await pixel(0.7, 0.55, mask))[3], 255);
  assert.equal((await pixel(0.03, 0.12, mask))[3], 0);
  await a("subtract").click();
  await click(0.7, 0.55);
  assert.equal((await pixel(0.7, 0.55, mask))[3], 0);
  await a("undo").click();
  const start = Date.now();
  await a("apply").click();
  await wait();
  console.log("large local repair ms", Date.now() - start);
  await shot("erased");
  assert.deepEqual(
    await pixel(0.1, 0.1),
    await page.evaluate(async () => {
      const i = new Image();
      i.src = "/assets/themes/jay-theme.jpg";
      await i.decode();
      const c = document.createElement("canvas");
      c.width = i.width;
      c.height = i.height;
      const ctx = c.getContext("2d");
      ctx.drawImage(i, 0, 0);
      return [...ctx.getImageData(102, 153, 1, 1).data];
    }),
  );
  await a("adjust").click();
  await a("apply").click();
  await a("stop").click();
  await wait();
  assert.equal(await a("adjust").isVisible(), false);
  await a("zoom").click();
  await a("pan").click();
  await a("back").click();
  await q("[data-tool=custom]").click();
  await a("all").click();
  await f("brightness").fill("20");
  await a("apply").click();
  await wait();
  const lit = await pixel(0.1, 0.1);
  await a("compare").hover();
  await page.mouse.down();
  const before = await pixel(0.1, 0.1);
  await page.mouse.up();
  assert.equal(lit[0], before[0] + 20);
  await a("adjust").click();
  await a("local").click();
  await a("prompt").click();
  await click(0.7, 0.56);
  await f("instruction").fill("去掉反光，不要提亮");
  await shot("custom");
  wrong = true;
  await a("apply").click();
  await a("confirm").click();
  await wait();
  assert.match(await q(".st-message").innerText(), /比例/);
  assert.deepEqual(await pixel(0.1, 0.1), before);
  wrong = false;
  await a("apply").click();
  await a("confirm").click();
  await wait();
  assert.deepEqual(await pixel(0.7, 0.56), [255, 255, 255, 255]);
  assert.deepEqual(await pixel(0.1, 0.1), before);
  assert.deepEqual(calls.at(-1), { tool: "custom", instruction: "去掉反光，不要提亮", masked: true });
  await a("adjust").click();
  for (const [width, height] of [
    [320, 640],
    [1280, 840],
  ]) {
    await page.setViewportSize({ width, height });
    await shot("layout-" + width);
    assert.ok(await q(".st-controls").evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  }
  await q("[data-close-dialog]").click();
  await page.locator("[data-open-dialog=imageStudioDialog]").click();
  assert.equal(await a("forget").isVisible(), false);
  assert.equal(await layer.evaluate((c) => c.width), 1);
  assert.deepEqual(errors, []);
  console.log("PASS four studio tools", calls);
} finally {
  await browser?.close();
  server.close();
}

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
let fail = "",
  page,
  pending;
const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://localhost").pathname;
  if (path === "/api/image/edit") {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const form = await new Request(origin + path, {
      method: "POST",
      headers: { "Content-Type": req.headers["content-type"] },
      body: Buffer.concat(chunks),
    }).formData();
    const tool = form.get("tool");
    if (tool) {
      calls.push(tool);
      if (tool === "detect")
        return res.end(JSON.stringify({ boxes: fail === "empty" ? [] : [[100, 100, 400, 200]] }));
      const bytes = Buffer.from(await form.get("image").arrayBuffer());
      pending = { w: bytes.readUInt32BE(16), h: bytes.readUInt32BE(20), tool, fail };
      if (tool === "idphoto") {
        res.writeHead(202, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ task: "job", state: "PENDING" }));
      }
    }
    const output = await page.evaluate(({ w, h, tool, fail }) => {
      const c = document.createElement("canvas");
      c.width = fail === "ratio" ? w * 2 : w;
      c.height = h;
      const ctx = c.getContext("2d");
      ctx.fillStyle = fail === "light" || tool === "custom" ? "white" : "#28465a";
      if (tool === "idphoto") ctx.fillRect(w / 4, 0, w / 2, h);
      else ctx.fillRect(0, 0, c.width, c.height);
      return c.toDataURL().split(",")[1];
    }, pending);
    res.setHeader("Content-Type", "image/png");
    return res.end(Buffer.from(output, "base64"));
  }
  if (!/^\/(?:$|index.html$|styles\/|scripts\/|assets\/|manifest.webmanifest$)/.test(path)) {
    res.writeHead(404);
    return res.end();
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
  const layer = q("canvas");
  const pixel = (x, y) =>
    layer.evaluate((c, [x, y]) => [...c.getContext("2d").getImageData(x, y, 1, 1).data], [x, y]);
  const send = async (text) => {
    await q("textarea").fill(text);
    await q("form button").click();
    await q(".st-progress").waitFor({ state: "hidden" });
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
  await q("input").setInputFiles(sample);
  await layer.waitFor();
  assert.equal(calls.length, 0);
  await q("[data-tool=watermark]").click();
  await shot("ready");
  await q("form button").click();
  await a("restore").waitFor();
  assert.equal(
    await layer.evaluate((c) => {
      const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      return d.every((v, i) => v === [40, 70, 90, 255][i % 4]);
    }),
    true,
  );
  await a("restore").click();
  fail = "light";
  await send("去水印");
  assert.match(await q("[role=alert]").innerText(), /光线/);
  fail = "empty";
  await send("消除路人");
  assert.match(await q("[role=alert]").innerText(), /定位/);
  assert.equal(calls.at(-1), "detect");
  fail = "";
  await send("消除路人");
  assert.equal(calls.at(-1), "erase");
  await a("restore").click();
  await send("换红底");
  assert.deepEqual(await pixel(15, 15), [217, 43, 43, 255]);
  assert.deepEqual(await pixel(300, 300), [40, 70, 90, 255]);
  await send("白底一寸");
  assert.deepEqual(await pixel(15, 15), [255, 255, 255, 255]);
  assert.equal(await layer.evaluate((c) => c.width), 295);
  assert.equal(calls.filter((t) => t === "idphoto").length, 1);
  const saved = page.waitForEvent("download");
  await a("save").click();
  assert.equal(await (await saved).failure(), null);
  await a("restore").click();
  fail = "ratio";
  await send("换成蓝色外套");
  assert.match(await q("[role=alert]").innerText(), /比例/);
  fail = "";
  await send("换成蓝色外套");
  assert.equal(calls.at(-1), "custom");
  assert.deepEqual(await pixel(15, 15), [255, 255, 255, 255]);
  await a("compare").hover();
  await page.mouse.down();
  assert.deepEqual(await pixel(15, 15), [40, 70, 90, 255]);
  await page.mouse.up();
  await a("restore").click();
  await q("textarea").fill("蓝底");
  await q("form button").click();
  await a("stop").click();
  assert.equal(await a("save").isVisible(), false);
  for (const [width, height] of [
    [320, 640],
    [1280, 840],
  ]) {
    await page.setViewportSize({ width, height });
    await shot("layout-" + width);
    assert.ok(await q(".st-panel").evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  }
  await q("[data-close-dialog]").click();
  await page.locator("[data-open-dialog=imageStudioDialog]").click();
  assert.equal(await layer.isVisible(), false);
  assert.deepEqual(errors, []);
  console.log("PASS studio UI with simulated cloud responses", calls);
} finally {
  await browser?.close();
  server.close();
}

// Standalone local browser acceptance. No cloud service receives images.
import { createRequire } from "node:module";
import { readFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { createServer } from "node:http";
import assert from "node:assert/strict";
import { DEFAULT_STATE } from "../scripts/config.js";
const { chromium, webkit } = createRequire(import.meta.url)(process.env.WEEKDAY_PLAYWRIGHT_PATH || "playwright");
const dir = "output/playwright/studio-qa" + (process.env.WEEKDAY_WEBKIT ? "-webkit" : "");
await mkdir(dir, { recursive: true });
const errors = [];
const calls = [];
const polls = [];
let page, pending, fault;

function decodePicture(data) {
  const picture = new Image();
  picture.src = data;
  return picture.decode().then(() => [picture.width, picture.height]);
}

function makePicture({ w, h, tool, fault, mask }) {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.scale(w / 640, h / 800);
  if (mask) {
    // Simulate a provider that changes the entire patch. The UI must clip it to the user's brush.
    ctx.fillStyle = "#399ba2";
    ctx.fillRect(0, 0, 640, 800);
  } else if (tool === "custom" || fault === "opaque") {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, 640, 800);
  } else {
    if (tool !== "idphoto") {
      ctx.fillStyle = "#28465a";
      ctx.fillRect(0, 0, 640, 800);
      if (tool !== "watermark") {
        ctx.font = "32px sans-serif";
        ctx.fillStyle = "white";
        ctx.fillText("WEEKDAY", 35, 80);
      }
      if (tool !== "erase") {
        ctx.fillStyle = "#ec9f40";
        ctx.fillRect(510, 130, 75, 140);
      }
    }
    ctx.fillStyle = tool === "idphoto" ? "#123456" : "#f0b299";
    ctx.beginPath();
    ctx.ellipse(320, 328, 140, 195, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#26333d";
    ctx.beginPath();
    ctx.ellipse(320, 205, 156, 110, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(180, 196, 4, 125);
    ctx.fillStyle = tool === "idphoto" ? "#123456" : "#f5f5f5";
    ctx.beginPath();
    ctx.ellipse(320, 800, 300, 301, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  return canvas.toDataURL().split(",")[1];
}

const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://localhost").pathname;
  if (path === "/api/image/edit") {
    const json = (data, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    };
    if (req.method === "GET") return json({ configured: true });
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const form = await new Request(origin + path, {
      method: "POST",
      headers: { "Content-Type": req.headers["content-type"] },
      body: Buffer.concat(chunks),
    }).formData();
    const task = form.get("task");
    if (task) {
      polls.push(task);
      if (task !== pending?.task) return json({ error: "任务不存在" }, 404);
      if (pending.fault === "pending" || !pending.queried) {
        pending.queried = true;
        return json({ task }, 202);
      }
    } else {
      const tool = form.get("tool");
      const image = form.get("image");
      const raw = Buffer.from(await image.arrayBuffer());
      const mask = form.has("mask") ? Buffer.from(await form.get("mask").arrayBuffer()) : null;
      const [w, h] = await page.evaluate(decodePicture, "data:" + image.type + ";base64," + raw.toString("base64"));
      calls.push({ tool, instruction: form.get("instruction"), mask, w, h });
      if (tool === "caption") return json({ line: fault === "unknown" ? "" : fault === "short" ? "今天就去" : "周末出去走走" });
      pending = { tool, fault, mask: !!mask, w, h, task: "task-" + calls.length };
      if (fault === "server") return json({ error: "模型暂时不可用" }, 503);
      if (tool === "watermark" || mask || fault === "pending") return json({ task: pending.task }, 202);
    }
    const output = await page.evaluate(makePicture, pending);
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
        mjs: "text/javascript",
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
  async function newPage(guestAccountCalls, useModel = false) {
    const instance = await browser.newPage({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      serviceWorkers: "block",
      timezoneId: "Asia/Shanghai",
    });
    instance.setDefaultTimeout(8500);
    // Exercise the existing cloud fallback with deterministic simulated masks.
    if (!useModel) await instance.addInitScript(() => { window.Worker = undefined; });
    instance.on("pageerror", (e) => {
      errors.push(e.message);
      console.error(e);
    });
    await instance.route("http*://**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const path = url.pathname;
      if (url.origin !== origin) return route.abort();
      if (!path.startsWith("/api/") || path === "/api/image/edit") return route.continue();
      if (guestAccountCalls && /^\/api\/(auth|account)\//.test(path)) {
        guestAccountCalls.push(request.method() + " " + path);
        return route.fulfill({ status: 401, json: { error: "请先登录" } });
      }
      if (path === "/api/auth/session")
        return route.fulfill({ json: { user: { id: "fixture", phone: "10000000000" } } });
      if (path === "/api/account/sync") return route.fulfill({ json: { snapshot: DEFAULT_STATE, revision: 1 } });
      return route.fulfill({ status: 503, json: {} });
    });
    await instance.addInitScript(() => {
      Object.defineProperty(navigator, "canShare", { value: () => !!window.testShare });
      Object.defineProperty(navigator, "share", { value: async ({ files }) => {
        window.sharedPhoto = { name: files[0].name, size: files[0].size, type: files[0].type };
      } });
    });
    return instance;
  }
  page = await newPage();
  const q = (selector) => page.locator("#imageStudioDialog " + selector);
  const action = (id) => q('[data-act="' + id + '"]');
  const tool = (id) => q('[data-tool="' + id + '"]');
  const photo = q("canvas.st-photo");
  const mask = q("canvas.st-mask");
  const submit = q("form button[type=submit]");
  const shot = (name) => page.screenshot({ path: dir + "/" + name + ".png", animations: "disabled" });
  const pixel = (x, y) =>
    q("canvas.st-photo").evaluate((c, [x, y]) => [...c.getContext("2d").getImageData(x, y, 1, 1).data], [x, y]);
  const watermarkPixels = () =>
    q("canvas.st-photo").evaluate((canvas) =>
      [...canvas.getContext("2d").getImageData(30, 45, 180, 45).data]);
  async function paintAt(px, py, span = 0) {
    await q(".st-viewport").evaluate((viewport, [x, y]) => {
      viewport.scrollLeft = viewport.scrollWidth * x / 640 - viewport.clientWidth / 2;
      viewport.scrollTop = viewport.scrollHeight * y / 800 - viewport.clientHeight / 2;
    }, [px, py]);
    const bounds = await mask.boundingBox();
    const x = bounds.x + (bounds.width * px) / 640;
    const y = bounds.y + (bounds.height * py) / 800;
    await page.mouse.move(x, y - span);
    await page.mouse.down();
    if (span) await page.mouse.move(x, y + span, { steps: 6 });
    await page.mouse.up();
    assert.equal(await mask.evaluate((c, [x, y]) => c.getContext("2d").getImageData(x, y, 1, 1).data[3],
      [px, py]), 255);
  }
  async function downloadPixels(points, expectedSize) {
    const download = page.waitForEvent("download");
    await action("save").click();
    const saved = await download;
    assert.equal(await saved.failure(), null);
    const bytes = await readFile(await saved.path());
    assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], expectedSize);
    return page.evaluate(async ({ data, points }) => {
      const image = new Image();
      image.src = "data:image/png;base64," + data;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(image, 0, 0);
      return points.map(([x, y]) => [...ctx.getImageData(x, y, 1, 1).data]);
    }, { data: bytes.toString("base64"), points });
  }
  const send = async (instruction) => {
    await q("textarea").fill(instruction);
    await submit.click();
    await q(".st-progress").waitFor({ state: "hidden" });
  };
  async function openStudio() {
    await page.locator("[data-switch-view=settings]:visible").first().click();
    await page.locator("[data-open-dialog=imageStudioDialog]").click();
    await action("open").waitFor();
  }
  await page.goto(origin);
  await openStudio();
  const fixture = await page.evaluate(makePicture, { w: 640, h: 800 });
  const sample = { name: "sample.png", mimeType: "image/png", buffer: Buffer.from(fixture, "base64") };
  const pick = async () => {
    await q("input[type=file]").setInputFiles(sample);
    await q("canvas.st-photo").waitFor();
  };
  await pick();
  assert.equal(calls.length, 0);
  const face = await pixel(320, 360);
  const shirt = await pixel(320, 740);
  assert.ok((await watermarkPixels()).some((channel, i) => i % 4 === 0 && channel > 190));
  assert.deepEqual(face, [240, 178, 153, 255]);
  assert.deepEqual(shirt, [245, 245, 245, 255]);
  await send("换红底");
  await action("save").waitFor();
  assert.equal(calls.at(-1).tool, "idphoto");
  assert.deepEqual(await pixel(15, 15), [217, 43, 43, 255]);
  assert.deepEqual(await pixel(320, 360), face);
  assert.deepEqual(await pixel(320, 740), shirt);
  assert.deepEqual(await pixel(181, 294), [38, 51, 61, 255]);
  await shot("portrait");
  await action("zoom-in").click();
  await action("eraser").click();
  await paintAt(181, 294);
  await submit.click();
  assert.deepEqual(await pixel(181, 294), [217, 43, 43, 255]);
  await action("paint").click();
  await paintAt(181, 294);
  await submit.click();
  assert.deepEqual(await pixel(181, 294), [38, 51, 61, 255]);
  await action("zoom-fit").click();
  await send("白底一寸");
  assert.equal(calls.length, 1);
  const downloaded = await downloadPixels([[10, 10], [147, 180], [147, 380]], [295, 413]);
  assert.deepEqual(downloaded, [[255, 255, 255, 255], face, shirt]);
  await action("undo").click();
  assert.deepEqual(await pixel(15, 15), [217, 43, 43, 255]);
  await tool("idphoto").click();
  await send("换蓝底");
  assert.equal(calls.length, 1);
  assert.deepEqual(await pixel(15, 15), [22, 152, 232, 255]);
  await page.evaluate(() => { window.testShare = true; });
  await action("save").tap();
  await page.waitForFunction(() => window.sharedPhoto?.type === "image/png" && window.sharedPhoto?.size > 0);
  await page.evaluate(() => { window.testShare = false; });
  await action("restore").click();
  assert.deepEqual(await pixel(15, 15), [40, 70, 90, 255]);
  fault = "opaque";
  await send("证件照换蓝底");
  await q("[role=alert]").waitFor();
  assert.deepEqual(await pixel(320, 360), face);
  assert.deepEqual(await pixel(15, 15), [40, 70, 90, 255]);
  fault = "server";
  await send("去掉右边的路人");
  await q("[role=alert]").waitFor();
  assert.equal(calls.at(-1).tool, "erase");
  assert.deepEqual(await pixel(550, 200), [236, 159, 64, 255]);
  fault = "";
  await tool("erase").click();
  await send("去掉右边的路人，别删水印");
  assert.equal(calls.at(-1).tool, "erase");
  assert.equal(calls.at(-1).instruction, "去掉右边的路人，别删水印");
  assert.equal(calls.at(-1).mask, null);
  assert.deepEqual(await pixel(550, 200), [40, 70, 90, 255]);
  await action("restore").click();
  await send("去掉水印");
  assert.equal(calls.at(-1).tool, "watermark");
  assert.equal(calls.at(-1).mask, null);
  assert.equal(polls.length, 2);
  assert.equal(polls[0], polls[1]);
  assert.ok((await watermarkPixels()).every((v, i) => v === [40, 70, 90, 255][i % 4]));
  assert.deepEqual(await pixel(320, 360), face);
  await action("undo").click();
  assert.deepEqual(await pixel(550, 200), [236, 159, 64, 255]);
  await tool("erase").click();
  await action("paint").tap();
  await mask.waitFor();
  const hasPaint = () => mask.evaluate((c) =>
    c.getContext("2d").getImageData(0, 0, c.width, c.height).data.some((value) => value !== 0));
  await mask.press("Space");
  assert.equal(await hasPaint(), true);
  await action("undo-mask").click();
  assert.equal(await hasPaint(), false);
  const touchArea = await mask.boundingBox();
  await page.touchscreen.tap(touchArea.x + touchArea.width / 2, touchArea.y + touchArea.height / 2);
  assert.equal(await hasPaint(), true);
  await action("undo-mask").tap();
  assert.equal(await hasPaint(), false);
  await action("zoom-in").click();
  await paintAt(550, 200, 12);
  await shot("mask");
  await submit.click();
  await q(".st-progress").waitFor({ state: "hidden" });
  const local = calls.at(-1);
  assert.equal(local.tool, "erase");
  assert.ok(local.mask?.length > 0);
  assert.deepEqual([local.mask.readUInt32BE(16), local.mask.readUInt32BE(20)], [local.w, local.h]);
  assert.deepEqual(await pixel(550, 200), [57, 155, 162, 255]);
  assert.deepEqual(await pixel(320, 360), face);
  const localDownload = await downloadPixels([[550, 200], [320, 360], [320, 740]], [640, 800]);
  assert.deepEqual(localDownload, [[57, 155, 162, 255], face, shirt]);
  await action("compare").hover();
  await page.mouse.down();
  assert.deepEqual(await pixel(550, 200), [236, 159, 64, 255]);
  await page.mouse.up();
  await action("restore").click();
  await tool("custom").click();
  await send("换成蓝色外套");
  assert.equal(calls.at(-1).tool, "custom");
  assert.deepEqual(await pixel(15, 15), [255, 255, 255, 255]);
  await action("restore").click();
  fault = "pending";
  await q("textarea").fill("去掉水印");
  await submit.click();
  await action("stop").click();
  assert.equal(await action("save").isVisible(), false);
  assert.deepEqual(await pixel(320, 360), face);
  fault = "";
  await q("[data-close-dialog]").click();
  await page.locator("[data-open-dialog=imageStudioDialog]").click();
  await action("open").waitFor();
  assert.equal(await photo.isVisible(), false);
  await pick();
  for (const [width, height] of [[320, 640], [768, 900], [1280, 840], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    await page.waitForFunction(() => {
      const viewport = document.querySelector("#imageStudioDialog .st-viewport");
      const image = viewport.querySelector(".st-image");
      const scale = Math.min(viewport.clientWidth / 640, viewport.clientHeight / 800);
      return Math.abs(image.clientWidth - 640 * scale) <= 1 && Math.abs(image.clientHeight - 800 * scale) <= 1;
    });
    await shot(width === 1440 ? "desktop" : "layout-" + width);
    assert.ok(await q(".st-panel").evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  }
  console.log("PASS signed-in studio UI with simulated cloud responses", calls.map(({ tool }) => tool));

  await page.close();
  const guestAccountCalls = [];
  const guestStart = calls.length;
  const guestPollStart = polls.length;
  page = await newPage(guestAccountCalls);
  const anonymous = page.waitForResponse(origin + "/api/auth/session");
  await page.goto(origin);
  assert.equal((await anonymous).status(), 401);
  const auth = page.locator(".auth-screen");
  await auth.waitFor();
  const entry = auth.locator("[data-open-dialog=imageStudioDialog]");
  const readiness = page.waitForResponse(response =>
    response.url() === origin + "/api/image/edit" && response.request().method() === "GET");
  await entry.tap();
  await action("open").waitFor();
  assert.deepEqual(await (await readiness).json(), { configured: true });
  assert.ok(await q("[role=alert]").isHidden());
  await shot("guest");
  await pick();
  await tool("idphoto").tap();
  await q("[data-color=red]").tap();
  await q("form button[type=submit]").tap();
  await action("save").waitFor();
  assert.equal(calls.length, guestStart + 1);
  assert.equal(calls.at(-1).tool, "idphoto");
  assert.deepEqual(await pixel(15, 15), [217, 43, 43, 255]);
  assert.deepEqual(await pixel(320, 360), face);
  await action("restore").tap();
  await tool("watermark").tap();
  await q("form button[type=submit]").tap();
  await action("save").waitFor();
  assert.equal(calls.length, guestStart + 2);
  assert.equal(calls.at(-1).tool, "watermark");
  assert.equal(polls.length, guestPollStart + 2);
  assert.equal(polls.at(-1), polls.at(-2));
  assert.deepEqual(await pixel(320, 360), face);
  assert.ok((await watermarkPixels()).every((v, i) => v === [40, 70, 90, 255][i % 4]));
  const guestDownload = await downloadPixels([[38, 67], [320, 360]], [640, 800]);
  assert.deepEqual(guestDownload, [[40, 70, 90, 255], face]);
  // A different caption from the user sample. No transcript enters the editor.
  const guestPhoto = q("canvas.st-photo");
  const removeStamp = q("button.st-auto");
  const makeStamp = (twoLines) => {
    const canvas = document.createElement("canvas");
    canvas.width = 540;
    canvas.height = 360;
    const g = canvas.getContext("2d");
    g.fillStyle = "#20354b";
    g.fillRect(0, 0, 540, 360);
    g.translate(0, 215);
    g.fillStyle = "white";
    g.font = '400 42px "PingFang SC", sans-serif';
    if (twoLines) g.fillText("青山绿水白云", 82, 60);
    g.fillText(twoLines ? "今天就去爬山" : "周末出去走走", 82, 103);
    for (const rect of [
      [49, 74, 7, 33],
      [54, 79, 16, 6],
      [30, 96, 22, 5],
      [30, 97, 6, 14],
      [32, 109, 21, 5],
      [49, 103, 6, 9],
    ])
      g.fillRect(...rect);
    g.fillText("抖音号：8274387", 80, 114);
    return canvas.toDataURL().split(",")[1];
  };
  const loadStamp = async (twoLines) => {
    const marked = await page.evaluate(makeStamp, twoLines);
    await q("input[type=file]").setInputFiles({
      name: "sample.png",
      mimeType: "image/png",
      buffer: Buffer.from(marked, "base64"),
    });
    await action("save").waitFor({ state: "hidden" });
  };
  await loadStamp(true);
  await page.waitForFunction(() => document.querySelector("#imageStudioDialog canvas.st-photo").width === 540);
  assert.equal(await q("textarea").isVisible(), false);
  assert.equal(await removeStamp.innerText(), "一键去水印");
  const before = await guestPhoto.evaluate((c) => [...c.getContext("2d").getImageData(80, 235, 265, 45).data]);
  assert.deepEqual(await pixel(51, 300), [255, 255, 255, 255]);
  await removeStamp.tap();
  await action("save").waitFor({ timeout: 15000 });
  assert.deepEqual(await pixel(51, 300), [32, 53, 75, 255]);
  assert.deepEqual(
    await guestPhoto.evaluate((c) => [...c.getContext("2d").getImageData(80, 235, 265, 45).data]),
    before,
  );
  assert.ok(
    await guestPhoto.evaluate(
      (c) =>
        [...c.getContext("2d").getImageData(83, 300, 240, 18).data].filter((v, i) => i % 4 === 0 && v > 170).length >
        400,
    ),
  );
  assert.equal(calls.length, guestStart + 2, "matched captions stay on device");
  console.log("PASS one-click subtitle protection without typing or uploading");
  // With no adjacent line, automatic recognition must request a crop only.
  await loadStamp(false);
  fault = "unknown";
  await removeStamp.tap();
  await q("[role=alert]").waitFor();
  assert.match(await q("[role=alert]").innerText(), /已保留原图/);
  assert.deepEqual(await pixel(51, 300), [255, 255, 255, 255]);
  assert.equal(await action("save").isVisible(), false);
  fault = "";
  await removeStamp.tap();
  await action("save").waitFor({ timeout: 15000 });
  assert.deepEqual(await pixel(51, 300), [32, 53, 75, 255]);
  assert.deepEqual(
    calls.slice(guestStart + 2).map((c) => c.tool),
    ["caption", "caption"],
  );
  assert.ok(calls.slice(-2).every((c) => !c.instruction && c.w <= 1280 && c.h / c.w < 0.5));
  console.log("PASS uncertain captions preserve the original, verified OCR uses only the cropped region");
  // Even a correct prefix can fit the strokes, but must never erase the rest of the line.
  await loadStamp(true);
  await page.evaluate(() => {
    const decode = TextDecoder.prototype.decode;
    TextDecoder.prototype.decode = function (...args) {
      return this.encoding === "gb18030" ? "" : decode.apply(this, args);
    };
  });
  fault = "short";
  await removeStamp.tap();
  await q("[role=alert]").waitFor();
  assert.match(await q("[role=alert]").innerText(), /已保留原图/);
  assert.equal(calls.at(-1).tool, "caption");
  assert.equal(calls.length, guestStart + 5);
  assert.equal(await action("save").isVisible(), false);
  assert.deepEqual(await pixel(51, 300), [255, 255, 255, 255]);
  console.log("PASS partial transcripts cannot erase the rest of the caption");
  await q("[data-close-dialog]").tap();
  await page.locator("#imageStudioDialog").waitFor({ state: "hidden" });
  assert.ok(await auth.locator("#accountStartForm").isVisible());
  assert.ok(await entry.isVisible());
  assert.deepEqual(guestAccountCalls, ["GET /api/auth/session"]);
  assert.deepEqual(errors, []);
  console.log("PASS anonymous entry, portrait editing, async watermark cleanup and download without account actions");
  // Optional local photo. Keep personal fixtures out of source control.
  if (process.env.WEEKDAY_PORTRAIT_FIXTURE) {
    await page.close();
    page = await newPage([], true);
    const start = calls.length;
    await page.goto(origin);
    await page.locator(".auth-screen [data-open-dialog=imageStudioDialog]").tap();
    await q("input[type=file]").setInputFiles(process.env.WEEKDAY_PORTRAIT_FIXTURE);
    await q("canvas.st-photo").waitFor();
    await q("[data-color=red]").tap();
    await q("form button[type=submit]").tap();
    await action("save").waitFor({ timeout: 30000 });
    assert.match(await q(".st-note").innerText(), /MODNet/);
    assert.deepEqual(await pixel(15, 15), [217, 43, 43, 255]);
    await q("[data-color=white]").tap();
    assert.deepEqual(await pixel(15, 15), [255, 255, 255, 255]);
    assert.equal(calls.length, start, "local portrait inference must not upload the photo");
    assert.deepEqual(errors, []);
    console.log("PASS real MODNet model, local red and white backgrounds, no image API calls");
  }
} finally {
  await browser?.close();
  server.close();
}

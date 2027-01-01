const APP_VERSION = "20270101.studio.6";
const CACHE_NAME = `yoyuan-ledger-${APP_VERSION}`;
const STATIC_ASSETS = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./styles/main.css?v=20270101.studio.6",
  "./styles/desktop.css",
  "./styles/image-studio.css",
  "./scripts/views/desktop.js",
  "./scripts/utils/image-studio.js",
  "./scripts/utils/stamp-repair.js",
  "./scripts/utils/subtitle-repair.js",
  "./scripts/utils/caption-reader.js",
  "./scripts/utils/local-repair.js",
  "./scripts/views/image-studio.js",
  "./scripts/services/image-edit.js",
  "./scripts/services/portrait-model.js",
  "./scripts/services/portrait-worker.js",
  "./scripts/services/botanical.js",
  "./styles/lifestyle.css",
  "./styles/repeat.css",
  "./scripts/utils/lifestyle.js",
  "./scripts/views/lifestyle.js",
  "./assets/outfits/light.svg",
  "./assets/outfits/layer.svg",
  "./assets/outfits/warm.svg",
  "./styles/tokens.css",
  "./styles/base.css",
  "./styles/layout.css",
  "./styles/components.css",
  "./styles/serene.css",
  "./styles/ios-reminder.css",
  "./styles/xiaoman.css",
  "./styles/themes.css",
  "./scripts/app.js?v=20270101.studio.6",
  "./scripts/views/push-monitor.js",
  "./styles/push-monitor.css",
  "./scripts/config.js",
  "./scripts/state.js",
  "./scripts/utils/clockout.js",
  "./scripts/utils/work-plan.js",
  "./scripts/utils/earnings.js",
  "./scripts/views/earnings.js",
  "./scripts/views/leave.js",
  "./styles/earnings.css",
  "./scripts/views/clockout.js",
  "./scripts/utils/occurrence.js",
  "./scripts/utils/repeat.js",
  "./scripts/views/repeat.js",
  "./scripts/utils/cycle.js",
  "./scripts/views/cycle.js",
  "./scripts/views/occurrence.js",
  "./scripts/services/calendar.js",
  "./scripts/services/account.js",
  "./scripts/services/push.js",
  "./scripts/services/snooze.js",
  "./scripts/utils/snooze.js",
  "./scripts/services/theme.js",
  "./scripts/services/weather.js",
  "./scripts/utils/date.js",
  "./scripts/utils/reminder-default.js",
  "./scripts/utils/reminder-categories.js",
  "./scripts/utils/reminder-suggestions.js",
  "./scripts/utils/payday.js",
  "./scripts/utils/workday-calendar.js",
  "./scripts/utils/format.js",
  "./scripts/views/render.js",
  "./scripts/views/shell.js",
  "./assets/icons/app-icon-star-192.png",
  "./assets/icons/app-icon-star-512.png",
  "./assets/icons/apple-touch-icon-star.png",
  "./assets/themes/twinkle-theme.jpg",
  "./assets/themes/jay-theme.jpg"
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(Promise.all([activateCaches(), self.clients.claim()]));
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") {
    return;
  }

  const requestUrl = new URL(event.request.url);
  if (requestUrl.origin !== self.location.origin) {
    return;
  }
  if (requestUrl.pathname.startsWith("/api/")) {
    return;
  }
  if (requestUrl.pathname.startsWith(PORTRAIT_PATH)) {
    const file = requestUrl.pathname.slice(PORTRAIT_PATH.length);
    if (PORTRAIT_FILES.has(file)) {
      event.respondWith(portraitFile(file, "high").then(response => response.clone()));
      return;
    }
  }
  event.respondWith(networkFirst(event.request));
});

// Version the model separately from the application shell. These files are
// deliberately absent from STATIC_ASSETS so they cannot delay installation.
const PORTRAIT_VERSION = "v1";
const PORTRAIT_CACHE = "weekday-portrait-" + PORTRAIT_VERSION;
const PORTRAIT_PATH = "/assets/portrait/" + PORTRAIT_VERSION + "/";
const PORTRAIT_FILES = new Map([
  ["ort.wasm.min.mjs", 48259],
  ["ort-wasm-simd-threaded.mjs", 20856],
  ["ort-wasm-simd-threaded.wasm", 11210254],
  ["modnet-fp16.onnx", 12984781]
]);
const portraitDownloads = new Map();

async function activateCaches() {
  const keys = await caches.keys();
  const oldShells = keys.filter(key => key.startsWith("yoyuan-ledger-") && key !== CACHE_NAME);
  // Carry over any versioned model assets stored by the earlier on-demand loader.
  if (oldShells.length && !keys.includes(PORTRAIT_CACHE)) {
    const cache = await caches.open(PORTRAIT_CACHE);
    for (const file of PORTRAIT_FILES.keys()) {
      const path = PORTRAIT_PATH + file;
      const response = await caches.match(path);
      if (response?.ok) await cache.put(path, response).catch(() => {});
    }
  }
  const oldModels = keys.filter(key => key.startsWith("weekday-portrait-") && key !== PORTRAIT_CACHE);
  await Promise.all([...oldShells, ...oldModels].map(key => caches.delete(key)));
}

async function downloadPortraitFile(file, priority, report) {
  // Limit inactivity, not total duration. A slow connection can take several
  // minutes to deliver the weights even while making steady progress.
  const controller = new AbortController();
  let timer;
  const resetTimer = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), 60000);
  };
  resetTimer();
  try {
    const response = await fetch(PORTRAIT_PATH + file, { priority, signal: controller.signal });
    if (response.status !== 200 || !response.body || response.headers.get("content-type")?.includes("text/html")) {
      throw Error("Invalid portrait asset");
    }
    const bytes = new Uint8Array(PORTRAIT_FILES.get(file));
    const reader = response.body.getReader();
    let offset = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      resetTimer();
      bytes.set(value, offset);
      offset += value.byteLength;
      report(offset);
    }
    if (offset !== bytes.length) throw Error("Incomplete portrait asset");
    return bytes;
  } finally {
    clearTimeout(timer);
  }
}

async function loadPortraitFile(file, priority, report) {
  const path = PORTRAIT_PATH + file;
  const cache = await caches.open(PORTRAIT_CACHE).catch(() => null);
  const cached = await cache?.match(path);
  if (cached) return cached;
  const bytes = await downloadPortraitFile(file, priority, report);
  const type = file.endsWith(".mjs") ? "text/javascript" : file.endsWith(".wasm") ? "application/wasm" : "application/octet-stream";
  const result = new Response(bytes, { headers: { "Content-Type": type } });
  if (cache) await cache.put(path, result.clone()).catch(() => {});
  return result;
}

// Share one in-flight download across tabs, the UI and the inference worker.
function portraitFile(file, priority, onProgress) {
  let task = portraitDownloads.get(file);
  if (!task) {
    task = { loaded: 0, listeners: new Set() };
    portraitDownloads.set(file, task);
    task.promise = loadPortraitFile(file, priority, loaded => {
      task.loaded = loaded;
      for (const fn of task.listeners) fn(loaded);
    }).finally(() => portraitDownloads.delete(file));
  }
  if (onProgress) {
    task.listeners.add(onProgress);
    onProgress(task.loaded);
  }
  return task.promise;
}

async function preparePortrait(client) {
  if (!client) {
    // Limit background concurrency. One slow transfer should not block the other.
    const files = [...PORTRAIT_FILES.keys()];
    for (let i = 0; i < files.length; i += 2) {
      await Promise.allSettled(files.slice(i, i + 2).map(file => portraitFile(file, "low")));
    }
    return;
  }
  // Opening the editor starts remaining transfers immediately, without
  // restarting files that have already begun.
  const total = [...PORTRAIT_FILES.values()].reduce((sum, size) => sum + size, 0);
  let last = -1, received = 0;
  const send = percent => {
    if (percent === last) return;
    last = percent;
    client.postMessage({ type: "portrait-progress", percent });
  };
  const results = await Promise.allSettled([...PORTRAIT_FILES].map(async ([file, size]) => {
    let previous = 0;
    const report = loaded => {
      received += loaded - previous;
      previous = loaded;
      send(Math.min(99, Math.floor(100 * received / total)));
    };
    await portraitFile(file, "high", report);
    report(size);
  }));
  send(results.every(result => result.status === "fulfilled") ? 100 : null);
}

self.addEventListener("push", (event) => {
  const payload = event.data ? safeParse(event.data.text()) : {};
  const title = payload.title || "星期";
  const body = payload.body || "一条新的提醒已经到达。";

  const received = Date.now();
  const visible = Promise.resolve().then(() => self.registration.showNotification(title, {
      body,
      icon: "./assets/icons/app-icon-star-192.png",
      badge: "./assets/icons/app-icon-star-192.png",
      tag: payload.tag || "salary-reminder",
      data: {
        url: payload.url || "/",
        reminderId: payload.reminderId || ""
      }
    }));
  // The push event confirms device delivery independently of OS display and click.
  event.waitUntil(Promise.allSettled([visible, sendReceipts(payload.receipt, received)]).then(([display]) => {
    if (display.status === 'rejected') throw display.reason;
  }));
});

self.addEventListener("message", event => {
  if (event.data?.type === "prepare-portrait") {
    event.waitUntil(preparePortrait(event.data.foreground ? event.source : null).catch(() => {}));
  }
  if (event.data?.type === 'flush-push-receipts') event.waitUntil(sendReceipts().catch(() => {}));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  event.waitUntil(openNotification(event.notification.data));
});

async function openNotification(data = {}) {
  // Only navigate inside this application; never trust an external payload URL.
  const appUrl = new URL(self.registration.scope);
  let url;
  try {
    url = new URL(data.url || appUrl.href, appUrl);
  } catch {
    url = new URL(appUrl);
  }
  if (url.origin !== appUrl.origin || !url.pathname.startsWith(appUrl.pathname)) {
    url = new URL(appUrl);
  }
  if (data.reminderId) url.hash = new URLSearchParams({ reminder: data.reminderId }).toString();
  const windows = await clients.matchAll({ type: "window", includeUncontrolled: true });
  const target = windows.find((client) => client.url.startsWith(appUrl.href) && "navigate" in client);
  if (target) {
    try {
      // Hash navigation keeps a running app (and unsaved form input) alive.
      const current = new URL(target.url);
      if (url.hash && current.pathname === url.pathname) {
        url.search = current.search;
        url.hash += `&notification=${Date.now()}`;
      }
      const navigated = await target.navigate(url.href);
      if (navigated) return await navigated.focus();
    } catch {
      // A closed/discarded window can disappear between matchAll and navigate.
    }
  }
  return clients.openWindow ? clients.openWindow(url.href) : undefined;
}

function safeParse(value) {
  try {
    return JSON.parse(value);
  } catch (error) {
    return {};
  }
}

async function networkFirst(request) {
  try {
    const response = await fetch(request, { cache: "no-store" });
    if (response?.ok) {
      const cache = await caches.open(CACHE_NAME);
      cache.put(request, response.clone());
    }
    return response;
  } catch (error) {
    const cached = await caches.match(request);
    if (cached) {
      return cached;
    }

    if (request.mode === "navigate") {
      return caches.match("./index.html");
    }

    throw error;
  }
}

// Store only random one-use capabilities and the original device time. Retry on
// the next push or foreground/online event, including after a worker restart.
function receiptStore() {
  return new Promise((resolve,reject) => {
    const open = indexedDB.open('weekday-receipts',1);
    open.onupgradeneeded = () => open.result.createObjectStore('pending',{keyPath:'token'});
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
}
function transact(db,action) {
  return new Promise((resolve,reject) => {
    const tx = db.transaction('pending','readwrite');
    const req = action(tx.objectStore('pending'));
    tx.oncomplete = () => resolve(req.result);
    tx.onabort = () => reject(tx.error);
  });
}
async function sendReceipts(token,received) {
  const current = /^[a-f0-9-]{36}$/.test(token || '') ? [{token,received}] : [];
  let db, rows = current;
  try {
    db = await receiptStore();
    if (current.length) await transact(db,s => s.put(current[0]));
    rows = await transact(db,s => s.getAll());
  } catch { /* Direct reporting also works with local storage restricted. */ }
  try {
    await Promise.all(rows.map(async row => {
      const stale = Date.now()-row.received >= 30*86400000;
      if (!stale) {
        const response = await fetch('/api/push/receipt',{method:'POST',credentials:'omit',
          headers:{'Content-Type':'application/json'},body:JSON.stringify(row)});
        if (!response.ok && response.status !== 400) return;
      }
      if (db) await transact(db,s => s.delete(row.token));
    }));
  } finally { db?.close(); }
}

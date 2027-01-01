const APP_VERSION = "20270101.studio.4";
const CACHE_NAME = `yoyuan-ledger-${APP_VERSION}`;
const STATIC_ASSETS = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./styles/main.css?v=20270101.studio.4",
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
  "./scripts/app.js?v=20270101.studio.4",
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
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))
    )
  );
  self.clients.claim();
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
  // These versioned assets are large. Cache them on the first portrait edit
  // only, never as part of app installation or the normal network-first path.
  if (requestUrl.pathname.startsWith("/assets/portrait/v1/")) {
    event.respondWith(portraitAsset(event.request));
    return;
  }

  event.respondWith(networkFirst(event.request));
});

async function portraitAsset(request) {
  const cache = await caches.open(CACHE_NAME).catch(() => null);
  const cached = await cache?.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (cache && response.status === 200 && !response.headers.get("content-type")?.includes("text/html")) {
    await cache.put(request, response.clone()).catch(() => {});
  }
  return response;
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

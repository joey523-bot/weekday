const APP_VERSION = "20261230.weekday.2";
const CACHE_NAME = `yoyuan-ledger-${APP_VERSION}`;
// Bump only when replacing the bundled models or runtime.
const VISION_CACHE = "yoyuan-ledger-vision-0.10.32-1";
const STATIC_ASSETS = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./styles/main.css",
  "./styles/desktop.css",
  "./styles/image-studio.css",
  "./scripts/views/desktop.js",
  "./scripts/utils/image-studio.js",
  "./scripts/views/image-studio.js",
  "./scripts/views/studio-shell.js",
  "./scripts/services/image-edit.js",
  "./scripts/utils/image-segment.js",
  "./scripts/utils/segment-worker.js",
  "./scripts/utils/local-inpaint.js",
  "./scripts/utils/repair-worker.js",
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
  "./scripts/app.js",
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
      Promise.all(keys.filter((key) => key !== CACHE_NAME && key !== VISION_CACHE).map((key) => caches.delete(key)))
    )
  );
  self.clients.claim();
});

// A worker can time out while a slow connection is still downloading the runtime.
// Share only these public static files across retries, never inputs or API requests.
const visionDownloads = new Map();
async function visionAsset(request) {
  const cache = await caches.open(VISION_CACHE).catch(() => null);
  const hit = await cache?.match(request).catch(() => null);
  if (hit) return hit;
  const url = request.url;
  if (!visionDownloads.has(url)) {
    const download = fetch(url, { signal: AbortSignal.timeout(60000) }).then(async response => {
      if (cache && response.status === 200) await cache.put(request, response.clone()).catch(() => {});
      return response;
    }).finally(() => visionDownloads.delete(url));
    visionDownloads.set(url, download);
  }
  return (await visionDownloads.get(url)).clone();
}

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

  if (requestUrl.pathname.startsWith("/assets/vision/")) {
    const response = visionAsset(event.request);
    event.waitUntil(response.catch(() => {}));
    event.respondWith(response);
    return;
  }
  if (["/scripts/utils/segment-worker.js", "/scripts/utils/repair-worker.js"].includes(requestUrl.pathname)) {
    event.respondWith(caches.match(event.request, { cacheName: CACHE_NAME })
      .catch(() => null).then(hit => hit || fetch(event.request)));
    return;
  }
  event.respondWith(networkFirst(event.request));
});

self.addEventListener("push", (event) => {
  const payload = event.data ? safeParse(event.data.text()) : {};
  const title = payload.title || "星期";
  const body = payload.body || "一条新的提醒已经到达。";

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: "./assets/icons/app-icon-star-192.png",
      badge: "./assets/icons/app-icon-star-192.png",
      tag: payload.tag || "salary-reminder",
      data: {
        url: payload.url || "/",
        reminderId: payload.reminderId || ""
      }
    })
  );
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

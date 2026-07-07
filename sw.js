const CACHE_NAME = "emotion-mvp-v16-6-13";
const TASKS_VISION_BASE = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35";
const FACE_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";
const APP_SHELL = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./manifest.webmanifest",
  "./icons/icon.svg",
  "./icons/icon-180.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
];
// 預先嘗試快取的跨網域資源（其餘 wasm 變體由執行期快取補上）。
const MODEL_ASSETS = [
  `${TASKS_VISION_BASE}/vision_bundle.mjs`,
  FACE_MODEL_URL,
  `${TASKS_VISION_BASE}/wasm/vision_wasm_internal.js`,
  `${TASKS_VISION_BASE}/wasm/vision_wasm_internal.wasm`,
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await cache.addAll(APP_SHELL);
      // 模型較大且來自 CDN，用 allSettled 避免單一檔案失敗導致整個安裝失敗。
      await Promise.allSettled(MODEL_ASSETS.map((asset) => cache.add(asset)));
    })
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))
      )
      .then(() => self.clients.claim())
  );
});

function isModelAsset(url) {
  return (
    url.startsWith(TASKS_VISION_BASE) ||
    url === FACE_MODEL_URL ||
    /tasks-vision|mediapipe|face_landmarker|vision_wasm|\.task(\?|$)/i.test(url)
  );
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  const sameOrigin = url.origin === self.location.origin;

  // 1) 導覽請求（開啟頁面 / 重新整理）：先試網路，離線時回退到快取的 index.html。
  //    確保 Android / iPhone 離線重新開啟仍可載入 App 外殼。
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok) {
            caches.open(CACHE_NAME).then((cache) => cache.put("./index.html", response.clone()));
          }
          return response;
        })
        .catch(async () => {
          const cache = await caches.open(CACHE_NAME);
          return (
            (await cache.match(request)) ||
            (await cache.match("./index.html")) ||
            (await cache.match("./")) ||
            Response.error()
          );
        })
    );
    return;
  }

  // 2) face-api 程式庫與模型檔（跨網域、內容不變）：快取優先，背景補快取。
  if (isModelAsset(request.url)) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((response) => {
          if (response && (response.ok || response.type === "opaque")) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        });
      })
    );
    return;
  }

  // 3) 同網域 App 外殼（index.html、app.js、styles.css、manifest、icons）：
  //    stale-while-revalidate — 先回快取（離線可用），同時在背景更新，
  //    讓之後的版本更新能順利送達已安裝的使用者。
  if (sameOrigin) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(request);
        const network = fetch(request)
          .then((response) => {
            if (response && response.ok) cache.put(request, response.clone());
            return response;
          })
          .catch(() => null);
        return cached || (await network) || Response.error();
      })
    );
    return;
  }

  // 4) 其他跨網域請求：網路優先，失敗時嘗試快取。
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response && (response.ok || response.type === "opaque")) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(() => caches.match(request))
  );
});

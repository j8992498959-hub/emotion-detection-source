// Self-contained MediaPipe runtime package verification.
// Usage: node test-offline-package.mjs [package-directory]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const here = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(process.argv[2] || here);
const failures = [];
let passed = 0;

function check(name, condition) {
  if (condition) passed += 1;
  else failures.push(name);
}

function read(relativePath) {
  return fs.readFileSync(path.join(packageRoot, relativePath), "utf8");
}

function exists(relativePath) {
  return fs.existsSync(path.join(packageRoot, relativePath));
}

function listFiles(root, prefix = "") {
  return fs.readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const relative = path.posix.join(prefix, entry.name);
    const absolute = path.join(root, entry.name);
    return entry.isDirectory() ? listFiles(absolute, relative) : [relative];
  });
}

const runtimeFiles = ["index.html", "app.js", "sw.js"];
const firstPartyRuntimeFiles = ["index.html", "app.js", "sw.js", "manifest.webmanifest", "styles.css"];
const runtimeAssets = [
  "vendor/mediapipe/vision_bundle.mjs",
  "vendor/mediapipe/wasm/vision_wasm_internal.js",
  "vendor/mediapipe/wasm/vision_wasm_internal.wasm",
  "vendor/mediapipe/wasm/vision_wasm_nosimd_internal.js",
  "vendor/mediapipe/wasm/vision_wasm_nosimd_internal.wasm",
  "models/face_landmarker.task",
  "THIRD_PARTY_LICENSES.txt",
];
const localRuntimePaths = [
  "./vendor/mediapipe/vision_bundle.mjs",
  "./vendor/mediapipe/wasm",
  "./models/face_landmarker.task",
];
const externalRuntimeUrls = [
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35",
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
];

for (const asset of runtimeAssets) check(`存在本機 runtime 資產：${asset}`, exists(asset));

for (const runtimeFile of runtimeFiles) {
  if (!exists(runtimeFile)) {
    check(`存在執行期檔案：${runtimeFile}`, false);
    continue;
  }
  const source = read(runtimeFile);
  for (const externalUrl of externalRuntimeUrls) {
    check(`${runtimeFile} 不含外部 runtime URL：${externalUrl}`, !source.includes(externalUrl));
  }
}

for (const runtimeFile of firstPartyRuntimeFiles) {
  if (!exists(runtimeFile)) {
    check(`存在第一方 runtime 檔案：${runtimeFile}`, false);
    continue;
  }
  check(
    `${runtimeFile} 不含絕對外部 URL`,
    !/https?:\/\/[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?(?::\d+)?(?:[/?#]|$)/.test(read(runtimeFile))
  );
}

if (exists("index.html")) {
  const index = read("index.html");
  check("index.html 匯入本機 vision bundle", index.includes('from "./vendor/mediapipe/vision_bundle.mjs"'));
  check("index.html 的本機 module 載入失敗會發出 mpvision-error", index.includes('e.target.type === "module"'));
}
if (exists("app.js")) {
  const app = read("app.js");
  for (const localPath of localRuntimePaths) {
    check(`app.js 使用本機 runtime 路徑：${localPath}`, app.includes(localPath));
  }
  check("app.js 保留 Tasks Vision 0.10.35", app.includes('TASKS_VISION_VERSION = "0.10.35"'));
  check("app.js 列出 SIMD runtime", app.includes("vision_wasm_internal.wasm"));
  check("app.js 列出 non-SIMD runtime", app.includes("vision_wasm_nosimd_internal.wasm"));
  check(
    "app.js 的模型錯誤訊息不再要求先連網或先下載模型",
    ![
      "請確認網路可連線，或先在線上完成模型快取後再離線使用。",
      "模型初始化失敗：請確認網路後重新整理頁面再試。",
      "MediaPipe 模組尚未載入，請確認網路後重新整理。",
      "模型重新初始化失敗，請確認網路後重新整理頁面再試。",
    ].some((message) => app.includes(message))
  );
}
if (exists("sw.js")) {
  const sw = read("sw.js");
  check("sw.js 使用新版 offline cache 名稱", sw.includes('emotion-mvp-v16-6-13-offline-3'));
  check("app.js 與 sw.js 使用相同 cache 名稱", read("app.js").includes('emotion-mvp-v16-6-13-offline-3'));
  check("sw.js 以 cache.addAll 原子預快取", /cache\.addAll\([^)]*(?:APP_SHELL|PRECACHE_ASSETS)/s.test(sw));
  for (const localPath of localRuntimePaths) {
    check(`sw.js 預快取本機 runtime 路徑：${localPath}`, sw.includes(localPath));
  }
  check("sw.js 預快取 SIMD runtime", sw.includes("vision_wasm_internal.wasm"));
  check("sw.js 預快取 non-SIMD runtime", sw.includes("vision_wasm_nosimd_internal.wasm"));
}

for (const wasm of runtimeAssets.filter((asset) => asset.endsWith(".wasm"))) {
  if (exists(wasm)) {
    const bytes = fs.readFileSync(path.join(packageRoot, wasm));
    check(`${wasm} 具有 WebAssembly magic bytes`, bytes.subarray(0, 4).equals(Buffer.from([0x00, 0x61, 0x73, 0x6d])));
  }
}
if (exists("models/face_landmarker.task")) {
  check("Face Landmarker task 檔非空", fs.statSync(path.join(packageRoot, "models/face_landmarker.task")).size > 0);
}
if (exists("THIRD_PARTY_LICENSES.txt")) {
  const licenses = read("THIRD_PARTY_LICENSES.txt");
  check("第三方授權包含 Tasks Vision 0.10.35 attribution", licenses.includes("@mediapipe/tasks-vision 0.10.35"));
  check("第三方授權包含 Face Landmarker attribution", licenses.includes("Face Landmarker"));
  check("第三方授權包含完整 Apache 2.0 license", licenses.includes("Apache License") && licenses.includes("END OF TERMS AND CONDITIONS"));
}

const localReferences = [
  ["index.html", "manifest.webmanifest"],
  ["index.html", "icons/icon.svg"],
  ["index.html", "icons/icon-180.png"],
  ["index.html", "vendor/mediapipe/vision_bundle.mjs"],
  ["manifest.webmanifest", "icons/icon.svg"],
  ["manifest.webmanifest", "icons/icon-180.png"],
  ["manifest.webmanifest", "icons/icon-192.png"],
  ["manifest.webmanifest", "icons/icon-512.png"],
  ["app.js", "vendor/mediapipe/vision_bundle.mjs"],
  ["app.js", "vendor/mediapipe/wasm"],
  ["app.js", "models/face_landmarker.task"],
  ["sw.js", "vendor/mediapipe/vision_bundle.mjs"],
  ["sw.js", "vendor/mediapipe/wasm/vision_wasm_internal.js"],
  ["sw.js", "vendor/mediapipe/wasm/vision_wasm_internal.wasm"],
  ["sw.js", "vendor/mediapipe/wasm/vision_wasm_nosimd_internal.js"],
  ["sw.js", "vendor/mediapipe/wasm/vision_wasm_nosimd_internal.wasm"],
  ["sw.js", "models/face_landmarker.task"],
];
for (const [source, target] of localReferences) {
  const sourceText = exists(source) ? read(source) : "";
  check(`${source} 的本機參照存在：${target}`, exists(target) && sourceText.includes(target));
}

async function verifyFreshOfflineBootstrap() {
  if (!exists("app.js")) {
    check("新鮮離線設定仍嘗試本機 FilesetResolver", false);
    return;
  }
  let filesetBase = null;
  const elements = {};
  const makeElement = (id = "") => ({
    id, hidden: false, disabled: false, width: 640, height: 480, value: "", selectedOptions: [], style: {}, dataset: {},
    readyState: 4, videoWidth: 640, videoHeight: 480, paused: false,
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener() {}, removeEventListener() {}, append() {}, appendChild() {}, remove() {}, click() {},
    setAttribute() {}, getAttribute() { return null; }, querySelector() { return makeElement(); }, querySelectorAll() { return []; },
    getContext() { return new Proxy({}, { get: () => () => ({}) }); },
    getBoundingClientRect() { return { width: 640, height: 480, top: 0, left: 0 }; }, play() { return Promise.resolve(); },
  });
  const documentStub = {
    querySelector(selector) { const id = selector.startsWith("#") ? selector.slice(1) : selector; return elements[id] ||= makeElement(id); },
    getElementById(id) { return this.querySelector(`#${id}`); }, createElement() { return makeElement(); }, addEventListener() {},
    body: makeElement("body"), visibilityState: "visible",
  };
  const cache = { match: async () => undefined, add: async () => {}, addAll: async () => {}, put: async () => {} };
  const cachesStub = { match: async () => undefined, open: async () => cache, keys: async () => [] };
  const vision = {
    FilesetResolver: { forVisionTasks: async (base) => { filesetBase = base; return {}; } },
    FaceLandmarker: { createFromOptions: async () => ({ close() {} }) },
  };
  const windowStub = {
    MPVision: vision, caches: cachesStub, devicePixelRatio: 2, screen: { width: 1179, height: 2556 },
    location: { href: "http://127.0.0.1:4173/", reload() {} },
    matchMedia() { return { matches: false, addEventListener() {}, addListener() {} }; },
    addEventListener() {}, removeEventListener() {}, setInterval() { return 0; }, clearInterval() {},
    setTimeout() { return 0; }, clearTimeout() {}, requestAnimationFrame() { return 0; }, cancelAnimationFrame() {},
  };
  windowStub.window = windowStub;
  const navigatorStub = {
    onLine: false, userAgent: "Mozilla/5.0", language: "zh-TW", standalone: false,
    serviceWorker: { register: async () => ({ active: {} }), ready: Promise.resolve({}), getRegistration: async () => ({ active: {} }) },
    mediaDevices: { enumerateDevices: async () => [], getUserMedia: async () => ({}) },
  };
  const storage = { getItem() { return null; }, setItem() {}, removeItem() {} };
  const sandbox = {
    console, window: windowStub, document: documentStub, navigator: navigatorStub, caches: cachesStub, localStorage: storage,
    performance: { now: () => Date.now() }, requestAnimationFrame: windowStub.requestAnimationFrame, cancelAnimationFrame: windowStub.cancelAnimationFrame,
    setInterval: windowStub.setInterval, clearInterval: windowStub.clearInterval, setTimeout: windowStub.setTimeout, clearTimeout: windowStub.clearTimeout,
    matchMedia: windowStub.matchMedia, URL, Blob: class { constructor() {} }, Event: class { constructor(type) { this.type = type; } },
    fetch: async () => ({ ok: true, clone() { return {}; } }),
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(`${read("app.js")}\n;globalThis.__offlineLoadModels = loadModels;`, sandbox, { filename: "app.js" });
  let error = null;
  try {
    await sandbox.__offlineLoadModels();
  } catch (caught) {
    error = caught;
  }
  check("新鮮離線設定不拋出 MODEL_NOT_CACHED_OFFLINE", !String(error?.message || error).includes("MODEL_NOT_CACHED_OFFLINE"));
  check("新鮮離線設定仍嘗試本機 FilesetResolver", filesetBase === "./vendor/mediapipe/wasm");
}

await verifyFreshOfflineBootstrap();

if (process.argv[2]) {
  const allowed = new Set([
    "index.html",
    "styles.css",
    "app.js",
    "sw.js",
    "manifest.webmanifest",
    "icons/icon.svg",
    "icons/icon-180.png",
    "icons/icon-192.png",
    "icons/icon-512.png",
    ...runtimeAssets,
  ]);
  const files = listFiles(packageRoot).sort();
  const unexpected = files.filter((file) => !allowed.has(file));
  const missing = [...allowed].filter((file) => !files.includes(file));
  check("staging package 只包含 allowlisted runtime/licensing 檔案", unexpected.length === 0 && missing.length === 0);
  check("staging package 不含 Netlify _redirects 設定", !files.includes("_redirects"));
  check("staging package 不含 tests、Markdown、docs 或 fixtures", !files.some((file) => /(^|\/)(?:docs|fixtures)(\/|$)|(?:^|\/)test-[^/]+\.mjs$|\.md$/i.test(file)));
}

if (failures.length) {
  console.error(`❌ ${failures.length} 項 offline package 測試失敗：`);
  failures.forEach((failure) => console.error(`- ${failure}`));
  process.exit(1);
}

console.log(`✅ 全部 ${passed} 項 offline package 測試通過。`);

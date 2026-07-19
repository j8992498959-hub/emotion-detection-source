// Self-contained MediaPipe runtime package verification.
// Usage: node test-offline-package.mjs [package-directory]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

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

if (exists("index.html")) {
  const index = read("index.html");
  check("index.html 匯入本機 vision bundle", index.includes('from "./vendor/mediapipe/vision_bundle.mjs"'));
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
  check("sw.js 使用 offline cache 名稱", sw.includes('emotion-mvp-v16-6-13-offline-1'));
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
  ["app.js", "vendor/mediapipe/vision_bundle.mjs"],
  ["app.js", "vendor/mediapipe/wasm/vision_wasm_internal.js"],
  ["app.js", "vendor/mediapipe/wasm/vision_wasm_internal.wasm"],
  ["app.js", "vendor/mediapipe/wasm/vision_wasm_nosimd_internal.js"],
  ["app.js", "vendor/mediapipe/wasm/vision_wasm_nosimd_internal.wasm"],
  ["app.js", "models/face_landmarker.task"],
];
for (const [source, target] of localReferences) {
  check(`${source} 的本機參照存在：${target}`, exists(target));
}

if (process.argv[2]) {
  const allowed = new Set([
    "_redirects",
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
  check("staging package 不含 tests、Markdown、docs 或 fixtures", !files.some((file) => /(^|\/)(?:docs|fixtures)(\/|$)|(?:^|\/)test-[^/]+\.mjs$|\.md$/i.test(file)));
}

if (failures.length) {
  console.error(`❌ ${failures.length} 項 offline package 測試失敗：`);
  failures.forEach((failure) => console.error(`- ${failure}`));
  process.exit(1);
}

console.log(`✅ 全部 ${passed} 項 offline package 測試通過。`);

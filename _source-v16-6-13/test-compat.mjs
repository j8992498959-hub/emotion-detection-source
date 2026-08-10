// 相容性 / 安全降級自動測試（v16-6-10）。
// 在 vm 沙箱以 DOM stub 載入 app.js，取得 __emotionAppTestHooks，驗證降級與驗收修正的純邏輯。
// 涵蓋：GPU→CPU、720→640、第二 landmarker→單一分析器、短暫漏臉不歸零、連續 5 次穩定切換、55% 不確定門檻。
// 用法：node test-compat.mjs
import fs from "node:fs";
import vm from "node:vm";

const src = fs.readFileSync(new URL("./app.js", import.meta.url), "utf8");

function mkEl(id = "") {
  const el = {
    id, _text: "", hidden: false, disabled: false, width: 640, height: 480, value: "",
    readyState: 4, videoWidth: 640, videoHeight: 480, paused: false, selectedOptions: [],
    style: {}, dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener() {}, removeEventListener() {}, append() {}, appendChild() {}, remove() {},
    click() {}, setAttribute() {}, getAttribute() { return null; },
    querySelector() { return mkEl(); }, querySelectorAll() { return []; },
    getContext() { return new Proxy({}, { get: () => () => ({}) }); },
    getBoundingClientRect() { return { width: 640, height: 480, top: 0, left: 0 }; },
    play() { return Promise.resolve(); },
  };
  Object.defineProperty(el, "textContent", { get() { return el._text; }, set(v) { el._text = v; } });
  return el;
}
const els = {};
const doc = {
  querySelector(sel) { const id = sel.startsWith("#") ? sel.slice(1) : sel; if (!els[id]) els[id] = mkEl(id); return els[id]; },
  getElementById(id) { return doc.querySelector("#" + id); },
  createElement() { return mkEl(); }, addEventListener() {}, body: mkEl("body"), visibilityState: "visible",
};
const cachesStub = {
  async match() { return undefined; },
  async open() { return { match: async () => undefined, put: async () => {}, addAll: async () => {} }; },
  async keys() { return []; },
};
const win = {
  matchMedia() { return { matches: false, addEventListener() {}, addListener() {} }; },
  addEventListener() {}, removeEventListener() {}, setInterval() { return 0; }, clearInterval() {},
  setTimeout(fn) { return 0; }, clearTimeout() {}, requestAnimationFrame() { return 0; }, cancelAnimationFrame() {},
  devicePixelRatio: 3, screen: { width: 1206, height: 2622 },
  location: { href: "https://example.netlify.app/", reload() {} }, caches: cachesStub, MPVision: null,
};
win.window = win;
const nav = {
  userAgent: "Mozilla/5.0 (Linux; Android 14) Chrome/120",
  onLine: true, language: "zh-TW", standalone: false,
  serviceWorker: { register: async () => ({ active: {} }), getRegistration: async () => ({ active: {} }) },
  mediaDevices: { enumerateDevices: async () => [], getUserMedia: async () => ({}) },
};
const storage = { _d: {}, getItem(k) { return k in this._d ? this._d[k] : null; }, setItem(k, v) { this._d[k] = String(v); }, removeItem(k) { delete this._d[k]; } };
const sandbox = {
  console, window: win, document: doc, navigator: nav, caches: cachesStub, localStorage: storage,
  performance: { now: () => Date.now() }, requestAnimationFrame: win.requestAnimationFrame, cancelAnimationFrame: win.cancelAnimationFrame,
  setInterval: win.setInterval, clearInterval: win.clearInterval, setTimeout: win.setTimeout, clearTimeout: win.clearTimeout,
  matchMedia: win.matchMedia, URL, Blob: class { constructor() {} }, Event: class { constructor(t) { this.type = t; } },
  fetch: async () => ({ ok: true, clone: () => ({}) }),
};
sandbox.globalThis = sandbox;
sandbox.self = sandbox;

vm.createContext(sandbox);
vm.runInContext(src, sandbox, { filename: "app.js" });
const h = sandbox.window.__emotionAppTestHooks;
if (!h) { console.error("❌ 找不到 __emotionAppTestHooks"); process.exit(2); }

let passed = 0;
const failures = [];
const check = (name, cond) => { if (cond) passed++; else failures.push(name); };

// 1) GPU→CPU 切換判定
check("GPU + WebGL 錯誤 → 切 CPU", h.shouldSwitchToCpu("GPU", "WebGL context lost") === true);
check("GPU + gl_/ret_check 錯誤 → 切 CPU", h.shouldSwitchToCpu("GPU", "gl_ret_check failed") === true);
check("已是 CPU → 不再切", h.shouldSwitchToCpu("CPU", "WebGL context lost") === false);
check("GPU + 非圖形錯誤 → 不切", h.shouldSwitchToCpu("GPU", "some unrelated error") === false);

// 2) 1280x720 → 640x480 降級順序
const cands = h.buildCameraCandidates();
const widths = cands.map((c) => c.constraints?.video?.width?.ideal).filter(Boolean);
const i1280 = widths.indexOf(1280);
const i640 = widths.indexOf(640);
check("相機候選含 1280 與 640", i1280 >= 0 && i640 >= 0);
check("1280 排在 640 之前（優先 720、不支援降 640）", i1280 >= 0 && i640 >= 0 && i1280 < i640);
check("最後保留更低解析度 320 作為最終降級", widths.includes(320));

// 3) 第二 landmarker 建立失敗 → 單一分析器
check("IMAGE landmarker failed → 列入「單一分析器」",
  h.computeFallbackModes({ delegate: "GPU", videoWidth: 1280, imageLandmarkerState: "failed" }).includes("單一分析器"));
check("IMAGE landmarker ready → 不列「單一分析器」",
  !h.computeFallbackModes({ delegate: "GPU", videoWidth: 1280, imageLandmarkerState: "ready" }).includes("單一分析器"));
check("CPU + 640 + failed → 三項降級全列",
  h.computeFallbackModes({ delegate: "CPU", videoWidth: 640, imageLandmarkerState: "failed" }).length === 3);

// 4) 短暫漏臉不立即歸零
check("漏 1 次（100ms）→ 不清", h.shouldClearOnMiss(1, 100) === false);
check("漏 3 次（599ms）→ 不清", h.shouldClearOnMiss(3, 599) === false);
check("漏 4 次 → 清", h.shouldClearOnMiss(4, 100) === true);
check("距上次有臉 ≥600ms → 清", h.shouldClearOnMiss(1, 650) === true);

// 5) 400ms 內五個等距時間證據槽才切換情緒
h.resetDetectionStateForTest();
const cand = { key: "happy", label: "喜", confidence: 80, confidenceLevel: "高信心", isUncertain: false, auxiliary: "無", rawTop: { key: "happy", label: "喜", score: 0.8 } };
let r;
for (const now of [0, 100, 200, 300]) r = h.applyStableDecision(cand, now);
check("第 4 個時間槽仍未切換（穩定中）", r.key !== "happy");
r = h.applyStableDecision(cand, 400);
check("第 5 個時間槽切換為 happy", r.key === "happy");

// 6) 55% 不確定門檻（不得再用 40%）
const q = { multipleFaces: false, isSideFace: false };
const raw = (hap) => ({ happy: hap, angry: 0, sad: 0, surprised: 0, neutral: 0 });
const pct = (hap) => ({ happy: Math.round(hap * 100), angry: 0, sad: 0, surprised: 0, neutral: 0 });
const d50 = h.calibrateEmotion(raw(0.5), pct(0.5), q).decision;
const d70 = h.calibrateEmotion(raw(0.7), pct(0.7), q).decision;
check("信心 50%（<55）→ 不確定", d50.isUncertain === true);
check("信心 70%（≥55）→ 非不確定", d70.isUncertain === false);

// ===================== v16-6-11 新增 =====================

// 7) facingMode：exact 失敗後改 ideal（exact 候選排在 ideal 之前）
const vids = cands.map((c) => c.constraints?.video).filter((v) => v && typeof v === "object");
const firstExactFacing = vids.findIndex((v) => v.facingMode && v.facingMode.exact);
const firstIdealFacing = vids.findIndex((v) => v.facingMode && v.facingMode.ideal);
check("含 exact facingMode 候選", firstExactFacing >= 0);
check("含 ideal facingMode 候選", firstIdealFacing >= 0);
check("exact 排在 ideal 之前（exact 失敗才輪到 ideal）", firstExactFacing < firstIdealFacing);
check("含反向鏡頭保底候選", vids.some((v) => v.facingMode?.ideal === "environment"));
check("含幀率階梯（30fps 與 15fps）",
  vids.some((v) => v.frameRate?.ideal === 30) && vids.some((v) => v.frameRate?.ideal === 15));
check("最終保底 video:true", cands.some((c) => c.constraints?.video === true));

// 8) video frame watchdog：videoWidth=0 逾時（1500ms）才要求重啟相機
check("videoWidth=0 未逾時（1000ms）→ 不重啟", h.shouldRestartVideo(1000) === false);
check("videoWidth=0 逾時（1600ms）→ 要求重啟相機", h.shouldRestartVideo(1600) === true);

// 9) landmarker watchdog：連續失敗 / 長時間靜默 → 重建
check("連續 3 次推論失敗 → 重建 landmarker", h.shouldRebuildLandmarker(3, 0) === true);
check("僅 2 次失敗且無靜默 → 不重建", h.shouldRebuildLandmarker(2, 0) === false);
check("有畫面但 6 秒無成功推論 → 重建", h.shouldRebuildLandmarker(0, 6000) === true);

// 10) 多人入鏡：選「面積最大且最靠近中心」的主要臉，不固定 faces[0]
const smallCorner = { x: 10, y: 10, width: 40, height: 40 };
const bigCenter = { x: 280, y: 200, width: 160, height: 160 };
check("多人：faces[0] 是角落小臉時，選 index 1 的置中大臉", h.pickPrimaryFaceIndex([smallCorner, bigCenter], 640, 480) === 1);
check("多人：置中大臉在前面時仍選它（index 0）", h.pickPrimaryFaceIndex([bigCenter, smallCorner], 640, 480) === 0);
check("單臉回傳 0", h.pickPrimaryFaceIndex([smallCorner], 640, 480) === 0);

// 11) quality gate 與 finalConfidence（55% 門檻；quality 不合格 → 不確定）
const goodQ = h.computeQualityGate({ faceSizeRatio: 0.45, centerX: 0.5, centerY: 0.5, faceLuma: 0.5, yaw: 0.05 });
const badQ = h.computeQualityGate({ faceSizeRatio: 0.12, centerX: 0.5, centerY: 0.5, faceLuma: 0.1, yaw: 0.5 });
check("品質合格：gate ≥ 0.8", goodQ.quality >= 0.8);
check("品質不合格（臉小/過暗/側臉）：gate < 0.6", badQ.quality < 0.6);
check("blurScore 純函式存在（TODO：回 null 或 0..1）", (() => {
  const b = h.computeBlurScore();
  return b === null || (typeof b === "number" && b >= 0 && b <= 1);
})());
check("conf 50% + 品質好 → final < 55 → 不確定", h.computeFinalConfidence(50, goodQ.quality, 1) < 55);
check("conf 70% + 品質合格 + 穩定 → final ≥ 55 → 非不確定", h.computeFinalConfidence(70, goodQ.quality, 1) >= 55);
check("conf 70% + 品質不合格 → final < 55 → 不確定", h.computeFinalConfidence(70, badQ.quality, 1) < 55);
check("finalConfidence 只降權、不放大", h.computeFinalConfidence(70, 1, 1) <= 70);

// 12) 診斷報告純函式
const diag = h.buildDiagnosticsReport({ version: "vX", cacheName: "c", delegate: "GPU", latencyP50: 42.4, latencyP95: 99.9, fps: 4.44, fallbackHistory: [{ t: "t", event: "e" }] });
check("診斷報告含版本 / delegate / p50 / p95 / fps / fallbackHistory",
  diag.version === "vX" && diag.delegate === "GPU" && diag.latencyMsP50 === 42 && diag.latencyMsP95 === 100 && diag.fps === 4.4 && diag.fallbackHistory.length === 1);
check("診斷報告 policy 固定值（穩定 5 次、55% 門檻）",
  diag.policy.stabilityRequiredCount === 5 && diag.policy.uncertainThreshold === 55);
check("computePercentile 正確（p50 中位）", h.computePercentile([10, 20, 30], 50) === 20);
check("computePercentile 空陣列回 null", h.computePercentile([], 50) === null);

// 13) 文件版本與 Android 狀態檢查（不得把 Android 標成通過）
const readAsset = (name) => fs.readFileSync(new URL(`./${name}`, import.meta.url), "utf8");
const readme = readAsset("README.md");
const androidDoc = readAsset("ANDROID_TESTING.md");
const protoDoc = readAsset("PROTOTYPE_V16.md");
const swSrc = readAsset("sw.js");
const htmlSrc = readAsset("index.html");
check("README 版本文字為 v16-6-13", readme.includes("v16-6-13"));
check("ANDROID_TESTING 版本文字為 v16-6-13", androidDoc.includes("v16-6-13"));
check("PROTOTYPE_V16 版本文字為 v16-6-13", protoDoc.includes("v16-6-13"));
check("index.html 版本為 v16-6-13", htmlSrc.includes("v16-6-13"));
check("app.js APP_VERSION 為 v16-6-13", src.includes('APP_VERSION = "v16-6-13"'));
check("sw.js 快取名稱為 v16-6-13", swSrc.includes("emotion-mvp-v16-6-13"));
check("ANDROID_TESTING 標示「待實機確認」", androidDoc.includes("待實機確認"));
// Android 不可標成通過：最新版驗收清單必須全部是未勾選的「待實機確認」，不得出現已勾選項。
const latestSection = protoDoc.split("### v16-6-13")[1] || "";
check("v16-6-13 驗收清單存在且項目為「待實機確認」", /- \[ \] 待實機確認/.test(latestSection));
check("v16-6-13 驗收清單沒有任何已勾選（[x]）項目", !/- \[x\]/i.test(latestSection));
check("ANDROID_TESTING 未宣稱 Android 已通過", !/Android[^\n]{0,12}已通過|實機驗證：通過/.test(androidDoc));

if (failures.length === 0) {
  console.log(`✅ 全部 ${passed} 項相容性 / 降級測試通過（exact→ideal、解析度階梯、GPU→CPU、video watchdog、landmarker watchdog、漏臉不歸零、多人主臉、400ms 五槽穩定、quality gate、55%門檻、文件版本）。`);
} else {
  console.error(`❌ ${failures.length} 項失敗（通過 ${passed}）：`);
  failures.forEach((f) => console.error(`   - ${f}`));
  process.exit(1);
}

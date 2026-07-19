// 32×32 臉部取樣 blurScore 自動測試。
// 用法：node test-blur.mjs
import fs from "node:fs";
import vm from "node:vm";

const src = fs.readFileSync(new URL("./app.js", import.meta.url), "utf8");

function mkEl(id = "") {
  const el = {
    id, _text: "", hidden: false, disabled: false, width: 640, height: 480, value: "",
    readyState: 4, videoWidth: 640, videoHeight: 480, paused: false, selectedOptions: [],
    style: {}, dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener() {}, removeEventListener() {}, append() {}, appendChild() {}, remove() {}, click() {},
    setAttribute() {}, getAttribute() { return null; }, querySelector() { return mkEl(); }, querySelectorAll() { return []; },
    getContext() { return new Proxy({}, { get: () => () => ({}) }); },
    getBoundingClientRect() { return { width: 640, height: 480, top: 0, left: 0 }; }, play() { return Promise.resolve(); },
  };
  Object.defineProperty(el, "textContent", { get() { return el._text; }, set(v) { el._text = v; } });
  return el;
}
const els = {};
const doc = {
  querySelector(sel) { const id = sel.startsWith("#") ? sel.slice(1) : sel; if (!els[id]) els[id] = mkEl(id); return els[id]; },
  getElementById(id) { return doc.querySelector("#" + id); }, createElement() { return mkEl(); }, addEventListener() {},
  body: mkEl("body"), visibilityState: "visible",
};
const cachesStub = { async match() {}, async open() { return { match: async () => undefined, put: async () => {}, addAll: async () => {} }; }, async keys() { return []; } };
const win = {
  matchMedia() { return { matches: false, addEventListener() {}, addListener() {} }; }, addEventListener() {}, removeEventListener() {},
  setInterval() { return 0; }, clearInterval() {}, setTimeout() { return 0; }, clearTimeout() {}, requestAnimationFrame() { return 0; }, cancelAnimationFrame() {},
  devicePixelRatio: 3, screen: { width: 1206, height: 2622 }, location: { href: "https://j8992498959-hub.github.io/emotion-detection-source/", reload() {} },
  caches: cachesStub, MPVision: null,
};
win.window = win;
const nav = { userAgent: "Mozilla/5.0 (iPhone) Safari/605.1", onLine: true, language: "zh-TW", standalone: false,
  serviceWorker: { register: async () => ({ active: {} }), getRegistration: async () => ({ active: {} }) },
  mediaDevices: { enumerateDevices: async () => [], getUserMedia: async () => ({}) } };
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

let passed = 0;
const failures = [];
const check = (name, condition) => { if (condition) passed++; else failures.push(name); };

function rgba(width, height, pixelAt) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const value = pixelAt(x, y);
      const i = (y * width + x) * 4;
      data[i] = value;
      data[i + 1] = value;
      data[i + 2] = value;
      data[i + 3] = 255;
    }
  }
  return data;
}

const flat = rgba(32, 32, () => 128);
const checker = rgba(32, 32, (x, y) => ((x + y) % 2 ? 235 : 20));
const softEdge = rgba(32, 32, (x) => Math.round(80 + (x / 31) * 100));

const flatScore = h.computeBlurScore(flat, 32, 32, 0.5);
const checkerScore = h.computeBlurScore(checker, 32, 32, 0.5);
const softScore = h.computeBlurScore(softEdge, 32, 32, 0.5);
check("blurScore 輸出限制於 0–1", [flatScore, checkerScore, softScore].every((v) => typeof v === "number" && v >= 0 && v <= 1));
check("平坦影像的 blurScore 為 0", flatScore === 0);
check("高頻棋盤格比平滑漸層清晰", checkerScore > softScore && checkerScore > 0.8);
check("無效像素資料安全回 null", h.computeBlurScore(null, 32, 32, 0.5) === null && h.computeBlurScore(new Uint8ClampedArray(8), 32, 32, 0.5) === null);
check("尺寸不足安全回 null", h.computeBlurScore(flat, 2, 2, 0.5) === null);
check("低光無法可靠判斷時回 null", h.computeBlurScore(rgba(32, 32, () => 8), 32, 32, 8 / 255) === null);

const ideal = { faceSizeRatio: 0.4, centerX: 0.5, centerY: 0.5, faceLuma: 0.5, yaw: 0, pitch: 0, roll: 0 };
const legacyGate = h.computeQualityGate(ideal);
const sharpGate = h.computeQualityGate({ ...ideal, blurScore: 1 });
const blurredGate = h.computeQualityGate({ ...ideal, blurScore: 0 });
check("blurScore 缺失時維持舊 quality 行為", legacyGate.blurScore === null && legacyGate.quality === 1);
check("blurScore 使用預留 0.15 權重", Math.abs(blurredGate.quality - (1 / 1.15)) < 1e-9);
check("清晰分數 1 不降低理想品質", sharpGate.quality === 1);

if (failures.length) {
  console.error(`❌ ${failures.length} 項 blurScore 測試失敗：`);
  failures.forEach((name) => console.error(`- ${name}`));
  process.exit(1);
}
console.log(`✅ 全部 ${passed} 項 blurScore 測試通過。`);

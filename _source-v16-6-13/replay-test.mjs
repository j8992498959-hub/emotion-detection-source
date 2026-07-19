// 固定 JSON 幀序列 Replay Test；不解碼真實影片。
// 用法：node replay-test.mjs
import fs from "node:fs";
import vm from "node:vm";
import { summarizeReplay } from "./replay-core.mjs";

const appSource = fs.readFileSync(new URL("./app.js", import.meta.url), "utf8");
const frames = JSON.parse(fs.readFileSync(new URL("./fixtures/replay-frames.json", import.meta.url), "utf8"));

function mkEl(id = "") {
  const el = {
    id, _text: "", hidden: false, disabled: false, width: 640, height: 480, value: "",
    readyState: 4, videoWidth: 640, videoHeight: 480, paused: false, selectedOptions: [], style: {}, dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener() {}, removeEventListener() {}, append() {}, appendChild() {}, remove() {}, click() {},
    setAttribute() {}, getAttribute() { return null; }, querySelector() { return mkEl(); }, querySelectorAll() { return []; },
    getContext() { return new Proxy({}, { get: () => () => ({}) }); },
    getBoundingClientRect() { return { width: 640, height: 480, top: 0, left: 0 }; }, play() { return Promise.resolve(); },
  };
  Object.defineProperty(el, "textContent", { get() { return el._text; }, set(v) { el._text = v; } });
  return el;
}
const elements = {};
const documentStub = {
  querySelector(sel) { const id = sel.startsWith("#") ? sel.slice(1) : sel; if (!elements[id]) elements[id] = mkEl(id); return elements[id]; },
  getElementById(id) { return this.querySelector("#" + id); }, createElement() { return mkEl(); }, addEventListener() {},
  body: mkEl("body"), visibilityState: "visible",
};
const cachesStub = { async match() {}, async open() { return { match: async () => undefined, put: async () => {}, addAll: async () => {} }; }, async keys() { return []; } };
const windowStub = {
  matchMedia() { return { matches: false, addEventListener() {}, addListener() {} }; }, addEventListener() {}, removeEventListener() {},
  setInterval() { return 0; }, clearInterval() {}, setTimeout() { return 0; }, clearTimeout() {}, requestAnimationFrame() { return 0; }, cancelAnimationFrame() {},
  devicePixelRatio: 2, screen: { width: 1179, height: 2556 },
  location: { href: "https://j8992498959-hub.github.io/emotion-detection-source/", reload() {} }, caches: cachesStub, MPVision: null,
};
windowStub.window = windowStub;
const navigatorStub = {
  userAgent: "Mozilla/5.0 (iPhone) Safari/605.1", onLine: true, language: "zh-TW", standalone: false,
  serviceWorker: { register: async () => ({ active: {} }), getRegistration: async () => ({ active: {} }) },
  mediaDevices: { enumerateDevices: async () => [], getUserMedia: async () => ({}) },
};
const storage = { _d: {}, getItem(k) { return k in this._d ? this._d[k] : null; }, setItem(k, v) { this._d[k] = String(v); }, removeItem(k) { delete this._d[k]; } };
const sandbox = {
  console, window: windowStub, document: documentStub, navigator: navigatorStub, caches: cachesStub, localStorage: storage,
  performance: { now: () => Date.now() }, requestAnimationFrame: windowStub.requestAnimationFrame, cancelAnimationFrame: windowStub.cancelAnimationFrame,
  setInterval: windowStub.setInterval, clearInterval: windowStub.clearInterval, setTimeout: windowStub.setTimeout, clearTimeout: windowStub.clearTimeout,
  matchMedia: windowStub.matchMedia, URL, Blob: class { constructor() {} }, Event: class { constructor(t) { this.type = t; } },
  fetch: async () => ({ ok: true, clone: () => ({}) }),
};
sandbox.globalThis = sandbox;
sandbox.self = sandbox;
vm.createContext(sandbox);
vm.runInContext(appSource, sandbox, { filename: "app.js" });
const hooks = sandbox.window.__emotionAppTestHooks;

const result = summarizeReplay(frames, {
  createReacquireStabilizer: hooks.createReacquireStabilizer,
  advanceReacquireState: hooks.advanceReacquireState,
  computePercentile: hooks.computePercentile,
});

const failures = [];
const check = (name, condition) => { if (!condition) failures.push(name); };
check("固定序列 FPS 為 10", Math.abs(result.fps - 10) < 1e-9);
check("Face Lost transition 為 1", result.faceLostCount === 1);
check("Re-acquire transition 為 1", result.reacquireCount === 1);
check("重獲 baseline 加五幀等待全 blocked", result.timeline.slice(4, 10).every((frame) => frame.allowEmotionUpdate === false));
check("五個穩定比較幀後的下一幀才恢復更新", result.timeline[10].allowEmotionUpdate === true && result.timeline[10].phase === "Stable");
check("等待期不計入情緒切換", result.emotionSwitchCount === 1);
check("推論 mean/p50/p95 都可用", [result.inference.mean, result.inference.p50, result.inference.p95].every(Number.isFinite));
check("Face Quality 與 Emotion Confidence 可用", Number.isFinite(result.faceQuality) && Number.isFinite(result.emotionConfidence));
check("Face Quality 平均忽略 null", Math.abs(result.faceQuality - 0.839) < 1e-9);
check("Emotion Confidence 平均忽略 null", Math.abs(result.emotionConfidence - 0.785) < 1e-9);

console.log(`FPS: ${result.fps.toFixed(2)}`);
console.log(`inference mean / p50 / p95: ${result.inference.mean.toFixed(2)} / ${result.inference.p50.toFixed(2)} / ${result.inference.p95.toFixed(2)} ms`);
console.log(`Face Quality: ${result.faceQuality.toFixed(3)}`);
console.log(`Emotion Confidence: ${result.emotionConfidence.toFixed(3)}`);
console.log(`Face Lost 次數: ${result.faceLostCount}`);
console.log(`Re-acquire 次數: ${result.reacquireCount}`);
console.log(`情緒切換次數: ${result.emotionSwitchCount}`);

if (failures.length) {
  console.error(`❌ ${failures.length} 項 Replay 測試失敗：`);
  failures.forEach((name) => console.error(`- ${name}`));
  process.exit(1);
}
console.log(`✅ 全部 10 項 Replay Test 通過（固定 JSON，共 ${frames.length} 幀）。`);

// Re-acquire Stabilizer 自動測試。
// 用法：node test-reacquire.mjs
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
  setTimeout() { return 0; }, clearTimeout() {}, requestAnimationFrame() { return 0; }, cancelAnimationFrame() {},
  devicePixelRatio: 3, screen: { width: 1206, height: 2622 },
  location: { href: "https://j8992498959-hub.github.io/emotion-detection-source/", reload() {} },
  caches: cachesStub, MPVision: null,
};
win.window = win;
const nav = {
  userAgent: "Mozilla/5.0 (Linux; Android 14) Chrome/120", onLine: true, language: "zh-TW", standalone: false,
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
const check = (name, condition) => { if (condition) passed++; else failures.push(name); };

check("匯出四態常數", JSON.stringify(h.REACQUIRE_STATES) === JSON.stringify({
  stable: "Stable",
  faceLost: "Face Lost",
  faceReacquired: "Face Re-acquired",
  recalibrating: "Re-calibrating",
}));

let stabilizer = h.createReacquireStabilizer();
check("初始為 Stable", stabilizer.phase === "Stable");

let step = h.advanceReacquireState(stabilizer, { facePresent: false });
stabilizer = step.stabilizer;
check("漏臉進入 Face Lost 且禁止更新", stabilizer.phase === "Face Lost" && !step.allowEmotionUpdate);
check("Face Lost 只記一次 transition", step.faceLostTransition === true && stabilizer.faceLostCount === 1);
step = h.advanceReacquireState(stabilizer, { facePresent: false });
stabilizer = step.stabilizer;
check("持續漏臉不重複計數", step.faceLostTransition === false && stabilizer.faceLostCount === 1);

step = h.advanceReacquireState(stabilizer, { facePresent: true, landmarksStable: true });
stabilizer = step.stabilizer;
check("重新出現進入 Face Re-acquired", stabilizer.phase === "Face Re-acquired");
check("Re-acquire 幀只建立 Landmark baseline、不計穩定幀", step.reacquireTransition === true && stabilizer.reacquireCount === 1 && stabilizer.stableFrames === 0 && !step.allowEmotionUpdate);

for (let expected = 1; expected <= 5; expected++) {
  step = h.advanceReacquireState(stabilizer, { facePresent: true, landmarksStable: true });
  stabilizer = step.stabilizer;
  check(`第 ${expected} 個穩定幀仍禁止更新`, stabilizer.stableFrames === expected && !step.allowEmotionUpdate);
}
check("滿 5 幀時為 Re-calibrating", stabilizer.phase === "Re-calibrating" && stabilizer.stableFrames === 5);

step = h.advanceReacquireState(stabilizer, { facePresent: true, landmarksStable: true });
stabilizer = step.stabilizer;
check("第 6 個穩定幀才恢復 Stable 與情緒更新", stabilizer.phase === "Stable" && step.allowEmotionUpdate === true);

stabilizer = h.createReacquireStabilizer();
stabilizer = h.advanceReacquireState(stabilizer, { facePresent: false }).stabilizer;
stabilizer = h.advanceReacquireState(stabilizer, { facePresent: true, landmarksStable: true }).stabilizer;
stabilizer = h.advanceReacquireState(stabilizer, { facePresent: true, landmarksStable: true }).stabilizer;
step = h.advanceReacquireState(stabilizer, { facePresent: true, landmarksStable: false });
stabilizer = step.stabilizer;
check("不穩定 Landmark 重設連續計數", stabilizer.phase === "Re-calibrating" && stabilizer.stableFrames === 0 && !step.allowEmotionUpdate);

const base = [{ x: 0.4, y: 0.4 }, { x: 0.6, y: 0.4 }, { x: 0.5, y: 0.6 }];
const close = base.map((p) => ({ x: p.x + 0.001, y: p.y - 0.001 }));
const jump = base.map((p) => ({ x: p.x + 0.08, y: p.y }));
check("小位移 Landmark 視為穩定", h.areLandmarksStable(base, close) === true);
check("大位移 Landmark 視為不穩定", h.areLandmarksStable(base, jump) === false);
check("無效 Landmark 安全回 false", h.areLandmarksStable([], close) === false && h.areLandmarksStable(base, null) === false);

const neutralBaseline = Object.freeze({ smile: 0.12, browDown: 0.08 });
const baselineBefore = JSON.stringify(neutralBaseline);
stabilizer = h.createReacquireStabilizer();
h.advanceReacquireState(stabilizer, { facePresent: false, neutralBaseline });
check("狀態機不覆寫使用者中性 baseline", JSON.stringify(neutralBaseline) === baselineBefore);

const logBeforeBlockedWrite = h.getTestLog().length;
const blockedWrite = h.recordHumanLabelForTest("happy", h.advanceReacquireState(h.createReacquireStabilizer(), { facePresent: false }).stabilizer);
check("Face Lost / Re-acquire 期間不寫入人工驗證紀錄", blockedWrite === null && h.getTestLog().length === logBeforeBlockedWrite);

const canHoldStable = typeof h.createReacquireHeldSnapshot === "function";
check("提供最後穩定情緒保存函式", canHoldStable);
if (canHoldStable) {
  const held = h.createReacquireHeldSnapshot(
    { key: "happy", label: "喜", confidence: 82, confidenceLevel: "高信心", auxiliary: "無" },
    { finalKey: "uncertain", finalLabel: "不確定", confidence: 41, confidenceLevel: "不確定" }
  );
  check("等待期間優先保留最後穩定情緒而非最新低信心結果", held.finalKey === "happy" && held.finalLabel === "喜" && held.confidence === 82);
}

if (failures.length) {
  console.error(`❌ ${failures.length} 項 Re-acquire 測試失敗：`);
  failures.forEach((name) => console.error(`- ${name}`));
  process.exit(1);
}
console.log(`✅ 全部 ${passed} 項 Re-acquire Stabilizer 測試通過。`);

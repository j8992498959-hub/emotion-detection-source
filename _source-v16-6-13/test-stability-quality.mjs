// Baseline、品質 gate、單一情緒穩定器與 session diagnostics 固定回歸測試。
// 用法：node test-stability-quality.mjs
import fs from "node:fs";
import vm from "node:vm";

const src = fs.readFileSync(new URL("./app.js", import.meta.url), "utf8");
const fixture = JSON.parse(fs.readFileSync(new URL("./fixtures/stability-quality-frames.json", import.meta.url), "utf8"));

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
  getElementById(id) { return doc.querySelector("#" + id); }, createElement() { return mkEl(); },
  addEventListener() {}, body: mkEl("body"), visibilityState: "visible",
};
const cachesStub = { async match() {}, async open() { return { match: async () => undefined, put: async () => {}, addAll: async () => {} }; }, async keys() { return []; } };
const win = {
  matchMedia() { return { matches: false, addEventListener() {}, addListener() {} }; },
  addEventListener() {}, removeEventListener() {}, setInterval() { return 0; }, clearInterval() {},
  setTimeout() { return 0; }, clearTimeout() {}, requestAnimationFrame() { return 0; }, cancelAnimationFrame() {},
  devicePixelRatio: 3, screen: { width: 1206, height: 2622 },
  location: { href: "https://example.netlify.app/", reload() {} }, caches: cachesStub, MPVision: null,
};
win.window = win;
const nav = {
  userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)", onLine: true, language: "zh-TW", standalone: false,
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
const scenario = (id) => fixture.scenarios.find((entry) => entry.id === id);
const makeLandmarks = ({ missingRegion = "" } = {}) => {
  const landmarks = Array.from({ length: 478 }, (_, index) => ({ x: 0.35 + (index % 20) * 0.015, y: 0.25 + (index % 17) * 0.02, z: 0 }));
  const regions = { leftEye: [33, 133, 159, 145], rightEye: [263, 362, 386, 374], mouth: [61, 291, 13, 14] };
  for (const index of regions[missingRegion] || []) landmarks[index] = { x: Number.NaN, y: Number.NaN, z: 0 };
  return landmarks;
};
const candidate = (key, confidence = 80) => ({ key, label: key, confidence, confidenceLevel: "高", isUncertain: false, auxiliary: "無", rawTop: { key } });

check("固定資料覆蓋正臉、左右側臉、低光、背光、遮擋、Face Lost/Re-acquire、快速切換",
  ["front-good", "side-left", "side-right", "low-light", "backlight", "occlusion", "face-lost", "face-reacquired", "rapid-switch"].every((id) => scenario(id)));

const fullIntegrity = h.computeLandmarkIntegrity?.(makeLandmarks()) || {};
const occludedIntegrity = h.computeLandmarkIntegrity?.(makeLandmarks({ missingRegion: scenario("occlusion").missingRegion })) || {};
check("完整 landmark 可通過", fullIntegrity.score === 1 && !fullIntegrity.incomplete && !fullIntegrity.possibleOcclusion);
check("嘴部嚴重缺失標為可能遮擋", occludedIntegrity.possibleOcclusion === true && occludedIntegrity.incomplete === true);
check("完整正臉可校正", h.evaluateCalibrationQuality?.({ qualityScore: 0.9, qualityFlags: [], faceCount: 1 }).accepted === true);
check("側臉不可建立 baseline", h.evaluateCalibrationQuality?.({ qualityScore: 0.9, qualityFlags: ["sideFace"], faceCount: 1 }).accepted === false);
check("低品質不可建立 baseline", h.evaluateCalibrationQuality?.({ qualityScore: 0.6, qualityFlags: [], faceCount: 1 }).accepted === false);

check("暖機期間為 warming", h.resolveCapturePhase?.({ now: 900, warmupEndsAt: 1000 }) === "warming");
check("相機恢復優先為 recovering", h.resolveCapturePhase?.({ now: 1200, warmupEndsAt: 1000, recoveringCamera: true }) === "recovering");
if (h.setRunningForTest && h.startNeutralCalibrationForTest) {
  h.setRunningForTest(true);
  h.startNeutralCalibrationForTest({ mode: "auto" });
  const wiredState = h.getState();
  check("實際校正入口會保留 auto session", wiredState.calibratingNeutral === true && wiredState.calibrationSession?.mode === "auto");
  h.setRunningForTest(false);
} else {
  check("實際校正入口會保留 auto session", false);
}
let baseline = h.createBaselineCalibrationSession?.({ mode: "auto", requiredMs: 2000 });
if (baseline) {
  baseline = h.advanceBaselineCalibration(baseline, { now: 0, qualityAccepted: true, signals: { smile: 0.01 }, blendshapes: { _neutral: 0.9 } }).session;
  baseline = h.advanceBaselineCalibration(baseline, { now: 1000, qualityAccepted: false }).session;
  let result = h.advanceBaselineCalibration(baseline, { now: 2100, qualityAccepted: true, signals: { smile: 0.01 }, blendshapes: { _neutral: 0.9 } });
  check("低品質會重置連續校正", result.complete === false && result.reset === false && result.session.acceptedSince === 2100 && result.session.resetCount === 1);
  baseline = result.session;
  for (const now of [2600, 3100, 3600, 4100]) {
    result = h.advanceBaselineCalibration(baseline, { now, qualityAccepted: true, signals: { smile: 0.01 }, blendshapes: { _neutral: 0.9 } });
    baseline = result.session;
  }
  check("連續高品質滿 2 秒完成 baseline", result.complete === true && baseline.samples.length >= 5);
} else {
  check("低品質會重置連續校正", false);
  check("連續高品質滿 2 秒完成 baseline", false);
}

let stabilizer = h.createEmotionStabilityState?.();
if (stabilizer) {
  for (const [index, key] of scenario("rapid-switch").emotions.entries()) {
    stabilizer = h.advanceEmotionStability(stabilizer, { candidate: candidate(key), scores: { happy: 80, angry: 80 }, now: index * 100 }).stabilizer;
  }
  check("快速交錯不切換", stabilizer.currentDecision === null);
  let result;
  for (let index = 0; index < 5; index++) {
    result = h.advanceEmotionStability(stabilizer, { candidate: candidate("happy"), scores: { happy: 80, angry: 10 }, now: 1000 + index * 100 });
    stabilizer = result.stabilizer;
  }
  check("5/7 投票加 dwell 後進入 happy", result.decision?.key === "happy" && result.voteCount >= 5);
  const held = h.advanceEmotionStability(stabilizer, { candidate: candidate("angry"), scores: { happy: 80, angry: 90 }, now: 2000, allowUpdate: false });
  check("品質 gate 關閉時不寫歷史並維持決策", held.decision?.key === "happy" && held.stabilizer.history.length === stabilizer.history.length);
} else {
  check("快速交錯不切換", false);
  check("5/7 投票加 dwell 後進入 happy", false);
  check("品質 gate 關閉時不寫歷史並維持決策", false);
}

const leftFlags = h.computeQualityFlags({ ...scenario("side-left") });
const rightFlags = h.computeQualityFlags({ ...scenario("side-right") });
const lowFlags = h.computeQualityFlags({ ...scenario("low-light") });
const backlitFlags = h.computeQualityFlags({ ...scenario("backlight") });
const blurFlags = h.computeQualityFlags({ ...scenario("blur") });
const occlusionFlags = h.computeQualityFlags({ landmarkIntegrity: occludedIntegrity });
check("左右側臉都阻擋", leftFlags.includes("sideFace") && rightFlags.includes("sideFace"));
check("背光與低光可區分", backlitFlags.includes("backlit") && lowFlags.includes("dark") && !lowFlags.includes("backlit"));
check("背光提示優先要求避免背光", h.suggestAction(backlitFlags) === "請避免背光");
check("模糊與 landmark 遮擋可辨識", blurFlags.includes("blurry") && occlusionFlags.includes("landmarkIncomplete") && occlusionFlags.includes("possibleOcclusion"));

let session = h.createSessionDiagnostics?.(0);
if (session) {
  session = h.recordSessionEvent(session, { type: "quality", state: "good", now: 10 });
  session = h.recordSessionEvent(session, { type: "quality", state: "good", now: 20 });
  session = h.recordSessionEvent(session, { type: "capture", state: "tracking", now: 25 });
  session = h.recordSessionEvent(session, { type: "quality", state: "good", now: 26 });
  session = h.recordSessionEvent(session, { type: "face", state: "lost", now: 30 });
  session = h.accumulateSessionFrame(session, { faceQuality: 0.8, confidence: 70, qualityFlags: ["dark"] });
  const summary = h.buildSessionSummary(session, 1000);
  check("同類狀態未改變時不逐幀重複記錄", session.events.length === 3);
  check("session summary 計算平均值與次數", summary.averageFaceQuality === 0.8 && summary.faceLostCount === 1 && summary.qualityIssueCounts.dark === 1);
  check("事件只含文字與數字、不含影像資料", !JSON.stringify(session).match(/image|pixels|rgba|landmarks/i));
  const diag = h.buildDiagnosticsReport({ transitionLog: session.events, sessionSummary: summary });
  check("Diagnostics JSON 含 transition log 與 summary", diag.transitionLog.length === 3 && diag.sessionSummary.faceLostCount === 1);
} else {
  check("相鄰重複事件不重複記錄", false);
  check("session summary 計算平均值與次數", false);
  check("事件只含文字與數字、不含影像資料", false);
  check("Diagnostics JSON 含 transition log 與 summary", false);
}

if (failures.length) {
  console.error(`❌ ${failures.length} 項 Baseline/Stability/Quality/Session 測試失敗（通過 ${passed}）：`);
  failures.forEach((name) => console.error(`- ${name}`));
  process.exit(1);
}
console.log(`✅ 全部 ${passed} 項 Baseline/Stability/Quality/Session 固定回歸測試通過。`);

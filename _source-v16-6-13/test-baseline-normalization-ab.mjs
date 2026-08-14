// Baseline Raw / subtraction / normalized delta A/B 與 speaking calibration gate 固定回歸。
// 用法：node test-baseline-normalization-ab.mjs
import fs from "node:fs";
import vm from "node:vm";

const src = fs.readFileSync(new URL("./app.js", import.meta.url), "utf8");
const swSrc = fs.readFileSync(new URL("./sw.js", import.meta.url), "utf8");
const fixture = JSON.parse(fs.readFileSync(new URL("./fixtures/baseline-normalization-ab.json", import.meta.url), "utf8"));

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
  location: { href: "https://example.github.io/emotion/", reload() {} }, caches: cachesStub, MPVision: null,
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
const closeTo = (actual, expected, tolerance = 0.000001) => Math.abs(Number(actual) - Number(expected)) <= tolerance;
const scenarios = Object.fromEntries(fixture.scenarios.map((entry) => [entry.id, entry]));
const requiredIds = ["neutral", "happy", "angry", "sad", "neutral-speaking", "happy-speaking", "side-left", "side-right", "low-light", "backlight", "mouth-occlusion", "eye-occlusion", "face-lost-reacquire"];
check("Baseline A/B fixture 覆蓋全部指定情境", requiredIds.every((id) => scenarios[id]));

const forbiddenPayloadKeys = new Set(["image", "images", "audio", "video", "pixels", "canvas", "blob", "base64", "landmarks", "coordinates", "x", "y", "z"]);
const containsForbiddenPayloadKey = (value) => {
  if (Array.isArray(value)) return value.some(containsForbiddenPayloadKey);
  if (!value || typeof value !== "object") return false;
  return Object.entries(value).some(([key, child]) => forbiddenPayloadKeys.has(key.toLowerCase()) || containsForbiddenPayloadKey(child));
};
check("fixture 明確標示 synthetic 且不含媒體/座標資料", /Synthetic/.test(fixture.description) && !containsForbiddenPayloadKey(fixture));
check("Temporal Window 固定為 400ms", fixture.windowMs === 400);

const clamp01 = (value) => Math.max(0, Math.min(1, Number(value) || 0));
const targeted = (name) => name === "jawOpen" || name.startsWith("mouth") || name.startsWith("eye") || name.startsWith("brow");
function transformForMode(frame, baseline, mode) {
  const values = Object.fromEntries(h.MEDIAPIPE_BLENDSHAPE_NAMES.map((name) => [name, clamp01(frame?.[name])]));
  const base = Object.fromEntries(h.MEDIAPIPE_BLENDSHAPE_NAMES.map((name) => [name, clamp01(baseline?.[name])]));
  if (mode === "raw") return values;
  return Object.fromEntries(h.MEDIAPIPE_BLENDSHAPE_NAMES.map((name) => {
    if (name === "_neutral") return [name, values[name]];
    if (mode === "normalizedDelta" && targeted(name)) {
      return [name, clamp01(Math.max(0, values[name] - base[name]) / Math.max(0.000001, 1 - base[name]))];
    }
    return [name, clamp01(values[name] - base[name] - 0.04)];
  }));
}

const formulaFrame = { mouthSmileLeft: 0.6, eyeWideLeft: 0.5, browInnerUp: 0.4, jawOpen: 0.3, cheekSquintLeft: 0.35 };
const formulaBase = { mouthSmileLeft: 0.2, eyeWideLeft: 0.1, browInnerUp: 0.2, jawOpen: 0.1, cheekSquintLeft: 0.1 };
const normalizedFormula = transformForMode(formulaFrame, formulaBase, "normalizedDelta");
check("Normalized Delta 只對 mouth/eye/eyebrow 套用 approved ratio", closeTo(normalizedFormula.mouthSmileLeft, 0.5) && closeTo(normalizedFormula.eyeWideLeft, 4 / 9) && closeTo(normalizedFormula.browInnerUp, 0.25) && closeTo(normalizedFormula.jawOpen, 2 / 9));
check("Normalized Delta 對非目標 cheek 保留 current subtraction", closeTo(normalizedFormula.cheekSquintLeft, 0.21));
const currentSubtraction = h.applyBlendshapeNeutralBaseline?.(formulaFrame, formulaBase);
check("Current subtraction 契約保持 current-baseline-0.04", closeTo(currentSubtraction?.mouthSmileLeft, 0.36) && closeTo(currentSubtraction?.cheekSquintLeft, 0.21));

const speakingQuality = h.evaluateCalibrationQuality?.({ qualityScore: 0.9, qualityFlags: [], faceCount: 1, speaking: true });
check("Speaking 不可建立 baseline", speakingQuality?.accepted === false && speakingQuality?.reasons?.includes("speaking"));

let calibrationHistory = [];
const neutralSpeakingFrames = scenarios["neutral-speaking"].frames;
for (let index = 0; index < 6; index += 1) {
  const step = h.advanceCalibrationMouthHistory?.(calibrationHistory, {
    blendshapes: neutralSpeakingFrames[index % neutralSpeakingFrames.length],
    now: index * 80,
    qualityAccepted: true,
    windowMs: fixture.windowMs,
  });
  calibrationHistory = step?.history || [];
}
const speakingHistoryStep = h.advanceCalibrationMouthHistory?.(calibrationHistory, {
  blendshapes: neutralSpeakingFrames[0], now: 480, qualityAccepted: true, windowMs: fixture.windowMs,
});
check("Calibration-only 400ms timestamp history 可偵測 speaking", speakingHistoryStep?.mouthOnly?.active === true && speakingHistoryStep?.history?.every((entry) => entry.atMs >= 80));
const blockedHistoryStep = h.advanceCalibrationMouthHistory?.(speakingHistoryStep?.history || [], {
  blendshapes: scenarios.happy.frames[0], now: 600, qualityAccepted: false, windowMs: fixture.windowMs,
});
check("品質 gate 阻擋幀不進入 calibration temporal history", blockedHistoryStep?.history?.length === 4 && blockedHistoryStep?.history?.every((entry) => entry.atMs <= 480));
const temporalContainer = { emotionHistory: [{ atMs: 1 }], blendshapeHistory: [{ atMs: 1 }], calibrationMouthHistory: [{ atMs: 1 }], emotionStabilizer: h.createEmotionStabilityState?.() };
h.clearTemporalHistories?.(temporalContainer);
check("Face Lost/Re-acquire 共用清空也清除 calibration history", temporalContainer.calibrationMouthHistory.length === 0);

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return null;
  const index = (sorted.length - 1) * p;
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (index - lower);
}

function runMode(mode) {
  const processable = requiredIds.map((id) => scenarios[id]).filter((entry) => Array.isArray(entry.frames));
  const predictions = [];
  const latencies = [];
  const inference = [];
  let switchCount = 0;
  for (const scenario of processable) {
    let stabilizer = h.createEmotionStabilityState();
    let firstStable = null;
    let acquired = false;
    for (let index = 0; index < fixture.samplesPerScenario; index += 1) {
      const atMs = index * (1000 / fixture.fps);
      const frame = scenario.frames[index % scenario.frames.length];
      const transformed = transformForMode(frame, fixture.baseline, mode);
      const weighted = h.blendshapesToWeightedEmotionScores(transformed, null);
      const rawScores = h.normalizeRawScores(weighted);
      const rawPercentages = h.toRoundedPercentages(rawScores, h.RAW_EMOTIONS);
      const calibration = h.calibrateEmotion(rawScores, rawPercentages, { trust: 1, multipleFaces: false, isSideFace: false });
      const step = h.advanceEmotionStability(stabilizer, {
        candidate: calibration.decision,
        scores: calibration.primaryPercentages,
        now: atMs,
        allowUpdate: true,
      });
      stabilizer = step.stabilizer;
      if (step.switched && acquired) switchCount += 1;
      if (step.decision && !acquired) {
        acquired = true;
        firstStable = atMs;
      }
      inference.push(scenario.inferenceMs[index % scenario.inferenceMs.length]);
    }
    const finalKey = stabilizer.currentDecision?.key || "uncertain";
    predictions.push({ id: scenario.id, expected: scenario.expected, actual: finalKey });
    latencies.push(firstStable);
  }
  const expectedNeutral = predictions.filter((entry) => entry.expected === "neutral");
  const falsePositive = (key) => expectedNeutral.filter((entry) => entry.actual === key).length;
  const correct = predictions.filter((entry) => entry.actual === entry.expected).length;
  const uncertain = predictions.filter((entry) => entry.actual === "uncertain").length;
  const neutralCorrect = expectedNeutral.filter((entry) => entry.actual === "neutral").length;
  const falseNegative = predictions.filter((entry) => entry.expected !== "neutral" && entry.actual !== entry.expected).length;
  const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
  return {
    mode,
    predictions,
    accuracyPercent: Math.round(correct / predictions.length * 100000) / 1000,
    happyFalsePositiveCount: falsePositive("happy"),
    angryFalsePositiveCount: falsePositive("angry"),
    sadFalsePositiveCount: falsePositive("sad"),
    falseNegativeCount: falseNegative,
    neutralAccuracyPercent: Math.round(neutralCorrect / expectedNeutral.length * 100000) / 1000,
    uncertainRatePercent: Math.round(uncertain / predictions.length * 100000) / 1000,
    emotionSwitchCount: switchCount,
    averageFirstStableLatencyMs: Math.round(mean(latencies.filter(Number.isFinite)) * 1000) / 1000,
    inferenceMeanMs: Math.round(mean(inference) * 1000) / 1000,
    inferenceP95Ms: Math.round(percentile(inference, 0.95) * 1000) / 1000,
    fps: fixture.fps,
  };
}

const modes = ["raw", "subtracted", "normalizedDelta"].map(runMode);
const byMode = Object.fromEntries(modes.map((entry) => [entry.mode, entry]));
const current = byMode.subtracted;
const normalized = byMode.normalizedDelta;
const fp = (entry) => entry.happyFalsePositiveCount + entry.angryFalsePositiveCount + entry.sadFalsePositiveCount;
const currentFp = fp(current);
const normalizedFp = fp(normalized);
const fpImprovementPercent = currentFp === 0 ? (normalizedFp === 0 ? 0 : -100) : (currentFp - normalizedFp) / currentFp * 100;
const neutralImprovementPercent = current.neutralAccuracyPercent === 0
  ? (normalized.neutralAccuracyPercent > 0 ? 100 : 0)
  : (normalized.neutralAccuracyPercent - current.neutralAccuracyPercent) / current.neutralAccuracyPercent * 100;
const guardrailsPass = normalized.uncertainRatePercent <= current.uncertainRatePercent + 5
  && normalized.inferenceP95Ms <= current.inferenceP95Ms * 1.05
  && normalized.fps >= current.fps * 0.95;
const recommendNormalized = (fpImprovementPercent >= 20 || neutralImprovementPercent >= 20) && guardrailsPass;

const qualityScenarioIds = ["side-left", "side-right", "low-light", "backlight", "mouth-occlusion", "eye-occlusion"];
const qualityGate = qualityScenarioIds.reduce((result, id, index) => {
  const scenario = scenarios[id];
  const gate = h.evaluateCalibrationQuality({
    qualityScore: scenario.qualityScore,
    qualityFlags: scenario.qualityFlags,
    faceCount: 1,
  });
  const historyStep = h.advanceCalibrationMouthHistory([], {
    blendshapes: scenarios.happy.frames[0],
    now: index * 100,
    qualityAccepted: gate.accepted,
    windowMs: fixture.windowMs,
  });
  result.reasonsByScenario[id] = gate.reasons;
  result.historyEntryCountByScenario[id] = historyStep.history.length;
  if (!gate.accepted) result.blockedScenarioCount += 1;
  return result;
}, { blockedScenarioCount: 0, reasonsByScenario: {}, historyEntryCountByScenario: {} });

const reacquireScenario = scenarios["face-lost-reacquire"];
const makeFilledTemporalContainer = () => ({
  emotionHistory: [{ atMs: 1 }],
  blendshapeHistory: [{ atMs: 1 }],
  calibrationMouthHistory: [{ atMs: 1 }],
  emotionStabilizer: { ...h.createEmotionStabilityState(), history: [{ atMs: 1 }] },
});
const historiesAreEmpty = (container) => container.emotionHistory.length === 0
  && container.blendshapeHistory.length === 0
  && container.calibrationMouthHistory.length === 0
  && container.emotionStabilizer.history.length === 0;
let reacquireState = h.createReacquireStabilizer();
let reacquireContainer = makeFilledTemporalContainer();
let faceLostTransitionCount = 0;
let reacquireTransitionCount = 0;
let historyClearedAfterLost = false;
let historyClearedAfterReacquire = false;
for (const event of reacquireScenario.events) {
  if (event.state === "lost") {
    const step = h.advanceReacquireState(reacquireState, { facePresent: false });
    reacquireState = step.stabilizer;
    if (step.faceLostTransition) {
      faceLostTransitionCount += 1;
      h.clearTemporalHistories(reacquireContainer);
      historyClearedAfterLost = historiesAreEmpty(reacquireContainer);
      reacquireContainer = makeFilledTemporalContainer();
    }
  } else if (event.state === "reacquired") {
    const step = h.advanceReacquireState(reacquireState, { facePresent: true, landmarksStable: true });
    reacquireState = step.stabilizer;
    if (step.reacquireTransition) {
      reacquireTransitionCount += 1;
      h.clearTemporalHistories(reacquireContainer);
      historyClearedAfterReacquire = historiesAreEmpty(reacquireContainer);
    }
  }
}

const metrics = {
  source: "synthetic timestamp/blendshape/quality fixture",
  modes: byMode,
  qualityGate,
  reacquire: {
    faceLostTransitionCount,
    reacquireTransitionCount,
    historyClearedAfterLost,
    historyClearedAfterReacquire,
  },
  comparisonToCurrentSubtraction: {
    fpImprovementPercent: Math.round(fpImprovementPercent * 1000) / 1000,
    neutralAccuracyImprovementPercent: Math.round(neutralImprovementPercent * 1000) / 1000,
    guardrailsPass,
    recommendNormalized,
  },
};
check("六個品質 fixture 情境逐一被正式 calibration gate 阻擋", metrics.qualityGate?.blockedScenarioCount === 6
  && Object.values(metrics.qualityGate?.historyEntryCountByScenario || {}).every((count) => count === 0)
  && JSON.stringify(metrics.qualityGate?.reasonsByScenario) === JSON.stringify({
    "side-left": ["sideFace"],
    "side-right": ["sideFace"],
    "low-light": ["dark", "qualityScore"],
    backlight: ["backlit", "qualityScore"],
    "mouth-occlusion": ["landmarkIncomplete", "possibleOcclusion", "qualityScore"],
    "eye-occlusion": ["landmarkIncomplete", "possibleOcclusion", "qualityScore"],
  }));
check("Face Lost/Re-acquire fixture 會清空全部 timestamp history", metrics.reacquire?.faceLostTransitionCount === 1
  && metrics.reacquire?.reacquireTransitionCount === 1
  && metrics.reacquire?.historyClearedAfterLost === true
  && metrics.reacquire?.historyClearedAfterReacquire === true);
check("三種 mode 使用同一 fixture 且輸出完整可比較指標", modes.every((entry) => entry.predictions.length === 6 && Number.isFinite(entry.accuracyPercent) && Number.isFinite(entry.neutralAccuracyPercent) && Number.isFinite(entry.uncertainRatePercent) && Number.isFinite(entry.averageFirstStableLatencyMs) && Number.isFinite(entry.inferenceMeanMs) && Number.isFinite(entry.inferenceP95Ms) && entry.fps === 10));
check("Clear Happy/Angry/Sad 可通過；Happy-speaking 不被錯判成 Neutral/Angry/Sad", modes.every((entry) => entry.predictions.filter((prediction) => ["happy", "angry", "sad"].includes(prediction.id)).every((prediction) => prediction.actual === prediction.expected) && entry.predictions.find((prediction) => prediction.id === "happy-speaking")?.actual === "uncertain"));
check("Normalized 對現行 subtraction 改善 0%，未達 20% retention gate", fpImprovementPercent === 0 && neutralImprovementPercent === 0 && guardrailsPass === true && recommendNormalized === false);
check("MediaPipe 與 PWA protected surface 未被實驗改寫", src.includes('const TASKS_VISION_VERSION = "0.10.35"') && /playsinline/i.test(fs.readFileSync(new URL("./index.html", import.meta.url), "utf8")) && src.includes('const CACHE_NAME = "emotion-mvp-v16-6-13-offline-4"') && swSrc.includes('const CACHE_NAME = "emotion-mvp-v16-6-13-offline-4"'));
check("既有 validation / test-log CSV headers 完全不變", h.buildCsv([]).split(/\r?\n/)[0] === "時間,人工標記表情,AI 原始最高情緒,AI 最終判斷,happy 分數,angry 分數,sad 分數,surprised 分數,neutral 分數,信心等級,是否不確定,品質提示,是否正確,已個人校正,sig_smile,sig_cheek,sig_browDown,sig_browInnerUp,sig_frown,sig_lowerDown,sig_lipPress,sig_sneer,sig_jawOpen,sig_eyeWide" && h.testLogToCsv([]).split(/\r?\n/)[0] === "timestamp,version,userAgent,delegate,cameraMode,faceCount,selectedFaceIndex,finalEmotion,finalConfidence,qualityFlags,reasonForUncertain,humanLabel");

if (failures.length) {
  console.error(`❌ ${failures.length} 項 Baseline Normalization A/B 測試失敗（通過 ${passed}）：`);
  failures.forEach((name) => console.error(`- ${name}`));
  console.log(`BASELINE_AB_METRICS ${JSON.stringify(metrics)}`);
  process.exit(1);
}
console.log(`✅ 全部 ${passed} 項 Baseline Normalization A/B 固定回歸測試通過。`);
console.log(`BASELINE_AB_METRICS ${JSON.stringify(metrics)}`);

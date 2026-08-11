// Timestamp temporal buffers、mouth-only guard、session/event diagnostics 統一固定回歸。
// 用法：node test-timestamp-speech-diagnostics.mjs
import fs from "node:fs";
import vm from "node:vm";

const src = fs.readFileSync(new URL("./app.js", import.meta.url), "utf8");
const fixtureText = fs.readFileSync(new URL("./fixtures/timestamp-speech-diagnostics-frames.json", import.meta.url), "utf8");
const fixture = JSON.parse(fixtureText);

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
const scenario = (id) => fixture.scenarios.find((entry) => entry.id === id);
const candidate = (key, confidence = 82) => ({ key, label: key, confidence, confidenceLevel: "高", isUncertain: false, auxiliary: "無", rawTop: { key } });

const requiredIds = ["neutral", "happy-smile", "happy-smile-speaking", "angry", "sad", "speaking", "speaking-happy-artifact", "speaking-sad-artifact", "surprised", "side-left", "side-right", "low-light", "backlight", "blur", "mouth-occlusion", "eye-occlusion", "face-lost-reacquire"];
check("統一 fixture 覆蓋所有指定情境", requiredIds.every((id) => scenario(id)));
const forbiddenPayloadKeys = new Set(["image", "images", "audio", "video", "pixels", "canvas", "blob", "base64", "landmarks", "coordinates", "x", "y", "z"]);
const containsForbiddenPayloadKey = (value) => {
  if (Array.isArray(value)) return value.some(containsForbiddenPayloadKey);
  if (!value || typeof value !== "object") return false;
  return Object.entries(value).some(([key, child]) => forbiddenPayloadKeys.has(key.toLowerCase()) || containsForbiddenPayloadKey(child));
};
check("fixture 明確標示 synthetic 且不含媒體/座標資料", /Synthetic/.test(fixture.description) && !containsForbiddenPayloadKey(fixture.scenarios));

function firstStableAt(fps) {
  let stabilizer = h.createEmotionStabilityState?.();
  const interval = 1000 / fps;
  for (let now = 0; now <= 1000 + 0.001; now += interval) {
    const result = h.advanceEmotionStability?.(stabilizer, { candidate: candidate("happy", 85), scores: { happy: 85, angry: 5 }, now });
    if (!result) return null;
    stabilizer = result.stabilizer;
    if (result.decision?.key === "happy") return now;
  }
  return null;
}
const stableTimes = [5, 10, 30].map(firstStableAt);
check("5/10/30 FPS 首次穩定時間都落在 300-500ms", stableTimes.every((value) => value >= 300 && value <= 500));
check("5/10/30 FPS 反應時間差不超過 100ms", Math.max(...stableTimes) - Math.min(...stableTimes) <= 100);

function createPipelineContext() {
  return { blendshapeHistory: [], emotionHistory: [], stabilizer: h.createEmotionStabilityState?.() };
}

function resetClassifierState() {
  h.resetDetectionStateForTest?.();
  h.setBaselineForTest?.(null);
  h.setBlendshapeBaselineForTest?.(null);
}

function advanceActualPipeline(context, blendshapes, now, useMouthGuard = true) {
  if (!h.smoothRawScores) return null;
  h.pushBlendshapeHistory(context.blendshapeHistory, blendshapes, now, fixture.windowMs);
  const smoothedBlendshapes = h.medianFilterBlendshapes(context.blendshapeHistory, now, fixture.windowMs);
  const expressions = h.blendshapesToExpressions(smoothedBlendshapes);
  const rawScores = h.normalizeRawScores(expressions);
  const smoothedRawScores = h.smoothRawScores(rawScores, 1, now);
  const rawPercentages = h.toRoundedPercentages(smoothedRawScores, h.RAW_EMOTIONS);
  const calibration = h.calibrateEmotion(smoothedRawScores, rawPercentages, { trust: 1, multipleFaces: false, isSideFace: false });
  const mouthOnly = h.computeMouthOnlyActivation(context.blendshapeHistory, now, fixture.windowMs);
  const guard = useMouthGuard
    ? h.applyMouthOnlyGuard(calibration.decision, mouthOnly, context.stabilizer.currentDecision)
    : { blocked: false, decision: calibration.decision };
  if (guard.blocked) h.pruneTemporalHistory(context.emotionHistory, now, fixture.windowMs);
  else h.pushEmotionHistory(context.emotionHistory, calibration.primaryScores, now, fixture.windowMs);
  const primaryScores = h.medianFilterScores(context.emotionHistory, now, fixture.windowMs) || calibration.primaryScores;
  const scorePercentages = Object.fromEntries(Object.entries(primaryScores).map(([key, value]) => [key, Math.round(Math.max(0, Math.min(1, value || 0)) * 100)]));
  const result = h.advanceEmotionStability(context.stabilizer, {
    candidate: guard.decision,
    scores: scorePercentages,
    now,
    allowUpdate: !guard.blocked,
  });
  context.stabilizer = result.stabilizer;
  return { calibration, mouthOnly, guard, result };
}

function actualPipelineSwitchLatency(fps) {
  resetClassifierState();
  const context = createPipelineContext();
  const interval = 1000 / fps;
  const neutral = scenario("neutral").frames[0].blendshapes;
  const happy = scenario("happy-smile").frames[0].blendshapes;
  const onset = 2000;
  for (let now = 0; now < onset - 0.001; now += interval) advanceActualPipeline(context, neutral, now);
  for (let now = onset; now <= onset + 1200 + 0.001; now += interval) {
    const step = advanceActualPipeline(context, happy, now);
    if (step?.result?.decision?.key === "happy") return now - onset;
  }
  return null;
}
const actualPipelineTimes = [5, 10, 30].map(actualPipelineSwitchLatency);
check("實際 blendshape→EMA→calibration→timestamp pipeline 在 5/10/30 FPS 皆可切換", actualPipelineTimes.every(Number.isFinite));
check("實際完整 pipeline 的 5/10/30 FPS 切換差不超過 100ms", Math.max(...actualPipelineTimes) - Math.min(...actualPipelineTimes) <= 100);

let emotionHistory = [];
h.pushEmotionHistory?.(emotionHistory, { happy: 0.1, sad: 0.8 }, 0, 400);
h.pushEmotionHistory?.(emotionHistory, { happy: 0.9, sad: 0.1 }, 200, 400);
h.pushEmotionHistory?.(emotionHistory, { happy: 0.8, sad: 0.2 }, 500, 400);
check("emotion history 保存 timestamp 並在 append 時移除過期樣本", emotionHistory.length === 2 && emotionHistory.every((entry) => Number.isFinite(entry.atMs)) && emotionHistory[0].atMs === 200);
const emotionMedian = h.medianFilterScores?.(emotionHistory, 500, 400);
check("timestamp emotion median 仍輸出主要情緒鍵", emotionMedian?.happy > emotionMedian?.sad);

let blendHistory = [];
h.pushBlendshapeHistory?.(blendHistory, { jawOpen: 0.1 }, 0, 400);
h.pushBlendshapeHistory?.(blendHistory, { jawOpen: 0.8 }, 200, 400);
h.pushBlendshapeHistory?.(blendHistory, { jawOpen: 0.2 }, 500, 400);
check("blendshape history 保存 timestamp 並移除過期樣本", blendHistory.length === 2 && blendHistory[0].atMs === 200);
check("timestamp blendshape median 可重取樣", Number.isFinite(h.medianFilterBlendshapes?.(blendHistory, 500, 400)?.jawOpen));

let spikeState = h.createEmotionStabilityState?.();
for (const now of [0, 100, 200, 300, 400]) spikeState = h.advanceEmotionStability(spikeState, { candidate: candidate("neutral", 85), scores: { neutral: 85, happy: 5 }, now }).stabilizer;
for (const [now, key] of [[500, "neutral"], [600, "happy"], [700, "neutral"], [800, "neutral"], [900, "neutral"]]) spikeState = h.advanceEmotionStability(spikeState, { candidate: candidate(key, 85), scores: { neutral: key === "neutral" ? 85 : 10, happy: key === "happy" ? 85 : 10 }, now }).stabilizer;
check("單幀 spike 不切換已穩定情緒", spikeState.currentDecision?.key === "neutral");

let alternating = h.createEmotionStabilityState?.();
for (let now = 0; now <= 1200; now += 100) {
  const key = (now / 100) % 2 ? "happy" : "angry";
  alternating = h.advanceEmotionStability(alternating, { candidate: candidate(key, 85), scores: { [key]: 85 }, now }).stabilizer;
}
check("快速交錯不形成 5 個一致時間票", alternating.currentDecision === null);

let paused = h.createEmotionStabilityState?.();
for (const now of [0, 100, 200, 300, 400]) paused = h.advanceEmotionStability(paused, { candidate: candidate("happy", 85), scores: { happy: 85 }, now }).stabilizer;
const pausedStep = h.advanceEmotionStability?.(paused, { candidate: candidate("angry", 90), scores: { happy: 0, angry: 90 }, now: 2000, allowUpdate: false });
check("品質阻擋時不新增且會清除過期 voting history", pausedStep?.decision?.key === "happy" && pausedStep?.stabilizer?.history?.length === 0);
let resumed = pausedStep?.stabilizer;
for (const now of [2000, 2100, 2200, 2300]) resumed = h.advanceEmotionStability(resumed, { candidate: candidate("angry", 90), scores: { happy: 0, angry: 90 }, now }).stabilizer;
check("品質恢復後四槽不會沿用暫停前過期資料", resumed?.currentDecision?.key === "happy");
resumed = h.advanceEmotionStability(resumed, { candidate: candidate("angry", 90), scores: { happy: 0, angry: 90 }, now: 2400 }).stabilizer;
check("品質恢復後須重新形成完整五槽才可切換", resumed?.currentDecision?.key === "angry");

const temporalContainer = { emotionHistory: [{ atMs: 1 }], blendshapeHistory: [{ atMs: 1 }], emotionStabilizer: { history: [{ atMs: 1 }], pendingKey: "happy", pendingSince: 1 } };
h.clearTemporalHistories?.(temporalContainer);
check("Face Lost/停止/切鏡/Re-acquire 共用清空 helper", temporalContainer.emotionHistory?.length === 0 && temporalContainer.blendshapeHistory?.length === 0 && temporalContainer.emotionStabilizer?.history?.length === 0 && temporalContainer.emotionStabilizer?.pendingKey === "");

function buildBlendHistory(id) {
  const history = [];
  for (const frame of scenario(id)?.frames || []) h.pushBlendshapeHistory?.(history, frame.blendshapes, frame.atMs, fixture.windowMs);
  return history;
}
const activations = Object.fromEntries(["speaking", "happy-smile", "angry", "sad", "surprised"].map((id) => [id, h.computeMouthOnlyActivation?.(buildBlendHistory(id), 400, fixture.windowMs)]));
const smileSpeakingHistory = buildBlendHistory("happy-smile-speaking");
const smileSpeakingActivation = h.computeMouthOnlyActivation?.(smileSpeakingHistory, 800, fixture.windowMs);
check("持續 jaw/mouth 變化且無其他佐證會啟用 mouth-only", activations.speaking?.active === true && activations.speaking.activation >= 0.5);
check("真正微笑有 smile/cheek 佐證不屬於 mouth-only", activations["happy-smile"]?.active === false);
check("真正微笑＋說話仍有跨區域佐證、不屬於 mouth-only", smileSpeakingHistory.length === 5 && smileSpeakingActivation?.active === false && smileSpeakingActivation?.corroboration === 1);
check("Angry 與 Sad 多證據不屬於 mouth-only", activations.angry?.active === false && activations.sad?.active === false);
check("Surprised 的 eye/brow 佐證可通過", activations.surprised?.active === false);
const speechHappy = h.applyMouthOnlyGuard?.(candidate("happy", 88), activations.speaking, null);
const speechSad = h.applyMouthOnlyGuard?.(candidate("sad", 88), activations.speaking, null);
const realHappy = h.applyMouthOnlyGuard?.(candidate("happy", 88), activations["happy-smile"], null);
const realHappySpeaking = h.applyMouthOnlyGuard?.(candidate("happy", 88), smileSpeakingActivation, null);
const realSad = h.applyMouthOnlyGuard?.(candidate("sad", 88), activations.sad, null);
const realSurprised = h.applyMouthOnlyGuard?.(candidate("surprised", 88), activations.surprised, null);
const realFun = h.applyMouthOnlyGuard?.(candidate("fun", 88), activations.surprised, null);
check("mouth-only 不得快速形成 Happy/Sad 新切換", speechHappy?.blocked === true && speechSad?.blocked === true && speechHappy?.decision?.isUncertain === true);
check("真正微笑仍可通過 guard", realHappy?.blocked === false && realHappy?.decision?.key === "happy");
check("真正微笑＋說話仍可通過 guard", realHappySpeaking?.blocked === false && realHappySpeaking?.decision?.key === "happy");
check("真正 Sad 多證據與 Surprised/樂規則仍可通過 guard", realSad?.blocked === false && realSad?.decision?.key === "sad" && realSurprised?.blocked === false && realFun?.blocked === false);
const mouthDiag = h.buildDiagnosticsReport?.({ detection: { mouthOnlyActivation: activations.speaking?.activation, mouthOnlyActive: true } });
check("Diagnostics detection 保存 mouth-only 文字/數字狀態", mouthDiag?.detection?.mouthOnlyActive === true && Number.isFinite(mouthDiag?.detection?.mouthOnlyActivation));

function speakingScenarioMisclassified(id, useMouthGuard) {
  resetClassifierState();
  const context = createPipelineContext();
  for (const frame of scenario(id).frames) advanceActualPipeline(context, frame.blendshapes, frame.atMs, useMouthGuard);
  return ["happy", "sad"].includes(context.stabilizer.currentDecision?.key) ? 1 : 0;
}
const speakingArtifactIds = ["speaking-happy-artifact", "speaking-sad-artifact"];
const actualSpeakingBefore = speakingArtifactIds.reduce((sum, id) => sum + speakingScenarioMisclassified(id, false), 0);
const actualSpeakingAfter = speakingArtifactIds.reduce((sum, id) => sum + speakingScenarioMisclassified(id, true), 0);
check("說話 artifact 會經實際分類路徑重現 Happy/Sad 誤判", actualSpeakingBefore === speakingArtifactIds.length);
check("mouth-only guard 在實際完整分類路徑阻擋說話誤判", actualSpeakingAfter === 0);

function runSeededExpectedNeutral(id, useMouthGuard) {
  resetClassifierState();
  const context = createPipelineContext();
  const neutral = scenario("neutral").frames[0].blendshapes;
  for (const now of [0, 100, 200, 300, 400]) advanceActualPipeline(context, neutral, now, useMouthGuard);
  const reliableNeutralEstablished = context.stabilizer.currentDecision?.key === "neutral";
  for (const frame of scenario(id)?.frames || []) advanceActualPipeline(context, frame.blendshapes, 2000 + frame.atMs, useMouthGuard);
  return { reliableNeutralEstablished, finalKey: context.stabilizer.currentDecision?.key || "uncertain" };
}

function runScenarioFinalDecision(id, useMouthGuard) {
  resetClassifierState();
  const context = createPipelineContext();
  let guardBlocked = false;
  for (const frame of scenario(id)?.frames || []) {
    const step = advanceActualPipeline(context, frame.blendshapes, frame.atMs, useMouthGuard);
    guardBlocked ||= Boolean(step?.guard?.blocked);
  }
  return { finalKey: context.stabilizer.currentDecision?.key || "uncertain", guardBlocked };
}

const expectedNeutralIds = ["neutral", "speaking", "speaking-happy-artifact", "speaking-sad-artifact"];
const neutralBeforeOutcomes = expectedNeutralIds.map((id) => runSeededExpectedNeutral(id, false));
const neutralAfterOutcomes = expectedNeutralIds.map((id) => runSeededExpectedNeutral(id, true));
const neutralAccuracyBefore = 100 * neutralBeforeOutcomes.filter((outcome) => outcome.finalKey === "neutral").length / expectedNeutralIds.length;
const neutralAccuracyAfter = 100 * neutralAfterOutcomes.filter((outcome) => outcome.finalKey === "neutral").length / expectedNeutralIds.length;
const happyFalsePositiveBefore = runSeededExpectedNeutral("speaking-happy-artifact", false).finalKey === "happy" ? 1 : 0;
const happyFalsePositiveAfter = runSeededExpectedNeutral("speaking-happy-artifact", true).finalKey === "happy" ? 1 : 0;
const sadFalsePositiveBefore = runSeededExpectedNeutral("speaking-sad-artifact", false).finalKey === "sad" ? 1 : 0;
const sadFalsePositiveAfter = runSeededExpectedNeutral("speaking-sad-artifact", true).finalKey === "sad" ? 1 : 0;
check("A/B 說話測試先建立可靠 Neutral，再比較 guard 前後", [...neutralBeforeOutcomes, ...neutralAfterOutcomes].every((outcome) => outcome.reliableNeutralEstablished));
check("guard 分別消除 Happy 與 Sad 說話 false positive", happyFalsePositiveBefore === 1 && happyFalsePositiveAfter === 0 && sadFalsePositiveBefore === 1 && sadFalsePositiveAfter === 0);
check("guard 提升 expected-Neutral 情境準確率", neutralAccuracyAfter > neutralAccuracyBefore);
const smileSpeakingFinalDecision = runScenarioFinalDecision("happy-smile-speaking", true);
check("真正微笑＋說話在完整管線不被 guard 阻擋且不強制 Neutral", smileSpeakingFinalDecision.guardBlocked === false && ["happy", "uncertain"].includes(smileSpeakingFinalDecision.finalKey));

let session = h.createSessionDiagnostics?.(0);
for (const inferenceMs of [20, 25, 55, 120]) session = h.accumulateSessionFrame?.(session, { inferenceMs, cadenceMs: 50 });
session = h.recordSessionEvent?.(session, { type: "emotion", state: "happy", now: 10 });
session = h.recordSessionEvent?.(session, { type: "emotion", state: "angry", now: 20 });
session = h.recordSessionEvent?.(session, { type: "emotion", state: "sad", now: 30 });
session = h.recordSessionEvent?.(session, { type: "face", state: "lost", now: 100 });
session = h.recordSessionEvent?.(session, { type: "face", state: "reacquired", now: 550 });
const summary = h.buildSessionSummary?.(session, 1000);
check("session inference mean/P95 正確", summary?.inferenceMeanMs === 55 && Math.abs(summary?.inferenceP95Ms - 110.25) < 0.001);
check("late inference 依 cadence 定義計數", summary?.lateInferenceFrameCount === 2);
check("dropped 只計 App 未執行的額外 inference opportunities", summary?.droppedInferenceOpportunityCount === 1);
check("首次穩定情緒不算 switch", summary?.emotionSwitchCount === 2);
check("Re-acquire latency 提供 last/mean/P95", summary?.reacquireLatencyLastMs === 450 && summary?.reacquireLatencyMeanMs === 450 && summary?.reacquireLatencyP95Ms === 450);

let longSession = h.createSessionDiagnostics?.(0);
for (let index = 0; index < 1000; index += 1) longSession = h.recordSessionInference?.(longSession, { inferenceMs: 1000, cadenceMs: 50 });
for (let index = 0; index < 1000; index += 1) longSession = h.recordSessionInference?.(longSession, { inferenceMs: 0, cadenceMs: 50 });
longSession = h.recordSessionEvent?.(longSession, { type: "face", state: "lost", now: 10 });
longSession = h.recordSessionEvent?.(longSession, { type: "face", state: "reacquired", now: 110 });
for (let index = 0; index <= 250; index += 1) longSession = h.recordSessionEvent?.(longSession, { type: "emotion", state: index % 2 ? "happy" : "angry", now: 200 + index });
const longSummary = h.buildSessionSummary?.(longSession, 3000);
check("長 session inference mean/P95 使用完整 session 而非尾端 1000 筆", longSummary?.inferenceMeanMs === 500 && longSummary?.inferenceP95Ms === 1000);
check("transition log 截斷不影響完整 session switch/lost/reacquire 統計", longSession.events.length === 200 && longSummary?.emotionSwitchCount === 250 && longSummary?.faceLostCount === 1 && longSummary?.reacquireCount === 1 && longSummary?.reacquireLatencyLastMs === 100);

const transitionCsv = h.buildTransitionCsv?.(session.events);
const transitionLines = String(transitionCsv || "").split(/\r?\n/);
check("獨立 transition CSV 使用固定事件 header", transitionLines[0] === "atMs,type,state,confidence,mouthOnlyActivation,reacquireLatencyMs");
check("transition CSV 一個狀態變化一列", transitionLines.length === session.events.length + 1);
check("transition CSV 與 session 不含媒體/座標欄位", !/image|audio|video|pixel|canvas|blob|base64|landmark/i.test(`${transitionCsv}${JSON.stringify(session)}`));

const validationHeader = h.buildCsv?.([])?.split(/\r?\n/)[0];
const testLogHeader = h.testLogToCsv?.([])?.split(/\r?\n/)[0];
check("既有 validation CSV 前 13 欄完全不變", validationHeader?.split(",").slice(0, 13).join(",") === "時間,人工標記表情,AI 原始最高情緒,AI 最終判斷,happy 分數,angry 分數,sad 分數,surprised 分數,neutral 分數,信心等級,是否不確定,品質提示,是否正確");
check("既有 test-log CSV header 完全不變", testLogHeader === "timestamp,version,userAgent,delegate,cameraMode,faceCount,selectedFaceIndex,finalEmotion,finalConfidence,qualityFlags,reasonForUncertain,humanLabel");

check("app 與 sw cache version 已同步且 MediaPipe 仍為 0.10.35", /const CACHE_NAME = "emotion-mvp-v16-6-13-offline-3"/.test(src) && fs.readFileSync(new URL("./sw.js", import.meta.url), "utf8").includes('const CACHE_NAME = "emotion-mvp-v16-6-13-offline-3"') && src.includes('const TASKS_VISION_VERSION = "0.10.35"'));

// 同一 fixture 的 before/after 指標：before 代表 7-frame/5-vote 與舊 session summary 契約；
// 舊版沒有記錄的統計明確以 null 表示，不用推估值冒充瀏覽器/相機證據。
let metricSession = h.createSessionDiagnostics(0);
let metricStabilizer = h.createEmotionStabilityState();
let firstStableTimeMs = null;
for (const frame of fixture.metricTimeline) {
  if (Number.isFinite(frame.inferenceMs)) metricSession = h.recordSessionInference(metricSession, frame);
  if (frame.event === "face-lost") {
    metricSession = h.recordSessionEvent(metricSession, { type: "face", state: "lost", now: frame.atMs });
    const container = { emotionHistory: [], blendshapeHistory: [], emotionStabilizer: metricStabilizer };
    h.clearTemporalHistories(container);
    metricStabilizer = { ...h.createEmotionStabilityState(), currentDecision: null };
  } else if (frame.event === "face-reacquired") {
    metricSession = h.recordSessionEvent(metricSession, { type: "face", state: "reacquired", now: frame.atMs });
  } else if (frame.candidate) {
    const result = h.advanceEmotionStability(metricStabilizer, {
      candidate: candidate(frame.candidate, frame.confidence),
      scores: { [frame.candidate]: frame.confidence },
      now: frame.atMs,
    });
    metricStabilizer = result.stabilizer;
    if (result.switched) {
      metricSession = h.recordSessionEvent(metricSession, { type: "emotion", state: result.decision.key, now: frame.atMs });
      if (firstStableTimeMs == null) firstStableTimeMs = frame.atMs;
    }
  }
}
const metricSummary = h.buildSessionSummary(metricSession, 2500);
function advanceLegacyStability(state, key, confidence, now) {
  const next = { ...state, history: [...state.history] };
  next.history.push({ key, confidence });
  while (next.history.length > 7) next.history.shift();
  const votes = next.history.filter((entry) => entry.key === key).length;
  if (key !== next.pendingKey) { next.pendingKey = key; next.pendingSince = now; }
  if (!next.currentKey && votes >= 5 && now - next.pendingSince >= 300 && confidence >= 55) next.currentKey = key;
  return next;
}
function legacyFirstStableAt(fps) {
  let state = { history: [], pendingKey: "", pendingSince: 0, currentKey: "" };
  const interval = 1000 / fps;
  for (let now = 0; now <= 1200 + 0.001; now += interval) {
    state = advanceLegacyStability(state, "happy", 85, now);
    if (state.currentKey === "happy") return now;
  }
  return null;
}
function runLegacyMetricTimeline() {
  let state = { history: [], pendingKey: "", pendingSince: 0, currentKey: "" };
  const emotionEvents = [];
  let firstStable = null;
  for (const frame of fixture.metricTimeline) {
    if (frame.event === "face-lost") {
      state = { history: [], pendingKey: "", pendingSince: 0, currentKey: "" };
    } else if (frame.candidate) {
      const previous = state.currentKey;
      state = advanceLegacyStability(state, frame.candidate, frame.confidence, frame.atMs);
      if (state.currentKey && state.currentKey !== previous) {
        emotionEvents.push(state.currentKey);
        if (firstStable == null) firstStable = frame.atMs;
      }
    }
  }
  return { emotionSwitchCount: emotionEvents.length, firstStableTimeMs: firstStable };
}
const legacyMetrics = runLegacyMetricTimeline();
const legacyReactionTimes = [5, 10, 30].map(legacyFirstStableAt);
const average = (values) => Math.round(values.reduce((sum, value) => sum + value, 0) / values.length * 1000) / 1000;
const syntheticMetrics = {
  source: "synthetic timestamp/blendshape/quality fixture",
  before: {
    reactionTimeMsByFps: { 5: legacyReactionTimes[0], 10: legacyReactionTimes[1], 30: Math.round(legacyReactionTimes[2] * 1000) / 1000 },
    emotionSwitchCount: legacyMetrics.emotionSwitchCount,
    firstStableTimeMs: legacyMetrics.firstStableTimeMs,
    reacquireTimeMs: null,
    inferenceMeanMs: null,
    inferenceP95Ms: null,
    droppedInferenceOpportunityCount: null,
    lateInferenceFrameCount: null,
    misclassificationCount: actualSpeakingBefore,
    happyFalsePositiveCount: happyFalsePositiveBefore,
    sadFalsePositiveCount: sadFalsePositiveBefore,
    neutralAccuracyPercent: neutralAccuracyBefore,
    averageReactionLatencyMs: average(legacyReactionTimes),
    testedFps: [5, 10, 30],
  },
  after: {
    reactionTimeMsByFps: { 5: actualPipelineTimes[0], 10: actualPipelineTimes[1], 30: Math.round(actualPipelineTimes[2] * 1000) / 1000 },
    emotionSwitchCount: metricSummary.emotionSwitchCount,
    firstStableTimeMs,
    reacquireTimeMs: metricSummary.reacquireLatencyLastMs,
    inferenceMeanMs: metricSummary.inferenceMeanMs,
    inferenceP95Ms: metricSummary.inferenceP95Ms,
    droppedInferenceOpportunityCount: metricSummary.droppedInferenceOpportunityCount,
    lateInferenceFrameCount: metricSummary.lateInferenceFrameCount,
    misclassificationCount: actualSpeakingAfter,
    happyFalsePositiveCount: happyFalsePositiveAfter,
    sadFalsePositiveCount: sadFalsePositiveAfter,
    neutralAccuracyPercent: neutralAccuracyAfter,
    averageReactionLatencyMs: average(actualPipelineTimes),
    testedFps: [5, 10, 30],
  },
};
check("同一 fixture 可輸出完整 before/after synthetic 指標", syntheticMetrics.after.firstStableTimeMs === 400 && syntheticMetrics.after.reacquireTimeMs === 600 && syntheticMetrics.after.misclassificationCount === 0 && syntheticMetrics.after.happyFalsePositiveCount === 0 && syntheticMetrics.after.sadFalsePositiveCount === 0 && syntheticMetrics.after.neutralAccuracyPercent > syntheticMetrics.before.neutralAccuracyPercent);

if (failures.length) {
  console.error(`❌ ${failures.length} 項 Timestamp/Speech/Diagnostics 測試失敗（通過 ${passed}）：`);
  failures.forEach((name) => console.error(`- ${name}`));
  process.exit(1);
}
console.log(`✅ 全部 ${passed} 項 Timestamp/Speech/Diagnostics 固定回歸測試通過。`);
console.log(`SYNTHETIC_METRICS ${JSON.stringify(syntheticMetrics)}`);

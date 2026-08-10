// 準確度 / 穩定度自動測試（v16-6-12）。
// 在 vm 沙箱以 DOM stub 載入 app.js，取得 __emotionAppTestHooks，驗證：
// emotion margin、多幀中位數濾波、quality gate 裁定（僅供參考/需重測）、finalConfidence 合併與不放大、
// 短暫跳動不切換、連續 5 次穩定、品質細分旗標與建議動作、文件版本與 Android 待實機確認。
// 用法：node test-accuracy.mjs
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

// ---- 1) 第一名與第二名差距太小 → 不確定（既有 margin gating 0.12 + computeEmotionMargin） ----
check("computeEmotionMargin：happy .8 / angry .75 → margin 0.05", Math.abs(h.computeEmotionMargin({ happy: 0.8, angry: 0.75, sad: 0, fun: 0 }) - 0.05) < 1e-9);
check("computeEmotionMargin：空物件 → 0", h.computeEmotionMargin({}) === 0);
const q = { multipleFaces: false, isSideFace: false };
const mkRaw = (hap, ang) => ({ happy: hap, angry: ang, sad: 0, surprised: 0, neutral: 0 });
const mkPct = (hap, ang) => ({ happy: Math.round(hap * 100), angry: Math.round(ang * 100), sad: 0, surprised: 0, neutral: 0 });
const closeCall = h.calibrateEmotion(mkRaw(0.8, 0.75), mkPct(0.8, 0.75), q).decision;
check("喜 .8 / 怒 .75（差距過小）→ 不確定，不硬判", closeCall.isUncertain === true);
const clearCall = h.calibrateEmotion(mkRaw(0.8, 0.1), mkPct(0.8, 0.1), q).decision;
check("喜 .8 / 怒 .1（差距清楚）→ 非不確定", clearCall.isUncertain === false);

// ---- 2) 多幀平滑：中位數濾波抗單幀跳動 ----
const hist = [];
for (const [index, v] of [0.8, 0.8, 0.05, 0.8, 0.8].entries()) h.pushEmotionHistory(hist, { happy: v, angry: 0, sad: 0, fun: 0 }, index * 80);
check("中位數濾波：單幀跳動 0.05 不影響輸出（中位 0.8）", h.medianFilterScores(hist).happy === 0.8);
const capHist = [];
for (let i = 0; i < 20; i++) h.pushEmotionHistory(capHist, { happy: i / 20 }, i * 80);
check("情緒歷史只保留最近 400ms", capHist.length === 6 && capHist[0].atMs === 1120 && capHist.at(-1).atMs === 1520);
check("空歷史 → null", h.medianFilterScores([]) === null);

// ---- 2b) 52 個 blendshape 加權 + blendshape 層 Temporal Smoothing ----
const makeBlendshapeMap = (overrides = {}) =>
  Object.fromEntries(h.MEDIAPIPE_BLENDSHAPE_NAMES.map((name) => [name, overrides[name] ?? 0]));
check("MediaPipe blendshape 名單固定為 52 個", h.MEDIAPIPE_BLENDSHAPE_NAMES.length === 52);
check("喜/怒/哀/驚權重都覆蓋 52 個 blendshape",
  ["happy", "angry", "sad", "surprised"].every((key) =>
    h.MEDIAPIPE_BLENDSHAPE_NAMES.every((name) => Object.prototype.hasOwnProperty.call(h.EMOTION_BLENDSHAPE_WEIGHTS[key], name))));
const weightedHappy = h.blendshapesToWeightedEmotionScores(makeBlendshapeMap({
  mouthSmileLeft: 0.9, mouthSmileRight: 0.9, cheekSquintLeft: 0.45, cheekSquintRight: 0.45,
}));
check("52 blendshape 加權：笑臉樣本 happy 最高", weightedHappy.happy > 0.65 && weightedHappy.happy > weightedHappy.angry && weightedHappy.happy > weightedHappy.sad);
const weightedAngry = h.blendshapesToWeightedEmotionScores(makeBlendshapeMap({
  browDownLeft: 0.82, browDownRight: 0.82, mouthPressLeft: 0.5, mouthPressRight: 0.5, noseSneerLeft: 0.35, noseSneerRight: 0.35,
}));
check("52 blendshape 加權：皺眉抿嘴樣本 angry 最高", weightedAngry.angry > 0.55 && weightedAngry.angry > weightedAngry.happy && weightedAngry.angry > weightedAngry.sad);
const bsHist = [];
for (const [index, smile] of [0.8, 0.8, 0.05, 0.8, 0.8, 0.8, 0.8, 0.8, 0.1].entries()) {
  h.pushBlendshapeHistory(bsHist, makeBlendshapeMap({ mouthSmileLeft: smile, mouthSmileRight: smile }), index * 80);
}
const smoothedBs = h.medianFilterBlendshapes(bsHist);
check("blendshape 層最近 400ms 平滑：單一低 smile 不拉低時間中位數", bsHist.length === 6 && smoothedBs.mouthSmileLeft === 0.8 && smoothedBs.mouthSmileRight === 0.8);

// ---- 2c) 個人中性基準 + Neutral Lock + 哀多證據判定 ----
const neutralBaseline52 = makeBlendshapeMap({
  _neutral: 0.62,
  browInnerUp: 0.52,
  mouthFrownLeft: 0.18,
  mouthFrownRight: 0.18,
});
const neutralNearBaseline = makeBlendshapeMap({
  _neutral: 0.6,
  browInnerUp: 0.54,
  mouthFrownLeft: 0.19,
  mouthFrownRight: 0.19,
});
const neutralLocked = h.computeNeutralLock(neutralNearBaseline, neutralBaseline52);
const neutralScores = h.blendshapesToWeightedEmotionScores(neutralNearBaseline, neutralBaseline52);
check("個人中性基準附近應 Neutral Lock，不長時間跳哀",
  neutralLocked.locked === true && neutralScores.neutral > 0.8 && neutralScores.sad < 0.25);
const browOnlySad = h.blendshapesToWeightedEmotionScores(makeBlendshapeMap({
  browInnerUp: 0.86,
}), neutralBaseline52);
check("哀不能只靠抬眉單一證據觸發", browOnlySad.sad < 0.35 && browOnlySad.neutral >= browOnlySad.sad);
const fullSadEvidence = h.blendshapesToWeightedEmotionScores(makeBlendshapeMap({
  browInnerUp: 0.86,
  mouthFrownLeft: 0.62,
  mouthFrownRight: 0.62,
  mouthLowerDownLeft: 0.38,
  mouthLowerDownRight: 0.38,
}), neutralBaseline52);
check("哀需要抬眉加嘴部下垂的多證據才成立",
  fullSadEvidence.sad > 0.45 && fullSadEvidence.sad > fullSadEvidence.happy && fullSadEvidence.sad > fullSadEvidence.neutral);

// ---- 3) 高 confidence 但品質差 → 不可顯示高可信 ----
check("qualityVerdict(0.3) → 需重測", h.qualityVerdict(0.3) === "retest");
check("qualityVerdict(0.45) → 僅供參考", h.qualityVerdict(0.45) === "reference");
check("qualityVerdict(0.8) → ok", h.qualityVerdict(0.8) === "ok");
check("conf 90 + 品質 0.4 → final < 90（降權）", h.computeFinalConfidence(90, 0.4, 1, 0.3) < 90);

// ---- 4) 高 confidence 且品質好且穩定 → 可顯示情緒 ----
const goodGate = h.computeQualityGate({ faceSizeRatio: 0.45, centerX: 0.5, centerY: 0.5, faceLuma: 0.5, yaw: 0.05 });
check("品質好 gate ≥ 0.9", goodGate.quality >= 0.9);
check("conf 90 + 品質好 + 穩定 + margin 大 → final ≥ 55 且 verdict ok",
  h.computeFinalConfidence(90, goodGate.quality, 1, 0.4) >= 55 && h.qualityVerdict(goodGate.quality) === "ok");

// ---- 4b) Head Pose / 低信心保持 / UI 4Hz 限速 ----
check("Head Pose 正面 trust 為 1", h.computeHeadPoseTrust({ yaw: 0.05, pitch: 0.05, roll: 0.05 }) === 1);
check("Head Pose 側臉/低頭/歪頭會降低可信度", h.computeHeadPoseTrust({ yaw: 0.42, pitch: 0.32, roll: 0.3 }) < 0.55);
check("Quality gate 納入 pitch / roll 降權",
  h.computeQualityGate({ faceSizeRatio: 0.45, centerX: 0.5, centerY: 0.5, faceLuma: 0.5, yaw: 0.05, pitch: 0.32, roll: 0.3 }).quality < goodGate.quality);
const stableHappy = { key: "happy", label: "喜", confidence: 82, confidenceLevel: "高信心", isUncertain: false, auxiliary: "無", rawTop: { key: "happy" } };
const lowAngry = { key: "angry", label: "怒", confidence: 64, confidenceLevel: "中信心", isUncertain: false, auxiliary: "無", rawTop: { key: "angry" } };
check("最高情緒 confidence < 0.65 時維持上一個穩定結果", h.holdLowConfidenceDecision(stableHappy, lowAngry).key === "happy");
check("最高情緒 confidence ≥ 0.65 時可更新候選結果", h.holdLowConfidenceDecision(stableHappy, { ...lowAngry, confidence: 65 }).key === "angry");
check("UI 更新限速為每秒 4 次", h.shouldUpdateUi(0, 0) === true && h.shouldUpdateUi(200, 0) === false && h.shouldUpdateUi(250, 0) === true);

// ---- 5) 短暫一幀跳動 → 不立即切換；連續 5 次穩定 → 才允許切換 ----
h.resetDetectionStateForTest();
const mkCand = (key) => ({ key, label: key, confidence: 80, confidenceLevel: "高信心", isUncertain: false, auxiliary: "無", rawTop: { key } });
let r;
for (const now of [0, 100, 200, 300, 400]) r = h.applyStableDecision(mkCand("happy"), now);
check("400ms 內五個時間槽 happy → 決策為 happy", r.key === "happy");
r = h.applyStableDecision(mkCand("angry"), 500);
check("單幀 angry 跳動 → 仍維持 happy（不立即切換）", r.key === "happy");
for (const now of [1700, 1800, 1900, 2000]) r = h.applyStableDecision(mkCand("angry"), now);
check("angry 累積 4 個時間槽 → 仍維持 happy", r.key === "happy");
r = h.applyStableDecision(mkCand("angry"), 2100);
check("angry 形成 5 個時間槽且超過防抖 → 切換為 angry", r.key === "angry");

// ---- 6~9) 品質細分旗標與建議動作 ----
const box = { x: 0, y: 0, width: 100, height: 100 };
check("臉太小（ratio 0.1）→ 品質文字含「請靠近鏡頭」", h.assessFaceQuality(box, 1, null, { faceSizeRatio: 0.1 }).text.includes("請靠近鏡頭"));
check("flags：臉太小 → tooFar；建議「請靠近一點」", h.computeQualityFlags({ faceSizeRatio: 0.1 }).includes("tooFar") && h.suggestAction(["tooFar"]) === "請靠近一點");
check("側臉（yaw 0.4）→ 品質文字含「側臉僅供參考」", h.assessFaceQuality(box, 1, null, { faceSizeRatio: 0.5, yaw: 0.4 }).text.includes("側臉僅供參考"));
check("flags：側臉 → sideFace；建議「請面向鏡頭」", h.computeQualityFlags({ yaw: 0.4 }).includes("sideFace") && h.suggestAction(["sideFace"]) === "請面向鏡頭");
check("光線不足（luma 0.1）→ 品質文字含「光線不足」", h.assessFaceQuality(box, 1, null, { faceSizeRatio: 0.5, faceLuma: 0.1 }).text.includes("光線不足"));
check("flags：過暗 → dark；建議「請增加光線」", h.computeQualityFlags({ faceLuma: 0.1 }).includes("dark") && h.suggestAction(["dark"]) === "請增加光線");
check("多人入鏡 → 品質文字含「多人入鏡」", h.assessFaceQuality(box, 2, null, { faceSizeRatio: 0.5 }).text.includes("多人入鏡"));
check("flags：多人 → multiFace；建議「請避免多人入鏡」", h.computeQualityFlags({ faceCount: 2 }).includes("multiFace") && h.suggestAction(["multiFace"]) === "請避免多人入鏡");
check("多人時仍選最大且置中主臉（不固定 faces[0]）",
  h.pickPrimaryFaceIndex([{ x: 10, y: 10, width: 40, height: 40 }, { x: 280, y: 200, width: 160, height: 160 }], 640, 480) === 1);
check("flags：表情不明顯（top 0.1、非中性）→ weakExpression；建議「表情不明顯，請重測」",
  h.computeQualityFlags({ topPrimaryScore: 0.1, decisionKey: "uncertain" }).includes("weakExpression") &&
  h.suggestAction(["weakExpression"]) === "表情不明顯，請重測");
check("flags：中性臉不標表情不明顯", !h.computeQualityFlags({ topPrimaryScore: 0.1, decisionKey: "neutral" }).includes("weakExpression"));
check("flags：blurry 介面存在（blurScore 0.2 → blurry）", h.computeQualityFlags({ blurScore: 0.2 }).includes("blurry"));

// ---- 10) finalConfidence 永遠不得高於原始 emotion confidence ----
let neverAmplified = true;
for (const c of [30, 55, 70, 90, 100]) {
  for (const qs of [0.1, 0.5, 1, null]) {
    for (const m of [0, 0.1, 0.3, null]) {
      if (h.computeFinalConfidence(c, qs, 1, m) > c) neverAmplified = false;
    }
  }
}
check("finalConfidence 全組合皆 ≤ 原始信心（只降權不放大）", neverAmplified);
check("conf 50 → final < 55 → 不確定", h.computeFinalConfidence(50, 1, 1, 0.4) < 55);

// ---- 診斷 JSON：detection 欄位透傳 ----
const diag = h.buildDiagnosticsReport({
  version: "vX",
  detection: { finalConfidence: 66, emotionMargin: 0.2, qualityFlags: ["dark"], selectedFaceIndex: 1, faceCount: 2, stabilityCount: 5, reasonForUncertain: "", rawEmotionScores: {}, smoothedEmotionScores: {}, qualityScore: 0.7 },
});
check("診斷報告透傳 detection（finalConfidence / margin / flags / faceIndex / faceCount）",
  diag.detection && diag.detection.finalConfidence === 66 && diag.detection.emotionMargin === 0.2 &&
  diag.detection.qualityFlags.includes("dark") && diag.detection.selectedFaceIndex === 1 && diag.detection.faceCount === 2);

// ---- 11~12) 文件版本與 Android 待實機確認 ----
const readAsset = (name) => fs.readFileSync(new URL(`./${name}`, import.meta.url), "utf8");
const readme = readAsset("README.md");
const androidDoc = readAsset("ANDROID_TESTING.md");
const protoDoc = readAsset("PROTOTYPE_V16.md");
check("README 版本文字為 v16-6-13", readme.includes("v16-6-13"));
check("ANDROID_TESTING 版本文字為 v16-6-13", androidDoc.includes("v16-6-13"));
check("PROTOTYPE_V16 版本文字為 v16-6-13", protoDoc.includes("v16-6-13"));
const latestSection = protoDoc.split("### v16-6-13")[1] || "";
check("最新版驗收清單存在且項目為「待實機確認」", /- \[ \] 待實機確認/.test(latestSection));
check("最新版驗收清單沒有任何已勾選（[x]）項目", !/- \[x\]/i.test(latestSection));

if (failures.length === 0) {
  console.log(`✅ 全部 ${passed} 項準確度 / 穩定度測試通過（margin、中位數濾波、品質裁定、finalConfidence 不放大、穩定 5 次、品質旗標與建議動作、診斷透傳、文件版本）。`);
} else {
  console.error(`❌ ${failures.length} 項失敗（通過 ${passed}）：`);
  failures.forEach((f) => console.error(`   - ${f}`));
  process.exit(1);
}

// Unified deterministic benchmark contract, metrics and production-hook regression.
// Usage: node test-unified-regression-benchmark.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import {
  compareBenchmarkRuns,
  computeBenchmarkMetrics,
  EMOTION_CLASSES,
  REQUIRED_SCENARIO_IDS,
  validateBenchmarkFixture,
} from "./benchmark-metrics.mjs";

const EXPECTED_IDS = [
  "neutral", "happy", "angry", "sad", "neutral-speaking", "happy-speaking",
  "angry-speaking", "sad-speaking", "subtle-smile", "slow-smile", "rapid-smile",
  "mouth-movement-only", "brow-movement-only", "blink", "side-left", "side-right",
  "slight-side-movement", "low-light", "backlight", "blur-camera-movement",
  "mouth-occlusion", "eye-occlusion", "face-lost", "face-reacquire",
  "background-noise", "face-voice-conflict",
];

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
  } catch (error) {
    error.message = `${name}: ${error.message}`;
    throw error;
  }
}

const emotionForId = (id) => {
  if (id.startsWith("happy") || id.includes("smile")) return "happy";
  if (id.startsWith("angry")) return "angry";
  if (id.startsWith("sad")) return "sad";
  return "neutral";
};

function makeValidFixture() {
  const qualityIds = new Set(["side-left", "side-right", "low-light", "backlight", "blur-camera-movement", "mouth-occlusion", "eye-occlusion"]);
  const transitionIds = new Set(["face-lost", "face-reacquire"]);
  const voiceIds = new Set(["background-noise", "face-voice-conflict"]);
  return {
    schemaVersion: 1,
    benchmarkId: "emotion-unified-regression-v1",
    description: "Synthetic timestamp/blendshape/quality benchmark with no media or landmark coordinates.",
    classes: ["neutral", "happy", "angry", "sad"],
    scenarios: EXPECTED_IDS.map((id) => {
      if (voiceIds.has(id)) {
        return {
          id,
          category: "voice-dependent",
          expectedEmotion: null,
          expectedOutcome: "not-evaluated",
          evaluationStatus: "NOT_EVALUATED_VOICE_PIPELINE",
          fps: null,
          frames: [],
        };
      }
      if (qualityIds.has(id)) {
        return {
          id,
          category: "quality",
          expectedEmotion: null,
          expectedOutcome: "quality-blocked",
          evaluationStatus: "EVALUATED",
          fps: 10,
          frames: [{ atMs: 0, blendshapes: {}, quality: { qualityScore: 0.4, qualityFlags: ["dark"] }, inferenceMs: 20 }],
        };
      }
      if (transitionIds.has(id)) {
        return {
          id,
          category: "transition",
          expectedEmotion: null,
          expectedOutcome: id === "face-lost" ? "face-lost" : "reacquired",
          evaluationStatus: "EVALUATED",
          fps: 10,
          frames: [{ atMs: 0, facePresent: id !== "face-lost", landmarksStable: true, inferenceMs: 20 }],
        };
      }
      return {
        id,
        category: "classification",
        expectedEmotion: emotionForId(id),
        expectedOutcome: id === "brow-movement-only" ? "uncertain" : "emotion",
        evaluationStatus: "EVALUATED",
        fps: 10,
        frames: [
          { atMs: 0, blendshapes: { _neutral: 0.9 }, quality: { qualityScore: 0.9, qualityFlags: [] }, inferenceMs: 20 },
          { atMs: 100, blendshapes: { _neutral: 0.9 }, quality: { qualityScore: 0.9, qualityFlags: [] }, inferenceMs: 21 },
        ],
      };
    }),
  };
}

const clone = (value) => structuredClone(value);

test("exports the fixed four-class and 26-scenario contract", () => {
  assert.deepEqual([...EMOTION_CLASSES], ["neutral", "happy", "angry", "sad"]);
  assert.deepEqual([...REQUIRED_SCENARIO_IDS], EXPECTED_IDS);
});

test("accepts the complete immutable fixture contract", () => {
  const fixture = makeValidFixture();
  const before = JSON.stringify(fixture);
  assert.equal(validateBenchmarkFixture(fixture), true);
  assert.equal(JSON.stringify(fixture), before);
});

test("rejects missing, duplicate or reordered scenario ids", () => {
  const fixture = makeValidFixture();
  fixture.scenarios[1].id = fixture.scenarios[0].id;
  assert.throws(() => validateBenchmarkFixture(fixture), /Scenario order mismatch/);
});

test("rejects non-monotonic frame timestamps", () => {
  const fixture = makeValidFixture();
  fixture.scenarios[0].frames[1].atMs = -1;
  assert.throws(() => validateBenchmarkFixture(fixture), /timestamps/);
});

test("rejects incomplete per-category frame schemas", () => {
  const missingBlendshapes = makeValidFixture();
  delete missingBlendshapes.scenarios[0].frames[0].blendshapes;
  assert.throws(() => validateBenchmarkFixture(missingBlendshapes), /frame schema/);
  const missingQuality = makeValidFixture();
  delete missingQuality.scenarios[0].frames[0].quality;
  assert.throws(() => validateBenchmarkFixture(missingQuality), /frame schema/);
  const missingInference = makeValidFixture();
  delete missingInference.scenarios[0].frames[0].inferenceMs;
  assert.throws(() => validateBenchmarkFixture(missingInference), /frame schema/);
  const invalidTransition = makeValidFixture();
  invalidTransition.scenarios[22].frames[0].facePresent = "no";
  assert.throws(() => validateBenchmarkFixture(invalidTransition), /frame schema/);
});

test("rejects raw media and landmark-coordinate payload keys", () => {
  const fixture = makeValidFixture();
  fixture.scenarios[0].frames[0].image = "forbidden";
  assert.throws(() => validateBenchmarkFixture(fixture), /Forbidden payload key: image/);
  for (const key of ["imageData", "audioBytes", "mediaPayload", "microphoneRecording", "landmarkCoordinates"]) {
    const aliasFixture = makeValidFixture();
    aliasFixture.scenarios[0].frames[0][key] = "forbidden";
    assert.throws(() => validateBenchmarkFixture(aliasFixture), /Forbidden payload key/, key);
  }
  const nestedAliasFixture = makeValidFixture();
  nestedAliasFixture.scenarios[0].frames[0].blendshapes.mediapayload = "forbidden";
  assert.throws(() => validateBenchmarkFixture(nestedAliasFixture), /Forbidden payload key/, "nested lowercase media alias");
});

test("rejects non-finite numeric inputs", () => {
  const fixture = makeValidFixture();
  fixture.scenarios[0].frames[0].inferenceMs = Number.NaN;
  assert.throws(() => validateBenchmarkFixture(fixture), /finite/);
});

test("rejects a Voice-dependent case pretending to be evaluated", () => {
  const fixture = makeValidFixture();
  fixture.scenarios[24].evaluationStatus = "EVALUATED";
  assert.throws(() => validateBenchmarkFixture(fixture), /Voice-dependent/);
});

test("rejects unknown emotion labels and outcomes", () => {
  const badEmotion = makeValidFixture();
  badEmotion.scenarios[0].expectedEmotion = "surprised";
  assert.throws(() => validateBenchmarkFixture(badEmotion), /expectedEmotion/);
  const badOutcome = clone(makeValidFixture());
  badOutcome.scenarios[0].expectedOutcome = "maybe";
  assert.throws(() => validateBenchmarkFixture(badOutcome), /expectedOutcome/);
});

function makeMetricFixture() {
  const fixture = makeValidFixture();
  for (const scenario of fixture.scenarios.slice(4, 24)) {
    if (scenario.category !== "classification") continue;
    scenario.category = "quality";
    scenario.expectedEmotion = null;
    scenario.expectedOutcome = "quality-blocked";
    scenario.frames = [{ atMs: 0, blendshapes: {}, quality: { qualityScore: 0.4, qualityFlags: ["dark"] }, inferenceMs: 20 }];
  }
  validateBenchmarkFixture(fixture);
  return fixture;
}

function makeLiteralResults(fixture) {
  const predictions = new Map([
    ["neutral", "neutral"],
    ["happy", "happy"],
    ["angry", "uncertain"],
    ["sad", "happy"],
  ]);
  return fixture.scenarios.map((scenario) => ({
    id: scenario.id,
    evaluationStatus: scenario.evaluationStatus,
    expectedOutcome: scenario.expectedOutcome,
    expectedEmotion: scenario.expectedEmotion,
    predictedEmotion: predictions.get(scenario.id) ?? null,
    scenarioStartAtMs: 0,
    firstStableAtMs: new Map([["neutral", 400], ["happy", 500]]).get(scenario.id) ?? null,
    emotionSwitchCount: scenario.id === "happy" ? 1 : 0,
    faceLostCount: scenario.id === "face-lost" ? 1 : 0,
    reacquireLatenciesMs: scenario.id === "face-reacquire" ? [600] : [],
    inferenceSamplesMs: new Map([
      ["neutral", [10, 20]], ["happy", [30]], ["angry", [40]], ["sad", [50]],
    ]).get(scenario.id) ?? [],
    fps: scenario.fps,
  }));
}

test("computes hand-derived confusion, abstention and temporal metrics", () => {
  const fixture = makeMetricFixture();
  const metrics = computeBenchmarkMetrics(fixture, makeLiteralResults(fixture));
  assert.deepEqual(metrics.confusionMatrix.neutral, { neutral: 1, happy: 0, angry: 0, sad: 0 });
  assert.deepEqual(metrics.confusionMatrix.sad, { neutral: 0, happy: 1, angry: 0, sad: 0 });
  assert.equal(metrics.totalScenarioCount, 26);
  assert.equal(metrics.evaluatedScenarioCount, 24);
  assert.equal(metrics.unsupportedScenarioCount, 2);
  assert.equal(metrics.classificationEligibleCount, 4);
  assert.equal(metrics.decisionCoverage, 0.75);
  assert.equal(metrics.uncertainRate, 0.25);
  assert.equal(metrics.falsePositiveCount, 1);
  assert.equal(metrics.falseNegativeCount, 2);
  assert.equal(metrics.emotionSwitchCount, 1);
  assert.deepEqual(metrics.perClass.neutral, { tp: 1, fp: 0, fn: 0, precision: 1, recall: 1, f1: 1 });
  assert.deepEqual(metrics.perClass.happy, { tp: 1, fp: 1, fn: 0, precision: 0.5, recall: 1, f1: 0.666667 });
  assert.deepEqual(metrics.perClass.angry, { tp: 0, fp: 0, fn: 1, precision: null, recall: 0, f1: 0 });
  assert.equal(metrics.macroF1, 0.416667);
  assert.equal(metrics.decisionLatencyMeanMs, 450);
  assert.equal(metrics.decisionLatencyP95Ms, 495);
  assert.equal(metrics.inferenceMeanMs, 30);
  assert.equal(metrics.inferenceP95Ms, 48);
  assert.equal(metrics.fpsMean, 10);
  assert.equal(metrics.faceLostCount, 1);
  assert.equal(metrics.reacquireLatencyLastMs, 600);
  assert.equal(metrics.reacquireLatencyMeanMs, 600);
  assert.equal(metrics.reacquireLatencyP95Ms, 600);
});

test("rejects missing or duplicated scenario results", () => {
  const fixture = makeMetricFixture();
  const results = makeLiteralResults(fixture);
  assert.throws(() => computeBenchmarkMetrics(fixture, results.slice(1)), /result ids/);
  assert.throws(() => computeBenchmarkMetrics(fixture, [...results.slice(0, -1), results[0]]), /result ids/);
});

test("rejects incomplete evaluated result schemas instead of inventing zero metrics", () => {
  const fixture = makeMetricFixture();
  for (const key of ["scenarioStartAtMs", "firstStableAtMs", "emotionSwitchCount", "faceLostCount", "reacquireLatenciesMs", "inferenceSamplesMs", "fps"]) {
    const results = makeLiteralResults(fixture);
    delete results[0][key];
    assert.throws(() => computeBenchmarkMetrics(fixture, results), /Evaluated result schema/, key);
  }
});

test("scores every supported class as zero when the run abstains on all classes", () => {
  const fixture = makeMetricFixture();
  const results = makeLiteralResults(fixture);
  for (const result of results.filter((entry) => entry.expectedEmotion !== null)) {
    result.predictedEmotion = "uncertain";
    result.firstStableAtMs = null;
  }
  const metrics = computeBenchmarkMetrics(fixture, results);
  assert.equal(metrics.macroF1, 0);
  assert.equal(metrics.decisionCoverage, 0);
  assert.equal(metrics.uncertainRate, 1);
  assert.equal(metrics.falseNegativeCount, 4);
  for (const emotion of EMOTION_CLASSES) assert.equal(metrics.perClass[emotion].f1, 0, emotion);
});

test("compares only identical benchmark populations", () => {
  const fixture = makeMetricFixture();
  const controlResults = makeLiteralResults(fixture);
  const experimentResults = clone(controlResults);
  experimentResults.find((result) => result.id === "angry").predictedEmotion = "angry";
  experimentResults.find((result) => result.id === "angry").firstStableAtMs = 450;
  experimentResults.find((result) => result.id === "sad").predictedEmotion = "sad";
  experimentResults.find((result) => result.id === "sad").firstStableAtMs = 550;
  const control = computeBenchmarkMetrics(fixture, controlResults);
  const experiment = computeBenchmarkMetrics(fixture, experimentResults);
  const comparison = compareBenchmarkRuns(control, experiment);
  assert.equal(comparison.delta.macroF1, 0.583333);
  assert.equal(comparison.delta.falsePositiveCount, -1);
  assert.equal(comparison.delta.falseNegativeCount, -2);
  assert.equal(comparison.delta.decisionCoverage, 0.25);
  assert.throws(() => compareBenchmarkRuns(control, { ...experiment, benchmarkId: "other" }), /Incompatible benchmark runs/);
  assert.throws(() => compareBenchmarkRuns(control, { ...experiment, scenarioIds: [...experiment.scenarioIds].reverse() }), /Incompatible benchmark runs/);
  assert.throws(() => compareBenchmarkRuns(control, { ...experiment, expectedEmotions: [...experiment.expectedEmotions].reverse() }), /Incompatible benchmark runs/);
  assert.throws(() => compareBenchmarkRuns(control, { ...experiment, expectedOutcomes: [...experiment.expectedOutcomes].reverse() }), /Incompatible benchmark runs/);
  assert.throws(() => compareBenchmarkRuns(control, { ...experiment, evaluationStatuses: [...experiment.evaluationStatuses].reverse() }), /Incompatible benchmark runs/);
});

test("rejects fabricated predictions and performance data for unsupported Voice cases", () => {
  const fixture = makeMetricFixture();
  const results = makeLiteralResults(fixture);
  const voice = results.find((result) => result.id === "background-noise");
  voice.predictedEmotion = "happy";
  voice.inferenceSamplesMs = [12];
  voice.voiceConfidence = 0.99;
  assert.throws(() => computeBenchmarkMetrics(fixture, results), /Unsupported Voice result must remain empty/);
});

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
  Object.defineProperty(el, "textContent", { get() { return el._text; }, set(value) { el._text = value; } });
  return el;
}

function loadProductionHooks() {
  const appSource = fs.readFileSync(new URL("./app.js", import.meta.url), "utf8");
  const elements = {};
  const documentStub = {
    querySelector(selector) {
      const id = selector.startsWith("#") ? selector.slice(1) : selector;
      if (!elements[id]) elements[id] = mkEl(id);
      return elements[id];
    },
    getElementById(id) { return this.querySelector(`#${id}`); },
    createElement() { return mkEl(); }, addEventListener() {}, body: mkEl("body"), visibilityState: "visible",
  };
  const cachesStub = {
    async match() {}, async open() { return { match: async () => undefined, put: async () => {}, addAll: async () => {} }; }, async keys() { return []; },
  };
  const windowStub = {
    matchMedia() { return { matches: false, addEventListener() {}, addListener() {} }; },
    addEventListener() {}, removeEventListener() {}, setInterval() { return 0; }, clearInterval() {},
    setTimeout() { return 0; }, clearTimeout() {}, requestAnimationFrame() { return 0; }, cancelAnimationFrame() {},
    devicePixelRatio: 3, screen: { width: 1206, height: 2622 },
    location: { href: "https://example.github.io/emotion/", reload() {} }, caches: cachesStub, MPVision: null,
  };
  windowStub.window = windowStub;
  const navigatorStub = {
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)", onLine: true, language: "zh-TW", standalone: false,
    serviceWorker: { register: async () => ({ active: {} }), getRegistration: async () => ({ active: {} }) },
    mediaDevices: { enumerateDevices: async () => [], getUserMedia: async () => ({}) },
  };
  const storage = {
    _data: {}, getItem(key) { return key in this._data ? this._data[key] : null; },
    setItem(key, value) { this._data[key] = String(value); }, removeItem(key) { delete this._data[key]; },
  };
  const sandbox = {
    console, window: windowStub, document: documentStub, navigator: navigatorStub, caches: cachesStub, localStorage: storage,
    performance: { now: () => Date.now() }, requestAnimationFrame: windowStub.requestAnimationFrame,
    cancelAnimationFrame: windowStub.cancelAnimationFrame, setInterval: windowStub.setInterval,
    clearInterval: windowStub.clearInterval, setTimeout: windowStub.setTimeout, clearTimeout: windowStub.clearTimeout,
    matchMedia: windowStub.matchMedia, URL, Blob: class { constructor() {} }, Event: class { constructor(type) { this.type = type; } },
    fetch: async () => ({ ok: true, clone: () => ({}) }),
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(appSource, sandbox, { filename: "app.js" });
  return sandbox.window.__emotionAppTestHooks;
}

const productionHooks = loadProductionHooks();

function makeTemporalContainer(hooks) {
  return {
    blendshapeHistory: [{ atMs: -1, value: { _neutral: 1 } }],
    emotionHistory: [{ atMs: -1, value: { neutral: 1 } }],
    calibrationMouthHistory: [{ atMs: -1, value: { jawOpen: 0 } }],
    emotionStabilizer: { ...hooks.createEmotionStabilityState(), history: [{ atMs: -1, value: { key: "neutral" } }] },
  };
}

function historiesEmpty(container) {
  return container.blendshapeHistory.length === 0
    && container.emotionHistory.length === 0
    && container.calibrationMouthHistory.length === 0
    && container.emotionStabilizer.history.length === 0;
}

function baseScenarioResult(scenario) {
  return {
    id: scenario.id,
    evaluationStatus: scenario.evaluationStatus,
    expectedOutcome: scenario.expectedOutcome,
    expectedEmotion: scenario.expectedEmotion,
    predictedEmotion: null,
    scenarioStartAtMs: scenario.frames[0]?.atMs ?? 0,
    firstStableAtMs: null,
    emotionSwitchCount: 0,
    faceLostCount: 0,
    reacquireLatenciesMs: [],
    inferenceSamplesMs: scenario.frames.map((frame) => frame.inferenceMs).filter(Number.isFinite),
    fps: scenario.fps,
  };
}

function runClassificationScenario(hooks, scenario) {
  hooks.resetDetectionStateForTest();
  hooks.setBaselineForTest(null);
  hooks.setBlendshapeBaselineForTest(null);
  const context = { blendshapeHistory: [], emotionHistory: [], stabilizer: hooks.createEmotionStabilityState() };
  const result = baseScenarioResult(scenario);
  let stableKey = null;
  let mouthOnlyActive = false;
  let mouthGuardBlocked = false;
  const stableDecisions = [];
  for (const frame of scenario.frames) {
    const quality = hooks.evaluateCalibrationQuality({ ...frame.quality, faceCount: 1 });
    if (!quality.accepted) continue;
    hooks.pushBlendshapeHistory(context.blendshapeHistory, frame.blendshapes, frame.atMs, 400);
    const medianBlendshapes = hooks.medianFilterBlendshapes(context.blendshapeHistory, frame.atMs, 400);
    const rawScores = hooks.normalizeRawScores(hooks.blendshapesToExpressions(medianBlendshapes));
    const smoothedRaw = hooks.smoothRawScores(rawScores, 1, frame.atMs);
    const rawPercentages = hooks.toRoundedPercentages(smoothedRaw, hooks.RAW_EMOTIONS);
    const calibration = hooks.calibrateEmotion(smoothedRaw, rawPercentages, { trust: 1, multipleFaces: false, isSideFace: false });
    const mouthOnly = hooks.computeMouthOnlyActivation(context.blendshapeHistory, frame.atMs, 400);
    const guard = hooks.applyMouthOnlyGuard(calibration.decision, mouthOnly, context.stabilizer.currentDecision);
    mouthOnlyActive ||= mouthOnly.active;
    mouthGuardBlocked ||= guard.blocked;
    if (guard.blocked) hooks.pruneTemporalHistory(context.emotionHistory, frame.atMs, 400);
    else hooks.pushEmotionHistory(context.emotionHistory, calibration.primaryScores, frame.atMs, 400);
    const primaryScores = hooks.medianFilterScores(context.emotionHistory, frame.atMs, 400) || calibration.primaryScores;
    const scorePercentages = Object.fromEntries(Object.entries(primaryScores).map(([key, value]) => [
      key, Math.round(Math.max(0, Math.min(1, Number(value) || 0)) * 100),
    ]));
    const step = hooks.advanceEmotionStability(context.stabilizer, {
      candidate: guard.decision, scores: scorePercentages, now: frame.atMs, allowUpdate: !guard.blocked,
    });
    context.stabilizer = step.stabilizer;
    const nextKey = step.decision?.key ?? null;
    if (nextKey && nextKey !== stableKey) {
      if (stableKey !== null) result.emotionSwitchCount += 1;
      stableKey = nextKey;
      stableDecisions.push(nextKey);
      if (nextKey === scenario.expectedEmotion && result.firstStableAtMs == null) result.firstStableAtMs = frame.atMs;
    }
  }
  result.predictedEmotion = context.stabilizer.currentDecision?.key ?? "uncertain";
  result.temporalEntryCount = context.blendshapeHistory.length + context.emotionHistory.length + context.stabilizer.history.length;
  result.mouthOnlyActive = mouthOnlyActive;
  result.mouthGuardBlocked = mouthGuardBlocked;
  result.stableDecisions = stableDecisions;
  return result;
}

function runQualityScenario(hooks, scenario) {
  const result = baseScenarioResult(scenario);
  const context = { blendshapeHistory: [], emotionHistory: [], stabilizer: hooks.createEmotionStabilityState() };
  let blocked = true;
  for (const frame of scenario.frames) {
    const quality = hooks.evaluateCalibrationQuality({ ...frame.quality, faceCount: 1 });
    blocked &&= !quality.accepted;
    if (quality.accepted) {
      hooks.pushBlendshapeHistory(context.blendshapeHistory, frame.blendshapes, frame.atMs, 400);
      hooks.pushEmotionHistory(context.emotionHistory, { neutral: 1 }, frame.atMs, 400);
    }
  }
  result.qualityBlocked = blocked;
  result.temporalEntryCount = context.blendshapeHistory.length + context.emotionHistory.length + context.stabilizer.history.length;
  return result;
}

function runTransitionScenario(hooks, scenario) {
  const result = baseScenarioResult(scenario);
  let stabilizer = hooks.createReacquireStabilizer();
  let temporal = makeTemporalContainer(hooks);
  let lostAtMs = null;
  let historyClearedAfterLost = false;
  let historyClearedAfterReacquire = false;
  for (const frame of scenario.frames) {
    const step = hooks.advanceReacquireState(stabilizer, {
      facePresent: frame.facePresent, landmarksStable: frame.landmarksStable,
    });
    stabilizer = step.stabilizer;
    if (step.faceLostTransition) {
      result.faceLostCount += 1;
      lostAtMs = frame.atMs;
      hooks.clearTemporalHistories(temporal);
      historyClearedAfterLost = historiesEmpty(temporal);
      if (scenario.id === "face-reacquire") temporal = makeTemporalContainer(hooks);
    }
    if (step.reacquireTransition) {
      hooks.clearTemporalHistories(temporal);
      historyClearedAfterReacquire = historiesEmpty(temporal);
    }
    if (step.allowEmotionUpdate && lostAtMs != null && frame.atMs > lostAtMs) {
      result.reacquireLatenciesMs.push(frame.atMs - lostAtMs);
      lostAtMs = null;
    }
  }
  result.historyClearedAfterLost = historyClearedAfterLost;
  result.historyClearedAfterReacquire = historyClearedAfterReacquire;
  result.reacquired = scenario.id === "face-reacquire" && stabilizer.phase === hooks.REACQUIRE_STATES.stable;
  return result;
}

function runUnifiedBenchmark(fixture) {
  validateBenchmarkFixture(fixture);
  const scenarioResults = fixture.scenarios.map((scenario) => {
    if (scenario.evaluationStatus === "NOT_EVALUATED_VOICE_PIPELINE") return baseScenarioResult(scenario);
    if (scenario.category === "classification") return runClassificationScenario(productionHooks, scenario);
    if (scenario.category === "quality") return runQualityScenario(productionHooks, scenario);
    return runTransitionScenario(productionHooks, scenario);
  });
  return { scenarioResults, metrics: computeBenchmarkMetrics(fixture, scenarioResults) };
}

const unifiedFixture = JSON.parse(fs.readFileSync(new URL("./fixtures/unified-regression-benchmark.json", import.meta.url), "utf8"));
const unifiedFixtureBeforeRun = JSON.stringify(unifiedFixture);
const unifiedRun = runUnifiedBenchmark(unifiedFixture);
const unifiedResults = Object.fromEntries(unifiedRun.scenarioResults.map((result) => [result.id, result]));
test("loads the immutable 26-scenario unified fixture", () => {
  assert.equal(validateBenchmarkFixture(unifiedFixture), true);
  assert.deepEqual(unifiedFixture.scenarios.map((scenario) => scenario.id), EXPECTED_IDS);
  const browOnly = unifiedFixture.scenarios.find((scenario) => scenario.id === "brow-movement-only");
  const browValues = browOnly.frames.flatMap((frame) => Object.entries(frame.blendshapes)
    .filter(([key]) => key.toLowerCase().includes("brow"))
    .map(([, value]) => value));
  assert.ok(browValues.length > 0 && browValues.every((value) => value >= 0.35 && value <= 0.7), "brow-only evidence must remain moderate");
  assert.ok(browOnly.frames.every((frame) => Object.keys(frame.blendshapes).every((key) => !key.toLowerCase().includes("mouth"))), "brow-only fixture must not add mouth corroboration");
});

test("runs every supported scenario through production hooks without mutating the fixture", () => {
  assert.equal(unifiedRun.scenarioResults.length, 26);
  assert.equal(JSON.stringify(unifiedFixture), unifiedFixtureBeforeRun);
});

test("matches every scenario result to its declared outcome type", () => {
  const mismatches = [];
  for (const scenario of unifiedFixture.scenarios) {
    const result = unifiedResults[scenario.id];
    if (scenario.expectedOutcome === "emotion" && !EMOTION_CLASSES.includes(result.predictedEmotion)) mismatches.push(`${scenario.id}: ${result.predictedEmotion}`);
    else if (scenario.expectedOutcome === "uncertain" && result.predictedEmotion !== "uncertain") mismatches.push(`${scenario.id}: ${result.predictedEmotion}`);
    else if (scenario.expectedOutcome === "quality-blocked" && result.qualityBlocked !== true) mismatches.push(`${scenario.id}: not blocked`);
    else if (scenario.expectedOutcome === "face-lost" && !(result.faceLostCount > 0)) mismatches.push(`${scenario.id}: no loss`);
    else if (scenario.expectedOutcome === "reacquired" && result.reacquired !== true) mismatches.push(`${scenario.id}: not reacquired`);
    else if (scenario.expectedOutcome === "not-evaluated" && result.evaluationStatus !== "NOT_EVALUATED_VOICE_PIPELINE") mismatches.push(`${scenario.id}: evaluated`);
  }
  assert.deepEqual(mismatches, []);
});

test("keeps unsupported Voice cases visible without fabricated predictions", () => {
  assert.equal(unifiedRun.metrics.totalScenarioCount, 26);
  assert.equal(unifiedRun.metrics.evaluatedScenarioCount, 24);
  assert.equal(unifiedRun.metrics.unsupportedScenarioCount, 2);
  assert.equal(unifiedRun.metrics.classificationEligibleCount, 15);
  for (const id of ["background-noise", "face-voice-conflict"]) {
    assert.equal(unifiedResults[id].evaluationStatus, "NOT_EVALUATED_VOICE_PIPELINE");
    assert.equal(unifiedResults[id].predictedEmotion, null);
    assert.deepEqual(unifiedResults[id].inferenceSamplesMs, []);
  }
});

test("blocks every severe quality scenario before temporal history", () => {
  const ids = ["side-left", "side-right", "low-light", "backlight", "blur-camera-movement", "mouth-occlusion", "eye-occlusion"];
  for (const id of ids) {
    assert.equal(unifiedResults[id].qualityBlocked, true, id);
    assert.equal(unifiedResults[id].temporalEntryCount, 0, id);
  }
});

test("mouth-only activation never switches the reliable neutral state to Happy or Sad", () => {
  const result = unifiedResults["mouth-movement-only"];
  assert.equal(result.mouthOnlyActive, true);
  assert.equal(result.stableDecisions.includes("happy"), false);
  assert.equal(result.stableDecisions.includes("sad"), false);
  assert.equal(result.predictedEmotion, "neutral");
});

test("clears histories on Face Lost and Re-acquire and measures completion latency", () => {
  assert.equal(unifiedResults["face-lost"].historyClearedAfterLost, true);
  assert.equal(unifiedResults["face-reacquire"].historyClearedAfterLost, true);
  assert.equal(unifiedResults["face-reacquire"].historyClearedAfterReacquire, true);
  assert.equal(unifiedResults["face-reacquire"].reacquired, true);
  assert.deepEqual(unifiedResults["face-reacquire"].reacquireLatenciesMs, [1200]);
  assert.equal(unifiedRun.metrics.faceLostCount, 2);
  assert.equal(unifiedRun.metrics.reacquireLatencyLastMs, 1200);
});

test("emits complete four-class and temporal/performance metrics", () => {
  assert.deepEqual(Object.keys(unifiedRun.metrics.confusionMatrix), ["neutral", "happy", "angry", "sad"]);
  assert.deepEqual(Object.keys(unifiedRun.metrics.perClass), ["neutral", "happy", "angry", "sad"]);
  for (const key of ["macroF1", "decisionCoverage", "uncertainRate", "inferenceMeanMs", "inferenceP95Ms", "fpsMean"]) {
    assert.equal(Number.isFinite(unifiedRun.metrics[key]), true, key);
  }
});

console.log(`✅ 全部 ${passed} 項 Unified Benchmark 契約測試通過。`);
console.log(`UNIFIED_BENCHMARK_METRICS ${JSON.stringify(unifiedRun.metrics)}`);

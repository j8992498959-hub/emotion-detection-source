// Unified deterministic benchmark contract, metrics and production-hook regression.
// Usage: node test-unified-regression-benchmark.mjs
import assert from "node:assert/strict";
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
          frames: [{ atMs: 0, blendshapes: {}, quality: { qualityScore: 0.4 }, inferenceMs: 20 }],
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
          { atMs: 0, blendshapes: { _neutral: 0.9 }, quality: { qualityScore: 0.9 }, inferenceMs: 20 },
          { atMs: 100, blendshapes: { _neutral: 0.9 }, quality: { qualityScore: 0.9 }, inferenceMs: 21 },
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

test("rejects raw media and landmark-coordinate payload keys", () => {
  const fixture = makeValidFixture();
  fixture.scenarios[0].frames[0].image = "forbidden";
  assert.throws(() => validateBenchmarkFixture(fixture), /Forbidden payload key: image/);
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
    scenario.category = "quality";
    scenario.expectedEmotion = null;
    scenario.expectedOutcome = "quality-blocked";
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
  assert.deepEqual(metrics.perClass.angry, { tp: 0, fp: 0, fn: 1, precision: null, recall: 0, f1: null });
  assert.equal(metrics.macroF1, 0.833334);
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
  assert.equal(comparison.delta.macroF1, 0.166666);
  assert.equal(comparison.delta.falsePositiveCount, -1);
  assert.equal(comparison.delta.falseNegativeCount, -2);
  assert.equal(comparison.delta.decisionCoverage, 0.25);
  assert.throws(() => compareBenchmarkRuns(control, { ...experiment, benchmarkId: "other" }), /Incompatible benchmark runs/);
  assert.throws(() => compareBenchmarkRuns(control, { ...experiment, scenarioIds: [...experiment.scenarioIds].reverse() }), /Incompatible benchmark runs/);
  assert.throws(() => compareBenchmarkRuns(control, { ...experiment, expectedOutcomes: [...experiment.expectedOutcomes].reverse() }), /Incompatible benchmark runs/);
  assert.throws(() => compareBenchmarkRuns(control, { ...experiment, evaluationStatuses: [...experiment.evaluationStatuses].reverse() }), /Incompatible benchmark runs/);
});

console.log(`✅ 全部 ${passed} 項 Unified Benchmark 契約測試通過。`);

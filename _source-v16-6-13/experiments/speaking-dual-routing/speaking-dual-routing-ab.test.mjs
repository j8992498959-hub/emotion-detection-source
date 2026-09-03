import assert from "node:assert/strict";
import fs from "node:fs";
import {
  computeFixtureHash,
  EXPERIMENT_SCENARIO_IDS,
  validateExperimentFixture,
} from "./contract.mjs";
import {
  compareExperimentRuns,
  computeExperimentMetrics,
  evaluateTask1Recommendation,
  evaluateTask2Recommendation,
} from "./metrics.mjs";
import {
  applySpeakingMouthWeight,
  computeFacialRegionEvidence,
  gateSpeakingDecision,
} from "./speaking-policy.mjs";
import {
  loadProductionHooks,
} from "./runtime-harness.mjs";
import {
  runDualRoutingAbSuite,
  runDualRoutingExperiment,
  runSpeakingAbSuite,
  runSpeakingExperiment,
} from "./run-ab.mjs";
import {
  UNCERTAINTY_REASONS,
  routeUncertainty,
} from "./uncertainty-router.mjs";

const EXPECTED_IDS = [
  "neutral",
  "happy",
  "angry",
  "sad",
  "neutral-speaking",
  "happy-speaking",
  "angry-speaking",
  "sad-speaking",
  "rapid-speaking",
  "slow-speaking",
  "loud-speaking",
  "quiet-speaking",
  "mouth-shape-no-voice",
  "smile-speaking",
  "frown-speaking",
  "subtle-smile",
  "neutral-happy-transition",
  "slight-frown",
  "angry-neutral-transition",
  "sad-neutral-transition",
  "side-left",
  "side-right",
  "low-light",
  "backlight",
  "blur-camera-movement",
  "mouth-occlusion",
  "eye-occlusion",
  "face-lost",
  "face-reacquire",
];

const QUALITY_IDS = new Set([
  "side-left",
  "side-right",
  "low-light",
  "backlight",
  "blur-camera-movement",
  "mouth-occlusion",
  "eye-occlusion",
]);
const TRANSITION_IDS = new Set(["face-lost", "face-reacquire"]);
const CLASSIFICATION_TRANSITION_IDS = new Set([
  "neutral-happy-transition",
  "angry-neutral-transition",
  "sad-neutral-transition",
]);
const PROXY_IDS = new Set(["loud-speaking", "quiet-speaking"]);

function expectedEmotionFor(id) {
  if (id.startsWith("happy") || id.includes("smile") || id === "neutral-happy-transition") return "happy";
  if (id.startsWith("angry") && id !== "angry-neutral-transition") return "angry";
  if ((id.startsWith("sad") && id !== "sad-neutral-transition") || id.includes("frown")) return "sad";
  return "neutral";
}

function makeValidFixture() {
  return {
    schemaVersion: 1,
    benchmarkId: "emotion-speaking-dual-routing-ab-v1",
    classes: ["neutral", "happy", "angry", "sad"],
    qualitySetup: {
      expectedStableEmotion: "happy",
      frames: [0, 100, 200, 300, 400].map((atMs) => ({
        atMs: atMs - 500,
        blendshapes: {
          _neutral: 0.05,
          mouthSmileLeft: 0.85,
          mouthSmileRight: 0.85,
          cheekSquintLeft: 0.65,
          cheekSquintRight: 0.65,
        },
        quality: { qualityScore: 0.95, qualityFlags: [] },
        yaw: 0,
        inferenceMs: 20,
      })),
    },
    scenarios: EXPECTED_IDS.map((id, index) => {
      if (TRANSITION_IDS.has(id)) {
        return {
          id,
          order: index + 1,
          expectedLabel: id === "face-lost" ? "face-lost" : "reacquired",
          category: "transition",
          expectedEmotion: null,
          expectedOutcome: id === "face-lost" ? "face-lost" : "reacquired",
          evaluationStatus: "EVALUATED",
          fps: 10,
          frames: [{ atMs: 0, facePresent: id !== "face-lost", landmarksStable: true, inferenceMs: 20 }],
        };
      }
      if (QUALITY_IDS.has(id)) {
        return {
          id,
          order: index + 1,
          expectedLabel: "quality-blocked",
          category: "quality",
          expectedEmotion: null,
          expectedOutcome: "quality-blocked",
          evaluationStatus: "EVALUATED",
          fps: 10,
          frames: [{
            atMs: 0,
            blendshapes: {},
            quality: { qualityScore: 0.4, qualityFlags: ["dark"] },
            yaw: 0,
            inferenceMs: 20,
          }],
        };
      }
      const expectedEmotion = expectedEmotionFor(id);
      const transitionFrom = id === "neutral-happy-transition"
        ? "neutral"
        : id === "angry-neutral-transition" ? "angry" : "sad";
      return {
        id,
        order: index + 1,
        expectedLabel: expectedEmotion,
        category: CLASSIFICATION_TRANSITION_IDS.has(id) ? "classification-transition" : "classification",
        expectedEmotion,
        expectedOutcome: "emotion",
        evaluationStatus: PROXY_IDS.has(id) ? "FACE_MOTION_PROXY_ONLY" : "EVALUATED",
        fps: 10,
        frames: [{
          atMs: 0,
          blendshapes: { _neutral: 0.9 },
          quality: { qualityScore: 0.9, qualityFlags: [] },
          yaw: 0,
          inferenceMs: 20,
        }],
        ...(CLASSIFICATION_TRANSITION_IDS.has(id) ? {
          transition: { from: transitionFrom, to: expectedEmotion, atMs: 0 },
        } : {}),
      };
    }),
  };
}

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

test("exports the exact ordered 29-scenario identity", () => {
  assert.deepEqual([...EXPERIMENT_SCENARIO_IDS], EXPECTED_IDS);
});

test("accepts a complete fixture without mutating it", () => {
  const fixture = makeValidFixture();
  const snapshot = JSON.stringify(fixture);
  assert.equal(validateExperimentFixture(fixture), true);
  assert.equal(JSON.stringify(fixture), snapshot);
});

test("computes a stable source fixture hash that changes with frame payload", () => {
  const fixture = makeValidFixture();
  const hash = computeFixtureHash(fixture);
  assert.match(hash, /^[a-f0-9]{64}$/);
  assert.equal(computeFixtureHash(structuredClone(fixture)), hash);
  const mutated = structuredClone(fixture);
  mutated.scenarios[0].frames[0].inferenceMs += 1;
  assert.notEqual(computeFixtureHash(mutated), hash);
});

test("requires explicit scenario order and expectedLabel", () => {
  const missingOrder = makeValidFixture();
  delete missingOrder.scenarios[0].order;
  assert.throws(() => validateExperimentFixture(missingOrder), /order/);
  const wrongLabel = makeValidFixture();
  wrongLabel.scenarios[1].expectedLabel = "neutral";
  assert.throws(() => validateExperimentFixture(wrongLabel), /expectedLabel/);
});

test("requires a valid fixture-owned quality setup sequence", () => {
  const missing = makeValidFixture();
  delete missing.qualitySetup;
  assert.throws(() => validateExperimentFixture(missing), /quality setup/);
  const invalid = makeValidFixture();
  invalid.qualitySetup.frames[1].atMs = invalid.qualitySetup.frames[0].atMs;
  assert.throws(() => validateExperimentFixture(invalid), /quality setup timestamps/);
});

test("requires explicit per-frame ground truth metadata for classification transitions", () => {
  const fixture = makeValidFixture();
  delete fixture.scenarios.find(({ id }) => id === "neutral-happy-transition").transition;
  assert.throws(() => validateExperimentFixture(fixture), /transition metadata/);
});

test("rejects duplicate or reordered scenario ids", () => {
  const fixture = makeValidFixture();
  fixture.scenarios[1].id = fixture.scenarios[0].id;
  assert.throws(() => validateExperimentFixture(fixture), /Scenario order mismatch/);
});

test("rejects non-monotonic timestamps", () => {
  const fixture = makeValidFixture();
  fixture.scenarios[0].frames.push({
    atMs: 0,
    blendshapes: { _neutral: 0.9 },
    quality: { qualityScore: 0.9, qualityFlags: [] },
    yaw: 0,
    inferenceMs: 20,
  });
  assert.throws(() => validateExperimentFixture(fixture), /timestamps/);
});

test("rejects forbidden media payload keys", () => {
  const fixture = makeValidFixture();
  fixture.scenarios[0].frames[0].imageData = "forbidden";
  assert.throws(() => validateExperimentFixture(fixture), /Forbidden payload key: imageData/);
});

test("rejects non-finite numeric inputs", () => {
  const fixture = makeValidFixture();
  fixture.scenarios[0].frames[0].inferenceMs = Number.NaN;
  assert.throws(() => validateExperimentFixture(fixture), /finite/);
});

test("requires loud and quiet scenarios to stay face-motion proxies", () => {
  const fixture = makeValidFixture();
  fixture.scenarios[10].evaluationStatus = "EVALUATED";
  assert.throws(() => validateExperimentFixture(fixture), /evaluation status/);
});

test("loads and validates the immutable fixed 29-scenario fixture", () => {
  const fixture = JSON.parse(fs.readFileSync(
    new URL("../../fixtures/speaking-dual-routing-ab-v1.json", import.meta.url),
    "utf8",
  ));
  const snapshot = JSON.stringify(fixture);
  assert.equal(validateExperimentFixture(fixture), true);
  assert.deepEqual(fixture.scenarios.map(({ id }) => id), EXPECTED_IDS);
  assert.equal(JSON.stringify(fixture), snapshot);
});

function makeMetricFixture() {
  const fixture = makeValidFixture();
  for (const scenario of fixture.scenarios.slice(4, 27)) {
    if (scenario.category === "transition") continue;
    scenario.category = "quality";
    scenario.expectedEmotion = null;
    scenario.expectedOutcome = "quality-blocked";
    scenario.expectedLabel = "quality-blocked";
  }
  return fixture;
}

function makeMetricResults(fixture) {
  const predictions = ["neutral", "happy", "uncertain", "happy"];
  return fixture.scenarios.map((scenario, index) => ({
    id: scenario.id,
    evaluationStatus: scenario.evaluationStatus,
    expectedOutcome: scenario.expectedOutcome,
    expectedEmotion: scenario.expectedEmotion,
    predictedEmotion: index < predictions.length ? predictions[index] : null,
    temporalVerifiedEmotion: null,
    uncertaintyReason: index === 2 ? "AMBIGUOUS_EMOTION" : "NONE",
    scenarioStartAtMs: 0,
    firstStableAtMs: index < predictions.length ? (index + 1) * 100 : null,
    emotionSwitchCount: index === 3 ? 1 : 0,
    inferenceSamplesMs: index < predictions.length ? [(index + 1) * 10] : [],
    fps: 10,
  }));
}

test("computes hand-verified confusion, abstention, latency and performance metrics", () => {
  const fixture = makeMetricFixture();
  const metrics = computeExperimentMetrics(fixture, makeMetricResults(fixture));
  assert.deepEqual(metrics.confusionMatrix.neutral, { neutral: 1, happy: 0, angry: 0, sad: 0 });
  assert.deepEqual(metrics.confusionMatrix.happy, { neutral: 0, happy: 1, angry: 0, sad: 0 });
  assert.deepEqual(metrics.confusionMatrix.angry, { neutral: 0, happy: 0, angry: 0, sad: 0 });
  assert.deepEqual(metrics.confusionMatrix.sad, { neutral: 0, happy: 1, angry: 0, sad: 0 });
  assert.equal(metrics.validFrameCoverage, 0.75);
  assert.equal(metrics.uncertainRate, 0.25);
  assert.equal(metrics.falseEmotionCount, 1);
  assert.equal(metrics.falseNegativeCount, 2);
  assert.deepEqual(metrics.perClass.neutral, { tp: 1, fp: 0, fn: 0, precision: 1, recall: 1, f1: 1 });
  assert.deepEqual(metrics.perClass.happy, { tp: 1, fp: 1, fn: 0, precision: 0.5, recall: 1, f1: 0.666667 });
  assert.deepEqual(metrics.perClass.angry, { tp: 0, fp: 0, fn: 1, precision: null, recall: 0, f1: 0 });
  assert.deepEqual(metrics.perClass.sad, { tp: 0, fp: 0, fn: 1, precision: null, recall: 0, f1: 0 });
  assert.equal(metrics.macroF1, 0.416667);
  assert.equal(metrics.emotionSwitchCount, 1);
  assert.equal(metrics.decisionLatencyMeanMs, 150);
  assert.equal(metrics.decisionLatencyP95Ms, 195);
  assert.equal(metrics.inferenceMeanMs, 25);
  assert.equal(metrics.inferenceP95Ms, 38.5);
  assert.equal(metrics.fpsMean, 10);
});

test("computes compatible A/B deltas and rejects changed contracts", () => {
  const fixture = makeMetricFixture();
  const control = computeExperimentMetrics(fixture, makeMetricResults(fixture));
  const improvedResults = makeMetricResults(fixture);
  improvedResults[2].predictedEmotion = "angry";
  improvedResults[2].firstStableAtMs = 300;
  const experiment = computeExperimentMetrics(fixture, improvedResults);
  const comparison = compareExperimentRuns(control, experiment);
  assert.equal(comparison.delta.macroF1, 0.25);
  assert.equal(comparison.delta.validFrameCoverage, 0.25);
  assert.throws(
    () => compareExperimentRuns(control, { ...experiment, benchmarkId: "changed" }),
    /Incompatible experiment runs/,
  );
  assert.throws(
    () => compareExperimentRuns(control, { ...experiment, scenarioIds: [...experiment.scenarioIds].reverse() }),
    /Incompatible experiment runs/,
  );
  assert.throws(
    () => compareExperimentRuns(control, { ...experiment, expectedOutcomes: experiment.expectedOutcomes.map(() => "emotion") }),
    /Incompatible experiment runs/,
  );
  assert.throws(
    () => compareExperimentRuns(control, { ...experiment, evaluationStatuses: experiment.evaluationStatuses.map(() => "EVALUATED") }),
    /Incompatible experiment runs/,
  );
  const changedFixture = structuredClone(fixture);
  changedFixture.scenarios[0].frames[0].inferenceMs += 1;
  const changedFixtureMetrics = computeExperimentMetrics(changedFixture, makeMetricResults(changedFixture));
  assert.throws(
    () => compareExperimentRuns(control, changedFixtureMetrics),
    /Incompatible experiment runs/,
  );
});

test("keeps proxy and non-classification cases out of invented acoustic claims", () => {
  const fixture = makeMetricFixture();
  const metrics = computeExperimentMetrics(fixture, makeMetricResults(fixture));
  assert.equal(metrics.classificationEligibleCount, 4);
  assert.equal(metrics.proxyScenarioCount, 2);
  assert.equal(Object.hasOwn(metrics, "acousticAccuracy"), false);
});

test("rejects media payloads in experiment results", () => {
  const fixture = makeMetricFixture();
  const results = makeMetricResults(fixture);
  results[0].imageData = "forbidden";
  assert.throws(() => computeExperimentMetrics(fixture, results), /Forbidden result payload key: imageData/);
});

test("counts a retained emotion on a quality-blocked input as a stale false emotion", () => {
  const fixture = makeMetricFixture();
  const results = makeMetricResults(fixture);
  results[4].displayedEmotion = "happy";
  const metrics = computeExperimentMetrics(fixture, results);
  assert.equal(metrics.classificationFalseEmotionCount, 1);
  assert.equal(metrics.staleQualityEmotionCount, 1);
  assert.equal(metrics.falseEmotionCount, 2);
});

test("counts unresolved ambiguous cases in temporal verification accuracy", () => {
  const fixture = makeMetricFixture();
  const results = makeMetricResults(fixture);
  results[0].uncertaintyReason = "AMBIGUOUS_EMOTION";
  results[0].temporalVerifiedEmotion = "neutral";
  results[1].uncertaintyReason = "AMBIGUOUS_EMOTION";
  results[1].temporalVerifiedEmotion = null;
  const metrics = computeExperimentMetrics(fixture, results);
  assert.equal(metrics.ambiguousEmotionCount, 3);
  assert.equal(metrics.ambiguousVerifiedAccuracy, 0.333333);
});

test("applies Task 1 recommendation guardrails without inventing zero-baseline improvement", () => {
  const control = {
    neutralSpeakingFalsePositiveCount: 4,
    speakingRecall: { happy: 0.9, angry: 0.9, sad: 0.9 },
    silentRecall: { neutral: 1, happy: 0.9, angry: 0.9, sad: 0.9 },
    macroF1: 0.8,
    validFrameCoverage: 0.9,
    uncertainRate: 0.1,
  };
  const candidate = {
    neutralSpeakingFalsePositiveCount: 2,
    speakingRecall: { happy: 0.86, angry: 0.86, sad: 0.86 },
    silentRecall: { neutral: 1, happy: 0.9, angry: 0.9, sad: 0.9 },
    macroF1: 0.81,
    validFrameCoverage: 0.86,
    uncertainRate: 0.14,
  };
  const recommendation = evaluateTask1Recommendation(control, candidate);
  assert.equal(recommendation.neutralSpeakingFalsePositiveReduction, 0.5);
  assert.equal(recommendation.status, "MERGE_RECOMMENDED");
  const zeroBaseline = evaluateTask1Recommendation(
    { ...control, neutralSpeakingFalsePositiveCount: 0 },
    { ...candidate, neutralSpeakingFalsePositiveCount: 0 },
  );
  assert.equal(zeroBaseline.neutralSpeakingFalsePositiveReduction, null);
  assert.equal(zeroBaseline.status, "NOT_RECOMMENDED_FOR_MERGE");
});

test("applies Task 2 rejection, coverage and ambiguity guardrails", () => {
  const control = {
    falseEmotionCount: 10,
    macroF1: 0.8,
    validFrameCoverage: 0.9,
    ambiguousVerifiedAccuracy: 0.79,
  };
  const candidate = {
    falseEmotionCount: 7,
    macroF1: 0.81,
    validFrameCoverage: 0.86,
    ambiguousVerifiedAccuracy: 0.8,
    lowQualityCorrectRejectCount: 19,
    lowQualityRejectCount: 20,
    validLowQualityFalseRejectCount: 1,
    validFrameCount: 100,
  };
  const recommendation = evaluateTask2Recommendation(control, candidate);
  assert.equal(recommendation.falseEmotionReduction, 0.3);
  assert.equal(recommendation.lowQualityRejectionPrecision, 0.95);
  assert.equal(recommendation.validFrameFalseRejectRate, 0.01);
  assert.equal(recommendation.status, "MERGE_RECOMMENDED");
});

const makeDecision = (key) => ({
  key,
  label: key,
  confidence: 70,
  confidenceLevel: "high",
  isUncertain: false,
  auxiliary: "none",
  reason: "",
});

test("scales only articulation-prone mouth inputs while speaking", () => {
  const input = {
    jawOpen: 0.8,
    mouthPressLeft: 0.6,
    mouthSmileLeft: 0.4,
    browDownLeft: 0.7,
    cheekSquintLeft: 0.5,
  };
  const snapshot = structuredClone(input);
  assert.deepEqual(applySpeakingMouthWeight(input, { isSpeaking: false, mouthWeight: 0.4 }), input);
  const weighted = applySpeakingMouthWeight(input, { isSpeaking: true, mouthWeight: 0.7 });
  assert.equal(weighted.jawOpen, 0.56);
  assert.equal(weighted.mouthPressLeft, 0.42);
  assert.equal(weighted.mouthSmileLeft, 0.4);
  assert.equal(weighted.browDownLeft, 0.7);
  assert.equal(weighted.cheekSquintLeft, 0.5);
  assert.deepEqual(input, snapshot);
  assert.throws(
    () => applySpeakingMouthWeight(input, { isSpeaking: true, mouthWeight: 1.1 }),
    /mouthWeight/,
  );
});

test("separates mouth, eye, brow, cheek and nose evidence", () => {
  const evidence = computeFacialRegionEvidence({
    mouthSmileLeft: 0.8,
    mouthSmileRight: 0.6,
    eyeSquintLeft: 0.4,
    eyeSquintRight: 0.2,
    browDownLeft: 0.7,
    browDownRight: 0.5,
    cheekSquintLeft: 0.5,
    cheekSquintRight: 0.3,
    noseSneerLeft: 0.3,
    noseSneerRight: 0.1,
  });
  assert.equal(evidence.mouth, 0.7);
  assert.equal(evidence.eye, 0.3);
  assert.equal(evidence.brow, 0.6);
  assert.equal(evidence.cheek, 0.4);
  assert.equal(evidence.nose, 0.2);
});

test("blocks speaking Happy Angry and Sad candidates that only have mouth evidence", () => {
  const previous = makeDecision("neutral");
  const cases = [
    ["happy", { mouthSmileLeft: 0.8, mouthSmileRight: 0.8 }],
    ["angry", { mouthPressLeft: 0.8, mouthPressRight: 0.8 }],
    ["sad", { mouthFrownLeft: 0.8, mouthFrownRight: 0.8 }],
  ];
  for (const [key, blendshapes] of cases) {
    const result = gateSpeakingDecision({
      decision: makeDecision(key),
      blendshapes,
      isSpeaking: true,
      currentDecision: previous,
    });
    assert.equal(result.blocked, true, key);
    assert.equal(result.decision.key, "uncertain", key);
    assert.equal(result.decision.reason, "speaking-mouth-only", key);
    assert.deepEqual(result.reliableState, previous, key);
  }
});

test("allows speaking emotions with the required non-mouth corroboration", () => {
  const cases = [
    ["happy", {
      mouthSmileLeft: 0.8, mouthSmileRight: 0.8,
      cheekSquintLeft: 0.3, cheekSquintRight: 0.3,
    }],
    ["angry", {
      mouthPressLeft: 0.8, mouthPressRight: 0.8,
      browDownLeft: 0.4, browDownRight: 0.4,
      noseSneerLeft: 0.25, noseSneerRight: 0.25,
    }],
    ["sad", {
      mouthFrownLeft: 0.8, mouthFrownRight: 0.8,
      browInnerUp: 0.4,
      eyeLookDownLeft: 0.2, eyeLookDownRight: 0.2,
    }],
  ];
  for (const [key, blendshapes] of cases) {
    const decision = makeDecision(key);
    const result = gateSpeakingDecision({ decision, blendshapes, isSpeaking: true, currentDecision: null });
    assert.equal(result.blocked, false, key);
    assert.deepEqual(result.decision, decision, key);
  }
});

test("keeps boundary evidence explicit and never forces Neutral", () => {
  const justBelow = gateSpeakingDecision({
    decision: makeDecision("happy"),
    blendshapes: {
      mouthSmileLeft: 0.8, mouthSmileRight: 0.8,
      cheekSquintLeft: 0.299, cheekSquintRight: 0.299,
    },
    isSpeaking: true,
    currentDecision: makeDecision("neutral"),
  });
  assert.equal(justBelow.blocked, true);
  assert.equal(justBelow.decision.key, "uncertain");
  const nonSpeaking = gateSpeakingDecision({
    decision: makeDecision("happy"),
    blendshapes: { mouthSmileLeft: 0.8, mouthSmileRight: 0.8 },
    isSpeaking: false,
    currentDecision: makeDecision("neutral"),
  });
  assert.equal(nonSpeaking.blocked, false);
  assert.equal(nonSpeaking.decision.key, "happy");
});

test("loads the real unmodified production emotion hooks", () => {
  const hooks = loadProductionHooks(new URL("../../app.js", import.meta.url));
  for (const name of [
    "computeMouthOnlyActivation",
    "applyMouthOnlyGuard",
    "blendshapesToExpressions",
    "calibrateEmotion",
    "createEmotionStabilityState",
    "advanceEmotionStability",
  ]) {
    assert.equal(typeof hooks[name], "function", name);
  }
});

test("runs current and speaking-aware variants on the identical immutable fixture", () => {
  const fixture = JSON.parse(fs.readFileSync(
    new URL("../../fixtures/speaking-dual-routing-ab-v1.json", import.meta.url),
    "utf8",
  ));
  const snapshot = JSON.stringify(fixture);
  const hooks = loadProductionHooks(new URL("../../app.js", import.meta.url));
  const control = runSpeakingExperiment({ fixture, hooks, mouthWeight: 1, speakingAware: false });
  const candidate = runSpeakingExperiment({ fixture, hooks, mouthWeight: 0.7, speakingAware: true });
  assert.equal(JSON.stringify(fixture), snapshot);
  assert.deepEqual(control.metrics.scenarioIds, EXPECTED_IDS);
  assert.deepEqual(candidate.metrics.scenarioIds, EXPECTED_IDS);
  assert.equal(control.scenarioResults.length, 29);
  assert.equal(candidate.scenarioResults.length, 29);
  assert.deepEqual(control.configuration, { task: "speaking", speakingAware: false, mouthWeight: 1 });
  assert.deepEqual(candidate.configuration, { task: "speaking", speakingAware: true, mouthWeight: 0.7 });
  assert.equal(candidate.metrics.inferenceMeanMs, control.metrics.inferenceMeanMs);
  assert.equal(candidate.metrics.inferenceP95Ms, control.metrics.inferenceP95Ms);
  assert.equal(candidate.metrics.fpsMean, control.metrics.fpsMean);
  assert.equal(candidate.scenarioResults.some(({ speakingFrameCount }) => speakingFrameCount > 0), true);
  for (let index = 20; index < 29; index += 1) {
    assert.equal(candidate.scenarioResults[index].predictedEmotion, control.scenarioResults[index].predictedEmotion);
    assert.equal(candidate.scenarioResults[index].uncertaintyReason, control.scenarioResults[index].uncertaintyReason);
  }
});

test("produces deterministic non-hard-coded 8/27 A/B evidence", () => {
  const fixture = JSON.parse(fs.readFileSync(
    new URL("../../fixtures/speaking-dual-routing-ab-v1.json", import.meta.url),
    "utf8",
  ));
  const hooks = loadProductionHooks(new URL("../../app.js", import.meta.url));
  const first = runSpeakingAbSuite({ fixture, hooks });
  const second = runSpeakingAbSuite({ fixture, hooks });
  assert.deepEqual(second, first);
  assert.equal(first.control.metrics.neutralSpeakingFalsePositiveCount, 0);
  assert.equal(first.selectedMouthWeight, null);
  assert.equal(first.status, "NOT_RECOMMENDED_FOR_MERGE");
  assert.equal(first.candidates.every(({ recommendation }) => (
    recommendation.neutralSpeakingFalsePositiveReduction === null
    && recommendation.status === "NOT_RECOMMENDED_FOR_MERGE"
  )), true);

  const mutated = structuredClone(fixture);
  const neutralSpeaking = mutated.scenarios.find(({ id }) => id === "neutral-speaking");
  for (const frame of neutralSpeaking.frames) {
    Object.assign(frame.blendshapes, {
      _neutral: 0.02,
      browDownLeft: 0.95,
      browDownRight: 0.95,
      noseSneerLeft: 0.8,
      noseSneerRight: 0.8,
      mouthPressLeft: 0.95,
      mouthPressRight: 0.95,
    });
  }
  const mutatedRun = runSpeakingExperiment({
    fixture: mutated,
    hooks,
    mouthWeight: 1,
    speakingAware: false,
  });
  const originalNeutralSpeaking = first.control.scenarioResults.find(({ id }) => id === "neutral-speaking");
  const mutatedNeutralSpeaking = mutatedRun.scenarioResults.find(({ id }) => id === "neutral-speaking");
  assert.notEqual(mutatedNeutralSpeaking.predictedEmotion, originalNeutralSpeaking.predictedEmotion);
});

function validRoutingInput(overrides = {}) {
  return {
    timestamp: 1000,
    top1: { emotion: "happy", confidence: 0.46 },
    top2: { emotion: "neutral", confidence: 0.43 },
    confidenceMargin: 0.03,
    faceQuality: 0.9,
    qualityFlags: [],
    trackingConfidence: null,
    presenceConfidence: null,
    yaw: 0.05,
    temporalConsistency: 0.8,
    facePresent: true,
    frameValid: true,
    ...overrides,
  };
}

test("routes good-quality small-margin evidence to AMBIGUOUS_EMOTION", () => {
  const result = routeUncertainty(validRoutingInput());
  assert.equal(result.uncertaintyReason, UNCERTAINTY_REASONS.AMBIGUOUS_EMOTION);
  assert.equal(result.currentEmotion, null);
  assert.equal(result.allowTemporalUpdate, true);
});

test("routes severe quality failures to LOW_INPUT_QUALITY", () => {
  const cases = [
    { facePresent: false },
    { frameValid: false },
    { qualityFlags: ["sideFace"] },
    { qualityFlags: ["dark"] },
    { qualityFlags: ["blurry"] },
    { qualityFlags: ["possibleOcclusion"] },
    { qualityFlags: ["landmarkIncomplete"] },
    { yaw: 0.35 },
    { faceQuality: 0.49 },
    { trackingConfidence: 0.299 },
    { presenceConfidence: 0.299 },
  ];
  for (const override of cases) {
    const result = routeUncertainty(validRoutingInput(override));
    assert.equal(result.uncertaintyReason, UNCERTAINTY_REASONS.LOW_INPUT_QUALITY, JSON.stringify(override));
    assert.equal(result.currentEmotion, null, JSON.stringify(override));
    assert.equal(result.allowTemporalUpdate, false, JSON.stringify(override));
  }
});

test("gives LOW_INPUT_QUALITY precedence over emotional ambiguity", () => {
  const result = routeUncertainty(validRoutingInput({
    qualityFlags: ["backlit"],
    confidenceMargin: 0.01,
    temporalConsistency: 0.2,
  }));
  assert.equal(result.uncertaintyReason, UNCERTAINTY_REASONS.LOW_INPUT_QUALITY);
  assert.equal(result.currentEmotion, null);
});

test("routes stable good-quality evidence to NONE", () => {
  const result = routeUncertainty(validRoutingInput({
    confidenceMargin: 0.12,
    temporalConsistency: 0.6,
    trackingConfidence: 0.3,
    presenceConfidence: 0.3,
  }));
  assert.equal(result.uncertaintyReason, UNCERTAINTY_REASONS.NONE);
  assert.equal(result.currentEmotion, "happy");
  assert.equal(result.allowTemporalUpdate, true);
});

test("preserves unavailable tracking and presence values as null", () => {
  const result = routeUncertainty(validRoutingInput({ confidenceMargin: 0.2 }));
  assert.equal(result.uncertaintyReason, UNCERTAINTY_REASONS.NONE);
  assert.equal(result.diagnostic.trackingConfidence, null);
  assert.equal(result.diagnostic.presenceConfidence, null);
});

test("emits the exact privacy-safe PoC diagnostic schema", () => {
  const result = routeUncertainty(validRoutingInput());
  assert.deepEqual(Object.keys(result.diagnostic).sort(), [
    "confidenceMargin",
    "faceQuality",
    "presenceConfidence",
    "temporalConsistency",
    "timestamp",
    "top1",
    "top2",
    "trackingConfidence",
    "uncertaintyReason",
    "yaw",
  ]);
  assert.throws(
    () => routeUncertainty(validRoutingInput({ imageData: "forbidden" })),
    /Unknown routing input: imageData/,
  );
});

test("runs current and dual routing with identical emotion and speaking parameters", () => {
  const fixture = JSON.parse(fs.readFileSync(
    new URL("../../fixtures/speaking-dual-routing-ab-v1.json", import.meta.url),
    "utf8",
  ));
  const snapshot = JSON.stringify(fixture);
  const hooks = loadProductionHooks(new URL("../../app.js", import.meta.url));
  const control = runDualRoutingExperiment({ fixture, hooks, dualRouting: false });
  const candidate = runDualRoutingExperiment({ fixture, hooks, dualRouting: true });
  assert.equal(JSON.stringify(fixture), snapshot);
  assert.equal(control.fixtureHash, computeFixtureHash(fixture));
  assert.equal(candidate.fixtureHash, control.fixtureHash);
  assert.equal(control.metrics.fixtureHash, control.fixtureHash);
  assert.equal(candidate.metrics.fixtureHash, control.fixtureHash);
  assert.deepEqual(control.configuration, {
    task: "dual-routing",
    dualRouting: false,
    mouthWeight: 1,
    speakingAware: false,
    qualitySeedEmotion: "happy",
  });
  assert.deepEqual(candidate.configuration, {
    task: "dual-routing",
    dualRouting: true,
    mouthWeight: 1,
    speakingAware: false,
    qualitySeedEmotion: "happy",
  });
  assert.equal(candidate.metrics.inferenceMeanMs, control.metrics.inferenceMeanMs);
  assert.equal(candidate.metrics.inferenceP95Ms, control.metrics.inferenceP95Ms);
  assert.equal(candidate.metrics.fpsMean, control.metrics.fpsMean);
  for (let index = 0; index < 20; index += 1) {
    assert.deepEqual(candidate.scenarioResults[index].inferenceSamplesMs, control.scenarioResults[index].inferenceSamplesMs);
  }
  for (let index = 20; index < 27; index += 1) {
    const scenario = fixture.scenarios[index];
    const controlResult = control.scenarioResults[index];
    const candidateResult = candidate.scenarioResults[index];
    assert.equal(controlResult.setupStableEmotion, fixture.qualitySetup.expectedStableEmotion);
    assert.equal(candidateResult.setupStableEmotion, controlResult.setupStableEmotion);
    assert.equal(controlResult.displayedEmotion, controlResult.setupStableEmotion);
    assert.equal(candidateResult.displayedEmotion, null);
    assert.equal(candidateResult.uncertaintyReason, "LOW_INPUT_QUALITY");
    assert.equal(candidateResult.evaluatedTemporalWriteCount, 0);
    assert.equal(candidateResult.frameRows.length, scenario.frames.length);
    assert.equal(candidateResult.frameRows.every(({ appliedUncertaintyReason }) => (
      appliedUncertaintyReason === "LOW_INPUT_QUALITY"
    )), true);
    assert.equal(controlResult.frameRows.every(({ appliedUncertaintyReason }) => (
      appliedUncertaintyReason === "NONE"
    )), true);
  }
});

test("derives the retained quality-state emotion from fixture setup frames", () => {
  const fixture = JSON.parse(fs.readFileSync(
    new URL("../../fixtures/speaking-dual-routing-ab-v1.json", import.meta.url),
    "utf8",
  ));
  fixture.qualitySetup.expectedStableEmotion = "neutral";
  for (const frame of fixture.qualitySetup.frames) frame.blendshapes = { _neutral: 0.9 };
  const hooks = loadProductionHooks(new URL("../../app.js", import.meta.url));
  const control = runDualRoutingExperiment({ fixture, hooks, dualRouting: false });
  const qualityResults = control.scenarioResults.slice(20, 27);
  assert.equal(qualityResults.every(({ setupStableEmotion }) => setupStableEmotion === "neutral"), true);
  assert.equal(qualityResults.every(({ displayedEmotion }) => displayedEmotion === "neutral"), true);
});

test("routes quality inputs from fixture values instead of forcing frame validity", () => {
  const fixture = JSON.parse(fs.readFileSync(
    new URL("../../fixtures/speaking-dual-routing-ab-v1.json", import.meta.url),
    "utf8",
  ));
  const sideLeft = fixture.scenarios.find(({ id }) => id === "side-left");
  for (const frame of sideLeft.frames) {
    frame.quality = { qualityScore: 0.95, qualityFlags: [] };
    frame.yaw = 0;
  }
  const hooks = loadProductionHooks(new URL("../../app.js", import.meta.url));
  const candidate = runDualRoutingExperiment({ fixture, hooks, dualRouting: true });
  const result = candidate.scenarioResults.find(({ id }) => id === "side-left");
  assert.equal(result.frameRows.every(({ inputQualityAccepted }) => inputQualityAccepted), true);
  assert.equal(result.frameRows.every(({ appliedUncertaintyReason }) => (
    appliedUncertaintyReason !== "LOW_INPUT_QUALITY"
  )), true);
});

test("routes dual LOW_INPUT_QUALITY before any classification temporal write", () => {
  const fixture = JSON.parse(fs.readFileSync(
    new URL("../../fixtures/speaking-dual-routing-ab-v1.json", import.meta.url),
    "utf8",
  ));
  fixture.scenarios[0].frames[0].yaw = 0.35;
  const hooks = loadProductionHooks(new URL("../../app.js", import.meta.url));
  const control = runDualRoutingExperiment({ fixture, hooks, dualRouting: false });
  const candidate = runDualRoutingExperiment({ fixture, hooks, dualRouting: true });
  assert.equal(control.scenarioResults[0].frameRows[0].temporalUpdated, true);
  assert.equal(candidate.scenarioResults[0].frameRows[0].appliedUncertaintyReason, "LOW_INPUT_QUALITY");
  assert.equal(candidate.scenarioResults[0].frameRows[0].temporalUpdated, false);
  assert.equal(candidate.scenarioResults[0].evaluatedTemporalWriteCount, 5);
});

test("keeps ambiguous current output null until temporal verification resolves", () => {
  const fixture = JSON.parse(fs.readFileSync(
    new URL("../../fixtures/speaking-dual-routing-ab-v1.json", import.meta.url),
    "utf8",
  ));
  const hooks = loadProductionHooks(new URL("../../app.js", import.meta.url));
  const candidate = runDualRoutingExperiment({ fixture, hooks, dualRouting: true });
  const ambiguousRows = candidate.scenarioResults.flatMap(({ frameRows = [] }) => frameRows)
    .filter(({ appliedUncertaintyReason }) => appliedUncertaintyReason === "AMBIGUOUS_EMOTION");
  assert.equal(ambiguousRows.length > 0, true);
  assert.equal(ambiguousRows.every((row) => (
    row.verificationResolved
      ? row.displayedEmotion === row.temporalVerifiedEmotion
      : row.displayedEmotion === null && row.temporalVerifiedEmotion === null
  )), true);
});

test("uses fixture transition metadata for per-frame expected emotion", () => {
  const fixture = JSON.parse(fs.readFileSync(
    new URL("../../fixtures/speaking-dual-routing-ab-v1.json", import.meta.url),
    "utf8",
  ));
  const hooks = loadProductionHooks(new URL("../../app.js", import.meta.url));
  const run = runDualRoutingExperiment({ fixture, hooks, dualRouting: true });
  const transition = run.scenarioResults.find(({ id }) => id === "neutral-happy-transition");
  assert.equal(transition.frameRows.find(({ atMs }) => atMs === 700).expectedEmotion, "neutral");
  assert.equal(transition.frameRows.find(({ atMs }) => atMs === 800).expectedEmotion, "happy");
});

test("produces deterministic specialized 8/28 A/B evidence", () => {
  const fixture = JSON.parse(fs.readFileSync(
    new URL("../../fixtures/speaking-dual-routing-ab-v1.json", import.meta.url),
    "utf8",
  ));
  const hooks = loadProductionHooks(new URL("../../app.js", import.meta.url));
  const first = runDualRoutingAbSuite({ fixture, hooks });
  const second = runDualRoutingAbSuite({ fixture, hooks });
  assert.deepEqual(second, first);
  assert.equal(first.control.metrics.validFrameCount, 183);
  assert.equal(first.candidate.metrics.validFrameCount, 183);
  assert.equal(first.control.metrics.staleQualityEmotionCount, 21);
  assert.equal(first.candidate.metrics.staleQualityEmotionCount, 0);
  assert.equal(first.candidate.metrics.lowQualityRejectionPrecision, 1);
  assert.equal(first.candidate.metrics.validFrameFalseRejectRate, 0);
  assert.equal(first.candidate.metrics.lowInputQualityCount, 30);
  assert.equal(first.candidate.metrics.ambiguousEmotionCount, 12);
  assert.equal(first.candidate.metrics.ambiguousVerifiedAccuracy, 0);
  assert.equal(first.ambiguityComparison.frameCount, 12);
  assert.equal(
    first.ambiguityComparison.candidateVerifiedAccuracy,
    first.candidate.metrics.ambiguousVerifiedAccuracy,
  );
  assert.equal(Number.isFinite(first.ambiguityComparison.controlDisplayedAccuracy), true);
  assert.equal(
    first.recommendation.guardrails.ambiguousVerifiedAccuracyPass,
    first.ambiguityComparison.candidateVerifiedAccuracy
      >= first.ambiguityComparison.controlDisplayedAccuracy,
  );
});

test("rejects incomplete frame-level metric rows instead of shrinking denominators", () => {
  const fixture = JSON.parse(fs.readFileSync(
    new URL("../../fixtures/speaking-dual-routing-ab-v1.json", import.meta.url),
    "utf8",
  ));
  const hooks = loadProductionHooks(new URL("../../app.js", import.meta.url));
  const run = runDualRoutingExperiment({ fixture, hooks, dualRouting: true });
  delete run.scenarioResults[0].frameRows[0].denominatorEligible;
  assert.throws(
    () => computeExperimentMetrics(fixture, run.scenarioResults),
    /Invalid frame metric row for neutral/,
  );
});

test("routes and counts all 12 Face Lost/Re-acquire frames from fixture state", () => {
  const fixture = JSON.parse(fs.readFileSync(
    new URL("../../fixtures/speaking-dual-routing-ab-v1.json", import.meta.url),
    "utf8",
  ));
  const hooks = loadProductionHooks(new URL("../../app.js", import.meta.url));
  const run = runDualRoutingExperiment({ fixture, hooks, dualRouting: true });
  const transitionRows = run.scenarioResults
    .filter(({ id }) => id === "face-lost" || id === "face-reacquire")
    .flatMap(({ frameRows }) => frameRows);
  assert.equal(transitionRows.length, 12);
  assert.equal(run.metrics.totalFrameCount, 216);
  assert.equal(run.metrics.transitionFrameCount, 12);
  assert.equal(transitionRows.some(({ appliedUncertaintyReason }) => (
    appliedUncertaintyReason === "LOW_INPUT_QUALITY"
  )), true);
  assert.equal(transitionRows.every((row) => (
    row.appliedUncertaintyReason === "LOW_INPUT_QUALITY"
      ? !row.inputQualityAccepted && !row.temporalUpdated && row.displayedEmotion === null
      : row.inputQualityAccepted
  )), true);

  const allPresent = structuredClone(fixture);
  const faceLost = allPresent.scenarios.find(({ id }) => id === "face-lost");
  for (const frame of faceLost.frames) {
    frame.facePresent = true;
    frame.landmarksStable = true;
  }
  const mutated = runDualRoutingExperiment({ fixture: allPresent, hooks, dualRouting: true });
  const originalLowCount = run.scenarioResults.find(({ id }) => id === "face-lost").frameRows
    .filter(({ appliedUncertaintyReason }) => appliedUncertaintyReason === "LOW_INPUT_QUALITY").length;
  const mutatedLowCount = mutated.scenarioResults.find(({ id }) => id === "face-lost").frameRows
    .filter(({ appliedUncertaintyReason }) => appliedUncertaintyReason === "LOW_INPUT_QUALITY").length;
  assert.equal(mutatedLowCount < originalLowCount, true);
});

test("binds frame metric rows to fixture truth and rejects contradictory states", () => {
  const fixture = JSON.parse(fs.readFileSync(
    new URL("../../fixtures/speaking-dual-routing-ab-v1.json", import.meta.url),
    "utf8",
  ));
  const hooks = loadProductionHooks(new URL("../../app.js", import.meta.url));
  const run = runDualRoutingExperiment({ fixture, hooks, dualRouting: true });

  const wrongTruth = structuredClone(run.scenarioResults);
  wrongTruth[0].frameRows[0].expectedEmotion = "happy";
  assert.throws(() => computeExperimentMetrics(fixture, wrongTruth), /Invalid frame metric row for neutral/);

  const extraField = structuredClone(run.scenarioResults);
  extraField[0].frameRows[0].unreviewedMetric = 1;
  assert.throws(() => computeExperimentMetrics(fixture, extraField), /Invalid frame metric row for neutral/);

  const contradictory = structuredClone(run.scenarioResults);
  const lowRow = contradictory.find(({ id }) => id === "side-left").frameRows[0];
  lowRow.displayedEmotion = "happy";
  lowRow.temporalUpdated = true;
  assert.throws(() => computeExperimentMetrics(fixture, contradictory), /Invalid frame metric row for side-left/);

  const unresolvedWithEmotion = structuredClone(run.scenarioResults);
  const unresolvedAmbiguous = unresolvedWithEmotion
    .flatMap(({ frameRows = [] }) => frameRows)
    .find(({ appliedUncertaintyReason, verificationResolved }) => (
      appliedUncertaintyReason === "AMBIGUOUS_EMOTION" && !verificationResolved
    ));
  unresolvedAmbiguous.displayedEmotion = "happy";
  assert.throws(
    () => computeExperimentMetrics(fixture, unresolvedWithEmotion),
    /Invalid frame metric row/,
  );

  const noneClaimingVerification = structuredClone(run.scenarioResults);
  const noneRow = noneClaimingVerification
    .flatMap(({ frameRows = [] }) => frameRows)
    .find(({ appliedUncertaintyReason }) => appliedUncertaintyReason === "NONE");
  noneRow.verificationResolved = true;
  noneRow.temporalVerifiedEmotion = "neutral";
  noneRow.displayedEmotion = "neutral";
  assert.throws(
    () => computeExperimentMetrics(fixture, noneClaimingVerification),
    /Invalid frame metric row/,
  );

  const missingAllRows = structuredClone(run.scenarioResults);
  for (const result of missingAllRows) delete result.frameRows;
  assert.throws(
    () => computeExperimentMetrics(fixture, missingAllRows, { requireFrameRows: true }),
    /Frame-level metrics are required/,
  );
});

console.log(`✅ ${passed} Speaking/Dual Routing experiment tests passed.`);

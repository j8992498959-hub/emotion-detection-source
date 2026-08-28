import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateExperimentFixture } from "./contract.mjs";
import {
  compareExperimentRuns,
  computeExperimentMetrics,
  evaluateTask1Recommendation,
} from "./metrics.mjs";
import {
  applySpeakingMouthWeight,
  gateSpeakingDecision,
} from "./speaking-policy.mjs";
import { loadProductionHooks } from "./runtime-harness.mjs";

const CLASSIFICATION_CATEGORIES = new Set(["classification", "classification-transition"]);

function baseScenarioResult(scenario) {
  return {
    id: scenario.id,
    evaluationStatus: scenario.evaluationStatus,
    expectedOutcome: scenario.expectedOutcome,
    expectedEmotion: scenario.expectedEmotion,
    predictedEmotion: null,
    temporalVerifiedEmotion: null,
    uncertaintyReason: "NONE",
    scenarioStartAtMs: scenario.frames[0]?.atMs ?? 0,
    firstStableAtMs: null,
    emotionSwitchCount: 0,
    inferenceSamplesMs: scenario.frames.map(({ inferenceMs }) => inferenceMs),
    fps: scenario.fps,
    speakingFrameCount: 0,
    mouthGuardBlockedFrameCount: 0,
    temporalEntryCount: 0,
  };
}

function scorePercentages(primaryScores) {
  return Object.fromEntries(Object.entries(primaryScores).map(([key, value]) => [
    key,
    Math.round(Math.max(0, Math.min(1, Number(value) || 0)) * 100),
  ]));
}

function runClassificationScenario(hooks, scenario, { mouthWeight, speakingAware }) {
  hooks.resetDetectionStateForTest();
  hooks.setBaselineForTest(null);
  hooks.setBlendshapeBaselineForTest(null);
  const result = baseScenarioResult(scenario);
  const context = {
    blendshapeHistory: [],
    emotionHistory: [],
    stabilizer: hooks.createEmotionStabilityState(),
  };

  for (const frame of scenario.frames) {
    const accepted = hooks.evaluateCalibrationQuality({ ...frame.quality, faceCount: 1 }).accepted;
    if (!accepted) continue;
    hooks.pushBlendshapeHistory(context.blendshapeHistory, frame.blendshapes, frame.atMs, 400);
    const medianBlendshapes = hooks.medianFilterBlendshapes(
      context.blendshapeHistory,
      frame.atMs,
      400,
    ) || frame.blendshapes;
    const mouthMotion = hooks.computeMouthOnlyActivation(context.blendshapeHistory, frame.atMs, 400);
    const isSpeaking = mouthMotion.mouthMotion >= 0.1;
    if (isSpeaking) result.speakingFrameCount += 1;
    const weightedBlendshapes = applySpeakingMouthWeight(medianBlendshapes, {
      isSpeaking: speakingAware && isSpeaking,
      mouthWeight,
    });
    const expressions = hooks.blendshapesToExpressions(weightedBlendshapes);
    const rawScores = hooks.normalizeRawScores(expressions);
    const smoothedRawScores = hooks.smoothRawScores(rawScores, 1, frame.atMs);
    const rawPercentages = hooks.toRoundedPercentages(smoothedRawScores, hooks.RAW_EMOTIONS);
    const calibration = hooks.calibrateEmotion(smoothedRawScores, rawPercentages, {
      trust: 1,
      multipleFaces: false,
      isSideFace: false,
    });
    const guard = speakingAware
      ? gateSpeakingDecision({
        decision: calibration.decision,
        blendshapes: weightedBlendshapes,
        isSpeaking,
        currentDecision: context.stabilizer.currentDecision,
      })
      : hooks.applyMouthOnlyGuard(
        calibration.decision,
        mouthMotion,
        context.stabilizer.currentDecision,
      );
    if (guard.blocked) {
      result.mouthGuardBlockedFrameCount += 1;
      hooks.pruneTemporalHistory(context.emotionHistory, frame.atMs, 400);
    } else {
      hooks.pushEmotionHistory(context.emotionHistory, calibration.primaryScores, frame.atMs, 400);
    }
    const primaryScores = hooks.medianFilterScores(context.emotionHistory, frame.atMs, 400)
      || calibration.primaryScores;
    const previousStableKey = context.stabilizer.currentDecision?.key ?? null;
    const step = hooks.advanceEmotionStability(context.stabilizer, {
      candidate: guard.decision,
      scores: scorePercentages(primaryScores),
      now: frame.atMs,
      allowUpdate: !guard.blocked,
    });
    context.stabilizer = step.stabilizer;
    const stableKey = step.decision?.key ?? null;
    if (step.switched && previousStableKey !== null && stableKey !== previousStableKey) {
      result.emotionSwitchCount += 1;
    }
    if (stableKey === scenario.expectedEmotion && result.firstStableAtMs === null) {
      result.firstStableAtMs = frame.atMs;
    }
  }

  result.predictedEmotion = context.stabilizer.currentDecision?.key ?? "uncertain";
  result.temporalEntryCount = context.blendshapeHistory.length
    + context.emotionHistory.length
    + context.stabilizer.history.length;
  return result;
}

function runQualityScenario(hooks, scenario) {
  const result = baseScenarioResult(scenario);
  const blendshapeHistory = [];
  const emotionHistory = [];
  const stabilizer = hooks.createEmotionStabilityState();
  for (const frame of scenario.frames) {
    const accepted = hooks.evaluateCalibrationQuality({ ...frame.quality, faceCount: 1 }).accepted;
    if (accepted) {
      hooks.pushBlendshapeHistory(blendshapeHistory, frame.blendshapes, frame.atMs, 400);
      hooks.pushEmotionHistory(emotionHistory, { neutral: 1 }, frame.atMs, 400);
    }
  }
  result.uncertaintyReason = "LOW_INPUT_QUALITY";
  result.temporalEntryCount = blendshapeHistory.length + emotionHistory.length + stabilizer.history.length;
  return result;
}

function makeTemporalContainer(hooks) {
  return {
    blendshapeHistory: [{ atMs: -1, value: { _neutral: 1 } }],
    emotionHistory: [{ atMs: -1, value: { neutral: 1 } }],
    calibrationMouthHistory: [{ atMs: -1, value: { jawOpen: 0 } }],
    emotionStabilizer: {
      ...hooks.createEmotionStabilityState(),
      history: [{ atMs: -1, value: { key: "neutral" } }],
    },
  };
}

function historiesEmpty(container) {
  return container.blendshapeHistory.length === 0
    && container.emotionHistory.length === 0
    && container.calibrationMouthHistory.length === 0
    && container.emotionStabilizer.history.length === 0;
}

function runTransitionScenario(hooks, scenario) {
  const result = baseScenarioResult(scenario);
  let reacquire = hooks.createReacquireStabilizer();
  let temporal = makeTemporalContainer(hooks);
  let lostAtMs = null;
  result.historyClearedAfterLost = false;
  result.historyClearedAfterReacquire = false;
  result.reacquireLatencyMs = null;
  for (const frame of scenario.frames) {
    const step = hooks.advanceReacquireState(reacquire, {
      facePresent: frame.facePresent,
      landmarksStable: frame.landmarksStable,
    });
    reacquire = step.stabilizer;
    if (step.faceLostTransition) {
      lostAtMs = frame.atMs;
      hooks.clearTemporalHistories(temporal);
      result.historyClearedAfterLost = historiesEmpty(temporal);
      result.uncertaintyReason = "LOW_INPUT_QUALITY";
      if (scenario.id === "face-reacquire") temporal = makeTemporalContainer(hooks);
    }
    if (step.reacquireTransition) {
      hooks.clearTemporalHistories(temporal);
      result.historyClearedAfterReacquire = historiesEmpty(temporal);
      result.uncertaintyReason = "NONE";
    }
    if (step.allowEmotionUpdate && lostAtMs !== null && frame.atMs > lostAtMs) {
      result.reacquireLatencyMs = frame.atMs - lostAtMs;
      lostAtMs = null;
    }
  }
  result.temporalEntryCount = temporal.blendshapeHistory.length
    + temporal.emotionHistory.length
    + temporal.emotionStabilizer.history.length;
  return result;
}

export function runSpeakingExperiment({ fixture, hooks, mouthWeight, speakingAware }) {
  validateExperimentFixture(fixture);
  if (!hooks || typeof hooks !== "object") throw new Error("Production hooks are required");
  if (!Number.isFinite(mouthWeight) || mouthWeight < 0 || mouthWeight > 1) {
    throw new Error("mouthWeight must be between 0 and 1");
  }
  const snapshot = JSON.stringify(fixture);
  const scenarioResults = fixture.scenarios.map((scenario) => {
    if (CLASSIFICATION_CATEGORIES.has(scenario.category)) {
      return runClassificationScenario(hooks, scenario, { mouthWeight, speakingAware });
    }
    if (scenario.category === "quality") return runQualityScenario(hooks, scenario);
    return runTransitionScenario(hooks, scenario);
  });
  if (JSON.stringify(fixture) !== snapshot) throw new Error("Experiment fixture was mutated");
  return {
    configuration: { task: "speaking", speakingAware: Boolean(speakingAware), mouthWeight },
    scenarioResults,
    metrics: computeExperimentMetrics(fixture, scenarioResults),
  };
}

export function runSpeakingAbSuite({ fixture, hooks }) {
  const control = runSpeakingExperiment({ fixture, hooks, mouthWeight: 1, speakingAware: false });
  const candidates = [0.7, 0.4].map((mouthWeight) => {
    const run = runSpeakingExperiment({ fixture, hooks, mouthWeight, speakingAware: true });
    return {
      mouthWeight,
      run,
      comparison: compareExperimentRuns(control.metrics, run.metrics),
      recommendation: evaluateTask1Recommendation(control.metrics, run.metrics),
    };
  });
  const passing = candidates
    .filter(({ recommendation }) => recommendation.status === "MERGE_RECOMMENDED")
    .sort((left, right) => (
      right.run.metrics.macroF1 - left.run.metrics.macroF1
      || left.run.metrics.neutralSpeakingFalsePositiveCount - right.run.metrics.neutralSpeakingFalsePositiveCount
      || right.mouthWeight - left.mouthWeight
    ));
  return {
    source: "synthetic timestamped MediaPipe blendshape/quality fixture",
    taskDate: "2026-08-27",
    control,
    candidates,
    selectedMouthWeight: passing[0]?.mouthWeight ?? null,
    status: passing.length ? "MERGE_RECOMMENDED" : "NOT_RECOMMENDED_FOR_MERGE",
  };
}

function isMainModule() {
  if (!process.argv[1]) return false;
  return path.resolve(process.argv[1]).toLowerCase()
    === path.resolve(fileURLToPath(import.meta.url)).toLowerCase();
}

if (isMainModule()) {
  const taskIndex = process.argv.indexOf("--task");
  const task = taskIndex >= 0 ? process.argv[taskIndex + 1] : "";
  if (task !== "speaking") throw new Error(`Unsupported experiment task: ${task || "missing"}`);
  const fixture = JSON.parse(fs.readFileSync(
    new URL("../../fixtures/speaking-dual-routing-ab-v1.json", import.meta.url),
    "utf8",
  ));
  const hooks = loadProductionHooks(new URL("../../app.js", import.meta.url));
  console.log(`SPEAKING_AB_RESULT ${JSON.stringify(runSpeakingAbSuite({ fixture, hooks }))}`);
}

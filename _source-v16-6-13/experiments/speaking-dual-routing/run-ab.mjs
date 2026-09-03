import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { computeFixtureHash, validateExperimentFixture } from "./contract.mjs";
import {
  compareExperimentRuns,
  computeExperimentMetrics,
  evaluateTask1Recommendation,
  evaluateTask2Recommendation,
} from "./metrics.mjs";
import {
  applySpeakingMouthWeight,
  gateSpeakingDecision,
} from "./speaking-policy.mjs";
import { loadProductionHooks } from "./runtime-harness.mjs";
import { routeUncertainty } from "./uncertainty-router.mjs";

const CLASSIFICATION_CATEGORIES = new Set(["classification", "classification-transition"]);
const EMOTION_KEYS = new Set(["neutral", "happy", "angry", "sad"]);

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

function runTransitionScenario(hooks, scenario, { recordFrameRows = false, dualRouting = false } = {}) {
  const result = baseScenarioResult(scenario);
  let reacquire = hooks.createReacquireStabilizer();
  let temporal = makeTemporalContainer(hooks);
  let lostAtMs = null;
  result.historyClearedAfterLost = false;
  result.historyClearedAfterReacquire = false;
  result.reacquireLatencyMs = null;
  if (recordFrameRows) result.frameRows = [];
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
    if (recordFrameRows) {
      const inputQualityAccepted = step.allowEmotionUpdate === true;
      result.frameRows.push({
        scenarioId: scenario.id,
        atMs: frame.atMs,
        expectedEmotion: null,
        expectedOutcome: scenario.expectedOutcome,
        denominatorEligible: false,
        correctLowQuality: !inputQualityAccepted,
        inputQualityAccepted,
        appliedUncertaintyReason: dualRouting && !inputQualityAccepted
          ? "LOW_INPUT_QUALITY"
          : "NONE",
        displayedEmotion: null,
        temporalVerifiedEmotion: null,
        verificationResolved: false,
        temporalUpdated: false,
      });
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
    fixtureHash: computeFixtureHash(fixture),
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

function topEmotionScores(smoothedRawScores, primaryScores) {
  return [
    { emotion: "neutral", confidence: smoothedRawScores.neutral ?? 0 },
    ...["happy", "angry", "sad"].map((emotion) => ({
      emotion,
      confidence: primaryScores[emotion] ?? 0,
    })),
  ].sort((left, right) => right.confidence - left.confidence);
}

function updateTemporalCompetition(history, topEmotion, atMs) {
  history.push({ atMs, emotion: topEmotion });
  while (history.length && atMs - history[0].atMs > 400) history.shift();
  const matching = history.filter(({ emotion }) => emotion === topEmotion).length;
  return history.length ? matching / history.length : 1;
}

function createDualContext(hooks) {
  return {
    blendshapeHistory: [],
    emotionHistory: [],
    topEmotionHistory: [],
    stabilizer: hooks.createEmotionStabilityState(),
  };
}

function currentFrameEvidence(hooks, frame) {
  const expressions = hooks.blendshapesToExpressions(frame.blendshapes);
  const rawScores = hooks.normalizeRawScores(expressions);
  const rawPercentages = hooks.toRoundedPercentages(rawScores, hooks.RAW_EMOTIONS);
  const calibration = hooks.calibrateEmotion(rawScores, rawPercentages, {
    trust: 1,
    multipleFaces: false,
    isSideFace: false,
  });
  const [top1, top2] = topEmotionScores(rawScores, calibration.primaryScores);
  return { top1, top2 };
}

function previewTemporalConsistency(history, topEmotion, atMs) {
  const preview = history.filter(({ atMs: entryAt }) => atMs - entryAt <= 400);
  preview.push({ atMs, emotion: topEmotion });
  return preview.filter(({ emotion }) => emotion === topEmotion).length / preview.length;
}

function expectedEmotionAt(scenario, atMs) {
  if (scenario.category !== "classification-transition") return scenario.expectedEmotion;
  return atMs < scenario.transition.atMs ? scenario.transition.from : scenario.transition.to;
}

function routeDualFrame(hooks, context, frame) {
  const quality = hooks.evaluateCalibrationQuality({ ...frame.quality, faceCount: 1 });
  const { top1, top2 } = currentFrameEvidence(hooks, frame);
  const route = routeUncertainty({
    timestamp: frame.atMs,
    top1,
    top2,
    confidenceMargin: Math.max(0, Math.min(1, top1.confidence - top2.confidence)),
    faceQuality: frame.quality.qualityScore,
    qualityFlags: frame.quality.qualityFlags,
    trackingConfidence: null,
    presenceConfidence: null,
    yaw: frame.yaw,
    temporalConsistency: previewTemporalConsistency(
      context.topEmotionHistory,
      top1.emotion,
      frame.atMs,
    ),
    facePresent: true,
    frameValid: quality.accepted,
  });
  return { quality, route: { ...route, top1, top2 } };
}

function pruneBlockedContext(hooks, context, atMs) {
  hooks.pruneTemporalHistory(context.blendshapeHistory, atMs, 400);
  hooks.pruneTemporalHistory(context.emotionHistory, atMs, 400);
  context.stabilizer = hooks.advanceEmotionStability(context.stabilizer, {
    candidate: null,
    now: atMs,
    allowUpdate: false,
  }).stabilizer;
}

function advanceAcceptedDualFrame(hooks, context, frame, route, result, useAmbiguousCandidate) {
  updateTemporalCompetition(context.topEmotionHistory, route.top1.emotion, frame.atMs);
  hooks.pushBlendshapeHistory(context.blendshapeHistory, frame.blendshapes, frame.atMs, 400);
  const medianBlendshapes = hooks.medianFilterBlendshapes(
    context.blendshapeHistory,
    frame.atMs,
    400,
  ) || frame.blendshapes;
  const mouthMotion = hooks.computeMouthOnlyActivation(context.blendshapeHistory, frame.atMs, 400);
  if (mouthMotion.mouthMotion >= 0.1) result.speakingFrameCount += 1;
  const expressions = hooks.blendshapesToExpressions(medianBlendshapes);
  const rawScores = hooks.normalizeRawScores(expressions);
  const smoothedRawScores = hooks.smoothRawScores(rawScores, 1, frame.atMs);
  const rawPercentages = hooks.toRoundedPercentages(smoothedRawScores, hooks.RAW_EMOTIONS);
  const calibration = hooks.calibrateEmotion(smoothedRawScores, rawPercentages, {
    trust: 1,
    multipleFaces: false,
    isSideFace: false,
  });
  const guard = hooks.applyMouthOnlyGuard(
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
  const candidate = useAmbiguousCandidate
    ? { key: route.top1.emotion, confidence: Math.round(route.top1.confidence * 100) }
    : guard.decision;
  const previousStableKey = context.stabilizer.currentDecision?.key ?? null;
  const step = hooks.advanceEmotionStability(context.stabilizer, {
    candidate,
    scores: scorePercentages(primaryScores),
    now: frame.atMs,
    allowUpdate: !guard.blocked,
  });
  context.stabilizer = step.stabilizer;
  const stableKey = EMOTION_KEYS.has(step.decision?.key) ? step.decision.key : null;
  if (step.switched && previousStableKey !== null && stableKey !== previousStableKey) {
    result.emotionSwitchCount += 1;
  }
  return { stableKey, temporalUpdated: !guard.blocked, voteCount: step.voteCount };
}

function runDualClassificationScenario(hooks, scenario, dualRouting) {
  hooks.resetDetectionStateForTest();
  hooks.setBaselineForTest(null);
  hooks.setBlendshapeBaselineForTest(null);
  const result = {
    ...baseScenarioResult(scenario),
    displayedEmotion: null,
    diagnosticEvents: [],
  };
  const context = createDualContext(hooks);
  let sawAmbiguous = false;
  let sawLowQuality = false;
  result.frameRows = [];
  result.evaluatedTemporalWriteCount = 0;

  for (const frame of scenario.frames) {
    const { quality, route } = routeDualFrame(hooks, context, frame);
    if (dualRouting) result.diagnosticEvents.push(route.diagnostic);
    if (dualRouting && route.uncertaintyReason === "AMBIGUOUS_EMOTION") sawAmbiguous = true;
    const appliedReason = dualRouting ? route.uncertaintyReason : "NONE";
    if (dualRouting && appliedReason === "LOW_INPUT_QUALITY") {
      sawLowQuality = true;
      pruneBlockedContext(hooks, context, frame.atMs);
      result.frameRows.push({
        scenarioId: scenario.id,
        atMs: frame.atMs,
        expectedEmotion: expectedEmotionAt(scenario, frame.atMs),
        expectedOutcome: scenario.expectedOutcome,
        denominatorEligible: true,
        correctLowQuality: false,
        inputQualityAccepted: false,
        appliedUncertaintyReason: appliedReason,
        displayedEmotion: null,
        temporalVerifiedEmotion: null,
        verificationResolved: false,
        temporalUpdated: false,
      });
      continue;
    }
    if (!quality.accepted) {
      pruneBlockedContext(hooks, context, frame.atMs);
      result.frameRows.push({
        scenarioId: scenario.id,
        atMs: frame.atMs,
        expectedEmotion: expectedEmotionAt(scenario, frame.atMs),
        expectedOutcome: scenario.expectedOutcome,
        denominatorEligible: true,
        correctLowQuality: false,
        inputQualityAccepted: false,
        appliedUncertaintyReason: appliedReason,
        displayedEmotion: null,
        temporalVerifiedEmotion: null,
        verificationResolved: false,
        temporalUpdated: false,
      });
      continue;
    }
    const ambiguous = dualRouting && appliedReason === "AMBIGUOUS_EMOTION";
    const advanced = advanceAcceptedDualFrame(hooks, context, frame, route, result, ambiguous);
    if (advanced.temporalUpdated) result.evaluatedTemporalWriteCount += 1;
    const verificationResolved = ambiguous
      && advanced.stableKey === route.top1.emotion
      && advanced.voteCount >= context.stabilizer.requiredVotes;
    const displayedEmotion = ambiguous && !verificationResolved ? null : advanced.stableKey;
    const temporalVerifiedEmotion = verificationResolved ? advanced.stableKey : null;
    result.frameRows.push({
      scenarioId: scenario.id,
      atMs: frame.atMs,
      expectedEmotion: expectedEmotionAt(scenario, frame.atMs),
      expectedOutcome: scenario.expectedOutcome,
      denominatorEligible: true,
      correctLowQuality: false,
      inputQualityAccepted: true,
      appliedUncertaintyReason: appliedReason,
      displayedEmotion,
      temporalVerifiedEmotion,
      verificationResolved,
      temporalUpdated: advanced.temporalUpdated,
    });
    const stableKey = advanced.stableKey;
    if (stableKey === scenario.expectedEmotion && result.firstStableAtMs === null) {
      result.firstStableAtMs = frame.atMs;
    }
  }

  const finalRow = result.frameRows.at(-1);
  result.predictedEmotion = finalRow?.displayedEmotion ?? "uncertain";
  result.displayedEmotion = finalRow?.displayedEmotion ?? null;
  result.temporalVerifiedEmotion = finalRow?.temporalVerifiedEmotion ?? null;
  if (dualRouting && sawLowQuality) result.uncertaintyReason = "LOW_INPUT_QUALITY";
  else if (dualRouting && sawAmbiguous) result.uncertaintyReason = "AMBIGUOUS_EMOTION";
  result.temporalEntryCount = context.blendshapeHistory.length
    + context.emotionHistory.length
    + context.stabilizer.history.length;
  return result;
}

function establishQualitySetup(hooks, qualitySetup, result) {
  hooks.resetDetectionStateForTest();
  hooks.setBaselineForTest(null);
  hooks.setBlendshapeBaselineForTest(null);
  const context = createDualContext(hooks);
  for (const frame of qualitySetup.frames) {
    const { quality, route } = routeDualFrame(hooks, context, frame);
    if (!quality.accepted || route.uncertaintyReason === "LOW_INPUT_QUALITY") {
      throw new Error("Quality setup contains a rejected frame");
    }
    advanceAcceptedDualFrame(hooks, context, frame, route, result, false);
  }
  const stableEmotion = context.stabilizer.currentDecision?.key ?? null;
  if (stableEmotion !== qualitySetup.expectedStableEmotion) {
    throw new Error("Quality setup did not establish expected stable emotion");
  }
  return context;
}

function runDualQualityScenario(hooks, scenario, qualitySetup, dualRouting) {
  const result = {
    ...baseScenarioResult(scenario),
    displayedEmotion: null,
    diagnosticEvents: [],
    frameRows: [],
    evaluatedTemporalWriteCount: 0,
    setupStableEmotion: null,
  };
  const context = establishQualitySetup(hooks, qualitySetup, result);
  result.setupStableEmotion = context.stabilizer.currentDecision?.key ?? null;
  let sawLowQuality = false;
  for (const frame of scenario.frames) {
    const { quality, route } = routeDualFrame(hooks, context, frame);
    if (dualRouting) result.diagnosticEvents.push(route.diagnostic);
    const appliedReason = dualRouting ? route.uncertaintyReason : "NONE";
    let displayedEmotion = context.stabilizer.currentDecision?.key ?? null;
    let temporalVerifiedEmotion = null;
    let verificationResolved = false;
    let temporalUpdated = false;
    if (dualRouting && appliedReason === "LOW_INPUT_QUALITY") {
      sawLowQuality = true;
      displayedEmotion = null;
      pruneBlockedContext(hooks, context, frame.atMs);
    } else if (!quality.accepted) {
      pruneBlockedContext(hooks, context, frame.atMs);
    } else {
      const ambiguous = dualRouting && appliedReason === "AMBIGUOUS_EMOTION";
      const advanced = advanceAcceptedDualFrame(hooks, context, frame, route, result, ambiguous);
      temporalUpdated = advanced.temporalUpdated;
      verificationResolved = ambiguous
        && advanced.stableKey === route.top1.emotion
        && advanced.voteCount >= context.stabilizer.requiredVotes;
      displayedEmotion = ambiguous && !verificationResolved ? null : advanced.stableKey;
      temporalVerifiedEmotion = verificationResolved ? advanced.stableKey : null;
      if (temporalUpdated) result.evaluatedTemporalWriteCount += 1;
    }
    result.frameRows.push({
      scenarioId: scenario.id,
      atMs: frame.atMs,
      expectedEmotion: null,
      expectedOutcome: scenario.expectedOutcome,
      denominatorEligible: false,
      correctLowQuality: true,
      inputQualityAccepted: quality.accepted,
      appliedUncertaintyReason: appliedReason,
      displayedEmotion: EMOTION_KEYS.has(displayedEmotion) ? displayedEmotion : null,
      temporalVerifiedEmotion,
      verificationResolved,
      temporalUpdated,
    });
  }
  const finalRow = result.frameRows.at(-1);
  result.displayedEmotion = finalRow?.displayedEmotion ?? null;
  result.uncertaintyReason = sawLowQuality ? "LOW_INPUT_QUALITY" : "NONE";
  result.temporalEntryCount = context.blendshapeHistory.length
    + context.emotionHistory.length
    + context.stabilizer.history.length;
  return result;
}

function runDualTransitionScenario(hooks, scenario, dualRouting) {
  const result = runTransitionScenario(hooks, scenario, { recordFrameRows: true, dualRouting });
  result.displayedEmotion = null;
  result.diagnosticEvents = [];
  if (!dualRouting) {
    result.uncertaintyReason = "NONE";
  } else if (result.frameRows.some(({ appliedUncertaintyReason }) => (
    appliedUncertaintyReason === "LOW_INPUT_QUALITY"
  ))) {
    result.uncertaintyReason = "LOW_INPUT_QUALITY";
  }
  return result;
}

export function runDualRoutingExperiment({ fixture, hooks, dualRouting }) {
  validateExperimentFixture(fixture);
  if (!hooks || typeof hooks !== "object") throw new Error("Production hooks are required");
  const snapshot = JSON.stringify(fixture);
  const scenarioResults = fixture.scenarios.map((scenario) => {
    if (CLASSIFICATION_CATEGORIES.has(scenario.category)) {
      return runDualClassificationScenario(hooks, scenario, Boolean(dualRouting));
    }
    if (scenario.category === "quality") {
      return runDualQualityScenario(hooks, scenario, fixture.qualitySetup, Boolean(dualRouting));
    }
    return runDualTransitionScenario(hooks, scenario, Boolean(dualRouting));
  });
  if (JSON.stringify(fixture) !== snapshot) throw new Error("Experiment fixture was mutated");
  return {
    fixtureHash: computeFixtureHash(fixture),
    configuration: {
      task: "dual-routing",
      dualRouting: Boolean(dualRouting),
      mouthWeight: 1,
      speakingAware: false,
      qualitySeedEmotion: "happy",
    },
    scenarioResults,
    metrics: computeExperimentMetrics(fixture, scenarioResults, { requireFrameRows: true }),
  };
}

function frameKey(scenarioId, atMs) {
  return `${scenarioId}\u0000${atMs}`;
}

function compareAmbiguousFrames(control, candidate) {
  const ambiguousRows = candidate.scenarioResults.flatMap(({ id, frameRows = [] }) => (
    frameRows
      .filter(({ appliedUncertaintyReason }) => appliedUncertaintyReason === "AMBIGUOUS_EMOTION")
      .map((row) => ({ ...row, scenarioId: id }))
  ));
  if (!ambiguousRows.length) {
    return {
      frameCount: 0,
      controlDisplayedAccuracy: null,
      candidateVerifiedAccuracy: null,
    };
  }
  const ambiguousKeys = new Set(ambiguousRows.map(({ scenarioId, atMs }) => frameKey(scenarioId, atMs)));
  const controlRows = control.scenarioResults.flatMap(({ id, frameRows = [] }) => (
    frameRows.filter(({ atMs }) => ambiguousKeys.has(frameKey(id, atMs)))
  ));
  if (controlRows.length !== ambiguousRows.length) {
    throw new Error("Control and candidate ambiguous frame cohorts differ");
  }
  const accuracy = (rows, predictionKey) => (
    rows.filter((row) => row[predictionKey] === row.expectedEmotion).length / rows.length
  );
  return {
    frameCount: ambiguousRows.length,
    controlDisplayedAccuracy: accuracy(controlRows, "displayedEmotion"),
    candidateVerifiedAccuracy: accuracy(ambiguousRows, "temporalVerifiedEmotion"),
  };
}

export function runDualRoutingAbSuite({ fixture, hooks }) {
  const control = runDualRoutingExperiment({ fixture, hooks, dualRouting: false });
  const candidate = runDualRoutingExperiment({ fixture, hooks, dualRouting: true });
  const ambiguityComparison = compareAmbiguousFrames(control, candidate);
  const controlRecommendationMetrics = {
    ...control.metrics,
    ambiguousVerifiedAccuracy: ambiguityComparison.controlDisplayedAccuracy,
  };
  const candidateRecommendationMetrics = {
    ...candidate.metrics,
    ambiguousVerifiedAccuracy: ambiguityComparison.candidateVerifiedAccuracy,
  };
  return {
    source: "synthetic timestamped MediaPipe blendshape/quality fixture",
    taskDate: "2026-08-28",
    control,
    candidate,
    ambiguityComparison,
    comparison: compareExperimentRuns(control.metrics, candidate.metrics),
    recommendation: evaluateTask2Recommendation(controlRecommendationMetrics, candidateRecommendationMetrics),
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
  if (!["speaking", "dual-routing"].includes(task)) {
    throw new Error(`Unsupported experiment task: ${task || "missing"}`);
  }
  const fixture = JSON.parse(fs.readFileSync(
    new URL("../../fixtures/speaking-dual-routing-ab-v1.json", import.meta.url),
    "utf8",
  ));
  const hooks = loadProductionHooks(new URL("../../app.js", import.meta.url));
  if (task === "speaking") {
    console.log(`SPEAKING_AB_RESULT ${JSON.stringify(runSpeakingAbSuite({ fixture, hooks }))}`);
  } else {
    console.log(`DUAL_ROUTING_AB_RESULT ${JSON.stringify(runDualRoutingAbSuite({ fixture, hooks }))}`);
  }
}

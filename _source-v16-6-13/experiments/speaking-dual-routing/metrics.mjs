import {
  computeFixtureHash,
  EXPERIMENT_EMOTION_CLASSES,
  EXPERIMENT_SCENARIO_IDS,
  validateExperimentFixture,
} from "./contract.mjs";

const UNCERTAINTY_REASONS = new Set(["NONE", "AMBIGUOUS_EMOTION", "LOW_INPUT_QUALITY"]);
const CLASSIFICATION_CATEGORIES = new Set(["classification", "classification-transition"]);
const FRAME_ROW_KEYS = new Set([
  "scenarioId", "atMs", "expectedEmotion", "expectedOutcome", "denominatorEligible",
  "correctLowQuality", "inputQualityAccepted", "appliedUncertaintyReason", "displayedEmotion",
  "temporalVerifiedEmotion", "verificationResolved", "temporalUpdated",
]);
const FORBIDDEN_RESULT_KEY_PARTS = [
  "media", "image", "photo", "audio", "video", "pixel", "canvas", "blob", "base64",
  "snapshot", "microphone", "recording", "landmark", "coordinate",
];
const NEUTRAL_SPEAKING_IDS = new Set([
  "neutral-speaking",
  "rapid-speaking",
  "slow-speaking",
  "loud-speaking",
  "quiet-speaking",
  "mouth-shape-no-voice",
]);
const SPEAKING_IDS = Object.freeze({
  happy: ["happy-speaking", "smile-speaking"],
  angry: ["angry-speaking"],
  sad: ["sad-speaking", "frown-speaking"],
});
const SILENT_IDS = Object.freeze({
  neutral: ["neutral"],
  happy: ["happy"],
  angry: ["angry"],
  sad: ["sad"],
});

const round = (value) => (
  Number.isFinite(value) ? Math.round(value * 1_000_000) / 1_000_000 : null
);

function mean(values) {
  const finite = values.map(Number).filter(Number.isFinite);
  return finite.length ? round(finite.reduce((sum, value) => sum + value, 0) / finite.length) : null;
}

function percentile(values, percentileValue) {
  const sorted = values.map(Number).filter(Number.isFinite).sort((left, right) => left - right);
  if (!sorted.length) return null;
  const index = (sorted.length - 1) * percentileValue;
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  return round(sorted[lower] + (sorted[upper] - sorted[lower]) * (index - lower));
}

function emptyConfusionMatrix() {
  return Object.fromEntries(EXPERIMENT_EMOTION_CLASSES.map((expected) => [
    expected,
    Object.fromEntries(EXPERIMENT_EMOTION_CLASSES.map((predicted) => [predicted, 0])),
  ]));
}

function expectedEmotionAt(scenario, atMs) {
  if (scenario.category !== "classification-transition") return scenario.expectedEmotion;
  return atMs < scenario.transition.atMs ? scenario.transition.from : scenario.transition.to;
}

function validateResultPayload(value, path = "results") {
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw new Error(`All result numbers must be finite (${path})`);
  }
  if (Array.isArray(value)) {
    value.forEach((child, index) => validateResultPayload(child, `${path}[${index}]`));
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    const normalized = key.toLowerCase();
    if (["x", "y", "z"].includes(normalized)
      || FORBIDDEN_RESULT_KEY_PARTS.some((part) => normalized.includes(part))) {
      throw new Error(`Forbidden result payload key: ${key}`);
    }
    validateResultPayload(child, `${path}.${key}`);
  }
}

function validateResultContract(fixture, results, { requireFrameRows = false } = {}) {
  if (!Array.isArray(results)) throw new Error("Experiment results must be an array");
  validateResultPayload(results);
  const ids = results.map((result) => result?.id);
  if (JSON.stringify(ids) !== JSON.stringify(EXPERIMENT_SCENARIO_IDS)) {
    throw new Error("Experiment result order mismatch");
  }
  const frameMode = results.some((result) => Array.isArray(result?.frameRows));
  if (requireFrameRows && !frameMode) {
    throw new Error("Frame-level metrics are required");
  }
  for (let index = 0; index < fixture.scenarios.length; index += 1) {
    const scenario = fixture.scenarios[index];
    const result = results[index];
    if (result.evaluationStatus !== scenario.evaluationStatus
      || result.expectedOutcome !== scenario.expectedOutcome
      || result.expectedEmotion !== scenario.expectedEmotion) {
      throw new Error(`Experiment result contract mismatch for ${scenario.id}`);
    }
    if (result.predictedEmotion !== null
      && result.predictedEmotion !== "uncertain"
      && !EXPERIMENT_EMOTION_CLASSES.includes(result.predictedEmotion)) {
      throw new Error(`Invalid predicted emotion for ${scenario.id}`);
    }
    if (!CLASSIFICATION_CATEGORIES.has(scenario.category) && result.predictedEmotion !== null) {
      throw new Error(`Non-classification prediction must be null for ${scenario.id}`);
    }
    if (result.temporalVerifiedEmotion !== null
      && !EXPERIMENT_EMOTION_CLASSES.includes(result.temporalVerifiedEmotion)) {
      throw new Error(`Invalid temporal verification for ${scenario.id}`);
    }
    if (Object.hasOwn(result, "displayedEmotion")
      && result.displayedEmotion !== null
      && !EXPERIMENT_EMOTION_CLASSES.includes(result.displayedEmotion)) {
      throw new Error(`Invalid displayed emotion for ${scenario.id}`);
    }
    if (!UNCERTAINTY_REASONS.has(result.uncertaintyReason)
      || !Number.isFinite(result.scenarioStartAtMs)
      || (result.firstStableAtMs !== null && !Number.isFinite(result.firstStableAtMs))
      || !Number.isInteger(result.emotionSwitchCount) || result.emotionSwitchCount < 0
      || !Array.isArray(result.inferenceSamplesMs)
      || result.inferenceSamplesMs.some((value) => !Number.isFinite(value) || value < 0)
      || !Number.isFinite(result.fps) || result.fps <= 0) {
      throw new Error(`Incomplete experiment result for ${scenario.id}`);
    }
    const expectsFrameRows = CLASSIFICATION_CATEGORIES.has(scenario.category)
      || scenario.category === "quality"
      || scenario.category === "transition";
    if (frameMode && expectsFrameRows) {
      if (!Array.isArray(result.frameRows) || result.frameRows.length !== scenario.frames.length) {
        throw new Error(`Invalid frame metric row count for ${scenario.id}`);
      }
      for (let frameIndex = 0; frameIndex < result.frameRows.length; frameIndex += 1) {
        const row = result.frameRows[frameIndex];
        const expectedEligible = CLASSIFICATION_CATEGORIES.has(scenario.category);
        const expectedCorrectLowQuality = scenario.category === "quality"
          || (scenario.category === "transition" && row?.inputQualityAccepted === false);
        const validEmotion = (value) => value === null || EXPERIMENT_EMOTION_CLASSES.includes(value);
        const rowKeys = row && typeof row === "object" ? Object.keys(row) : [];
        const hasExactKeys = rowKeys.length === FRAME_ROW_KEYS.size
          && rowKeys.every((key) => FRAME_ROW_KEYS.has(key));
        const lowStateValid = row?.appliedUncertaintyReason !== "LOW_INPUT_QUALITY"
          || (row.inputQualityAccepted === false
            && row.displayedEmotion === null
            && row.temporalVerifiedEmotion === null
            && row.verificationResolved === false
            && row.temporalUpdated === false);
        const verificationStateValid = row?.appliedUncertaintyReason === "AMBIGUOUS_EMOTION"
          ? row.inputQualityAccepted === true
            && row.temporalUpdated === true
            && (row.verificationResolved === true
              ? EXPERIMENT_EMOTION_CLASSES.includes(row.temporalVerifiedEmotion)
                && row.displayedEmotion === row.temporalVerifiedEmotion
              : row.displayedEmotion === null && row.temporalVerifiedEmotion === null)
          : row?.verificationResolved === false && row?.temporalVerifiedEmotion === null;
        if (!row || typeof row !== "object"
          || !hasExactKeys
          || row.scenarioId !== scenario.id
          || row.atMs !== scenario.frames[frameIndex].atMs
          || row.expectedEmotion !== expectedEmotionAt(scenario, row.atMs)
          || row.expectedOutcome !== scenario.expectedOutcome
          || row.denominatorEligible !== expectedEligible
          || row.correctLowQuality !== expectedCorrectLowQuality
          || typeof row.inputQualityAccepted !== "boolean"
          || !UNCERTAINTY_REASONS.has(row.appliedUncertaintyReason)
          || !validEmotion(row.displayedEmotion)
          || !validEmotion(row.temporalVerifiedEmotion)
          || typeof row.verificationResolved !== "boolean"
          || typeof row.temporalUpdated !== "boolean"
          || !lowStateValid
          || !verificationStateValid
          || (expectedEligible && !EXPERIMENT_EMOTION_CLASSES.includes(row.expectedEmotion))
          || (!expectedEligible && row.expectedEmotion !== null)) {
          throw new Error(`Invalid frame metric row for ${scenario.id}`);
        }
      }
    }
  }
}

function recallForIds(paired, ids, emotion) {
  const selected = paired.filter(({ scenario }) => ids.includes(scenario.id));
  if (!selected.length) return null;
  return round(selected.filter(({ result }) => result.predictedEmotion === emotion).length / selected.length);
}

export function computeExperimentMetrics(fixture, results, options = {}) {
  validateExperimentFixture(fixture);
  validateResultContract(fixture, results, options);
  const paired = fixture.scenarios.map((scenario, index) => ({ scenario, result: results[index] }));
  const classification = paired.filter(({ scenario }) => CLASSIFICATION_CATEGORIES.has(scenario.category));
  const frameRows = paired.flatMap(({ scenario, result }) => (
    Array.isArray(result.frameRows)
      ? result.frameRows.map((row) => ({ scenario, result, row }))
      : []
  ));
  const frameMode = frameRows.length > 0;
  const classificationRecords = frameMode
    ? frameRows
      .filter(({ row }) => row.denominatorEligible === true)
      .map(({ scenario, result, row }) => ({
        scenario: {
          ...scenario,
          id: row.scenarioId || scenario.id,
          expectedEmotion: row.expectedEmotion,
        },
        result: {
          ...result,
          predictedEmotion: row.displayedEmotion || "uncertain",
          temporalVerifiedEmotion: row.temporalVerifiedEmotion,
        },
      }))
    : classification;
  const confusionMatrix = emptyConfusionMatrix();
  let classifiedCount = 0;
  let uncertainCount = 0;
  let classificationFalseEmotionCount = 0;
  let falseNegativeCount = 0;

  for (const { scenario, result } of classificationRecords) {
    if (EXPERIMENT_EMOTION_CLASSES.includes(result.predictedEmotion)) {
      classifiedCount += 1;
      confusionMatrix[scenario.expectedEmotion][result.predictedEmotion] += 1;
      if (result.predictedEmotion !== scenario.expectedEmotion) {
        classificationFalseEmotionCount += 1;
        falseNegativeCount += 1;
      }
    } else {
      if (result.predictedEmotion === "uncertain") uncertainCount += 1;
      falseNegativeCount += 1;
    }
  }

  const perClass = {};
  for (const emotion of EXPERIMENT_EMOTION_CLASSES) {
    const tp = confusionMatrix[emotion][emotion];
    const fp = EXPERIMENT_EMOTION_CLASSES
      .filter((expected) => expected !== emotion)
      .reduce((sum, expected) => sum + confusionMatrix[expected][emotion], 0);
    const fn = classificationRecords.filter(({ scenario, result }) => (
      scenario.expectedEmotion === emotion && result.predictedEmotion !== emotion
    )).length;
    const precision = tp + fp > 0 ? round(tp / (tp + fp)) : null;
    const recall = tp + fn > 0 ? round(tp / (tp + fn)) : null;
    const f1Denominator = 2 * tp + fp + fn;
    const f1 = f1Denominator > 0 ? round((2 * tp) / f1Denominator) : null;
    perClass[emotion] = { tp, fp, fn, precision, recall, f1 };
  }

  const decisionLatencies = classification
    .filter(({ scenario, result }) => (
      result.predictedEmotion === scenario.expectedEmotion && Number.isFinite(result.firstStableAtMs)
    ))
    .map(({ result }) => result.firstStableAtMs - result.scenarioStartAtMs);
  const inferenceSamples = paired.flatMap(({ result }) => result.inferenceSamplesMs);
  const ambiguous = frameMode
    ? frameRows.filter(({ row }) => row.appliedUncertaintyReason === "AMBIGUOUS_EMOTION")
    : paired.filter(({ result }) => result.uncertaintyReason === "AMBIGUOUS_EMOTION");
  const ambiguousVerified = ambiguous.filter(({ result, row }) => (
    EXPERIMENT_EMOTION_CLASSES.includes(frameMode ? row.temporalVerifiedEmotion : result.temporalVerifiedEmotion)
  ));
  const lowQuality = frameMode
    ? frameRows.filter(({ row }) => row.appliedUncertaintyReason === "LOW_INPUT_QUALITY")
    : paired.filter(({ result }) => result.uncertaintyReason === "LOW_INPUT_QUALITY");
  const lowQualityCorrect = lowQuality.filter(({ scenario, row }) => (
    frameMode ? row.correctLowQuality === true : !CLASSIFICATION_CATEGORIES.has(scenario.category)
  ));
  const lowQualityFalse = lowQuality.filter(({ scenario, row }) => (
    frameMode ? row.denominatorEligible === true : CLASSIFICATION_CATEGORIES.has(scenario.category)
  ));
  const staleQualityEmotionCount = frameMode
    ? frameRows.filter(({ scenario, row }) => (
      scenario.category === "quality" && EXPERIMENT_EMOTION_CLASSES.includes(row.displayedEmotion)
    )).length
    : paired.filter(({ scenario, result }) => (
      scenario.category === "quality" && EXPERIMENT_EMOTION_CLASSES.includes(result.displayedEmotion)
    )).length;
  const falseEmotionCount = classificationFalseEmotionCount + staleQualityEmotionCount;
  const validFrameCount = frameMode ? classificationRecords.length : classification.length;

  return {
    benchmarkId: fixture.benchmarkId,
    schemaVersion: fixture.schemaVersion,
    fixtureHash: computeFixtureHash(fixture),
    scenarioIds: fixture.scenarios.map(({ id }) => id),
    expectedLabels: fixture.scenarios.map(({ expectedLabel }) => expectedLabel),
    expectedEmotions: fixture.scenarios.map(({ expectedEmotion }) => expectedEmotion),
    expectedOutcomes: fixture.scenarios.map(({ expectedOutcome }) => expectedOutcome),
    evaluationStatuses: fixture.scenarios.map(({ evaluationStatus }) => evaluationStatus),
    classificationEligibleCount: classification.length,
    classificationEligibleFrameCount: frameMode ? classificationRecords.length : null,
    totalFrameCount: frameMode ? frameRows.length : null,
    transitionFrameCount: frameMode
      ? frameRows.filter(({ scenario }) => scenario.category === "transition").length
      : null,
    proxyScenarioCount: fixture.scenarios.filter(({ evaluationStatus }) => evaluationStatus === "FACE_MOTION_PROXY_ONLY").length,
    validFrameCount,
    validFrameCoverage: validFrameCount ? round(classifiedCount / validFrameCount) : null,
    uncertainRate: validFrameCount ? round(uncertainCount / validFrameCount) : null,
    confusionMatrix,
    perClass,
    macroF1: mean(EXPERIMENT_EMOTION_CLASSES.map((emotion) => perClass[emotion].f1)),
    classificationFalseEmotionCount,
    staleQualityEmotionCount,
    falseEmotionCount,
    falseEmotionRate: frameMode
      ? (frameRows.length ? round(falseEmotionCount / frameRows.length) : null)
      : (paired.length ? round(falseEmotionCount / paired.length) : null),
    falseNegativeCount,
    emotionSwitchCount: paired.reduce((sum, { result }) => sum + result.emotionSwitchCount, 0),
    decisionLatencyMeanMs: mean(decisionLatencies),
    decisionLatencyP95Ms: percentile(decisionLatencies, 0.95),
    inferenceMeanMs: mean(inferenceSamples),
    inferenceP95Ms: percentile(inferenceSamples, 0.95),
    fpsMean: mean(paired.map(({ result }) => result.fps)),
    neutralSpeakingFalsePositiveCount: classificationRecords.filter(({ scenario, result }) => (
      NEUTRAL_SPEAKING_IDS.has(scenario.id)
      && EXPERIMENT_EMOTION_CLASSES.includes(result.predictedEmotion)
      && result.predictedEmotion !== "neutral"
    )).length,
    speakingRecall: Object.fromEntries(Object.entries(SPEAKING_IDS).map(([emotion, ids]) => [
      emotion,
      recallForIds(classificationRecords, ids, emotion),
    ])),
    silentRecall: Object.fromEntries(Object.entries(SILENT_IDS).map(([emotion, ids]) => [
      emotion,
      recallForIds(classificationRecords, ids, emotion),
    ])),
    ambiguousEmotionCount: ambiguous.length,
    lowInputQualityCount: lowQuality.length,
    ambiguousVerifiedAccuracy: ambiguous.length
      ? round(ambiguousVerified.filter(({ scenario, result, row }) => (
        (frameMode ? row.temporalVerifiedEmotion : result.temporalVerifiedEmotion)
          === (frameMode ? row.expectedEmotion : scenario.expectedEmotion)
      )).length / ambiguous.length)
      : null,
    lowQualityRejectCount: lowQuality.length,
    lowQualityCorrectRejectCount: lowQualityCorrect.length,
    lowQualityRejectionPrecision: lowQuality.length ? round(lowQualityCorrect.length / lowQuality.length) : null,
    validLowQualityFalseRejectCount: lowQualityFalse.length,
    validFrameFalseRejectRate: validFrameCount ? round(lowQualityFalse.length / validFrameCount) : null,
  };
}

function compatibleContract(run) {
  return JSON.stringify({
    benchmarkId: run?.benchmarkId,
    schemaVersion: run?.schemaVersion,
    fixtureHash: run?.fixtureHash,
    scenarioIds: run?.scenarioIds,
    expectedLabels: run?.expectedLabels,
    expectedEmotions: run?.expectedEmotions,
    expectedOutcomes: run?.expectedOutcomes,
    evaluationStatuses: run?.evaluationStatuses,
  });
}

const delta = (control, experiment) => (
  Number.isFinite(control) && Number.isFinite(experiment) ? round(experiment - control) : null
);

export function compareExperimentRuns(control, experiment) {
  if (compatibleContract(control) !== compatibleContract(experiment)) {
    throw new Error("Incompatible experiment runs");
  }
  return {
    delta: {
      macroF1: delta(control.macroF1, experiment.macroF1),
      falseEmotionCount: delta(control.falseEmotionCount, experiment.falseEmotionCount),
      falseNegativeCount: delta(control.falseNegativeCount, experiment.falseNegativeCount),
      emotionSwitchCount: delta(control.emotionSwitchCount, experiment.emotionSwitchCount),
      uncertainRate: delta(control.uncertainRate, experiment.uncertainRate),
      validFrameCoverage: delta(control.validFrameCoverage, experiment.validFrameCoverage),
      decisionLatencyMeanMs: delta(control.decisionLatencyMeanMs, experiment.decisionLatencyMeanMs),
      decisionLatencyP95Ms: delta(control.decisionLatencyP95Ms, experiment.decisionLatencyP95Ms),
      inferenceMeanMs: delta(control.inferenceMeanMs, experiment.inferenceMeanMs),
      inferenceP95Ms: delta(control.inferenceP95Ms, experiment.inferenceP95Ms),
      fpsMean: delta(control.fpsMean, experiment.fpsMean),
    },
  };
}

function relativeReduction(before, after) {
  return Number.isFinite(before) && before > 0 && Number.isFinite(after)
    ? round((before - after) / before)
    : null;
}

function allFiniteRecordValues(record) {
  return record && Object.values(record).every(Number.isFinite);
}

export function evaluateTask1Recommendation(control, candidate) {
  const reduction = relativeReduction(
    control?.neutralSpeakingFalsePositiveCount,
    candidate?.neutralSpeakingFalsePositiveCount,
  );
  const speakingRecallPass = allFiniteRecordValues(control?.speakingRecall)
    && allFiniteRecordValues(candidate?.speakingRecall)
    && Object.keys(control.speakingRecall).every((emotion) => (
      control.speakingRecall[emotion] - candidate.speakingRecall[emotion] <= 0.05 + Number.EPSILON
    ));
  const silentRecallPass = allFiniteRecordValues(control?.silentRecall)
    && allFiniteRecordValues(candidate?.silentRecall)
    && Object.keys(control.silentRecall).every((emotion) => (
      candidate.silentRecall[emotion] >= control.silentRecall[emotion]
    ));
  const guardrails = {
    neutralSpeakingFalsePositiveReductionPass: Number.isFinite(reduction) && reduction >= 0.3,
    speakingRecallPass,
    silentRecallPass,
    macroF1Pass: Number.isFinite(control?.macroF1) && candidate?.macroF1 >= control.macroF1,
    validFrameCoveragePass: Number.isFinite(control?.validFrameCoverage)
      && control.validFrameCoverage - candidate?.validFrameCoverage <= 0.05 + Number.EPSILON,
    uncertainRatePass: Number.isFinite(control?.uncertainRate)
      && candidate?.uncertainRate - control.uncertainRate <= 0.05 + Number.EPSILON,
  };
  return {
    neutralSpeakingFalsePositiveReduction: reduction,
    guardrails,
    status: Object.values(guardrails).every(Boolean)
      ? "MERGE_RECOMMENDED"
      : "NOT_RECOMMENDED_FOR_MERGE",
  };
}

export function evaluateTask2Recommendation(control, candidate) {
  const falseEmotionReduction = relativeReduction(control?.falseEmotionCount, candidate?.falseEmotionCount);
  const rejectionPrecision = candidate?.lowQualityRejectCount > 0
    ? round(candidate.lowQualityCorrectRejectCount / candidate.lowQualityRejectCount)
    : null;
  const falseRejectRate = candidate?.validFrameCount > 0
    ? round(candidate.validLowQualityFalseRejectCount / candidate.validFrameCount)
    : null;
  const guardrails = {
    falseEmotionReductionPass: Number.isFinite(falseEmotionReduction) && falseEmotionReduction >= 0.2,
    lowQualityRejectionPrecisionPass: Number.isFinite(rejectionPrecision) && rejectionPrecision >= 0.95,
    validFrameFalseRejectRatePass: Number.isFinite(falseRejectRate) && falseRejectRate <= 0.02,
    validFrameCoveragePass: Number.isFinite(control?.validFrameCoverage)
      && control.validFrameCoverage - candidate?.validFrameCoverage <= 0.05 + Number.EPSILON,
    macroF1Pass: Number.isFinite(control?.macroF1) && candidate?.macroF1 >= control.macroF1,
    ambiguousVerifiedAccuracyPass: Number.isFinite(control?.ambiguousVerifiedAccuracy)
      && Number.isFinite(candidate?.ambiguousVerifiedAccuracy)
      && candidate.ambiguousVerifiedAccuracy >= control.ambiguousVerifiedAccuracy,
  };
  return {
    falseEmotionReduction,
    lowQualityRejectionPrecision: rejectionPrecision,
    validFrameFalseRejectRate: falseRejectRate,
    guardrails,
    status: Object.values(guardrails).every(Boolean)
      ? "MERGE_RECOMMENDED"
      : "NOT_RECOMMENDED_FOR_MERGE",
  };
}

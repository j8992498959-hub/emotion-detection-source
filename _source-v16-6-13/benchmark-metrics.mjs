export const EMOTION_CLASSES = Object.freeze(["neutral", "happy", "angry", "sad"]);

export const REQUIRED_SCENARIO_IDS = Object.freeze([
  "neutral", "happy", "angry", "sad", "neutral-speaking", "happy-speaking",
  "angry-speaking", "sad-speaking", "subtle-smile", "slow-smile", "rapid-smile",
  "mouth-movement-only", "brow-movement-only", "blink", "side-left", "side-right",
  "slight-side-movement", "low-light", "backlight", "blur-camera-movement",
  "mouth-occlusion", "eye-occlusion", "face-lost", "face-reacquire",
  "background-noise", "face-voice-conflict",
]);

const VALID_CATEGORIES = new Set(["classification", "quality", "transition", "voice-dependent"]);
const VALID_OUTCOMES = new Set(["emotion", "uncertain", "quality-blocked", "face-lost", "reacquired", "not-evaluated"]);
const VALID_STATUSES = new Set(["EVALUATED", "NOT_EVALUATED_VOICE_PIPELINE"]);
const VOICE_IDS = new Set(["background-noise", "face-voice-conflict"]);
const FORBIDDEN_KEY_TOKEN = /^(media|images?|photos?|audio|video|pixels?|canvas|blob|base64|snapshots?|microphone|recordings?|coordinates?)$/;

function isForbiddenPayloadKey(key) {
  const raw = String(key);
  const normalized = raw.toLowerCase();
  if (["x", "y", "z"].includes(normalized)) return true;
  if (normalized === "landmarksstable") return false;
  const tokens = raw
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((token) => token.toLowerCase());
  return tokens.some((token) => /^landmarks?$/.test(token) || FORBIDDEN_KEY_TOKEN.test(token));
}

function validatePayload(value, path = "fixture") {
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw new Error(`All numeric inputs must be finite (${path})`);
  }
  if (Array.isArray(value)) {
    value.forEach((child, index) => validatePayload(child, `${path}[${index}]`));
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (isForbiddenPayloadKey(key)) throw new Error(`Forbidden payload key: ${key}`);
    validatePayload(child, `${path}.${key}`);
  }
}

function validateFrameTimestamps(scenario) {
  if (!Array.isArray(scenario.frames)) throw new Error(`Scenario ${scenario.id} frames must be an array`);
  let previous = -Infinity;
  for (const frame of scenario.frames) {
    if (!Number.isFinite(frame?.atMs) || frame.atMs <= previous) {
      throw new Error(`Scenario ${scenario.id} timestamps must be strictly increasing`);
    }
    previous = frame.atMs;
  }
}

function validateFrameSchema(scenario) {
  if (scenario.category === "voice-dependent") return;
  for (const frame of scenario.frames) {
    if (!Number.isFinite(frame.inferenceMs)) throw new Error(`Invalid frame schema for ${scenario.id}`);
    if (scenario.category === "transition") {
      const allowedTransitionKeys = new Set(["atMs", "facePresent", "landmarksStable", "inferenceMs"]);
      if (typeof frame.facePresent !== "boolean"
        || (frame.landmarksStable != null && typeof frame.landmarksStable !== "boolean")
        || Object.keys(frame).some((key) => !allowedTransitionKeys.has(key))) {
        throw new Error(`Invalid transition frame schema for ${scenario.id}`);
      }
      continue;
    }
    const allowedFrameKeys = new Set(["atMs", "blendshapes", "quality", "inferenceMs"]);
    const allowedQualityKeys = new Set(["qualityScore", "qualityFlags"]);
    if (!frame.blendshapes || typeof frame.blendshapes !== "object" || Array.isArray(frame.blendshapes)
      || !frame.quality || typeof frame.quality !== "object" || Array.isArray(frame.quality)
      || !Number.isFinite(frame.quality.qualityScore) || !Array.isArray(frame.quality.qualityFlags)
      || Object.keys(frame).some((key) => !allowedFrameKeys.has(key))
      || Object.keys(frame.quality).some((key) => !allowedQualityKeys.has(key))) {
      throw new Error(`Invalid classification/quality frame schema for ${scenario.id}`);
    }
  }
}

export function validateBenchmarkFixture(fixture) {
  if (!fixture || typeof fixture !== "object") throw new Error("Benchmark fixture must be an object");
  if (fixture.schemaVersion !== 1 || fixture.benchmarkId !== "emotion-unified-regression-v1") {
    throw new Error("Unsupported benchmark identity");
  }
  if (JSON.stringify(fixture.classes) !== JSON.stringify(EMOTION_CLASSES)) {
    throw new Error("Benchmark classes mismatch");
  }
  validatePayload(fixture);
  const ids = Array.isArray(fixture.scenarios) ? fixture.scenarios.map((scenario) => scenario?.id) : [];
  if (JSON.stringify(ids) !== JSON.stringify(REQUIRED_SCENARIO_IDS)) {
    throw new Error("Scenario order mismatch");
  }
  for (const scenario of fixture.scenarios) {
    if (!VALID_CATEGORIES.has(scenario.category)) throw new Error(`Unknown category for ${scenario.id}`);
    if (!VALID_OUTCOMES.has(scenario.expectedOutcome)) throw new Error(`Unknown expectedOutcome for ${scenario.id}`);
    if (!VALID_STATUSES.has(scenario.evaluationStatus)) throw new Error(`Unknown evaluationStatus for ${scenario.id}`);
    validateFrameTimestamps(scenario);
    validateFrameSchema(scenario);

    const voiceDependent = VOICE_IDS.has(scenario.id);
    if (voiceDependent) {
      if (scenario.category !== "voice-dependent"
        || scenario.evaluationStatus !== "NOT_EVALUATED_VOICE_PIPELINE"
        || scenario.expectedOutcome !== "not-evaluated"
        || scenario.expectedEmotion !== null
        || scenario.frames.length !== 0) {
        throw new Error(`Voice-dependent scenario ${scenario.id} must remain not evaluated`);
      }
      continue;
    }
    if (scenario.category === "voice-dependent" || scenario.evaluationStatus !== "EVALUATED") {
      throw new Error(`Only Voice-dependent scenarios may be not evaluated (${scenario.id})`);
    }
    if (!Number.isFinite(scenario.fps) || scenario.fps <= 0 || scenario.frames.length === 0) {
      throw new Error(`Evaluated scenario ${scenario.id} requires positive fps and frames`);
    }
    if (scenario.category === "classification") {
      if (!EMOTION_CLASSES.includes(scenario.expectedEmotion)) {
        throw new Error(`Invalid expectedEmotion for ${scenario.id}`);
      }
      if (!new Set(["emotion", "uncertain"]).has(scenario.expectedOutcome)) {
        throw new Error(`Invalid classification expectedOutcome for ${scenario.id}`);
      }
    } else if (scenario.expectedEmotion !== null) {
      throw new Error(`Non-classification expectedEmotion must be null for ${scenario.id}`);
    }
  }
  return true;
}

const round = (value) => Number.isFinite(value) ? Math.round(value * 1_000_000) / 1_000_000 : null;

function mean(values) {
  const finite = values.map(Number).filter(Number.isFinite);
  return finite.length ? round(finite.reduce((sum, value) => sum + value, 0) / finite.length) : null;
}

function percentile(values, percentileValue) {
  const sorted = values.map(Number).filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const index = (sorted.length - 1) * percentileValue;
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  return round(sorted[lower] + (sorted[upper] - sorted[lower]) * (index - lower));
}

function emptyConfusionMatrix() {
  return Object.fromEntries(EMOTION_CLASSES.map((expected) => [
    expected,
    Object.fromEntries(EMOTION_CLASSES.map((predicted) => [predicted, 0])),
  ]));
}

function validateScenarioResults(fixture, scenarioResults) {
  if (!Array.isArray(scenarioResults)) throw new Error("Benchmark scenario results must be an array");
  const resultIds = scenarioResults.map((result) => result?.id);
  if (JSON.stringify(resultIds) !== JSON.stringify(REQUIRED_SCENARIO_IDS)) {
    throw new Error("Benchmark result ids must match the fixture order");
  }
  for (let index = 0; index < fixture.scenarios.length; index += 1) {
    const scenario = fixture.scenarios[index];
    const result = scenarioResults[index];
    if (result.evaluationStatus !== scenario.evaluationStatus
      || result.expectedOutcome !== scenario.expectedOutcome
      || result.expectedEmotion !== scenario.expectedEmotion) {
      throw new Error(`Benchmark result contract mismatch for ${scenario.id}`);
    }
    const predicted = result.predictedEmotion;
    if (predicted !== null && predicted !== "uncertain" && !EMOTION_CLASSES.includes(predicted)) {
      throw new Error(`Invalid predictedEmotion for ${scenario.id}`);
    }
    if (scenario.evaluationStatus === "NOT_EVALUATED_VOICE_PIPELINE") {
      const allowedKeys = [
        "emotionSwitchCount", "evaluationStatus", "expectedEmotion", "expectedOutcome", "faceLostCount", "firstStableAtMs",
        "fps", "id", "inferenceSamplesMs", "predictedEmotion", "reacquireLatenciesMs", "scenarioStartAtMs",
      ].sort();
      const actualKeys = Object.keys(result).sort();
      const emptyUnsupportedResult = result.predictedEmotion === null
        && result.firstStableAtMs === null
        && Number(result.emotionSwitchCount) === 0
        && Number(result.faceLostCount) === 0
        && result.fps === null
        && Array.isArray(result.inferenceSamplesMs) && result.inferenceSamplesMs.length === 0
        && Array.isArray(result.reacquireLatenciesMs) && result.reacquireLatenciesMs.length === 0
        && JSON.stringify(actualKeys) === JSON.stringify(allowedKeys);
      if (!emptyUnsupportedResult) throw new Error(`Unsupported Voice result must remain empty (${scenario.id})`);
    } else {
      const requiredKeys = [
        "scenarioStartAtMs", "firstStableAtMs", "emotionSwitchCount", "faceLostCount",
        "reacquireLatenciesMs", "inferenceSamplesMs", "fps",
      ];
      const hasRequiredKeys = requiredKeys.every((key) => Object.prototype.hasOwnProperty.call(result, key));
      const validCounts = [result.emotionSwitchCount, result.faceLostCount]
        .every((value) => Number.isInteger(value) && value >= 0);
      const validArrays = [result.reacquireLatenciesMs, result.inferenceSamplesMs]
        .every((values) => Array.isArray(values) && values.every((value) => Number.isFinite(value) && value >= 0));
      const validTimes = Number.isFinite(result.scenarioStartAtMs)
        && (result.firstStableAtMs === null || Number.isFinite(result.firstStableAtMs));
      const validPrediction = scenario.category === "classification"
        ? result.predictedEmotion === "uncertain" || EMOTION_CLASSES.includes(result.predictedEmotion)
        : result.predictedEmotion === null;
      if (!hasRequiredKeys || !validCounts || !validArrays || !validTimes
        || !Number.isFinite(result.fps) || result.fps <= 0 || !validPrediction) {
        throw new Error(`Evaluated result schema is incomplete or invalid (${scenario.id})`);
      }
    }
    validatePayload(result, `results.${scenario.id}`);
  }
}

export function computeBenchmarkMetrics(fixture, scenarioResults) {
  validateBenchmarkFixture(fixture);
  validateScenarioResults(fixture, scenarioResults);

  const paired = fixture.scenarios.map((scenario, index) => ({ scenario, result: scenarioResults[index] }));
  const evaluated = paired.filter(({ scenario }) => scenario.evaluationStatus === "EVALUATED");
  const unsupported = paired.filter(({ scenario }) => scenario.evaluationStatus === "NOT_EVALUATED_VOICE_PIPELINE");
  const classification = evaluated.filter(({ scenario }) => scenario.category === "classification");
  const confusionMatrix = emptyConfusionMatrix();
  let classifiedCount = 0;
  let uncertainCount = 0;
  let falsePositiveCount = 0;
  let falseNegativeCount = 0;

  for (const { scenario, result } of classification) {
    const predicted = result.predictedEmotion;
    if (EMOTION_CLASSES.includes(predicted)) {
      classifiedCount += 1;
      confusionMatrix[scenario.expectedEmotion][predicted] += 1;
      if (predicted !== scenario.expectedEmotion) {
        falsePositiveCount += 1;
        falseNegativeCount += 1;
      }
    } else {
      if (predicted === "uncertain") uncertainCount += 1;
      falseNegativeCount += 1;
    }
  }

  const perClass = {};
  for (const emotion of EMOTION_CLASSES) {
    const tp = confusionMatrix[emotion][emotion];
    const fp = EMOTION_CLASSES
      .filter((expected) => expected !== emotion)
      .reduce((sum, expected) => sum + confusionMatrix[expected][emotion], 0);
    const fn = classification.filter(({ scenario, result }) => (
      scenario.expectedEmotion === emotion && result.predictedEmotion !== emotion
    )).length;
    const precision = tp + fp ? round(tp / (tp + fp)) : null;
    const recall = tp + fn ? round(tp / (tp + fn)) : null;
    const f1Denominator = 2 * tp + fp + fn;
    const f1 = f1Denominator ? round((2 * tp) / f1Denominator) : null;
    perClass[emotion] = { tp, fp, fn, precision, recall, f1 };
  }

  const f1Values = EMOTION_CLASSES.map((emotion) => perClass[emotion].f1);
  if (!f1Values.every(Number.isFinite)) throw new Error("Every benchmark class must have an F1 value");
  const decisionLatencies = classification
    .filter(({ scenario, result }) => result.predictedEmotion === scenario.expectedEmotion && Number.isFinite(result.firstStableAtMs))
    .map(({ result }) => result.firstStableAtMs - Number(result.scenarioStartAtMs || 0));
  const inferenceSamples = evaluated.flatMap(({ result }) => result.inferenceSamplesMs || []);
  const reacquireLatencies = evaluated.flatMap(({ result }) => result.reacquireLatenciesMs || []);
  const fpsValues = evaluated.map(({ result }) => result.fps).filter(Number.isFinite);

  return {
    benchmarkId: fixture.benchmarkId,
    schemaVersion: fixture.schemaVersion,
    scenarioIds: fixture.scenarios.map((scenario) => scenario.id),
    expectedEmotions: fixture.scenarios.map((scenario) => scenario.expectedEmotion),
    expectedOutcomes: fixture.scenarios.map((scenario) => scenario.expectedOutcome),
    evaluationStatuses: fixture.scenarios.map((scenario) => scenario.evaluationStatus),
    totalScenarioCount: fixture.scenarios.length,
    evaluatedScenarioCount: evaluated.length,
    unsupportedScenarioCount: unsupported.length,
    classificationEligibleCount: classification.length,
    decisionCoverage: classification.length ? round(classifiedCount / classification.length) : null,
    uncertainRate: classification.length ? round(uncertainCount / classification.length) : null,
    confusionMatrix,
    perClass,
    macroF1: mean(f1Values),
    falsePositiveCount,
    falseNegativeCount,
    emotionSwitchCount: evaluated.reduce((sum, { result }) => sum + Number(result.emotionSwitchCount || 0), 0),
    faceLostCount: evaluated.reduce((sum, { result }) => sum + Number(result.faceLostCount || 0), 0),
    reacquireLatencyLastMs: reacquireLatencies.length ? reacquireLatencies[reacquireLatencies.length - 1] : null,
    reacquireLatencyMeanMs: mean(reacquireLatencies),
    reacquireLatencyP95Ms: percentile(reacquireLatencies, 0.95),
    decisionLatencyMeanMs: mean(decisionLatencies),
    decisionLatencyP95Ms: percentile(decisionLatencies, 0.95),
    inferenceMeanMs: mean(inferenceSamples),
    inferenceP95Ms: percentile(inferenceSamples, 0.95),
    fpsMean: mean(fpsValues),
  };
}

function compatibleContract(run) {
  return JSON.stringify({
    benchmarkId: run?.benchmarkId,
    schemaVersion: run?.schemaVersion,
    scenarioIds: run?.scenarioIds,
    expectedEmotions: run?.expectedEmotions,
    expectedOutcomes: run?.expectedOutcomes,
    evaluationStatuses: run?.evaluationStatuses,
  });
}

const delta = (controlValue, experimentValue) => (
  Number.isFinite(controlValue) && Number.isFinite(experimentValue)
    ? round(experimentValue - controlValue)
    : null
);

export function compareBenchmarkRuns(control, experiment) {
  if (compatibleContract(control) !== compatibleContract(experiment)) {
    throw new Error("Incompatible benchmark runs");
  }
  const scalarKeys = [
    "macroF1", "falsePositiveCount", "falseNegativeCount", "emotionSwitchCount",
    "uncertainRate", "decisionCoverage", "decisionLatencyMeanMs", "decisionLatencyP95Ms",
    "inferenceMeanMs", "inferenceP95Ms", "fpsMean", "faceLostCount",
    "reacquireLatencyLastMs", "reacquireLatencyMeanMs", "reacquireLatencyP95Ms",
  ];
  const scalarDelta = Object.fromEntries(scalarKeys.map((key) => [key, delta(control?.[key], experiment?.[key])]));
  const perClass = Object.fromEntries(EMOTION_CLASSES.map((emotion) => [
    emotion,
    Object.fromEntries(["precision", "recall", "f1"].map((metric) => [
      metric,
      delta(control?.perClass?.[emotion]?.[metric], experiment?.perClass?.[emotion]?.[metric]),
    ])),
  ]));
  return { delta: { ...scalarDelta, perClass } };
}

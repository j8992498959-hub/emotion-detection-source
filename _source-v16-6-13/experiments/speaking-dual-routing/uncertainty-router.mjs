export const UNCERTAINTY_REASONS = Object.freeze({
  NONE: "NONE",
  AMBIGUOUS_EMOTION: "AMBIGUOUS_EMOTION",
  LOW_INPUT_QUALITY: "LOW_INPUT_QUALITY",
});

const EMOTIONS = new Set(["neutral", "happy", "angry", "sad"]);
const SEVERE_FLAGS = new Set([
  "sideFace",
  "dark",
  "backlit",
  "blurry",
  "tooFar",
  "multiFace",
  "landmarkIncomplete",
  "possibleOcclusion",
]);
const ALLOWED_INPUT_KEYS = new Set([
  "timestamp",
  "top1",
  "top2",
  "confidenceMargin",
  "faceQuality",
  "qualityFlags",
  "trackingConfidence",
  "presenceConfidence",
  "yaw",
  "temporalConsistency",
  "facePresent",
  "frameValid",
]);

function validateScore(name, score) {
  if (!score || typeof score !== "object" || Array.isArray(score)
    || Object.keys(score).some((key) => !["emotion", "confidence"].includes(key))
    || !EMOTIONS.has(score.emotion)
    || !Number.isFinite(score.confidence)
    || score.confidence < 0 || score.confidence > 1) {
    throw new Error(`${name} must contain a supported emotion and finite confidence`);
  }
}

function validateNullableConfidence(name, value) {
  if (value === null) return;
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`${name} must be null or a finite confidence`);
  }
}

function validateInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Routing input must be an object");
  }
  for (const key of Object.keys(input)) {
    if (!ALLOWED_INPUT_KEYS.has(key)) throw new Error(`Unknown routing input: ${key}`);
  }
  validateScore("top1", input.top1);
  validateScore("top2", input.top2);
  validateNullableConfidence("trackingConfidence", input.trackingConfidence);
  validateNullableConfidence("presenceConfidence", input.presenceConfidence);
  if (!Number.isFinite(input.timestamp)
    || !Number.isFinite(input.confidenceMargin) || input.confidenceMargin < 0 || input.confidenceMargin > 1
    || !Number.isFinite(input.faceQuality) || input.faceQuality < 0 || input.faceQuality > 1
    || !Array.isArray(input.qualityFlags) || input.qualityFlags.some((flag) => typeof flag !== "string")
    || !Number.isFinite(input.yaw)
    || !Number.isFinite(input.temporalConsistency) || input.temporalConsistency < 0 || input.temporalConsistency > 1
    || typeof input.facePresent !== "boolean"
    || typeof input.frameValid !== "boolean") {
    throw new Error("Routing input contains an invalid field");
  }
}

function buildDiagnostic(input, uncertaintyReason) {
  return {
    timestamp: input.timestamp,
    top1: { ...input.top1 },
    top2: { ...input.top2 },
    confidenceMargin: input.confidenceMargin,
    faceQuality: input.faceQuality,
    trackingConfidence: input.trackingConfidence,
    presenceConfidence: input.presenceConfidence,
    yaw: input.yaw,
    temporalConsistency: input.temporalConsistency,
    uncertaintyReason,
  };
}

export function routeUncertainty(input) {
  validateInput(input);
  const lowInputQuality = !input.facePresent
    || !input.frameValid
    || input.faceQuality < 0.5
    || Math.abs(input.yaw) > 0.34
    || input.qualityFlags.some((flag) => SEVERE_FLAGS.has(flag))
    || (input.trackingConfidence !== null && input.trackingConfidence < 0.3)
    || (input.presenceConfidence !== null && input.presenceConfidence < 0.3);
  if (lowInputQuality) {
    return {
      uncertaintyReason: UNCERTAINTY_REASONS.LOW_INPUT_QUALITY,
      currentEmotion: null,
      allowTemporalUpdate: false,
      diagnostic: buildDiagnostic(input, UNCERTAINTY_REASONS.LOW_INPUT_QUALITY),
    };
  }

  const ambiguous = input.confidenceMargin < 0.12 || input.temporalConsistency < 0.6;
  if (ambiguous) {
    return {
      uncertaintyReason: UNCERTAINTY_REASONS.AMBIGUOUS_EMOTION,
      currentEmotion: null,
      allowTemporalUpdate: true,
      diagnostic: buildDiagnostic(input, UNCERTAINTY_REASONS.AMBIGUOUS_EMOTION),
    };
  }

  return {
    uncertaintyReason: UNCERTAINTY_REASONS.NONE,
    currentEmotion: input.top1.emotion,
    allowTemporalUpdate: true,
    diagnostic: buildDiagnostic(input, UNCERTAINTY_REASONS.NONE),
  };
}

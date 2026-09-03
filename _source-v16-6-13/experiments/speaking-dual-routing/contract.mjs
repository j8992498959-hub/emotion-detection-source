export const EXPERIMENT_SCENARIO_IDS = Object.freeze([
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
]);

export const EXPERIMENT_EMOTION_CLASSES = Object.freeze(["neutral", "happy", "angry", "sad"]);

export function computeFixtureHash(fixture) {
  return createHash("sha256").update(JSON.stringify(fixture)).digest("hex");
}

const PROXY_IDS = new Set(["loud-speaking", "quiet-speaking"]);
const CATEGORIES = new Set(["classification", "classification-transition", "quality", "transition"]);
const OUTCOMES = new Set(["emotion", "quality-blocked", "face-lost", "reacquired"]);
const STATUSES = new Set(["EVALUATED", "FACE_MOTION_PROXY_ONLY"]);
const FORBIDDEN_KEY_PARTS = [
  "image",
  "photo",
  "audio",
  "video",
  "pixel",
  "canvas",
  "blob",
  "base64",
  "snapshot",
  "microphone",
  "recording",
  "coordinate",
];

function isForbiddenPayloadKey(key) {
  const normalized = String(key).toLowerCase();
  if (["x", "y", "z"].includes(normalized)) return true;
  if (normalized === "landmarksstable") return false;
  return normalized.includes("landmark")
    || FORBIDDEN_KEY_PARTS.some((part) => normalized.includes(part));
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
  if (!Array.isArray(scenario.frames) || scenario.frames.length === 0) {
    throw new Error(`Scenario ${scenario.id} requires frames`);
  }
  let previous = -Infinity;
  for (const frame of scenario.frames) {
    if (!Number.isFinite(frame?.atMs) || frame.atMs <= previous) {
      throw new Error(`Scenario ${scenario.id} timestamps must be strictly increasing`);
    }
    previous = frame.atMs;
  }
}

function validateScoredFrame(scenario, frame) {
  const allowedFrameKeys = new Set(["atMs", "blendshapes", "quality", "yaw", "inferenceMs"]);
  const allowedQualityKeys = new Set(["qualityScore", "qualityFlags"]);
  if (!frame.blendshapes || typeof frame.blendshapes !== "object" || Array.isArray(frame.blendshapes)
    || !frame.quality || typeof frame.quality !== "object" || Array.isArray(frame.quality)
    || !Number.isFinite(frame.quality.qualityScore) || !Array.isArray(frame.quality.qualityFlags)
    || !Number.isFinite(frame.yaw) || !Number.isFinite(frame.inferenceMs)
    || Object.keys(frame).some((key) => !allowedFrameKeys.has(key))
    || Object.keys(frame.quality).some((key) => !allowedQualityKeys.has(key))) {
    throw new Error(`Invalid scored frame schema for ${scenario.id}`);
  }
}

function validateTransitionFrame(scenario, frame) {
  const allowedFrameKeys = new Set(["atMs", "facePresent", "landmarksStable", "inferenceMs"]);
  if (typeof frame.facePresent !== "boolean"
    || typeof frame.landmarksStable !== "boolean"
    || !Number.isFinite(frame.inferenceMs)
    || Object.keys(frame).some((key) => !allowedFrameKeys.has(key))) {
    throw new Error(`Invalid transition frame schema for ${scenario.id}`);
  }
}

export function validateExperimentFixture(fixture) {
  if (!fixture || typeof fixture !== "object") throw new Error("Experiment fixture must be an object");
  if (fixture.schemaVersion !== 1 || fixture.benchmarkId !== "emotion-speaking-dual-routing-ab-v1") {
    throw new Error("Unsupported experiment identity");
  }
  if (JSON.stringify(fixture.classes) !== JSON.stringify(EXPERIMENT_EMOTION_CLASSES)) {
    throw new Error("Experiment classes mismatch");
  }
  if (!EXPERIMENT_EMOTION_CLASSES.includes(fixture.qualitySetup?.expectedStableEmotion)
    || !Array.isArray(fixture.qualitySetup?.frames)
    || fixture.qualitySetup.frames.length === 0) {
    throw new Error("Invalid quality setup contract");
  }
  let previousSetupAt = -Infinity;
  for (const frame of fixture.qualitySetup.frames) {
    if (!Number.isFinite(frame?.atMs) || frame.atMs <= previousSetupAt) {
      throw new Error("Invalid quality setup timestamps");
    }
    previousSetupAt = frame.atMs;
    validateScoredFrame({ id: "quality setup" }, frame);
  }
  validatePayload(fixture);
  const ids = Array.isArray(fixture.scenarios) ? fixture.scenarios.map((scenario) => scenario?.id) : [];
  if (JSON.stringify(ids) !== JSON.stringify(EXPERIMENT_SCENARIO_IDS)) {
    throw new Error("Scenario order mismatch");
  }

  for (const [index, scenario] of fixture.scenarios.entries()) {
    if (scenario.order !== index + 1) {
      throw new Error(`Invalid scenario order for ${scenario.id}`);
    }
    if (!CATEGORIES.has(scenario.category)) throw new Error(`Invalid category for ${scenario.id}`);
    if (!OUTCOMES.has(scenario.expectedOutcome)) throw new Error(`Invalid expected outcome for ${scenario.id}`);
    if (!STATUSES.has(scenario.evaluationStatus)) throw new Error(`Invalid evaluation status for ${scenario.id}`);
    const expectedStatus = PROXY_IDS.has(scenario.id) ? "FACE_MOTION_PROXY_ONLY" : "EVALUATED";
    if (scenario.evaluationStatus !== expectedStatus) {
      throw new Error(`Invalid evaluation status for ${scenario.id}`);
    }
    if (!Number.isFinite(scenario.fps) || scenario.fps <= 0) {
      throw new Error(`Scenario ${scenario.id} requires positive fps`);
    }
    validateFrameTimestamps(scenario);

    if (scenario.category === "classification" || scenario.category === "classification-transition") {
      if (!EXPERIMENT_EMOTION_CLASSES.includes(scenario.expectedEmotion)
        || scenario.expectedOutcome !== "emotion") {
        throw new Error(`Invalid classification contract for ${scenario.id}`);
      }
      if (scenario.expectedLabel !== scenario.expectedEmotion) {
        throw new Error(`Invalid expectedLabel for ${scenario.id}`);
      }
      if (scenario.category === "classification-transition") {
        const transition = scenario.transition;
        if (!EXPERIMENT_EMOTION_CLASSES.includes(transition?.from)
          || transition?.to !== scenario.expectedEmotion
          || !Number.isFinite(transition?.atMs)
          || transition.atMs < scenario.frames[0].atMs
          || transition.atMs > scenario.frames.at(-1).atMs) {
          throw new Error(`Invalid transition metadata for ${scenario.id}`);
        }
      }
      scenario.frames.forEach((frame) => validateScoredFrame(scenario, frame));
      continue;
    }

    if (scenario.expectedEmotion !== null) {
      throw new Error(`Non-classification expectedEmotion must be null for ${scenario.id}`);
    }
    if (scenario.expectedLabel !== scenario.expectedOutcome) {
      throw new Error(`Invalid expectedLabel for ${scenario.id}`);
    }
    if (scenario.category === "quality") {
      if (scenario.expectedOutcome !== "quality-blocked") {
        throw new Error(`Invalid quality outcome for ${scenario.id}`);
      }
      if (scenario.frames[0].atMs <= previousSetupAt) {
        throw new Error(`Quality scenario ${scenario.id} must follow quality setup`);
      }
      scenario.frames.forEach((frame) => validateScoredFrame(scenario, frame));
      continue;
    }
    const expectedTransitionOutcome = scenario.id === "face-lost" ? "face-lost" : "reacquired";
    if (scenario.expectedOutcome !== expectedTransitionOutcome) {
      throw new Error(`Invalid transition outcome for ${scenario.id}`);
    }
    scenario.frames.forEach((frame) => validateTransitionFrame(scenario, frame));
  }
  return true;
}
import { createHash } from "node:crypto";

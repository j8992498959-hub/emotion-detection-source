import assert from "node:assert/strict";
import fs from "node:fs";
import {
  EXPERIMENT_SCENARIO_IDS,
  validateExperimentFixture,
} from "./contract.mjs";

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
    scenarios: EXPECTED_IDS.map((id) => {
      if (TRANSITION_IDS.has(id)) {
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
      if (QUALITY_IDS.has(id)) {
        return {
          id,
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
      return {
        id,
        category: CLASSIFICATION_TRANSITION_IDS.has(id) ? "classification-transition" : "classification",
        expectedEmotion: expectedEmotionFor(id),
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

console.log(`✅ ${passed} Speaking/Dual Routing experiment contract tests passed.`);

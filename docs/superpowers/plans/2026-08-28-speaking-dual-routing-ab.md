# Speaking-Aware Evidence and Dual Routing A/B Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a deterministic, experiment-only 29-scenario harness that measures a speaking-aware mouth evidence policy and an ambiguity-versus-input-quality router without changing the production PWA runtime.

**Architecture:** A locked JSON fixture feeds the existing `app.js` test hooks through a VM harness. DOM-free experiment modules own contract validation, metrics, mouth weighting/evidence gating, and uncertainty routing; Task 1 and Task 2 run against separate control paths so neither changes the other's parameters.

**Tech Stack:** Node.js ES modules, built-in `assert`, JSON fixtures, existing `window.__emotionAppTestHooks`, PowerShell, Git.

**Spec:** `docs/superpowers/specs/2026-08-28-speaking-dual-routing-ab-design.md`

## Global Constraints

- Work only in `C:\Users\user\Documents\Codex\2026-08-28\work\emotion-speaking-dual-routing-ab` on `agent/speaking-dual-routing-ab-20260827-28`.
- Base remains `c70ff2de9d44fa122c83eace6b2712b5afa3ab8b` from `agent/unified-regression-benchmark`.
- Do not modify `_source-v16-6-13/app.js`, `sw.js`, manifest, MediaPipe 0.10.35, `face_landmarker.task`, CSV builders/headers, Service Worker cache, `.github/workflows`, or deployment allowlists.
- All experiment files live under `_source-v16-6-13/experiments/speaking-dual-routing/`; the immutable input JSON lives under `_source-v16-6-13/fixtures/` and is not part of the release allowlist.
- The experiment test filename is `speaking-dual-routing-ab.test.mjs`, not a root `test-*.mjs`, so the manual deployment workflow and release-guard test inventory remain unchanged.
- Task 1 always uses current quality routing. Task 2 always uses mouth weight `1.0` and the current production mouth guard. Neither A/B may borrow the other task's experimental parameters.
- No images, audio, video, pixels, canvas, blob, base64, snapshot, raw frame, landmark coordinates, microphone recording, or fabricated tracking/presence values.
- Loud/quiet speaking are face-motion proxies with `evaluationStatus: "FACE_MOTION_PROXY_ONLY"`; they are not evidence of acoustic volume behavior.
- No deployment, `gh-pages` mutation, merge, or Ready status.

---

### Task 1: Verify the Isolated Baseline

**Files:**
- Read only: `_source-v16-6-13/test-*.mjs`
- Read only: `_source-v16-6-13/app.js`
- Read only: `_source-v16-6-13/sw.js`

**Interfaces:**
- Produces: a recorded pre-change baseline with exact pass counts and a clean worktree.

- [ ] **Step 1: Confirm branch, commit ancestry, and clean state**

Run:

```powershell
git status --short --branch
git merge-base --is-ancestor c70ff2de9d44fa122c83eace6b2712b5afa3ab8b HEAD
git log -2 --oneline --decorate
```

Expected: only the committed spec and plan are ahead of `c70ff2d`; no uncommitted file is present.

- [ ] **Step 2: Run the complete existing Node baseline sequentially**

From `_source-v16-6-13` run each existing root test in workflow order using:

```powershell
$node = 'C:\Users\user\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe'
$tests = @(
  'test-compat.mjs','test-accuracy.mjs','test-maintenance.mjs','test-acceptance.mjs',
  'test-reacquire.mjs','test-blur.mjs','replay-test.mjs','test-release-guards.mjs',
  'test-offline-package.mjs','test-stability-quality.mjs',
  'test-timestamp-speech-diagnostics.mjs','test-baseline-normalization-ab.mjs',
  'test-unified-regression-benchmark.mjs'
)
foreach ($test in $tests) {
  & $node $test
  if ($LASTEXITCODE -ne 0) { throw "$test failed with exit $LASTEXITCODE" }
}
```

Expected baseline: 397 assertions pass and zero fail. If the count or result differs, stop and investigate before adding tests.

- [ ] **Step 3: Verify syntax and state**

```powershell
& $node --check app.js
& $node --check sw.js
git diff --check
git status --short --branch
```

Expected: both syntax checks and diff check exit 0; worktree remains clean.

### Task 2: Lock the 29-Scenario Fixture Contract RED/GREEN

**Files:**
- Create: `_source-v16-6-13/experiments/speaking-dual-routing/contract.mjs`
- Create: `_source-v16-6-13/experiments/speaking-dual-routing/speaking-dual-routing-ab.test.mjs`
- Create: `_source-v16-6-13/fixtures/speaking-dual-routing-ab-v1.json`

**Interfaces:**
- Produces: `EXPERIMENT_SCENARIO_IDS: readonly string[]`
- Produces: `validateExperimentFixture(fixture: object): true` or throws `Error`
- Produces: immutable fixture identity `emotion-speaking-dual-routing-ab-v1`, schema version `1`.

- [ ] **Step 1: Write the first missing-module RED test**

Create the test file with literal expectations independent of production code:

```js
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  EXPERIMENT_SCENARIO_IDS,
  validateExperimentFixture,
} from "./contract.mjs";

const EXPECTED_IDS = [
  "neutral", "happy", "angry", "sad", "neutral-speaking", "happy-speaking",
  "angry-speaking", "sad-speaking", "rapid-speaking", "slow-speaking",
  "loud-speaking", "quiet-speaking", "mouth-shape-no-voice", "smile-speaking",
  "frown-speaking", "subtle-smile", "neutral-happy-transition", "slight-frown",
  "angry-neutral-transition", "sad-neutral-transition", "side-left", "side-right",
  "low-light", "backlight", "blur-camera-movement", "mouth-occlusion",
  "eye-occlusion", "face-lost", "face-reacquire",
];

assert.deepEqual([...EXPERIMENT_SCENARIO_IDS], EXPECTED_IDS);
```

- [ ] **Step 2: Run and record the expected RED**

```powershell
& $node experiments/speaking-dual-routing/speaking-dual-routing-ab.test.mjs
```

Expected: exit 1 with `ERR_MODULE_NOT_FOUND` for `contract.mjs`. This proves the new contract module is the change that can satisfy the test.

- [ ] **Step 3: Implement the minimum contract validator**

Create `contract.mjs` with frozen IDs, recursive payload validation, strict order, strictly increasing timestamps, finite numeric fields, category/outcome/status validation, and proxy enforcement:

```js
export const EXPERIMENT_SCENARIO_IDS = Object.freeze([
  "neutral", "happy", "angry", "sad", "neutral-speaking", "happy-speaking",
  "angry-speaking", "sad-speaking", "rapid-speaking", "slow-speaking",
  "loud-speaking", "quiet-speaking", "mouth-shape-no-voice", "smile-speaking",
  "frown-speaking", "subtle-smile", "neutral-happy-transition", "slight-frown",
  "angry-neutral-transition", "sad-neutral-transition", "side-left", "side-right",
  "low-light", "backlight", "blur-camera-movement", "mouth-occlusion",
  "eye-occlusion", "face-lost", "face-reacquire",
]);

const PROXY_IDS = new Set(["loud-speaking", "quiet-speaking"]);
const STATUSES = new Set(["EVALUATED", "FACE_MOTION_PROXY_ONLY"]);
const CATEGORIES = new Set(["classification", "classification-transition", "quality", "transition"]);
const OUTCOMES = new Set(["emotion", "quality-blocked", "face-lost", "reacquired"]);
const FORBIDDEN = ["image", "photo", "audio", "video", "pixel", "canvas", "blob", "base64", "snapshot", "microphone", "recording", "coordinate"];

function validatePayload(value, path = "fixture") {
  if (typeof value === "number" && !Number.isFinite(value)) throw new Error(`Non-finite number at ${path}`);
  if (Array.isArray(value)) return value.forEach((child, index) => validatePayload(child, `${path}[${index}]`));
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    const normalized = key.toLowerCase();
    if (["x", "y", "z"].includes(normalized)
      || (normalized !== "landmarksstable" && normalized.includes("landmark"))
      || FORBIDDEN.some((part) => normalized.includes(part))) {
      throw new Error(`Forbidden payload key: ${key}`);
    }
    validatePayload(child, `${path}.${key}`);
  }
}

export function validateExperimentFixture(fixture) {
  if (fixture?.schemaVersion !== 1 || fixture?.benchmarkId !== "emotion-speaking-dual-routing-ab-v1") {
    throw new Error("Unsupported experiment identity");
  }
  const ids = fixture.scenarios?.map(({ id }) => id) || [];
  if (JSON.stringify(ids) !== JSON.stringify(EXPERIMENT_SCENARIO_IDS)) throw new Error("Scenario order mismatch");
  validatePayload(fixture);
  for (const scenario of fixture.scenarios) {
    if (!CATEGORIES.has(scenario.category) || !OUTCOMES.has(scenario.expectedOutcome) || !STATUSES.has(scenario.evaluationStatus)) {
      throw new Error(`Invalid scenario contract: ${scenario.id}`);
    }
    const expectedStatus = PROXY_IDS.has(scenario.id) ? "FACE_MOTION_PROXY_ONLY" : "EVALUATED";
    if (scenario.evaluationStatus !== expectedStatus) throw new Error(`Invalid evaluation status: ${scenario.id}`);
    if (!Array.isArray(scenario.frames) || scenario.frames.length === 0) throw new Error(`Missing frames: ${scenario.id}`);
    let previous = -Infinity;
    for (const frame of scenario.frames) {
      if (!Number.isFinite(frame.atMs) || frame.atMs <= previous) throw new Error(`Non-monotonic timestamps: ${scenario.id}`);
      previous = frame.atMs;
    }
  }
  return true;
}
```

- [ ] **Step 4: Add fixture-presence RED and validation mutations**

Load `../../fixtures/speaking-dual-routing-ab-v1.json`, snapshot it with `JSON.stringify`, and assert:

```js
const fixture = JSON.parse(fs.readFileSync(new URL("../../fixtures/speaking-dual-routing-ab-v1.json", import.meta.url), "utf8"));
const before = JSON.stringify(fixture);
assert.equal(validateExperimentFixture(fixture), true);
assert.equal(JSON.stringify(fixture), before);
```

Also use `structuredClone` to prove duplicate/reordered IDs, non-monotonic timestamps, `NaN`, forbidden nested keys, and a loud/quiet case falsely marked `EVALUATED` are rejected. Run once before creating JSON; expected RED is `ENOENT`.

- [ ] **Step 5: Create the deterministic fixture and reach GREEN**

Create all 29 scenarios with fixed 10 FPS timestamps unless the scenario name explicitly represents rapid/slow cadence. Classification frames contain only MediaPipe blendshape names, `qualityScore`, `qualityFlags`, `yaw`, and deterministic `inferenceMs`. Use these locked patterns:

```js
// Neutral speaking: neutral prelude plus jawOpen/mouthLowerDown/mouthPucker variation, no cheek/brow evidence.
// Happy speaking and smile speaking: bilateral mouthSmile plus cheekSquint, with changing jawOpen.
// Angry speaking: bilateral browDown plus noseSneer, with changing mouthPress/jawOpen.
// Sad speaking and frown speaking: browInnerUp plus eyeLookDown, with changing mouthFrown/lowerDown.
// Quality cases: existing sideFace/dark/backlit/blurry/possibleOcclusion/landmarkIncomplete flags.
// Face Lost/Re-acquire: facePresent and landmarksStable booleans only, never coordinates.
```

Run the focused test to GREEN, then commit:

```powershell
git add _source-v16-6-13/experiments/speaking-dual-routing/contract.mjs `
  _source-v16-6-13/experiments/speaking-dual-routing/speaking-dual-routing-ab.test.mjs `
  _source-v16-6-13/fixtures/speaking-dual-routing-ab-v1.json
git commit -m "test: lock speaking dual-routing fixture"
```

### Task 3: Add Hand-Verified Experiment Metrics RED/GREEN

**Files:**
- Create: `_source-v16-6-13/experiments/speaking-dual-routing/metrics.mjs`
- Modify: `_source-v16-6-13/experiments/speaking-dual-routing/speaking-dual-routing-ab.test.mjs`

**Interfaces:**
- Produces: `computeExperimentMetrics(fixture, results): ExperimentMetrics`
- Produces: `compareExperimentRuns(control, experiment): ExperimentComparison`
- Produces: `evaluateTask1Recommendation(control, candidate): Recommendation`
- Produces: `evaluateTask2Recommendation(control, candidate): Recommendation`

- [ ] **Step 1: Add literal hand-calculation RED tests**

Import the missing functions and use four classification rows with literal predictions `neutral→neutral`, `happy→happy`, `angry→uncertain`, `sad→happy`. Assert the exact matrix, coverage `0.75`, uncertain rate `0.25`, false emotion count `1`, false negative count `2`, and the literal per-class precision/recall/F1 values. Add latency samples `[10, 20, 30, 40]` and assert mean `25`, linear-interpolation P95 `38.5`.

For Task 1, use literal control/candidate objects and assert 4→2 Neutral-speaking false positives is `0.5` relative reduction, while 0→0 yields `null` rather than fabricated 100% improvement. For Task 2, assert 10→7 false emotions is `0.3` reduction and rejection precision `19/20 = 0.95`.

Run focused test. Expected RED: `ERR_MODULE_NOT_FOUND` for `metrics.mjs`.

- [ ] **Step 2: Implement pure metrics and recommendation functions**

Use these exact formulas:

```js
const relativeReduction = (before, after) => before > 0 ? (before - after) / before : null;
const rejectionPrecision = (correctRejects, allRejects) => allRejects > 0 ? correctRejects / allRejects : null;
const validFalseRejectRate = (falseRejects, validFrames) => validFrames > 0 ? falseRejects / validFrames : null;
const f1 = (tp, fp, fn) => 2 * tp + fp + fn > 0 ? (2 * tp) / (2 * tp + fp + fn) : null;
```

`evaluateTask1Recommendation` returns `MERGE_RECOMMENDED` only when reduction is at least `0.30`, every speaking recall drop is at most `0.05`, silent recalls do not drop, macro F1 does not drop, coverage drop is at most `0.05`, and uncertain-rate increase is at most `0.05`.

`evaluateTask2Recommendation` returns `MERGE_RECOMMENDED` only when false-emotion reduction is at least `0.20`, rejection precision is at least `0.95`, valid false rejection is at most `0.02`, coverage drop is at most `0.05`, macro F1 does not drop, and verified ambiguous accuracy does not drop.

- [ ] **Step 3: Add contract compatibility and denominator tests**

Assert mismatched benchmark ID, scenario order, expected labels, or statuses throw `/Incompatible experiment runs/`. Assert proxy scenarios are reported separately, but can contribute only to facial-classification metrics; they must never produce an acoustic accuracy claim. Assert quality and Face Lost/Re-acquire scenarios stay out of four-class confusion denominators.

- [ ] **Step 4: Verify GREEN and commit**

```powershell
& $node experiments/speaking-dual-routing/speaking-dual-routing-ab.test.mjs
git add _source-v16-6-13/experiments/speaking-dual-routing/metrics.mjs `
  _source-v16-6-13/experiments/speaking-dual-routing/speaking-dual-routing-ab.test.mjs
git commit -m "feat: add speaking experiment metrics"
```

### Task 4: Implement 8/27 Speaking-Aware Policy with TDD

**Files:**
- Create: `_source-v16-6-13/experiments/speaking-dual-routing/speaking-policy.mjs`
- Modify: `_source-v16-6-13/experiments/speaking-dual-routing/speaking-dual-routing-ab.test.mjs`

**Interfaces:**
- Produces: `applySpeakingMouthWeight(blendshapes, { isSpeaking, mouthWeight }): object`
- Produces: `computeFacialRegionEvidence(blendshapes): { mouth, eye, brow, cheek, nose, byEmotion }`
- Produces: `gateSpeakingDecision({ decision, blendshapes, isSpeaking, currentDecision }): GateResult`

- [ ] **Step 1: Write mouth-weight behavior RED tests**

Use a literal blendshape object containing `jawOpen: 0.8`, `mouthPressLeft: 0.6`, `browDownLeft: 0.7`, `cheekSquintLeft: 0.5`, and `mouthSmileLeft: 0.4`. Assert:

```js
assert.deepEqual(applySpeakingMouthWeight(input, { isSpeaking: false, mouthWeight: 0.4 }), input);
assert.equal(applySpeakingMouthWeight(input, { isSpeaking: true, mouthWeight: 0.7 }).jawOpen, 0.56);
assert.equal(applySpeakingMouthWeight(input, { isSpeaking: true, mouthWeight: 0.4 }).mouthPressLeft, 0.24);
assert.equal(applySpeakingMouthWeight(input, { isSpeaking: true, mouthWeight: 0.4 }).browDownLeft, 0.7);
assert.equal(applySpeakingMouthWeight(input, { isSpeaking: true, mouthWeight: 0.4 }).cheekSquintLeft, 0.5);
assert.equal(input.jawOpen, 0.8);
```

Run focused test. Expected RED: missing export from `speaking-policy.mjs`.

- [ ] **Step 2: Implement only the approved articulation list**

Freeze the exact list from the spec and return a new object. Reject weights outside `[0, 1]` and non-finite blendshape values. Do not scale smile, frown, brow, eye, cheek, nose, yaw, quality, or temporal fields.

- [ ] **Step 3: Write evidence and gating RED tests**

Use literal fixtures proving:

```js
// Speaking + mouth-only Happy/Angry/Sad candidate -> uncertain, blocked true.
// Speaking + smile and bilateral cheekSquint -> Happy remains allowed.
// Speaking + browDown and noseSneer -> Angry remains allowed.
// Speaking + browInnerUp and eyeLookDown -> Sad remains allowed.
// Non-speaking candidate -> unchanged.
// A blocked result never returns Neutral and preserves currentDecision only as internal metadata.
```

The result shape is:

```js
{
  blocked: true,
  decision: { ...decision, key: "uncertain", isUncertain: true, reason: "speaking-mouth-only" },
  reliableState: currentDecision ? { ...currentDecision } : null,
  evidence: { mouth, eye, brow, cheek, nose, byEmotion }
}
```

- [ ] **Step 4: Implement minimal corroboration using existing regions**

Happy requires bilateral `mouthSmile` plus cheek or eye support; Angry requires browDown plus noseSneer/eyeSquint support; Sad requires browInnerUp plus eyeLookDown support. Threshold literals must be derived from current `computeMouthOnlyActivation` corroboration boundaries and tested at just below/equal/above boundaries. Do not alter production mappings.

- [ ] **Step 5: Verify GREEN and commit**

```powershell
& $node experiments/speaking-dual-routing/speaking-dual-routing-ab.test.mjs
git add _source-v16-6-13/experiments/speaking-dual-routing/speaking-policy.mjs `
  _source-v16-6-13/experiments/speaking-dual-routing/speaking-dual-routing-ab.test.mjs
git commit -m "feat: add speaking-aware evidence experiment"
```

### Task 5: Run the 8/27 Current vs 0.7 vs 0.4 A/B

**Files:**
- Create: `_source-v16-6-13/experiments/speaking-dual-routing/runtime-harness.mjs`
- Create: `_source-v16-6-13/experiments/speaking-dual-routing/run-ab.mjs`
- Modify: `_source-v16-6-13/experiments/speaking-dual-routing/speaking-dual-routing-ab.test.mjs`

**Interfaces:**
- Produces: `loadProductionHooks(appPath): object`
- Produces: `runSpeakingExperiment({ fixture, hooks, mouthWeight, speakingAware }): ExperimentRun`
- CLI emits one line beginning `SPEAKING_AB_RESULT ` followed by JSON.

- [ ] **Step 1: Write a real-hook runner RED test**

Load the unmodified `app.js` in a VM using the same browser stubs as `test-unified-regression-benchmark.mjs`. Assert `loadProductionHooks` exposes `computeMouthOnlyActivation`, `applyMouthOnlyGuard`, `blendshapesToExpressions`, `calibrateEmotion`, `createEmotionStabilityState`, and `advanceEmotionStability`. Run before creating `runtime-harness.mjs`; expected RED is missing module.

- [ ] **Step 2: Implement the VM harness and immutable scenario runner**

For every accepted classification frame:

```js
hooks.pushBlendshapeHistory(state.blendshapeHistory, frame.blendshapes, frame.atMs, 400);
const speaking = hooks.computeMouthOnlyActivation(state.blendshapeHistory, frame.atMs, 400).active;
const weighted = applySpeakingMouthWeight(frame.blendshapes, { isSpeaking: speaking && speakingAware, mouthWeight });
const expressions = hooks.blendshapesToExpressions(weighted);
const rawScores = hooks.normalizeRawScores(expressions);
const rawPercentages = hooks.toRoundedPercentages(rawScores, hooks.RAW_EMOTIONS);
const calibration = hooks.calibrateEmotion(rawScores, rawPercentages, { trust: 1, multipleFaces: false, isSideFace: false });
const gated = speakingAware
  ? gateSpeakingDecision({ decision: calibration.decision, blendshapes: weighted, isSpeaking: speaking, currentDecision: state.stabilizer.currentDecision })
  : hooks.applyMouthOnlyGuard(calibration.decision, hooks.computeMouthOnlyActivation(state.blendshapeHistory, frame.atMs, 400), state.stabilizer.currentDecision);
```

Then feed the decision through the existing timestamp stabilizer. Count first acquisition separately from switches. Preserve the fixture snapshot. Use the current quality-block behavior identically for all Task 1 runs.

- [ ] **Step 3: Add same-input and isolation assertions**

Assert all three runs have identical benchmark ID, scenario IDs, expected labels/statuses, inference samples, FPS, quality decisions, and source fixture hash. Assert only mouth weight and speaking-aware policy differ. Assert `app.js` remains byte-identical to `c70ff2d`.

- [ ] **Step 4: Run A=1.0 current, B1=0.7, B2=0.4 and evaluate**

```powershell
& $node experiments/speaking-dual-routing/run-ab.mjs --task speaking
```

The JSON must include each confusion matrix, specialized speaking recalls, Neutral-speaking false positives, macro F1, switches, uncertain rate, coverage, decision latency, inference P95, FPS, all recommendation guardrails, and a single selected candidate. Selection is allowed only among candidates passing every guardrail; otherwise result is `NOT_RECOMMENDED_FOR_MERGE` with `selectedMouthWeight: null`.

- [ ] **Step 5: Add deterministic output regression and commit**

Run the CLI twice and assert deep-equal parsed JSON. Test that mutating a fixture frame changes at least one relevant result, proving the runner is not returning hard-coded metrics.

```powershell
git add _source-v16-6-13/experiments/speaking-dual-routing/runtime-harness.mjs `
  _source-v16-6-13/experiments/speaking-dual-routing/run-ab.mjs `
  _source-v16-6-13/experiments/speaking-dual-routing/speaking-dual-routing-ab.test.mjs
git commit -m "test: measure speaking-aware evidence variants"
```

### Task 6: Implement 8/28 Dual Uncertainty Router with TDD

**Files:**
- Create: `_source-v16-6-13/experiments/speaking-dual-routing/uncertainty-router.mjs`
- Modify: `_source-v16-6-13/experiments/speaking-dual-routing/speaking-dual-routing-ab.test.mjs`

**Interfaces:**
- Produces: `UNCERTAINTY_REASONS`
- Produces: `routeUncertainty(input): RoutingResult`
- Input: `{ timestamp, top1: { emotion, confidence }, top2: { emotion, confidence }, confidenceMargin, faceQuality, qualityFlags, trackingConfidence, presenceConfidence, yaw, temporalConsistency, facePresent, frameValid }`
- Output: `{ uncertaintyReason, currentEmotion, allowTemporalUpdate, diagnostic }`

- [ ] **Step 1: Write route precedence RED tests**

Use hand-built inputs and assert:

```js
// Good quality + margin 0.03 -> AMBIGUOUS_EMOTION, allowTemporalUpdate true, currentEmotion null.
// sideFace/dark/blurry/possibleOcclusion/landmarkIncomplete/facePresent false/frameValid false -> LOW_INPUT_QUALITY.
// LOW_INPUT_QUALITY wins even if margin is also small.
// Good quality + margin above threshold + consistent history -> NONE with top1 emotion.
// null tracking/presence fields do not trigger LOW_INPUT_QUALITY.
// LOW_INPUT_QUALITY returns currentEmotion null even when previous reliable emotion exists outside the input.
```

Run focused test. Expected RED: missing `uncertainty-router.mjs`.

- [ ] **Step 2: Implement minimum explicit routing**

Use the existing severe quality flag set:

```js
const SEVERE_FLAGS = new Set([
  "sideFace", "dark", "backlit", "blurry", "landmarkIncomplete", "possibleOcclusion",
]);
```

First return LOW_INPUT_QUALITY when face/frame validity or a severe flag fails. Only compare tracking/presence when the caller supplies a finite value; `null` remains `null` in diagnostics. Then return AMBIGUOUS_EMOTION for a small production-compatible margin or sustained temporal competition. Otherwise return NONE. Do not create an ML model or tune emotion thresholds.

- [ ] **Step 3: Test diagnostic schema and privacy**

Assert the diagnostic has exactly timestamp, top1, top2, confidenceMargin, faceQuality, trackingConfidence, presenceConfidence, yaw, temporalConsistency, and uncertaintyReason. Recursively reject media/coordinate keys and non-finite supplied numbers. Assert input objects remain unchanged.

- [ ] **Step 4: Verify GREEN and commit**

```powershell
& $node experiments/speaking-dual-routing/speaking-dual-routing-ab.test.mjs
git add _source-v16-6-13/experiments/speaking-dual-routing/uncertainty-router.mjs `
  _source-v16-6-13/experiments/speaking-dual-routing/speaking-dual-routing-ab.test.mjs
git commit -m "feat: add dual uncertainty routing experiment"
```

### Task 7: Run the 8/28 Current vs Dual-Routing A/B

**Files:**
- Modify: `_source-v16-6-13/experiments/speaking-dual-routing/run-ab.mjs`
- Modify: `_source-v16-6-13/experiments/speaking-dual-routing/speaking-dual-routing-ab.test.mjs`

**Interfaces:**
- Produces: `runDualRoutingExperiment({ fixture, hooks, dualRouting }): ExperimentRun`
- CLI emits one line beginning `DUAL_ROUTING_AB_RESULT ` followed by JSON.

- [ ] **Step 1: Write Task 2 isolation RED test**

Assert both A and B call the same production emotion path with mouth weight `1.0`, use the current production mouth guard, and receive byte-identical blendshape inputs. The only difference may be how the candidate/quality result is routed after scoring. Before implementing the dual run, expect missing export.

- [ ] **Step 2: Implement quality-first and ambiguity verification paths**

For B, LOW_INPUT_QUALITY frames skip blendshape/emotion histories and produce `predictedEmotion: null`. AMBIGUOUS_EMOTION frames can update the existing temporal verification history but remain `currentEmotion: null` until the current 400ms/vote/dwell rules resolve them. NONE frames follow the current stabilizer. Clear histories for Face Lost and at Re-acquire start.

For A, retain the present current behavior in the harness, including its last-stable display semantics, solely as the control measurement. Do not modify production code.

- [ ] **Step 3: Add specialized metric assertions**

Assert the output separately reports AMBIGUOUS count, LOW_INPUT_QUALITY count, verified ambiguous accuracy, correct/incorrect low-quality rejects, rejection precision, valid false rejection rate, coverage, false emotion rate, switches, inference latency, and FPS. Assert quality/transition frames do not enter confusion denominators.

- [ ] **Step 4: Run and evaluate the A/B**

```powershell
& $node experiments/speaking-dual-routing/run-ab.mjs --task dual-routing
```

Apply every Task 2 guardrail. No passing candidate means `NOT_RECOMMENDED_FOR_MERGE`. Run twice and assert deterministic output.

- [ ] **Step 5: Verify focused suite and commit**

```powershell
& $node experiments/speaking-dual-routing/speaking-dual-routing-ab.test.mjs
git add _source-v16-6-13/experiments/speaking-dual-routing/run-ab.mjs `
  _source-v16-6-13/experiments/speaking-dual-routing/speaking-dual-routing-ab.test.mjs
git commit -m "test: compare dual uncertainty routing"
```

### Task 8: Full Verification, Source-Only Delivery, and Draft PR

**Files:**
- Verify only: `_source-v16-6-13/app.js`
- Verify only: `_source-v16-6-13/sw.js`
- Verify only: `.github/workflows/manual-deploy-gh-pages.yml`
- No runtime file modifications expected.

**Interfaces:**
- Produces: exact final test counts, two A/B JSON results, Git evidence, pushed source-only branch, Draft PR.

- [ ] **Step 1: Run focused experiment evidence**

```powershell
& $node experiments/speaking-dual-routing/speaking-dual-routing-ab.test.mjs
& $node experiments/speaking-dual-routing/run-ab.mjs --task speaking
& $node experiments/speaking-dual-routing/run-ab.mjs --task dual-routing
```

Record exact assertion/pass counts and both complete JSON lines.

- [ ] **Step 2: Run the complete root regression suite**

Repeat Task 1 Step 2. The existing count must remain 397/397 unless a pre-existing test's assertion count legitimately changes; no root test is planned to change.

- [ ] **Step 3: Run remaining verification**

```powershell
& $node --check app.js
& $node --check sw.js
& $node diag-run.mjs
& $node test-release-guards.mjs
& $node test-offline-package.mjs
git diff --check c70ff2de9d44fa122c83eace6b2712b5afa3ab8b..HEAD
git status --short --branch
```

Also verify:

```powershell
git diff --quiet c70ff2de9d44fa122c83eace6b2712b5afa3ab8b -- `
  _source-v16-6-13/app.js _source-v16-6-13/sw.js _source-v16-6-13/manifest.webmanifest `
  _source-v16-6-13/face_landmarker.task _source-v16-6-13/mediapipe `
  .github/workflows/manual-deploy-gh-pages.yml
```

Expected: exit 0, proving runtime/PWA/model/workflow are unchanged.

- [ ] **Step 4: Recheck model, CSV headers, deployment trigger, and remote gh-pages**

Confirm MediaPipe string `0.10.35`, model SHA-256 `64184E229B263107BC2B804C6625DB1341FF2BB731874B0BCC2FE6544E0BC9FF`, exact existing CSV header literals, and sole workflow trigger `workflow_dispatch`. Run `git ls-remote origin refs/heads/gh-pages` and confirm SHA remains `f90549422ae950f19d6baa71dbecda94daf97cd5`.

- [ ] **Step 5: Commit any final test-only adjustments**

Only if uncommitted experiment files remain:

```powershell
git add _source-v16-6-13/experiments/speaking-dual-routing `
  _source-v16-6-13/fixtures/speaking-dual-routing-ab-v1.json
git commit -m "test: finalize speaking dual-routing benchmark"
```

Do not add runtime files, generated logs, deployment artifacts, or unrelated files.

- [ ] **Step 6: Push the source-only branch and create Draft PR**

```powershell
git push -u origin agent/speaking-dual-routing-ab-20260827-28
```

Create exactly one Draft PR with base `agent/unified-regression-benchmark`, head `agent/speaking-dual-routing-ab-20260827-28`, and title `test: evaluate speaking evidence and dual uncertainty routing`. Do not mark Ready, merge, or run workflows.

- [ ] **Step 7: Final report and stop**

Report sections A-F from the user specification, label all metrics as synthetic fixture evidence, state whether each Task is `MERGE_RECOMMENDED` or `NOT_RECOMMENDED_FOR_MERGE`, list exact commands/counts, confirm no deployment, and recommend exactly one next validation item. iPhone Safari, Android, real camera, exposure, performance, heat, Add to Home Screen, and airplane-mode offline restart remain `待實機確認`.

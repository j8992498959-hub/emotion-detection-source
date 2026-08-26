# Unified Deterministic Regression Benchmark Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add one immutable 26-scenario synthetic benchmark and a pure metrics engine that can compare future A/B runs without changing the production emotion runtime.

**Architecture:** A JSON fixture owns ordered timestamped inputs and expected outcomes. A DOM-free ES module validates the fixture, computes classification/temporal/performance metrics, and rejects incompatible A/B runs; one Node VM regression test drives the existing `app.js` test hooks and emits a machine-readable current-candidate result.

**Tech Stack:** Node.js ES modules, built-in `assert`, JSON fixtures, existing `app.js` VM test hooks, GitHub Actions YAML.

**Spec:** `_source-v16-6-13/docs/superpowers/specs/2026-08-26-unified-regression-benchmark-design.md`

## Global Constraints

- Work only on `agent/unified-regression-benchmark` in the existing isolated worktree based on `243d5faf0a0937dd66ed322d012cd4cec9abcf5e`.
- `_source-v16-6-13/` remains the only source of truth.
- Do not modify `app.js`, `sw.js`, MediaPipe 0.10.35, `face_landmarker.task`, emotion rules, thresholds, CSV schemas, PWA assets, or Service Worker behavior.
- The workflow change is exactly one added test filename: `test-unified-regression-benchmark.mjs`.
- Do not run deployment, modify or push `gh-pages`, set any PR Ready, or merge.
- Cases `background-noise` and `face-voice-conflict` remain `NOT_EVALUATED_VOICE_PIPELINE`; do not fabricate Voice predictions or confidence.
- Fixture data contains no image, audio, video, pixel, canvas, blob, base64, landmark coordinate, microphone recording, or raw media payload.

---

### Task 1: Fixture Contract and Validation RED/GREEN

**Files:**
- Create: `_source-v16-6-13/test-unified-regression-benchmark.mjs`
- Create: `_source-v16-6-13/benchmark-metrics.mjs`

**Interfaces:**
- Produces: `REQUIRED_SCENARIO_IDS: readonly string[]`
- Produces: `EMOTION_CLASSES: readonly ["neutral", "happy", "angry", "sad"]`
- Produces: `validateBenchmarkFixture(fixture: object): true` or throws `Error`

- [ ] **Step 1: Write the first failing import and contract test**

Create the test file with a literal minimal valid 26-scenario fixture builder and import the missing module:

```js
import assert from "node:assert/strict";
import {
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

assert.deepEqual([...EMOTION_CLASSES], ["neutral", "happy", "angry", "sad"]);
assert.deepEqual([...REQUIRED_SCENARIO_IDS], EXPECTED_IDS);
```

- [ ] **Step 2: Run focused test and record expected RED**

Run:

```powershell
& "C:\Users\user\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe" test-unified-regression-benchmark.mjs
```

Expected: exit 1 with `ERR_MODULE_NOT_FOUND` for `benchmark-metrics.mjs`. This is the proof that adding the module is the production change that makes the test pass.

- [ ] **Step 3: Implement the validation boundary**

Create `benchmark-metrics.mjs` with frozen constants, recursive finite-number and forbidden-key validation, exact ordered-ID validation, timestamp monotonicity, label/outcome/status checks, and Voice status enforcement. The exported function must return `true` and must not mutate input:

```js
export const EMOTION_CLASSES = Object.freeze(["neutral", "happy", "angry", "sad"]);
export const REQUIRED_SCENARIO_IDS = Object.freeze([
  "neutral", "happy", "angry", "sad", "neutral-speaking", "happy-speaking",
  "angry-speaking", "sad-speaking", "subtle-smile", "slow-smile", "rapid-smile",
  "mouth-movement-only", "brow-movement-only", "blink", "side-left", "side-right",
  "slight-side-movement", "low-light", "backlight", "blur-camera-movement",
  "mouth-occlusion", "eye-occlusion", "face-lost", "face-reacquire",
  "background-noise", "face-voice-conflict",
]);
const OUTCOMES = new Set(["emotion", "uncertain", "quality-blocked", "face-lost", "reacquired", "not-evaluated"]);
const FORBIDDEN_KEYS = /^(image|images|audio|video|pixels?|canvas|blob|base64|landmarks?|coordinates?|x|y|z)$/i;

export function validateBenchmarkFixture(fixture) {
  if (!fixture || fixture.schemaVersion !== 1 || fixture.benchmarkId !== "emotion-unified-regression-v1") {
    throw new Error("Unsupported benchmark identity");
  }
  const ids = fixture.scenarios?.map((scenario) => scenario.id) ?? [];
  if (JSON.stringify(ids) !== JSON.stringify(REQUIRED_SCENARIO_IDS)) throw new Error("Scenario order mismatch");
  // Recursively reject forbidden keys and non-finite numbers; then validate every scenario contract.
  return true;
}
```

- [ ] **Step 4: Extend validation tests with hand-built failures**

Add assertions that a valid literal fixture returns `true`, and these mutations throw with matching messages:

```js
assert.throws(() => validateBenchmarkFixture(withDuplicateId), /Scenario order mismatch/);
assert.throws(() => validateBenchmarkFixture(withNonMonotonicTimestamps), /timestamps/);
assert.throws(() => validateBenchmarkFixture(withImagePayload), /Forbidden payload key/);
assert.throws(() => validateBenchmarkFixture(withVoiceMarkedEvaluated), /Voice-dependent/);
assert.throws(() => validateBenchmarkFixture(withNaN), /finite/);
```

- [ ] **Step 5: Run focused test to GREEN and commit**

Run the focused command until every validation assertion passes, then:

```powershell
git add _source-v16-6-13/benchmark-metrics.mjs _source-v16-6-13/test-unified-regression-benchmark.mjs
git commit -m "test: define unified benchmark contract"
```

### Task 2: Metrics Engine RED/GREEN

**Files:**
- Modify: `_source-v16-6-13/test-unified-regression-benchmark.mjs`
- Modify: `_source-v16-6-13/benchmark-metrics.mjs`

**Interfaces:**
- Consumes: validated fixture and one result per ordered scenario.
- Produces: `computeBenchmarkMetrics(fixture, scenarioResults): BenchmarkRun`
- Produces: `compareBenchmarkRuns(control, experiment): BenchmarkComparison`

`scenarioResults` entries use this exact shape:

```js
{
  id, evaluationStatus, expectedOutcome, expectedEmotion,
  predictedEmotion, firstStableAtMs, scenarioStartAtMs,
  emotionSwitchCount, faceLostCount, reacquireLatenciesMs,
  inferenceSamplesMs, fps
}
```

- [ ] **Step 1: Add a literal metrics RED test**

Use four evaluated classification results and one unsupported result. Hand-derive the expected values: neutral→neutral, happy→happy, angry→uncertain, sad→happy yields confusion rows `neutral:[1,0,0,0]`, `happy:[0,1,0,0]`, `angry:[0,0,0,0]`, `sad:[0,1,0,0]`; coverage `0.75`; uncertain rate `0.25`; FP `1`; FN `2`; per-class and macro F1 are asserted as numeric literals. Also assert first acquisition is not a switch and P95 uses linear interpolation.

```js
const metrics = computeBenchmarkMetrics(metricFixture, literalResults);
assert.deepEqual(metrics.confusionMatrix.neutral, { neutral: 1, happy: 0, angry: 0, sad: 0 });
assert.deepEqual(metrics.confusionMatrix.sad, { neutral: 0, happy: 1, angry: 0, sad: 0 });
assert.equal(metrics.decisionCoverage, 0.75);
assert.equal(metrics.uncertainRate, 0.25);
assert.equal(metrics.falsePositiveCount, 1);
assert.equal(metrics.falseNegativeCount, 2);
assert.equal(metrics.emotionSwitchCount, 1);
```

Run focused test. Expected RED: `computeBenchmarkMetrics` is not exported.

- [ ] **Step 2: Implement pure statistics and classification metrics**

Implement non-mutating `mean`, linear-interpolation `percentile`, `round`, fixed four-class confusion rows, TP/FP/FN, `2TP / (2TP + FP + FN)` per-class F1, four-class macro F1, coverage, abstention, global FP/FN, temporal counts, inference mean/P95, decision latency mean/P95, FPS mean, and Re-acquire last/mean/P95. Reject missing or duplicate result IDs, changed expected labels, fabricated unsupported Voice data, and incomplete per-category frame schemas instead of inserting zeros.

- [ ] **Step 3: Add and satisfy A/B compatibility RED tests**

Build two valid runs from the same contract and assert exact deltas. Then mutate benchmark ID, ordered IDs, expected outcomes, and evaluation statuses one at a time and assert `compareBenchmarkRuns` throws `/Incompatible benchmark runs/`.

```js
const comparison = compareBenchmarkRuns(control, experiment);
assert.equal(comparison.delta.macroF1, experiment.macroF1 - control.macroF1);
assert.equal(comparison.delta.falsePositiveCount, experiment.falsePositiveCount - control.falsePositiveCount);
assert.throws(() => compareBenchmarkRuns(control, { ...experiment, benchmarkId: "other" }), /Incompatible/);
```

- [ ] **Step 4: Verify GREEN and commit**

```powershell
& "C:\Users\user\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe" test-unified-regression-benchmark.mjs
git add _source-v16-6-13/benchmark-metrics.mjs _source-v16-6-13/test-unified-regression-benchmark.mjs
git commit -m "feat: add deterministic benchmark metrics"
```

### Task 3: Immutable 26-Scenario Fixture and Existing-Pipeline Runner

**Files:**
- Create: `_source-v16-6-13/fixtures/unified-regression-benchmark.json`
- Modify: `_source-v16-6-13/test-unified-regression-benchmark.mjs`

**Interfaces:**
- Consumes: existing `window.__emotionAppTestHooks` only.
- Produces: one ordered `scenarioResults` array passed to `computeBenchmarkMetrics`.
- Produces: stdout line `UNIFIED_BENCHMARK_METRICS {json}`.

- [ ] **Step 1: Add fixture-presence and exact-contract RED assertions**

Before creating the fixture, make the test load `fixtures/unified-regression-benchmark.json`, validate it, snapshot `JSON.stringify(fixture)`, and assert all 26 exact IDs/statuses. Run focused test; expected RED is `ENOENT` for the missing fixture.

- [ ] **Step 2: Create deterministic fixture**

Create the JSON using the exact spec schema. Classification frames use existing MediaPipe blendshape names and timestamped 10 FPS samples long enough to satisfy the existing 400ms/5-vote/300ms stabilizer. Use these behavioral patterns:

- neutral and blink: strong `_neutral`, no emotional region corroboration;
- Happy variants: bilateral `mouthSmile` plus bilateral `cheekSquint`; speaking variants vary `jawOpen` while retaining cheek evidence;
- Angry variants: bilateral `browDown` plus `mouthPress`/`noseSneer`; speaking varies `jawOpen` without removing brow evidence;
- Sad variants: `browInnerUp` plus bilateral `mouthFrown`/`mouthLowerDown`; speaking varies `jawOpen` while retaining brow evidence;
- mouth-only: establish neutral first, then vary `jawOpen`, `mouthLowerDown`, and `mouthPucker` without cheek/eye/brow corroboration;
- brow-only: moderate brow movement without matching mouth evidence and expected `uncertain`;
- side/lighting/blur/occlusion: `qualityScore` plus the existing flags `sideFace`, `dark`, `backlit`, `blurry`, `landmarkIncomplete`, `possibleOcclusion`;
- Face Lost/Re-acquire: explicit timestamped events; use boolean `landmarksStable`, never coordinates;
- Voice cases: empty frame arrays, `expectedEmotion: null`, `expectedOutcome: "not-evaluated"`, and `evaluationStatus: "NOT_EVALUATED_VOICE_PIPELINE"`.

- [ ] **Step 3: Add real production-hook runner and behavioral assertions**

Load `app.js` in the same VM harness as existing regression tests. For each classification scenario, reset state, use fresh `{ blendshapeHistory, emotionHistory, stabilizer }`, and for every accepted frame call, in order:

```js
hooks.pushBlendshapeHistory(context.blendshapeHistory, frame.blendshapes, frame.atMs, 400);
const medianBlendshapes = hooks.medianFilterBlendshapes(context.blendshapeHistory, frame.atMs, 400);
const raw = hooks.normalizeRawScores(hooks.blendshapesToExpressions(medianBlendshapes));
const smoothedRaw = hooks.smoothRawScores(raw, 1, frame.atMs);
const percentages = hooks.toRoundedPercentages(smoothedRaw, hooks.RAW_EMOTIONS);
const calibration = hooks.calibrateEmotion(smoothedRaw, percentages, { trust: 1, multipleFaces: false, isSideFace: false });
const mouthOnly = hooks.computeMouthOnlyActivation(context.blendshapeHistory, frame.atMs, 400);
const guard = hooks.applyMouthOnlyGuard(calibration.decision, mouthOnly, context.stabilizer.currentDecision);
if (!guard.blocked) hooks.pushEmotionHistory(context.emotionHistory, calibration.primaryScores, frame.atMs, 400);
const stable = hooks.advanceEmotionStability(context.stabilizer, {
  candidate: guard.decision,
  scores: Object.fromEntries(Object.entries(hooks.medianFilterScores(context.emotionHistory, frame.atMs, 400) || calibration.primaryScores).map(([key, value]) => [key, Math.round(value * 100)])),
  now: frame.atMs,
  allowUpdate: !guard.blocked,
});
context.stabilizer = stable.stabilizer;
```

Count only stable changes after the first stable decision as switches. Quality-blocked scenarios must leave all temporal arrays empty. Face Lost must clear filled histories. Re-acquire must clear histories at transition, with completion latency computed from the lost event to the first `allowEmotionUpdate: true` event. Compare the fixture snapshot before/after to prove immutability.

- [ ] **Step 4: Assert honest unsupported and current-run outputs**

Assert exactly 26 total, 2 unsupported, Voice cases excluded from classification denominators, all seven severe quality cases blocked, mouth-only never switches to Happy/Sad, Face Lost and Re-acquire histories clear, every class has a metrics row, and stdout has exactly one `UNIFIED_BENCHMARK_METRICS` line.

- [ ] **Step 5: Run focused test to GREEN and commit**

```powershell
& "C:\Users\user\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe" test-unified-regression-benchmark.mjs
git add _source-v16-6-13/fixtures/unified-regression-benchmark.json _source-v16-6-13/test-unified-regression-benchmark.mjs
git commit -m "test: add unified emotion regression fixture"
```

### Task 4: Workflow Discovery Contract and Testing Documentation

**Files:**
- Modify: `.github/workflows/manual-deploy-gh-pages.yml`
- Modify: `_source-v16-6-13/TESTING.md`

**Interfaces:**
- Consumes: release guard's automatic discovery of every top-level `test-*.mjs`.
- Produces: the new benchmark included in manual verification without any deployment behavior change.

- [ ] **Step 1: Run release guard to capture expected RED**

```powershell
& "C:\Users\user\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe" test-release-guards.mjs
```

Expected: one failure naming missing `test-unified-regression-benchmark.mjs`; trigger, permissions, allowlist, staging verifier, MediaPipe, and CSV checks still pass.

- [ ] **Step 2: Make the only approved workflow change**

Insert exactly this one line after `test-baseline-normalization-ab.mjs` in `TESTS`:

```yaml
            "test-unified-regression-benchmark.mjs"
```

Do not change trigger, permissions, stages, runtime allowlist, or deployment step.

- [ ] **Step 3: Document command and definitions**

Append a focused `Unified deterministic regression benchmark` section to `TESTING.md` that lists the Node command, 26 scenarios, two Voice cases as `NOT_EVALUATED_VOICE_PIPELINE`, metric definitions, synthetic-only evidence boundary, and machine-readable output prefix. Update the full regression count only after Task 5 provides the exact number.

- [ ] **Step 4: Verify release guard GREEN and commit**

```powershell
& "C:\Users\user\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe" test-release-guards.mjs
git diff -- .github/workflows/manual-deploy-gh-pages.yml
git add .github/workflows/manual-deploy-gh-pages.yml _source-v16-6-13/TESTING.md
git commit -m "ci: verify unified regression benchmark"
```

### Task 5: Full Verification, Exact Counts, and Source-Only Delivery

**Files:**
- Modify: `_source-v16-6-13/TESTING.md` only if the exact total documented in Task 4 needs correction.

**Interfaces:**
- Produces: exact verification evidence, clean worktree, unchanged `gh-pages`, pushed source branch, and one Draft PR.

- [ ] **Step 1: Verify pre-test worktree state and remote Pages SHA**

```powershell
git status --short
git ls-remote origin refs/heads/gh-pages
```

Record the SHA and confirm only intended committed changes exist.

- [ ] **Step 2: Run the full Node regression suite**

From `_source-v16-6-13`, run every workflow test in order, including the new benchmark, plus `diag-run.mjs`. Record each command's exact pass count and sum the regression total without counting syntax checks or diagnostics as assertions.

- [ ] **Step 3: Run syntax, release, offline, and faithful staging checks**

```powershell
& $node --check app.js
& $node --check sw.js
& $node test-release-guards.mjs
& $node test-offline-package.mjs
```

Faithfully copy only the workflow `RUNTIME_FILES` and `RUNTIME_DIRS` into a new temporary directory, run `node test-offline-package.mjs <temp-release-dir>`, record `63/63`, then remove only that temporary directory.

- [ ] **Step 4: Verify whitespace and no generated repository files**

Run `git diff --check`. If the only output is the known 34 warnings in the two unchanged vendored MediaPipe loaders, rerun the check excluding those two exact paths and require exit 0. Then require `git status --short` to be clean.

- [ ] **Step 5: Confirm invariants**

Verify MediaPipe remains `0.10.35`, model SHA-256 remains the repository's guarded value, existing validation/test-log CSV headers remain unchanged through release guards, workflow trigger remains only `workflow_dispatch`, no deploy run occurred, and `git ls-remote origin refs/heads/gh-pages` returns the same SHA recorded in Step 1.

- [ ] **Step 6: Push and create one Draft PR**

Push `agent/unified-regression-benchmark`. Before creating a PR, query existing PRs for the same head; update/reuse an existing Draft if present, otherwise create one Draft with base `agent/manual-deploy-verification-staging-contract`. Do not mark Ready, merge, or run Actions. Verify URL, Draft status, base/head, and head SHA afterward.

- [ ] **Step 7: Final dated report**

Report a timeline distinguishing `[8/15｜已完成]` staging-contract work from `[8/26｜已完成]` benchmark work, exact commands/counts, synthetic metrics, unchanged PWA/CSV/model/Pages facts, all real-device items as `待實機確認`, and `尚未部署`. Include a copyable `給下一個 Codex 任務的交接` block.

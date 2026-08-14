# Baseline Normalization A/B Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Compare Raw Blendshape, current baseline subtraction, and a targeted normalized baseline delta on the same deterministic timestamp fixture, reject speaking from baseline calibration, and enable normalized deltas only when measured synthetic regression results improve.

**Architecture:** Keep MediaPipe 0.10.35 and the existing weighted emotion pipeline. Run Raw, current subtraction, and targeted normalized delta in a test-only A/B adapter so an unproven transform cannot affect runtime. Use a calibration-only 400 ms timestamp history to detect mouth-only motion without contaminating the tracking history, then make the existing calibration quality gate reject speaking.

**Tech Stack:** Plain JavaScript PWA, MediaPipe Tasks Vision 0.10.35, Node.js VM regression tests, deterministic JSON fixtures, Service Worker cache.

## Global Constraints

- The authoritative runtime source remains `_source-v16-6-13/`.
- Do not replace or retrain MediaPipe 0.10.35 or `face_landmarker.task`.
- Do not alter emotion weights, `browInnerUp`, distance thresholds, existing validation CSV, or test-log CSV.
- Preserve PWA, iPhone Safari `playsinline`, offline runtime/model files, Service Worker, camera fallback, and CSV behavior.
- Side face, low light, backlight, blur, occlusion, Face Lost, and unstable Re-acquire frames must not build baseline or enter tracking temporal history.
- Speaking must not build baseline; calibration-only motion history uses the existing 400 ms timestamp window.
- Fixture and diagnostics contain only text, timestamps, numbers, blendshape scores, and quality flags; no image, audio, pixels, canvas, blob, base64, or landmark coordinates.
- Keep the experiment only if normalized delta improves false positives or Neutral accuracy by at least 20% relative to the worse retained comparator, without a material regression in uncertain rate, P95 latency, or FPS.
- Do not change, merge, or push `gh-pages`; do not run any deployment workflow.

---

### Task 1: Deterministic Baseline A/B Fixture and RED Contract

**Files:**
- Create: `_source-v16-6-13/fixtures/baseline-normalization-ab.json`
- Create: `_source-v16-6-13/test-baseline-normalization-ab.mjs`

**Interfaces:**
- Consumes: existing `windowMs`, quality flags, blendshape naming, classifier hooks, and timestamp stabilizer from `app.js`.
- Produces: `BASELINE_AB_METRICS` JSON with Raw, subtraction, and normalized results for accuracy, per-emotion false positives, uncertain rate, switch count, first-stable latency, mean/P95 inference latency, and FPS.

- [x] **Step 1: Create a fixed personal-baseline fixture**

  Add literal hand-authored baseline samples and timestamped scenarios for Neutral, Happy, Angry, Sad, Neutral speaking, Happy speaking, left/right side face, low light, backlight, mouth/eye occlusion, Face Lost, and Re-acquire. Give every processable frame an explicit expected label and synthetic `inferenceMs`; quality-only events contain only numeric quality values and text flags.

- [x] **Step 2: Write formula and scope tests before production code**

  Assert the wished-for API:

  ```js
  applyBlendshapeNeutralBaseline(frame, baseline, "raw")
  applyBlendshapeNeutralBaseline(frame, baseline, "subtracted")
  applyBlendshapeNeutralBaseline(frame, baseline, "normalizedDelta")
  ```

  Use literal expected values to prove normalized mouth/eye/brow coefficients equal `max(0, current - baseline) / max(0.000001, 1 - baseline)`, current subtraction remains `max(0, current - baseline - 0.04)`, and a non-target coefficient remains on current subtraction in normalized mode.

- [x] **Step 3: Write speaking calibration RED tests**

  Assert `evaluateCalibrationQuality({ qualityScore: 0.9, qualityFlags: [], faceCount: 1, speaking: true })` rejects with reason `speaking`. Exercise the real calibration-history helper with 400 ms timestamped neutral-speaking samples, and assert side/lighting/occlusion-rejected frames do not enter it and Face Lost/Re-acquire clearing empties it.

- [x] **Step 4: Write the three-mode A/B runner and retention gate**

  Run all three modes over the same fixture using real scoring/stability helpers. Count first stable emotion as acquisition, not a switch. Assert normalized mode has at least the required improvement, still recognizes true Happy/Angry/Sad and Happy-speaking evidence, and does not materially regress uncertain rate, P95 latency, or FPS.

- [x] **Step 5: Run the focused test and verify RED**

  Run:

  ```powershell
  & $node test-baseline-normalization-ab.mjs
  ```

  Expected: non-zero exit because explicit transform modes and speaking calibration-history behavior do not yet exist.

### Task 2: Minimal Targeted Normalization and Speaking-safe Calibration

**Files:**
- Modify: `_source-v16-6-13/app.js`
- Test: `_source-v16-6-13/test-baseline-normalization-ab.mjs`

**Interfaces:**
- Consumes: `normalizeBlendshapeMap`, `NEUTRAL_BLENDSHAPE_MARGIN`, `TEMPORAL_WINDOW_MS`, `computeMouthOnlyActivation`, and `clearTemporalHistories`.
- Produces: `advanceCalibrationMouthHistory` and a `speaking` calibration-quality reason; production keeps current subtraction because the RED A/B run measured 0% FP and Neutral-accuracy improvement.

- [x] **Step 1: Keep the A/B transform test-only after retention failure**

  Preserve the exact Raw/current-subtraction/targeted-normalized formulas in the deterministic regression runner. Do not add a runtime mode or thread it through scoring because the pre-implementation A/B result did not meet the approved 20% retention gate.

- [x] **Step 2: Add calibration-only timestamp history**

  Add `state.calibrationMouthHistory`. A helper accepts a calibration frame only when the existing visual quality gate passes, prunes it by the 400 ms timestamp window, and computes mouth-only activation from real blendshape history. Reset it on calibration start/finish/clear and through the same Face Lost/stop/camera/re-acquire temporal clearing path.

- [x] **Step 3: Reject speaking from calibration**

  Add the `speaking` input to `evaluateCalibrationQuality`. In the real detection path, compute visual quality first, advance the calibration-only history only for visually accepted frames, then reject/reset baseline collection when mouth-only activation is active. Do not add calibration frames to the tracking blendshape/emotion histories.

- [x] **Step 4: Run focused test and verify GREEN**

  Run:

  ```powershell
  & $node test-baseline-normalization-ab.mjs
  ```

  Expected: all focused assertions pass and `BASELINE_AB_METRICS` prints the three measured synthetic modes.

### Task 3: PWA Cache and Documentation Consistency

**Files:**
- Modify: `_source-v16-6-13/app.js`
- Modify: `_source-v16-6-13/sw.js`
- Modify: `_source-v16-6-13/TESTING.md`
- Test: `_source-v16-6-13/test-baseline-normalization-ab.mjs`
- Test: `_source-v16-6-13/test-timestamp-speech-diagnostics.mjs`
- Test: `_source-v16-6-13/test-release-guards.mjs`
- Test: `_source-v16-6-13/test-offline-package.mjs`

**Interfaces:**
- Consumes: current `emotion-mvp-v16-6-13-offline-3` cache contract and existing exact CSV headers.
- Produces: matching `emotion-mvp-v16-6-13-offline-4` cache names and accurate test-count documentation.

- [x] **Step 1: Add the cache consistency assertion**

  Change the focused test expectation first so it requires the same new cache name in `app.js` and `sw.js`; run it and observe the expected failure before editing the cache constants.

- [x] **Step 2: Update both cache constants minimally**

  Bump only the shared cache name in `app.js` and `sw.js`. Do not alter the manifest, local MediaPipe bundle, model, runtime allowlist, or workflow.

- [x] **Step 3: Update testing documentation**

  Document the new focused command, the baseline mode definitions, speaking exclusion, synthetic-only metric boundary, and correct existing timestamp test count. Do not claim physical-device verification.

- [x] **Step 4: Run focused PWA/CSV guards**

  Run timestamp/speech diagnostics, release guards, offline package, and the new baseline A/B test. Verify MediaPipe remains 0.10.35 and existing validation/test-log CSV headers are byte-for-byte unchanged.

### Task 4: Full Verification and Draft Delivery

**Files:**
- Verify all modified files only; do not touch `.github/workflows/manual-deploy-gh-pages.yml` or `gh-pages`.

**Interfaces:**
- Consumes: all project test commands and the pushed feature branch.
- Produces: committed source-only branch and Draft PR against `agent/timestamp-speech-diagnostics-regression`.

- [x] **Step 1: Run every Node regression and syntax/diagnostic check**

  Run all eleven existing test scripts, the new baseline A/B script, `node --check app.js`, and `diag-run.mjs`. Record every exact pass count and any diagnostic limitation.

- [x] **Step 2: Audit protected artifacts and Git state**

  Confirm MediaPipe version/model hash, manifest and existing CSV headers, `workflow_dispatch`-only deployment, no runtime media payload in fixture/exports, `git diff --check`, and remote `gh-pages` still at `f90549422ae950f19d6baa71dbecda94daf97cd5`.

- [x] **Step 3: Commit only intended files**

  Stage explicit paths and commit with a terse message. Verify the main checkout still has only its pre-existing untracked `AGENTS.md`, and all prior worktrees remain registered.

- [x] **Step 4: Push and create a Draft PR**

  Push `agent/baseline-normalization-ab` and create a Draft PR with base `agent/timestamp-speech-diagnostics-regression`. Do not mark Ready, merge, run workflows, or deploy.

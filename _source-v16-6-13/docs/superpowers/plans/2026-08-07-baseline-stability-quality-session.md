# Baseline Stability Quality Session Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add quality-gated baseline calibration, camera warm-up, one coherent emotion stabilizer, landmark integrity gating, and event/session diagnostics on top of Draft PR #4.

**Architecture:** Keep MediaPipe, emotion weights, Re-acquire, blurScore, PWA shell, and CSV contracts intact. Add pure state helpers in `app.js`, exercise them with fixed JSON fixtures through the existing VM test hooks, then integrate one pre-decision capture gate and one post-candidate emotion stabilizer.

**Tech Stack:** Browser JavaScript, MediaPipe Tasks Vision 0.10.35, Node VM tests, JSON replay fixtures, Service Worker regression guards.

## Global Constraints

- Base commit is `6eb482ef531c8f1a38d265d5e08466f8eb07277e` from `agent/self-contained-offline-package`.
- Do not modify the MediaPipe model, 52 blendshape weights, `browInnerUp 0.45`, distance thresholds, or CSV field order.
- Preserve local MediaPipe/WASM/model paths and offline Service Worker behavior.
- Store text and numeric diagnostics only; never store image or audio data.
- Do not modify, merge, or deploy `gh-pages`.
- Do not add adaptive thresholds without a fixed-fixture comparison proving improvement.

---

### Task 1: Fixed regression scenarios and landmark integrity

**Files:**
- Create: `_source-v16-6-13/fixtures/stability-quality-frames.json`
- Create: `_source-v16-6-13/test-stability-quality.mjs`
- Modify: `_source-v16-6-13/app.js`

**Interfaces:**
- Produces: `computeLandmarkIntegrity(landmarks) -> { score, overall, leftEye, rightEye, mouth, incomplete, possibleOcclusion }`
- Produces: `evaluateCalibrationQuality({ qualityScore, qualityFlags, faceCount }) -> { accepted, reasons }`
- Test utility: `makeLandmarks({ missing = [] })` returns a literal 478-point array and replaces named region indices with invalid coordinates.

- [ ] **Step 1: Add literal fixed scenarios**

```json
[
  { "id": "front-good", "facePresent": true, "faceLuma": 0.55, "frameLuma": 0.55, "yaw": 0.03 },
  { "id": "side-left", "facePresent": true, "yaw": 0.45 },
  { "id": "side-right", "facePresent": true, "yaw": -0.45 },
  { "id": "low-light", "facePresent": true, "faceLuma": 0.10, "frameLuma": 0.12 },
  { "id": "backlight", "facePresent": true, "faceLuma": 0.15, "frameLuma": 0.75 },
  { "id": "occlusion", "facePresent": true, "missingRegion": "mouth" },
  { "id": "face-lost", "facePresent": false },
  { "id": "rapid-switch", "emotions": ["happy", "angry", "happy", "angry", "happy"] }
]
```

- [ ] **Step 2: Write failing tests for integrity and calibration rejection**

```js
check("完整正臉可校正", h.evaluateCalibrationQuality({ qualityScore: 0.9, qualityFlags: [], faceCount: 1 }).accepted);
check("側臉不可校正", !h.evaluateCalibrationQuality({ qualityScore: 0.9, qualityFlags: ["sideFace"], faceCount: 1 }).accepted);
check("嘴部 landmark 嚴重缺失標為可能遮擋", h.computeLandmarkIntegrity(occludedLandmarks).possibleOcclusion);
```

- [ ] **Step 3: Run RED**

Run: `node test-stability-quality.mjs`
Expected: FAIL because the two production helpers are absent.

- [ ] **Step 4: Implement minimal pure helpers and export test hooks**

```js
function evaluateCalibrationQuality({ qualityScore, qualityFlags = [], faceCount = 0 } = {}) {
  const blocked = ["sideFace", "dark", "backlit", "blurry", "tooFar", "multiFace", "landmarkIncomplete", "possibleOcclusion"];
  const reasons = blocked.filter((flag) => qualityFlags.includes(flag));
  if (faceCount !== 1) reasons.push("faceCount");
  if (!(qualityScore >= 0.7)) reasons.push("qualityScore");
  return { accepted: reasons.length === 0, reasons: [...new Set(reasons)] };
}
```

- [ ] **Step 5: Run GREEN and existing quality tests**

Run: `node test-stability-quality.mjs && node test-accuracy.mjs && node test-blur.mjs`
Expected: all pass.

### Task 2: Warm-up and quality-gated two-second baseline

**Files:**
- Modify: `_source-v16-6-13/test-stability-quality.mjs`
- Modify: `_source-v16-6-13/app.js`

**Interfaces:**
- Produces: `CAPTURE_PHASES`
- Produces: `resolveCapturePhase({ now, warmupEndsAt, calibratingNeutral, recoveringCamera, reacquirePhase }) -> string`
- Produces: `createBaselineCalibrationSession({ mode, requiredMs })`
- Produces: `advanceBaselineCalibration(session, { now, qualityAccepted, signals, blendshapes }) -> { session, accepted, reset, complete }`

- [ ] **Step 1: Write failing warm-up and continuous-quality tests**

```js
check("暖機期間為 warming", h.resolveCapturePhase({ now: 900, warmupEndsAt: 1000 }) === "warming");
let session = h.createBaselineCalibrationSession({ mode: "auto", requiredMs: 2000 });
const good = (now) => ({ now, qualityAccepted: true, signals: { smile: 0.01 }, blendshapes: { _neutral: 0.9 } });
session = h.advanceBaselineCalibration(session, good(0)).session;
session = h.advanceBaselineCalibration(session, { now: 1000, qualityAccepted: false }).session;
const result = h.advanceBaselineCalibration(session, good(2100));
check("低品質會重置連續校正", result.complete === false && result.session.acceptedSince === 2100);
```

- [ ] **Step 2: Run RED**

Run: `node test-stability-quality.mjs`
Expected: FAIL because capture and baseline session helpers are absent.

- [ ] **Step 3: Implement pure session helpers**

```js
const CAPTURE_PHASES = Object.freeze({ warming: "warming", calibrating: "calibrating", recovering: "recovering", tracking: "tracking" });
function createBaselineCalibrationSession({ mode = "manual", requiredMs = 2000 } = {}) {
  return { mode, requiredMs, acceptedSince: null, samples: [], blendshapeSamples: [], resetCount: 0 };
}
```

- [ ] **Step 4: Integrate startCamera and detectEmotion**

Set `state.warmupEndsAt = performance.now() + 1000` after `video.play()`. Before any blendshape/history write, compute frame quality and capture phase; block updates during warm-up and automatically start quality-gated calibration only when no saved baseline exists.

- [ ] **Step 5: Run GREEN and Re-acquire tests**

Run: `node test-stability-quality.mjs && node test-reacquire.mjs && node test-maintenance.mjs`
Expected: all pass; Re-acquire still preserves a completed baseline.

### Task 3: Unified Median, Voting, Hysteresis, and Dwell stabilizer

**Files:**
- Modify: `_source-v16-6-13/test-stability-quality.mjs`
- Modify: `_source-v16-6-13/app.js`

**Interfaces:**
- Produces: `createEmotionStabilityState(options)`
- Produces: `advanceEmotionStability(stabilizer, { candidate, scores, now, allowUpdate }) -> { stabilizer, decision, switched, voteCount, medianConfidence }`
- `applyStableDecision(candidate, now, scores)` becomes the only production wrapper.

- [ ] **Step 1: Write failing behavior tests**

```js
const candidate = (key, confidence = 80) => ({ key, label: key, confidence, confidenceLevel: "高", isUncertain: false, auxiliary: "無", rawTop: {} });
let s = h.createEmotionStabilityState();
for (const [i, key] of ["happy", "angry", "happy", "angry", "happy"].entries()) {
  s = h.advanceEmotionStability(s, { candidate: candidate(key), scores: { happy: 80, angry: 80 }, now: i * 100 }).stabilizer;
}
check("快速交錯不切換", s.currentDecision === null);
let result;
for (let i = 0; i < 5; i++) {
  result = h.advanceEmotionStability(s, { candidate: candidate("happy"), scores: { happy: 80 }, now: 1000 + i * 100 });
  s = result.stabilizer;
}
check("5/7 加 300ms 後進入", result.decision.key === "happy");
```

- [ ] **Step 2: Run RED**

Run: `node test-stability-quality.mjs`
Expected: FAIL because unified stabilizer helpers are absent.

- [ ] **Step 3: Implement the state machine**

Use a seven-entry history, five matching votes, confidence median `>=55`, current-emotion exit score `<=42`, pending dwell `>=300ms`, and minimum switch hold `>=1200ms`. When `allowUpdate=false`, return the held decision without appending history.

- [ ] **Step 4: Replace old independent counter logic**

Initialize `state.emotionStabilizer`, have `applyStableDecision` call the new helper, and mirror `pendingDecisionCount` only for existing diagnostics. Do not retain a second voting or hysteresis state.

- [ ] **Step 5: Run GREEN and legacy stability tests**

Run: `node test-stability-quality.mjs && node test-compat.mjs && node test-accuracy.mjs`
Expected: new and legacy tests pass.

### Task 4: Runtime quality flags and capture gate integration

**Files:**
- Modify: `_source-v16-6-13/test-stability-quality.mjs`
- Modify: `_source-v16-6-13/app.js`

**Interfaces:**
- `computeQualityGate` consumes optional `landmarkScore` without changing legacy results when omitted.
- `computeQualityFlags` consumes `frameLuma`, `landmarkIntegrity` and returns `backlit`, `landmarkIncomplete`, `possibleOcclusion` as warranted.

- [ ] **Step 1: Add failing left/right, low-light, backlight, and occlusion fixture assertions**

```js
const leftFlags = h.computeQualityFlags({ yaw: -0.45 });
const rightFlags = h.computeQualityFlags({ yaw: 0.45 });
const backlitFlags = h.computeQualityFlags({ faceLuma: 0.15, frameLuma: 0.75 });
const lowLightFlags = h.computeQualityFlags({ faceLuma: 0.10, frameLuma: 0.12 });
check("左右側臉都阻擋", leftFlags.includes("sideFace") && rightFlags.includes("sideFace"));
check("背光與低光可區分", backlitFlags.includes("backlit") && lowLightFlags.includes("dark"));
```

- [ ] **Step 2: Run RED**

Run: `node test-stability-quality.mjs`
Expected: FAIL on the new flags and gate behavior.

- [ ] **Step 3: Add optional quality inputs and runtime integration**

Compute landmark integrity from the selected face, pass its score to `computeQualityGate`, append flags, and stop before blendshape/emotion history when severe integrity or calibration quality gates fail. Null/unknown integrity keeps prior behavior.

- [ ] **Step 4: Run GREEN**

Run: `node test-stability-quality.mjs && node test-accuracy.mjs && node test-blur.mjs && node test-reacquire.mjs`
Expected: all pass.

### Task 5: Event log and session summary

**Files:**
- Modify: `_source-v16-6-13/test-stability-quality.mjs`
- Modify: `_source-v16-6-13/app.js`

**Interfaces:**
- Produces: `createSessionDiagnostics(now)`
- Produces: `recordSessionEvent(session, event)`
- Produces: `accumulateSessionFrame(session, frame)`
- Produces: `buildSessionSummary(session, now)`
- `buildDiagnosticsReport` adds `transitionLog` and `sessionSummary`.

- [ ] **Step 1: Write failing event and summary tests**

```js
check("重複品質狀態不重複記錄", session.events.length === 1);
check("summary 計算平均值與次數", summary.averageFaceQuality === 0.8 && summary.faceLostCount === 1);
check("事件不含影像資料", !JSON.stringify(session).match(/image|pixels|rgba/i));
```

- [ ] **Step 2: Run RED**

Run: `node test-stability-quality.mjs`
Expected: FAIL because session helpers are absent.

- [ ] **Step 3: Implement bounded text/numeric diagnostics**

Events are capped at 200; an unchanged state for the same event `type` is deduplicated even when other event types interleave. Frame accumulation stores only sums, counts, and issue counters.

- [ ] **Step 4: Integrate transitions and diagnostics export**

Record warm-up, calibration, face loss/re-acquire, quality-state, and emotion changes. Add summary/log to existing JSON export only; do not touch `buildCsv` or `testLogToCsv`.

- [ ] **Step 5: Run GREEN and CSV guards**

Run: `node test-stability-quality.mjs && node test-maintenance.mjs && node test-release-guards.mjs`
Expected: all pass and CSV contracts remain unchanged.

### Task 6: Full regression and delivery commit

**Files:**
- Modify: `_source-v16-6-13/TESTING.md`
- Modify: `_source-v16-6-13/PROJECT_HANDOFF.md`

**Interfaces:**
- Documents the fixed regression fixture, automatic baseline behavior, capture phases, and remaining real-device limits.

- [ ] **Step 1: Update user-facing test documentation**

Document the exact Node commands and the fact that JSON replay is not physical-device evidence.

- [ ] **Step 2: Run full verification**

Run syntax check, `test-compat`, `test-accuracy`, `test-maintenance`, `test-acceptance`, `test-reacquire`, `test-blur`, `replay-test`, `test-release-guards`, `test-offline-package`, `test-stability-quality`, and `diag-run`.

- [ ] **Step 3: Verify protected files and Git diff**

Confirm MediaPipe/model versions, local paths, CSV headers, and `gh-pages` remain unchanged; inspect `git diff --check` and `git status --short`.

- [ ] **Step 4: Commit the verified implementation**

```text
git add _source-v16-6-13
git commit -m "feat: integrate calibration stability and session diagnostics"
```

- [ ] **Step 5: Use finishing-a-development-branch**

Present the required merge／push PR／keep-branch options. Do not deploy.

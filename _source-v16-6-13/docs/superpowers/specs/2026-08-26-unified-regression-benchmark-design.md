# Unified Deterministic Regression Benchmark Design

## Goal

Create one deterministic, timestamp-based benchmark that every future A/B experiment can reuse without changing the MediaPipe runtime or inventing unavailable Voice results. The benchmark must make abstention, unsupported cases, quality blocking, transition behavior, latency, and classification quality measurable in separate, explicit dimensions.

## Scope

This change adds test-only data and metrics code. It does not change `app.js`, `sw.js`, the MediaPipe 0.10.35 runtime, `face_landmarker.task`, PWA assets, cache behavior, CSV schemas, emotion weights, quality thresholds, temporal thresholds, or deployment behavior.

The manual workflow may change in exactly one way: add `test-unified-regression-benchmark.mjs` to the existing verification list. Its sole trigger remains `workflow_dispatch`; permissions, staging allowlist, staged-package verification, and `gh-pages` update steps remain unchanged.

## Files and Responsibilities

- `fixtures/unified-regression-benchmark.json`
  - Owns the stable schema, ordered scenario list, timestamps, blendshape values, quality inputs, inference timings, and expected behavioral outcome.
  - Contains no image, audio, video, pixel, canvas, blob, base64, landmark coordinate, or microphone recording.
- `benchmark-metrics.mjs`
  - Owns pure functions for validation, coverage, confusion matrix, per-class precision/recall/F1, macro F1, abstention, false positives/negatives, transition counts, Face Lost/Re-acquire statistics, latency, inference timing, FPS, and A/B compatibility checks.
  - Has no DOM, browser, filesystem, MediaPipe, network, or mutable global dependency.
- `test-unified-regression-benchmark.mjs`
  - Loads `app.js` in the same VM style as the existing tests, invokes existing test hooks, executes every supported scenario, and verifies the fixture and metrics engine.
  - Prints one machine-readable `UNIFIED_BENCHMARK_METRICS` JSON line for the current candidate.
- `.github/workflows/manual-deploy-gh-pages.yml`
  - Adds only `test-unified-regression-benchmark.mjs` to `TESTS`.
- `TESTING.md`
  - Documents the benchmark command, metric definitions, unsupported Voice handling, and the updated exact regression count after implementation.

## Fixture Schema

The root object contains:

```json
{
  "schemaVersion": 1,
  "benchmarkId": "emotion-unified-regression-v1",
  "description": "Synthetic timestamp/blendshape/quality benchmark with no media or landmark coordinates.",
  "classes": ["neutral", "happy", "angry", "sad"],
  "scenarios": []
}
```

Each scenario contains these common fields:

- `id`: stable unique identifier.
- `category`: `classification`, `quality`, `transition`, or `voice-dependent`.
- `expectedEmotion`: one of the four benchmark classes, or `null` for non-classification behavior.
- `expectedOutcome`: `emotion`, `uncertain`, `quality-blocked`, `face-lost`, `reacquired`, or `not-evaluated`. This is the accepted behavioral result type for the control run; `expectedEmotion` remains the independent ground-truth class used by confusion metrics.
- `evaluationStatus`: `EVALUATED` or `NOT_EVALUATED_VOICE_PIPELINE`.
- `fps`: deterministic input cadence.
- `frames`: ordered records containing `atMs`, existing blendshape score maps, quality input, and synthetic `inferenceMs`.

Quality inputs reuse the public parameters already accepted by existing quality helpers. Face Lost/Re-acquire frames use explicit face-presence and stability events; they do not store landmark coordinates.

## Required Scenario Set

The fixture contains exactly these 26 stable IDs in this order:

1. `neutral`
2. `happy`
3. `angry`
4. `sad`
5. `neutral-speaking`
6. `happy-speaking`
7. `angry-speaking`
8. `sad-speaking`
9. `subtle-smile`
10. `slow-smile`
11. `rapid-smile`
12. `mouth-movement-only`
13. `brow-movement-only`
14. `blink`
15. `side-left`
16. `side-right`
17. `slight-side-movement`
18. `low-light`
19. `backlight`
20. `blur-camera-movement`
21. `mouth-occlusion`
22. `eye-occlusion`
23. `face-lost`
24. `face-reacquire`
25. `background-noise`
26. `face-voice-conflict`

Cases 25 and 26 are present so future Voice experiments use the identical benchmark identity and ordering. Until a real Voice pipeline exists, they have `evaluationStatus: NOT_EVALUATED_VOICE_PIPELINE`, no fabricated prediction, and no synthetic Voice confidence.

## Execution Rules

Classification scenarios pass their timestamped blendshapes through existing production test hooks for neutral-baseline subtraction, emotion scoring, mouth-only guarding, timestamp smoothing, decision margin, and stabilizer behavior. The benchmark does not copy or reimplement emotion weights.

Quality scenarios call the existing quality and temporal-history helpers. Severe side face, low light, backlight, blur, mouth occlusion, and eye occlusion must not add temporal evidence. Slight side movement remains a usable neutral sequence and must not cause an emotion switch.

Face Lost immediately clears all benchmark temporal state. Re-acquire clears state again, records reacquire latency, observes the existing warm-up/stability contract, and does not reuse pre-loss evidence.

Each benchmark run starts from fresh state. A scenario cannot inherit baseline, temporal evidence, session counters, or current emotion from another scenario.

## Metric Definitions

### Evaluation populations

- `totalScenarioCount`: always 26.
- `evaluatedScenarioCount`: scenarios whose `evaluationStatus` is `EVALUATED`.
- `unsupportedScenarioCount`: scenarios marked `NOT_EVALUATED_VOICE_PIPELINE`.
- `classificationEligibleCount`: evaluated scenarios with a four-class `expectedEmotion`.
- `decisionCoverage`: classification-eligible scenarios that produce one of the four classes divided by `classificationEligibleCount`.
- `uncertainRate`: classification-eligible scenarios that produce `uncertain` divided by `classificationEligibleCount`.

Unsupported Voice cases are excluded from all face-classification denominators and reported separately. Quality/transition cases are excluded from classification denominators but must pass their behavioral assertions.

### Confusion matrix and abstention

The confusion matrix has expected rows and predicted columns for `neutral`, `happy`, `angry`, and `sad`. A predicted `uncertain` does not enter a predicted-class column. It counts as a false negative for the expected class and lowers decision coverage, so an experiment cannot improve precision or accuracy merely by converting difficult cases to `uncertain`.

For each class:

- `TP`: expected and predicted class match.
- `FP`: predicted class when another class was expected.
- `FN`: expected class but predicted another class or `uncertain`.
- `precision = TP / (TP + FP)`, with `null` when no prediction exists.
- `recall = TP / (TP + FN)`, with `null` when no expected sample exists.
- `f1 = 2TP / (2TP + FP + FN)`. A supported class with expected samples but no correct prediction has F1 `0`; only a class with no expected sample and no prediction has F1 `null`.
- `macroF1`: arithmetic mean of all four fixed-class F1 values. Every valid full fixture contains at least one expected sample for every class, so abstaining on an entire class cannot remove it from the average.

`falsePositiveCount` and `falseNegativeCount` are also reported globally. False negatives include abstentions; unsupported Voice cases do not count as errors.

### Temporal and performance metrics

- `emotionSwitchCount`: changes between stable four-class decisions; first acquisition is not a switch.
- `faceLostCount`: explicit transitions into Face Lost.
- `reacquireLatencyLastMs`, `reacquireLatencyMeanMs`, `reacquireLatencyP95Ms`: measured from Face Lost to Re-acquire completion.
- `decisionLatencyMeanMs`, `decisionLatencyP95Ms`: elapsed time from scenario onset to the first stable expected decision. Scenarios without a correct stable decision are reported as `null` individually and counted as false negatives.
- `inferenceMeanMs`, `inferenceP95Ms`: calculated from all evaluated synthetic inference samples without replacing missing values with zero.
- `fpsMean`: mean of declared evaluated scenario FPS values.

## A/B Contract

`compareBenchmarkRuns(control, experiment)` rejects comparisons unless both runs have the same `benchmarkId`, `schemaVersion`, ordered scenario IDs, ordered expected emotions, expected outcomes, and evaluation-status population. This prevents an experiment from dropping difficult cases or changing labels.

The comparison reports deltas for macro F1, each class precision/recall/F1, false positives, false negatives, emotion switches, uncertain rate, decision coverage, decision latency, inference mean/P95, FPS, Face Lost count, and Re-acquire latency. It does not decide whether an experiment should merge; the experiment-specific retention gate owns that decision.

## Validation and Error Handling

The fixture validator rejects:

- missing, duplicated, reordered, or unexpected required IDs;
- non-monotonic timestamps;
- unknown emotion labels or outcome values;
- classification cases without an expected emotion;
- Voice-dependent cases not marked `NOT_EVALUATED_VOICE_PIPELINE`;
- media, raw audio, image, photo, pixel, canvas, blob, base64, microphone recording, landmark-coordinate, or `x`/`y`/`z` payload key families (while permitting the boolean `landmarksStable` transition flag);
- classification/quality frames without timestamp, blendshape map, quality score/flags, or inference timing; transition frames without boolean face-presence/stability state;
- unsupported Voice results containing predictions, confidence, inference, latency, temporal data, or additional result fields;
- non-finite numeric inputs;
- mutations to the fixture during a run.

Metric functions reject incompatible result shapes instead of silently substituting zeros. Division-by-zero outputs use `null`, not fabricated perfect or zero scores.

## Test Strategy

TDD begins with `test-unified-regression-benchmark.mjs` importing a missing `benchmark-metrics.mjs`, producing the expected RED. Subsequent RED/GREEN cycles cover fixture validation, confusion matrix and abstention semantics, macro F1, A/B compatibility, all 26 scenarios, quality-history exclusion, Face Lost/Re-acquire clearing, speaking guards, onset variants, performance statistics, and forbidden payload detection.

After focused tests pass, run the complete Node regression suite, `node --check app.js`, `node --check sw.js`, `diag-run.mjs`, release guards, source offline-package tests, faithful workflow staging with the 63-check staged verifier, and `git diff --check`. Tests must leave the worktree clean.

## Success Criteria

- The same immutable 26-scenario fixture can produce a current control run and future experiment runs.
- All supported face scenarios produce honest behavioral and classification metrics.
- Unsupported Voice cases are visible as coverage gaps and cannot influence face metrics.
- Full confusion matrix, macro F1, four-class precision/recall/F1, false positives/negatives, Uncertain, Coverage, switch, Face Lost, Re-acquire, latency, inference, and FPS metrics are emitted.
- No runtime, PWA, MediaPipe, model, Service Worker, cache, CSV, staging, deployment, or `gh-pages` behavior changes.
- No workflow is executed and no deployment occurs.

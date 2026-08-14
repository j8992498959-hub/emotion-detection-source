# Baseline Fixture Completion Plan

**Goal:** Close the remaining evidence gap in Draft PR #7 without changing the retained emotion algorithm.

## Scope

- Run every quality-only Baseline A/B fixture scenario through the real `evaluateCalibrationQuality` helper.
- Verify each blocked scenario cannot enter the calibration timestamp history.
- Drive the Face Lost/Re-acquire fixture events through the real reacquire and temporal-clear helpers and record an observable clear result.
- Add these results to `BASELINE_AB_METRICS` as synthetic guard metrics.
- Mark the original implementation checklist complete only after the full verification rerun succeeds.

## TDD sequence

1. Add literal expectations for six blocked quality scenarios and the Face Lost/Re-acquire clear result.
2. Run `test-baseline-normalization-ab.mjs` and retain the expected RED output.
3. Add the smallest fixture runner needed to exercise the existing production helpers; do not change runtime scoring or thresholds.
4. Rerun focused and full regression suites, syntax, diagnostics, release/offline guards, protected-artifact checks, Git refs, and Draft PR state.
5. Commit and push only the evidence/test/documentation changes to `agent/baseline-normalization-ab`.

## Protected boundaries

- Keep MediaPipe 0.10.35, model/runtime, PWA shell, Service Worker behavior, existing CSV headers, deployment workflow, and `gh-pages` unchanged.
- Do not mark the PR Ready, merge it, run a deployment workflow, or claim physical-device verification.

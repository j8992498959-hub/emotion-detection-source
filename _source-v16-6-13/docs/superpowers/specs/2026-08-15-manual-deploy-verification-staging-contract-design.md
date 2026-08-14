# Manual Deploy Verification and Staging Contract Design

## Scope

Repair the manual-only GitHub Pages deployment contract without changing the PWA runtime. The workflow must continue to use only `workflow_dispatch`, verify every independently executable `test-*.mjs`, syntax-check both `app.js` and `sw.js`, stage only the GitHub Pages runtime allowlist, and validate the exact staged directory before any `gh-pages` operation.

## Workflow contract

- Keep `Manual deploy verified PWA to gh-pages` manual-only with `contents: write` as its sole permission.
- Add `node --check sw.js` beside the existing `app.js` syntax check.
- Add `test-baseline-normalization-ab.mjs` to the workflow test list.
- Remove `_redirects` from `RUNTIME_FILES` but preserve `_source-v16-6-13/_redirects` in source.
- After `Stage allowlisted PWA runtime`, run `node _source-v16-6-13/test-offline-package.mjs "$RELEASE_DIR"` in a separate step.
- The staged-package verifier must finish before `Update gh-pages only when content changed` starts.

## Release-guard contract

`test-release-guards.mjs` discovers every top-level `test-*.mjs` in `_source-v16-6-13/` and fails when any discovered test is absent from the workflow. It separately requires `replay-test.mjs`, `diag-run.mjs`, syntax checks for both runtime scripts, exclusion of `_redirects`, the exact staged-package verifier command, and verifier ordering between staging and deployment.

## Verification

The TDD RED run must fail against the current workflow for the missing baseline test, missing `sw.js` syntax check, `_redirects` staging, absent staged-package verifier, and invalid verifier ordering. GREEN requires release guards, a faithful staging simulation with 63/63 offline checks, the complete Node suite, both syntax checks, diagnostics, non-vendor diff checks, clean worktree status, and an unchanged remote `gh-pages` SHA.

## Boundaries

Do not run the workflow, deploy, edit or push `gh-pages`, delete the source `_redirects`, weaken the offline verifier, modify MediaPipe 0.10.35 or its model/loaders, modify CSV behavior, or start unrelated experiments.

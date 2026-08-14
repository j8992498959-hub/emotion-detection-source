# Manual Deploy Verification and Staging Contract Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the manual deployment workflow verify every current test and the exact runtime-only staging directory before it may update `gh-pages`.

**Architecture:** Extend the existing release guard as the executable workflow contract, then make the minimal YAML changes needed to satisfy it. The source PWA and offline verifier remain unchanged; only the workflow, its contract test, and these approved planning documents change.

**Tech Stack:** GitHub Actions YAML, Node.js 24, `node:fs`, Bash staging, existing Node regression scripts.

## Global Constraints

- Base must remain `agent/baseline-normalization-ab` at `73ea74303aaf1377e846498c3d141ea5892566ca`.
- Deployment remains manual-only through `workflow_dispatch`; do not run it.
- Do not modify or push `gh-pages`.
- Preserve `_source-v16-6-13/_redirects` in source but exclude it from deployment staging.
- Preserve MediaPipe 0.10.35, the model, PWA runtime, Service Worker, and existing CSV behavior.
- Do not modify the two vendored MediaPipe loaders or clean any existing worktree.

---

### Task 1: RED release-guard contract

**Files:**
- Modify: `_source-v16-6-13/test-release-guards.mjs`

**Interfaces:**
- Consumes: `.github/workflows/manual-deploy-gh-pages.yml` and the top-level `_source-v16-6-13/test-*.mjs` files.
- Produces: failing contract checks that name omitted tests and enforce staging-verifier ordering.

- [ ] Discover top-level `test-*.mjs` files with `fs.readdirSync` and require every filename in the workflow.
- [ ] Require `node --check sw.js` in addition to `node --check app.js`.
- [ ] Require `RUNTIME_FILES` not to contain `_redirects`.
- [ ] Require the exact command `node _source-v16-6-13/test-offline-package.mjs "$RELEASE_DIR"`.
- [ ] Require the staged-package verifier after staging and before deployment.
- [ ] Run `node test-release-guards.mjs` and retain the expected five RED failures caused by the unmodified workflow.

### Task 2: Minimal GREEN workflow

**Files:**
- Modify: `.github/workflows/manual-deploy-gh-pages.yml`

**Interfaces:**
- Consumes: the release-guard contract from Task 1.
- Produces: a manual-only workflow whose exact staging package passes `test-offline-package.mjs` before deployment.

- [ ] Add `node --check sw.js` and `test-baseline-normalization-ab.mjs` to complete verification.
- [ ] Remove only `_redirects` from `RUNTIME_FILES`.
- [ ] Add a post-staging `Verify staged PWA runtime` step that invokes `node _source-v16-6-13/test-offline-package.mjs "$RELEASE_DIR"`.
- [ ] Run `node test-release-guards.mjs` and confirm all contract checks pass.

### Task 3: Faithful staging and complete verification

**Files:**
- Verify: `.github/workflows/manual-deploy-gh-pages.yml`
- Verify: `_source-v16-6-13/test-release-guards.mjs`

**Interfaces:**
- Consumes: the final workflow allowlist.
- Produces: exact test counts, clean Git evidence, and an unchanged `gh-pages` SHA.

- [ ] Recreate `RUNTIME_FILES` and `RUNTIME_DIRS` in a temporary directory and run `node test-offline-package.mjs <stage>`; expect 63/63.
- [ ] Run all twelve Node regression scripts; expect the updated aggregate count with zero failures.
- [ ] Run `node --check app.js`, `node --check sw.js`, and `node diag-run.mjs`.
- [ ] Run `git diff --check`; confirm only the two known vendored loaders appear in the full base diff and all non-vendor changes pass.
- [ ] Confirm the worktree is clean after commit, remote `gh-pages` is unchanged, and no deployment workflow ran.
- [ ] Commit only the workflow, release guard, spec, and plan; push the source branch and open a Draft PR against `agent/baseline-normalization-ab`.

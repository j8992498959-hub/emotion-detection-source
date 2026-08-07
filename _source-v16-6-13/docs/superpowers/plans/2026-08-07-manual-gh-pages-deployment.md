# Manual GitHub Pages Deployment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 建立只由使用者手動觸發、完整驗證後才以乾淨 `_source-v16-6-13/` PWA 內容更新 `gh-pages` 的一鍵部署 workflow。

**Architecture:** `test-release-guards.mjs` 靜態保護 workflow 的觸發、驗證清單、來源 allowlist 與目標分支；`.github/workflows/manual-deploy-gh-pages.yml` 在 GitHub hosted runner 先驗證，再於 runner 暫存目錄封裝並同步到暫存 gh-pages worktree。所有 repo source 開發、每日 automation 與 Draft PR 都與部署權限分離。

**Tech Stack:** GitHub Actions YAML、Node.js 24、PowerShell 本機驗證、Bash runner staging、Git worktree、GitHub Pages `gh-pages` branch。

## Global Constraints

- Workflow 只能包含 `workflow_dispatch`，禁止 `push`、`pull_request` 與 `schedule` 觸發。
- 本次不得執行 workflow、不得修改或推送 `gh-pages`。
- 部署來源只能是 `_source-v16-6-13/` 的明確 runtime allowlist。
- 部署前必須跑全部現有 Node 測試、release guards、offline-package、stability-quality、syntax 與 diag-run。
- 維持 MediaPipe 0.10.35、既有模型、PWA、Service Worker、離線內容、CSV 與行動裝置相容性邊界。

---

### Task 1: Release guard RED

**Files:**
- Modify: `_source-v16-6-13/test-release-guards.mjs`
- Test: `_source-v16-6-13/test-release-guards.mjs`

**Interfaces:**
- Consumes: repo root 的 `.github/workflows/manual-deploy-gh-pages.yml`。
- Produces: workflow 安全條件的明確檢查與失敗名稱。

- [ ] **Step 1: 寫出 workflow guard**

加入讀取 repo-level workflow 的邏輯，並檢查 `workflow_dispatch` 唯一觸發、完整測試命令、`SOURCE_DIR` 與 runner temp staging allowlist、`contents: write`、`origin/gh-pages` 與 `HEAD:gh-pages`。

- [ ] **Step 2: 執行並確認 RED**

Run: `node _source-v16-6-13/test-release-guards.mjs`

Expected: exit 1；既有 8 項仍通過，新增 workflow guard 因檔案尚不存在而失敗。

### Task 2: Manual deployment workflow GREEN

**Files:**
- Create: `.github/workflows/manual-deploy-gh-pages.yml`
- Test: `_source-v16-6-13/test-release-guards.mjs`

**Interfaces:**
- Consumes: `_source-v16-6-13/` 測試與 runtime allowlist。
- Produces: GitHub Actions UI 中的 `Manual deploy verified PWA to gh-pages` 手動 workflow。

- [ ] **Step 1: 寫最小 workflow**

Workflow 使用 `on: workflow_dispatch`、`permissions: contents: write`、`actions/checkout@v4`、`actions/setup-node@v4`。驗證 step 明列 `test-compat.mjs`、`test-accuracy.mjs`、`test-maintenance.mjs`、`test-acceptance.mjs`、`test-reacquire.mjs`、`test-blur.mjs`、`replay-test.mjs`、`test-release-guards.mjs`、`test-offline-package.mjs`、`test-stability-quality.mjs`、`node --check app.js` 與 `diag-run.mjs`。

- [ ] **Step 2: 只封裝 runtime allowlist**

在 `$RUNNER_TEMP/pwa-release` 建立 staging，只複製 spec 明列的 7 個檔案與 3 個目錄；不得使用 repo 根目錄或廣泛 glob。

- [ ] **Step 3: 安全同步 gh-pages**

將 `origin/gh-pages` checkout 到 `$RUNNER_TEMP/gh-pages`，以 staging 精確同步但保留 worktree `.git`，只有 `git diff --cached --quiet` 為 false 才 commit 並 push `HEAD:gh-pages`。

- [ ] **Step 4: 執行並確認 GREEN**

Run: `node _source-v16-6-13/test-release-guards.mjs`

Expected: exit 0，所有原有與新增 release guards 通過。

### Task 3: Full verification and publication

**Files:**
- Verify: all files changed relative to `agent/self-contained-offline-package`

**Interfaces:**
- Consumes: Tasks 1–2 的 guard、workflow 與既有 `a704e46` source 功能。
- Produces: pushed `agent/baseline-stability-quality-session` 與以 `agent/self-contained-offline-package` 為 base 的新 Draft PR。

- [ ] **Step 1: 跑完整驗證**

Run: 在 `_source-v16-6-13/` 執行 `node --check app.js`、上述 10 個測試檔與 `diag-run.mjs`。

Expected: 全部 exit 0；原有總數 302 加上新增 workflow guards，diag 無頂層例外。

- [ ] **Step 2: 審查發布邊界**

Run: `git diff --check`、`git diff --stat agent/self-contained-offline-package...HEAD`、`git status -sb`，並確認 `git diff agent/self-contained-offline-package...HEAD -- gh-pages` 無輸出。

- [ ] **Step 3: Commit 與 push**

只 stage spec、plan、release guard 與 workflow，建立 terse commit 後 push `agent/baseline-stability-quality-session`。

- [ ] **Step 4: 建立 Draft PR**

以 GitHub connector 建立 Draft PR，head 為 `agent/baseline-stability-quality-session`、base 為 `agent/self-contained-offline-package`；PR body 記錄功能、部署邊界、測試與實機未驗證限制。

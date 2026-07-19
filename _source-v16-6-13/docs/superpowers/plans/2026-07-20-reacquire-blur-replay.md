# Re-acquire、blurScore 與 Replay Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在既有 MediaPipe 情緒辨識管線安全加入五幀 Re-acquire 穩定等待、32×32 blurScore 與固定 JSON Replay 指標。

**Architecture:** `app.js` 新增純狀態機、Landmark 穩定與 blur 計算函式並透過既有 test hooks 測試；正式偵測在所有情緒/校正/CSV 寫入前套用 gate。Replay 使用固定 JSON 並呼叫同一狀態機，不加入影片解碼套件。

**Tech Stack:** Vanilla JavaScript、MediaPipe Tasks Vision 0.10.35、Node.js ESM、`node:vm` 測試。

## Global Constraints

- 主模型維持 MediaPipe Face Landmarker 0.10.35，不得改回 face-api.js。
- 不得修改 `index.html`、`styles.css`、`sw.js`、`manifest.webmanifest`、icons、模型版本、`gh-pages` 或任何部署設定。
- CSV 既有欄位順序、匯出功能與無影像紀錄規則不變。
- Re-acquire 等待期間不寫入 emotion/blendshape history、neutral calibration samples、snapshot 或 validation CSV。

---

### Task 1: Re-acquire 純狀態機與整合

**Files:**
- Modify: `_source-v16-6-13/app.js`
- Create: `_source-v16-6-13/test-reacquire.mjs`

**Interfaces:**
- Produces: `createReacquireStabilizer(requiredStableFrames = 5)`、`advanceReacquireState(stabilizer, input)`、`areLandmarksStable(previous, current, threshold = 0.015)`。

- [ ] **Step 1: 寫失敗測試**：以 `[lost, reacquired, stable×5, next]` 序列斷言第 5 幀仍 blocked、下一幀才 allow；另測不穩定重設、baseline 物件不變、等待期 history/validation count 不變。
- [ ] **Step 2: 執行 RED**：`node test-reacquire.mjs`，預期因 hooks 尚不存在而失敗。
- [ ] **Step 3: 最小實作**：加入四態 transition；在 `detectEmotion` 的 face/no-face 分支呼叫，gate 必須位於 `pushBlendshapeHistory` 與 `captureCalibrationFrame` 前。
- [ ] **Step 4: 執行 GREEN**：`node test-reacquire.mjs`，預期全部通過；再跑四組基線。

### Task 2: 32×32 blurScore 與安全降級

**Files:**
- Modify: `_source-v16-6-13/app.js`
- Create: `_source-v16-6-13/test-blur.mjs`

**Interfaces:**
- Consumes: `measureFrameQuality` 的 32×32 RGBA 取樣。
- Produces: `computeBlurScore(rgba, width = 32, height = 32, meanLumaValue)`，回傳 `number | null`；`computeQualityGate(input.blurScore)`。

- [ ] **Step 1: 寫失敗測試**：清晰棋盤格分數高於平滑圖、輸出 0–1；無效尺寸/資料與低光回 `null`；gate 的 blur 權重為 0.15 且 `null` 時等同舊計算。
- [ ] **Step 2: 執行 RED**：`node test-blur.mjs`，預期現有 `computeBlurScore()` 永遠回 `null` 而失敗。
- [ ] **Step 3: 最小實作**：重用 face `ImageData` 計算 luma/Laplacian variance，將結果傳入 quality gate；catch 維持 `null`。
- [ ] **Step 4: 執行 GREEN**：`node test-blur.mjs` 與四組基線全部通過。

### Task 3: 固定 JSON Replay

**Files:**
- Create: `_source-v16-6-13/fixtures/replay-frames.json`
- Create: `_source-v16-6-13/replay-test.mjs`

**Interfaces:**
- Consumes: app test hooks 的 `createReacquireStabilizer`、`advanceReacquireState`、`computePercentile`。
- Produces: console 指標 `FPS`、`inference mean/p50/p95`、`Face Quality`、`Emotion Confidence`、`Face Lost`、`Re-acquire`、`Emotion switches`。

- [ ] **Step 1: 建立 fixture 與失敗 assertion**：固定一段 stable→lost→reacquired→5 幀等待→next-frame resume→emotion switch 序列。
- [ ] **Step 2: 執行 RED**：`node replay-test.mjs`，若狀態機或統計介面缺漏必須失敗。
- [ ] **Step 3: 實作最小統計迴圈**：FPS 用首尾 timestamp；latency 使用 mean/p50/p95；品質與信心用有效數值平均；轉態與允許更新的情緒計數。
- [ ] **Step 4: 執行 GREEN**：輸出所有指定指標且 assertions 通過。

### Task 4: 文件與相容性鎖定

**Files:**
- Modify: `_source-v16-6-13/README.md`
- Modify: `_source-v16-6-13/PROJECT_HANDOFF.md`
- Modify: `_source-v16-6-13/INSTALL_IPHONE.md`
- Modify: `_source-v16-6-13/TESTING.md`
- Modify: `_source-v16-6-13/test-maintenance.mjs`

**Interfaces:**
- Preserves: `buildCsv` headers、`testLogToCsv` headers、無 image/video/blob/base64 欄位。

- [ ] **Step 1: 先加失敗的文件/CSV assertions**：當前文件必須指向 MediaPipe 0.10.35 與 GitHub Pages；CSV 首 13 欄及無影像規則固定。
- [ ] **Step 2: 執行 RED**：`node test-maintenance.mjs`，預期過期部署文字 assertion 失敗。
- [ ] **Step 3: 最小文件修正**：只修當前操作說明；歷史 changelog 不重寫。
- [ ] **Step 4: 執行 GREEN**：maintenance 與所有新舊測試通過。

### Task 5: 完整驗證與 GitHub 交付

**Files:**
- Verify all changed files; do not modify protected files.

- [ ] **Step 1: 靜態與診斷驗證**：`node --check app.js`、`node diag-run.mjs`。
- [ ] **Step 2: 全測試**：四組基線、新增三組測試；逐一確認 exit code 0 與數量沒有倒退。
- [ ] **Step 3: 邊界 diff**：確認 protected files、MediaPipe version、CSV header 與 `gh-pages` 均未修改。
- [ ] **Step 4: Git 交付**：明確 stage 本次檔案，commit、push `agent/sync-live-reacquire-blur-replay`，建立未合併、未部署的 draft PR。

## Plan Self-review

- Spec coverage：Re-acquire、blur、Replay、文件、CSV、診斷、完整測試與交付均有對應 task。
- Placeholder scan：無 TBD/TODO/implement later。
- Type consistency：狀態機與 Replay 共同使用相同 hook 名稱；blur 為 `number | null` 並由 gate 消費。

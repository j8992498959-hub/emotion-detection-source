# GitHub Pages 手動部署設計

## 目的

把 `C:\Users\user\Documents\情緒辨識_sync_20260720` 定為唯一主要情緒辨識工作專案，同時保留每日監測、檢查、必要的小範圍 source 優化與 Draft PR 流程。正式站只能由使用者日後在 GitHub Actions 手動執行一次部署；本次整合不得部署。

## 已批准方案

新增唯一一個 GitHub Actions workflow：`Manual deploy verified PWA to gh-pages`。它只接受 `workflow_dispatch`，不接受 `push`、`pull_request` 或 `schedule`。workflow 先 checkout 呼叫當下選定的 source branch，再於 `_source-v16-6-13/` 依序執行完整現有測試、release guards、offline-package、stability-quality、`node --check app.js` 與 `diag-run.mjs`；任何一步失敗都不得寫入 `gh-pages`。

測試通過後，workflow 只把下列 runtime／授權內容複製到 runner 的暫存 staging 目錄：`_redirects`、`app.js`、`index.html`、`manifest.webmanifest`、`styles.css`、`sw.js`、`THIRD_PARTY_LICENSES.md`、`icons/`、`models/`、`vendor/`。它不從 repo 根目錄複製任何舊版內容，也不包含 ZIP、測試、fixture、診斷輸出、Markdown 文件或其他暫存檔。

部署 job 以 `contents: write` 權限取出既有 `origin/gh-pages` 到 runner 暫存 worktree，用 staging 內容精確同步後，只有在內容有差異時才建立單一 deployment commit 並推送 `HEAD:gh-pages`。正式部署必須由使用者在 GitHub repository 的 Actions 頁面選取此 workflow、選定已審查合併或準備發布的 source ref，再按 `Run workflow`；PR、push、排程與每日 automation 都不能觸發部署。

## 保護邊界

- 維持 MediaPipe Face Landmarker `0.10.35`、現有模型、PWA、Service Worker、離線套件、CSV 欄位與 iPhone／Android 相機相容性設計。
- 不訓練或更換模型，不改寫現有 Draft PR #4，不在本次任務修改或推送 `gh-pages`。
- release guard 必須檢查 workflow 存在、只允許手動觸發、先跑完整驗證、只從 `_source-v16-6-13/` 建立明確 allowlist staging，最後才允許推送 `gh-pages`。
- iPhone／Android 實機相機、曝光、效能與離線狀態仍須日後以實機驗證；桌面 Node／VM 測試不能取代實機證據。

## 失敗處理

任一 checkout、Node 測試、語法、diag、staging、worktree 或 push 步驟失敗，workflow 立即失敗並保留既有正式站。若 staging 與 `gh-pages` 完全相同，workflow 回報無內容差異且不建立 commit。GitHub 認證或權限不足時，不嘗試繞過保護。

## 驗證策略

依 TDD 先擴充 `test-release-guards.mjs`，在 workflow 尚不存在時觀察預期 RED；再新增 workflow 取得 GREEN。最後重跑 302 項既有測試、更新後的 release guard、語法檢查與 diag-run，並用 Git diff／workflow 文字檢查確認沒有自動觸發、沒有實際部署執行、沒有 `gh-pages` 變更。

# Timestamp、說話防誤判與 Diagnostics 實作計畫

**Goal:** 在 `_source-v16-6-13/` 以 TDD 完成時間窗穩定化、mouth-only 守門、session/event diagnostics 與統一 deterministic regression。

**Architecture:** `app.js` 新增純時間序列與診斷 helper，透過既有 VM test hooks 驗證；正式 `detectEmotion` 僅在品質合格與 Re-acquire stable 後寫入 history。新增 fixture/test/metrics runner，不加入媒體資料或新模型。

## 1. 鎖定契約與 RED

- 新增 `fixtures/timestamp-speech-diagnostics-frames.json`。
- 新增 `test-timestamp-speech-diagnostics.mjs`，先測 5/10/30 FPS、spike、快速交錯、品質暫停、Re-acquire clear、speech/smile/angry/sad/surprised、session 統計、transition CSV 與無媒體欄位。
- 在實作前執行新測試並記錄預期失敗。

## 2. 400ms 時間歷史與 5 槽投票

- 將 emotion/blendshape push 與 median 改為 timestamp entries。
- 新增過期清理與 5 槽時間重取樣。
- 將 stability state 改成 `windowMs=400`、`voteSlots=5`，維持 hysteresis/dwell/hold。
- 串接品質阻擋的 prune-only 與所有 reset/re-acquire 清空路徑。

## 3. Mouth-only 守門

- 從 blendshape timestamp history 計算 activation。
- 對 Happy/Sad 新候選套用最小 guard，保留多證據情緒與 Surprised/樂。
- 在 detection diagnostics 與 transition events 加入文字/數字狀態。

## 4. Diagnostics 與獨立事件 CSV

- session 累積 inference latency、late 與 dropped inference opportunities。
- summary 修正首次 stable 不算 switch，並加入 inference mean/P95 與 Re-acquire last/mean/P95。
- 新增 `buildTransitionCsv` 與獨立下載按鈕；不得呼叫或改寫既有 `buildCsv`、`testLogToCsv`。
- 文件記錄精確定義與資料限制。

## 5. 統一回歸與 PWA 保護

- fixture runner 輸出 legacy/timestamp synthetic 指標。
- 同步提高 `app.js`/`sw.js` cache name，更新離線與 release guards。
- 執行 syntax、compat、accuracy、maintenance、acceptance、reacquire、blur、replay、release guard、offline package、stability-quality、新測試與 diag-run。
- 實際檢查 workflow allowlist 每個來源路徑存在，確認 MediaPipe 0.10.35、兩個既有 CSV headers、manifest/playsinline/runtime/model 與遠端 `gh-pages` SHA 不變。

## 6. 交付

- `git diff --check`、status、branch/worktree audit。
- commit、push 新 branch，建立 Draft PR（不得 Ready/merge/deploy）。
- 回報 synthetic 前後指標、精確測試結果、未部署與所有待實機確認邊界；Web Worker 未做，僅列出需有長時間真機 inference、thermal、battery、jank 證據後才值得評估。

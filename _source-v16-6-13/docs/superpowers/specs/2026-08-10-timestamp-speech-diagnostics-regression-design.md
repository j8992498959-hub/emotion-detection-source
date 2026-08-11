# Timestamp、說話防誤判與 Diagnostics 回歸設計

## 目標與邊界

在 MediaPipe Face Landmarker `0.10.35` 與既有 `_source-v16-6-13/` PWA 上，將情緒平滑與穩定判斷改為 400ms 時間窗，加入只依既有 blendshape 時序的 mouth-only 防誤判，並補齊 session 推論、Re-acquire 與事件 CSV 診斷。不得變更模型、52 項核心權重、`browInnerUp`、距離門檻、既有 validation/test-log CSV 契約、部署分支或自動部署規則。

所有固定回歸資料只含 timestamp、blendshape 數字、品質旗標與預期文字狀態，不保存影像、音訊、像素、canvas、blob、base64 或 landmark 座標。

## 時間窗方案

採用 400ms rolling window，blendshape history、emotion history 與 voting history 的每筆資料都保存單調 timestamp。新增樣本前先移除過期項目；品質 gate 阻擋時只清除過期項目、不新增樣本。Face Lost、停止、切換相機與 Re-acquire transition 均清空三種歷史。

投票不直接計算幀數。400ms 窗口分成 5 個 80ms 等距證據槽，每個槽採該時間點之前最近的有效候選；因此 5 FPS、10 FPS、30 FPS 都以同一時間跨度形成 5 票，單幀 spike 不會因高 FPS 或低 FPS 任意放大。前置 raw-score EMA 依實際 elapsed time 換算 alpha，避免固定每幀 alpha 重新引入 FPS 依賴。保留 55/42 hysteresis、300ms dwell 與 1200ms minimum switch hold。Median 同樣以時間槽重取樣，避免高 FPS 樣本數量主導中位數。

未採用方案：

- 直接對 400ms 內原始幀計票：30 FPS 會比 5 FPS 更快達門檻，仍依賴 FPS。
- 固定節流到單一 FPS：會額外增加延遲，且低 FPS 裝置仍可能漏槽。

## Mouth-only activation

以 400ms blendshape 時序量測 `jawOpen`、mouth lower/frown/pucker/shrug 的持續變化幅度，再檢查 smile+cheek、eyeWide、browDown、browInnerUp、noseSneer 等非純嘴部情緒佐證。mouth movement 持續、但 smile/cheek/eye/brow/nose 證據不足時產生 0..1 的 `mouthOnlyActivation`。

最小守門只攔截「新候選為 Happy 或 Sad」的 mouth-only 情境，將該幀視為不確定而不送入切換投票。真正微笑有 smile/cheek 佐證、真正 Sad 有 brow 證據、Angry 有 brow/nose 證據，Surprised/樂規則仍沿用既有流程。此設計不重調全部情緒權重。

Diagnostics 保存 activation 數字與 active/inactive 文字 transition；不保存 blendshape 原始序列或 landmark。說話 Happy/Sad artifact 必須走與正式程式相同的 blendshape→EMA→calibration→guard→stabilizer 測試路徑，不得用硬塞 candidate 代替。

## Session diagnostics 定義

- inference mean/P95：本 session 每次 `detectForVideo` 完成的同步耗時統計。
- late inference frame：單次 inference 耗時超過當下排程 cadence (`perf.intervalMs`) 的完成事件。
- dropped inference opportunity：該 inference 期間跨過的額外 cadence 槽數，公式為 `max(0, floor(inferenceMs / cadenceMs) - 1)`。這是 App 排程未能執行的推論機會，不宣稱為瀏覽器或相機硬體掉幀。
- emotion switch count：第一次取得穩定情緒是 initialization，不計為 switch；其後 stable emotion state 改變才計數。
- Re-acquire latency：從 `face/lost` transition 到下一個 `face/reacquired` transition 的毫秒差，匯出 last/mean/P95。

Inference latency、emotion switch、Face Lost/Re-acquire 與 Re-acquire latency 由完整 session 累積；最近 200 筆 transition log 的顯示上限不得截斷 summary 統計。

既有 transition log 與 session summary 保留。另提供 event-based transition CSV，只輸出狀態變化事件及文字/時間/數字欄位；既有 validation CSV 與 test-log CSV header、順序及行為完全不變。

## 固定回歸資料與 PWA

新增具 timestamp 的 deterministic JSON，涵蓋 Neutral、Happy、Angry、Sad、說話、左右側臉、低光、背光、模糊、嘴/眼遮擋、Face Lost→Re-acquire。測試同時輸出 legacy fixed-frame 與 timestamp pipeline 的 switch count、首次穩定時間、Re-acquire time、inference mean/P95、dropped/late frames 與誤判數；結果明確標示 synthetic fixture。

`app.js` 更新時同步提高 `app.js` 與 `sw.js` 的 cache name，manifest、`playsinline`、相機 fallback、本機 MediaPipe runtime、離線模型與既有 CSV 保持不變。正式站不在本工作中部署。

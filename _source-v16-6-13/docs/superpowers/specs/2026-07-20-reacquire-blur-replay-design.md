# Re-acquire、blurScore 與 Replay 設計

## 目標與不可變條件

在 MediaPipe Face Landmarker `0.10.35` 現有管線上加入重新取得人臉的穩定等待、32×32 臉部取樣模糊評分，以及固定 JSON 幀序列 Replay。不得改用 face-api.js，不改 PWA shell、CSV 欄位順序、模型版本、`gh-pages` 或部署設定；等待重新穩定時不得寫入情緒歷史、驗證樣本或中性校正資料。

## 方案比較

1. **在 `app.js` 內加入可測試純函式並由 test hooks 暴露（採用）**：不需改 `index.html` 的載入方式，對正式站整合最小；Replay 透過既有 VM test-hook 模式執行相同狀態機。
2. 抽成瀏覽器 ES module：邊界最乾淨，但必須修改 `index.html` 或現有載入方式，違反本次 PWA shell 禁改範圍。
3. 只在 Replay 腳本模擬狀態機：變動最少，但測不到正式執行路徑，無法證明線上偵測真的暫停歷史與 CSV 寫入。

## Re-acquire Stabilizer

狀態固定為 `Stable`、`Face Lost`、`Face Re-acquired`、`Re-calibrating`。純函式 `advanceReacquireState(stabilizer, { facePresent, landmarksStable })` 回傳新狀態、是否允許更新情緒，以及 lost/re-acquire transition 訊號。

- `Stable` 遇到確認漏臉後進入 `Face Lost`，只計一次 lost transition。
- `Face Lost` 首次收到有效臉進入 `Face Re-acquired`，保留舊穩定情緒並禁止更新。
- 其後有效且穩定的 Landmark 幀進入 `Re-calibrating` 並累計；必須累計滿 5 幀，該第 5 幀仍禁止更新。
- 下一個仍有效且穩定的幀才回到 `Stable` 並允許更新；任何不穩定或再次漏臉都重設連續計數。
- Landmark 穩定以 normalized 座標的平均位移判斷；資料缺漏、長度不足或非有限值視為不穩定。

整合點放在取得主要臉與 Landmark 之後、任何 blendshape/emotion history、neutral calibration capture、snapshot 或 burst CSV 之前。`Face Lost` 時保存最後穩定顯示決策；等待期間畫框可更新，但情緒顯示保留該決策。使用者既有 `neutralBaseline` 與 `neutralBlendshapeBaseline` 不被狀態機寫入或清除。

## blurScore

`measureFrameQuality` 已將臉部裁切到 32×32 canvas。新實作直接重用同一次 `getImageData`：先轉成 normalized luma，再計算四鄰域 Laplacian 的變異數，以單調函式正規化到 0–1。`computeQualityGate` 接收量測出的 `blurScore`，沿用已預留的 `0.15` 權重。

若像素資料無效、寬高小於 3、取樣失敗、或平均亮度低到無法可靠判斷，回傳 `null`。既有 quality gate 會忽略 `null` 權重並重新正規化，因此安全降級等同舊行為。

## Replay 與指標

`fixtures/replay-frames.json` 保存固定時間戳、推論耗時、人臉存在、Landmark 穩定、品質、信心與情緒標籤，不加入影片解碼相依套件。`replay-test.mjs` 將序列餵入正式狀態機，只在 `allowEmotionUpdate` 為 true 時計入情緒切換。

輸出固定包含 FPS、inference mean/p50/p95、Face Quality、Emotion Confidence、Face Lost 次數、Re-acquire 次數、情緒切換次數；同時以 assertion 驗證五幀等待及下一幀恢復。

## 測試與文件

新增 `test-reacquire.mjs`、`test-blur.mjs`、`replay-test.mjs`。保留四個既有測試的 `53 / 51 / 42 / 25`；另跑 `node --check app.js` 與 `diag-run.mjs`。維運測試鎖定 CSV header 順序、匯出函式與無影像欄位規則。README、handoff、iPhone 安裝及測試文件只更新當前引擎與 GitHub Pages 現況；歷史 changelog 中的舊版 face-api/Netlify 記錄保留為歷史。

## 自我檢查

- 無 TBD/TODO 或未決介面。
- 狀態機、Replay 與正式執行路徑共用同一純函式。
- blur 無法判斷時回 `null`，不改舊品質行為。
- 不需要變更 `index.html`、`styles.css`、`sw.js`、manifest、icons、模型版本、CSV 格式或部署分支。

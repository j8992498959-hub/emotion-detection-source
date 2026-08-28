# 測試清單

## 電腦本機測試

1. 用 PowerShell 開啟 `_source-v16-6-13`。
2. 啟動本機靜態伺服器：

```powershell
python -m http.server 4173
```
3. 瀏覽器開啟 `http://127.0.0.1:4173/`。
4. 測試完成後回到 PowerShell 按 `Ctrl+C`。

## 自動測試

使用 Node.js 依序執行：`test-compat.mjs`（53）、`test-accuracy.mjs`（51）、`test-maintenance.mjs`（42）、`test-acceptance.mjs`（25）、`test-reacquire.mjs`（22）、`test-blur.mjs`（9）、`replay-test.mjs`（10）、`test-release-guards.mjs`（17）、`test-offline-package.mjs`（60）、`test-stability-quality.mjs`（22）、`test-timestamp-speech-diagnostics.mjs`（46）、`test-baseline-normalization-ab.mjs`（17）、`test-unified-regression-benchmark.mjs`（23）與 `diag-run.mjs`。Node regression assertion 總數為 397；語法檢查與 `diag-run.mjs` 不列入 assertion 總數。

`fixtures/stability-quality-frames.json` 固定覆蓋正臉、左右側臉、低光、背光、模糊、可能遮擋、Face Lost／Re-acquire 與快速表情交錯。這些 JSON／VM 測試是可重複的程式回歸證據，不等同 iPhone 或 Android 的鏡頭、曝光、效能與離線實機證據。

新增流程的預期行為：

1. 相機播放後先暖機 1 秒；暖機幀不進入 baseline、blendshape 或 emotion 歷史。
2. 沒有既存個人 baseline 時，自動要求連續 2 秒高品質自然表情；側臉、低光、背光、模糊、太遠、多人、landmark 不完整或 400ms timestamp history 偵測到 mouth-only speaking 都會重置校正計時，不會建立低品質或說話中的 baseline。
3. 情緒只使用一套整合穩定器：400ms timestamp window 分成 5 個等距時間證據槽，使用時間平衡中位數，並保留 55/42 進出遲滯、300ms dwell 與既有 1200ms 最短切換間隔。
   前置 raw-score EMA 也按實際 elapsed time 換算 alpha；完整 blendshape→EMA→calibration→timestamp pipeline 的 synthetic switch regression 必須覆蓋 5/10/30 FPS。
4. 品質阻擋幀不加入 history，但會移除超過 400ms 的舊資料；Face Lost、停止、切鏡與 Re-acquire transition 會清空全部時間歷史。
5. Diagnostics JSON 會帶出文字／數字 transition log、mouth-only activation 與 session summary；另可匯出 event-based transition CSV。既有 validation/test-log CSV 欄位與流程不變。
6. `lateInferenceFrameCount` 是單次 `detectForVideo` 耗時大於 App 當下 cadence 的次數；`droppedInferenceOpportunityCount` 是該 inference 期間跨過的額外 cadence 槽數 `max(0, floor(inferenceMs/cadenceMs)-1)`。兩者只描述 App 推論排程，不宣稱是相機或瀏覽器硬體掉幀。
   inference 與 switch/lost/reacquire summary 以完整 session 累積；transition log/CSV 為最近 200 個狀態變化，不得用其截斷長度反推完整 session 次數。
7. 所有診斷與匯出不保存照片、影片、像素、音訊、canvas、blob、base64 或 landmark 座標。
8. `fixtures/baseline-normalization-ab.json` 以同一組 synthetic blendshape／品質／timestamp 比較 Raw、現行 subtraction 與只針對 mouth/eye/eyebrow 的 Normalized Delta。六個品質情境會逐一送入正式 calibration gate，並驗證被阻擋的幀不進入 400ms calibration history；Face Lost／Re-acquire 事件也會驅動正式 stabilizer 與 temporal-clear helper。2026-08-14 固定結果未達 20% retention gate，因此正式 runtime 維持現行 subtraction；此結論不等同真人或手機實機準確度。

### Unified deterministic regression benchmark

執行命令：

```powershell
& "C:\Users\user\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe" test-unified-regression-benchmark.mjs
```

`fixtures/unified-regression-benchmark.json` 固定 26 個有序情境，涵蓋四類情緒、四類 speaking、subtle／slow／rapid smile、mouth-only、brow-only、blink、左右側臉、輕微側臉移動、低光、背光、模糊移動、嘴／眼遮擋與 Face Lost／Re-acquire。`background-noise` 與 `face-voice-conflict` 保留在相同 benchmark identity 中，但在 Voice pipeline 尚不存在時固定標記為 `NOT_EVALUATED_VOICE_PIPELINE`，不產生假造的 Voice prediction 或 confidence，也不計入臉部分類分母。

Fixture frame 僅接受已定義的 timestamp、blendshape、品質與 inference 數值欄位；影像、音訊、media payload、landmark 座標及其常見別名一律拒絕。每個已評估結果必須明確提供 scenario 起點、首次穩定時間（可為 `null`）、switch／Face Lost 計數、Re-acquire／inference 樣本與 FPS；缺欄位不得以零值代替。未支援的 Voice 情境只允許空結果，維持「未評估」語意。

測試輸出以 `UNIFIED_BENCHMARK_METRICS` 開頭的單行 JSON，包含固定四類 confusion matrix、各類 precision／recall／F1、macro F1、false positive／negative、Uncertain rate、decision coverage、emotion switch、Face Lost、Re-acquire latency、decision latency、inference mean／P95 與 FPS。`expectedEmotion` 是用於 confusion matrix 的 ground truth；`expectedOutcome` 另行鎖定目前允許的決策類型（emotion／uncertain／quality-blocked／transition），不會把不正確分類偽裝成通過。Uncertain 會降低 coverage 並計為 expected class 的 false negative；第一次取得穩定情緒不算 switch。F1 直接以 `2TP / (2TP + FP + FN)` 計算，整類漏判為 0，macro F1 固定平均四類；只有真正沒有預期樣本也沒有預測時才是 `null`。

這些結果只來自 timestamp／blendshape／品質 JSON 與 Node VM，屬 synthetic regression 證據，不代表 iPhone／Android 相機、實際曝光、效能、發熱、飛航模式離線重啟或加入主畫面已通過。

## 電腦檢查項目

### 1. 攝影機是否能開啟

1. 在頁面點「開始辨識」。
2. 瀏覽器跳出權限時，選「允許」。
3. 看到攝影機畫面，代表攝影機可開啟。

若看不到畫面，請檢查：

- Windows 隱私權設定是否允許瀏覽器使用相機。
- 瀏覽器網址是否是 `http://127.0.0.1:4173/`，不要直接開 HTML 檔。
- Chrome 或 Edge 的網址列相機圖示是否被封鎖。

首次沒有個人 baseline 時，還應依序看到「相機暖機中」與「首次自動校正」；只有正臉、光線與清晰度合格並連續滿 2 秒才會進入情緒辨識。

### 2. 前鏡頭 / 後鏡頭切換

1. 預設應為「前鏡頭」。
2. 開始辨識後，將「鏡頭」改成「後鏡頭」。
3. 畫面應切換到後鏡頭。
4. 再切回「前鏡頭」，畫面應回到自拍鏡頭。

### 3. 喜怒哀樂辨識

1. 面對鏡頭，讓臉保持在畫面中央。
2. 依序做出微笑、生氣、難過、驚訝或開心張口的表情。
3. 「目前情緒」會顯示：喜、怒、哀、樂。

注意：目前使用 MediaPipe blendshape 規則；「樂」需要微笑同時搭配張嘴或睜眼，單一 surprised 訊號不會直接判成「樂」。

### 4. 信心分數

1. 開始辨識後，看「信心分數」欄位。
2. 下方四條進度列會分別顯示喜、怒、哀、樂的百分比。
3. 數字會即時變動，代表信心分數有正常更新。

### 5. 沒有偵測到人臉提示

1. 開始辨識後，把鏡頭移開臉部。
2. 畫面提示應顯示「沒有偵測到人臉」。
3. 回到人臉畫面後，應進入 Re-acquire Stabilizer：等待連續 5 幀 Landmark 穩定，該 5 幀保留先前穩定情緒且不新增歷史或 CSV。
4. 下一幀才應恢復情緒與信心分數更新。

### 6. 離線使用

1. 以本機伺服器開啟 `http://127.0.0.1:4173/`，重新整理一次讓 Service Worker 接管最新版本。
2. 關閉 Wi-Fi 或拔掉網路。
3. 再次開啟 `http://127.0.0.1:4173/` 並按「開始辨識」。

可以看到頁面、攝影機畫面、情緒與信心分數，代表本機離線封裝與快取成功。模型已隨封裝提供，不需要先在線上下載。

離線封裝檢查：

```powershell
& "C:\Users\user\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe" test-offline-package.mjs
```

## iPhone 17 Pro 測試清單

### 測試前準備

1. 確認網站已部署到 HTTPS 網址。
2. 用 iPhone 17 Pro 的 Safari 開啟該 HTTPS 網址。
3. 不要使用 `http://`、電腦的 `127.0.0.1`，也不要直接開 HTML 檔。

### 1. HTTPS 與相機安全環境

1. 網址列應顯示 HTTPS。
2. 點「開始辨識」。
3. 若不是 HTTPS，頁面應顯示「需要 HTTPS」。

### 2. 前鏡頭預設開啟

1. 鏡頭選單預設應為「前鏡頭」。
2. 第一次點「開始辨識」時，Safari 會詢問相機權限。
3. 點「允許」後，應看到自拍畫面。

### 3. 前鏡頭 / 後鏡頭切換

1. 在辨識中將鏡頭改為「後鏡頭」。
2. 畫面應切換到後鏡頭，且影像不再左右鏡像。
3. 再切回「前鏡頭」，畫面應回到自拍鏡頭。

### 4. 模型載入狀態

1. 第一次點「開始辨識」後，畫面應顯示「模型載入中」。
2. 模型載入完成後，才會啟動相機並開始辨識。
3. 載入期間畫面不應空白。

### 5. 相機權限被拒絕

1. 重新整理頁面。
2. 點「開始辨識」後，在 Safari 權限視窗選「不允許」。
3. 頁面應顯示「相機權限被拒絕」。
4. 到 Safari 網站設定允許相機後，重新整理再測。

### 6. 沒有偵測到人臉

1. 啟動辨識後，把手機鏡頭移開臉部。
2. 頁面應顯示「沒有偵測到人臉」。
3. 將臉移回畫面中央後，應恢復情緒辨識。

### 7. 喜怒哀樂與信心分數

1. 做出微笑，確認「目前情緒」可出現「喜」。
2. 做出生氣表情，確認可出現「怒」。
3. 做出難過表情，確認可出現「哀」。
4. 做出驚喜或開心張口表情，確認可出現「樂」。
5. 每次都要確認「信心分數」與下方四條百分比有更新。

### 8. 離線使用

1. 以本機伺服器或 HTTPS 部署開啟頁面，重新整理一次讓 Service Worker 接管。
2. 開啟飛航模式。
3. 從 Safari 或主畫面圖示再次開啟。
4. 本機封裝的模型應可離線開啟並辨識，不需要先下載模型。

### 9. 加入主畫面

1. 用 iPhone Safari 開啟 HTTPS 網址。
2. 按分享按鈕。
3. 選「加入主畫面」。
4. 按「新增」。
5. 從主畫面打開「情緒辨識」，確認像 App 一樣全螢幕開啟。

## iPhone Safari 加入主畫面簡版

1. 確認正式站使用 GitHub Pages，Pages Source 為 `gh-pages / (root)`。
2. 用 iPhone Safari 開啟該 HTTPS 網址。
3. 按 Safari 下方的分享按鈕。
4. 選「加入主畫面」。
5. 按「新增」。

iPhone 上不可只用電腦的 `127.0.0.1` 網址，因為那代表 iPhone 自己，不是你的電腦。正式手機測試請使用 HTTPS 網址。

# Baseline、穩定化、品質與 Session 診斷設計

## 目標

在 `agent/self-contained-offline-package`（Draft PR #4）之上，完成近幾日尚未落地、且不與現有 Re-acquire／blurScore／PWA／CSV 機制衝突的高價值優化。

## 不變邊界

- 主模型維持 MediaPipe Face Landmarker `0.10.35`，不訓練或更換模型。
- 保留本機 `vendor/mediapipe/`、`models/face_landmarker.task` 與完全離線 Service Worker。
- 不修改 52 項 blendshape 權重、`browInnerUp 0.45`、距離門檻或既有 CSV 欄位順序。
- 不新增影像、音訊或其他敏感原始資料保存。
- 不修改、合併或部署 `gh-pages`；iPhone／Android 維持待實機驗證。
- Adaptive threshold 不納入正式流程，除非固定回放比較證明優於固定門檻。

## 方案比較與選擇

### 方案 A：在每個既有判斷點各自追加條件

改動最少，但會讓中位數、連續幀、Hysteresis、Dwell、低品質保留互相重疊，難以判斷哪一層造成切換。否決。

### 方案 B：保留 MediaPipe／情緒映射，建立單一決策與品質層（採用）

保留 blendshape 中位數與既有情緒分數，將候選情緒交給一個純函式穩定器。穩定器同時管理最近 7 幀投票、每一候選的 confidence 中位數、55/42 進出門檻、300ms dwell，以及既有 1.2 秒切換保護。品質、暖機、校正與 Re-acquire 在進入穩定器前形成單一 gate。

此方案能用固定 JSON 逐步驗證，不需要改模型或 UI 結構。

### 方案 C：另建 Worker／新框架重寫推論管線

隔離度高，但會增加 iOS Worker、離線資源與維護風險，超出本次範圍。否決。

## 架構

### 1. Capture phase

辨識流程有四個互斥階段：

- `warming`：相機啟動或恢復後 1 秒；允許 landmark 推論，不更新情緒、history 或 CSV。
- `calibrating`：只接受連續品質合格的自然表情幀，累積 2 秒後建立 baseline。
- `recovering`：沿用 PR #3 的 Re-acquire Stabilizer，五個穩定幀後下一幀恢復。
- `tracking`：品質合格時才送入情緒穩定器。

已有 baseline 時不自動重做；手動按鈕仍可重新校正。初次沒有 baseline 時，暖機結束後自動開始校正。

### 2. Baseline 品質閘門

校正幀需同時滿足：單一人臉、quality score 至少 `0.70`、不是側臉／低光／逆光／模糊／距離太遠／landmark 不完整／疑似遮擋。任何不合格幀都不寫入 baseline；為避免混合不同姿態，連續 2 秒計時與樣本會重新開始。

### 3. Landmark 完整度與疑似遮擋

MediaPipe 沒有可靠的逐點遮擋真值，因此不假裝辨識手或口罩。純函式只檢查 478 點中有限、在合理畫面範圍內的比例，以及左右眼、嘴部關鍵點的可用比例：

- 整體／區域完整度不足：`landmarkIncomplete`。
- 任一眼或嘴部嚴重缺失：`possibleOcclusion`。

兩者會阻擋 baseline 與情緒更新，但診斷文字明確標為「可能遮擋／特徵點不完整」。

### 4. 單一情緒穩定器

輸入為候選 decision、各情緒分數與時間戳。每次只更新一份 state：

- 最近 7 幀候選投票，至少 5 票。
- 候選 confidence 使用最近 7 幀中位數。
- 新情緒需達 enter `55%`、持續至少 `300ms`。
- 現有情緒分數高於 exit `42%` 時保留。
- 切換後沿用 `1200ms` 最短持有時間。
- 低品質、暖機、校正與 recovering 幀完全不進 history。

這取代舊 `applyStableDecision` 的獨立連續計數；不再疊加另一套 frame voting 或 hysteresis。

### 5. Event log 與 Session summary

只記錄文字／數值事件：capture phase、face lost/re-acquired、calibration start/reset/complete、quality state change、emotion change。事件上限 200 筆。

Session summary 包含平均品質、平均 confidence、Face Lost、Re-acquire、情緒切換、各品質原因計數與目前 capture phase，透過既有 Diagnostics JSON 匯出；既有 validation/test-log CSV 完全不變。

## 測試資料與驗證

新增固定 JSON 情境：正臉、左側臉、右側臉、低光、背光、遮擋／landmark 不完整、Face Lost／Re-acquire、快速情緒切換。測試直接呼叫 production 純函式，逐項驗證：

- 低品質不會建立 baseline。
- 只有連續 2 秒合格幀完成 baseline。
- 暖機／recovering 不更新情緒 history。
- 單幀尖峰與快速切換不造成輸出切換。
- 5/7 投票、55/42 hysteresis、300ms dwell 與 1.2 秒 hold 同時成立。
- 診斷事件去重、計數與 summary 平均值正確。
- 既有 279 項測試、語法檢查、離線包與 CSV guard 全數無退化。

## 已知限制

- 固定 JSON 可驗證決策與品質狀態，不等同真實影片或手機相機驗證。
- Landmark 完整度只能標示「可能遮擋」，不能可靠分類遮擋物。
- Adaptive threshold 留待多人／多裝置資料比較，這次不加入。

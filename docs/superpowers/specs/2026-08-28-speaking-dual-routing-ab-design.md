# 2026-08-27 至 2026-08-28 Speaking / Dual Routing A/B 設計

## 目標

在不改動正式 PWA runtime 的前提下，以同一份可重現的 29 情境 synthetic fixture 驗證兩項獨立策略：

1. 2026-08-27 Speaking-aware Facial Evidence Gate：降低正常說話造成的 Happy、Angry、Sad false positive。
2. 2026-08-28 Ambiguity vs Input-Quality Dual Routing：把可驗證的情緒歧義與不可用輸入分流，避免低品質畫面沿用舊情緒假裝是目前可靠結果。

實驗只產生可審查的 fixture、純函式、測試與報告。沒有量化改善時，不接入 `_source-v16-6-13/app.js`。

## 基準與隔離

- 唯一專案：`C:\Users\user\Documents\情緒辨識_sync_20260720`
- 基準 branch：`agent/unified-regression-benchmark`
- 基準 commit：`c70ff2de9d44fa122c83eace6b2712b5afa3ab8b`
- 實驗 branch：`agent/speaking-dual-routing-ab-20260827-28`
- 兩個 Task 使用分離函式、分離設定與分離 A/B 報表；Task 1 不調品質門檻，Task 2 不調情緒權重或門檻。

## 已有能力與禁止重做

沿用現有 400ms timestamp temporal history、mouth-motion / mouth-only detector、Happy/Sad corroboration、confidence margin、Uncertain、Hard Quality Gate、Face Lost/Re-acquire 清空、session diagnostics 與 benchmark metrics。不得建立第二套 temporal buffer、正式 CSV 或 audio model。

## 固定 29 情境資料契約

新增一份不可變更 identity 與順序的 experiment fixture，依序包含：Neutral、Happy、Angry、Sad、Neutral speaking、Happy speaking、Angry speaking、Sad speaking、快速說話、慢速說話、大聲說話、小聲說話、只做嘴型不發聲、微笑說話、皺眉說話、subtle smile、Neutral-Happy transition、slight frown、Angry-Neutral transition、Sad-Neutral transition、左側臉、右側臉、Low light、Back light、Blur/camera movement、Mouth occlusion、Eye occlusion、Face Lost、Face Re-acquire。

每一情境包含固定 `id`、`order`、`expectedLabel`、`evaluationStatus`、timestamp frames、blendshape 值、品質訊號及 deterministic inference latency。所有 A/B 只能讀同一 fixture，不得在不同組別改寫輸入。

fixture 不得包含照片、影片、像素、frame image、canvas、blob、base64、landmark 座標或音訊。

因實驗不得新增麥克風或 VAD，「大聲／小聲」只代表較大／較小嘴部 articulation 幅度的 face-motion proxy，`evaluationStatus` 必須明確標記 `FACE_MOTION_PROXY_ONLY`。報告不得把它描述成實際聲音音量驗證。

## Task 1：Speaking-aware Facial Evidence Gate

### A 組

呼叫目前正式判定 hook，不改權重、品質 gate 或 temporal 設定。

### B 組

`isSpeaking` 只沿用現有 400ms mouth-motion detector；不使用麥克風、VAD 或新模型。

僅在 `isSpeaking === true` 時，對實際參與情緒計分且易受 articulation 影響的 mouth evidence 套用單一候選係數 `1.0`、`0.7` 或 `0.4`：

- jawOpen / mouthClose
- mouthFunnel / mouthPucker
- mouthRollLower / mouthRollUpper
- mouthShrugLower / mouthShrugUpper
- mouthPressLeft / mouthPressRight
- mouthStretchLeft / mouthStretchRight
- mouthLowerDownLeft / mouthLowerDownRight
- mouthUpperUpLeft / mouthUpperUpRight

不縮放 brow、eye、cheek、nose、head pose、Face Quality、confidence margin 或 temporal consistency。

Speaking 時的情緒候選仍須有非嘴部佐證：Happy 需要 smile 加 cheek/eye；Angry 需要 brow/nose；Sad 需要 brow/eye。缺少佐證時維持上一個可靠的內部狀態或回傳 uncertain，不得硬改 Neutral；該 uncertain 必須計入 coverage 與 uncertain rate，不能用大量 uncertain 製造表面改善。

### Task 1 保留門檻

- Neutral-speaking false positive 相對 A 組至少下降 30%。
- Happy、Angry、Sad speaking recall 各自下降不得超過 5 個百分點。
- silent Happy、Angry、Sad、Neutral recall 不得下降。
- macro F1 不得下降。
- Valid-frame Coverage 下降不得超過 5 個百分點。
- Uncertain Rate 增加不得超過 5 個百分點。

若沒有任何係數同時符合全部條件，結論必須是 `NOT_RECOMMENDED_FOR_MERGE`。

## Task 2：Ambiguity vs Input-Quality Dual Routing

### A 組

使用目前 uncertainty 與 quality 邏輯，不更改情緒規則。

### B 組

新增 experiment-only `uncertaintyReason`：

- `NONE`
- `AMBIGUOUS_EMOTION`
- `LOW_INPUT_QUALITY`

路由優先順序為 LOW_INPUT_QUALITY、AMBIGUOUS_EMOTION、NONE。

`LOW_INPUT_QUALITY` 只由既有嚴重品質訊號觸發：Face Lost、嚴重 side face、landmark 不完整、severe blur、severe low/back light、severe occlusion 或 invalid frame。這些 frame 不進 Emotion Temporal Buffer，目前輸出 emotion 必須是 `null`，不得以先前穩定情緒冒充目前結果。先前狀態可只供 Re-acquire 內部流程使用。

`AMBIGUOUS_EMOTION` 僅適用於品質合格、但 top1/top2 margin 小或 temporal competition 持續的 frame。它可進既有 temporal verification，但在驗證完成前不得硬判 emotion。

FaceLandmarker 現有 production result 若沒有 per-frame tracking/presence confidence，欄位必須記為 `null`，不得以設定門檻或其他數字偽造觀測值，也不得由缺少值單獨觸發 LOW_INPUT_QUALITY。

### Task 2 保留門檻

- False Emotion Rate 相對 A 組至少下降 20%。
- LOW_INPUT_QUALITY rejection precision 至少 95%。
- 真正有效 frame 被錯誤標成 LOW_INPUT_QUALITY 的比例不得超過 2%。
- Valid-frame Coverage 下降不得超過 5 個百分點。
- macro F1 不得下降。
- AMBIGUOUS_EMOTION 經 temporal verification 後的 accuracy 不得低於 A 組對相同 frame 的 accuracy。

未同時符合全部條件時，結論必須是 `NOT_RECOMMENDED_FOR_MERGE`。

## 指標定義

共同輸出 confusion matrix、macro F1、各情緒 precision/recall、false positive、Emotion Switch Count、Uncertain Rate、Valid-frame Coverage、decision latency、P95 inference latency 與 FPS。

- 未評估 scenario 不得納入支援情境分母。
- `0`、`null` 與未評估必須分開處理。
- 首次取得穩定情緒不算 switch。
- LOW_INPUT_QUALITY rejection precision = 正確拒絕的低品質 frame / 所有被 LOW_INPUT_QUALITY 拒絕的 frame。
- Valid-frame false rejection rate = 品質有效卻被 LOW_INPUT_QUALITY 拒絕的 frame / 所有品質有效 frame。
- Unsupported pipeline 不得偽造 prediction、confidence、latency 或 FPS。
- 指標公式另以可手算的小型 fixture 測試。

## Diagnostics 與資料邊界

PoC log 只保留 timestamp、top1、top2、confidenceMargin、faceQuality、trackingConfidence、presenceConfidence、yaw、temporalConsistency、uncertaintyReason、文字標籤與數字指標。正式 validation CSV、test-log CSV、transition CSV 的 header、順序與行為全部不變。

## TDD 與驗證

每項功能依 RED、GREEN、REFACTOR 執行：先建立會因缺少 fixture contract、speaking policy 或 dual router 而失敗的測試，確認失敗原因正確後才寫最小純函式實作。

完成後執行：

- experiment focused tests
- 現有完整 Node regression suite
- `node --check _source-v16-6-13/app.js`
- `node --check _source-v16-6-13/sw.js`
- `diag-run.mjs`
- source offline-package tests
- release guards
- `git diff --check`
- model SHA-256、MediaPipe 0.10.35、PWA cache、CSV headers 與遠端 `gh-pages` SHA 確認

Node/VM/JSON fixture 結果只能標為 synthetic evidence。iPhone Safari、Android、實際相機、曝光、效能、發熱、加入主畫面及飛航模式離線重啟均為待實機確認。

## 交付

實驗分支可 commit、push 並建立 Draft PR，但不得 Ready、merge、執行 workflow、修改或 push `gh-pages`。最終依 A/B 數據分別標記 `MERGE_RECOMMENDED` 或 `NOT_RECOMMENDED_FOR_MERGE`，然後停止。

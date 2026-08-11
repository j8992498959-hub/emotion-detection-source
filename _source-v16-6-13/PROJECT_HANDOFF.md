# 情緒辨識 PWA — 專案交接文件（給 Claude Projects 當主背景）

最後更新對應版本：v16-6-13

## 一句話現況

端上（瀏覽器端）情緒辨識 PWA，判斷喜／怒／哀／樂。主模型是 MediaPipe Face Landmarker 0.10.35；目前正式站：GitHub Pages，發布來源為 `gh-pages` branch 根目錄。

## 硬限制（每次改動都要遵守）

- 不付費、不使用付費 API。
- 不重新訓練模型。
- 影像不上傳，全部在裝置端處理。
- 不更換 MediaPipe 模型版本或改回舊引擎。
- 一般功能 PR 不修改 `gh-pages`，不自動部署正式站。

## 目前正式基線

### v16-6-13（MediaPipe）
- 引擎：MediaPipe Face Landmarker（@mediapipe/tasks-vision@0.10.35），
  輸出 478 點 + 52 個 blendshape；主執行緒載入（避開 iOS Worker 限制）；
  GPU 不穩自動退回 CPU。
- 情緒判斷建立在可解讀的臉部動作（blendshape）上，由本機規則映射成喜怒哀樂，
  並有差距門檻（margin gating）、連續穩定、1.2 秒防抖、品質提示、CSV、驗證模式。
- 目前最新：v16-6-13（實機驗收與維運：PWA 版本更新提示（updatefound/waiting 偵測、立即更新/稍後、
  sessionStorage 防無限 reload）、維護工具（清除快取並重新載入、重新初始化相機/模型、匯出版本與快取狀態）、
  實機驗收勾選表 9 項＋匯出驗收報告 JSON（localStorage per 版本）、本機測試紀錄＋人工確認五鈕
  （快樂/生氣/悲傷/平靜/不確定；只存文字與分數不存影像，CSV/JSON 匯出、可清除、上限 500 筆）；
  新增 test-maintenance.mjs；未動情緒權重/browInnerUp 0.45/距離門檻，未破壞 v16-6-11/12 機制）。
  iPhone 曾於 v16-6-8 時點實機通過；本次新增的 baseline／品質 gate／穩定器／session diagnostics 仍需重新實測，
  **Android 全部待實機確認**（見 PROTOTYPE_V16.md「v16-6-13」清單，
  需附實機診斷 JSON／驗收報告 JSON／測試紀錄才可標通過）。目前來源分支快取名稱 `emotion-mvp-v16-6-13-offline-3`，尚未部署。
  v16-6-12 準確度穩定化（margin、多幀中位數、品質裁定、finalConfidence 降權）。
  v16-6-11 Android/iOS 相容性強化（preflight、階梯 fallback、watchdog、多人主臉、quality gate、診斷面板）。
  v16-6-10 修 v16-6-9 驗收問題（漏偵測不立即歸零、STABILITY 5、55% 門檻、numFaces 2）。
  v16-6-9 Android 相容性檢查與安全降級（前後鏡頭/GPU→CPU/第二 landmarker→單一/720→640/降級顯示）。
  v16-6-8 遠距離辨識改善（相機優先 1280x720+降級、偵測門檻 0.3、小臉裁切重分析、臉部大小三級、臉太小不輸出假高分）。
  v16-6-7 門檻校準第一輪（browInnerUp 0.34→0.45，修正中性/喜誤判哀）。
  v16-6-6 修正手機/PWA 開啟出現 Netlify 404（新增 _redirects）。
  v16-6-5 連拍記錄（驗證模式一鍵連續蒐集樣本，加速門檻校準）。
  v16-6-4 門檻校準資料蒐集（CSV 追加 10 個原始訊號欄 sig_*、離線分析腳本 analyze-signals.mjs）。
  v16-6-3 修正「離線就緒」卡住＋Android 換版可靠性。v16-6-2 手機版畫面優先。v16-6-1 修正 TDZ＋偵測流水燈。
  v16-6-2~5 皆未動引擎與情緒判定邏輯（只新增畫面、快取/診斷、資料蒐集欄、連拍與離線工具）。
- v16-6 新增「實機驗收面板」（端上，不上傳）：離線就緒檢查、加入主畫面狀態與安裝、
  效能讀數（GPU/CPU·延遲·FPS）、一鍵匯出 JSON 驗收報告。引擎與情緒門檻未動。

## 平台需求

- 主力：iPhone 17 Pro Safari（HTTPS）。
- 次要：Android Chrome。
- 必保留：離線、加入主畫面、CSV 匯出。

## v16 情緒映射現況（喜怒哀樂如何判斷）

- 喜：微笑（mouthSmile）為主，小微笑也能觸發。
- 怒：眉頭下壓（browDown）「或」抿唇/皺鼻（mouthPress/noseSneer）任一。
- 哀：內側眉上抬（browInnerUp）「或」嘴角下撇（mouthFrown）「或」下唇下拉
  （mouthLowerDown）任一即可（兩者皆有更強）。
- 樂：微笑同時張嘴/睜大眼；surprised 單獨高不判樂。
- 中性：臉部動作少時為中性；deadzone 濾掉靜止臉雜訊。

### 兩個關鍵可調機制
- 靈敏度滑桿（很低～很高）：直接調觸發難易度，存 localStorage。
- 中性校正：保持面無表情 2 秒記錄個人基準，之後用「相對你中性臉的變化量」判斷，
  讓細微表情抓得到、又不誤判你自己的靜止臉。

## 本次來源分支新增（尚未部署／待實機）

- Camera warm-up：相機播放後 1 秒不寫入任何 baseline 或平滑歷史；相機切換／恢復會重新暖機。
- Baseline Calibration：沒有既存 baseline 時自動收集連續 2 秒自然表情；品質不足會清空本次進度，不覆寫原有 baseline。
- Face Quality gating：納入 yaw／左右側臉、低光、背光、既有真實 blurScore、多人／距離，以及 landmark 整體、雙眼與嘴部完整度；遮擋只能標記為「可能遮擋」，不是物件遮擋辨識。
- 單一 Emotion Stabilizer：整合 400ms timestamp window／5 個等距時間證據槽／時間平衡 median／按 elapsed time 換算的 raw-score EMA／55 進入與 42 離開 hysteresis／300ms dwell／1200ms switch hold；完整 pipeline 的 5/10/30 FPS synthetic switch latency 為 800/800/766.667ms（差 33.333ms）。
- Mouth-only guard：只用既有 jaw/mouth blendshape 的持續變化與 cheek/eye/brow/nose 佐證，阻擋純嘴部活動形成新的 Happy/Sad；不使用麥克風或影像紀錄，不重調核心情緒權重。
- Event diagnostics：只在 capture、calibration、face、quality、emotion、mouthOnly 狀態改變時記錄，transition log/CSV 保留最近 200 筆；完整 session counter/latency 不依賴此截斷。Diagnostics JSON 新增 inference mean/P95、App cadence 的 late/dropped inference opportunities 與 Re-acquire latency，並提供獨立 transition CSV。既有 validation/test-log CSV 完全不改。
- Adaptive threshold 未加入：目前固定回歸資料沒有證明它優於固定門檻；避免加入未驗證公式或 Confidence×FaceQuality 類乘法作為新判定規則。
- PWA 快取更新為 `emotion-mvp-v16-6-13-offline-3`，讓日後手動部署後的既有安裝版能收到本次 `app.js`；MediaPipe 仍為 0.10.35，模型與本機 runtime 路徑不變。本分支尚未部署。

## 待辦 / 下一步

1. （第一輪已校準，下一輪待多人資料）門檻校準：v16-6-4 起，驗證模式 CSV 會記錄每筆樣本的
   原始訊號（sig_smile/browDown/browInnerUp/frown/lowerDown/lipPress/sneer/jawOpen/eyeWide…）。
   做法：開驗證模式→標記表情→擺好表情點「連拍記錄」保持 1~2 秒再點「停止連拍」（v16-6-5，每幀自動記一筆，
   比單張手按快很多），每個表情累積 15~30 筆、中性 20+ 筆、涵蓋不同人臉→匯出 CSV→
   在電腦跑 `node analyze-signals.mjs <csv...>`，它會算出各表情訊號分布並
   給「建議門檻」（中性 p90 當 deadzone、各表情主訊號 p25 當觸發下限、哀/怒分離檢查）。
   最後據建議值調整 app.js 的 `SIGNAL_FLOORS` 與 `signalsToExpressions` 權重，取代目前猜測值。
   第一輪（v16-6-7，426 筆單人資料）：已把 browInnerUp floor 0.34→0.45，修正「中性/喜誤判哀」。
   未解：怒/哀對該受測者 MediaPipe 訊號太弱（偵測不到）、淡微笑偏弱。下一輪建議收 2~3 人資料，
   再決定是否動 happy/angry 權重（屬非保守變更）。詳見 PROTOTYPE_V16.md「v16-6-7」。
2. iPhone 17 Pro 與一支 Android 完整實機驗收（穩定性、效能/發熱、離線、加入主畫面）。
   可用 v16-6 的「實機驗收面板」逐機確認：離線就緒燈、是否已以 App 模式執行、
   FPS/延遲/是否掉進 CPU 相容模式，並「匯出驗收報告」逐機留存對照。
3. 以 iPhone 17 Pro 優先實測首次 1 秒暖機＋2 秒 baseline：刻意在校正途中轉左右側臉、遮嘴、降低光線，再恢復正臉，確認低品質不會完成 baseline；同時匯出 Diagnostics JSON 比對 transition log 與 session summary。
4. 驗證 Re-acquire 五幀等待、blurScore、安全降級與 Replay 指標是否和 iPhone／Android 真機觀察一致。

## 部署方式

- 正式站使用 GitHub Pages，來源固定為 `gh-pages` branch 的 `/ (root)`。
- 功能開發先在來源 branch 完成測試並建立 Pull Request；PR 不直接修改或合併 `gh-pages`。
- 只有收到明確部署指示後，才另行同步已驗證內容到 `gh-pages`；不得由一般功能提交自動部署。
- PWA 快取名稱已由 `offline-1` 更新為 `offline-2` 以交付新版 App 外殼；模型版本與模型檔未調整。

## 與 Claude 協作的提醒

- Claude 的工作環境不會跨對話保留檔案。要請 Claude 改程式時，
  把最新的 zip 上傳到該對話當基底最保險；本知識庫文件用於快速掌握背景與決策。

## 檔案清單（原始碼）

index.html / app.js / styles.css / sw.js / manifest.webmanifest / icons/
本機工具（不影響 PWA 運作）：test-acceptance.mjs（25 項）、test-compat.mjs（53 項）、test-accuracy.mjs（51 項）、
test-maintenance.mjs（42 項）、test-reacquire.mjs、test-blur.mjs、replay-test.mjs、test-stability-quality.mjs、diag-run.mjs 與 analyze-signals.mjs。
（說明文件：PROTOTYPE_V16.md 有完整版本演進；本檔為精簡交接版）

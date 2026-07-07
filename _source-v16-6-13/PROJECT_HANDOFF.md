# 情緒辨識 PWA — 專案交接文件（給 Claude Projects 當主背景）

最後更新對應版本：v16-6-13

## 一句話現況

端上(瀏覽器端)情緒辨識 PWA，判斷喜/怒/哀/樂。目前同時維護兩條線：
已部署的 v15（穩定後備）與 v16 原型（換引擎、實驗中）。

## 硬限制（每次改動都要遵守）

- 不付費、不使用付費 API。
- 不重新訓練模型。
- 影像不上傳，全部在裝置端處理。
- 不破壞已成功部署的 v15。

## 兩條線

### v15（正式 / 後備，不要動）
- 引擎：face-api.js（TinyFaceDetector + tiny landmark + 表情模型）。
- 已部署於 Netlify（正式網址）。快取名稱 `emotion-mvp-v15`。
- 具備：iPhone Safari 可用、加入主畫面、離線、CSV 匯出、Android 相容、
  landmark 對齊與側臉角度、光線/距離/側臉品質提示。

### v16（原型 / 實驗，獨立測試網址，不可覆蓋 v15）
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
  iPhone 已實機通過（v16-6-8 時點）；**Android 全部待實機確認**（見 PROTOTYPE_V16.md「v16-6-13」清單，
  需附實機診斷 JSON／驗收報告 JSON／測試紀錄才可標通過）。快取名稱 `emotion-mvp-v16-6-13`。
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
3. 判定 v16 是否升為正式版；若 iPhone Safari 不穩或太慢，退回 v15 + 差距門檻。

## 部署方式

- 把對應 zip 解壓縮，整包（含 icons/ 與根目錄的 `_redirects`）上傳到 Netlify。
- `_redirects`（v16-6-6 起）必須在發佈根目錄，提供「任何路徑找不到就回 index.html」的 fallback，
  避免手機/從主畫面啟動時出現 Netlify 404。整包上傳即在根，無需額外設定。
- v16 請用「另一個」Netlify 網址，不要覆蓋 v15 正式站。
- 每次改動會升快取名稱（例如 v16-6-6），覆蓋上傳後重整即可生效。

## 與 Claude 協作的提醒

- Claude 的工作環境不會跨對話保留檔案。要請 Claude 改程式時，
  把最新的 zip 上傳到該對話當基底最保險；本知識庫文件用於快速掌握背景與決策。

## 檔案清單（原始碼）

index.html / app.js / styles.css / sw.js / manifest.webmanifest / icons/
本機工具（不影響 PWA 運作）：test-acceptance.mjs（純函式測試 25 項）、test-compat.mjs（相容性/降級測試 18 項）、
diag-run.mjs（頂層執行回歸防護）、analyze-signals.mjs（門檻校準離線分析，待辦#1）。
（說明文件：PROTOTYPE_V16.md 有完整版本演進；本檔為精簡交接版）

# v16：MediaPipe blendshape 引擎版本演進

目前主模型為 Google MediaPipe Face Landmarker 0.10.35（輸出 478 點特徵與 52 個 blendshape 表情係數）。目前正式站：GitHub Pages，來源固定為 `gh-pages / (root)`；來源 branch 的功能 PR 不直接修改正式站，也不自動部署。

本文件保留 v16 從原型到目前正式基線的版本演進。下方早期章節中的舊版比較、舊部署問題與當時驗收結果都屬歷史紀錄，不再是目前的操作指引；目前部署與安裝請以 `README.md`、`PROJECT_HANDOFF.md` 與 `INSTALL_IPHONE.md` 為準。

## 目前來源分支未部署增量（2026-08-10）

- 原本固定 8 幀 median／7 幀 voting 改為 400ms timestamp window 與 5 個等距時間證據槽，前置 raw-score EMA 亦按 elapsed time 換算 alpha；保留 55/42 hysteresis、300ms dwell、1200ms switch hold。
- Face Lost、停止、切鏡與 Re-acquire 清空時間歷史；品質阻擋不新增樣本，並移除過期資料。
- 新增 mouth-only activation，只用 jaw/mouth 時序及 cheek/eye/brow/nose 佐證阻擋說話造成的新 Happy/Sad，不使用麥克風、不改核心權重。
- session summary 新增完整 session 的 inference mean/P95、late inference、dropped inference opportunities、emotion switch counter 與 Re-acquire latency；最近 200 筆 transition log 截斷不影響 summary。late 是 inference 耗時超過 App cadence；dropped opportunity 是 inference 期間跨過的額外 cadence 槽，不代表相機硬體掉幀。
- 新增獨立 event transition CSV；既有 validation/test-log CSV header 與行為不變。快取名稱同步為 `emotion-mvp-v16-6-13-offline-3`，MediaPipe 仍是 0.10.35。本來源分支尚未部署。

## 這版和 v15 的差別

- 引擎：MediaPipe Face Landmarker（主執行緒載入，未使用 Web Worker，以避開 iOS 限制）。
- 情緒判斷改建立在**可解讀的臉部動作**（blendshape）上，而非 face-api 的黑箱 7 類：
  - 喜＝微笑（mouthSmile）
  - 怒＝眉頭下壓（browDown）＋抿唇/皺鼻
  - 哀＝**內側眉上抬（browInnerUp）**＋嘴角下撇（mouthFrown）
  - 樂＝微笑同時張嘴/睜大眼（沿用 v13 規則：surprised 單獨高不判樂）
  - 「內側眉上抬 vs 眉頭下壓」正是把**哀和怒分開**的關鍵，這是 face-api 做不到的。
- 新增**差距門檻（margin gating）**：最高與次高情緒太接近時直接顯示「不確定」，
  不在易混淆情緒間硬猜。
- GPU(WebGL) 不穩時自動退回 CPU delegate（針對 iOS Safari 的已知不穩定）。
- 沿用 v13~v15 的平滑、連續 5 次穩定、1.2 秒防抖、品質提示（光線/距離/側臉）、
  驗證模式與 CSV 匯出。

## 要先在 iPhone 17 Pro Safari 確認的四件事（最重要）

1. **穩定性**：帶 blendshapes 的模型在 iPhone Safari 上能不能載入、能不能持續辨識
   不崩潰（這是 MediaPipe 在 iOS Safari 的已知風險點）。若 GPU 出錯，畫面會顯示
   「已切換為相容模式（CPU）」，這代表 fallback 有作用。
2. **效能 / 發熱**：FPS 是否堪用、長時間用會不會過熱（除錯列會顯示 inferEma 毫秒數）。
3. **離線**：第一次連線成功辨識後，重新整理 → 開飛航模式 → 再開，能不能離線辨識。
4. **準確率**：對著鏡頭做喜、怒、哀、樂，看「哀」和「怒」是不是真的比 v15 更分得開。

## 測試步驟

1. 用 iPhone Safari 開啟 v16 的新 HTTPS 網址。
2. 標題應顯示「情緒辨識 v16 原型（MediaPipe）」。
3. 點「開始辨識」，允許相機，做表情測試上面四點。
4. 同樣的步驟在一支 Android Chrome 再跑一次。
5. 可開「驗證模式」收集標記樣本並匯出 CSV，和 v15 的 CSV 做對照。

## 判讀結果

- 四項都過、而且哀/怒明顯更分得開 → 值得正式升 v16，把引擎換掉。
- iPhone Safari 上會崩、或 CPU fallback 後仍太慢 → 維持 v15，改走「v15 + 差距門檻」。

## 已知限制

- blendshape→喜怒哀樂的對應規則是**初版啟發式**，門檻仍需依實機微調。
- 預設模型是自拍取向（BlazeFace short-range），前鏡頭佳、後鏡頭遠距會弱。
- 首次離線前需在有網路時成功載入一次（WASM 與 .task 模型約數 MB）。
- 仍未重新訓練模型、未使用付費 API、影像不上傳，全部端上處理。

## 自動測試（本機，14 項通過）

- 既有行為保留：55/70/85 門檻、surprised 高不判樂、happy+surprised 可判樂、CSV 13 欄位。
- 差距門檻：喜怒接近→不確定；喜明顯領先→不觸發。
- blendshape 映射：微笑→喜、內側眉上抬+下撇→哀、眉下壓+抿唇→怒；
  且**哀與怒互相壓低**（sad 樣本 angry<0.2、angry 樣本 sad<0.2）。
- MediaPipe 偏頭角度：正面≈0、側臉變大。

---

## 更新紀錄

### v16-2（觸發靈敏度調校 + Android 確認）

- 修正「面無表情誤判為哀」：blendshape 加 deadzone（browInnerUp 殘值歸零），
  哀改以嘴角下撇為主訊號；四條 bar 改顯示絕對強度，中性臉四條皆趨近 0。
- 修正上一版「表情變得難觸發」：放寬 deadzone、加上增益、加快中性分數下降、
  放寬中性門檻，並把穩定門檻由連續 5 次降為 4 次。
  經完整管線測試（含平滑→穩定→決策），喜/怒/哀/樂在「中等強度」即可穩定觸發，
  面無表情仍維持「中性」、四條 bar 為 0。
- Android：沿用 v14/v15 的 Android 相容處理（前/後鏡頭、裝置選擇、權限與
  不支援瀏覽器提示、較長偵測間隔）；MediaPipe 在 Android Chrome 支援良好，
  GPU 不穩會自動退回 CPU。
- 穩定性：detectForVideo 時間戳改為嚴格遞增，避免部分裝置丟錯。

### 自動測試（本機）

- 核心邏輯 14 項通過。
- 完整管線（10 種情緒×強度情境）全部通過：
  中性→中性且 bar=0；喜/怒/哀/樂在中等與高強度皆正確觸發。

### Android 快速驗收

1. Android Chrome 開啟 v16 新網址，標題顯示「v16 原型（MediaPipe）」。
2. 允許相機 → 前鏡頭出現；切後鏡頭可用；可用「攝影機裝置」指定。
3. 做喜/怒/哀/樂，確認會觸發；面無表情時四條 bar 接近 0。
4. 驗證模式可記錄樣本並匯出 CSV。
5. Chrome ⋮ →「安裝應用程式」可加入主畫面；首次連線後可離線開啟。

### v16-3（針對「怒偏難 / 小微笑偵測不到」再調）

- 怒：眉頭下壓「或」抿唇/皺鼻皆可觸發（抿嘴型生氣也偵測得到），並提高增益。
- 喜：降低微笑 deadzone、提高增益，小幅度微笑即可觸發。
- 中性分數在有動作時下降更快，弱但真實的表情不再被中性吃掉；
  靜止臉（deadzone 後無動作）仍維持中性、四條 bar 為 0。
- 「不確定」門檻由 55% 降為 40%，讓中低強度表情更容易得到明確判斷。
- 完整管線測試新增「小微笑 / 微微笑 / 偏弱的怒 / 抿嘴型的怒」情境，全部通過。

### v16-4（細微表情：個人化中性校正 + 靈敏度滑桿）

固定門檻無法同時兼顧「不同人的靜止臉」與「細微表情」，因此改為可調 + 可校正：

- **靈敏度滑桿（很低～很高，預設中）**：直接調整觸發難易度。表情細微就往「高」調。
  設定會記住（localStorage）。
- **校正中性表情**：按下後保持面無表情 2 秒，App 會記錄「你自己的中性臉基準」，
  之後用「相對於你中性臉的變化量」判斷。好處：
  - 細微表情（相對你自己的中性有變化）就偵測得到。
  - 你自己的靜止臉（即使天生嘴角下垂、眉型特別）不會被誤判。
  - 可放心把靈敏度調高而不易誤觸。
- **清除校正**：恢復預設判斷。

建議用法：先按「開始辨識」看到鏡頭 → 保持面無表情按「校正中性表情」→
再把靈敏度調到你覺得剛好的位置（細微表情調高、容易誤觸調低）。

驗證（本機）：高靈敏未校正時，天生嘴角下垂的靜止臉會誤判為哀(100)；
完成校正後同一張臉→中性(哀 0)，而該人的細微微笑仍正確判為喜(84)。

### v16-5（修正「哀」+ 即時原始訊號讀數）

- 修正「誇張的哀也沒反應」：原本「哀」只認「嘴角下撇(mouthFrown)」，但 MediaPipe
  對許多人的難過臉不太輸出 mouthFrown。改為「內側眉上抬」或「嘴角下撇」或「下唇下拉」
  任一即可觸發（兩者皆有時更強），中性臉仍維持乾淨。
- 新增**即時原始訊號讀數**：辨識時除錯列會顯示
  「笑/壓眉/抬眉/撇嘴/下唇/抿嘴/張嘴/睜眼」的即時百分比（你臉部各動作在 MediaPipe
  的真實輸出）。這讓門檻調整可以照實機數值進行，不再用猜的。
  - 用法：做某個表情時，看哪幾個數字會明顯上升，回報給開發者即可精準調整。
- 測試：哀可由抬眉 / 下唇下拉 / 撇嘴任一觸發；喜/怒/樂、校正、靈敏度皆未退步。

### v16-6（實機驗收面板：離線就緒 / 加入主畫面 / 效能讀數 / 報告匯出）

引擎與喜怒哀樂門檻完全未動（表情判斷不會退步）；本版只「把驗收看得到、可重複、可記錄」，
所有資訊皆端上運算，不上傳、不呼叫外部 API。新增可摺疊的「實機驗收面板」（標題下方，預設展開）：

- **離線就緒指示**：用 Cache API 實際檢查 App 外殼（index/app.js/styles/manifest）
  與模型必要資源（vision_bundle.mjs、face_landmarker.task）是否都已快取。
  全部命中→「離線就緒 ✅」；缺項→「尚未就緒」並提示「請在有網路時成功辨識一次」。
  首次成功載入並 `cacheModelAssets()` 後會自動重檢、翻為就緒。
- **加入主畫面狀態 + 安裝**：偵測是否已以 App 模式執行
  （`display-mode: standalone` 或 iOS `navigator.standalone`）。
  - iOS Safari：顯示「分享鍵 → 加入主畫面」教學。
  - Android Chrome：攔截 `beforeinstallprompt`，提供「安裝到主畫面」按鈕；
    `appinstalled` 後更新狀態。
- **效能 / 穩定讀數**：運算模式（GPU / CPU 相容模式）、推論延遲（inferEma ms）、
  估算偵測頻率（FPS，新增 `computeCadenceEma` 以連續偵測間隔做 EMA）。
  CPU 相容模式、延遲過高（>230ms）、FPS 過低（<4）會以顏色標示，發熱/掉速一眼可見。
- **一鍵匯出驗收報告（JSON）**：彙整版本、UA、平台、語言、螢幕/DPR、standalone/顯示模式、
  離線就緒與缺項、Service Worker 狀態、delegate、inferEma、偵測間隔、FPS、線上狀態與時間戳，
  可逐機留存對照（純本機，不上傳）。

不動 v15：v15 維持 `emotion-mvp-v15` 獨立快取與正式網址。本版快取名稱升為 `emotion-mvp-v16-6`。

#### 自動測試（本機，新增 25 項）

- `node test-acceptance.mjs`：直接從 app.js 擷取純函式執行。
- `computeCadenceEma`：首筆回傳該間隔、忽略非正值與 >5s 的暫停間隔、EMA 平滑正確。
- `buildAcceptanceReport`：CPU→相容模式旗標、GPU→否、FPS 換算、離線缺項透傳、
  數值取整、空輸入預設值（version 空字串 / displayMode=browser / delegate=unknown 等）。

### v16-6-1（修正 v16-6 的 TDZ 致命錯誤 + 偵測流水燈）

**修正（致命）**：v16-6 把 `let acceptancePerfTimer = 0;` 宣告在檔案最底部，
但 `initAcceptancePanel()` 在頂層 init 區（檔案上方）就被呼叫。`let` 不像 `function`
會被提升初始化，於是在頂層執行到該呼叫時存取此變數→丟 `ReferenceError`（TDZ），
**整個 app.js 頂層執行就此中斷**。連鎖後果：

- 中斷點之後的 `let faceLandmarker = null;`（及品質 canvas）永遠停在 TDZ →
  `loadModels` 設定它、`detectEmotion` 讀取它都丟錯 → 偵測完全進不去：
  **無方框、喜怒哀樂分數恆為 0**。
- `initAcceptancePanel` 沒跑完 → 驗收面板停在 HTML 預設字「檢查中…」「--」。
- 相機本身仍可開（事件監聽在中斷點之前就掛好了），所以症狀是「相機會動但偵測死掉」。

修法：把 `acceptancePerfTimer`（與後加的 `detectBeatTimer`）宣告移到檔案頂端；
並把頂層的 `initAcceptancePanel()` 呼叫包進 try/catch，讓驗收面板**永遠不可能**
再拖垮核心偵測流程。快取名稱升 `emotion-mvp-v16-6-1` 以確保重新部署時清掉壞掉的舊快取。

**新增：偵測流水燈**。相機畫面左上角一個小綠點，`detectForVideo` 每成功跑一次就閃一下
（不論有沒有偵測到臉）。用途——一眼分辨「偵測有跑但沒分數」（燈在閃）還是
「偵測根本沒跑」（燈不動），停止辨識時熄滅。

**回歸防護（本機）**：新增 `diag-run.mjs`，在 Node vm 沙箱以 DOM stub 實際執行 app.js 頂層，
確認不再丟 TDZ 例外、且驗收面板各欄位會被更新。`node --check`、25 項純函式測試、
DOM id 對應（40 個全中）皆通過。

### v16-6-2（手機版畫面優先：首屏直接看到喜怒哀樂）

純畫面（HTML/CSS）調整，**引擎、情緒門檻、所有 DOM id 與 app.js 邏輯皆未動**，表情判斷不會退步。
目標：手機不用滑動就能同時看到鏡頭與喜怒哀樂四條分數。

- **實機驗收面板預設收合**：`<details>` 拿掉 `open`，需要時點開即可（內容與按鈕不變）。
- **相機原始畫面測試區預設隱藏**：改成預設收合的 `<details>`（保留 `#rawVideo` 與 `is-rear` 切換邏輯），
  挪到設定區下方，平常不佔首屏空間。
- **鏡頭畫面縮短**：長寬比 3/4 → 4/5，最大高度 64dvh → 46dvh（手機 40dvh），畫面更扁、留空間給分數。
- **目前情緒 + 信心疊在鏡頭上**：新增 `.cam-readout`（鏡頭右上角，不隨鏡像翻轉），
  `#emotionLabel`、`#confidenceLabel` 移到此處；原 result-panel 只保留「信心等級 / 輔助狀態」並縮小字級。
- **喜怒哀樂分數移到鏡頭正下方**：meter-panel 緊接相機，再下面才是「開始辨識/停止」；
  手機標題列字級壓縮（h1 1.7rem），首屏即可見四條分數。

快取名稱升 `emotion-mvp-v16-6-2`。本機 `node --check`、25 項純函式測試、diag-run（頂層執行＋面板更新）皆通過；
mobile（375×812）預覽確認鏡頭＋四條分數＋開始鈕一屏可見、情緒/信心已疊在鏡頭上。

### v16-6-3（修正「離線就緒」卡在尚未就緒 + Android 換版可靠性）

**問題**：實機（Android Chrome 居多）按「開始辨識」、模型已載入（驗收面板 GPU / 延遲 / FPS 都有值），
但「離線就緒」仍為紅字「尚未就緒」。成因：升版會換快取名並刪掉舊快取，而原本 `cacheModelAssets()`
只用 `cache.add()` 批次塞、失敗即靜默跳過；若 SW 安裝時序未完成、或單次 `cache.add` 因暫時性網路 / CORS
失敗，離線檢查就一直找不到模型 / 外殼而卡住。面板又只顯示「尚未就緒」沒說缺哪一項，手機上無從排查。

**修法（只動快取與診斷，引擎/情緒門檻完全未動）**：

- `cacheModelAssets()` 改為**兩段式**：先批次補模型 / wasm，再**逐項確認**「離線啟動必需」資源
  （模型 `.mjs` + `.task` 與 App 外殼 index/styles/app/manifest）是否已在快取；**缺的就明確 `fetch`＋`cache.put`
  補上**。如此 SW 安裝時序或單次 add 失敗都能在「開始辨識」當下自動修復，離線就緒可靠翻綠。
- 「尚未就緒」時，驗收面板狀態列**明確列出實際缺的檔名**（如 `face_landmarker.task`），方便在 Android 上
  一眼判斷是模型沒進快取還是外殼沒進快取，並提示按「重新檢查」或重整即可補上。

**Android 相容性確認**：本版與 v16-6-2 皆為畫面 / 快取層調整，未動 Android 既有處理——
前/後鏡頭與裝置選擇、`beforeinstallprompt` 安裝按鈕、較長偵測間隔（300ms）、GPU 不穩自動退回 CPU 皆保留。
原始鏡頭測試區改為 `<details>` 後 `is-rear` 鏡像切換邏輯不變。

快取名稱升 `emotion-mvp-v16-6-3`。本機 `node --check`、25 項純函式測試、diag-run 皆通過；
瀏覽器預覽確認頁面無 JS 例外、SW 接管頁面、離線就緒可自動翻為「離線就緒」。

### v16-6-4（門檻校準資料蒐集 + 離線分析腳本，待辦#1）

目標：把 `signalsToExpressions` 那些**手調、用猜的**門檻/權重，換成**實機量出來**的值。引擎與現有判定邏輯未動，
只是把校準需要的原始資料蒐集起來、並提供離線分析工具。

- **驗證模式 CSV 追加原始訊號欄**：每筆樣本現在多記 `deriveSignals` 的**校正前原始訊號**（0~1）：
  `sig_smile / sig_cheek / sig_browDown / sig_browInnerUp / sig_frown / sig_lowerDown / sig_lipPress /
  sig_sneer / sig_jawOpen / sig_eyeWide`，外加「已個人校正」欄。**前 13 欄完全不變**（向後相容）。
  snapshot 多存 `signals` 與 `calibrated` 兩個欄位（`createSnapshot` 以 `snapshotSignals()` 正規化，
  未偵測到臉時補 0，不會丟錯）。CSV 檔名改用動態 `APP_VERSION`（原本寫死 v16-5）。
- **離線分析腳本 `analyze-signals.mjs`**（純本機、不連網）：
  `node analyze-signals.mjs <一或多個 emotion-validation-*.csv>`。依「人工標記表情」分組，
  對每個訊號算 p10/p25/中位/p75/p90/平均，並產出**資料驅動的建議門檻**：
  - deadzone/`SIGNAL_FLOORS` 建議＝各訊號在「中性」樣本的 p90＋餘量（對照目前程式值，差異大者標記）。
  - 各表情主訊號「觸發下限」參考＝該表情樣本的 p25。
  - 哀 vs 怒 的關鍵分離訊號（browInnerUp / browDown）混淆檢查。
- 順手清掉 `deriveSignals` 裡重複的 `lowerDown` 定義（同值、無行為改變）。

**蒐集建議**：每個表情至少 15~30 筆、中性 20+ 筆，最好涵蓋不同人臉；做表情時對齊「峰值」再按「記錄目前樣本」。
拿到分析結果後，再據建議值調整 `SIGNAL_FLOORS` 與 `signalsToExpressions` 權重，即完成待辦#1 的「資料驅動校準」。

快取名稱升 `emotion-mvp-v16-6-4`。本機 `node --check`（app.js + analyze-signals.mjs）、25 項純函式測試、
diag-run 皆通過；analyze-signals 以臨時 CSV 端到端實跑正常；瀏覽器端 `buildCsv` 驗證輸出 24 欄、`sig_*` 全到位。

### v16-6-5（連拍蒐集：加速門檻校準資料收集）

承 v16-6-4，蒐集資料若靠單張手按很慢、也難對齊表情峰值。本版在驗證模式新增**連拍記錄**（引擎與判定未動）：

- **切換式連拍**：驗證模式下新增「連拍記錄」按鈕。點一下開始 → 之後**每偵測到一幀有效臉就自動記一筆**，
  按鈕顯示即時筆數「停止連拍 (N)」並紅色脈動；再點一下停止，狀態列回報本次新增筆數與總筆數。
- **只記有效臉**：連拍記錄掛在 `detectEmotion` 偵測到臉的成功路徑（`captureBurstSample()`），
  未偵測到臉的幀不會記入，避免污染資料。
- **安全上限**：`BURST_MAX_SAMPLES=300` 或 `BURST_MAX_MS=20000` 任一達到即自動停，避免忘了關而無限累積。
- **狀態聯動**：關閉驗證模式或按「停止」辨識時，若正在連拍會自動停止；連拍中會鎖住「記錄目前樣本／匯出／
  清除／報告」避免誤觸。記錄邏輯抽成共用 `pushSample()`，單筆記錄與連拍共用同一條路徑。

用法：開驗證模式→選標記表情→擺好表情→點「連拍記錄」保持 1~2 秒→點「停止連拍」，換下一個表情重複即可。
之後一樣匯出 CSV，丟給 `analyze-signals.mjs` 分析。

快取名稱升 `emotion-mvp-v16-6-5`。本機 `node --check`、25 項純函式測試、diag-run（退出碼 0）皆通過；
瀏覽器端驗證：連拍按鈕初始鎖定→啟用驗證模式後解鎖→未開始辨識時點擊正確提示且不誤入連拍，頁面無 console 例外。

### v16-6-6（修正手機/PWA 開啟出現 Netlify 404：新增 _redirects fallback）

**現象**：電腦正常，但在 iPhone（後也要保證 Android）開啟時跳出 Netlify 的「Page not found」404。
這是**部署層路由問題、與 app 程式無關**——本站是純靜態單頁，沒有「找不到路徑就回首頁」的規則，
因此手機開到非根路徑（舊書籤／網址自動補全／從主畫面圖示啟動時的 start_url 解析／深層連結）就會 404。

**修法**：新增 Netlify `_redirects`，把任何不存在的路徑**改寫**（rewrite，200，非 301/302 轉址）回 `index.html`：

```
/*    /index.html   200
```

- 實際存在的靜態檔（app.js、styles.css、sw.js、manifest、icons/…）Netlify 會**優先直接服務**，
  只有「找不到的路徑」才套用此規則，不影響正常資源載入，也不影響 SW 的離線導覽 fallback。
- iPhone 與 Android 一體適用。
- `_redirects` 必須位於發佈根目錄（整包上傳即在根）。

快取名稱升 `emotion-mvp-v16-6-6`（同時讓重新部署清掉手機上可能殘留的壞舊快取）。
本機 `node --check`、25 項測試、diag-run 皆通過；`_redirects` 為 Netlify 部署層設定，本機靜態伺服器不解析，
需上傳 Netlify 後以手機實際開啟確認。若上傳後仍 404，請確認手機網址列開的是正確的 v16 網域（非舊網址／打錯）。

### v16-6-7（門檻校準第一輪：修正「中性/喜被誤判哀」，保守通用）

依實機資料（426 樣本，2 份 CSV，用 `analyze-signals.mjs` 分析）校準。**關鍵發現**：`browInnerUp`
（內側眉上抬）各表情中位數呈現**反向**——中性 0.490、喜 0.433、樂 0.229、怒 0.161、哀 0.117。
即受測者「面無表情」時 browInnerUp 就有 ~0.49，遠高於原門檻 0.34 → 中性/喜被持續誤判成「哀」；
而其「做哀」時 browInnerUp 反而最低（MediaPipe 對該臉持續輸出高 browInnerUp，疑與眉型/眼窩有關）。

採「保守通用」調整（使用者選擇；只動爭議最小、具通用正當性的門檻，不動權重）：

- **`SIGNAL_FLOORS.browInnerUp`：0.34 → 0.45**。理由：MediaPipe 對許多人靜止臉的 browInnerUp 都有殘值，
  真正的內側眉上抬通常 ≥0.45，0.34 過低。效果（test hooks 實測，未校正、sensitivity=3）：
  - 中性（browInnerUp 0.49）：原本判哀 → 改後 **neutral 71 / sad 7**，判中性 ✓。
  - 一般人明顯做哀（browInnerUp 0.6）：**sad 26**，仍能觸發哀（0.45 沒擋死正常哀）✓。
  - 受測者的哀（browInnerUp 0.117）：判中性（誠實：MediaPipe 對該臉的哀沒給出可用訊號）。

**未解（受 MediaPipe 上游訊號限制，非門檻能解）**：
- 怒：該受測者 browDown 中位僅 0.014、lipPress/sneer 幾乎無 → 怒 ≈ 中性，偵測不到。
- 哀：無專屬訊號（frown/lowerDown ≈0、browInnerUp 反向）→ 偵測不到。
- 淡微笑：該受測者喜的 smile 中位僅 0.051，貼近 floor 0.05 → 要笑明顯一點才判喜（保守版未動 happy 邏輯）。

**對基線異常者的根治建議**：browInnerUp 基線特別高者，務必用「校正中性表情」——校正後門檻改為個人基線+0.02，
可徹底擋掉高基線誤判。

快取名稱升 `emotion-mvp-v16-6-7`。`node --check`、25 項測試、diag-run 皆通過；瀏覽器 test hooks 驗證如上、無 console 例外。
（後續若要改善「淡微笑、怒」需更多人資料或調 happy/angry 權重，屬非保守變更，留待下一輪。）

### v16-6-8（遠距離辨識改善；不動情緒權重與 browInnerUp 門檻）

目標：手機離臉較遠時辨識不到 / 不準。**完全未動情緒權重與 browInnerUp 門檻**（沿用 v16-6-7）。

1. **相機優先 1280x720**：`buildCameraCandidates` 改為先試 1280x720（指定裝置→facingMode→自動），
   失敗自動降級 640x480 → 無限制 → 320x240。遠距離臉部像素更多，blendshape 更可靠。
2. **MediaPipe 偵測門檻保守下調**：`createFaceLandmarker` 加
   `minFaceDetectionConfidence/minFacePresenceConfidence/minTrackingConfidence = 0.3`（預設約 0.5），
   讓較遠/較小的臉更容易被偵測；不再更低以免誤偵測。
3. **小臉裁切重分析**：臉高 < 畫面 34%（`FACE_CROP_RATIO`）時，從原始畫面裁切臉部（外擴 40%）放大到
   256×256，用**獨立的 IMAGE 模式 landmarker** 取較高解析度的 blendshape 餵情緒判斷。
   - 定位/畫框/yaw 仍用整張 VIDEO 偵測結果（座標正確、不破壞 VIDEO 追蹤連續性）。
   - IMAGE landmarker 延遲、非阻塞建立，失敗永久降級為整張偵測（`try/catch`，不致命）；GPU→CPU 切換時一併重建。
4. **臉部大小品質三級**（`assessFaceQuality` 回傳 `distanceLevel` + 文字）：
   - faceSizeRatio ≥ 0.30 → 「距離適中」
   - 0.16 ≤ ratio < 0.30 → 「距離稍遠，結果僅供參考」（trust 0.6）
   - ratio < 0.16 → 「距離太遠，請靠近鏡頭」（trust 0.25）
5. **臉太小不輸出假高分**：`distanceLevel === "tooFar"` 時，主判斷改顯示「請靠近鏡頭」、標不確定、信心清空（meter 仍顯示訊號供參考）。
6. **未動**情緒權重與 `SIGNAL_FLOORS.browInnerUp`（0.45 不變）。
7. **保留** iPhone Safari/PWA/離線/前後鏡頭：相機候選保留 facingMode 前後與指定裝置；IMAGE landmarker 共用已快取的 WASM/模型，不影響離線；未動 SW/manifest。

**本機測試（可驗證部分）**：`node --check`、25 項純函式測試、diag-run（退出碼 0）通過；
瀏覽器 test hooks 驗證 `assessFaceQuality` 三級分級與 trust 正確（0.50→適中、0.22→稍遠、0.10→太遠、邊界 0.30/0.16 正確、側臉與距離可並存）；頁面無 console 例外、版本 v16-6-8。

**需手機實機驗證（本機無相機，無法測）**：近/中/遠距離實際辨識、裁切重分析效果與效能（inferEma）、
直向畫面、長時間發熱、前後鏡頭切換。距離三級的 ratio 門檻（0.30/0.16/0.34）為經驗值，實機可再微調。

快取名稱升 `emotion-mvp-v16-6-8`。

### v16-6-9（Android 相容性檢查與安全降級；不動情緒權重，保留 iPhone 行為）

iPhone 已實機通過，但**不假設 Android 相容**。本版盤點並補強各降級路徑、把降級判定抽成可測純函式、
新增運算/相機/降級狀態顯示。**未動情緒權重與 browInnerUp 門檻；iPhone Safari 既有行為不變。**

降級路徑現況（既有 + 本版補強）：
1. **前後鏡頭**（既有）：`buildCameraCandidates` 用 `facingMode` user/environment，`cameraSelect` 切換重啟相機，後鏡頭不鏡像。
2. **GPU 啟動失敗→CPU**（既有）：`loadModels` 先試 GPU、失敗試 CPU；執行期 GPU 出錯由 `switchToCpuDelegate` 即時切換。
3. **第二個 landmarker 建立失敗→單一**（既有，本版補顯示）：`ensureImageLandmarkerAsync` try/catch，
   失敗永久標 `failed`，`cropDetectBlendshapes` 回 null，`detectEmotion` 改用整張偵測（分數不歸零）。
4. **1280x720 不支援→640x480**（既有）：候選鏈 720→640→無限制→320 逐步降級。
5. **降級不致黑畫面/歸零/停止**：CPU 切換期間 `detectEmotion` 安全 return 下輪重試（video 持續顯示、meter 維持上次值）；
   IMAGE 失敗用整張；相機降級在啟動階段完成後才偵測。
6. **新增顯示**：實機驗收面板新增「相機解析度」（getUserMedia 降級後真實值）與「降級模式」
   （CPU 相容 / 低解析度 / 單一分析器，彙整、無降級顯示「無」），加上既有「運算模式」。
   降級判定抽成純函式 `computeFallbackModes({delegate, videoWidth, imageLandmarkerState})`（暴露到 test hooks）。
7. **保留** iPhone Safari/PWA/離線/前後鏡頭；情緒權重與門檻未動。

**程式層測試（已通過）**：`node --check`、25 項純函式測試、diag-run（退出碼 0）；
瀏覽器 test hooks 驗證 `computeFallbackModes` 六組情境正確（含「未啟動 videoWidth=0 不誤報低解析度」邊界、
CPU+640+failed 三項全列），新欄位存在、初始顯示「--」/「無」、無 console 例外、版本 v16-6-9。

**Android 實機驗收清單（全部「待實機確認」——尚無 Android 實機驗證，不得標通過）**：
- [ ] 待實機確認：Android Chrome 開啟、標題與 v16-6-9 字樣、前鏡頭預設。
- [ ] 待實機確認：前/後鏡頭切換正常，後鏡頭不鏡像。
- [ ] 待實機確認：運算模式顯示（GPU 或自動切 CPU 相容模式）；若 GPU 不穩，確認自動降 CPU 後仍持續偵測。
- [ ] 待實機確認：相機解析度顯示實際值（理想 1280×720；若裝置不支援應自動顯示 640×480 等且能用）。
- [ ] 待實機確認：降級模式欄正確反映目前狀態（無 / CPU 相容 / 低解析度 / 單一分析器）。
- [ ] 待實機確認：近/中/遠距離辨識；遠距離裁切（除錯列 `·裁切`）在 Android 是否穩定、是否影響效能。
- [ ] 待實機確認：任一降級發生時，畫面不黑、喜怒哀樂分數不歸零、偵測不中斷。
- [ ] 待實機確認：沒有人臉時顯示「未偵測到人臉」、分數歸零。
- [ ] 待實機確認：直向畫面正常、長時間使用發熱/掉速（看 inferEma/FPS）。
- [ ] 待實機確認：離線（首次連線成功後飛航模式重開）、加入主畫面。

快取名稱升 `emotion-mvp-v16-6-9`。

### v16-6-10（只修 v16-6-9 驗收問題；未動情緒權重、browInnerUp 0.45、距離門檻）

僅修正驗收發現的不一致與偶發問題，**情緒權重、`browInnerUp` 0.45、距離三級門檻（0.30/0.16/0.34）皆未動**。

1. **偶發漏偵測不立即歸零**：新增 `shouldClearOnMiss(missCount, sinceFaceMs)`——需連續漏 ≥ `MISS_CLEAR_COUNT`(4，介於 3~5)次、或距上次有臉 ≥ `MISS_CLEAR_MS`(600ms)才 `setNoFaceState` 歸零；未達門檻保留上一輪畫面與分數（清框移到「確定有臉」時，避免框閃爍）。
2. **`STABILITY_REQUIRED_COUNT` 統一為 5**：常數由 4→5，與畫面文字「需要連續穩定 5 次」一致（`applyStableDecision` 的 reason 也用同一常數）。
3. **不確定門檻統一 55%**：`calibrateEmotion` 由 `confidence < 40` 改為 `< 55`，與既有文字「信心低於 55%」一致；不再使用 40%。
4. **`numFaces` 改為 2**（VIDEO；IMAGE 維持 1）：讓「多人入鏡」品質提示真的會觸發（情緒判斷仍只取 faces[0]）。
5. **新增自動測試 `test-compat.mjs`（18 項，6 類）**：GPU→CPU（`shouldSwitchToCpu`）、720→640（`buildCameraCandidates` 階梯順序）、第二 landmarker→單一（`computeFallbackModes`）、短暫漏臉不歸零（`shouldClearOnMiss`）、連續 5 次穩定切換（`applyStableDecision`）、55% 不確定門檻（`calibrateEmotion`）。
6. README、ANDROID_TESTING.md 版本文字更新為 v16-6-10。
7. **保留** iPhone 已通過的相機/PWA/離線/前後鏡頭與情緒功能。
8. **Android 仍全部「待實機確認」**：本版為程式層修正，未做 Android 實機驗證，沿用 v16-6-9 驗收清單逐項實測後才可標通過。

**自動測試（本機通過）**：`node --check`（app.js + test-compat.mjs）、`test-acceptance.mjs` 25 項、
`test-compat.mjs` 18 項、`diag-run.mjs`（退出碼 0）；瀏覽器端再驗連續 5 次（第 4 次穩定中、第 5 次切換）、
55% 不確定（信心 50%→不確定）、漏臉守門、相機階梯 [1280,1280,640,640,320]，無 console 例外、版本 v16-6-10。

快取名稱升 `emotion-mvp-v16-6-10`。

### v16-6-11（Android / iOS 相容性強化與準確度穩定化；未動情緒權重、browInnerUp 0.45、距離門檻）

基於 v16-6-10。**情緒權重、`browInnerUp` 0.45、距離三級門檻（0.30/0.16/0.34）皆未修改**；
quality gate 只對「最終信心」做降權（永不放大），不改任何情緒分數計算。

**一、相容性層**
- **device preflight**（`runDevicePreflight`，init 時執行、try/catch 隔離）：HTTPS/localhost、
  `getUserMedia`、`getSupportedConstraints`、facingMode 支援、WebGL 可用性；記錄 userAgent、platform、
  deviceMemory、hardwareConcurrency。不安全環境／不支援 getUserMedia 時直接顯示明確訊息。
- **階梯式相機 fallback**（`buildCameraCandidates` 重寫）：exact facingMode 階梯
  1280x720@30 → 640x480@24 → 640x480@15 → 320x240@15，exact 失敗改 ideal 階梯，再退**反向鏡頭** 640x480@15，
  最終保底 `video:true`。全部失敗由既有 `showError` 顯示明確訊息（權限/找不到鏡頭/逾時各有對應文字），不黑畫面卡住。
  成功候選記錄為「相機模式」與 requested constraints；實際 track settings（width/height/frameRate/facingMode/deviceId）
  於啟動後由 `track.getSettings()` 記錄。
- **landmarker watchdog**（`rebuildLandmarker` + 純函式 `shouldRebuildLandmarker`）：連續 3 次推論 throw、
  或有畫面但 6 秒無成功推論 → 以目前 delegate 重建；GPU 重建失敗 → 切 CPU（沿用既有 `switchToCpuDelegate`）；
  CPU 仍失敗 → 顯示「模型初始化失敗」並停止重試（相機畫面持續、不黑屏）。4 秒冷卻防重建風暴；
  背景分頁恢復時重置靜默基準避免誤判。

**二、漏偵測與黑畫面**
- 保留 v16-6-10 短暫漏臉不歸零（連續 4 次或 600ms）。
- **video frame watchdog**（純函式 `shouldRestartVideo`）：videoWidth/Height 為 0 超過 1500ms → 自動重啟相機
  （沿用既有 `recoverCamera`，含 3 次上限）；readyState<2 → 顯示「相機準備中…」，不進偵測、不清分數。

**三、多人入鏡**
- numFaces 維持 2；多人時品質提示「多人入鏡」照常顯示。
- **不再固定 faces[0]**：`pickPrimaryFaceIndex`（純函式）依「面積最大且最靠近畫面中心」計分挑主要臉；
  其他臉只作多人提示、不參與情緒分數。

**四、準確度穩定層（不動情緒權重）**
- **quality gate 純函式**：`computeFaceSizeScore`（沿用距離門檻）、`computeCenterScore`、
  `computeBrightnessScore`、`computePoseScore`（沿用 yaw 0.2/0.34）、`computeBlurScore`
  （TODO：Laplacian 變異數，先回 null 不參與加權，介面已就緒可測）；`computeQualityGate` 加權合併。
- **finalConfidence**（`computeFinalConfidence`）＝原始情緒信心 ×（品質因子 0.5~1）×（穩定因子 0.7~1），
  只降權不放大；**< 55% → 顯示「不確定」**（輔助狀態附「品質/信心不足」）。過度側臉維持既有
  「側臉僅供參考」提示。`STABILITY_REQUIRED_COUNT = 5` 維持。too_far 的「請靠近鏡頭」行為不變。

**五、診斷資訊面板與匯出**
- 新增可收合「診斷資訊」面板：版本、delegate、相機模式、要求條件（requested constraints）、
  實際 track settings、推論延遲 p50/p95（`computePercentile`，近 120 筆）、FPS、最後錯誤、
  降級歷史（GPU→CPU／相機降級／第二分析器失敗／video 重啟／重建 landmarker，上限 50 筆）、快取版本。
- 「匯出診斷 JSON」（`buildDiagnosticsReport` 純函式）：含 preflight、policy（穩定 5 次、55% 門檻、
  漏臉 4 次/600ms）等，方便 Android 實機回報。

**六、自動測試**：`test-compat.mjs` 擴充至 47 項——exact→ideal 順序、解析度/幀率階梯與 video:true 保底、
GPU→CPU、video watchdog（1000ms 不重啟/1600ms 重啟）、landmarker watchdog、漏臉不歸零/達門檻歸零、
多人選最大置中臉（faces[0] 為角落小臉時選 index 1）、連續 5 次穩定、conf 50→不確定、
conf 70+品質合格→非不確定、品質不合格→不確定、blurScore 介面、診斷報告、
README/ANDROID_TESTING/PROTOTYPE_V16/index.html/app.js/sw.js 版本一致、Android 僅標「待實機確認」。

**Android 實機驗收清單（全部「待實機確認」——本版無 Android 實機驗證，不得標通過）**：
- [ ] 待實機確認：Android Chrome 開啟、v16-6-11 字樣、preflight 無異常訊息。
- [ ] 待實機確認：前/後鏡頭（exact 階梯）啟動與切換；診斷面板「相機模式」與「實際 track」數值合理。
- [ ] 待實機確認：GPU/CPU 顯示；GPU 不穩時自動切 CPU、偵測不中斷、降級歷史有記錄。
- [ ] 待實機確認：不支援 720p 的裝置自動降 640/320，畫面正常。
- [ ] 待實機確認：任何降級皆不黑畫面、分數不歸零、偵測不停止；video 無畫面 1.5 秒會自動重啟相機。
- [ ] 待實機確認：多人入鏡顯示提示，且情緒跟著「較大且置中」的臉。
- [ ] 待實機確認：品質差（過暗/側臉/臉小）時顯示「不確定」而非高信心結論。
- [ ] 待實機確認：診斷面板數值即時更新；「匯出診斷 JSON」可下載且內容完整。
- [ ] 待實機確認：離線、加入主畫面、長時間發熱/掉速（p50/p95、FPS）。

快取名稱升 `emotion-mvp-v16-6-11`。

### v16-6-12（準確度與穩定度強化；未動情緒權重、browInnerUp 0.45、距離門檻）

基於 v16-6-11。**情緒權重、`browInnerUp` 0.45、距離門檻 0.30/0.16/0.34 皆未修改**；
**未破壞** v16-6-11 的 preflight、階梯式相機 fallback、GPU→CPU、landmarker/video watchdog、診斷 JSON。
所有新機制只做「降權與提示」，不改任何情緒分數計算。

**一、準確度穩定化**
- **emotion margin**：既有 margin gating（`DECISION_MARGIN=0.12`，差距過小→「不確定」、不硬判）未動；
  新增純函式 `computeEmotionMargin(primaryScores)` 供最終信心降權與診斷輸出；
  滿分刻度常數 `EMOTION_MARGIN_FULL=0.25`（可測）。
- **多幀平滑**：`pushEmotionHistory`（保留最近 `EMOTION_HISTORY_LEN=8` 幀有效情緒結果）＋
  `medianFilterScores`（中位數濾波，單幀跳動不影響輸出）。濾波後分數用於 meter 顯示、margin 與診斷；
  決策管線（EMA→連續 5 次穩定→1.2s 防抖）不變，`STABILITY_REQUIRED_COUNT=5` 維持。
  停止/重置時歷史一併清空。
- **品質狀態細分**：`computeQualityFlags` 回傳旗標（光線不足 dark／臉太小 tooFar／距離稍遠 far／
  側臉 sideFace／多人入鏡 multiFace／畫面模糊 blurry（blurScore TODO，介面就緒）／
  表情不明顯 weakExpression（平滑後最高主要情緒 < 0.25 且非中性）／不確定 uncertain），
  顯示於品質列，並映射建議動作。

**二、quality gate 強化（沿用 v16-6-11 的純函式，確認皆為實測值）**
- brightnessScore：用 `measureFrameQuality` 的 32×32 canvas 取樣 faceLuma（畫面實測，非固定值）。
- faceSizeScore：臉部框高佔畫面比例（沿用距離門檻）。centerScore：主臉框中心距畫面中心。
- poseScore：`estimateYawMP`（鼻尖對左右臉頰的 landmark 偏差）；過度側臉（yaw>0.34）降權並顯示「側臉僅供參考」。
- blurScore：維持 TODO（回 null、不參與加權、不影響主流程），純函式介面可測。

**三、finalConfidence**
- `computeFinalConfidence(conf, quality, stability, margin)`＝信心 ×（品質 0.5~1）×（穩定 0.7~1）×
  （margin 0.7~1），**全部因子 ≤1，永不放大**（自動測試全組合驗證）。
- < 55% → 顯示「不確定」。
- **品質裁定** `qualityVerdict`：quality < `QUALITY_RETEST_MAX=0.35` → 顯示「**需重測**」（不給結論）；
  < `QUALITY_OK_MIN=0.55` → 結論保留但可信度只能顯示「**僅供參考**」（不得顯示高/中信心）。

**四、畫面顯示**
- 主情緒（emotionLabel）、可信度（高/中/低信心/不確定/僅供參考/品質不足）、品質狀態（品質列，
  含「表情不明顯」）、**建議動作**（相機提示泡泡優先顯示：請靠近一點／請面向鏡頭／請增加光線／
  請避免多人入鏡／表情不明顯，請重測）。

**五、診斷 JSON 新增 `detection` 區塊**（匯出診斷 JSON）：finalConfidence、rawEmotionScores、
smoothedEmotionScores、qualityScore、emotionMargin、stabilityCount、qualityFlags、selectedFaceIndex、
faceCount、reasonForUncertain。

**六、自動測試**：新增 `test-accuracy.mjs`（差距過小→不確定、中位數抗單幀跳動、歷史上限 8、
品質裁定 retest/reference/ok、conf90+品質差→降權、conf90+品質好→可顯示、單幀跳動不切換、
連續 5 次才切換、臉太小/側臉/光線不足/多人/表情不明顯 旗標與建議動作、finalConfidence 全組合不放大、
診斷 detection 透傳、文件版本、Android 待實機確認）；`test-compat.mjs` 版本檢查更新為 v16-6-12。

**Android 實機驗收清單（全部「待實機確認」——本版無 Android 實機驗證，不得標通過；
需附實機診斷 JSON 與實測紀錄才可勾選）**：
- [ ] 待實機確認：Android Chrome 開啟、v16-6-12 字樣、辨識/相機/離線/加入主畫面照常。
- [ ] 待實機確認：兩情緒接近時顯示「不確定」而非硬判；margin 降權生效（診斷 JSON emotionMargin）。
- [ ] 待實機確認：單幀跳動不改變主情緒；主情緒切換仍需連續 5 次。
- [ ] 待實機確認：光線不足/臉太小/側臉/多人入鏡時，品質列與建議動作正確顯示。
- [ ] 待實機確認：品質差時只顯示「僅供參考」或「需重測」，不出現高信心結論。
- [ ] 待實機確認：多人入鏡選「最大且置中」主臉並提示多人。
- [ ] 待實機確認：匯出診斷 JSON 含 detection 全部 10 欄位且數值合理。
- [ ] 待實機確認：長時間使用效能/發熱（p50/p95、FPS）無明顯退化（多幀濾波成本極低，仍需實測）。

快取名稱升 `emotion-mvp-v16-6-12`。

### v16-6-13（實機驗收、版本更新、快取修復、回滾安全；未動情緒權重與各門檻）

基於 v16-6-12。**情緒權重、`browInnerUp` 0.45、距離門檻 0.30/0.16/0.34 皆未修改**；
**未破壞** v16-6-11 的 preflight／相機 fallback／GPU→CPU／watchdog／診斷 JSON，
與 v16-6-12 的 margin／多幀中位數／quality gate／finalConfidence 降權。全部為週邊工具，
init 以 try/catch 隔離、常數置於檔案頂部（避免 TDZ），不影響核心偵測。

**一、PWA 版本更新提示**
- `registerServiceWorker` 掛 `updatefound`／檢查 `registration.waiting`：偵測到新 cache version
  （新 SW 安裝完成且已有舊版在控制頁面）→ 顯示橫幅「發現新版本，是否重新整理更新？」，
  提供「立即更新」（reload）與「稍後」（關閉）。
- **防無限 reload**：只在使用者按下時 reload；`sessionStorage` 旗標保證本瀏覽階段最多一次；
  首次安裝（無 controller）不提示。純函式 `shouldPromptUpdate` / `canReloadForUpdate` 可測。

**二、維護工具（診斷面板內）**
- 清除快取並重新載入（`caches.delete` 全部 + SW unregister + reload；使用者點擊才執行）。
- 重新初始化相機（重用既有啟動流程；未開始辨識時只提示、不破壞狀態）。
- 重新初始化模型（以目前 delegate 重建 landmarker；失敗回明確錯誤訊息，不黑畫面）。
- 匯出版本與快取狀態 JSON（`buildMaintenanceReport`：版本/快取鍵/離線缺項/SW 狀態/線上狀態）。

**三、實機驗收勾選表**（可收合面板）：9 項——有畫面／能偵測人臉／前鏡頭正常／後鏡頭正常／
多人入鏡提示正常／側臉提示正常／光線不足提示正常／離線可開啟／診斷 JSON 可匯出。
勾選狀態存 localStorage（per 版本，升版自動重新驗收）；「匯出驗收報告 JSON」
（`buildChecklistReport`：items/checkedCount/totalCount/allPassed）。

**四、本機測試紀錄**：**不存照片、不存影片**，只存偵測資料（timestamp/version/userAgent/delegate/
cameraMode/faceCount/selectedFaceIndex/finalEmotion/finalConfidence/qualityFlags/reasonForUncertain/
humanLabel）。localStorage 持久化（上限 500 筆）；「匯出測試紀錄 CSV / JSON」與「清除本機測試紀錄」。

**五、人工確認欄位**：AI 判斷後可點實際情緒（快樂/生氣/悲傷/平靜/不確定）即記錄一筆
（只存文字與分數，不存影像）。診斷 `detection` 新增 `finalEmotion` 欄位。

**六、自動測試**：新增 `test-maintenance.mjs`（更新提示四情境、防無限 reload、12 個維護/驗收/紀錄
按鈕與容器存在、重新初始化相機不破壞狀態、模型失敗有錯誤訊息、驗收表/維護報告結構、
測試紀錄無影像欄位與 data:image、CSV/JSON 匯出、人工確認記錄、HUMAN_LABELS 五項、文件版本、
Android 待實機確認）；`test-compat.mjs` / `test-accuracy.mjs` 版本檢查更新為 v16-6-13。

**Android 實機驗收清單（全部「待實機確認」——本版無 Android 實機驗證，不得標通過；
需附實機診斷 JSON／驗收報告 JSON／測試紀錄才可勾選）**：
- [ ] 待實機確認：Android Chrome 開啟、v16-6-13 字樣、既有辨識/相機/離線功能照常。
- [ ] 待實機確認：部署新版後開啟舊版頁面 → 出現「發現新版本」橫幅；「立即更新」reload 一次即完成、無重載迴圈；「稍後」可關閉。
- [ ] 待實機確認：清除快取並重新載入後 App 可正常重新取得資源。
- [ ] 待實機確認：重新初始化相機／模型在辨識中執行後，偵測持續、畫面不黑。
- [ ] 待實機確認：實機驗收勾選表 9 項逐項實測後勾選，匯出驗收報告 JSON 內容正確。
- [ ] 待實機確認：人工確認五鈕記錄正常，匯出測試紀錄 CSV/JSON 僅含文字與分數。
- [ ] 待實機確認：匯出版本與快取狀態 JSON 數值合理（快取鍵含 emotion-mvp-v16-6-13）。

快取名稱升 `emotion-mvp-v16-6-13`。

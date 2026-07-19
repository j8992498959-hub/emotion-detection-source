# 情緒辨識 Web App

這是一個可在 iPhone Safari 與 Android Chrome 使用的靜態 PWA。它在裝置端使用 **MediaPipe Face Landmarker 0.10.35** 分析 Landmark 與 blendshape，再以本機規則判斷喜、怒、哀、樂；影像不會上傳或寫入測試紀錄。

目前版本：**v16-6-13**。正式站由 GitHub Pages 提供，發布來源是 repository 的 `gh-pages` branch 根目錄；本資料夾是後續功能開發與測試的來源樹。完整版本演進見 `PROTOTYPE_V16.md`，Android 驗收見 `ANDROID_TESTING.md`，iPhone 安裝見 `INSTALL_IPHONE.md`。

目前穩定化功能包括：連續決策防抖、品質閘門、漏臉容錯、Re-acquire Stabilizer（重新出現後等待連續 5 幀 Landmark 穩定，下一幀才恢復情緒更新）、32×32 臉部取樣 blurScore，以及固定 JSON Replay Test。

## 使用方式

### 電腦本機測試

1. 在此資料夾執行 `python -m http.server 4173`。
2. 瀏覽器開啟 `http://127.0.0.1:4173/`。
3. 點「開始辨識」，允許相機權限。

自動測試與 Replay 指令請看 `TESTING.md`。

### iPhone 使用

1. 用 iPhone Safari 開啟目前的 GitHub Pages HTTPS 網址。
2. 確認網址屬於正確 repository 的 Pages site。
3. 點「開始辨識」，允許相機權限。
4. 點 Safari 分享按鈕，選「加入主畫面」。

iPhone 部署與安裝步驟請看 `INSTALL_IPHONE.md`。

## 注意事項

- iPhone Safari 需要 HTTPS 才能允許網頁使用相機。
- 第一次開啟時會下載 MediaPipe Tasks Vision 0.10.35、WASM 與 `face_landmarker.task`；成功快取後才可離線辨識。
- 情緒是由 MediaPipe blendshape 的可解讀臉部動作映射，不使用自訓練模型。
- Android 與 iPhone 的 Re-acquire、blurScore、效能與離線行為仍需各自以真機完成驗收。
- 此版本沒有報表、資料庫、登入或員工管理功能。

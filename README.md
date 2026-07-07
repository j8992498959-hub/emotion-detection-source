# 情緒辨識 Web App MVP

這是一個可在 iPhone Safari 與 Android Chrome 使用的靜態 PWA。它會使用相機即時偵測人臉，並在手機瀏覽器端判斷四種情緒：喜、怒、哀、樂。影像不會上傳。

目前版本：**v16-6-13**（v16 原型：MediaPipe blendshape 引擎；實機驗收與維運：PWA 版本更新提示（立即更新/稍後、防無限 reload）、維護工具（清除快取/重新初始化相機與模型/匯出版本與快取狀態）、實機驗收勾選表＋匯出 JSON、本機測試紀錄與人工確認欄位（只存文字與分數，不存影像，可匯出 CSV/JSON）；沿用 v16-6-12 準確度穩定化與 v16-6-11 相容性機制）。完整版本演進見 `PROTOTYPE_V16.md`，Android 相容性驗收清單見 `PROTOTYPE_V16.md`「v16-6-13」與 `ANDROID_TESTING.md`，iPhone 部署與安裝見 `INSTALL_IPHONE.md`。
穩定後備為 v15（face-api，獨立網址與快取，不受 v16 影響），其改動見 `CHANGELOG_V15.md`。

## 使用方式

### 電腦本機測試

1. 在 `start-local-test.ps1` 上按右鍵，選「使用 PowerShell 執行」。
2. 瀏覽器會自動開啟 `http://127.0.0.1:4173/`。
3. 點「開始辨識」，允許相機權限。

此腳本需要 Python 或 Node.js；完整檢查清單請看 `TESTING.md`。

### iPhone 使用

1. 將整個資料夾部署到 HTTPS 靜態網站，例如 GitHub Pages、Netlify、Vercel 或公司內部 HTTPS 主機。
2. 用 iPhone Safari 開啟網址。
3. 點「開始辨識」，允許相機權限。
4. 點 Safari 分享按鈕，選「加入主畫面」。

iPhone 部署與安裝步驟請看 `INSTALL_IPHONE.md`。

## 注意事項

- iPhone Safari 需要 HTTPS 才能允許網頁使用相機。
- 第一次開啟時會從 CDN 下載 face-api.js 與模型檔；下載後才會開始辨識。
- MVP 使用 face-api.js 的表情模型，其中「樂」暫時對應模型的 surprised 類別。若未來需要更精準區分「喜」與「樂」，建議改用自訓練四分類模型。
- 此版本沒有報表、資料庫、登入或員工管理功能。

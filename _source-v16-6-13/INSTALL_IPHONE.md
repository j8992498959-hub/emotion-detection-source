# iPhone 安裝與部署指南

## 目標

將此 PWA 部署到 HTTPS 網址，讓 iPhone Safari 可以開啟相機、下載模型、加入主畫面，並在模型快取後支援離線使用。

## 為什麼一定要 HTTPS

iPhone Safari 只有在安全環境下才允許網頁使用相機。正式手機測試請使用 `https://` 網址。電腦本機的 `http://127.0.0.1` 只適合電腦瀏覽器測試，不適合 iPhone。

## 部署方式 A：GitHub Pages

1. 建立一個 GitHub repository。
2. 將此資料夾內的檔案上傳到 repository 根目錄：
   - `index.html`
   - `app.js`
   - `styles.css`
   - `sw.js`
   - `manifest.webmanifest`
   - `icons/`
   - `README.md`
   - `TESTING.md`
   - `INSTALL_IPHONE.md`
3. 到 repository 的 Pages 設定。
4. 選擇從 main branch 的根目錄發布。
5. 等待 GitHub Pages 產生 `https://...github.io/.../` 網址。
6. 用 iPhone Safari 開啟該 HTTPS 網址。

## 部署方式 B：Netlify

1. 登入 Netlify。
2. 選擇新增網站。
3. 將整個資料夾拖曳上傳，或連接 Git repository。
4. 發布後取得 Netlify 提供的 `https://...netlify.app` 網址。
5. 用 iPhone Safari 開啟該 HTTPS 網址。

## 部署方式 C：Vercel

1. 登入 Vercel。
2. 新增 Project。
3. 匯入 Git repository。
4. 因為這是靜態網站，不需要額外 build command。
5. 發布後取得 Vercel 提供的 `https://...vercel.app` 網址。
6. 用 iPhone Safari 開啟該 HTTPS 網址。

## iPhone Safari 第一次開啟

1. 用 iPhone Safari 開啟 HTTPS 網址。
2. 確認頁面顯示「情緒辨識」。
3. 鏡頭選單預設應為「前鏡頭」。
4. 點「開始辨識」。
5. 畫面會顯示「模型載入中」。
6. Safari 詢問相機權限時，點「允許」。
7. 看到前鏡頭畫面後，面向鏡頭測試表情。

## 加入 iPhone 主畫面

1. 在 Safari 開啟 HTTPS 網址。
2. 按下 Safari 的分享按鈕。
3. 選「加入主畫面」。
4. 名稱可保留「情緒辨識」。
5. 按「新增」。
6. 回到主畫面，點「情緒辨識」圖示開啟。

## 離線使用條件

第一次必須連上網路並成功完成模型載入。完成後，Service Worker 會快取：

- App 頁面與樣式
- PWA manifest
- App 圖示
- face-api.js 程式庫
- 人臉偵測模型
- 情緒辨識模型

完成快取後，可切到飛航模式再開啟測試。如果模型尚未成功下載就離線，頁面會顯示「模型尚未下載」，此時需要重新連網載入一次。

## iPhone 17 Pro 建議測試順序

1. HTTPS 網址可開啟。
2. 首頁不空白，顯示「情緒辨識」。
3. 鏡頭預設為「前鏡頭」。
4. 點「開始辨識」後出現「模型載入中」。
5. 允許相機後可看到前鏡頭。
6. 切換到「後鏡頭」可看到後鏡頭畫面。
7. 切回「前鏡頭」可看到自拍畫面。
8. 移開臉部會顯示「沒有偵測到人臉」。
9. 做出喜、怒、哀、樂表情時有目前情緒與信心分數。
10. 重新整理一次後開飛航模式，確認可離線開啟與辨識。
11. 從 Safari 加入主畫面，確認可從主畫面圖示開啟。

## 常見問題

### 顯示「需要 HTTPS」

目前不是安全環境。請確認網址以 `https://` 開頭。

### 顯示「相機權限被拒絕」

請到 iPhone 的 Safari 網站設定，允許此網站使用相機，然後重新整理頁面。

### 顯示「模型尚未下載」

代表目前離線，而且模型還沒有成功快取。請先連上網路，按「開始辨識」，等模型載入完成後再測離線。

### 沒有辨識到臉

請讓臉部靠近畫面中央，避免逆光，並確認鏡頭沒有被遮住。

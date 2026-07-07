// 實機驗收 / 維運工具自動測試（v16-6-13）。
// 在 vm 沙箱以 DOM stub 載入 app.js，驗證：更新提示、防無限 reload、維護按鈕、
// 重新初始化相機/模型的安全性、驗收表 JSON、測試紀錄（無影像、可匯出、人工確認）、文件版本。
// 用法：node test-maintenance.mjs
import fs from "node:fs";
import vm from "node:vm";

const src = fs.readFileSync(new URL("./app.js", import.meta.url), "utf8");

function mkEl(id = "") {
  const el = {
    id, _text: "", hidden: false, disabled: false, width: 640, height: 480, value: "",
    readyState: 4, videoWidth: 640, videoHeight: 480, paused: false, selectedOptions: [],
    style: {}, dataset: {}, type: "", checked: false,
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener() {}, removeEventListener() {}, append() {}, appendChild() {}, remove() {},
    click() {}, setAttribute() {}, getAttribute() { return null; },
    querySelector() { return mkEl(); }, querySelectorAll() { return []; },
    getContext() { return new Proxy({}, { get: () => () => ({}) }); },
    getBoundingClientRect() { return { width: 640, height: 480, top: 0, left: 0 }; },
    play() { return Promise.resolve(); },
  };
  Object.defineProperty(el, "textContent", { get() { return el._text; }, set(v) { el._text = v; } });
  return el;
}
const els = {};
const doc = {
  querySelector(sel) { const id = sel.startsWith("#") ? sel.slice(1) : sel; if (!els[id]) els[id] = mkEl(id); return els[id]; },
  getElementById(id) { return doc.querySelector("#" + id); },
  createElement(tag) { return mkEl(tag); }, addEventListener() {}, body: mkEl("body"), visibilityState: "visible",
};
const cachesStub = {
  async match() { return undefined; },
  async open() { return { match: async () => undefined, put: async () => {}, addAll: async () => {} }; },
  async keys() { return ["emotion-mvp-old"]; },
  async delete() { return true; },
};
const win = {
  matchMedia() { return { matches: false, addEventListener() {}, addListener() {} }; },
  addEventListener() {}, removeEventListener() {}, setInterval() { return 0; }, clearInterval() {},
  setTimeout(fn) { return 0; }, clearTimeout() {}, requestAnimationFrame() { return 0; }, cancelAnimationFrame() {},
  devicePixelRatio: 3, screen: { width: 1206, height: 2622 },
  location: { href: "https://example.netlify.app/", reload() {} }, caches: cachesStub, MPVision: null,
};
win.window = win;
const nav = {
  userAgent: "Mozilla/5.0 (Linux; Android 14) Chrome/120",
  onLine: true, language: "zh-TW", standalone: false,
  serviceWorker: { register: async () => ({ active: {}, update: async () => {}, addEventListener() {} }), getRegistration: async () => ({ active: {} }), ready: Promise.resolve({}) },
  mediaDevices: { enumerateDevices: async () => [], getUserMedia: async () => ({}) },
};
const storage = { _d: {}, getItem(k) { return k in this._d ? this._d[k] : null; }, setItem(k, v) { this._d[k] = String(v); }, removeItem(k) { delete this._d[k]; } };
const sandbox = {
  console, window: win, document: doc, navigator: nav, caches: cachesStub, localStorage: storage,
  performance: { now: () => Date.now() }, requestAnimationFrame: win.requestAnimationFrame, cancelAnimationFrame: win.cancelAnimationFrame,
  setInterval: win.setInterval, clearInterval: win.clearInterval, setTimeout: win.setTimeout, clearTimeout: win.clearTimeout,
  matchMedia: win.matchMedia, URL, Blob: class { constructor() {} }, Event: class { constructor(t) { this.type = t; } },
  fetch: async () => ({ ok: true, clone: () => ({}) }),
};
sandbox.globalThis = sandbox;
sandbox.self = sandbox;

vm.createContext(sandbox);
vm.runInContext(src, sandbox, { filename: "app.js" });
const h = sandbox.window.__emotionAppTestHooks;
if (!h) { console.error("❌ 找不到 __emotionAppTestHooks"); process.exit(2); }

let passed = 0;
const failures = [];
const check = (name, cond) => { if (cond) passed++; else failures.push(name); };

// ---- 1) 發現新版本會提示更新 ----
check("已有舊版控制 + 新 SW installed → 提示更新", h.shouldPromptUpdate(true, "installed") === true);
check("已有舊版控制 + 新 SW activated → 提示更新", h.shouldPromptUpdate(true, "activated") === true);
check("首次安裝（無 controller）→ 不提示", h.shouldPromptUpdate(false, "installed") === false);
check("安裝中（installing）→ 尚不提示", h.shouldPromptUpdate(true, "installing") === false);

// ---- 2) 不會無限 reload ----
check("尚未因更新重載過 → 允許 reload", h.canReloadForUpdate(false) === true);
check("已因更新重載過 → 不再 reload（防無限迴圈）", h.canReloadForUpdate(true) === false);

// ---- 3) 維護與更新按鈕存在於 HTML ----
const htmlSrc = fs.readFileSync(new URL("./index.html", import.meta.url), "utf8");
for (const id of ["clearCacheButton", "reinitCameraButton", "reinitModelButton", "exportMaintenanceButton", "updateNowButton", "updateLaterButton", "exportChecklistButton", "exportTestLogJsonButton", "exportTestLogCsvButton", "clearTestLogButton", "humanLabelButtons", "checklistItems"]) {
  check(`index.html 含 #${id}`, htmlSrc.includes(`id="${id}"`));
}

// ---- 4) 重新初始化相機不會破壞狀態 ----
const beforeRunning = h.getState().running;
const camResult = await h.reinitCameraForTest();
check("未開始辨識時重新初始化相機 → ok:false 且有訊息、不拋例外", camResult.ok === false && camResult.message.length > 0);
check("重新初始化相機後 running 狀態不變", h.getState().running === beforeRunning);

// ---- 5) 重新初始化模型失敗時有錯誤訊息 ----
const modelResult = await h.reinitModelForTest(); // 沙箱 MPVision=null → 必失敗
check("模型重新初始化失敗 → ok:false", modelResult.ok === false);
check("模型重新初始化失敗 → 錯誤訊息含「失敗」", modelResult.message.includes("失敗"));

// ---- 6) 驗收表匯出 JSON 結構正確 ----
check("CHECKLIST_ITEMS 共 9 項", h.CHECKLIST_ITEMS.length === 9);
const chkItems = h.CHECKLIST_ITEMS.map((item, i) => ({ ...item, checked: i < 5 }));
const chkReport = h.buildChecklistReport(chkItems, { version: "vX", userAgent: "UA" });
check("驗收報告：items 9 筆、含 key/label/checked", chkReport.items.length === 9 && chkReport.items.every((i) => "key" in i && "label" in i && typeof i.checked === "boolean"));
check("驗收報告：checkedCount / totalCount 正確", chkReport.checkedCount === 5 && chkReport.totalCount === 9);
check("驗收報告：未全勾 → allPassed=false", chkReport.allPassed === false);
check("驗收報告：全勾 → allPassed=true", h.buildChecklistReport(h.CHECKLIST_ITEMS.map((i) => ({ ...i, checked: true }))).allPassed === true);
check("維護報告結構（版本/快取/SW/缺項）", (() => {
  const m = h.buildMaintenanceReport({ version: "vX", cacheName: "c", cacheKeys: ["a"], offlineMissing: ["b"], swState: "active", online: true });
  return m.version === "vX" && m.cacheKeys.length === 1 && m.offlineMissing[0] === "b" && m.serviceWorker === "active" && m.online === true;
})());

// ---- 7) 測試紀錄不包含照片或影片 ----
const entry = h.buildTestLogEntry({
  version: "vX", userAgent: "UA", delegate: "GPU", cameraMode: "前鏡頭",
  detection: { finalEmotion: "喜", finalConfidence: 88, faceCount: 1, selectedFaceIndex: 0, qualityFlags: ["far"], reasonForUncertain: "" },
  humanLabel: "快樂",
});
check("測試紀錄欄位不含影像相關鍵", Object.keys(entry).every((k) => !/image|photo|video|frame|snapshot|blob|canvas/i.test(k)));
check("測試紀錄序列化後不含影像資料", !/data:image|base64/i.test(JSON.stringify(entry)));
check("測試紀錄含必要欄位", entry.timestamp && entry.version === "vX" && entry.delegate === "GPU" && entry.finalEmotion === "喜" && entry.finalConfidence === 88 && entry.humanLabel === "快樂");

// ---- 8) CSV / JSON 可匯出 ----
const csv = h.testLogToCsv([entry]);
check("CSV 含表頭與資料列", csv.split("\r\n").length === 2 && csv.includes("finalEmotion") && csv.includes("喜"));
check("CSV qualityFlags 以 | 連接", csv.includes("far"));
check("JSON 可序列化往返", JSON.parse(JSON.stringify(entry)).finalConfidence === 88);

// ---- 9) 人工確認欄位可記錄 ----
const before = h.getTestLog().length;
const recorded = h.recordHumanLabelForTest("happy");
check("人工確認記錄一筆（humanLabel=快樂）", h.getTestLog().length === before + 1 && recorded.humanLabel === "快樂");
h.recordHumanLabelForTest("uncertain");
check("再記一筆（不確定）→ 共 +2", h.getTestLog().length === before + 2);
check("HUMAN_LABELS 為指定五項", h.HUMAN_LABELS.map((l) => l.label).join(",") === "快樂,生氣,悲傷,平靜,不確定");

// ---- 10~11) Android 待實機確認 + 文件版本 ----
const readAsset = (name) => fs.readFileSync(new URL(`./${name}`, import.meta.url), "utf8");
const readme = readAsset("README.md");
const androidDoc = readAsset("ANDROID_TESTING.md");
const protoDoc = readAsset("PROTOTYPE_V16.md");
check("README 版本文字為 v16-6-13", readme.includes("v16-6-13"));
check("ANDROID_TESTING 版本文字為 v16-6-13", androidDoc.includes("v16-6-13"));
check("PROTOTYPE_V16 版本文字為 v16-6-13", protoDoc.includes("v16-6-13"));
const v13Section = protoDoc.split("### v16-6-13")[1] || "";
check("v16-6-13 驗收清單存在且項目為「待實機確認」", /- \[ \] 待實機確認/.test(v13Section));
check("v16-6-13 驗收清單沒有任何已勾選（[x]）項目", !/- \[x\]/i.test(v13Section));

if (failures.length === 0) {
  console.log(`✅ 全部 ${passed} 項維運 / 驗收測試通過（更新提示、防無限 reload、維護按鈕、相機/模型重新初始化安全、驗收表 JSON、測試紀錄無影像、CSV/JSON 匯出、人工確認、文件版本）。`);
} else {
  console.error(`❌ ${failures.length} 項失敗（通過 ${passed}）：`);
  failures.forEach((f) => console.error(`   - ${f}`));
  process.exit(1);
}

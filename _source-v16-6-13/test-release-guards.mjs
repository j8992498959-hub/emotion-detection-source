// 發布邊界：模型、文件、CSV 欄位與無影像紀錄規則。
// 用法：node test-release-guards.mjs
import fs from "node:fs";
import vm from "node:vm";

const read = (name) => fs.readFileSync(new URL(`./${name}`, import.meta.url), "utf8");
const appSource = read("app.js");
const workflowUrl = new URL("../.github/workflows/manual-deploy-gh-pages.yml", import.meta.url);
const workflowSource = fs.existsSync(workflowUrl) ? fs.readFileSync(workflowUrl, "utf8") : "";
const parseBashArray = (source, variableName) => {
  const match = source.match(new RegExp(`${variableName}=\\(([^)]*)\\)`));
  return match ? [...match[1].matchAll(/"([^"]+)"/g)].map((item) => item[1]) : [];
};

function mkEl(id = "") {
  const el = { id, _text: "", hidden: false, disabled: false, width: 640, height: 480, value: "", readyState: 4,
    videoWidth: 640, videoHeight: 480, paused: false, selectedOptions: [], style: {}, dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } }, addEventListener() {}, removeEventListener() {},
    append() {}, appendChild() {}, remove() {}, click() {}, setAttribute() {}, getAttribute() { return null; },
    querySelector() { return mkEl(); }, querySelectorAll() { return []; }, getContext() { return new Proxy({}, { get: () => () => ({}) }); },
    getBoundingClientRect() { return { width: 640, height: 480, top: 0, left: 0 }; }, play() { return Promise.resolve(); } };
  Object.defineProperty(el, "textContent", { get() { return el._text; }, set(v) { el._text = v; } });
  return el;
}
const els = {};
const documentStub = { querySelector(sel) { const id = sel.startsWith("#") ? sel.slice(1) : sel; if (!els[id]) els[id] = mkEl(id); return els[id]; },
  getElementById(id) { return this.querySelector("#" + id); }, createElement() { return mkEl(); }, addEventListener() {}, body: mkEl("body"), visibilityState: "visible" };
const cachesStub = { async match() {}, async open() { return { match: async () => undefined, put: async () => {}, addAll: async () => {} }; }, async keys() { return []; } };
const windowStub = { matchMedia() { return { matches: false, addEventListener() {}, addListener() {} }; }, addEventListener() {}, removeEventListener() {},
  setInterval() { return 0; }, clearInterval() {}, setTimeout() { return 0; }, clearTimeout() {}, requestAnimationFrame() { return 0; }, cancelAnimationFrame() {},
  devicePixelRatio: 2, screen: { width: 1179, height: 2556 }, location: { href: "https://j8992498959-hub.github.io/emotion-detection-source/", reload() {} },
  caches: cachesStub, MPVision: null };
windowStub.window = windowStub;
const navigatorStub = { userAgent: "Mozilla/5.0 (iPhone) Safari/605.1", onLine: true, language: "zh-TW", standalone: false,
  serviceWorker: { register: async () => ({ active: {} }), getRegistration: async () => ({ active: {} }) }, mediaDevices: { enumerateDevices: async () => [], getUserMedia: async () => ({}) } };
const storage = { _d: {}, getItem(k) { return k in this._d ? this._d[k] : null; }, setItem(k, v) { this._d[k] = String(v); }, removeItem(k) { delete this._d[k]; } };
const sandbox = { console, window: windowStub, document: documentStub, navigator: navigatorStub, caches: cachesStub, localStorage: storage,
  performance: { now: () => Date.now() }, requestAnimationFrame: windowStub.requestAnimationFrame, cancelAnimationFrame: windowStub.cancelAnimationFrame,
  setInterval: windowStub.setInterval, clearInterval: windowStub.clearInterval, setTimeout: windowStub.setTimeout, clearTimeout: windowStub.clearTimeout,
  matchMedia: windowStub.matchMedia, URL, Blob: class { constructor() {} }, Event: class { constructor(t) { this.type = t; } }, fetch: async () => ({ ok: true, clone: () => ({}) }) };
sandbox.globalThis = sandbox;
sandbox.self = sandbox;
vm.createContext(sandbox);
vm.runInContext(appSource, sandbox, { filename: "app.js" });
const hooks = sandbox.window.__emotionAppTestHooks;

let passed = 0;
const failures = [];
const check = (name, condition) => { if (condition) passed++; else failures.push(name); };

check("主模型固定 MediaPipe Face Landmarker 0.10.35", appSource.includes('const TASKS_VISION_VERSION = "0.10.35"') && appSource.includes("FaceLandmarker.createFromOptions") && !/face-api/i.test(appSource));

const readme = read("README.md");
const handoff = read("PROJECT_HANDOFF.md");
const iphone = read("INSTALL_IPHONE.md");
const testing = read("TESTING.md");
const prototype = read("PROTOTYPE_V16.md");
check("README 描述目前 MediaPipe 0.10.35 與 GitHub Pages", readme.includes("MediaPipe Face Landmarker 0.10.35") && readme.includes("GitHub Pages") && !/Netlify|face-api\.js/i.test(readme));
check("交接文件的目前正式站為 GitHub Pages", handoff.includes("目前正式站：GitHub Pages") && handoff.includes("`gh-pages`") && !handoff.includes("已部署於 Netlify（正式網址）"));
check("iPhone 指南只以 GitHub Pages 為目前部署來源", iphone.includes("GitHub Pages") && iphone.includes("gh-pages") && !/Netlify|face-api\.js/i.test(iphone));
check("測試文件描述 MediaPipe、Re-acquire 與 GitHub Pages", testing.includes("MediaPipe blendshape") && !testing.includes("MVP 使用現成表情模型") && testing.includes("連續 5 幀") && testing.includes("下一幀") && testing.includes("GitHub Pages") && !testing.includes("Netlify"));
check("版本演進文件頂部標示目前 GitHub Pages 現況", prototype.includes("目前正式站：GitHub Pages") && !prototype.slice(0, 900).includes("Netlify"));

const triggerBlock = workflowSource.match(/^on:\s*\r?\n[\s\S]*?(?=^[^\s#][^\r\n]*:\s*(?:\r?\n|$))/m)?.[0] ?? "";
const rootTriggers = [...triggerBlock.matchAll(/^ {2}([a-z_]+):/gm)].map((match) => match[1]);
check("手動部署 workflow 存在且只有 workflow_dispatch 觸發", workflowSource.includes("name: Manual deploy verified PWA to gh-pages") && rootTriggers.length === 1 && rootTriggers[0] === "workflow_dispatch" && !/^ {2}(push|pull_request|schedule):/m.test(triggerBlock));
check("手動部署 workflow 只取得必要 contents write 權限", /^permissions:\s*\r?\n {2}contents: write\s*$/m.test(workflowSource));

const independentlyExecutableTests = fs
  .readdirSync(new URL(".", import.meta.url), { withFileTypes: true })
  .filter((entry) => entry.isFile() && /^test-.*\.mjs$/.test(entry.name))
  .map((entry) => entry.name)
  .sort();
const missingWorkflowTests = independentlyExecutableTests.filter((testFile) => !workflowSource.includes(`"${testFile}"`));
const requiredStandaloneChecks = ["replay-test.mjs", "diag-run.mjs"];
check(
  `手動部署前執行全部現有 test-*.mjs（缺少：${missingWorkflowTests.join(", ") || "none"}）`,
  independentlyExecutableTests.length > 0 && missingWorkflowTests.length === 0 && requiredStandaloneChecks.every((command) => workflowSource.includes(command))
);
check(
  "手動部署前對 app.js 與 sw.js 執行語法檢查",
  workflowSource.includes("node --check app.js") && workflowSource.includes("node --check sw.js")
);
const runtimeFiles = parseBashArray(workflowSource, "RUNTIME_FILES");
const runtimeDirs = parseBashArray(workflowSource, "RUNTIME_DIRS");
check("部署 staging 只由 GitHub Pages runtime allowlist 建立", workflowSource.includes('SOURCE_DIR="_source-v16-6-13"') && workflowSource.includes('RELEASE_DIR="$RUNNER_TEMP/pwa-release"') && runtimeFiles.includes("THIRD_PARTY_LICENSES.txt") && !runtimeFiles.includes("_redirects") && runtimeDirs.join("|") === "icons|models|vendor" && !workflowSource.includes('cp -R "$SOURCE_DIR/."'));
const missingRuntimeFiles = runtimeFiles.filter((file) => !fs.existsSync(new URL(`./${file}`, import.meta.url)));
const missingRuntimeDirs = runtimeDirs.filter((dir) => !fs.existsSync(new URL(`./${dir}/`, import.meta.url)));
check(`workflow runtime allowlist paths exist in source (${[...missingRuntimeFiles, ...missingRuntimeDirs].join(", ") || "none missing"})`, runtimeFiles.length > 0 && runtimeDirs.length > 0 && missingRuntimeFiles.length === 0 && missingRuntimeDirs.length === 0);
check("部署只在 runner 暫存 worktree 更新 gh-pages", workflowSource.includes('PAGES_DIR="$RUNNER_TEMP/gh-pages"') && workflowSource.includes("git fetch origin gh-pages") && workflowSource.includes('git worktree add --detach "$PAGES_DIR" origin/gh-pages') && workflowSource.includes('git -C "$PAGES_DIR" push origin HEAD:gh-pages'));

const verifyPosition = workflowSource.indexOf("Run complete verification");
const stagePosition = workflowSource.indexOf("Stage allowlisted PWA runtime");
const stagedPackageVerifier = 'node _source-v16-6-13/test-offline-package.mjs "$RELEASE_DIR"';
const stagingVerifierPosition = workflowSource.indexOf(stagedPackageVerifier);
const deployPosition = workflowSource.indexOf("Update gh-pages only when content changed");
check("staging 後會驗證實際 RELEASE_DIR", stagingVerifierPosition >= 0);
check("驗證成功後才封裝，且 staging verifier 先於部署", verifyPosition >= 0 && stagePosition > verifyPosition && stagingVerifierPosition > stagePosition && deployPosition > stagingVerifierPosition);

const expectedHeaders = [
  "時間", "人工標記表情", "AI 原始最高情緒", "AI 最終判斷", "happy 分數", "angry 分數", "sad 分數", "surprised 分數", "neutral 分數",
  "信心等級", "是否不確定", "品質提示", "是否正確", "已個人校正", "sig_smile", "sig_cheek", "sig_browDown", "sig_browInnerUp", "sig_frown",
  "sig_lowerDown", "sig_lipPress", "sig_sneer", "sig_jawOpen", "sig_eyeWide",
];
check("驗證 CSV 欄位順序完全不變", hooks.buildCsv([]).split(",").join("|") === expectedHeaders.join("|"));

const logEntry = hooks.buildTestLogEntry({
  version: "v16-6-13", detection: { finalEmotion: "喜", finalConfidence: 80, qualityFlags: [] }, humanLabel: "快樂",
});
check("測試紀錄與匯出仍不含影像資料", Object.keys(logEntry).every((key) => !/image|photo|video|frame|snapshot|blob|canvas/i.test(key)) && !/data:image|base64/i.test(hooks.testLogToCsv([logEntry])));

if (failures.length) {
  console.error(`❌ ${failures.length} 項 release guard 失敗（通過 ${passed}）：`);
  failures.forEach((name) => console.error(`- ${name}`));
  process.exit(1);
}
console.log(`✅ 全部 ${passed} 項 release guard 通過（MediaPipe/Pages/CSV/無影像紀錄）。`);

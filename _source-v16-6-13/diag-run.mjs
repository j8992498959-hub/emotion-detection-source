// 診斷用：在 vm 沙箱中以 DOM stub 執行 app.js，逼出載入期 / 初始化期的 runtime 例外。
import fs from "node:fs";
import vm from "node:vm";

const src = fs.readFileSync(new URL("./app.js", import.meta.url), "utf8");

const log = [];
function mkEl(id = "") {
  const el = {
    id,
    _text: "",
    hidden: false,
    disabled: false,
    width: 640,
    height: 480,
    value: "",
    readyState: 4,
    videoWidth: 640,
    videoHeight: 480,
    paused: false,
    selectedOptions: [],
    style: {},
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener() {},
    removeEventListener() {},
    append() {},
    appendChild() {},
    remove() {},
    click() {},
    setAttribute() {},
    getAttribute() { return null; },
    querySelector() { return mkEl(); },
    querySelectorAll() { return []; },
    getContext() {
      return new Proxy({}, { get: () => () => ({}) });
    },
    getBoundingClientRect() { return { width: 640, height: 480, top: 0, left: 0 }; },
    play() { return Promise.resolve(); },
  };
  Object.defineProperty(el, "textContent", {
    get() { return el._text; },
    set(v) { el._text = v; log.push(`[set] #${id} = ${v}`); },
  });
  return el;
}

const els = {};
const doc = {
  querySelector(sel) {
    const id = sel.startsWith("#") ? sel.slice(1) : sel;
    if (!els[id]) els[id] = mkEl(id);
    return els[id];
  },
  getElementById(id) { return doc.querySelector("#" + id); },
  createElement() { return mkEl(); },
  addEventListener() {},
  body: mkEl("body"),
  visibilityState: "visible",
};

const cachesStub = {
  async match() { return undefined; },
  async open() { return { match: async () => undefined, put: async () => {}, addAll: async () => {} }; },
  async keys() { return []; },
};

const win = {
  matchMedia() { return { matches: false, addEventListener() {}, addListener() {} }; },
  addEventListener() {},
  removeEventListener() {},
  setInterval() { return 0; },
  clearInterval() {},
  setTimeout(fn) { return 0; },
  clearTimeout() {},
  requestAnimationFrame() { return 0; },
  cancelAnimationFrame() {},
  devicePixelRatio: 3,
  screen: { width: 1206, height: 2622 },
  location: { href: "https://example.netlify.app/", reload() {} },
  caches: cachesStub,
  MPVision: null,
};
win.window = win;

const nav = {
  userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/605.1",
  onLine: true,
  language: "zh-TW",
  standalone: false,
  serviceWorker: { register: async () => ({ active: {} }), getRegistration: async () => ({ active: {} }) },
  mediaDevices: { enumerateDevices: async () => [], getUserMedia: async () => ({}) },
};

const storage = {
  _d: {},
  getItem(k) { return k in this._d ? this._d[k] : null; },
  setItem(k, v) { this._d[k] = String(v); },
  removeItem(k) { delete this._d[k]; },
};

const sandbox = {
  console,
  window: win,
  document: doc,
  navigator: nav,
  caches: cachesStub,
  localStorage: storage,
  performance: { now: () => Date.now() },
  requestAnimationFrame: win.requestAnimationFrame,
  cancelAnimationFrame: win.cancelAnimationFrame,
  setInterval: win.setInterval,
  clearInterval: win.clearInterval,
  setTimeout: win.setTimeout,
  clearTimeout: win.clearTimeout,
  matchMedia: win.matchMedia,
  URL,
  Blob: class { constructor() {} },
  Event: class { constructor(t) { this.type = t; } },
  fetch: async () => ({ ok: true, clone: () => ({}) }),
};
sandbox.globalThis = sandbox;
sandbox.self = sandbox;

try {
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: "app.js" });
  console.log("✅ app.js 頂層執行未丟例外。");
  // 主動觸發面板初始化路徑，看看會不會炸。
  const hooks = sandbox.window.__emotionAppTestHooks;
  console.log("test hooks present:", Boolean(hooks));
  // 等一個 microtask，讓非同步的 refreshOfflineReadiness 跑完。
  await new Promise((r) => setTimeout(r, 50));
  console.log("\n--- 面板相關 textContent 設定軌跡 ---");
  log.filter((l) => /#acc|#install/.test(l)).forEach((l) => console.log(l));
} catch (err) {
  console.error("❌ app.js 執行丟出例外：");
  console.error(err && err.stack ? err.stack : err);
  process.exit(2);
}

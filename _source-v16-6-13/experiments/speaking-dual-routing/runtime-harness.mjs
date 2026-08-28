import fs from "node:fs";
import vm from "node:vm";

function makeElement(id = "") {
  const element = {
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
    querySelector() { return makeElement(); },
    querySelectorAll() { return []; },
    getContext() { return new Proxy({}, { get: () => () => ({}) }); },
    getBoundingClientRect() { return { width: 640, height: 480, top: 0, left: 0 }; },
    play() { return Promise.resolve(); },
  };
  Object.defineProperty(element, "textContent", {
    get() { return element._text; },
    set(value) { element._text = value; },
  });
  return element;
}

export function loadProductionHooks(appUrl) {
  const appSource = fs.readFileSync(appUrl, "utf8");
  const elements = {};
  const documentStub = {
    querySelector(selector) {
      const id = selector.startsWith("#") ? selector.slice(1) : selector;
      if (!elements[id]) elements[id] = makeElement(id);
      return elements[id];
    },
    getElementById(id) { return this.querySelector(`#${id}`); },
    createElement() { return makeElement(); },
    addEventListener() {},
    body: makeElement("body"),
    visibilityState: "visible",
  };
  const cachesStub = {
    async match() {},
    async open() {
      return {
        match: async () => undefined,
        put: async () => {},
        addAll: async () => {},
      };
    },
    async keys() { return []; },
  };
  const windowStub = {
    matchMedia() { return { matches: false, addEventListener() {}, addListener() {} }; },
    addEventListener() {},
    removeEventListener() {},
    setInterval() { return 0; },
    clearInterval() {},
    setTimeout() { return 0; },
    clearTimeout() {},
    requestAnimationFrame() { return 0; },
    cancelAnimationFrame() {},
    devicePixelRatio: 3,
    screen: { width: 1206, height: 2622 },
    location: { href: "https://example.github.io/emotion/", reload() {} },
    caches: cachesStub,
    MPVision: null,
  };
  windowStub.window = windowStub;
  const navigatorStub = {
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)",
    onLine: true,
    language: "zh-TW",
    standalone: false,
    serviceWorker: {
      register: async () => ({ active: {} }),
      getRegistration: async () => ({ active: {} }),
    },
    mediaDevices: {
      enumerateDevices: async () => [],
      getUserMedia: async () => ({}),
    },
  };
  const storage = {
    _data: {},
    getItem(key) { return key in this._data ? this._data[key] : null; },
    setItem(key, value) { this._data[key] = String(value); },
    removeItem(key) { delete this._data[key]; },
  };
  const sandbox = {
    console,
    window: windowStub,
    document: documentStub,
    navigator: navigatorStub,
    caches: cachesStub,
    localStorage: storage,
    performance: { now: () => Date.now() },
    requestAnimationFrame: windowStub.requestAnimationFrame,
    cancelAnimationFrame: windowStub.cancelAnimationFrame,
    setInterval: windowStub.setInterval,
    clearInterval: windowStub.clearInterval,
    setTimeout: windowStub.setTimeout,
    clearTimeout: windowStub.clearTimeout,
    matchMedia: windowStub.matchMedia,
    URL,
    Blob: class { constructor() {} },
    Event: class { constructor(type) { this.type = type; } },
    fetch: async () => ({ ok: true, clone: () => ({}) }),
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(appSource, sandbox, { filename: "app.js" });
  const hooks = sandbox.window.__emotionAppTestHooks;
  if (!hooks || typeof hooks !== "object") throw new Error("Production test hooks were not initialized");
  return hooks;
}

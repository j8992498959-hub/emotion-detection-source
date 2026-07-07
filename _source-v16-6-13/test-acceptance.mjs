// 本機測試（v16-6）：驗證實機驗收面板新增的純函式。
// 直接從 app.js 原始碼擷取函式定義並執行，確保測的是實際出貨的程式。
// 用法：node test-acceptance.mjs
import fs from "node:fs";

const src = fs.readFileSync(new URL("./app.js", import.meta.url), "utf8");

// 以大括號配對擷取具名函式 `function NAME(...) { ... }`，回傳完整定義字串。
// 先以括號配對跳過參數列（避免 `input = {}` 這類預設值的大括號被誤判為函式主體）。
function extractFunction(name) {
  const start = src.indexOf(`function ${name}(`);
  if (start === -1) throw new Error(`找不到函式：${name}`);
  const parenStart = src.indexOf("(", start);
  let pdepth = 0;
  let parenEnd = -1;
  for (let i = parenStart; i < src.length; i++) {
    if (src[i] === "(") pdepth++;
    else if (src[i] === ")") {
      pdepth--;
      if (pdepth === 0) {
        parenEnd = i;
        break;
      }
    }
  }
  const braceStart = src.indexOf("{", parenEnd);
  let depth = 0;
  for (let i = braceStart; i < src.length; i++) {
    const ch = src[i];
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`大括號未配對：${name}`);
}

const factory = new Function(
  `${extractFunction("computeCadenceEma")}\n${extractFunction("buildAcceptanceReport")}\n` +
    "return { computeCadenceEma, buildAcceptanceReport };"
);
const { computeCadenceEma, buildAcceptanceReport } = factory();

let passed = 0;
const failures = [];
function check(name, cond) {
  if (cond) passed++;
  else failures.push(name);
}

// ---- computeCadenceEma ----
check("第一筆樣本（prev=0）回傳該 delta", computeCadenceEma(0, 200) === 200);
check("忽略非正值 delta（回傳 prev）", computeCadenceEma(150, 0) === 150);
check("忽略暫停造成的超大 delta(>5s)", computeCadenceEma(150, 9000) === 150);
check(
  "EMA 對新值做平滑（0.8*prev + 0.2*delta）",
  Math.abs(computeCadenceEma(200, 300) - (0.8 * 200 + 0.2 * 300)) < 1e-9
);

// ---- buildAcceptanceReport ----
const now = new Date("2026-06-16T00:00:00.000Z");

const cpu = buildAcceptanceReport({ now, delegate: "CPU", version: "v16-6" });
check("CPU → compatibilityModeCpu=true", cpu.performance.compatibilityModeCpu === true);
check("version 帶入", cpu.version === "v16-6");
check("generatedAt 為提供時間的 ISO", cpu.generatedAt === "2026-06-16T00:00:00.000Z");
check("app 名稱固定", cpu.app === "emotion-mvp");

const gpu = buildAcceptanceReport({ now, delegate: "GPU" });
check("GPU → compatibilityModeCpu=false", gpu.performance.compatibilityModeCpu === false);

const fps = buildAcceptanceReport({ now, fpsEma: 200 });
check("fpsEma=200 → estimatedFps=5", fps.performance.estimatedFps === 5);

const fps2 = buildAcceptanceReport({ now, fpsEma: 0 });
check("fpsEma=0 → estimatedFps=null", fps2.performance.estimatedFps === null);

const rounded = buildAcceptanceReport({ now, inferEmaMs: 123.6, intervalMs: 219.9 });
check("inferEmaMs 取整", rounded.performance.inferEmaMs === 124);
check("detectIntervalMs 取整", rounded.performance.detectIntervalMs === 220);

const off = buildAcceptanceReport({ now, offlineReady: true, missingAssets: [] });
check("offlineReady 帶入", off.offline.ready === true);
check("missingAssets 預設為陣列", Array.isArray(off.offline.missingAssets));

const missing = buildAcceptanceReport({
  now,
  offlineReady: false,
  missingAssets: ["face_landmarker.task"],
});
check("missingAssets 透傳", missing.offline.missingAssets[0] === "face_landmarker.task");
check("offlineReady=false 透傳", missing.offline.ready === false);

const install = buildAcceptanceReport({ now, standalone: true, displayMode: "standalone" });
check("standalone 帶入", install.install.standalone === true);
check("displayMode 帶入", install.install.displayMode === "standalone");

const empty = buildAcceptanceReport({ now });
check("空輸入：version 預設空字串", empty.version === "");
check("空輸入：displayMode 預設 browser", empty.install.displayMode === "browser");
check("空輸入：delegate 預設 unknown", empty.performance.delegate === "unknown");
check("空輸入：swState 預設 unknown", empty.offline.serviceWorker === "unknown");
check("空輸入：online 預設 false", empty.network.online === false);
check("空輸入：inferEmaMs 預設 null", empty.performance.inferEmaMs === null);

if (failures.length) {
  console.error(`\u274c 失敗 ${failures.length} 項：`);
  failures.forEach((f) => console.error("   - " + f));
  process.exit(1);
}
console.log(`\u2705 全部 ${passed} 項本機測試通過（computeCadenceEma + buildAcceptanceReport）。`);

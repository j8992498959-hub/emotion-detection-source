// 離線訊號分析（待辦#1：用實機資料校準門檻，取代手調猜測值）。
//
// 用法：
//   node analyze-signals.mjs <一或多個 emotion-validation-*.csv>
//   例：node analyze-signals.mjs emotion-validation-v16-6-4-2026....csv
//
// 做什麼：
//   讀入驗證模式匯出的 CSV（v16-6-4 起含 sig_* 原始訊號欄），
//   依「人工標記表情」分組，算每個訊號的分位數分布，
//   並對照目前 app.js 內的門檻（SIGNAL_FLOORS）給出「資料驅動的建議門檻」。
//   不上傳、不連網、純本機分析。

import { readFileSync } from "node:fs";

// ---- 與 app.js 對應的常數（手動同步；若 app.js 改了門檻請一併更新對照值） ----
const SIGNAL_KEYS = [
  "smile", "cheek", "browDown", "browInnerUp", "frown",
  "lowerDown", "lipPress", "sneer", "jawOpen", "eyeWide",
];
const SIGNAL_FLOORS = {
  smile: 0.05, browDown: 0.06, browInnerUp: 0.34, frown: 0.08, lowerDown: 0.08,
  lipPress: 0.08, sneer: 0.08, jawOpen: 0.08, eyeWide: 0.1, cheek: 0,
};
// 每個情緒（CSV 用中文 label）對應的「主訊號」——校準時最該看的欄位。
const EMOTION_SIGNALS = {
  "喜": ["smile", "cheek"],
  "樂": ["smile", "jawOpen", "eyeWide"],
  "怒": ["browDown", "lipPress", "sneer"],
  "哀": ["browInnerUp", "frown", "lowerDown"],
  "中性": SIGNAL_KEYS,
};

// ---- CSV 解析（處理 BOM、雙引號跳脫、\r\n） ----
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQuotes) {
      if (c === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ",") {
      row.push(field); field = "";
    } else if (c === "\n") {
      row.push(field); field = "";
      rows.push(row); row = [];
    } else if (c === "\r") {
      // 忽略，交給 \n 收行
    } else field += c;
  }
  if (field.length > 0 || row.length > 0) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.length > 1 || (r.length === 1 && r[0] !== ""));
}

function quantile(sortedAsc, q) {
  if (sortedAsc.length === 0) return NaN;
  if (sortedAsc.length === 1) return sortedAsc[0];
  const pos = (sortedAsc.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sortedAsc[lo];
  return sortedAsc[lo] + (sortedAsc[hi] - sortedAsc[lo]) * (pos - lo);
}

function stats(values) {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  const mean = v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN;
  return {
    n: v.length,
    min: v[0], max: v[v.length - 1], mean,
    p10: quantile(v, 0.1), p25: quantile(v, 0.25), median: quantile(v, 0.5),
    p75: quantile(v, 0.75), p90: quantile(v, 0.9),
  };
}

const fmt = (x) => (Number.isFinite(x) ? x.toFixed(3) : "  -  ");
const pad = (s, n) => String(s).padEnd(n);

// ---- 主流程 ----
const files = process.argv.slice(2);
if (files.length === 0) {
  console.error("用法：node analyze-signals.mjs <emotion-validation-*.csv> [更多 csv ...]");
  process.exit(1);
}

const samples = [];
for (const file of files) {
  let rows;
  try {
    rows = parseCsv(readFileSync(file, "utf8"));
  } catch (e) {
    console.error(`讀取失敗：${file}（${e.message}）`);
    continue;
  }
  if (rows.length < 2) { console.error(`略過空檔：${file}`); continue; }
  const header = rows[0];
  const labelIdx = header.indexOf("人工標記表情");
  const sigIdx = {};
  for (const k of SIGNAL_KEYS) sigIdx[k] = header.indexOf(`sig_${k}`);
  if (labelIdx === -1 || sigIdx.smile === -1) {
    console.error(`略過：${file} 缺少 sig_* 訊號欄（請用 v16-6-4 以後版本匯出的 CSV）。`);
    continue;
  }
  for (const r of rows.slice(1)) {
    const label = (r[labelIdx] || "").trim();
    if (!label) continue; // 未標記的樣本不納入校準
    const sig = {};
    for (const k of SIGNAL_KEYS) sig[k] = parseFloat(r[sigIdx[k]]);
    samples.push({ label, sig });
  }
}

if (samples.length === 0) {
  console.error("沒有可用的已標記樣本。請在 App 驗證模式標記表情並記錄後再匯出 CSV。");
  process.exit(1);
}

// 分組
const groups = new Map();
for (const s of samples) {
  if (!groups.has(s.label)) groups.set(s.label, []);
  groups.get(s.label).push(s);
}

console.log("=================================================================");
console.log(" 表情訊號分布分析（待辦#1 門檻校準）");
console.log(` 檔案數：${files.length}　樣本數：${samples.length}`);
console.log("=================================================================\n");

// 各表情：列出主訊號的分布
const order = ["喜", "樂", "怒", "哀", "中性"];
const labels = [...order.filter((l) => groups.has(l)), ...[...groups.keys()].filter((l) => !order.includes(l))];

for (const label of labels) {
  const g = groups.get(label);
  console.log(`【${label}】 ${g.length} 筆`);
  const focus = EMOTION_SIGNALS[label] || SIGNAL_KEYS;
  console.log(`  ${pad("訊號", 12)} ${pad("n", 4)} ${pad("p10", 7)} ${pad("p25", 7)} ${pad("中位", 7)} ${pad("p75", 7)} ${pad("p90", 7)} ${pad("平均", 7)}`);
  for (const k of SIGNAL_KEYS) {
    const st = stats(g.map((s) => s.sig[k]));
    const star = focus.includes(k) ? "*" : " ";
    console.log(`  ${star}${pad(k, 11)} ${pad(st.n, 4)} ${fmt(st.p10)}  ${fmt(st.p25)}  ${fmt(st.median)}  ${fmt(st.p75)}  ${fmt(st.p90)}  ${fmt(st.mean)}`);
  }
  console.log("  （* = 該表情的主訊號）\n");
}

// ---- 建議門檻 ----
console.log("-----------------------------------------------------------------");
console.log(" 建議門檻（資料驅動，對照目前 app.js 值）");
console.log("-----------------------------------------------------------------");

const neutral = groups.get("中性");
if (neutral && neutral.length >= 5) {
  console.log("\n● deadzone / SIGNAL_FLOORS 建議（取『中性』樣本 p90，靜止臉雜訊上緣）：");
  console.log("   原則：floor 應略高於中性 p90，才能濾掉靜止臉雜訊、又不擋住真表情。");
  for (const k of SIGNAL_KEYS) {
    const st = stats(neutral.map((s) => s.sig[k]));
    const suggested = Math.max(0, Math.round((st.p90 + 0.01) * 100) / 100);
    const cur = SIGNAL_FLOORS[k];
    const flag = Number.isFinite(suggested) && cur !== undefined && Math.abs(suggested - cur) >= 0.03 ? "  ← 差異較大" : "";
    console.log(`   ${pad(k, 12)} 目前 ${fmt(cur)} → 建議 ${fmt(suggested)}（中性 p90=${fmt(st.p90)}）${flag}`);
  }
} else {
  console.log("\n（中性樣本不足 5 筆，無法估 deadzone；請多記錄幾筆面無表情樣本。）");
}

console.log("\n● 各表情『主訊號觸發下限』參考（取該表情樣本 p25）：");
console.log("   原則：門檻設在該表情主訊號 p25 附近，能讓 75% 的該表情樣本越過、又不致誤觸。");
for (const label of ["喜", "樂", "怒", "哀"]) {
  const g = groups.get(label);
  if (!g || g.length < 5) {
    console.log(`   ${label}：樣本不足（${g ? g.length : 0} 筆，建議 ≥ 15 筆）`);
    continue;
  }
  const parts = (EMOTION_SIGNALS[label] || []).map((k) => {
    const st = stats(g.map((s) => s.sig[k]));
    return `${k} p25=${fmt(st.p25)} (中位 ${fmt(st.median)})`;
  });
  console.log(`   ${label}：${parts.join("　")}`);
}

console.log("\n● 混淆檢查（哀 vs 怒 的關鍵分離訊號）：");
for (const [label, key] of [["哀", "browInnerUp"], ["怒", "browDown"]]) {
  const g = groups.get(label);
  if (!g || g.length < 5) continue;
  const own = stats(g.map((s) => s.sig[key]));
  const other = label === "哀" ? groups.get("怒") : groups.get("哀");
  const cross = other && other.length ? stats(other.map((s) => s.sig[key])) : null;
  console.log(`   ${label} 樣本的 ${key}：中位 ${fmt(own.median)}` + (cross ? `，對照另一情緒中位 ${fmt(cross.median)}（差距越大越好分）` : ""));
}

console.log("\n完成。把上面的建議值對照 app.js 的 SIGNAL_FLOORS 與 signalsToExpressions 權重即可調整。");
console.log("樣本越多越準；建議每個表情至少 15~30 筆、中性 20+ 筆，並涵蓋不同人臉。");

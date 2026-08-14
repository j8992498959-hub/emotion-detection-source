const CACHE_NAME = "emotion-mvp-v16-6-13-offline-4";
const APP_VERSION = "v16-6-13";
let acceptancePerfTimer = 0; // 實機驗收面板的效能讀數計時器（在頂層 init 前宣告，避免 TDZ）。
let detectBeatTimer = 0; // 偵測流水燈的熄滅計時器。
// 小臉裁切重分析（遠距離改善）用的 IMAGE 模式 landmarker 與離屏畫布，延遲建立、頂部宣告避免 TDZ。
let faceLandmarkerImage = null;
let imageLandmarkerState = "idle"; // idle | building | ready | failed
let cropCanvas = null;
let cropCtx = null;

// ---- MediaPipe Face Landmarker（v16 原型：blendshape 引擎） ----
const TASKS_VISION_VERSION = "0.10.35";
const VISION_MODULE_URL = "./vendor/mediapipe/vision_bundle.mjs";
const VISION_WASM_BASE = "./vendor/mediapipe/wasm";
const FACE_MODEL_URL = "./models/face_landmarker.task";

const CAMERA_PERMISSION_TIMEOUT_MS = 12000;
const STABILITY_REQUIRED_COUNT = 5;
const REACQUIRE_REQUIRED_STABLE_FRAMES = 5;
const REACQUIRE_LANDMARK_MAX_MEAN_DELTA = 0.015;
const REACQUIRE_STATES = Object.freeze({
  stable: "Stable",
  faceLost: "Face Lost",
  faceReacquired: "Face Re-acquired",
  recalibrating: "Re-calibrating",
});

// 偶發漏偵測（眨眼/轉頭/單幀失誤）不立即歸零：需連續漏達門檻次數、或距上次有臉超過時限才清空。
const MISS_CLEAR_COUNT = 4; // 介於要求的 3~5 次
const MISS_CLEAR_MS = 600;

// ---- v16-6-11 watchdog 門檻 ----
const VIDEO_STALL_RESTART_MS = 1500; // videoWidth/Height 為 0 超過此時間 → 重啟相機
const INFER_FAIL_REBUILD_COUNT = 3; // 連續推論 throw 達此次數 → 重建 landmarker
const DETECT_SILENCE_REBUILD_MS = 6000; // video 有畫面但長時間無成功推論 → 重建 landmarker
const FINAL_CONFIDENCE_MIN = 55; // 最終信心低於此值 → 顯示「不確定」（與既有 55% 門檻一致）

// ---- v16-6-12 準確度穩定化常數 ----
// emotion margin：第一、二名差距 < DECISION_MARGIN(0.12) 已由既有 margin gating 判「不確定」（未修改）。
// EMOTION_MARGIN_FULL 是 margin 對最終信心的滿分刻度：差距 ≥0.25 視為完全清楚（factor=1）。
const EMOTION_MARGIN_FULL = 0.25;
const TEMPORAL_WINDOW_MS = 400;
const TEMPORAL_VOTE_SLOTS = 5; // 400ms 內五個等距時間證據槽，不直接計幀數
const STABILITY_DWELL_MS = 300;
const STABILITY_ENTER_CONFIDENCE = 55;
const STABILITY_EXIT_CONFIDENCE = 42;
const CAMERA_WARMUP_MS = 1000;
const BASELINE_REQUIRED_MS = 2000;
const LOW_CONFIDENCE_HOLD_MIN = 65; // 最高情緒信心低於 65% 時維持上一個穩定結果
const UI_UPDATE_INTERVAL_MS = 250; // UI 最多每秒 4 次；推論迴圈維持原本即時頻率
const NEUTRAL_BLENDSHAPE_MARGIN = 0.04; // 個人中性基準外的最小變化量，避免靜止臉殘值觸發情緒
const NEUTRAL_LOCK_MAX_DELTA = 0.09; // 重要表情係數都接近個人中性基準時鎖定中性
const NEUTRAL_LOCK_MEAN_DELTA = 0.035;
const SAD_BROW_MIN = 0.12;
const SAD_MOUTH_MIN = 0.08;
const SAD_SINGLE_EVIDENCE_CAP = 0.28;
const QUALITY_OK_MIN = 0.55; // 品質低於此 → 即使信心高也只能顯示「僅供參考」
const QUALITY_RETEST_MAX = 0.35; // 品質低於此 → 顯示「需重測」
const WEAK_EXPRESSION_MAX = 0.25; // 平滑後主要情緒最高分低於此（且非中性）→「表情不明顯」

// ---- v16-6-13 實機驗收 / 維運工具常數 ----
const TEST_LOG_STORAGE_KEY = "emotion-testlog-v16"; // 本機測試紀錄（localStorage，只存文字與分數）
const TEST_LOG_MAX_ENTRIES = 500;
const UPDATE_RELOAD_FLAG = "emotion-update-reloaded"; // sessionStorage 旗標：防止更新無限 reload
const CHECKLIST_STORAGE_KEY = `emotion-checklist-${APP_VERSION}`; // 勾選狀態 per 版本，升版自動重新驗收

// 實機驗收勾選表項目（勾選狀態存 localStorage，per 版本）。
const CHECKLIST_ITEMS = [
  { key: "hasVideo", label: "有畫面" },
  { key: "detectsFace", label: "能偵測人臉" },
  { key: "frontCameraOk", label: "前鏡頭正常" },
  { key: "rearCameraOk", label: "後鏡頭正常" },
  { key: "multiFaceHintOk", label: "多人入鏡提示正常" },
  { key: "sideFaceHintOk", label: "側臉提示正常" },
  { key: "lowLightHintOk", label: "光線不足提示正常" },
  { key: "offlineOk", label: "離線可開啟" },
  { key: "diagExportOk", label: "診斷 JSON 可匯出" },
];

// 人工確認欄位：使用者手動選擇「實際情緒」（只存文字與分數，不存影像）。
const HUMAN_LABELS = [
  { key: "happy", label: "快樂" },
  { key: "angry", label: "生氣" },
  { key: "sad", label: "悲傷" },
  { key: "neutral", label: "平靜" },
  { key: "uncertain", label: "不確定" },
];
const MIN_SWITCH_HOLD_MS = 1200;

// 兩個主要情緒分數太接近時判為「不確定」的差距門檻（margin gating）。
const DECISION_MARGIN = 0.12;

// 臉部大小品質分級（faceSizeRatio = 臉部包圍盒高 / 畫面高）與遠距離裁切門檻。
// 數值偏經驗值，實機可再微調：手持自拍臉約 0.4~0.6、手臂伸直約 0.25~0.35、很遠約 0.1~0.2。
const FACE_FAR_RATIO = 0.3; // < 此值：距離稍遠，結果僅供參考（降低信任度）
const FACE_TOO_FAR_RATIO = 0.16; // < 此值：距離太遠，請靠近鏡頭（不輸出假裝準確的高分）
const FACE_CROP_RATIO = 0.34; // < 此值：從原始畫面裁切臉部放大後用 IMAGE landmarker 重分析，提升解析度

// 靈敏度（1~5）對應的增益倍率與標籤；3=中=預設(1.0)。
const SENSITIVITY_GAIN = [0.7, 0.85, 1.0, 1.2, 1.45];
const SENSITIVITY_LABELS = ["很低", "低", "中", "高", "很高"];

// 未校正時使用的靜態 deadzone（扣掉靜止臉雜訊）。校正後改用個人中性基準。
const SIGNAL_FLOORS = {
  smile: 0.05,
  browDown: 0.06,
  // v16-6-7：依實機資料上調（0.34→0.45）。MediaPipe 對許多人的靜止臉 browInnerUp 有殘值，
  // 真正的「內側眉上抬(哀)」通常 ≥0.45；0.34 過低會把眉型/眼窩較高的中性臉誤判成哀。
  // 註：基線特別高的人（中性 browInnerUp 仍 >0.45）請務必用「校正中性表情」，校正後改以
  //     個人基線+0.02 為門檻，可徹底擋掉高基線誤判。
  browInnerUp: 0.45,
  frown: 0.08,
  lowerDown: 0.08,
  lipPress: 0.08,
  sneer: 0.08,
  jawOpen: 0.08,
  eyeWide: 0.1,
};
const SIGNAL_KEYS = [
  "smile",
  "cheek",
  "browDown",
  "browInnerUp",
  "frown",
  "lowerDown",
  "lipPress",
  "sneer",
  "jawOpen",
  "eyeWide",
];

const MEDIAPIPE_BLENDSHAPE_NAMES = [
  "_neutral",
  "browDownLeft",
  "browDownRight",
  "browInnerUp",
  "browOuterUpLeft",
  "browOuterUpRight",
  "cheekPuff",
  "cheekSquintLeft",
  "cheekSquintRight",
  "eyeBlinkLeft",
  "eyeBlinkRight",
  "eyeLookDownLeft",
  "eyeLookDownRight",
  "eyeLookInLeft",
  "eyeLookInRight",
  "eyeLookOutLeft",
  "eyeLookOutRight",
  "eyeLookUpLeft",
  "eyeLookUpRight",
  "eyeSquintLeft",
  "eyeSquintRight",
  "eyeWideLeft",
  "eyeWideRight",
  "jawForward",
  "jawLeft",
  "jawOpen",
  "jawRight",
  "mouthClose",
  "mouthDimpleLeft",
  "mouthDimpleRight",
  "mouthFrownLeft",
  "mouthFrownRight",
  "mouthFunnel",
  "mouthLeft",
  "mouthLowerDownLeft",
  "mouthLowerDownRight",
  "mouthPressLeft",
  "mouthPressRight",
  "mouthPucker",
  "mouthRight",
  "mouthRollLower",
  "mouthRollUpper",
  "mouthShrugLower",
  "mouthShrugUpper",
  "mouthSmileLeft",
  "mouthSmileRight",
  "mouthStretchLeft",
  "mouthStretchRight",
  "mouthUpperUpLeft",
  "mouthUpperUpRight",
  "noseSneerLeft",
  "noseSneerRight",
];

function makeBlendshapeWeights(overrides = {}, defaultWeight = -0.015) {
  return Object.fromEntries(
    MEDIAPIPE_BLENDSHAPE_NAMES.map((name) => [name, overrides[name] ?? defaultWeight])
  );
}

const EMOTION_BLENDSHAPE_WEIGHTS = {
  happy: makeBlendshapeWeights({
    _neutral: -0.25,
    mouthSmileLeft: 1.35,
    mouthSmileRight: 1.35,
    cheekSquintLeft: 0.45,
    cheekSquintRight: 0.45,
    mouthDimpleLeft: 0.25,
    mouthDimpleRight: 0.25,
    mouthUpperUpLeft: 0.12,
    mouthUpperUpRight: 0.12,
    browDownLeft: -0.25,
    browDownRight: -0.25,
    mouthFrownLeft: -0.35,
    mouthFrownRight: -0.35,
    mouthPressLeft: -0.2,
    mouthPressRight: -0.2,
    jawOpen: -0.18,
  }),
  angry: makeBlendshapeWeights({
    _neutral: -0.2,
    browDownLeft: 1.15,
    browDownRight: 1.15,
    mouthPressLeft: 0.65,
    mouthPressRight: 0.65,
    noseSneerLeft: 0.35,
    noseSneerRight: 0.35,
    eyeSquintLeft: 0.25,
    eyeSquintRight: 0.25,
    mouthShrugLower: 0.2,
    mouthSmileLeft: -0.45,
    mouthSmileRight: -0.45,
    browInnerUp: -0.25,
    jawOpen: -0.12,
  }),
  sad: makeBlendshapeWeights({
    _neutral: -0.18,
    browInnerUp: 1.15,
    mouthFrownLeft: 0.9,
    mouthFrownRight: 0.9,
    mouthLowerDownLeft: 0.45,
    mouthLowerDownRight: 0.45,
    mouthShrugLower: 0.28,
    eyeLookDownLeft: 0.16,
    eyeLookDownRight: 0.16,
    mouthSmileLeft: -0.42,
    mouthSmileRight: -0.42,
    browDownLeft: -0.25,
    browDownRight: -0.25,
  }),
  surprised: makeBlendshapeWeights({
    _neutral: -0.2,
    jawOpen: 0.95,
    eyeWideLeft: 0.7,
    eyeWideRight: 0.7,
    browOuterUpLeft: 0.45,
    browOuterUpRight: 0.45,
    browInnerUp: 0.35,
    mouthFunnel: 0.32,
    mouthPucker: 0.18,
    browDownLeft: -0.3,
    browDownRight: -0.3,
    mouthPressLeft: -0.22,
    mouthPressRight: -0.22,
  }),
};

const NEUTRAL_LOCK_BLENDSHAPES = [
  "browInnerUp",
  "browDownLeft",
  "browDownRight",
  "mouthFrownLeft",
  "mouthFrownRight",
  "mouthLowerDownLeft",
  "mouthLowerDownRight",
  "mouthSmileLeft",
  "mouthSmileRight",
  "mouthPressLeft",
  "mouthPressRight",
  "jawOpen",
  "eyeWideLeft",
  "eyeWideRight",
];

// ---- 裝置偵測 ----
const USER_AGENT = navigator.userAgent || "";
const IS_ANDROID = /Android/i.test(USER_AGENT);
const IS_IOS =
  /iPad|iPhone|iPod/i.test(USER_AGENT) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

// 偵測間隔自動調整：太慢就拉長間隔，降低 Android 發熱 / 卡頓。
// MediaPipe 模型解析度固定，因此這版只調間隔，不調解析度。
const perf = {
  intervalMs: IS_ANDROID ? 300 : 220,
  baseInterval: IS_ANDROID ? 300 : 220,
  inferEma: 0,
  fpsEma: 0, // 實際偵測「之間」的毫秒間隔 EMA，用來估算 FPS（實機驗收用）。
  lastCadenceAt: 0,
  delegate: "unknown", // GPU / CPU
  latencies: [], // 最近的推論延遲樣本（診斷面板 p50/p95 用，上限 120 筆）
};

// 估算實際偵測節奏：取連續兩次偵測之間的毫秒差做 EMA。
// 過濾掉暫停/背景造成的超大間隔（>5s），避免汙染估值。純函式，便於本機測試。
function computeCadenceEma(prevEma, deltaMs) {
  if (!(deltaMs > 0) || deltaMs > 5000) return prevEma;
  return prevEma > 0 ? prevEma * 0.8 + deltaMs * 0.2 : deltaMs;
}

// 漏偵測清除判定（純函式，便於測試）：連續漏 ≥ 門檻次數，或距上次有臉超過時限，才歸零。
function shouldClearOnMiss(missCount, sinceFaceMs) {
  return missCount >= MISS_CLEAR_COUNT || sinceFaceMs >= MISS_CLEAR_MS;
}

// ---- Re-acquire Stabilizer（純狀態機） ----
// 人臉重新出現後，連續 5 幀 landmark 穩定仍只觀察，第 6 幀才恢復情緒更新。
function createReacquireStabilizer(requiredStableFrames = REACQUIRE_REQUIRED_STABLE_FRAMES) {
  const required = Math.max(1, Math.floor(Number(requiredStableFrames) || REACQUIRE_REQUIRED_STABLE_FRAMES));
  return {
    phase: REACQUIRE_STATES.stable,
    requiredStableFrames: required,
    stableFrames: 0,
    faceLostCount: 0,
    reacquireCount: 0,
    lastLandmarks: null,
  };
}

function copyLandmarks(landmarks) {
  if (!Array.isArray(landmarks) || landmarks.length < 2) return null;
  const copied = [];
  for (const point of landmarks) {
    const x = Number(point?.x);
    const y = Number(point?.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    copied.push({ x, y });
  }
  return copied;
}

function areLandmarksStable(previous, current, threshold = REACQUIRE_LANDMARK_MAX_MEAN_DELTA) {
  const before = copyLandmarks(previous);
  const after = copyLandmarks(current);
  if (!before || !after || before.length !== after.length) return false;
  const limit = Number.isFinite(Number(threshold)) && Number(threshold) >= 0
    ? Number(threshold)
    : REACQUIRE_LANDMARK_MAX_MEAN_DELTA;
  let distance = 0;
  for (let i = 0; i < before.length; i++) {
    distance += Math.hypot(after[i].x - before[i].x, after[i].y - before[i].y);
  }
  return distance / before.length <= limit;
}

function advanceReacquireState(stabilizer, { facePresent = false, landmarks, landmarksStable } = {}) {
  const current = stabilizer && typeof stabilizer === "object"
    ? stabilizer
    : createReacquireStabilizer();
  const required = Math.max(1, Number(current.requiredStableFrames) || REACQUIRE_REQUIRED_STABLE_FRAMES);

  if (!facePresent) {
    const isNewLoss = current.phase !== REACQUIRE_STATES.faceLost;
    return {
      stabilizer: {
        ...current,
        phase: REACQUIRE_STATES.faceLost,
        requiredStableFrames: required,
        stableFrames: 0,
        faceLostCount: (Number(current.faceLostCount) || 0) + (isNewLoss ? 1 : 0),
        lastLandmarks: null,
      },
      allowEmotionUpdate: false,
      faceLostTransition: isNewLoss,
      reacquireTransition: false,
    };
  }

  const copiedLandmarks = copyLandmarks(landmarks);
  const stable = typeof landmarksStable === "boolean"
    ? landmarksStable
    : current.lastLandmarks == null
      ? Boolean(copiedLandmarks)
      : areLandmarksStable(current.lastLandmarks, copiedLandmarks);

  if (current.phase === REACQUIRE_STATES.stable) {
    return {
      stabilizer: { ...current, stableFrames: 0, lastLandmarks: copiedLandmarks },
      allowEmotionUpdate: true,
      faceLostTransition: false,
      reacquireTransition: false,
    };
  }

  if (current.phase === REACQUIRE_STATES.faceLost) {
    return {
      stabilizer: {
        ...current,
        phase: REACQUIRE_STATES.faceReacquired,
        // 第一個重獲幀只建立 Landmark 比較 baseline，不算入後續 5 個穩定比較幀。
        stableFrames: 0,
        reacquireCount: (Number(current.reacquireCount) || 0) + 1,
        lastLandmarks: copiedLandmarks,
      },
      allowEmotionUpdate: false,
      faceLostTransition: false,
      reacquireTransition: true,
    };
  }

  if (!stable) {
    return {
      stabilizer: {
        ...current,
        phase: REACQUIRE_STATES.recalibrating,
        stableFrames: 0,
        lastLandmarks: copiedLandmarks,
      },
      allowEmotionUpdate: false,
      faceLostTransition: false,
      reacquireTransition: false,
    };
  }

  if ((Number(current.stableFrames) || 0) >= required) {
    return {
      stabilizer: {
        ...current,
        phase: REACQUIRE_STATES.stable,
        stableFrames: 0,
        lastLandmarks: copiedLandmarks,
      },
      allowEmotionUpdate: true,
      faceLostTransition: false,
      reacquireTransition: false,
    };
  }

  return {
    stabilizer: {
      ...current,
      phase: REACQUIRE_STATES.recalibrating,
      stableFrames: Math.min(required, (Number(current.stableFrames) || 0) + 1),
      lastLandmarks: copiedLandmarks,
    },
    allowEmotionUpdate: false,
    faceLostTransition: false,
    reacquireTransition: false,
  };
}

function canWriteEmotionRecords(stabilizer = state?.reacquireStabilizer) {
  return stabilizer?.phase === REACQUIRE_STATES.stable;
}

// GPU→CPU 切換判定（純函式，便於測試）：目前用 GPU 且錯誤訊息屬圖形加速相關時才切換。
function shouldSwitchToCpu(delegate, errorText) {
  return (
    delegate === "GPU" &&
    /webgl|gpu|gl_|texture|context|internal|ret_check/i.test(String(errorText || ""))
  );
}

// ---- v16-6-11 watchdog 判定（純函式，便於測試） ----
// video 尺寸為 0 的持續時間超過門檻 → 重啟相機（避免黑畫面卡住）。
function shouldRestartVideo(zeroSizeMs) {
  return zeroSizeMs >= VIDEO_STALL_RESTART_MS;
}

// 連續推論 throw 達門檻、或有畫面但長時間無成功推論 → 重建 landmarker。
function shouldRebuildLandmarker(consecutiveErrors, silenceMs) {
  return consecutiveErrors >= INFER_FAIL_REBUILD_COUNT || silenceMs >= DETECT_SILENCE_REBUILD_MS;
}

// ---- v16-6-11 多人入鏡：主要臉挑選（純函式） ----
// 依「臉部面積最大且最靠近畫面中心」計分挑主要臉；不固定 faces[0]。
// 其他臉只作多人提示，不參與情緒分數。
function pickPrimaryFaceIndex(boxes, vw, vh) {
  if (!Array.isArray(boxes) || boxes.length === 0) return 0;
  if (!(vw > 0) || !(vh > 0)) return 0;
  let best = 0;
  let bestScore = -Infinity;
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    if (!b || !(b.width > 0) || !(b.height > 0)) continue;
    const areaRatio = (b.width * b.height) / (vw * vh);
    const cx = (b.x + b.width / 2) / vw - 0.5;
    const cy = (b.y + b.height / 2) / vh - 0.5;
    const dist = Math.min(1, Math.sqrt(cx * cx + cy * cy) / 0.707); // 0=正中央、1=角落
    const score = areaRatio * (1 - 0.6 * dist);
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best;
}

// ---- v16-6-11 準確度穩定層：quality gate（皆為純函式，不動情緒權重與門檻） ----
const clamp01 = (x) => Math.max(0, Math.min(1, x));

// 臉部大小分數：沿用既有距離門檻（FACE_FAR_RATIO / FACE_TOO_FAR_RATIO，未修改）。
function computeFaceSizeScore(ratio) {
  if (!(ratio > 0)) return null;
  if (ratio >= FACE_FAR_RATIO) return 1;
  if (ratio <= FACE_TOO_FAR_RATIO) return 0.15;
  return 0.15 + ((ratio - FACE_TOO_FAR_RATIO) / (FACE_FAR_RATIO - FACE_TOO_FAR_RATIO)) * 0.85;
}

// 臉部置中分數：0.5,0.5 為畫面中心 → 1；越靠邊越低。
function computeCenterScore(cx, cy) {
  if (cx == null || cy == null) return null;
  const dist = Math.sqrt((cx - 0.5) ** 2 + (cy - 0.5) ** 2);
  return clamp01(1 - dist / 0.7);
}

// 亮度分數：faceLuma 0.25~0.85 視為理想；過暗/過亮遞減。沿用既有 luma 量測，未改提示門檻。
function computeBrightnessScore(faceLuma) {
  if (faceLuma == null) return null;
  if (faceLuma >= 0.25 && faceLuma <= 0.85) return 1;
  if (faceLuma < 0.25) return clamp01(faceLuma / 0.25);
  return clamp01((1 - faceLuma) / 0.15);
}

// 姿態分數：沿用既有 yaw 門檻，並納入 pitch / roll 降低側臉、低頭、歪頭時的可信度。
function computePoseScore(yaw, pitch, roll) {
  return computeHeadPoseTrust({ yaw, pitch, roll });
}

// 模糊分數：重用既有 32×32 臉部 RGBA 取樣，計算 normalized luma 的四鄰域 Laplacian variance。
// 無效取樣、尺寸不足或低光時回 null，讓 quality gate 忽略預留權重並維持舊行為。
function computeBlurScore(rgba, width = 32, height = 32, knownMeanLuma = null) {
  const w = Math.floor(Number(width));
  const h = Math.floor(Number(height));
  if (!rgba || !Number.isFinite(w) || !Number.isFinite(h) || w < 3 || h < 3) return null;
  if (typeof rgba.length !== "number" || rgba.length < w * h * 4) return null;

  const measuredLuma = typeof knownMeanLuma === "number" && Number.isFinite(knownMeanLuma)
    ? knownMeanLuma
    : meanLuma(rgba);
  if (measuredLuma == null || measuredLuma < 0.08) return null;

  const luma = new Float64Array(w * h);
  for (let pixel = 0, i = 0; pixel < luma.length; pixel++, i += 4) {
    const r = Number(rgba[i]);
    const g = Number(rgba[i + 1]);
    const b = Number(rgba[i + 2]);
    if (![r, g, b].every(Number.isFinite)) return null;
    luma[pixel] = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  }

  const values = [];
  let sum = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const laplacian =
        4 * luma[i] - luma[i - 1] - luma[i + 1] - luma[i - w] - luma[i + w];
      values.push(laplacian);
      sum += laplacian;
    }
  }
  if (values.length === 0) return null;
  const mean = sum / values.length;
  let variance = 0;
  for (const value of values) variance += (value - mean) ** 2;
  variance /= values.length;

  // 指數映射避免少數極端邊緣支配結果，並將非負 variance 單調壓到 0–1。
  return clamp01(1 - Math.exp(-variance * 80));
}

// 綜合品質閘門：加權合併可用的分數（null 不參與加權），回傳各分數與 0~1 綜合值。
function computeQualityGate({ faceSizeRatio, centerX, centerY, faceLuma, yaw, pitch, roll, blurScore, landmarkScore } = {}) {
  const scores = {
    faceSizeScore: computeFaceSizeScore(faceSizeRatio),
    centerScore: computeCenterScore(centerX, centerY),
    brightnessScore: computeBrightnessScore(faceLuma),
    poseScore: computePoseScore(yaw, pitch, roll),
    blurScore: typeof blurScore === "number" && Number.isFinite(blurScore) ? clamp01(blurScore) : null,
    landmarkScore: typeof landmarkScore === "number" && Number.isFinite(landmarkScore) ? clamp01(landmarkScore) : null,
  };
  const weights = { faceSizeScore: 0.35, poseScore: 0.3, brightnessScore: 0.2, centerScore: 0.15, blurScore: 0.15, landmarkScore: 0.2 };
  let sum = 0;
  let wsum = 0;
  for (const [key, score] of Object.entries(scores)) {
    if (score == null) continue;
    sum += score * weights[key];
    wsum += weights[key];
  }
  return { ...scores, quality: wsum > 0 ? sum / wsum : 1 };
}

// 最終信心 = 原始情緒信心 ×（品質因子 0.5~1）×（穩定因子 0.7~1）×（margin 因子 0.7~1）。
// 低於 55 → 顯示「不確定」。所有因子皆 ≤1：只做「降權」，永不放大原始信心，
// 因此不改變情緒權重的任何行為。emotionMargin 省略（v16-6-11 相容）時 margin 因子為 1。
function computeFinalConfidence(emotionConfidence, qualityScore, stabilityRatio, emotionMargin) {
  if (typeof emotionConfidence !== "number" || !Number.isFinite(emotionConfidence)) return null;
  const qFactor = qualityScore == null ? 1 : 0.5 + 0.5 * clamp01(qualityScore);
  const sFactor = 0.7 + 0.3 * clamp01(stabilityRatio == null ? 1 : stabilityRatio);
  const mFactor =
    emotionMargin == null ? 1 : 0.7 + 0.3 * clamp01(emotionMargin / EMOTION_MARGIN_FULL);
  return Math.round(Math.max(0, Math.min(100, emotionConfidence)) * qFactor * sFactor * mFactor);
}

// 推論延遲百分位（p50/p95 用；純函式）。
function computePercentile(values, p) {
  if (!Array.isArray(values) || values.length === 0) return null;
  const v = [...values].sort((a, b) => a - b);
  const pos = ((v.length - 1) * p) / 100;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return lo === hi ? v[lo] : v[lo] + (v[hi] - v[lo]) * (pos - lo);
}

// ---- v16-6-12 準確度穩定化（皆為純函式；不動情緒權重與既有 margin gating） ----

// 第一名與第二名情緒分數的差距（0~1）。差距小代表易混淆——既有 margin gating（DECISION_MARGIN=0.12）
// 已把過小差距判「不確定」；此函式另供最終信心降權與診斷輸出使用。
function computeEmotionMargin(primaryScores) {
  const vals = Object.values(primaryScores || {})
    .map(Number)
    .filter(Number.isFinite)
    .sort((a, b) => b - a);
  if (vals.length === 0) return 0;
  if (vals.length === 1) return vals[0];
  return Math.max(0, vals[0] - vals[1]);
}

const LANDMARK_REGIONS = Object.freeze({
  leftEye: Object.freeze([33, 133, 159, 145]),
  rightEye: Object.freeze([263, 362, 386, 374]),
  mouth: Object.freeze([61, 291, 13, 14]),
});

function isUsableLandmark(point) {
  return Boolean(
    point && Number.isFinite(Number(point.x)) && Number.isFinite(Number(point.y)) &&
    Number(point.x) >= -0.05 && Number(point.x) <= 1.05 &&
    Number(point.y) >= -0.05 && Number(point.y) <= 1.05
  );
}

function computeLandmarkIntegrity(landmarks) {
  if (!Array.isArray(landmarks) || landmarks.length === 0) {
    return { score: 0, overall: 0, leftEye: 0, rightEye: 0, mouth: 0, incomplete: true, possibleOcclusion: true };
  }
  const ratio = (indices) => indices.filter((index) => isUsableLandmark(landmarks[index])).length / indices.length;
  const overall = landmarks.filter(isUsableLandmark).length / landmarks.length;
  const leftEye = ratio(LANDMARK_REGIONS.leftEye);
  const rightEye = ratio(LANDMARK_REGIONS.rightEye);
  const mouth = ratio(LANDMARK_REGIONS.mouth);
  const score = Math.min(overall, leftEye, rightEye, mouth);
  return {
    score,
    overall,
    leftEye,
    rightEye,
    mouth,
    incomplete: overall < 0.95 || leftEye < 0.75 || rightEye < 0.75 || mouth < 0.75,
    possibleOcclusion: leftEye < 0.5 || rightEye < 0.5 || mouth < 0.5,
  };
}

function resolveTemporalNow(history, now) {
  if (Number.isFinite(Number(now))) return Number(now);
  const last = history?.[history.length - 1];
  return Number.isFinite(Number(last?.atMs)) ? Number(last.atMs) + TEMPORAL_WINDOW_MS / TEMPORAL_VOTE_SLOTS : 0;
}

function pruneTemporalHistory(history, now, windowMs = TEMPORAL_WINDOW_MS) {
  if (!Array.isArray(history)) return history;
  const cutoff = Number(now) - Math.max(1, Number(windowMs) || TEMPORAL_WINDOW_MS);
  while (history.length && Number(history[0]?.atMs) < cutoff) history.shift();
  return history;
}

function sampleTemporalHistory(history, now, windowMs = TEMPORAL_WINDOW_MS, slotCount = TEMPORAL_VOTE_SLOTS) {
  if (!Array.isArray(history) || history.length === 0) return [];
  if (!history.some((entry) => Object.prototype.hasOwnProperty.call(entry || {}, "atMs"))) {
    return history.map((value) => ({ atMs: null, value }));
  }
  const end = resolveTemporalNow(history, now);
  const width = Math.max(1, Number(windowMs) || TEMPORAL_WINDOW_MS);
  const slots = Math.max(1, Number(slotCount) || TEMPORAL_VOTE_SLOTS);
  const valid = history
    .filter((entry) => Number.isFinite(Number(entry?.atMs)) && Number(entry.atMs) >= end - width && Number(entry.atMs) <= end)
    .sort((a, b) => Number(a.atMs) - Number(b.atMs));
  const sampled = [];
  let cursor = -1;
  for (let index = 1; index <= slots; index += 1) {
    const slotAt = end - width + (width * index) / slots;
    while (cursor + 1 < valid.length && Number(valid[cursor + 1].atMs) <= slotAt + 0.0001) cursor += 1;
    if (cursor >= 0) sampled.push({ atMs: slotAt, value: valid[cursor].value });
  }
  return sampled;
}

function pushEmotionHistory(history, scores, now, windowMs = TEMPORAL_WINDOW_MS) {
  const atMs = resolveTemporalNow(history, now);
  pruneTemporalHistory(history, atMs, windowMs);
  history.push({ atMs, value: { ...scores } });
  return history;
}

// 時間平衡中位數：以五個等距時間槽取樣，避免高 FPS 幀數支配結果。
function medianFilterScores(history, now, windowMs = TEMPORAL_WINDOW_MS) {
  if (!Array.isArray(history) || history.length === 0) return null;
  const frames = sampleTemporalHistory(history, now, windowMs).map((entry) => entry.value || {});
  if (!frames.length) return null;
  const keys = Object.keys(frames[frames.length - 1] || {});
  const out = {};
  for (const k of keys) {
    const vals = frames.map((frame) => Number(frame?.[k]) || 0).sort((a, b) => a - b);
    const mid = Math.floor(vals.length / 2);
    out[k] = vals.length % 2 ? vals[mid] : (vals[mid - 1] + vals[mid]) / 2;
  }
  return out;
}

function normalizeBlendshapeMap(bs = {}) {
  return Object.fromEntries(
    MEDIAPIPE_BLENDSHAPE_NAMES.map((name) => [name, clamp01(Number(bs[name] || 0))])
  );
}

function applyBlendshapeNeutralBaseline(bs = {}, baseline = state.neutralBlendshapeBaseline) {
  const values = normalizeBlendshapeMap(bs);
  if (!baseline || typeof baseline !== "object") return values;
  const base = normalizeBlendshapeMap(baseline);
  return Object.fromEntries(
    MEDIAPIPE_BLENDSHAPE_NAMES.map((name) => {
      if (name === "_neutral") return [name, values[name]];
      return [name, clamp01(values[name] - base[name] - NEUTRAL_BLENDSHAPE_MARGIN)];
    })
  );
}

function pushBlendshapeHistory(history, blendshapes, now, windowMs = TEMPORAL_WINDOW_MS) {
  const atMs = resolveTemporalNow(history, now);
  pruneTemporalHistory(history, atMs, windowMs);
  history.push({ atMs, value: normalizeBlendshapeMap(blendshapes) });
  return history;
}

function medianFilterBlendshapes(history, now, windowMs = TEMPORAL_WINDOW_MS) {
  if (!Array.isArray(history) || history.length === 0) return null;
  const frames = sampleTemporalHistory(history, now, windowMs).map((entry) => entry.value || {});
  if (!frames.length) return null;
  const out = {};
  for (const name of MEDIAPIPE_BLENDSHAPE_NAMES) {
    const vals = frames
      .map((frame) => Number(frame?.[name] || 0))
      .filter(Number.isFinite)
      .sort((a, b) => a - b);
    out[name] = vals.length ? vals[Math.floor(vals.length / 2)] : 0;
  }
  return out;
}

function valueRange(values) {
  const finite = values.map(Number).filter(Number.isFinite);
  return finite.length ? Math.max(...finite) - Math.min(...finite) : 0;
}

function computeMouthOnlyActivation(history, now, windowMs = TEMPORAL_WINDOW_MS) {
  const frames = sampleTemporalHistory(history, now, windowMs).map((entry) => normalizeBlendshapeMap(entry.value || {}));
  if (frames.length < 3) return { active: false, activation: 0, mouthMotion: 0, corroboration: 0 };
  const avg = (frame, left, right) => (Number(frame[left] || 0) + Number(frame[right] || 0)) / 2;
  const mouthSeries = {
    jaw: frames.map((frame) => frame.jawOpen || 0),
    lower: frames.map((frame) => avg(frame, "mouthLowerDownLeft", "mouthLowerDownRight")),
    frown: frames.map((frame) => avg(frame, "mouthFrownLeft", "mouthFrownRight")),
    pucker: frames.map((frame) => frame.mouthPucker || 0),
    shrug: frames.map((frame) => frame.mouthShrugLower || 0),
  };
  const mouthMotion = Math.max(...Object.values(mouthSeries).map(valueRange));
  const corroboration = Math.max(...frames.map((frame) => {
    const smile = avg(frame, "mouthSmileLeft", "mouthSmileRight");
    const cheek = avg(frame, "cheekSquintLeft", "cheekSquintRight");
    const sadMouth = Math.max(
      avg(frame, "mouthFrownLeft", "mouthFrownRight"),
      avg(frame, "mouthLowerDownLeft", "mouthLowerDownRight")
    );
    const angryMouth = Math.max(
      avg(frame, "mouthPressLeft", "mouthPressRight"),
      avg(frame, "noseSneerLeft", "noseSneerRight")
    );
    const happyEvidence = Math.min(smile, cheek);
    const sadEvidence = Math.min(frame.browInnerUp || 0, sadMouth);
    const angryEvidence = Math.min(avg(frame, "browDownLeft", "browDownRight"), angryMouth);
    const surpriseEvidence = Math.max(
      avg(frame, "eyeWideLeft", "eyeWideRight"),
      avg(frame, "browOuterUpLeft", "browOuterUpRight")
    );
    const multiRegionEvidence = Math.max(happyEvidence, sadEvidence, angryEvidence, surpriseEvidence);
    return clamp01((multiRegionEvidence - 0.2) / 0.3);
  }));
  const motionScore = clamp01((mouthMotion - 0.1) / 0.3);
  const activation = Math.round(clamp01(motionScore * (1 - corroboration)) * 1000) / 1000;
  return { active: activation >= 0.5, activation, mouthMotion, corroboration };
}

function applyMouthOnlyGuard(candidate, mouthOnly = {}, currentDecision = null) {
  const original = candidate ? { ...candidate } : null;
  const blocked = Boolean(mouthOnly?.active && original && ["happy", "sad"].includes(original.key) && currentDecision?.key !== original.key);
  if (!blocked) return { blocked: false, decision: original };
  return {
    blocked: true,
    decision: {
      ...original,
      key: "uncertain",
      label: INTERNAL_LABELS.uncertain,
      confidenceLevel: "不確定",
      isUncertain: true,
      auxiliary: appendTip(original.auxiliary, "僅嘴部持續活動"),
      reason: "mouth-only activation：缺少 cheek、eye 或 brow 情緒佐證",
    },
  };
}

function weightedBlendshapeScore(bs, weights) {
  const values = normalizeBlendshapeMap(bs);
  let posSum = 0;
  let posWeight = 0;
  let negSum = 0;
  let negWeight = 0;
  for (const name of MEDIAPIPE_BLENDSHAPE_NAMES) {
    const weight = Number(weights?.[name] || 0);
    const value = values[name];
    if (weight > 0) {
      posSum += value * weight;
      posWeight += weight;
    } else if (weight < 0) {
      negSum += value * Math.abs(weight);
      negWeight += Math.abs(weight);
    }
  }
  const positive = posWeight > 0 ? posSum / posWeight : 0;
  const inhibitor = negWeight > 0 ? negSum / negWeight : 0;
  const sens = SENSITIVITY_GAIN[state.sensitivity - 1] || 1;
  return clamp01((positive - 0.35 * inhibitor) * sens);
}

function computeNeutralLock(bs = {}, baseline = state.neutralBlendshapeBaseline) {
  if (!baseline || typeof baseline !== "object") {
    return { locked: false, score: 0, maxDelta: null, meanDelta: null };
  }
  const adjusted = applyBlendshapeNeutralBaseline(bs, baseline);
  const deltas = NEUTRAL_LOCK_BLENDSHAPES.map((name) => adjusted[name] || 0);
  const maxDelta = deltas.length ? Math.max(...deltas) : 0;
  const meanDelta = deltas.length ? deltas.reduce((sum, v) => sum + v, 0) / deltas.length : 0;
  const locked = maxDelta <= NEUTRAL_LOCK_MAX_DELTA && meanDelta <= NEUTRAL_LOCK_MEAN_DELTA;
  const score = locked ? 1 : clamp01(1 - Math.max(maxDelta / 0.24, meanDelta / 0.08));
  return { locked, score, maxDelta, meanDelta };
}

function computeSadEvidence(bs = {}, baseline = state.neutralBlendshapeBaseline) {
  const adjusted = applyBlendshapeNeutralBaseline(bs, baseline);
  const brow = adjusted.browInnerUp || 0;
  const mouth = Math.max(
    adjusted.mouthFrownLeft || 0,
    adjusted.mouthFrownRight || 0,
    adjusted.mouthLowerDownLeft || 0,
    adjusted.mouthLowerDownRight || 0,
    adjusted.mouthShrugLower || 0
  );
  const smile = ((adjusted.mouthSmileLeft || 0) + (adjusted.mouthSmileRight || 0)) / 2;
  return {
    brow,
    mouth,
    smile,
    hasRequiredEvidence: brow >= SAD_BROW_MIN && mouth >= SAD_MOUTH_MIN && smile < 0.22,
  };
}

function blendshapesToWeightedEmotionScores(bs = {}, baseline = state.neutralBlendshapeBaseline) {
  const adjusted = applyBlendshapeNeutralBaseline(bs, baseline);
  const weighted = {
    happy: weightedBlendshapeScore(adjusted, EMOTION_BLENDSHAPE_WEIGHTS.happy),
    angry: weightedBlendshapeScore(adjusted, EMOTION_BLENDSHAPE_WEIGHTS.angry),
    sad: weightedBlendshapeScore(adjusted, EMOTION_BLENDSHAPE_WEIGHTS.sad),
    surprised: weightedBlendshapeScore(adjusted, EMOTION_BLENDSHAPE_WEIGHTS.surprised),
  };
  const sadEvidence = computeSadEvidence(bs, baseline);
  if (!sadEvidence.hasRequiredEvidence) {
    weighted.sad = Math.min(weighted.sad, SAD_SINGLE_EVIDENCE_CAP);
  } else {
    weighted.sad = Math.max(weighted.sad, clamp01(sadEvidence.brow * 0.55 + sadEvidence.mouth * 0.8));
  }
  const activity = Math.max(weighted.happy, weighted.angry, weighted.sad, weighted.surprised);
  const neutralPrior = clamp01(Number(bs?._neutral || 0));
  const neutralLock = computeNeutralLock(bs, baseline);
  weighted.neutral = clamp01(Math.max(neutralPrior, neutralLock.score, 1 - activity * 2.4));
  if (neutralLock.locked) {
    weighted.happy *= 0.2;
    weighted.angry *= 0.2;
    weighted.sad *= 0.2;
    weighted.surprised *= 0.2;
    weighted.neutral = Math.max(weighted.neutral, 0.95);
  }
  return weighted;
}

function computeHeadPoseTrust({ yaw, pitch, roll } = {}) {
  const scoreOne = (value, soft, hard) => {
    if (value == null || !Number.isFinite(Number(value))) return null;
    const v = Math.abs(Number(value));
    if (v <= soft) return 1;
    if (v >= hard) return 0.35;
    return 1 - ((v - soft) / (hard - soft)) * 0.65;
  };
  const scores = [
    scoreOne(yaw, 0.2, 0.34),
    scoreOne(pitch, 0.18, 0.34),
    scoreOne(roll, 0.14, 0.3),
  ].filter((v) => v != null);
  return scores.length ? Math.min(...scores) : 1;
}

function holdLowConfidenceDecision(current, candidate, minConfidence = LOW_CONFIDENCE_HOLD_MIN) {
  if (!current || !candidate || typeof candidate.confidence !== "number") return candidate;
  if (candidate.confidence >= minConfidence) return candidate;
  return { ...current, heldLowConfidence: true };
}

function shouldUpdateUi(now, lastUpdateAt, intervalMs = UI_UPDATE_INTERVAL_MS) {
  if (now <= 0 && lastUpdateAt <= 0) return true;
  if (lastUpdateAt == null || !Number.isFinite(lastUpdateAt)) return true;
  return now - lastUpdateAt >= intervalMs;
}

// 品質裁定：ok（正常）/ reference（品質不佳 → 只能顯示「僅供參考」）/ retest（品質不合格 → 顯示「需重測」）。
function qualityVerdict(qualityScore) {
  if (qualityScore == null) return "ok";
  if (qualityScore < QUALITY_RETEST_MAX) return "retest";
  if (qualityScore < QUALITY_OK_MIN) return "reference";
  return "ok";
}

// 品質狀態細分：回傳旗標鍵陣列（顯示與診斷 JSON 用）。門檻沿用既有值（luma 0.22、距離 0.30/0.16、yaw 0.34）。
function computeQualityFlags({
  faceLuma,
  frameLuma,
  faceSizeRatio,
  yaw,
  pitch,
  roll,
  faceCount,
  blurScore,
  topPrimaryScore,
  decisionKey,
  landmarkIntegrity,
} = {}) {
  const flags = [];
  if (faceLuma != null && faceLuma < 0.22) flags.push("dark");
  if (faceLuma != null && frameLuma != null && faceLuma < 0.22 && frameLuma - faceLuma >= 0.35) {
    flags.push("backlit");
  }
  if (faceSizeRatio != null && faceSizeRatio > 0 && faceSizeRatio < FACE_TOO_FAR_RATIO) flags.push("tooFar");
  else if (faceSizeRatio != null && faceSizeRatio > 0 && faceSizeRatio < FACE_FAR_RATIO) flags.push("far");
  if (
    (yaw != null && Math.abs(yaw) > 0.34) ||
    (pitch != null && Math.abs(pitch) > 0.34) ||
    (roll != null && Math.abs(roll) > 0.3)
  ) {
    flags.push("sideFace");
  }
  if (faceCount > 1) flags.push("multiFace");
  // blurScore 無法可靠量測時為 null，不觸發模糊提示。
  if (blurScore != null && blurScore < 0.4) flags.push("blurry");
  if (topPrimaryScore != null && topPrimaryScore < WEAK_EXPRESSION_MAX && decisionKey !== "neutral") {
    flags.push("weakExpression");
  }
  if (decisionKey === "uncertain") flags.push("uncertain");
  if (landmarkIntegrity?.incomplete) flags.push("landmarkIncomplete");
  if (landmarkIntegrity?.possibleOcclusion) flags.push("possibleOcclusion");
  return flags;
}

function evaluateCalibrationQuality({ qualityScore, qualityFlags = [], faceCount = 0, speaking = false } = {}) {
  const blocked = ["sideFace", "dark", "backlit", "blurry", "tooFar", "multiFace", "landmarkIncomplete", "possibleOcclusion"];
  const reasons = blocked.filter((flag) => qualityFlags.includes(flag));
  if (faceCount !== 1) reasons.push("faceCount");
  if (!(Number(qualityScore) >= 0.7)) reasons.push("qualityScore");
  if (speaking) reasons.push("speaking");
  return { accepted: reasons.length === 0, reasons: [...new Set(reasons)] };
}

const CAPTURE_PHASES = Object.freeze({
  warming: "warming",
  calibrating: "calibrating",
  recovering: "recovering",
  tracking: "tracking",
});

function resolveCapturePhase({ now = 0, warmupEndsAt = 0, calibratingNeutral = false, recoveringCamera = false, reacquirePhase = REACQUIRE_STATES.stable } = {}) {
  if (recoveringCamera || reacquirePhase !== REACQUIRE_STATES.stable) return CAPTURE_PHASES.recovering;
  if (now < warmupEndsAt) return CAPTURE_PHASES.warming;
  if (calibratingNeutral) return CAPTURE_PHASES.calibrating;
  return CAPTURE_PHASES.tracking;
}

function createBaselineCalibrationSession({ mode = "manual", requiredMs = BASELINE_REQUIRED_MS } = {}) {
  return { mode, requiredMs, acceptedSince: null, samples: [], blendshapeSamples: [], resetCount: 0 };
}

function advanceBaselineCalibration(session, { now = 0, qualityAccepted = false, signals = null, blendshapes = null } = {}) {
  const next = {
    ...session,
    samples: Array.isArray(session?.samples) ? [...session.samples] : [],
    blendshapeSamples: Array.isArray(session?.blendshapeSamples) ? [...session.blendshapeSamples] : [],
  };
  if (!qualityAccepted) {
    const hadProgress = next.acceptedSince != null || next.samples.length > 0;
    next.acceptedSince = null;
    next.samples = [];
    next.blendshapeSamples = [];
    if (hadProgress) next.resetCount = Number(next.resetCount || 0) + 1;
    return { session: next, accepted: false, reset: hadProgress, complete: false };
  }
  if (next.acceptedSince == null) next.acceptedSince = now;
  if (signals && typeof signals === "object") next.samples.push({ ...signals });
  if (blendshapes && typeof blendshapes === "object") next.blendshapeSamples.push(normalizeBlendshapeMap(blendshapes));
  const complete = now - next.acceptedSince >= Number(next.requiredMs || BASELINE_REQUIRED_MS) && next.samples.length >= 5;
  return { session: next, accepted: true, reset: false, complete };
}

function advanceCalibrationMouthHistory(
  history,
  { blendshapes = null, now = 0, qualityAccepted = false, windowMs = TEMPORAL_WINDOW_MS } = {}
) {
  const next = Array.isArray(history)
    ? history.map((entry) => ({ atMs: Number(entry?.atMs), value: { ...(entry?.value || {}) } }))
    : [];
  pruneTemporalHistory(next, now, windowMs);
  if (qualityAccepted && blendshapes && typeof blendshapes === "object") {
    pushBlendshapeHistory(next, blendshapes, now, windowMs);
  }
  return {
    history: next,
    mouthOnly: computeMouthOnlyActivation(next, now, windowMs),
  };
}

const QUALITY_FLAG_LABELS = {
  dark: "光線不足",
  tooFar: "臉太小",
  far: "距離稍遠",
  sideFace: "側臉",
  multiFace: "多人入鏡",
  blurry: "畫面模糊",
  backlit: "背光",
  landmarkIncomplete: "臉部特徵不完整",
  possibleOcclusion: "可能有遮擋",
  weakExpression: "表情不明顯",
  uncertain: "不確定",
};

// 建議動作：依旗標優先序給一句可執行的提示（顯示在相機提示泡泡）。
function suggestAction(flags) {
  const f = new Set(flags || []);
  if (f.has("tooFar")) return "請靠近一點";
  if (f.has("sideFace")) return "請面向鏡頭";
  if (f.has("backlit")) return "請避免背光";
  if (f.has("dark")) return "請增加光線";
  if (f.has("multiFace")) return "請避免多人入鏡";
  if (f.has("blurry")) return "請保持手機穩定";
  if (f.has("landmarkIncomplete") || f.has("possibleOcclusion")) return "請移除臉部遮擋";
  if (f.has("weakExpression")) return "表情不明顯，請重測";
  return "";
}

// ---- v16-6-13 PWA 更新提示（純函式，便於測試） ----
// 只有「已有舊版在控制頁面」且新 SW 已安裝/啟用時才提示；首次安裝不提示。
function shouldPromptUpdate(hasController, workerState) {
  return Boolean(hasController) && (workerState === "installed" || workerState === "activated");
}

// 防無限 reload：本瀏覽階段已因更新重載過一次 → 不再允許自動/再次 reload。
function canReloadForUpdate(alreadyReloaded) {
  return !alreadyReloaded;
}

// ---- v16-6-13 實機驗收勾選表報告（純函式） ----
function buildChecklistReport(items, input = {}) {
  const list = (Array.isArray(items) ? items : []).map((item) => ({
    key: item.key,
    label: item.label,
    checked: Boolean(item.checked),
  }));
  return {
    app: "emotion-mvp-checklist",
    version: input.version || "",
    generatedAt: new Date(input.now || Date.now()).toISOString(),
    userAgent: input.userAgent || "",
    items: list,
    checkedCount: list.filter((i) => i.checked).length,
    totalCount: list.length,
    allPassed: list.length > 0 && list.every((i) => i.checked),
  };
}

// ---- v16-6-13 版本與快取狀態報告（純函式） ----
function buildMaintenanceReport(input = {}) {
  return {
    app: "emotion-mvp-maintenance",
    version: input.version || "",
    cacheName: input.cacheName || "",
    generatedAt: new Date(input.now || Date.now()).toISOString(),
    cacheKeys: Array.isArray(input.cacheKeys) ? input.cacheKeys : [],
    offlineMissing: Array.isArray(input.offlineMissing) ? input.offlineMissing : [],
    serviceWorker: input.swState || "unknown",
    online: Boolean(input.online),
  };
}

// ---- v16-6-13 本機測試紀錄（純函式；只存文字與分數，絕不含影像欄位） ----
function buildTestLogEntry(input = {}) {
  const d = input.detection || {};
  return {
    timestamp: new Date(input.now || Date.now()).toISOString(),
    version: input.version || "",
    userAgent: input.userAgent || "",
    delegate: input.delegate || "unknown",
    cameraMode: input.cameraMode || "",
    faceCount: Number.isFinite(d.faceCount) ? d.faceCount : null,
    selectedFaceIndex: Number.isFinite(d.selectedFaceIndex) ? d.selectedFaceIndex : null,
    finalEmotion: d.finalEmotion || "",
    finalConfidence: Number.isFinite(d.finalConfidence) ? d.finalConfidence : null,
    qualityFlags: Array.isArray(d.qualityFlags) ? [...d.qualityFlags] : [],
    reasonForUncertain: d.reasonForUncertain || "",
    humanLabel: input.humanLabel || "",
  };
}

function testLogToCsv(entries) {
  const headers = [
    "timestamp",
    "version",
    "userAgent",
    "delegate",
    "cameraMode",
    "faceCount",
    "selectedFaceIndex",
    "finalEmotion",
    "finalConfidence",
    "qualityFlags",
    "reasonForUncertain",
    "humanLabel",
  ];
  const rows = (Array.isArray(entries) ? entries : []).map((e) => [
    e.timestamp,
    e.version,
    e.userAgent,
    e.delegate,
    e.cameraMode,
    e.faceCount ?? "",
    e.selectedFaceIndex ?? "",
    e.finalEmotion,
    e.finalConfidence ?? "",
    (e.qualityFlags || []).join("|"),
    e.reasonForUncertain,
    e.humanLabel,
  ]);
  return [headers, ...rows].map((row) => row.map(csvEscape).join(",")).join("\r\n");
}

function noteCadence(now) {
  if (perf.lastCadenceAt > 0) {
    perf.fpsEma = computeCadenceEma(perf.fpsEma, now - perf.lastCadenceAt);
  }
  perf.lastCadenceAt = now;
}

function notePerf(inferenceMs) {
  perf.latencies.push(inferenceMs);
  if (perf.latencies.length > 120) perf.latencies.shift();
  perf.inferEma = perf.inferEma > 0 ? perf.inferEma * 0.7 + inferenceMs * 0.3 : inferenceMs;
  if (perf.inferEma > 230) {
    perf.intervalMs = Math.min(700, perf.intervalMs + 60);
    setDebug(
      `效能不足，拉長偵測間隔至 ${perf.intervalMs}ms`,
      `inferEma=${Math.round(perf.inferEma)}ms`
    );
  } else if (perf.inferEma < 70 && perf.intervalMs > perf.baseInterval) {
    perf.intervalMs = Math.max(perf.baseInterval, perf.intervalMs - 30);
  }
}

// 本機封裝的 MediaPipe runtime，包含 FilesetResolver 會選用的 SIMD 與 non-SIMD 變體。
const MODEL_ASSETS = [
  VISION_MODULE_URL,
  FACE_MODEL_URL,
  `${VISION_WASM_BASE}/vision_wasm_internal.js`,
  `${VISION_WASM_BASE}/vision_wasm_internal.wasm`,
  `${VISION_WASM_BASE}/vision_wasm_nosimd_internal.js`,
  `${VISION_WASM_BASE}/vision_wasm_nosimd_internal.wasm`,
];

// 離線啟動必須確認完整本機 runtime 都已快取，讓瀏覽器可依 SIMD 能力選擇 loader。
const OFFLINE_REQUIRED_ASSETS = MODEL_ASSETS;

// 實機驗收：離線就緒檢查會確認 App 外殼也都進了快取（與 sw.js 的 APP_SHELL 對應）。
const APP_SHELL_ASSETS = [
  "./index.html",
  "./styles.css",
  "./app.js",
  "./manifest.webmanifest",
];

const RAW_EMOTIONS = [
  { key: "happy", label: "喜", csvLabel: "happy" },
  { key: "angry", label: "怒", csvLabel: "angry" },
  { key: "sad", label: "哀", csvLabel: "sad" },
  { key: "surprised", label: "驚訝參考", csvLabel: "surprised" },
  { key: "neutral", label: "中性", csvLabel: "neutral" },
];

const PRIMARY_EMOTIONS = [
  { key: "happy", label: "喜" },
  { key: "angry", label: "怒" },
  { key: "sad", label: "哀" },
  { key: "fun", label: "樂" },
];

const VALIDATION_EMOTIONS = [
  { key: "happy", label: "喜" },
  { key: "angry", label: "怒" },
  { key: "sad", label: "哀" },
  { key: "fun", label: "樂" },
  { key: "neutral", label: "中性" },
];

const INTERNAL_LABELS = {
  neutral: "中性",
  uncertain: "不確定",
  no_face: "未偵測",
  pending: "判斷中",
};

const state = {
  modelReady: false,
  running: false,
  stream: null,
  pendingCameraStream: null,
  cameraRequestId: 0,
  animationId: 0,
  lastDetectionAt: 0,
  lastVideoTs: 0,
  facingMode: "user",
  selectedDeviceId: "",
  cameraStarting: false,
  recoveringCamera: false,
  intentionalStop: false,
  switchingDelegate: false,
  pausedForHidden: false,
  recoveryAttempts: 0,
  installPromptEvent: null,
  lastOfflineMissing: [],
  smoothedRawScores: zeroRawScores(),
  primaryPercentages: zeroPrimaryScores(),
  currentDecision: null,
  emotionStabilizer: createEmotionStabilityState(),
  pendingDecisionKey: "",
  pendingDecisionCount: 0,
  lastDecisionSwitchAt: 0,
  latestSnapshot: null,
  validationEnabled: false,
  validationSamples: [],
  sensitivity: 3,
  neutralBaseline: null,
  neutralBlendshapeBaseline: null,
  calibratingNeutral: false,
  warmupEndsAt: 0,
  calibrationSession: null,
  calibrationSamples: [],
  calibrationBlendshapeSamples: [],
  calibrationMouthHistory: [],
  calibrationEndsAt: 0,
  burstCapturing: false,
  burstCount: 0,
  burstStartedAt: 0,
  missCount: 0, // 連續漏偵測次數（偶發漏臉不立即歸零）
  lastFaceAt: 0, // 上次成功偵測到臉的時間戳
  // ---- v16-6-11 相容性 / watchdog / 診斷 ----
  preflight: null, // device preflight 結果
  videoZeroSince: 0, // videoWidth/Height 為 0 的起始時間戳
  inferErrorCount: 0, // 連續推論 throw 次數
  lastDetectOkAt: 0, // 上次 detectForVideo 成功完成的時間戳
  rebuildingLandmarker: false,
  lastRebuildAt: 0,
  modelBroken: false, // CPU 重建也失敗 → 顯示「模型初始化失敗」，停止重試
  cameraModeLabel: "", // 成功啟動的相機候選標籤
  requestedConstraints: null, // 成功候選的要求條件
  trackSettings: null, // 實際 video track settings
  fallbackHistory: [], // 降級事件歷史（診斷面板 / 匯出用，上限 50）
  lastError: null, // { t, message }
  lastQualityGate: null, // 最近一次的 quality gate 分數（診斷用）
  lastLoopAt: 0, // 偵測迴圈上次執行時間（判斷迴圈曾暫停，重置靜默 watchdog 基準）
  emotionHistory: [], // 最近 400ms、帶 timestamp 的主要情緒分數
  blendshapeHistory: [], // 最近 400ms、帶 timestamp 的 blendshape
  mouthOnlyActivation: 0,
  mouthOnlyActive: false,
  lastScoreSmoothingAt: null,
  lastStableDisplayDecision: null, // 低信心幀維持上一個穩定顯示結果
  lastUiUpdateAt: -Infinity, // UI 最多每秒更新 4 次，推論迴圈仍即時執行
  lastDetectionDiag: null, // v16-6-12 每幀診斷（finalConfidence / margin / flags…，匯出診斷 JSON 用）
  testLog: [], // v16-6-13 本機測試紀錄（只存文字與分數，不存照片/影片；localStorage 持久化）
  reacquireStabilizer: createReacquireStabilizer(),
  reacquireHeldSnapshot: null,
  sessionDiagnostics: createSessionDiagnostics(Date.now()),
};

// 降級事件記錄（診斷面板與匯出診斷 JSON 用）。
function noteFallback(event) {
  state.fallbackHistory.push({ t: new Date().toISOString(), event: String(event) });
  if (state.fallbackHistory.length > 50) state.fallbackHistory.shift();
}

function noteLastError(context, error) {
  const msg = `${context}: ${String(error?.message || error || "")}`.slice(0, 300);
  state.lastError = { t: new Date().toISOString(), message: msg };
}

// 連拍蒐集的安全上限：避免使用者忘了停而無限累積。
const BURST_MAX_SAMPLES = 300;
const BURST_MAX_MS = 20000;

const $ = (selector) => document.querySelector(selector);

const video = $("#video");
const rawVideo = $("#rawVideo");
const overlay = $("#overlay");
const ctx = overlay.getContext("2d");
const cameraFrame = $(".camera-frame");
const rawCameraPanel = $(".raw-camera-panel");
const hintText = $("#hintText");
const emotionLabel = $("#emotionLabel");
const confidenceLabel = $("#confidenceLabel");
const confidenceLevelLabel = $("#confidenceLevelLabel");
const auxiliaryLabel = $("#auxiliaryLabel");
const qualityLabel = $("#qualityLabel");
const statusText = $("#statusText");
const debugText = $("#debugText");
const startButton = $("#startButton");
const stopButton = $("#stopButton");
const cameraSelect = $("#cameraSelect");
const cameraDeviceSelect = $("#cameraDeviceSelect");
const validationToggle = $("#validationToggle");
const expectedEmotionSelect = $("#expectedEmotionSelect");
const recordSampleButton = $("#recordSampleButton");
const burstButton = $("#burstButton");
const exportCsvButton = $("#exportCsvButton");
const clearSamplesButton = $("#clearSamplesButton");
const generateReportButton = $("#generateReportButton");
const validationStatus = $("#validationStatus");
const accuracyReportText = $("#accuracyReportText");
const sensitivityRange = $("#sensitivityRange");
const sensitivityValue = $("#sensitivityValue");
const calibrateNeutralButton = $("#calibrateNeutralButton");
const clearCalibrationButton = $("#clearCalibrationButton");
const calibrationStatus = $("#calibrationStatus");

// ---- 實機驗收面板（v16-6） ----
const accOffline = $("#accOffline");
const accStandalone = $("#accStandalone");
const accStandaloneHint = $("#accStandaloneHint");
const accDelegate = $("#accDelegate");
const accResolution = $("#accResolution");
const accFallback = $("#accFallback");
const accInfer = $("#accInfer");
const accFps = $("#accFps");
const accNetwork = $("#accNetwork");
const installButton = $("#installButton");
const recheckAcceptanceButton = $("#recheckAcceptanceButton");
const exportAcceptanceButton = $("#exportAcceptanceButton");
const acceptanceStatus = $("#acceptanceStatus");
const detectBeat = $("#detectBeat"); // 偵測流水燈

// ---- 診斷資訊面板（v16-6-11） ----
const diagVersion = $("#diagVersion");
const diagDelegate = $("#diagDelegate");
const diagCameraMode = $("#diagCameraMode");
const diagLatency = $("#diagLatency");
const diagFps = $("#diagFps");
const diagCache = $("#diagCache");
const diagRequested = $("#diagRequested");
const diagActual = $("#diagActual");
const diagLastError = $("#diagLastError");
const diagFallbacks = $("#diagFallbacks");
const exportDiagnosticsButton = $("#exportDiagnosticsButton");
const exportTransitionCsvButton = $("#exportTransitionCsvButton");

// ---- v16-6-13 更新提示 / 維護工具 / 驗收勾選表 / 測試紀錄 ----
const updateBanner = $("#updateBanner");
const updateNowButton = $("#updateNowButton");
const updateLaterButton = $("#updateLaterButton");
const exportMaintenanceButton = $("#exportMaintenanceButton");
const reinitCameraButton = $("#reinitCameraButton");
const reinitModelButton = $("#reinitModelButton");
const clearCacheButton = $("#clearCacheButton");
const maintenanceStatus = $("#maintenanceStatus");
const checklistItemsBox = $("#checklistItems");
const exportChecklistButton = $("#exportChecklistButton");
const checklistStatus = $("#checklistStatus");
const humanLabelButtonsBox = $("#humanLabelButtons");
const exportTestLogJsonButton = $("#exportTestLogJsonButton");
const exportTestLogCsvButton = $("#exportTestLogCsvButton");
const clearTestLogButton = $("#clearTestLogButton");
const testLogStatus = $("#testLogStatus");

startButton.addEventListener("click", startApp);
stopButton.addEventListener("click", stopApp);
cameraSelect.addEventListener("change", switchCamera);
cameraDeviceSelect.addEventListener("change", switchCameraDevice);
validationToggle.addEventListener("change", toggleValidationMode);
recordSampleButton.addEventListener("click", recordValidationSample);
burstButton.addEventListener("click", toggleBurstCapture);
exportCsvButton.addEventListener("click", exportValidationCsv);
clearSamplesButton.addEventListener("click", clearValidationSamples);
generateReportButton.addEventListener("click", updateAccuracyReport);
sensitivityRange.addEventListener("input", onSensitivityChange);
calibrateNeutralButton.addEventListener("click", startNeutralCalibration);
clearCalibrationButton.addEventListener("click", clearNeutralCalibration);
recheckAcceptanceButton.addEventListener("click", () => refreshAcceptancePanel());
exportAcceptanceButton.addEventListener("click", exportAcceptanceReport);
installButton.addEventListener("click", promptInstall);
window.addEventListener("beforeinstallprompt", (event) => {
  // Android Chrome：攔截瀏覽器原生安裝提示，改用面板上的「安裝到主畫面」按鈕。
  event.preventDefault();
  state.installPromptEvent = event;
  installButton.hidden = false;
  updateStandaloneStatus();
});
window.addEventListener("appinstalled", () => {
  state.installPromptEvent = null;
  installButton.hidden = true;
  updateStandaloneStatus();
  acceptanceStatus.textContent = "已加入主畫面。請從主畫面圖示開啟以 App 模式驗收。";
});
window.addEventListener("resize", resizeOverlay);
window.addEventListener("beforeunload", () => stopCameraOnly({ intentional: true }));
window.addEventListener("online", () => {
  updateIdleNetworkStatus();
  refreshAcceptancePanel();
});
window.addEventListener("offline", () => {
  updateIdleNetworkStatus();
  refreshAcceptancePanel();
});
document.addEventListener("visibilitychange", handleVisibilityChange);
video.addEventListener("loadedmetadata", () => {
  resizeOverlay();
  setDebug("相機已啟動", getVideoDebug());
});
video.addEventListener("playing", () => {
  setDebug("video.play() 成功", getVideoDebug());
});
video.addEventListener("pause", () => {
  if (!state.running) return;
  setDebug("video 暫停，嘗試恢復播放", getVideoDebug());
  video.play().catch(() => {
    setDebug("video 恢復播放失敗", getVideoDebug());
  });
});
video.addEventListener("ended", () => {
  if (!state.running || state.intentionalStop) return;
  recoverCamera("video ended");
});
rawVideo.addEventListener("loadedmetadata", () => {
  setDebug("原始相機畫面已取得尺寸", getVideoDebug());
});
rawVideo.addEventListener("playing", () => {
  setDebug("原始相機畫面播放中", getVideoDebug());
});

registerServiceWorker();
setCameraModeClass();
updateIdleNetworkStatus();
enumerateCameras();
updateValidationControls();
loadTuningPrefs();
setNoFaceState("請按「開始辨識」。");
// 驗收面板屬週邊功能：用 try/catch 隔離，確保它永遠不會拖垮核心偵測流程。
try {
  initAcceptancePanel();
} catch (error) {
  console.warn("實機驗收面板初始化失敗（不影響辨識）：", error);
}
// v16-6-11 device preflight 與診斷面板：同樣週邊功能，try/catch 隔離不拖垮核心。
try {
  state.preflight = runDevicePreflight();
  if (!state.preflight.secureContext) {
    statusText.textContent = "此頁面未以 HTTPS 開啟，相機將無法使用。請改用 https:// 網址。";
  } else if (!state.preflight.hasGetUserMedia) {
    statusText.textContent = "此瀏覽器不支援相機（getUserMedia）。請改用 Safari / Chrome 最新版。";
  }
  initDiagnosticsPanel();
} catch (error) {
  console.warn("診斷面板初始化失敗（不影響辨識）：", error);
}
// v16-6-13 更新提示 / 維護工具 / 驗收勾選表 / 測試紀錄：週邊功能，try/catch 隔離不拖垮核心。
try {
  initUpdateBanner();
  initMaintenanceTools();
  initChecklistPanel();
  initTestLog();
} catch (error) {
  console.warn("維護/驗收工具初始化失敗（不影響辨識）：", error);
}

// ---- v16-6-11 device preflight：環境能力檢查（純讀取，不觸發權限對話框） ----
function runDevicePreflight() {
  const p = {};
  try {
    const host = String(location.hostname || "");
    p.secureContext =
      (typeof isSecureContext !== "undefined" && isSecureContext) ||
      String(location.protocol || "") === "https:" ||
      /^(localhost|127\.|\[::1\])/.test(host);
  } catch {
    p.secureContext = false;
  }
  p.hasGetUserMedia = Boolean(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  try {
    p.supportedConstraints = navigator.mediaDevices?.getSupportedConstraints
      ? navigator.mediaDevices.getSupportedConstraints()
      : null;
  } catch {
    p.supportedConstraints = null;
  }
  p.facingModeSupported = Boolean(p.supportedConstraints && p.supportedConstraints.facingMode);
  try {
    const canvas = document.createElement("canvas");
    p.webglAvailable = Boolean(canvas.getContext("webgl2") || canvas.getContext("webgl"));
  } catch {
    p.webglAvailable = false;
  }
  p.userAgent = navigator.userAgent || "";
  p.platform = navigator.platform || "";
  p.deviceMemory = navigator.deviceMemory ?? null;
  p.hardwareConcurrency = navigator.hardwareConcurrency ?? null;
  return p;
}

async function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;

  try {
    const registration = await navigator.serviceWorker.register("sw.js");
    await navigator.serviceWorker.ready;
    registration.update().catch(() => {});
    // v16-6-13 版本檢查：偵測到新 SW（新 cache version）安裝完成 → 顯示更新提示。
    try {
      watchServiceWorkerUpdates(registration);
    } catch {}
  } catch {
    statusText.textContent = "此瀏覽器無法啟用離線快取；仍可在線上測試。";
  }
}

// ---- v16-6-13 PWA 版本更新提示 ----
function watchServiceWorkerUpdates(registration) {
  // 頁面載入時已有「等待中」的新版（上次沒更新）→ 直接提示。
  if (registration.waiting && navigator.serviceWorker.controller) showUpdateBanner();
  registration.addEventListener("updatefound", () => {
    const newWorker = registration.installing;
    if (!newWorker) return;
    newWorker.addEventListener("statechange", () => {
      if (shouldPromptUpdate(Boolean(navigator.serviceWorker.controller), newWorker.state)) {
        showUpdateBanner();
      }
    });
  });
}

function showUpdateBanner() {
  updateBanner.hidden = false;
}

function hideUpdateBanner() {
  updateBanner.hidden = true;
}

function hasUpdateReloaded() {
  try {
    return sessionStorage.getItem(UPDATE_RELOAD_FLAG) === "1";
  } catch {
    return false;
  }
}

function onUpdateNow() {
  // 防無限 reload：只在使用者按下時重載，且本瀏覽階段最多一次。
  if (!canReloadForUpdate(hasUpdateReloaded())) {
    hideUpdateBanner();
    return;
  }
  try {
    sessionStorage.setItem(UPDATE_RELOAD_FLAG, "1");
  } catch {}
  hideUpdateBanner();
  window.location.reload();
}

function initUpdateBanner() {
  updateNowButton.addEventListener("click", onUpdateNow);
  updateLaterButton.addEventListener("click", hideUpdateBanner);
}

async function startApp() {
  setBusy(true);
  let cameraStarted = false;
  state.sessionDiagnostics = createSessionDiagnostics(Date.now());

  try {
    ensureSecureCameraContext();
    await startCamera();
    cameraStarted = true;
    state.running = true;
    startButton.disabled = true;
    stopButton.disabled = false;
    cameraSelect.disabled = false;
    cameraDeviceSelect.disabled = false;
    hintText.textContent = "相機已啟動";
    statusText.textContent = "相機已啟動，正在載入模型。";
    setDebug("相機與原始畫面已顯示", getVideoDebug());

    try {
      await loadModels();
    } catch (modelError) {
      emotionLabel.textContent = "模型未載入";
      confidenceLabel.textContent = "--";
      confidenceLevelLabel.textContent = "模型狀態";
      auxiliaryLabel.textContent = "無";
      qualityLabel.textContent = "相機可用";
      hintText.textContent = "相機已啟動";
      statusText.textContent =
        "模型載入失敗，請重新整理並確認本機離線封裝包含完整 MediaPipe runtime。";
      setDebug("模型載入失敗", `${getVideoDebug()}, error=${modelError?.name || modelError}`);
      return;
    }

    hintText.textContent = "請看向鏡頭";
    statusText.textContent = "偵測中。需要連續穩定 5 次才會切換情緒。";
    setDebug("偵測迴圈啟動", getVideoDebug());
    detectLoop(performance.now());
  } catch (error) {
    if (!cameraStarted) {
      stopApp({ keepStatus: true });
    }
    showError(error);
  } finally {
    setBusy(false);
  }
}

function ensureSecureCameraContext() {
  if (!window.isSecureContext) {
    throw new Error("INSECURE_CAMERA_CONTEXT");
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error("UNSUPPORTED_BROWSER");
  }
}

let faceLandmarker = null;

async function loadModels() {
  if (state.modelReady) return;

  showModelLoading();

  const vision = await waitForVisionModule();
  if (!vision) {
    throw new Error("MODEL_SCRIPT_NOT_READY");
  }

  // iOS Safari 上 GPU(WebGL) 偶有不穩，先試 GPU，失敗自動退回 CPU。
  try {
    faceLandmarker = await createFaceLandmarker(vision, "GPU");
    perf.delegate = "GPU";
  } catch (gpuError) {
    setDebug("GPU 初始化失敗，改用 CPU", String(gpuError?.message || gpuError));
    try {
      faceLandmarker = await createFaceLandmarker(vision, "CPU");
      perf.delegate = "CPU";
      perf.intervalMs = Math.max(perf.intervalMs, 320);
    } catch (cpuError) {
      throw cpuError;
    }
  }

  state.modelReady = true;
  setDebug(`模型已載入（${perf.delegate}）`, getVideoDebug());
  updatePerfReadout();
  await cacheModelAssets();
  refreshOfflineReadiness();
}

// 等待 index.html 內的 module script 載入 MediaPipe 並掛上 window.MPVision。
function waitForVisionModule(timeoutMs = 15000) {
  return new Promise((resolve) => {
    if (window.MPVision) return resolve(window.MPVision);
    let done = false;
    const finish = (value) => {
      if (!done) {
        done = true;
        resolve(value);
      }
    };
    window.addEventListener("mpvision-ready", () => finish(window.MPVision || null), { once: true });
    window.addEventListener("mpvision-error", () => finish(null), { once: true });
    const started = performance.now();
    const poll = () => {
      if (window.MPVision) return finish(window.MPVision);
      if (performance.now() - started > timeoutMs) return finish(window.MPVision || null);
      setTimeout(poll, 150);
    };
    poll();
  });
}

async function createFaceLandmarker(vision, delegate) {
  const { FaceLandmarker, FilesetResolver } = vision;
  const filesetResolver = await FilesetResolver.forVisionTasks(VISION_WASM_BASE);
  return FaceLandmarker.createFromOptions(filesetResolver, {
    baseOptions: { modelAssetPath: FACE_MODEL_URL, delegate },
    outputFaceBlendshapes: true,
    runningMode: "VIDEO",
    numFaces: 2, // 至少偵測 2 張臉，讓「多人入鏡」品質提示真的有效（情緒判斷仍只取 faces[0]）
    // 保守下調偵測/追蹤門檻（預設約 0.5 → 0.3），讓較遠、較小的人臉更容易被偵測到；
    // 不再更低以避免把雜訊誤判成人臉。
    minFaceDetectionConfidence: 0.3,
    minFacePresenceConfidence: 0.3,
    minTrackingConfidence: 0.3,
  });
}

// 小臉裁切重分析用的 IMAGE 模式 landmarker：延遲、非阻塞建立，失敗則永久降級（維持整張偵測）。
// 與主 VIDEO landmarker 分開，避免破壞 VIDEO 模式的追蹤連續性；模型已快取，不影響離線。
function ensureImageLandmarkerAsync() {
  if (imageLandmarkerState !== "idle") return;
  imageLandmarkerState = "building";
  (async () => {
    try {
      const vision = window.MPVision;
      if (!vision) {
        imageLandmarkerState = "idle"; // 模組還沒就緒，下次再試
        return;
      }
      const { FaceLandmarker, FilesetResolver } = vision;
      const filesetResolver = await FilesetResolver.forVisionTasks(VISION_WASM_BASE);
      faceLandmarkerImage = await FaceLandmarker.createFromOptions(filesetResolver, {
        baseOptions: { modelAssetPath: FACE_MODEL_URL, delegate: perf.delegate },
        outputFaceBlendshapes: true,
        runningMode: "IMAGE",
        numFaces: 1,
        minFaceDetectionConfidence: 0.3,
        minFacePresenceConfidence: 0.3,
      });
      imageLandmarkerState = "ready";
      setDebug("小臉裁切分析器已就緒", `delegate=${perf.delegate}`);
    } catch (error) {
      imageLandmarkerState = "failed";
      faceLandmarkerImage = null;
      setDebug("小臉裁切分析器建立失敗（維持整張偵測）", String(error?.name || error));
      noteFallback("第二分析器建立失敗→單一分析器（整張偵測）");
      noteLastError("第二分析器建立失敗", error);
    }
  })();
}

// 從原始畫面裁切臉部區域（外擴 padding）放大到固定尺寸，用 IMAGE landmarker 取得較高解析度的
// blendshape。回傳名稱→分數查表；任何失敗都回 null，由呼叫端安全降級為整張偵測的結果。
function cropDetectBlendshapes(box, vw, vh) {
  if (imageLandmarkerState !== "ready" || !faceLandmarkerImage) return null;
  try {
    const pad = 0.4; // 外擴 40%，保留下巴/額頭等邊緣，避免裁切過緊
    let cx = box.x - box.width * pad;
    let cy = box.y - box.height * pad;
    let cw = box.width * (1 + 2 * pad);
    let ch = box.height * (1 + 2 * pad);
    cx = Math.max(0, cx);
    cy = Math.max(0, cy);
    cw = Math.min(vw - cx, cw);
    ch = Math.min(vh - cy, ch);
    if (cw < 8 || ch < 8) return null;

    const SIZE = 256; // 放大到 256×256，讓小臉有足夠解析度給 blendshape
    if (!cropCanvas) {
      cropCanvas = document.createElement("canvas");
      cropCanvas.width = SIZE;
      cropCanvas.height = SIZE;
      cropCtx = cropCanvas.getContext("2d", { willReadFrequently: true });
    }
    if (!cropCtx) return null;
    cropCtx.clearRect(0, 0, SIZE, SIZE);
    cropCtx.drawImage(video, cx, cy, cw, ch, 0, 0, SIZE, SIZE);
    const res = faceLandmarkerImage.detect(cropCanvas);
    const cats = res?.faceBlendshapes?.[0]?.categories;
    if (cats && cats.length) return blendshapeMap(cats);
    return null;
  } catch {
    return null;
  }
}

// GPU 推論在執行期出錯時，改用 CPU delegate 重建 landmarker。
async function switchToCpuDelegate(reason = "") {
  if (perf.delegate === "CPU" || state.switchingDelegate) return;
  state.switchingDelegate = true;
  try {
    const vision = window.MPVision;
    if (vision) {
      const next = await createFaceLandmarker(vision, "CPU");
      try {
        faceLandmarker?.close?.();
      } catch {}
      faceLandmarker = next;
      perf.delegate = "CPU";
      perf.intervalMs = Math.max(perf.intervalMs, 320);
      perf.inferEma = 0;
      // 小臉裁切分析器也是用舊（GPU）delegate 建的，一併重置，下次需要時以 CPU 重建。
      try {
        faceLandmarkerImage?.close?.();
      } catch {}
      faceLandmarkerImage = null;
      imageLandmarkerState = "idle";
      statusText.textContent =
        "圖形加速不穩，已切換為相容模式（CPU），速度稍慢但較穩定。";
      setDebug("GPU 執行期失敗，已切換 CPU delegate", reason);
      noteFallback(`GPU→CPU 相容模式（${String(reason).slice(0, 80)}）`);
    }
  } catch (error) {
    setDebug("切換 CPU delegate 失敗", String(error?.name || error));
  } finally {
    state.switchingDelegate = false;
  }
}

function showModelLoading() {
  emotionLabel.textContent = "模型載入中";
  confidenceLabel.textContent = "--";
  confidenceLevelLabel.textContent = "載入中";
  auxiliaryLabel.textContent = "無";
  qualityLabel.textContent = "等待模型";
  hintText.textContent = "模型載入中";
  statusText.textContent = "正在從本機離線封裝載入模型；Service Worker 會快取完整 runtime。";
}

async function cacheModelAssets() {
  if (!("caches" in window)) return;
  try {
    const cache = await caches.open(CACHE_NAME);
    // 1) 先批次確認本機模型、module 與兩組 wasm runtime 都已進快取。
    await Promise.allSettled(MODEL_ASSETS.map((asset) => cache.add(asset)));
    // 2) 再逐項確認「離線啟動必需」資源（模型 + App 外殼）確實在快取裡；缺的就明確重抓補上。
    //    這樣即使 SW 安裝時序未完成，離線就緒也不會一直卡在「尚未就緒」。
    const required = [...OFFLINE_REQUIRED_ASSETS, ...APP_SHELL_ASSETS];
    await Promise.allSettled(
      required.map(async (asset) => {
        if (await cache.match(asset)) return;
        const res = await fetch(asset, { cache: "no-store" });
        if (res && (res.ok || res.type === "opaque")) await cache.put(asset, res.clone());
      })
    );
  } catch {
    statusText.textContent = "模型已載入；離線快取可能尚未完整，請重新整理一次。";
  }
}

async function startCamera() {
  if (state.cameraStarting) throw new Error("CAMERA_ALREADY_STARTING");
  state.cameraStarting = true;
  state.intentionalStop = false;
  const facingLabel = getFacingLabel();
  statusText.textContent = `正在開啟${facingLabel}。`;
  hintText.textContent = "等待相機授權";
  setCameraModeClass();

  try {
    setDebug("等待相機授權", "正在要求瀏覽器開啟鏡頭。");
    const requestId = state.cameraRequestId + 1;
    state.cameraRequestId = requestId;
    const stream = await getCameraStreamWithFallbacks(requestId);

    if (requestId !== state.cameraRequestId || state.intentionalStop) {
      stopStream(stream);
      throw new Error("CAMERA_START_CANCELLED");
    }

    state.stream = stream;
    state.pendingCameraStream = null;
    // 診斷：記錄實際 video track settings（width/height/frameRate/facingMode/deviceId）。
    try {
      const track = state.stream.getVideoTracks?.()[0];
      state.trackSettings = track?.getSettings ? track.getSettings() : null;
    } catch {
      state.trackSettings = null;
    }
    try {
      updateDiagnosticsPanel();
    } catch {}
    bindStreamEvents(state.stream);
    video.srcObject = state.stream;
    rawVideo.srcObject = null;
    video.muted = true;
    rawVideo.muted = true;
    video.autoplay = true;
    rawVideo.autoplay = true;
    video.playsInline = true;
    rawVideo.playsInline = true;
    video.setAttribute("playsinline", "");
    video.setAttribute("webkit-playsinline", "");
    video.setAttribute("autoplay", "");
    rawVideo.setAttribute("playsinline", "");
    rawVideo.setAttribute("webkit-playsinline", "");
    rawVideo.setAttribute("autoplay", "");
    await waitForVideoMetadata();
    await video.play();
    state.warmupEndsAt = performance.now() + CAMERA_WARMUP_MS;
    state.sessionDiagnostics = recordSessionEvent(state.sessionDiagnostics, {
      type: "capture",
      state: CAPTURE_PHASES.warming,
      now: Date.now(),
      details: { durationMs: CAMERA_WARMUP_MS },
    });
    rawVideo.srcObject = state.stream;
    rawVideo.play().catch((error) => {
      setDebug("原始畫面播放失敗", `${getVideoDebug()}, error=${error?.name || error}`);
    });
    resizeOverlay();
    state.recoveryAttempts = 0;
    setDebug("相機已啟動", getVideoDebug());
    await enumerateCameras();
  } finally {
    state.cameraStarting = false;
  }
}

async function switchCamera() {
  state.facingMode = cameraSelect.value;
  state.selectedDeviceId = "";
  cameraDeviceSelect.value = "";
  setCameraModeClass();

  if (!state.running) {
    hintText.textContent = `已選擇${getFacingLabel()}`;
    return;
  }

  cancelAnimationFrame(state.animationId);
  stopCameraOnly({ intentional: true });
  clearOverlay();
  resetDetectionState();
  setNoFaceState("切換鏡頭中。");

  try {
    await startCamera();
    hintText.textContent = "請看向鏡頭";
    statusText.textContent = "偵測中。";
    setDebug("已切換鏡頭", getVideoDebug());
    detectLoop(performance.now());
  } catch (error) {
    state.running = false;
    startButton.disabled = false;
    stopButton.disabled = true;
    showError(error);
  }
}

async function switchCameraDevice() {
  state.selectedDeviceId = cameraDeviceSelect.value;
  if (!state.running) return;

  cancelAnimationFrame(state.animationId);
  stopCameraOnly({ intentional: true });
  clearOverlay();
  resetDetectionState();
  setNoFaceState("切換攝影機中。");

  try {
    await startCamera();
    hintText.textContent = "請看向鏡頭";
    statusText.textContent = "偵測中。";
    setDebug("已切換攝影機", getVideoDebug());
    detectLoop(performance.now());
  } catch (error) {
    state.running = false;
    startButton.disabled = false;
    stopButton.disabled = true;
    showError(error);
  }
}

async function handleVisibilityChange() {
  if (document.hidden) {
    // 切到背景：停止偵測並關閉相機以省電降溫。
    if (state.running && !state.pausedForHidden) {
      state.pausedForHidden = true;
      cancelAnimationFrame(state.animationId);
      stopCameraOnly({ intentional: true });
      clearOverlay();
      resetDetectionState();
      emotionLabel.textContent = INTERNAL_LABELS.no_face;
      confidenceLabel.textContent = "--";
      confidenceLevelLabel.textContent = "--";
      auxiliaryLabel.textContent = "無";
      qualityLabel.textContent = "已暫停";
      hintText.textContent = "已暫停（背景）";
      statusText.textContent = "已暫停辨識以省電，返回前景後會自動恢復。";
      setDebug("頁面切到背景，暫停辨識", getVideoDebug());
    }
    return;
  }

  // 回到前景：若先前因背景暫停，且仍在執行狀態，就自動恢復。
  if (state.running && state.pausedForHidden) {
    state.pausedForHidden = false;
    state.intentionalStop = false;
    try {
      await startCamera();
      hintText.textContent = "請看向鏡頭";
      statusText.textContent = "偵測中。";
      setDebug("返回前景，恢復辨識", getVideoDebug());
      detectLoop(performance.now());
    } catch (error) {
      showError(error);
    }
  }
}

async function getCameraStreamWithFallbacks(requestId) {
  const candidates = buildCameraCandidates();
  let lastError = null;

  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    if (requestId !== state.cameraRequestId || state.intentionalStop) {
      throw new Error("CAMERA_START_CANCELLED");
    }

    try {
      setDebug(`嘗試相機設定：${candidate.label}`, JSON.stringify(candidate.constraints.video));
      state.pendingCameraStream = navigator.mediaDevices.getUserMedia(candidate.constraints);
      const stream = await withTimeout(
        state.pendingCameraStream,
        CAMERA_PERMISSION_TIMEOUT_MS,
        "CAMERA_PERMISSION_TIMEOUT"
      );
      // 診斷：記錄成功的候選（camera mode / requested constraints）；非首選即記一筆降級歷史。
      state.cameraModeLabel = candidate.label;
      state.requestedConstraints = candidate.constraints.video;
      if (i > 0) noteFallback(`相機降級：${candidate.label}`);
      return stream;
    } catch (error) {
      lastError = error;
      setDebug(`相機設定失敗：${candidate.label}`, `${error?.name || error}: ${error?.message || ""}`);
      state.pendingCameraStream = null;
    }
  }

  noteLastError("相機啟動失敗", lastError);
  throw lastError || new Error("CAMERA_START_FAILED");
}

function buildCameraCandidates(facing = state.facingMode, deviceId = state.selectedDeviceId) {
  // v16-6-11 階梯式 fallback：解析度/幀率逐級下降；facingMode 先 exact、失敗改 ideal；
  // 主要鏡頭整串失敗後退到反向鏡頭，最後保底 video:true。任何一級失敗都繼續下一級，
  // 全部失敗才由 showError 顯示明確訊息（不會黑畫面卡住）。
  const otherFacing = facing === "environment" ? "user" : "environment";
  const res = {
    hd30: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
    sd24: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 24 } },
    sd15: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 15 } },
    low15: { width: { ideal: 320 }, height: { ideal: 240 }, frameRate: { ideal: 15 } },
  };
  const candidates = [];

  if (deviceId) {
    candidates.push(
      {
        label: "指定攝影機 1280x720@30",
        constraints: { audio: false, video: { deviceId: { exact: deviceId }, ...res.hd30 } },
      },
      {
        label: "指定攝影機 640x480@15",
        constraints: { audio: false, video: { deviceId: { exact: deviceId }, ...res.sd15 } },
      }
    );
  }

  // 1) exact facingMode 階梯（1280x720@30 → 640x480@24 → 640x480@15 → 320x240@15）
  candidates.push(
    { label: `${getFacingLabel()}(exact) 1280x720@30`, constraints: { audio: false, video: { facingMode: { exact: facing }, ...res.hd30 } } },
    { label: `${getFacingLabel()}(exact) 640x480@24`, constraints: { audio: false, video: { facingMode: { exact: facing }, ...res.sd24 } } },
    { label: `${getFacingLabel()}(exact) 640x480@15`, constraints: { audio: false, video: { facingMode: { exact: facing }, ...res.sd15 } } },
    { label: `${getFacingLabel()}(exact) 320x240@15`, constraints: { audio: false, video: { facingMode: { exact: facing }, ...res.low15 } } },
    // 2) exact 失敗改 ideal（部分裝置/桌機不支援 exact facingMode）
    { label: `${getFacingLabel()}(ideal) 1280x720@30`, constraints: { audio: false, video: { facingMode: { ideal: facing }, ...res.hd30 } } },
    { label: `${getFacingLabel()}(ideal) 640x480@15`, constraints: { audio: false, video: { facingMode: { ideal: facing }, ...res.sd15 } } },
    { label: `${getFacingLabel()}(ideal) 320x240@15`, constraints: { audio: false, video: { facingMode: { ideal: facing }, ...res.low15 } } },
    // 3) 反向鏡頭保底（例如前鏡頭整串失敗 → 試後鏡頭 640x480@15）
    { label: `反向鏡頭(${otherFacing}) 640x480@15`, constraints: { audio: false, video: { facingMode: { ideal: otherFacing }, ...res.sd15 } } },
    // 4) 最終保底：任何可用攝影機
    { label: "無限制攝影機", constraints: { audio: false, video: true } }
  );

  return candidates;
}

async function detectLoop(now) {
  if (!state.running) return;

  // 迴圈曾暫停（背景分頁/切換鏡頭）→ 重置靜默 watchdog 基準，避免恢復瞬間誤判「長時間無成功推論」。
  if (state.lastLoopAt && now - state.lastLoopAt > 2000 && state.lastDetectOkAt) {
    state.lastDetectOkAt = now;
  }
  state.lastLoopAt = now;

  if (!state.stream || !state.stream.active) {
    await recoverCamera("相機串流已停止");
    state.animationId = requestAnimationFrame(detectLoop);
    return;
  }

  if (video.paused) {
    await video.play().catch(() => {});
  }

  if (!video.videoWidth || !video.videoHeight) {
    // video frame watchdog：尺寸為 0 超過門檻（1500ms）→ 重啟相機，避免黑畫面卡住。
    if (!state.videoZeroSince) state.videoZeroSince = now;
    if (shouldRestartVideo(now - state.videoZeroSince)) {
      state.videoZeroSince = 0;
      noteFallback("video 無畫面逾時（>1.5s），重啟相機");
      await recoverCamera("video 尺寸為 0 超過 1.5 秒");
    } else {
      setDebug("等待 video 尺寸", getVideoDebug());
    }
    state.animationId = requestAnimationFrame(detectLoop);
    return;
  }
  state.videoZeroSince = 0;

  if (video.readyState < 2) {
    // readyState 不足：顯示「相機準備中」，不進偵測、不清分數。
    hintText.textContent = "相機準備中…";
    state.animationId = requestAnimationFrame(detectLoop);
    return;
  }

  if (now - state.lastDetectionAt >= perf.intervalMs) {
    state.lastDetectionAt = now;
    noteCadence(now);
    try {
      await detectEmotion(now);
    } catch (error) {
      // 推論失敗 watchdog：連續 throw 達門檻 → 重建 landmarker（GPU 失敗切 CPU、CPU 仍失敗顯示模型初始化失敗）。
      state.inferErrorCount += 1;
      noteLastError("推論失敗", error);
      setDebug("偵測錯誤，下一輪會重試", `${getVideoDebug()}, error=${error?.name || error}, 連續${state.inferErrorCount}次`);
      if (shouldRebuildLandmarker(state.inferErrorCount, 0)) {
        await rebuildLandmarker(`連續 ${state.inferErrorCount} 次推論失敗`);
      }
    }
  }

  // 靜默 watchdog：video 有畫面、模型曾成功推論過，但長時間無成功回應 → 重建 landmarker。
  if (
    state.lastDetectOkAt > 0 &&
    !state.modelBroken &&
    shouldRebuildLandmarker(0, now - state.lastDetectOkAt)
  ) {
    await rebuildLandmarker("長時間無成功推論");
  }

  state.animationId = requestAnimationFrame(detectLoop);
}

// v16-6-11 landmarker watchdog：先以目前 delegate 重建；GPU 失敗→切 CPU；CPU 仍失敗→顯示
// 「模型初始化失敗」並停止重試（相機畫面持續顯示，不黑屏）。有冷卻時間避免重建風暴。
async function rebuildLandmarker(reason) {
  if (state.rebuildingLandmarker || state.modelBroken || !state.running) return;
  const startedAt = performance.now();
  if (startedAt - state.lastRebuildAt < 4000) return; // 冷卻 4 秒
  state.rebuildingLandmarker = true;
  state.lastRebuildAt = startedAt;
  noteFallback(`重建 landmarker（${reason}）`);
  try {
    const vision = window.MPVision;
    if (!vision) return;
    // 1) 以目前 delegate 重建
    try {
      const next = await createFaceLandmarker(vision, perf.delegate === "CPU" ? "CPU" : "GPU");
      try {
        faceLandmarker?.close?.();
      } catch {}
      faceLandmarker = next;
      state.inferErrorCount = 0;
      state.lastDetectOkAt = performance.now();
      setDebug("landmarker 已重建", `delegate=${perf.delegate}, 原因=${reason}`);
      return;
    } catch (error) {
      noteLastError("landmarker 重建失敗", error);
    }
    // 2) GPU 重建失敗 → 切 CPU
    if (perf.delegate !== "CPU") {
      await switchToCpuDelegate(`watchdog 重建失敗（${reason}）`);
      if (perf.delegate === "CPU" && faceLandmarker) {
        state.inferErrorCount = 0;
        state.lastDetectOkAt = performance.now();
        return;
      }
    }
    // 3) CPU 仍失敗 → 模型初始化失敗，停止重試（畫面維持相機影像，不黑屏）。
    state.modelBroken = true;
    emotionLabel.textContent = "模型初始化失敗";
    confidenceLabel.textContent = "--";
    statusText.textContent = "模型初始化失敗：請重新整理並確認本機離線封裝完整。相機畫面不受影響。";
    noteLastError("模型初始化失敗", reason);
    noteFallback("模型初始化失敗（GPU 與 CPU 皆無法重建）");
  } finally {
    state.rebuildingLandmarker = false;
  }
}

function cancelNeutralCalibrationForFaceLoss() {
  if (!state.calibratingNeutral) return;
  state.calibratingNeutral = false;
  state.calibrationSamples = [];
  state.calibrationBlendshapeSamples = [];
  state.calibrationSession = null;
  calibrateNeutralButton.classList.remove("is-calibrating");
  calibrationStatus.textContent = "人臉離開，已取消本次校正；原有中性校正保持不變。";
}

function createReacquireHeldSnapshot(lastStableDecision, latestSnapshot) {
  const latest = latestSnapshot && typeof latestSnapshot === "object" ? { ...latestSnapshot } : null;
  const stable = lastStableDecision && typeof lastStableDecision === "object" ? lastStableDecision : null;
  if (!stable || !stable.key || ["no_face", "pending", "retest", "too_far", "uncertain"].includes(stable.key)) {
    return latest;
  }
  return {
    ...(latest || {}),
    finalKey: stable.key,
    finalLabel: stable.label || getDecisionLabel(stable.key),
    confidence: stable.confidence,
    confidenceLevel: stable.confidenceLevel,
    decision: { ...stable },
  };
}

function showReacquireHold(stabilizer) {
  const held = state.reacquireHeldSnapshot;
  if (held) {
    emotionLabel.textContent = held.finalLabel || INTERNAL_LABELS.pending;
    confidenceLabel.textContent = typeof held.confidence === "number" ? `${held.confidence}%` : held.confidence || "--";
    confidenceLevelLabel.textContent = held.confidenceLevel || "--";
    auxiliaryLabel.textContent = held.decision?.auxiliary || "無";
  }
  qualityLabel.textContent = "重新校準中";
  hintText.textContent = `人臉已重新出現，Landmark 穩定 ${stabilizer.stableFrames}/${stabilizer.requiredStableFrames} 幀。`;
  statusText.textContent = "正在重新穩定；暫停情緒、校正與驗證紀錄。";
  setHumanLabelButtonsDisabled(true);
}

function setHumanLabelButtonsDisabled(disabled) {
  for (const button of humanLabelButtonsBox.querySelectorAll("button")) {
    button.disabled = Boolean(disabled);
  }
}

async function detectEmotion(now = performance.now()) {
  if (!faceLandmarker) return;

  let result;
  const startedAt = performance.now();
  const cadenceMs = perf.intervalMs;
  // detectForVideo（VIDEO 模式）要求時間戳嚴格遞增，否則部分裝置會丟錯。
  const ts = Math.max(startedAt, (state.lastVideoTs || 0) + 1);
  state.lastVideoTs = ts;
  try {
    result = faceLandmarker.detectForVideo(video, ts);
  } catch (error) {
    const text = String(error?.message || error);
    if (shouldSwitchToCpu(perf.delegate, text)) {
      await switchToCpuDelegate(text);
      return; // 下一輪以 CPU delegate 重試
    }
    throw error;
  }
  const inferenceMs = performance.now() - startedAt;
  notePerf(inferenceMs);
  state.sessionDiagnostics = recordSessionInference(state.sessionDiagnostics, { inferenceMs, cadenceMs });
  pulseDetectBeat(); // detectForVideo 成功跑完就閃一下（不論有沒有偵測到臉）。
  // watchdog 記錄：推論成功 → 重置連續失敗計數與靜默計時。
  state.lastDetectOkAt = performance.now();
  state.inferErrorCount = 0;

  const faces = result?.faceLandmarks || [];
  if (faces.length === 0) {
    // 偶發漏偵測（眨眼/轉頭/單幀失誤）不立即歸零：未達門檻就保留上一輪畫面與分數，畫面不清、不黑。
    state.missCount = (state.missCount || 0) + 1;
    const sinceFaceMs = state.lastFaceAt ? now - state.lastFaceAt : Infinity;
    if (shouldClearOnMiss(state.missCount, sinceFaceMs)) {
      const reacquireStep = advanceReacquireState(state.reacquireStabilizer, { facePresent: false });
      state.reacquireStabilizer = reacquireStep.stabilizer;
      if (reacquireStep.faceLostTransition) {
        state.sessionDiagnostics = recordSessionEvent(state.sessionDiagnostics, {
          type: "face",
          state: "lost",
          now: Date.now(),
        });
        const held = createReacquireHeldSnapshot(state.lastStableDisplayDecision, state.latestSnapshot);
        if (held && held.finalKey !== "no_face") {
          state.reacquireHeldSnapshot = held;
        }
        cancelNeutralCalibrationForFaceLoss();
      }
      setNoFaceState("未偵測到人臉。", { preserveReacquire: true });
    }
    return;
  }
  // 偵測到臉：重置漏偵測計數與時間戳。
  state.missCount = 0;
  state.lastFaceAt = now;

  // v16-6-11 多人入鏡：不固定 faces[0]，改選「面積最大且最靠近畫面中心」的主要臉；
  // 其他臉只作為「多人入鏡」提示（assessFaceQuality 依 faces.length 顯示），不參與情緒分數。
  const vw = video.videoWidth || 0;
  const vh = video.videoHeight || 0;
  const boxes = faces.map((f) => boxFromLandmarks(f, vw, vh));
  const primaryIdx = pickPrimaryFaceIndex(boxes, vw, vh);
  const landmarks = faces[primaryIdx];
  const box = boxes[primaryIdx];

  const reacquireStep = advanceReacquireState(state.reacquireStabilizer, {
    facePresent: true,
    landmarks,
  });
  state.reacquireStabilizer = reacquireStep.stabilizer;
  if (reacquireStep.reacquireTransition) {
    state.sessionDiagnostics = recordSessionEvent(state.sessionDiagnostics, {
      type: "face",
      state: "reacquired",
      now: Date.now(),
    });
    clearTemporalHistories(state);
  }
  clearOverlay();
  drawFaceBox(box);
  if (!reacquireStep.allowEmotionUpdate) {
    showReacquireHold(state.reacquireStabilizer);
    return;
  }
  state.reacquireHeldSnapshot = null;
  setHumanLabelButtonsDisabled(false);

  let bs = blendshapeMap(result.faceBlendshapes?.[primaryIdx]?.categories || []);

  // 遠距離改善：臉太小時，從原始畫面裁切臉部放大後用 IMAGE landmarker 取較高解析度的 blendshape。
  // 定位 / 畫框 / yaw 仍沿用整張偵測結果（座標正確）；只有情緒用的 blendshape 改用裁切版本。
  const faceSizeRatio = vh > 0 ? box.height / vh : 0;
  let usedCrop = false;
  if (faceSizeRatio > 0 && faceSizeRatio < FACE_CROP_RATIO && !state.calibratingNeutral) {
    ensureImageLandmarkerAsync();
    const croppedBs = cropDetectBlendshapes(box, vw, vh);
    if (croppedBs) {
      bs = croppedBs;
      usedCrop = true;
    }
  }

  const frameMetrics = measureFrameQuality(video, box);
  const headPose = estimateHeadPoseMP(landmarks);
  frameMetrics.yaw = headPose.yaw;
  frameMetrics.pitch = headPose.pitch;
  frameMetrics.roll = headPose.roll;
  const quality = assessFaceQuality(box, faces.length, null, frameMetrics);
  const landmarkIntegrity = computeLandmarkIntegrity(landmarks);
  const gate = computeQualityGate({
    faceSizeRatio,
    centerX: vw > 0 ? (box.x + box.width / 2) / vw : null,
    centerY: vh > 0 ? (box.y + box.height / 2) / vh : null,
    faceLuma: frameMetrics.faceLuma,
    yaw: frameMetrics.yaw,
    pitch: frameMetrics.pitch,
    roll: frameMetrics.roll,
    blurScore: frameMetrics.blurScore,
    landmarkScore: landmarkIntegrity.score,
  });
  state.lastQualityGate = gate;
  const captureQualityFlags = computeQualityFlags({
    faceLuma: frameMetrics.faceLuma,
    frameLuma: frameMetrics.frameLuma,
    faceSizeRatio,
    yaw: frameMetrics.yaw,
    pitch: frameMetrics.pitch,
    roll: frameMetrics.roll,
    faceCount: faces.length,
    blurScore: gate.blurScore,
    landmarkIntegrity,
  });
  const visualCalibrationQuality = evaluateCalibrationQuality({
    qualityScore: gate.quality,
    qualityFlags: captureQualityFlags,
    faceCount: faces.length,
  });
  const capturePhase = resolveCapturePhase({
    now,
    warmupEndsAt: state.warmupEndsAt,
    calibratingNeutral: state.calibratingNeutral,
    recoveringCamera: state.recoveringCamera,
    reacquirePhase: state.reacquireStabilizer.phase,
  });
  state.sessionDiagnostics = recordSessionEvent(state.sessionDiagnostics, {
    type: "capture",
    state: capturePhase,
    now: Date.now(),
  });

  if (capturePhase === CAPTURE_PHASES.warming) {
    emotionLabel.textContent = "相機暖機中";
    qualityLabel.textContent = "等待曝光與對焦穩定";
    hintText.textContent = "請保持正對鏡頭";
    statusText.textContent = "相機暖機中；此期間不寫入 baseline 或情緒歷史。";
    return;
  }

  if (!state.neutralBaseline && !state.neutralBlendshapeBaseline && !state.calibratingNeutral) {
    startNeutralCalibration({ mode: "auto" });
  }

  const calibrationBlendshapes = normalizeBlendshapeMap(bs);
  const calibrationSignals = deriveSignals(calibrationBlendshapes);
  if (state.calibratingNeutral) {
    const calibrationMouthStep = advanceCalibrationMouthHistory(state.calibrationMouthHistory, {
      blendshapes: calibrationBlendshapes,
      now,
      qualityAccepted: visualCalibrationQuality.accepted,
      windowMs: TEMPORAL_WINDOW_MS,
    });
    state.calibrationMouthHistory = calibrationMouthStep.history;
    const calibrationQuality = evaluateCalibrationQuality({
      qualityScore: gate.quality,
      qualityFlags: captureQualityFlags,
      faceCount: faces.length,
      speaking: calibrationMouthStep.mouthOnly.active,
    });
    state.sessionDiagnostics = recordSessionEvent(state.sessionDiagnostics, {
      type: "calibration",
      state: calibrationQuality.accepted ? "collecting" : "quality-blocked",
      now: Date.now(),
    });
    captureCalibrationFrame(calibrationSignals, calibrationBlendshapes, now, calibrationQuality.accepted);
    return;
  }

  const trackingBlocked = captureQualityFlags.some((flag) =>
    ["sideFace", "dark", "backlit", "blurry", "tooFar", "multiFace", "landmarkIncomplete", "possibleOcclusion"].includes(flag)
  );
  if (trackingBlocked) {
    pruneTemporalHistory(state.blendshapeHistory, now, TEMPORAL_WINDOW_MS);
    pruneTemporalHistory(state.emotionHistory, now, TEMPORAL_WINDOW_MS);
    state.emotionStabilizer = advanceEmotionStability(state.emotionStabilizer, {
      candidate: null,
      now,
      allowUpdate: false,
    }).stabilizer;
    const action = suggestAction(captureQualityFlags);
    qualityLabel.textContent = captureQualityFlags.map((flag) => QUALITY_FLAG_LABELS[flag]).filter(Boolean).join("；") || "品質不足";
    hintText.textContent = action || "請改善畫面品質";
    statusText.textContent = "畫面品質不足，已保留上一個穩定情緒；此幀不進入情緒歷史。";
    state.lastDetectionDiag = {
      capturePhase: CAPTURE_PHASES.tracking,
      qualityScore: Math.round(gate.quality * 100) / 100,
      qualityFlags: captureQualityFlags,
      landmarkIntegrity,
      selectedFaceIndex: primaryIdx,
      faceCount: faces.length,
      updateBlocked: true,
    };
    state.sessionDiagnostics = recordSessionEvent(state.sessionDiagnostics, {
      type: "quality",
      state: captureQualityFlags.join("+") || "blocked",
      now: Date.now(),
    });
    state.sessionDiagnostics = accumulateSessionFrame(state.sessionDiagnostics, {
      faceQuality: gate.quality,
      qualityFlags: captureQualityFlags,
    });
    return;
  }

  pushBlendshapeHistory(state.blendshapeHistory, bs, now, TEMPORAL_WINDOW_MS);
  const smoothedBlendshapes =
    medianFilterBlendshapes(state.blendshapeHistory, now, TEMPORAL_WINDOW_MS) || normalizeBlendshapeMap(bs);
  const mouthOnly = computeMouthOnlyActivation(state.blendshapeHistory, now, TEMPORAL_WINDOW_MS);
  if (mouthOnly.active !== state.mouthOnlyActive) {
    state.sessionDiagnostics = recordSessionEvent(state.sessionDiagnostics, {
      type: "mouthOnly",
      state: mouthOnly.active ? "active" : "inactive",
      now: Date.now(),
      details: { mouthOnlyActivation: mouthOnly.activation },
    });
  }
  state.mouthOnlyActive = mouthOnly.active;
  state.mouthOnlyActivation = mouthOnly.activation;
  const signals = deriveSignals(smoothedBlendshapes);

  // blendshape → 五類偽機率 → 沿用既有平滑 / 校正 / 穩定 / UI 流程。
  const expressions = blendshapesToExpressions(smoothedBlendshapes);

  // 即時顯示原始臉部訊號數值（百分比），方便照實機真實輸出調整門檻。
  const sp = (x) => Math.round((x || 0) * 100);
  setDebug(
    `訊號(${perf.delegate}${state.neutralBaseline ? "·已校正" : ""}${usedCrop ? "·裁切" : ""}·臉${Math.round(faceSizeRatio * 100)}%)`,
    `笑${sp(signals.smile)} 壓眉${sp(signals.browDown)} 抬眉${sp(signals.browInnerUp)} 撇嘴${sp(signals.frown)} 下唇${sp(signals.lowerDown)} 抿嘴${sp(signals.lipPress)} 張嘴${sp(signals.jawOpen)} 睜眼${sp(signals.eyeWide)}`
  );
  const frameTrust = quality.trust;
  const rawScores = normalizeRawScores(expressions);
  const smoothedRawScores = smoothRawScores(rawScores, frameTrust, now);
  const rawPercentages = toRoundedPercentages(smoothedRawScores, RAW_EMOTIONS);
  const calibration = calibrateEmotion(smoothedRawScores, rawPercentages, quality);
  const mouthGuard = applyMouthOnlyGuard(calibration.decision, mouthOnly, state.currentDecision);

  if (mouthGuard.blocked) {
    pruneTemporalHistory(state.emotionHistory, now, TEMPORAL_WINDOW_MS);
  } else {
    pushEmotionHistory(state.emotionHistory, calibration.primaryScores, now, TEMPORAL_WINDOW_MS);
  }
  const smoothedPrimary = medianFilterScores(state.emotionHistory, now, TEMPORAL_WINDOW_MS) || calibration.primaryScores;
  const smoothedPercentages = Object.fromEntries(
    PRIMARY_EMOTIONS.map((item) => [
      item.key,
      Math.round(Math.max(0, Math.min(1, smoothedPrimary[item.key] || 0)) * 100),
    ])
  );
  const emotionMargin = computeEmotionMargin(smoothedPrimary);
  const priorStableKey = state.currentDecision?.key || "";
  let stableDecision = applyStableDecision(
    mouthGuard.decision,
    now,
    smoothedPercentages,
    !mouthGuard.blocked
  );
  if (state.currentDecision?.key && state.currentDecision.key !== priorStableKey) {
    state.sessionDiagnostics = recordSessionEvent(state.sessionDiagnostics, {
      type: "emotion",
      state: state.currentDecision.key,
      now: Date.now(),
      details: { confidence: Number(state.currentDecision.confidence || 0) },
    });
  }

  // 品質閘門（每幀都算，供最終信心 / 品質裁定 / 診斷）。

  // 臉太小（距離太遠）：不輸出假裝準確的高分。主判斷改顯示「請靠近鏡頭」、標為不確定、信心清空；
  // meter 仍顯示訊號供參考，但「結論」不誤導。距離回到適中/稍遠時自動恢復正常判斷。
  if (calibration.quality.distanceLevel === "tooFar") {
    stableDecision = {
      ...stableDecision,
      key: "too_far",
      label: "請靠近鏡頭",
      confidence: "",
      confidenceLevel: "距離太遠",
      isUncertain: true,
    };
  } else if (typeof stableDecision.confidence === "number") {
    // 最終信心 = 原始情緒信心 × 品質 × 穩定度 × emotion margin（全部只降權、不放大，
    // 不動任何情緒權重）。低於 55% → 顯示「不確定」。
    const stabilityRatio =
      stableDecision.key === "pending"
        ? state.pendingDecisionCount / STABILITY_REQUIRED_COUNT
        : 1;
    const finalConfidence = computeFinalConfidence(
      stableDecision.confidence,
      gate.quality,
      stabilityRatio,
      emotionMargin
    );
    stableDecision = { ...stableDecision, confidence: finalConfidence };
    const verdict = qualityVerdict(gate.quality);
    if (verdict === "retest") {
      // 品質不合格：即使信心高也不給結論，只顯示「需重測」。
      stableDecision = {
        ...stableDecision,
        key: "retest",
        label: "需重測",
        confidenceLevel: "品質不足",
        isUncertain: true,
        auxiliary: appendTip(stableDecision.auxiliary, "品質不合格"),
        reason: "畫面品質不合格（光線/距離/角度），請改善後重測",
      };
    } else if (!stableDecision.isUncertain && finalConfidence < FINAL_CONFIDENCE_MIN) {
      stableDecision = {
        ...stableDecision,
        key: "uncertain",
        label: INTERNAL_LABELS.uncertain,
        confidenceLevel: "不確定",
        isUncertain: true,
        auxiliary: appendTip(stableDecision.auxiliary, "品質/信心不足"),
        reason: "最終信心（含品質/穩定度/情緒差距）低於 55%",
      };
    } else if (verdict === "reference") {
      // 品質不佳但未到重測程度：結論保留，但可信度只能顯示「僅供參考」（不得顯示高/中信心）。
      stableDecision = { ...stableDecision, confidenceLevel: "僅供參考" };
    } else if (!stableDecision.isUncertain) {
      stableDecision = { ...stableDecision, confidenceLevel: getConfidenceLevel(finalConfidence) };
    }
  }

  stableDecision = holdLowConfidenceDecision(state.lastStableDisplayDecision, stableDecision);
  if (
    !stableDecision.heldLowConfidence &&
    typeof stableDecision.confidence === "number" &&
    stableDecision.confidence >= LOW_CONFIDENCE_HOLD_MIN &&
    !stableDecision.isUncertain &&
    !["pending", "too_far", "retest", "no_face"].includes(stableDecision.key)
  ) {
    state.lastStableDisplayDecision = { ...stableDecision };
  }

  // 品質狀態細分 + 建議動作（顯示在品質列與相機提示泡泡）。
  const topPrimaryScore = Math.max(
    0,
    ...PRIMARY_EMOTIONS.map((item) => smoothedPrimary[item.key] || 0)
  );
  const qualityFlags = computeQualityFlags({
    faceLuma: frameMetrics.faceLuma,
    frameLuma: frameMetrics.frameLuma,
    faceSizeRatio,
    yaw: frameMetrics.yaw,
    pitch: frameMetrics.pitch,
    roll: frameMetrics.roll,
    faceCount: faces.length,
    blurScore: gate.blurScore,
    topPrimaryScore,
    decisionKey: stableDecision.key,
    landmarkIntegrity,
  });
  if (qualityFlags.includes("weakExpression")) {
    calibration.quality.text =
      calibration.quality.text === "距離適中" || calibration.quality.text === "良好"
        ? "表情不明顯"
        : `${calibration.quality.text}；表情不明顯`;
  }
  const suggestedAction = suggestAction(qualityFlags);

  // v16-6-12 每幀診斷（「匯出診斷 JSON」會帶出）。
  state.lastDetectionDiag = {
    capturePhase: CAPTURE_PHASES.tracking,
    finalEmotion: getDisplayLabel(stableDecision), // v16-6-13：測試紀錄的 AI 判斷欄位
    finalConfidence: typeof stableDecision.confidence === "number" ? stableDecision.confidence : null,
    rawEmotionScores: { ...rawPercentages },
    smoothedEmotionScores: smoothedPercentages,
    qualityScore: gate.quality != null ? Math.round(gate.quality * 100) / 100 : null,
    emotionMargin: Math.round(emotionMargin * 1000) / 1000,
    stabilityCount: state.pendingDecisionCount,
    qualityFlags,
    selectedFaceIndex: primaryIdx,
    faceCount: faces.length,
    landmarkIntegrity,
    mouthOnlyActivation: mouthOnly.activation,
    mouthOnlyActive: mouthOnly.active,
    updateBlocked: false,
    reasonForUncertain: stableDecision.isUncertain
      ? stableDecision.reason || stableDecision.confidenceLevel || ""
      : "",
  };

  state.sessionDiagnostics = recordSessionEvent(state.sessionDiagnostics, {
    type: "quality",
    state: qualityFlags.length ? qualityFlags.join("+") : "good",
    now: Date.now(),
  });
  state.sessionDiagnostics = accumulateSessionFrame(state.sessionDiagnostics, {
    faceQuality: gate.quality,
    confidence: typeof stableDecision.confidence === "number" ? stableDecision.confidence : null,
    qualityFlags,
  });

  state.primaryPercentages = smoothedPercentages;
  if (shouldUpdateUi(now, state.lastUiUpdateAt)) {
    updatePrimaryScoreUi(state.primaryPercentages);
    updateDecisionUi(stableDecision, calibration, suggestedAction);
    state.lastUiUpdateAt = now;
  }
  state.latestSnapshot = createSnapshot({
    expectedKey: expectedEmotionSelect.value,
    rawScores: rawPercentages,
    rawTop: calibration.rawTop,
    decision: stableDecision,
    quality,
    signals,
  });
  captureBurstSample(); // 連拍中：每偵測到有效臉就記一筆。
}

// 將 MediaPipe 52 個 blendshape 係數整理成名稱→分數的查表。
function blendshapeMap(categories) {
  const map = {};
  for (const c of categories) {
    const name = c?.categoryName || c?.displayName;
    if (name) map[name] = Number(c.score) || 0;
  }
  return map;
}

// 由 478 點 normalized 特徵點推算臉部外框（轉成 video 像素座標）。
function boxFromLandmarks(landmarks, vw, vh) {
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  for (const p of landmarks) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return {
    x: minX * vw,
    y: minY * vh,
    width: Math.max(0, (maxX - minX) * vw),
    height: Math.max(0, (maxY - minY) * vh),
  };
}

// 由 MediaPipe 特徵點估偏頭角度：比較鼻尖到左右臉頰的水平距離差。
function estimateYawMP(landmarks) {
  try {
    const left = landmarks[234];
    const right = landmarks[454];
    const nose = landmarks[1];
    if (!left || !right || !nose) return null;
    const dLeft = nose.x - left.x;
    const dRight = right.x - nose.x;
    const denom = dLeft + dRight;
    if (!(denom > 0)) return null;
    return Math.min(1, Math.abs((dLeft - dRight) / denom));
  } catch {
    return null;
  }
}

function estimatePitchMP(landmarks) {
  try {
    const leftEye = landmarks[33];
    const rightEye = landmarks[263];
    const nose = landmarks[1];
    const chin = landmarks[152];
    if (!leftEye || !rightEye || !nose || !chin) return null;
    const eyeY = (leftEye.y + rightEye.y) / 2;
    const faceHeight = Math.abs(chin.y - eyeY);
    if (!(faceHeight > 0)) return null;
    const noseRatio = (nose.y - eyeY) / faceHeight;
    return clamp01(Math.abs(noseRatio - 0.35) * 2.2);
  } catch {
    return null;
  }
}

function estimateRollMP(landmarks) {
  try {
    const leftEye = landmarks[33];
    const rightEye = landmarks[263];
    if (!leftEye || !rightEye) return null;
    const dx = rightEye.x - leftEye.x;
    const dy = rightEye.y - leftEye.y;
    if (!(Math.abs(dx) > 0.001)) return null;
    return clamp01(Math.abs(dy / dx));
  } catch {
    return null;
  }
}

function estimateHeadPoseMP(landmarks) {
  return {
    yaw: estimateYawMP(landmarks),
    pitch: estimatePitchMP(landmarks),
    roll: estimateRollMP(landmarks),
  };
}

// blendshape → 喜/怒/哀/驚/中性 偽機率。重點在用「可解讀的臉部動作」分開易混淆的情緒：
// 怒＝眉頭下壓；哀＝內側眉上抬＋嘴角下撇（內側眉上抬是與怒的關鍵區分）。
// 由 52 個 blendshape 取出 9 個原始臉部動作訊號（未扣 deadzone / 基準）。
function deriveSignals(bs) {
  const v = (k) => Number(bs[k] || 0);
  const avg = (a, b) => (v(a) + v(b)) / 2;
  return {
    smile: avg("mouthSmileLeft", "mouthSmileRight"),
    cheek: avg("cheekSquintLeft", "cheekSquintRight"),
    browDown: avg("browDownLeft", "browDownRight"),
    browInnerUp: v("browInnerUp"),
    frown: avg("mouthFrownLeft", "mouthFrownRight"),
    lowerDown: avg("mouthLowerDownLeft", "mouthLowerDownRight"),
    lipPress: avg("mouthPressLeft", "mouthPressRight"),
    sneer: avg("noseSneerLeft", "noseSneerRight"),
    jawOpen: v("jawOpen"),
    eyeWide: avg("eyeWideLeft", "eyeWideRight"),
    shrugLower: v("mouthShrugLower"),
    pucker: v("mouthPucker"),
  };
}

// 扣掉門檻並重新縮放：已校正時門檻＝個人中性基準＋小餘量，未校正時用靜態 deadzone。
// 校正後，超過「你自己中性臉」的細微變化就會被放大，因此細微表情也偵測得到。
function effectiveSignal(raw, key) {
  const floor = state.neutralBaseline
    ? (state.neutralBaseline[key] || 0) + 0.02
    : SIGNAL_FLOORS[key] ?? 0.1;
  if (raw <= floor) return 0;
  return (raw - floor) / (1 - floor);
}

function signalsToExpressions(sig) {
  const clamp = (x) => Math.max(0, Math.min(1, x));
  const sens = SENSITIVITY_GAIN[state.sensitivity - 1] || 1;

  const smile = effectiveSignal(sig.smile || 0, "smile");
  const cheek = sig.cheek || 0;
  const browDown = effectiveSignal(sig.browDown || 0, "browDown");
  const browInnerUp = effectiveSignal(sig.browInnerUp || 0, "browInnerUp");
  const frown = effectiveSignal(sig.frown || 0, "frown");
  const lowerDown = effectiveSignal(sig.lowerDown || 0, "lowerDown");
  const lipPress = effectiveSignal(sig.lipPress || 0, "lipPress");
  const sneer = effectiveSignal(sig.sneer || 0, "sneer");
  const jawOpen = effectiveSignal(sig.jawOpen || 0, "jawOpen");
  const eyeWide = effectiveSignal(sig.eyeWide || 0, "eyeWide");
  const mouthTension = Math.max(lipPress, sneer);
  const sadMouth = Math.max(frown, lowerDown); // 嘴角下撇 或 下唇下拉

  const HAPPY_GAIN = 3.2 * sens;
  const ANGRY_GAIN = 2.1 * sens;
  const SAD_GAIN = 1.35 * sens;

  // 喜：微笑為主（嘴未大張）。小微笑也能觸發。
  const happy = clamp(HAPPY_GAIN * (smile * (1 - 0.4 * jawOpen)) + cheek * 0.2);
  // 怒：眉頭下壓「或」抿唇/皺鼻皆可，讓抿嘴型的生氣也偵測得到。
  const angry = clamp(ANGRY_GAIN * (0.8 * browDown + 0.55 * mouthTension) - 0.35 * smile - 0.2 * browInnerUp);
  // 哀：內側眉上抬「或」嘴角下撇/下唇下拉 任一即可觸發（兩者皆有時更強）。
  //     不再只認 mouthFrown，避免「難過臉但嘴角沒明顯下撇」抓不到。
  const sad = clamp(SAD_GAIN * (0.7 * browInnerUp + 0.7 * sadMouth + 0.4 * browInnerUp * sadMouth) - 0.4 * smile - 0.2 * browDown);
  // 驚（內部參考）：張嘴 / 睜大眼 → 供「樂」與「不確定」判斷
  const surprised = clamp((0.7 * jawOpen + 0.55 * eyeWide - 0.3 * browDown) * sens);

  // 中性基準：靜止臉（門檻後 activity≈0）維持高中性；一旦有動作就快速下降。
  const activity = smile + browDown + browInnerUp + sadMouth + jawOpen + eyeWide + 0.7 * mouthTension;
  const neutral = clamp(1 - 4.0 * activity);

  return { happy, angry, sad, surprised, neutral };
}

function blendshapesToExpressions(bs) {
  return blendshapesToWeightedEmotionScores(bs);
}

// ---- 中性校正與靈敏度 ----
function onSensitivityChange() {
  state.sensitivity = Number(sensitivityRange.value) || 3;
  sensitivityValue.textContent = SENSITIVITY_LABELS[state.sensitivity - 1] || "中";
  saveTuningPrefs();
}

function startNeutralCalibration(options = {}) {
  if (!state.running) {
    calibrationStatus.textContent = "請先按「開始辨識」並看到鏡頭畫面，再校正。";
    return;
  }
  state.calibratingNeutral = true;
  state.calibrationSession = createBaselineCalibrationSession({ mode: options.mode || "manual", requiredMs: BASELINE_REQUIRED_MS });
  state.calibrationSamples = [];
  state.calibrationBlendshapeSamples = [];
  state.calibrationMouthHistory = [];
  state.calibrationEndsAt = performance.now() + BASELINE_REQUIRED_MS;
  calibrateNeutralButton.classList.add("is-calibrating");
  calibrationStatus.textContent = `${options.mode === "auto" ? "首次自動校正" : "校正"}中…請保持面無表情，並維持正臉、光線與畫面清晰 2 秒。`;
}

function captureCalibrationFrame(signals, blendshapesOrNow, maybeNow, qualityAccepted = true) {
  const hasBlendshapes = blendshapesOrNow && typeof blendshapesOrNow === "object";
  const blendshapes = hasBlendshapes ? blendshapesOrNow : null;
  const now = hasBlendshapes ? maybeNow : blendshapesOrNow;
  const current = state.calibrationSession || createBaselineCalibrationSession();
  const step = advanceBaselineCalibration(current, { now, qualityAccepted, signals, blendshapes });
  state.calibrationSession = step.session;
  state.calibrationSamples = step.session.samples;
  state.calibrationBlendshapeSamples = step.session.blendshapeSamples;
  const elapsed = step.session.acceptedSince == null ? 0 : now - step.session.acceptedSince;
  const remaining = Math.max(0, step.session.requiredMs - elapsed);
  emotionLabel.textContent = "校正中";
  qualityLabel.textContent = qualityAccepted ? "品質合格，請保持面無表情" : "品質不足，校正計時已重置";
  calibrationStatus.textContent = qualityAccepted
    ? `校正中…請保持面無表情（需再連續 ${(remaining / 1000).toFixed(1)} 秒）。`
    : "校正暫停：請正對鏡頭、增加光線、保持清晰並移除遮擋；低品質樣本不會建立 baseline。";
  if (step.complete) finishNeutralCalibration();
}

function finishNeutralCalibration() {
  state.calibratingNeutral = false;
  calibrateNeutralButton.classList.remove("is-calibrating");
  const samples = state.calibrationSession?.samples || state.calibrationSamples;
  const blendshapeSamples = state.calibrationSession?.blendshapeSamples || state.calibrationBlendshapeSamples;
  state.calibrationSession = null;
  state.calibrationSamples = [];
  state.calibrationBlendshapeSamples = [];
  state.calibrationMouthHistory = [];
  if (samples.length < 5) {
    calibrationStatus.textContent = "校正樣本不足，請讓臉保持在畫面中再試一次。";
    return;
  }
  // 取中位數，避免眨眼等瞬間動作影響基準。
  const base = {};
  for (const k of SIGNAL_KEYS) {
    const vals = samples.map((s) => s[k] || 0).sort((a, b) => a - b);
    base[k] = vals[Math.floor(vals.length / 2)];
  }
  state.neutralBaseline = base;
  if (blendshapeSamples.length >= 5) {
    state.neutralBlendshapeBaseline = medianFilterBlendshapes(blendshapeSamples);
  }
  saveTuningPrefs();
  calibrationStatus.textContent = "已完成中性校正：現在對細微表情更敏感，靜止臉也更不易誤判。";
}

function clearNeutralCalibration() {
  state.neutralBaseline = null;
  state.neutralBlendshapeBaseline = null;
  state.calibrationSession = null;
  state.calibrationMouthHistory = [];
  saveTuningPrefs();
  calibrationStatus.textContent = "已清除校正，恢復預設靈敏度判斷。";
}

function loadTuningPrefs() {
  try {
    const raw = localStorage.getItem("emotion-tuning-v16");
    if (raw) {
      const p = JSON.parse(raw);
      if (p.sensitivity >= 1 && p.sensitivity <= 5) state.sensitivity = p.sensitivity;
      if (p.neutralBaseline && typeof p.neutralBaseline === "object") {
        state.neutralBaseline = p.neutralBaseline;
      }
      if (p.neutralBlendshapeBaseline && typeof p.neutralBlendshapeBaseline === "object") {
        state.neutralBlendshapeBaseline = p.neutralBlendshapeBaseline;
      }
    }
  } catch {}
  sensitivityRange.value = String(state.sensitivity);
  sensitivityValue.textContent = SENSITIVITY_LABELS[state.sensitivity - 1] || "中";
  if (state.neutralBaseline) {
    calibrationStatus.textContent = "已載入先前的中性校正。如表情難觸發或易誤判，可重新校正或調整靈敏度。";
  }
}

function saveTuningPrefs() {
  try {
    localStorage.setItem(
      "emotion-tuning-v16",
      JSON.stringify({
        sensitivity: state.sensitivity,
        neutralBaseline: state.neutralBaseline,
        neutralBlendshapeBaseline: state.neutralBlendshapeBaseline,
      })
    );
  } catch {}
}

function pickLargestDetection(detections) {
  return detections.reduce((largest, current) => {
    const largestBox = largest.detection.box;
    const currentBox = current.detection.box;
    const largestArea = largestBox.width * largestBox.height;
    const currentArea = currentBox.width * currentBox.height;
    return currentArea > largestArea ? current : largest;
  }, detections[0]);
}

function assessFaceQuality(box, faceCount, landmarks, metrics = {}) {
  const tips = [];
  let trust = 1;

  if (faceCount > 1) {
    tips.push("多人入鏡");
    trust = Math.min(trust, 0.85);
  }

  // 側臉角度：優先用已算好的 yaw（MediaPipe），否則用 landmark 估算，再退回寬高比。
  const yaw = metrics.yaw != null ? metrics.yaw : estimateYaw(landmarks);
  let isSideFace = false;
  if (yaw != null) {
    if (yaw > 0.34) {
      tips.push("側臉僅供參考");
      isSideFace = true;
      trust = Math.min(trust, 0.5);
    } else if (yaw > 0.2) {
      tips.push("略為側臉");
      trust = Math.min(trust, 0.78);
    }
  } else {
    const ratio = box.height > 0 ? box.width / box.height : 1;
    if (ratio < 0.58 || ratio > 1.12) {
      tips.push("側臉僅供參考");
      isSideFace = true;
      trust = Math.min(trust, 0.55);
    }
  }

  const pitch = metrics.pitch;
  const roll = metrics.roll;
  if (pitch != null) {
    if (Math.abs(pitch) > 0.34) {
      tips.push("頭部俯仰過大，僅供參考");
      isSideFace = true;
      trust = Math.min(trust, 0.55);
    } else if (Math.abs(pitch) > 0.18) {
      trust = Math.min(trust, 0.8);
    }
  }
  if (roll != null) {
    if (Math.abs(roll) > 0.3) {
      tips.push("頭部歪斜，僅供參考");
      isSideFace = true;
      trust = Math.min(trust, 0.55);
    } else if (Math.abs(roll) > 0.14) {
      trust = Math.min(trust, 0.8);
    }
  }

  // 臉部大小 / 距離分級：表情模型需要足夠臉部解析度。三級對應使用者可見的品質提示。
  let distanceLevel = "ok";
  const sizeRatio = metrics.faceSizeRatio;
  if (sizeRatio != null && sizeRatio > 0) {
    if (sizeRatio < FACE_TOO_FAR_RATIO) {
      tips.push("距離太遠，請靠近鏡頭");
      distanceLevel = "tooFar";
      trust = Math.min(trust, 0.25);
    } else if (sizeRatio < FACE_FAR_RATIO) {
      tips.push("距離稍遠，結果僅供參考");
      distanceLevel = "far";
      trust = Math.min(trust, 0.6);
    }
  }

  // 光線：太暗 / 逆光 / 過亮都會大幅降低 FER 準確率。
  const faceLuma = metrics.faceLuma;
  const frameLuma = metrics.frameLuma;
  if (faceLuma != null) {
    if (faceLuma < 0.22) {
      if (frameLuma != null && frameLuma - faceLuma > 0.22) {
        tips.push("疑似逆光");
      } else {
        tips.push("光線不足");
      }
      trust = Math.min(trust, 0.6);
    } else if (faceLuma > 0.92) {
      tips.push("畫面過亮");
      trust = Math.min(trust, 0.7);
    }
  }

  return {
    text: tips.length > 0 ? tips.join("；") : distanceLevel === "ok" ? "距離適中" : "良好",
    isSideFace,
    multipleFaces: faceCount > 1,
    yaw,
    pitch,
    roll,
    distanceLevel,
    faceSizeRatio: sizeRatio != null ? sizeRatio : null,
    trust,
  };
}

// 由 68 點臉部特徵估算偏頭角度（yaw）。比較鼻尖到左右臉緣的距離差，
// 0 代表正面、接近 1 代表強烈側臉。鏡像不影響大小，故前後鏡頭皆適用。
function estimateYaw(landmarks) {
  try {
    const pos = landmarks?.positions || landmarks?._positions;
    if (!pos || pos.length < 31) return null;
    const jawLeft = pos[0];
    const jawRight = pos[16];
    const noseTip = pos[30];
    if (!jawLeft || !jawRight || !noseTip) return null;
    const dLeft = noseTip.x - jawLeft.x;
    const dRight = jawRight.x - noseTip.x;
    const denom = dLeft + dRight;
    if (!(denom > 0)) return null;
    return Math.min(1, Math.abs((dLeft - dRight) / denom));
  } catch {
    return null;
  }
}

let qualityCanvas = null;
let qualityCtx = null;

// 量測整體亮度、臉部區域亮度與臉部占畫面比例，供品質提示與信任度使用。
function measureFrameQuality(videoEl, box) {
  const vw = videoEl.videoWidth || 0;
  const vh = videoEl.videoHeight || 0;
  const faceSizeRatio = vh > 0 ? box.height / vh : 0;
  let faceLuma = null;
  let frameLuma = null;
  let blurScore = null;

  try {
    if (!qualityCanvas) {
      qualityCanvas = document.createElement("canvas");
      qualityCanvas.width = 32;
      qualityCanvas.height = 32;
      qualityCtx = qualityCanvas.getContext("2d", { willReadFrequently: true });
    }
    if (!qualityCtx || vw <= 0 || vh <= 0) return { faceLuma, frameLuma, faceSizeRatio, blurScore };

    qualityCtx.drawImage(videoEl, 0, 0, 32, 32);
    frameLuma = meanLuma(qualityCtx.getImageData(0, 0, 32, 32).data);

    const sx = Math.max(0, Math.min(vw - 1, box.x));
    const sy = Math.max(0, Math.min(vh - 1, box.y));
    const sw = Math.min(vw - sx, box.width);
    const sh = Math.min(vh - sy, box.height);
    if (sw > 4 && sh > 4) {
      qualityCtx.clearRect(0, 0, 32, 32);
      qualityCtx.drawImage(videoEl, sx, sy, sw, sh, 0, 0, 32, 32);
      const facePixels = qualityCtx.getImageData(0, 0, 32, 32).data;
      faceLuma = meanLuma(facePixels);
      blurScore = computeBlurScore(facePixels, 32, 32, faceLuma);
    } else {
      faceLuma = frameLuma;
    }
  } catch {
    // 取樣失敗（例如跨來源限制）就不擋流程，維持 null。
    faceLuma = null;
    frameLuma = null;
    blurScore = null;
  }

  return { faceLuma, frameLuma, faceSizeRatio, blurScore };
}

function meanLuma(data) {
  let sum = 0;
  const pixels = data.length / 4;
  for (let i = 0; i < data.length; i += 4) {
    sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  }
  return pixels > 0 ? sum / pixels / 255 : null;
}

function normalizeRawScores(expressions) {
  const picked = {};
  for (const item of RAW_EMOTIONS) {
    const value = Number(expressions?.[item.key] || 0);
    picked[item.key] = Number.isFinite(value) && value > 0 ? value : 0;
  }

  const total = sumScores(picked, RAW_EMOTIONS);
  if (total <= 0) {
    return { ...zeroRawScores(), neutral: 1 };
  }

  return Object.fromEntries(RAW_EMOTIONS.map((item) => [item.key, picked[item.key] / total]));
}

function smoothRawScores(scores, detectionScore = 1, now = null) {
  // 偵測信心低（側臉 / 小臉 / 晃動）時更倚重歷史，降低跳動、提高穩定度。
  // 信心高時較快反映當下表情；以 100ms 為基準把 alpha 換算成實際 elapsed time，避免 FPS 改變時間常數。
  const baseTrustNew = detectionScore >= 0.7 ? 0.45 : detectionScore >= 0.5 ? 0.35 : 0.25;
  const atMs = Number(now);
  const hasTimestamp = now != null && Number.isFinite(atMs);
  const elapsedMs = hasTimestamp && Number.isFinite(state.lastScoreSmoothingAt)
    ? Math.max(0, atMs - state.lastScoreSmoothingAt)
    : 100;
  const trustNew = hasTimestamp
    ? 1 - Math.pow(1 - baseTrustNew, Math.max(0.01, elapsedMs / 100))
    : baseTrustNew;
  const trustOld = 1 - trustNew;
  const next = {};
  for (const item of RAW_EMOTIONS) {
    next[item.key] = state.smoothedRawScores[item.key] * trustOld + scores[item.key] * trustNew;
  }

  const total = sumScores(next, RAW_EMOTIONS);
  if (total <= 0) {
    state.smoothedRawScores = { ...zeroRawScores(), neutral: 1 };
  } else {
    state.smoothedRawScores = Object.fromEntries(
      RAW_EMOTIONS.map((item) => [item.key, next[item.key] / total])
    );
  }
  if (hasTimestamp) state.lastScoreSmoothingAt = atMs;

  return state.smoothedRawScores;
}

function calibrateEmotion(rawScores, rawPercentages, quality) {
  const happy = rawScores.happy || 0;
  const angry = rawScores.angry || 0;
  const sad = rawScores.sad || 0;
  const surprised = rawScores.surprised || 0;
  const neutral = rawScores.neutral || 0;
  const rawTop = getTopRawEmotion(rawPercentages);

  const happyPenaltyFromSurprise = surprised >= 0.15 ? 0.72 : surprised >= 0.08 ? 0.9 : 1;
  const happyScore = happy * happyPenaltyFromSurprise;
  const funScore =
    happy >= 0.45
      ? Math.min(1, happy * 0.72 + surprised * 0.78 + Math.max(0, happy - 0.7) * 0.35)
      : 0;

  const primaryScores = {
    happy: happyScore,
    angry,
    sad,
    fun: funScore,
  };
  // 四條情緒 bar 改用「絕對強度」（各自 0~100），不再彼此正規化，
  // 避免面無表情時最大的殘值被沖到接近 100。
  const primaryPercentages = Object.fromEntries(
    PRIMARY_EMOTIONS.map((item) => [
      item.key,
      Math.round(Math.max(0, Math.min(1, primaryScores[item.key] || 0)) * 100),
    ])
  );
  const primaryTop = getTopPrimaryEmotion(primaryScores);

  let decision = {
    key: primaryTop.key,
    label: getDecisionLabel(primaryTop.key),
    confidence: Math.round(primaryTop.score * 100),
    confidenceLevel: getConfidenceLevel(Math.round(primaryTop.score * 100)),
    isUncertain: false,
    auxiliary: "無",
    reason: "",
    rawTop,
  };

  if (surprised >= 0.35 && happy < 0.45) {
    decision = {
      key: "uncertain",
      label: INTERNAL_LABELS.uncertain,
      confidence: Math.round(Math.max(surprised, primaryTop.score) * 100),
      confidenceLevel: "不確定",
      isUncertain: true,
      auxiliary: "驚訝參考",
      reason: "surprised 高，但 happy 不高",
      rawTop,
    };
  } else if (neutral >= 0.6 && primaryTop.score < 0.45) {
    decision = {
      key: "neutral",
      label: INTERNAL_LABELS.neutral,
      confidence: Math.round(neutral * 100),
      confidenceLevel: getConfidenceLevel(Math.round(neutral * 100)),
      isUncertain: false,
      auxiliary: "中性參考",
      reason: "中性分數高於主要情緒",
      rawTop,
    };
  } else if (decision.confidence < 55) {
    decision = {
      ...decision,
      key: "uncertain",
      label: INTERNAL_LABELS.uncertain,
      confidenceLevel: "不確定",
      isUncertain: true,
      auxiliary: rawTop.key === "surprised" ? "驚訝參考" : "低信心",
      reason: "信心低於 55%",
    };
  }

  // 差距門檻（margin gating）：最高與次高主要情緒太接近 → 判為不確定，
  // 避免在易混淆情緒間硬猜。已是 uncertain / neutral 的情況不再覆蓋。
  if (!decision.isUncertain && decision.key !== "neutral") {
    const sortedScores = PRIMARY_EMOTIONS.map((item) => primaryScores[item.key] || 0).sort(
      (a, b) => b - a
    );
    const margin = sortedScores[0] - sortedScores[1];
    if (sortedScores[0] > 0 && margin < DECISION_MARGIN) {
      decision = {
        ...decision,
        key: "uncertain",
        label: INTERNAL_LABELS.uncertain,
        confidenceLevel: "不確定",
        isUncertain: true,
        auxiliary: appendTip(decision.auxiliary, "兩情緒接近"),
        reason: `最高與次高情緒差距僅 ${Math.round(margin * 100)}%`,
      };
    }
  }

  if (quality.multipleFaces) {
    decision.auxiliary = appendTip(decision.auxiliary, "多人入鏡");
  }
  if (quality.isSideFace) {
    decision.auxiliary = appendTip(decision.auxiliary, "側臉參考");
  }

  return {
    primaryScores,
    primaryPercentages,
    rawTop,
    decision,
    quality,
  };
}

function createEmotionStabilityState(options = {}) {
  return {
    windowMs: Number(options.windowMs || TEMPORAL_WINDOW_MS),
    voteSlots: Number(options.voteSlots || TEMPORAL_VOTE_SLOTS),
    requiredVotes: Number(options.requiredVotes || options.voteSlots || TEMPORAL_VOTE_SLOTS),
    dwellMs: Number(options.dwellMs ?? STABILITY_DWELL_MS),
    enterConfidence: Number(options.enterConfidence ?? STABILITY_ENTER_CONFIDENCE),
    exitConfidence: Number(options.exitConfidence ?? STABILITY_EXIT_CONFIDENCE),
    minSwitchHoldMs: Number(options.minSwitchHoldMs ?? MIN_SWITCH_HOLD_MS),
    history: [],
    currentDecision: null,
    lastSwitchAt: 0,
    pendingKey: "",
    pendingSince: null,
  };
}

function medianNumber(values) {
  const sorted = values.map(Number).filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return 0;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function advanceEmotionStability(stabilizer, { candidate, scores = {}, now = 0, allowUpdate = true } = {}) {
  const next = {
    ...stabilizer,
    history: Array.isArray(stabilizer?.history) ? stabilizer.history.map((entry) => ({ ...entry })) : [],
    currentDecision: stabilizer?.currentDecision ? { ...stabilizer.currentDecision } : null,
  };
  pruneTemporalHistory(next.history, now, next.windowMs);
  if (!candidate || !allowUpdate) {
    if (!next.history.length) {
      next.pendingKey = "";
      next.pendingSince = null;
    }
    return { stabilizer: next, decision: next.currentDecision, switched: false, voteCount: 0, medianConfidence: 0 };
  }

  next.history.push({
    atMs: Number(now),
    value: { key: candidate.key, confidence: Number(candidate.confidence || 0), candidate: { ...candidate } },
  });

  const counts = {};
  const temporalVotes = sampleTemporalHistory(next.history, now, next.windowMs, next.voteSlots).map((entry) => entry.value);
  for (const entry of temporalVotes) counts[entry.key] = (counts[entry.key] || 0) + 1;
  const leaderKey = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0] || candidate.key;
  const leaderEntries = temporalVotes.filter((entry) => entry.key === leaderKey);
  const voteCount = leaderEntries.length;
  const medianConfidence = medianNumber(leaderEntries.map((entry) => entry.confidence));
  const leaderCandidate = { ...(leaderEntries[leaderEntries.length - 1]?.candidate || candidate), confidence: Math.round(medianConfidence) };

  if (leaderKey !== next.pendingKey) {
    next.pendingKey = leaderKey;
    next.pendingSince = now;
  }
  const dwellMet = next.pendingSince != null && now - next.pendingSince >= next.dwellMs;
  const votesMet = voteCount >= next.requiredVotes;
  const enterMet = medianConfidence >= next.enterConfidence;
  let switched = false;

  if (!next.currentDecision && votesMet && dwellMet && enterMet) {
    next.currentDecision = leaderCandidate;
    next.lastSwitchAt = now;
    switched = true;
  } else if (next.currentDecision && leaderKey !== next.currentDecision.key && votesMet && dwellMet && enterMet) {
    const heldLongEnough = now - next.lastSwitchAt >= next.minSwitchHoldMs;
    const currentScore = Number(scores?.[next.currentDecision.key] ?? 0);
    if (heldLongEnough && currentScore <= next.exitConfidence) {
      next.currentDecision = leaderCandidate;
      next.lastSwitchAt = now;
      switched = true;
    }
  } else if (next.currentDecision && leaderKey === next.currentDecision.key && votesMet) {
    next.currentDecision = { ...next.currentDecision, ...leaderCandidate };
  }

  return { stabilizer: next, decision: next.currentDecision, switched, voteCount, medianConfidence };
}

function applyStableDecision(candidate, now, scores = null, allowUpdate = true) {
  const scoreMap = scores || { [candidate.key]: Number(candidate.confidence || 0) };
  const result = advanceEmotionStability(state.emotionStabilizer, { candidate, scores: scoreMap, now, allowUpdate });
  state.emotionStabilizer = result.stabilizer;
  state.currentDecision = result.decision ? { ...result.decision } : null;
  state.pendingDecisionKey = result.stabilizer.pendingKey;
  state.pendingDecisionCount = result.voteCount;
  state.lastDecisionSwitchAt = result.stabilizer.lastSwitchAt;

  if (!state.currentDecision) {
    if (!allowUpdate) return { ...candidate };
    return {
      key: "pending",
      label: INTERNAL_LABELS.pending,
      confidence: candidate.confidence,
      confidenceLevel: "穩定中",
      isUncertain: true,
      auxiliary: candidate.auxiliary,
      reason: `需最近 ${TEMPORAL_WINDOW_MS}ms 的 ${TEMPORAL_VOTE_SLOTS} 個時間槽皆形成一致證據，並穩定 ${STABILITY_DWELL_MS}ms，目前 ${result.voteCount} 票`,
      rawTop: candidate.rawTop,
    };
  }

  return { ...state.currentDecision };
}

function clearTemporalHistories(target = state) {
  if (Array.isArray(target?.emotionHistory)) target.emotionHistory.length = 0;
  if (Array.isArray(target?.blendshapeHistory)) target.blendshapeHistory.length = 0;
  if (Array.isArray(target?.calibrationMouthHistory)) target.calibrationMouthHistory.length = 0;
  if (target?.emotionStabilizer) {
    target.emotionStabilizer.history = [];
    target.emotionStabilizer.pendingKey = "";
    target.emotionStabilizer.pendingSince = null;
  }
  if (Object.prototype.hasOwnProperty.call(target || {}, "mouthOnlyActivation")) target.mouthOnlyActivation = 0;
  if (Object.prototype.hasOwnProperty.call(target || {}, "mouthOnlyActive")) target.mouthOnlyActive = false;
  return target;
}

function updateDecisionUi(decision, calibration, suggestion = "") {
  const displayLabel = getDisplayLabel(decision);
  emotionLabel.textContent = displayLabel;
  confidenceLabel.textContent = decision.confidence === "" ? "--" : `${decision.confidence}%`;
  confidenceLevelLabel.textContent = decision.confidenceLevel || "--";
  auxiliaryLabel.textContent = decision.auxiliary || "無";
  qualityLabel.textContent = calibration.quality.text;
  // v16-6-12 建議動作優先顯示在相機提示泡泡（請靠近一點／請面向鏡頭／請增加光線…）。
  const qualityOk = calibration.quality.text === "良好" || calibration.quality.text === "距離適中";
  hintText.textContent = suggestion || (qualityOk ? "已偵測到人臉" : calibration.quality.text);
  statusText.textContent =
    decision.key === "pending"
      ? `穩定判斷中：${decision.reason}`
      : `目前判斷：${displayLabel}。${decision.confidenceLevel}。`;
}

function getDisplayLabel(decision) {
  if (PRIMARY_EMOTIONS.some((item) => item.key === decision.key)) return decision.label;
  if (decision.key === "neutral") return INTERNAL_LABELS.uncertain;
  return decision.label || INTERNAL_LABELS.uncertain;
}

function getConfidenceLevel(confidence) {
  if (confidence < 55) return "不確定";
  if (confidence < 70) return "低信心";
  if (confidence < 85) return "中信心";
  return "高信心";
}

function getTopRawEmotion(percentages) {
  let top = RAW_EMOTIONS[0];
  let topScore = -1;
  for (const item of RAW_EMOTIONS) {
    const score = Number(percentages[item.key] || 0);
    if (score > topScore) {
      top = item;
      topScore = score;
    }
  }
  return { key: top.key, label: top.label, score: topScore };
}

function getTopPrimaryEmotion(scores) {
  let top = PRIMARY_EMOTIONS[0];
  let topScore = -1;
  for (const item of PRIMARY_EMOTIONS) {
    const score = Number(scores[item.key] || 0);
    if (score > topScore) {
      top = item;
      topScore = score;
    }
  }
  return { key: top.key, label: top.label, score: topScore };
}

function updatePrimaryScoreUi(percentages) {
  for (const item of PRIMARY_EMOTIONS) {
    $(`#meter-${item.key}`).style.width = `${percentages[item.key]}%`;
    $(`#score-${item.key}`).textContent = `${percentages[item.key]}%`;
  }
}

function resetDetectionState() {
  state.smoothedRawScores = zeroRawScores();
  state.primaryPercentages = zeroPrimaryScores();
  state.currentDecision = null;
  state.lastScoreSmoothingAt = null;
  state.emotionStabilizer = createEmotionStabilityState();
  state.pendingDecisionKey = "";
  state.pendingDecisionCount = 0;
  state.lastDecisionSwitchAt = 0;
  clearTemporalHistories(state);
  state.lastStableDisplayDecision = null;
  state.lastUiUpdateAt = -Infinity;
  perf.lastCadenceAt = 0; // 停止/暫停後重置節奏估算，避免 FPS 顯示沿用舊值。
  updatePrimaryScoreUi(state.primaryPercentages);
}

function setNoFaceState(message, { preserveReacquire = false } = {}) {
  clearOverlay();
  resetDetectionState();
  if (!preserveReacquire) {
    state.reacquireStabilizer = createReacquireStabilizer();
    state.reacquireHeldSnapshot = null;
  }
  setHumanLabelButtonsDisabled(preserveReacquire);
  emotionLabel.textContent = INTERNAL_LABELS.no_face;
  confidenceLabel.textContent = "--";
  confidenceLevelLabel.textContent = "--";
  auxiliaryLabel.textContent = "無";
  qualityLabel.textContent = "未偵測到人臉";
  hintText.textContent = message;
  statusText.textContent = message === "請按「開始辨識」。" ? message : "未偵測到人臉，請面向鏡頭。";
  state.latestSnapshot = createSnapshot({
    expectedKey: expectedEmotionSelect.value,
    rawScores: zeroRawScores(),
    rawTop: { key: "", label: "", score: 0 },
    decision: {
      key: "no_face",
      label: INTERNAL_LABELS.no_face,
      confidence: "",
      confidenceLevel: "--",
      isUncertain: true,
      auxiliary: "無",
      reason: "未偵測到人臉",
      rawTop: { key: "", label: "", score: 0 },
    },
    quality: { text: "未偵測到人臉", isSideFace: false, multipleFaces: false },
  });
}

// 把 deriveSignals 的原始輸出（校正前的 blendshape 衍生值，0~1）整理成固定鍵集合，
// 作為門檻校準的原始資料來源（待辦#1：用實機分布取代手調門檻）。
function snapshotSignals(signals) {
  const out = {};
  for (const k of SIGNAL_KEYS) out[k] = Number(signals?.[k]) || 0;
  return out;
}

function createSnapshot({ expectedKey, rawScores, rawTop, decision, quality, signals }) {
  const expected = getValidationLabel(expectedKey) || "";
  const finalLabel = getDecisionLabel(decision.key);
  const isCorrect = judgeCorrect(expectedKey, decision.key);

  return {
    timestamp: new Date().toISOString(),
    expectedKey: expectedKey || "",
    expected,
    rawTopKey: rawTop.key || "",
    rawTopLabel: rawTop.label || "",
    finalKey: decision.key,
    finalLabel,
    confidence: decision.confidence,
    confidenceLevel: decision.confidenceLevel,
    isUncertain: Boolean(decision.isUncertain),
    qualityTip: quality.text,
    isCorrect,
    scores: {
      happy: rawScores.happy || 0,
      angry: rawScores.angry || 0,
      sad: rawScores.sad || 0,
      surprised: rawScores.surprised || 0,
      neutral: rawScores.neutral || 0,
    },
    // 校正前的原始訊號（0~1），供離線分析各表情的真實分布。
    signals: snapshotSignals(signals),
    calibrated: Boolean(state.neutralBaseline),
  };
}

function judgeCorrect(expectedKey, finalKey) {
  if (!expectedKey) return "";
  if (expectedKey === "neutral") return finalKey === "neutral";
  return expectedKey === finalKey;
}

function toggleValidationMode() {
  state.validationEnabled = validationToggle.checked;
  if (!state.validationEnabled && state.burstCapturing) stopBurstCapture("驗證模式已關閉");
  updateValidationControls();
}

function updateValidationControls() {
  expectedEmotionSelect.disabled = !state.validationEnabled;
  recordSampleButton.disabled = !state.validationEnabled || state.burstCapturing;
  burstButton.disabled = !state.validationEnabled;
  exportCsvButton.disabled = state.validationSamples.length === 0 || state.burstCapturing;
  clearSamplesButton.disabled = state.validationSamples.length === 0 || state.burstCapturing;
  generateReportButton.disabled = state.validationSamples.length === 0 || state.burstCapturing;

  if (state.burstCapturing) return; // 連拍中：狀態文字由連拍函式管理，不覆蓋。

  if (!state.validationEnabled) {
    validationStatus.textContent =
      state.validationSamples.length > 0
        ? `驗證模式未啟用；目前已有 ${state.validationSamples.length} 筆樣本可匯出或產生報告。`
        : "尚未啟用驗證模式。";
    return;
  }

  validationStatus.textContent = `驗證模式已啟用；目前已記錄 ${state.validationSamples.length} 筆樣本。`;
}

// 共用：把一個 snapshot 收成一筆驗證樣本（標記與正確判定用「按下當時」的 select 值）。
function pushSample(snapshotArg) {
  const expectedKey = expectedEmotionSelect.value || "";
  const snapshot =
    snapshotArg ||
    state.latestSnapshot ||
    createSnapshot({
      expectedKey,
      rawScores: zeroRawScores(),
      rawTop: { key: "", label: "", score: 0 },
      decision: {
        key: "no_face",
        label: INTERNAL_LABELS.no_face,
        confidence: "",
        confidenceLevel: "--",
        isUncertain: true,
        auxiliary: "無",
        reason: "未偵測到人臉",
        rawTop: { key: "", label: "", score: 0 },
      },
      quality: { text: "未偵測到人臉", isSideFace: false, multipleFaces: false },
    });

  state.validationSamples.push({
    ...snapshot,
    timestamp: new Date().toISOString(),
    expectedKey,
    expected: getValidationLabel(expectedKey) || "",
    isCorrect: judgeCorrect(expectedKey, snapshot.finalKey),
  });
  return state.validationSamples.length;
}

function recordValidationSample() {
  if (!state.validationEnabled || state.burstCapturing) return;
  if (!canWriteEmotionRecords()) {
    validationStatus.textContent = "重新穩定中，暫不寫入驗證樣本。";
    return;
  }
  const n = pushSample();
  updateValidationControls();
  updateAccuracyReport();
  validationStatus.textContent = `已記錄第 ${n} 筆樣本。`;
}

// ---- 連拍蒐集：持續每偵測幀記錄一筆，大幅加快門檻校準資料蒐集 ----
function toggleBurstCapture() {
  if (!state.validationEnabled) return;
  if (state.burstCapturing) stopBurstCapture("已停止連拍");
  else startBurstCapture();
}

function startBurstCapture() {
  if (!state.running) {
    validationStatus.textContent = "請先按「開始辨識」並看到鏡頭畫面，再連拍記錄。";
    return;
  }
  state.burstCapturing = true;
  state.burstCount = 0;
  state.burstStartedAt = performance.now();
  burstButton.classList.add("is-capturing");
  burstButton.textContent = "停止連拍 (0)";
  updateValidationControls();
  validationStatus.textContent = "連拍中…擺好表情並保持，再按一次「停止連拍」即結束（每偵測一幀記一筆）。";
}

function stopBurstCapture(reason) {
  if (!state.burstCapturing) return;
  state.burstCapturing = false;
  const n = state.burstCount;
  burstButton.classList.remove("is-capturing");
  burstButton.textContent = "連拍記錄";
  updateValidationControls();
  updateAccuracyReport();
  validationStatus.textContent =
    `${reason || "已停止連拍"}：本次新增 ${n} 筆，目前共 ${state.validationSamples.length} 筆樣本。`;
}

// 由 detectEmotion 的「偵測到有效臉」路徑呼叫：連拍中才記，未偵測到臉的幀不記。
function captureBurstSample() {
  if (!state.burstCapturing || !state.validationEnabled) return;
  if (!canWriteEmotionRecords()) return;
  pushSample(state.latestSnapshot);
  state.burstCount += 1;
  burstButton.textContent = `停止連拍 (${state.burstCount})`;
  const elapsed = performance.now() - state.burstStartedAt;
  if (state.burstCount >= BURST_MAX_SAMPLES || elapsed >= BURST_MAX_MS) {
    stopBurstCapture("已達連拍上限");
  }
}

function exportValidationCsv() {
  if (state.validationSamples.length === 0) return;
  const csvText = buildCsv(state.validationSamples);
  const blob = new Blob([`\uFEFF${csvText}`], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `emotion-validation-${APP_VERSION}-${formatDateForFilename(new Date())}.csv`;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  window.__lastEmotionCsv = csvText;
  validationStatus.textContent = `已匯出 ${state.validationSamples.length} 筆樣本 CSV。`;
}

function clearValidationSamples() {
  state.validationSamples = [];
  window.__lastEmotionCsv = "";
  accuracyReportText.textContent = "尚無樣本。";
  updateValidationControls();
}

function buildCsv(samples) {
  const headers = [
    "時間",
    "人工標記表情",
    "AI 原始最高情緒",
    "AI 最終判斷",
    "happy 分數",
    "angry 分數",
    "sad 分數",
    "surprised 分數",
    "neutral 分數",
    "信心等級",
    "是否不確定",
    "品質提示",
    "是否正確",
    // ↓ v16-6-4 追加：門檻校準用的原始訊號（0~1，校正前）。前 13 欄維持不變以向後相容。
    "已個人校正",
    ...SIGNAL_KEYS.map((k) => `sig_${k}`),
  ];

  const round4 = (x) => Math.round((Number(x) || 0) * 10000) / 10000;
  const rows = samples.map((sample) => [
    sample.timestamp,
    sample.expected,
    sample.rawTopLabel,
    sample.finalLabel,
    sample.scores.happy,
    sample.scores.angry,
    sample.scores.sad,
    sample.scores.surprised,
    sample.scores.neutral,
    sample.confidenceLevel,
    sample.isUncertain ? "是" : "否",
    sample.qualityTip,
    sample.isCorrect === "" ? "" : sample.isCorrect ? "是" : "否",
    sample.calibrated ? "是" : "否",
    ...SIGNAL_KEYS.map((k) => round4(sample.signals?.[k])),
  ]);

  return [headers, ...rows].map((row) => row.map(csvEscape).join(",")).join("\r\n");
}

function updateAccuracyReport() {
  const report = buildAccuracyReport(state.validationSamples);
  accuracyReportText.textContent = report.text;
}

function buildAccuracyReport(samples) {
  const labeledSamples = samples.filter((sample) => sample.expectedKey);
  if (labeledSamples.length === 0) {
    return { text: "尚無已標記樣本。", metrics: null };
  }

  const lines = [];
  const byExpected = new Map();
  for (const item of VALIDATION_EMOTIONS) {
    byExpected.set(item.key, { label: item.label, total: 0, correct: 0 });
  }

  let uncertainCount = 0;
  let highConfidenceTotal = 0;
  let highConfidenceCorrect = 0;
  let totalCorrect = 0;
  const confusion = new Map();

  for (const sample of labeledSamples) {
    const bucket = byExpected.get(sample.expectedKey);
    if (bucket) {
      bucket.total += 1;
      if (sample.isCorrect === true) bucket.correct += 1;
    }

    if (sample.isCorrect === true) totalCorrect += 1;
    if (sample.isUncertain) uncertainCount += 1;
    if (sample.confidenceLevel === "高信心") {
      highConfidenceTotal += 1;
      if (sample.isCorrect === true) highConfidenceCorrect += 1;
    }

    if (sample.isCorrect === false) {
      const key = `${sample.expected || "未標記"} → ${sample.finalLabel || "空白"}`;
      confusion.set(key, (confusion.get(key) || 0) + 1);
    }
  }

  lines.push(`總樣本：${labeledSamples.length}`);
  lines.push(`總準確率：${formatRate(totalCorrect, labeledSamples.length)}`);
  for (const bucket of byExpected.values()) {
    lines.push(`${bucket.label}正確率：${formatRate(bucket.correct, bucket.total)}`);
  }
  lines.push(`不確定率：${formatRate(uncertainCount, labeledSamples.length)}`);
  lines.push(`高信心樣本準確率：${formatRate(highConfidenceCorrect, highConfidenceTotal)}`);

  const topConfusion = [...confusion.entries()].sort((a, b) => b[1] - a[1])[0];
  lines.push(`最常誤判項目：${topConfusion ? `${topConfusion[0]}（${topConfusion[1]} 次）` : "目前沒有誤判樣本"}`);

  return {
    text: lines.join("\n"),
    metrics: {
      total: labeledSamples.length,
      totalAccuracy: ratio(totalCorrect, labeledSamples.length),
      uncertainRate: ratio(uncertainCount, labeledSamples.length),
      highConfidenceAccuracy: ratio(highConfidenceCorrect, highConfidenceTotal),
    },
  };
}

function formatRate(correct, total) {
  if (!total) return "無樣本";
  return `${Math.round((correct / total) * 100)}% (${correct}/${total})`;
}

function ratio(correct, total) {
  if (!total) return null;
  return correct / total;
}

function csvEscape(value) {
  const text = String(value ?? "");
  if (/[",\r\n]/.test(text)) {
    return `"${text.replaceAll('"', '""')}"`;
  }
  return text;
}

function formatDateForFilename(date) {
  const pad = (value) => String(value).padStart(2, "0");
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    "-",
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join("");
}

function resizeOverlay() {
  const rect = overlay.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  const ratio = window.devicePixelRatio || 1;
  overlay.width = Math.round(rect.width * ratio);
  overlay.height = Math.round(rect.height * ratio);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  clearOverlay();
}

function drawFaceBox(box) {
  resizeOverlay();
  const projected = projectVideoBox(box);

  ctx.lineWidth = 3;
  ctx.strokeStyle = "rgba(255, 255, 255, 0.96)";
  ctx.fillStyle = "rgba(15, 118, 110, 0.14)";
  ctx.beginPath();
  roundedRect(ctx, projected.x, projected.y, projected.width, projected.height, 14);
  ctx.fill();
  ctx.stroke();
}

function projectVideoBox(box) {
  const rect = overlay.getBoundingClientRect();
  const videoWidth = video.videoWidth || rect.width;
  const videoHeight = video.videoHeight || rect.height;
  const scale = Math.max(rect.width / videoWidth, rect.height / videoHeight);
  const renderedWidth = videoWidth * scale;
  const renderedHeight = videoHeight * scale;
  const offsetX = (rect.width - renderedWidth) / 2;
  const offsetY = (rect.height - renderedHeight) / 2;

  return {
    x: offsetX + box.x * scale,
    y: offsetY + box.y * scale,
    width: box.width * scale,
    height: box.height * scale,
  };
}

function roundedRect(context, x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height / 2);
  context.moveTo(x + r, y);
  context.arcTo(x + width, y, x + width, y + height, r);
  context.arcTo(x + width, y + height, x, y + height, r);
  context.arcTo(x, y + height, x, y, r);
  context.arcTo(x, y, x + width, y, r);
  context.closePath();
}

function clearOverlay() {
  const rect = overlay.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  ctx.clearRect(0, 0, rect.width, rect.height);
}

function stopApp(options = {}) {
  state.running = false;
  state.pausedForHidden = false;
  state.calibratingNeutral = false;
  state.calibrationSession = null;
  state.warmupEndsAt = 0;
  if (state.burstCapturing) stopBurstCapture("辨識已停止");
  calibrateNeutralButton.classList.remove("is-calibrating");
  cancelAnimationFrame(state.animationId);
  stopCameraOnly({ intentional: true });
  clearOverlay();
  resetDetectionState();
  resetDetectBeat();
  startButton.disabled = false;
  stopButton.disabled = true;
  cameraSelect.disabled = false;
  cameraDeviceSelect.disabled = false;

  if (!options.keepStatus) {
    setNoFaceState("已停止。");
    hintText.textContent = `已選擇${getFacingLabel()}`;
    statusText.textContent = "已停止，請按「開始辨識」重新開始。";
  }
}

function stopCameraOnly(options = {}) {
  state.intentionalStop = Boolean(options.intentional);
  if (state.intentionalStop) {
    state.cameraRequestId += 1;
  }
  if (!state.stream) {
    video.srcObject = null;
    rawVideo.srcObject = null;
    return;
  }
  stopStream(state.stream);
  state.stream = null;
  video.srcObject = null;
  rawVideo.srcObject = null;
}

function stopStream(stream) {
  for (const track of stream.getTracks()) {
    track.stop();
  }
}

function setBusy(isBusy) {
  startButton.disabled = isBusy || state.running;
  stopButton.disabled = isBusy ? false : !state.running;
  cameraSelect.disabled = isBusy;
  cameraDeviceSelect.disabled = isBusy;
  startButton.textContent = isBusy ? "準備中" : "開始辨識";
}

async function enumerateCameras() {
  if (!navigator.mediaDevices?.enumerateDevices || !cameraDeviceSelect) return;

  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const cameras = devices.filter((device) => device.kind === "videoinput");
    const currentValue = state.selectedDeviceId || cameraDeviceSelect.value;

    cameraDeviceSelect.innerHTML = "";
    cameraDeviceSelect.append(new Option("自動選擇", ""));

    cameras.forEach((device, index) => {
      const label = device.label || `攝影機 ${index + 1}`;
      cameraDeviceSelect.append(new Option(label, device.deviceId));
    });

    if (currentValue && cameras.some((camera) => camera.deviceId === currentValue)) {
      cameraDeviceSelect.value = currentValue;
      state.selectedDeviceId = currentValue;
    } else {
      cameraDeviceSelect.value = "";
      state.selectedDeviceId = "";
    }

    setDebug(`列出 ${cameras.length} 個攝影機裝置`, getVideoDebug());
  } catch (error) {
    setDebug("列出攝影機裝置失敗", `${getVideoDebug()}, error=${error?.name || error}`);
  }
}

function waitForVideoMetadata() {
  if (video.videoWidth && video.videoHeight) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    const done = () => {
      video.removeEventListener("loadedmetadata", done);
      video.removeEventListener("resize", done);
      resolve();
    };
    video.addEventListener("loadedmetadata", done, { once: true });
    video.addEventListener("resize", done, { once: true });
    setTimeout(done, 1600);
  });
}

function withTimeout(promise, timeoutMs, errorMessage) {
  let timerId = 0;
  const timeout = new Promise((_, reject) => {
    timerId = setTimeout(() => reject(new Error(errorMessage)), timeoutMs);
  });

  return Promise.race([promise, timeout]).finally(() => {
    clearTimeout(timerId);
  });
}

function bindStreamEvents(stream) {
  for (const track of stream.getVideoTracks()) {
    track.onended = () => {
      if (!state.running || state.intentionalStop) return;
      recoverCamera("video track ended");
    };
    track.onmute = () => {
      if (!state.running || state.intentionalStop) return;
      setDebug("video track mute", getVideoDebug());
    };
    track.onunmute = () => {
      if (!state.running) return;
      setDebug("video track unmute", getVideoDebug());
    };
  }
}

async function recoverCamera(reason) {
  if (!state.running || state.intentionalStop || state.recoveringCamera || state.cameraStarting) return;

  state.recoveringCamera = true;
  state.recoveryAttempts += 1;
  setDebug(`相機中斷，重新啟動第 ${state.recoveryAttempts} 次`, `${reason}; ${getVideoDebug()}`);
  statusText.textContent = "相機串流中斷，正在重新啟動。";

  if (state.recoveryAttempts > 3) {
    state.recoveringCamera = false;
    statusText.textContent = "相機多次重新啟動失敗，請按「停止」後再重新開始。";
    setDebug("相機恢復失敗次數過多", getVideoDebug());
    return;
  }

  try {
    stopCameraOnly({ intentional: true });
    state.intentionalStop = false;
    await new Promise((resolve) => setTimeout(resolve, 250));
    await startCamera();
    hintText.textContent = "請看向鏡頭";
    statusText.textContent = "偵測中。";
    setDebug("相機已重新啟動", getVideoDebug());
  } catch (error) {
    statusText.textContent = "相機重新啟動失敗，請按「停止」後再重新開始。";
    setDebug("相機恢復失敗", `${getVideoDebug()}, error=${error?.name || error}`);
  } finally {
    state.recoveringCamera = false;
  }
}

function getVideoDebug() {
  const tracks = state.stream ? state.stream.getVideoTracks() : [];
  const trackState = tracks.length ? tracks.map((track) => track.readyState).join(",") : "no-track";
  return `main=${video.videoWidth}x${video.videoHeight}, raw=${rawVideo.videoWidth}x${rawVideo.videoHeight}, ready=${video.readyState}/${rawVideo.readyState}, paused=${video.paused}/${rawVideo.paused}, stream=${state.stream?.active ? "active" : "inactive"}, track=${trackState}, canvas=${overlay.width}x${overlay.height}`;
}

function setDebug(label, detail = getVideoDebug()) {
  if (!debugText) return;
  debugText.textContent = `除錯：${label}；${detail}`;
}

// 偵測流水燈：detectForVideo 每成功跑一次就讓小綠點閃一下。
// 用途——一眼分辨「偵測有跑但沒分數」（燈在閃）還是「偵測根本沒跑」（燈不動）。
function pulseDetectBeat() {
  if (!detectBeat) return;
  detectBeat.classList.add("on");
  clearTimeout(detectBeatTimer);
  detectBeatTimer = window.setTimeout(() => detectBeat.classList.remove("on"), 140);
}

function resetDetectBeat() {
  if (!detectBeat) return;
  clearTimeout(detectBeatTimer);
  detectBeat.classList.remove("on");
}

function setCameraModeClass() {
  cameraFrame.classList.toggle("is-rear", state.facingMode === "environment");
  rawCameraPanel.classList.toggle("is-rear", state.facingMode === "environment");
}

function getFacingLabel() {
  if (state.selectedDeviceId && cameraDeviceSelect.selectedOptions.length) {
    return cameraDeviceSelect.selectedOptions[0].textContent || "指定攝影機";
  }
  return state.facingMode === "environment" ? "後鏡頭" : "前鏡頭";
}

function getDecisionLabel(key) {
  const primary = PRIMARY_EMOTIONS.find((item) => item.key === key);
  if (primary) return primary.label;
  const validation = VALIDATION_EMOTIONS.find((item) => item.key === key);
  if (validation) return validation.label;
  return INTERNAL_LABELS[key] || "";
}

function getValidationLabel(key) {
  return VALIDATION_EMOTIONS.find((item) => item.key === key)?.label || "";
}

function zeroRawScores() {
  return Object.fromEntries(RAW_EMOTIONS.map((item) => [item.key, 0]));
}

function zeroPrimaryScores() {
  return Object.fromEntries(PRIMARY_EMOTIONS.map((item) => [item.key, 0]));
}

function sumScores(scores, list) {
  return list.reduce((sum, item) => sum + Number(scores?.[item.key] || 0), 0);
}

function toRoundedPercentages(scores, list) {
  const total = sumScores(scores, list);
  if (total <= 0) return Object.fromEntries(list.map((item) => [item.key, 0]));

  const exact = list.map((item) => {
    const value = ((Number(scores[item.key]) || 0) / total) * 100;
    return {
      key: item.key,
      floor: Math.floor(value),
      remainder: value - Math.floor(value),
    };
  });

  let remainderPoints = 100 - exact.reduce((sum, item) => sum + item.floor, 0);
  exact
    .slice()
    .sort((a, b) => b.remainder - a.remainder)
    .forEach((item) => {
      if (remainderPoints <= 0) return;
      item.floor += 1;
      remainderPoints -= 1;
    });

  return Object.fromEntries(exact.map((item) => [item.key, item.floor]));
}

function appendTip(current, tip) {
  if (!current || current === "無") return tip;
  if (current.includes(tip)) return current;
  return `${current}；${tip}`;
}

function updateIdleNetworkStatus() {
  if (state.running) return;
  if (!navigator.onLine) {
    statusText.textContent = "目前離線；本機封裝的模型可直接載入。";
  }
}

function showError(error) {
  const message = String(error && error.message ? error.message : error);
  noteLastError("啟動失敗", error);
  emotionLabel.textContent = "啟動失敗";
  confidenceLabel.textContent = "--";

  if (message.includes("INSECURE_CAMERA_CONTEXT")) {
    statusText.textContent =
      "手機瀏覽器必須使用 HTTPS 才能開啟相機。請部署到 HTTPS 網址後再用 iPhone Safari 開啟。";
    hintText.textContent = "需要 HTTPS";
    return;
  }

  if (message.includes("UNSUPPORTED_BROWSER")) {
    statusText.textContent = IS_IOS
      ? "此瀏覽器不支援相機功能，請改用 Safari 開啟。"
      : "此瀏覽器不支援相機功能，請改用 Chrome 開啟。";
    hintText.textContent = IS_IOS ? "請改用 Safari 開啟" : "請改用 Chrome 開啟";
    return;
  }

  if (message.includes("MODEL_NOT_CACHED_OFFLINE")) {
    statusText.textContent = "本機離線封裝資源未完整，請重新整理並確認部署包含所有 MediaPipe 檔案。";
    hintText.textContent = "模型資源不完整";
    return;
  }

  if (
    message.includes("NotAllowedError") ||
    message.includes("PermissionDeniedError") ||
    message.includes("Permission")
  ) {
    statusText.textContent =
      "請允許相機權限。Android Chrome 請點網址列左側鎖頭 →「權限」開啟相機；iPhone 請到 Safari 網站設定允許相機，然後重新整理頁面。";
    hintText.textContent = "請允許相機權限";
    return;
  }

  if (message.includes("CAMERA_PERMISSION_TIMEOUT")) {
    statusText.textContent =
      "等待相機授權逾時。請確認沒有其他程式占用相機，並重新按「開始辨識」。";
    hintText.textContent = "等待相機授權";
    setDebug("相機啟動逾時", getVideoDebug());
    return;
  }

  if (message.includes("CAMERA_ALREADY_STARTING")) {
    statusText.textContent = "相機正在啟動，請稍候。";
    hintText.textContent = "相機啟動中";
    return;
  }

  if (message.includes("CAMERA_START_CANCELLED")) {
    statusText.textContent = "相機啟動已取消，請重新按「開始辨識」。";
    hintText.textContent = "已取消";
    return;
  }

  if (message.includes("NotFoundError") || message.includes("OverconstrainedError")) {
    statusText.textContent = `找不到可用的${getFacingLabel()}，請改選其他攝影機或鏡頭。`;
    hintText.textContent = "找不到鏡頭";
    return;
  }

  if (message.includes("AbortError")) {
    statusText.textContent =
      "瀏覽器無法啟動攝影機。請確認實體鏡頭遮罩、Windows/瀏覽器相機權限與其他程式占用狀態。";
    hintText.textContent = "相機啟動失敗";
    return;
  }

  if (message.includes("MODEL_SCRIPT_NOT_READY")) {
    statusText.textContent = "模型載入失敗，請重新整理並確認本機離線封裝完整。";
    hintText.textContent = "模型載入中";
    return;
  }

  statusText.textContent = "啟動失敗，請確認 HTTPS、網路與相機權限後再試一次。";
  hintText.textContent = "啟動失敗";
}

// ===================================================================
// 實機驗收面板（v16-6）
// 全部在裝置端運算：不上傳影像、不呼叫任何外部 API、不重新訓練模型。
// 只讀取既有量測值（perf / caches / navigator）並彙整成可看、可匯出的驗收資訊。
// 註：acceptancePerfTimer 宣告在檔案頂端（initAcceptancePanel 在頂層 init 區即被呼叫，
// 若在此處才用 let 宣告會落入 TDZ，導致頂層執行中斷）。
// ===================================================================

function initAcceptancePanel() {
  // 顯示模式（standalone / browser）變更時更新「加入主畫面」狀態。
  try {
    const mq = window.matchMedia("(display-mode: standalone)");
    const onChange = () => updateStandaloneStatus();
    if (mq.addEventListener) mq.addEventListener("change", onChange);
    else if (mq.addListener) mq.addListener(onChange); // 舊版 Safari
  } catch {}
  // 每秒刷新一次效能讀數（僅在辨識進行中才有意義）。
  acceptancePerfTimer = window.setInterval(() => {
    if (state.running && !state.pausedForHidden) updatePerfReadout();
  }, 1000);
  refreshAcceptancePanel();
}

function isStandalone() {
  const mq =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(display-mode: standalone)").matches;
  return Boolean(mq || navigator.standalone === true);
}

function getDisplayMode() {
  return isStandalone() ? "standalone" : "browser";
}

function setAccValue(el, text, level) {
  if (!el) return;
  el.textContent = text;
  el.classList.remove("ok", "warn", "bad");
  if (level) el.classList.add(level);
}

function refreshAcceptancePanel() {
  updateStandaloneStatus();
  updateNetworkStatus();
  updatePerfReadout();
  refreshOfflineReadiness();
}

function updateNetworkStatus() {
  const online = navigator.onLine !== false;
  setAccValue(accNetwork, online ? "線上" : "離線", online ? null : "warn");
}

function updateStandaloneStatus() {
  if (isStandalone()) {
    setAccValue(accStandalone, "已以 App 模式執行", "ok");
    accStandaloneHint.textContent = "";
    installButton.hidden = true;
    return;
  }
  setAccValue(accStandalone, "尚未加入主畫面", "warn");
  if (IS_IOS) {
    accStandaloneHint.textContent =
      "iPhone Safari：點下方分享鍵 →「加入主畫面」，再從主畫面圖示開啟驗收。";
    installButton.hidden = true;
  } else if (state.installPromptEvent) {
    accStandaloneHint.textContent = "Android Chrome：按「安裝到主畫面」即可安裝。";
    installButton.hidden = false;
  } else {
    accStandaloneHint.textContent = "Android Chrome：⋮ 選單 →「安裝應用程式 / 加入主畫面」。";
    installButton.hidden = true;
  }
}

async function promptInstall() {
  const evt = state.installPromptEvent;
  if (!evt) return;
  installButton.disabled = true;
  try {
    evt.prompt();
    const choice = await evt.userChoice;
    if (choice && choice.outcome === "accepted") {
      acceptanceStatus.textContent = "安裝中…完成後請從主畫面圖示開啟。";
    } else {
      acceptanceStatus.textContent = "已取消安裝。仍可稍後再從面板安裝。";
    }
  } catch {
    acceptanceStatus.textContent = "此瀏覽器無法以按鈕安裝，請改用瀏覽器選單加入主畫面。";
  } finally {
    state.installPromptEvent = null;
    installButton.hidden = true;
    installButton.disabled = false;
    updateStandaloneStatus();
  }
}

// 純函式：依運算/相機/分析器狀態，列出已進入的安全降級模式（便於顯示與單元測試）。
// 純函式不碰 DOM，方便在 Android（與本機）逐項驗證相容性降級是否如預期觸發。
function computeFallbackModes({ delegate, videoWidth, imageLandmarkerState } = {}) {
  const modes = [];
  if (delegate === "CPU") modes.push("CPU 相容");
  if (videoWidth > 0 && videoWidth < 1280) modes.push("低解析度");
  if (imageLandmarkerState === "failed") modes.push("單一分析器");
  return modes;
}

function updatePerfReadout() {
  if (perf.delegate === "CPU") setAccValue(accDelegate, "CPU 相容模式", "warn");
  else if (perf.delegate === "GPU") setAccValue(accDelegate, "GPU", "ok");
  else setAccValue(accDelegate, "--", null);

  // 相機實際解析度（getUserMedia 降級後的真實值）。
  const vw = video.videoWidth || 0;
  const vh = video.videoHeight || 0;
  if (vw > 0) setAccValue(accResolution, `${vw}×${vh}`, vw < 1280 ? "warn" : "ok");
  else setAccValue(accResolution, "--", null);

  // 降級模式彙整：CPU 相容 / 低解析度 / 單一分析器（IMAGE landmarker 建立失敗）。
  const modes = computeFallbackModes({
    delegate: perf.delegate,
    videoWidth: vw,
    imageLandmarkerState,
  });
  setAccValue(accFallback, modes.length ? modes.join("、") : "無", modes.length ? "warn" : "ok");

  if (perf.inferEma > 0) {
    const ms = Math.round(perf.inferEma);
    setAccValue(accInfer, `${ms} ms`, ms > 230 ? "warn" : null);
  } else {
    setAccValue(accInfer, "--", null);
  }

  if (perf.fpsEma > 0) {
    const fps = Math.round((1000 / perf.fpsEma) * 10) / 10;
    setAccValue(accFps, `${fps.toFixed(1)} fps`, fps < 4 ? "warn" : null);
  } else {
    setAccValue(accFps, "--", null);
  }

  updateDiagnosticsPanel(); // 診斷面板跟著每秒讀數一起刷新
}

// ---- v16-6-11 診斷資訊面板 ----
function initDiagnosticsPanel() {
  exportDiagnosticsButton.addEventListener("click", exportDiagnostics);
  exportTransitionCsvButton.addEventListener("click", exportTransitionCsv);
  updateDiagnosticsPanel();
}

function summarizeTrackSettings(s) {
  if (!s) return "--";
  const parts = [];
  if (s.width) parts.push(`${s.width}×${s.height}`);
  if (s.frameRate) parts.push(`@${Math.round(s.frameRate)}fps`);
  if (s.facingMode) parts.push(s.facingMode);
  if (s.deviceId) parts.push(`id:${String(s.deviceId).slice(0, 8)}…`);
  return parts.join(" ") || "--";
}

function updateDiagnosticsPanel() {
  try {
    diagVersion.textContent = APP_VERSION;
    diagDelegate.textContent = perf.delegate;
    diagCameraMode.textContent = state.cameraModeLabel || "--";
    diagCache.textContent = CACHE_NAME;
    diagRequested.textContent = state.requestedConstraints
      ? JSON.stringify(state.requestedConstraints)
      : "--";
    diagActual.textContent = summarizeTrackSettings(state.trackSettings);
    const p50 = computePercentile(perf.latencies, 50);
    const p95 = computePercentile(perf.latencies, 95);
    diagLatency.textContent = p50 != null ? `${Math.round(p50)} / ${Math.round(p95)} ms` : "--";
    diagFps.textContent = perf.fpsEma > 0 ? `${(1000 / perf.fpsEma).toFixed(1)}` : "--";
    diagLastError.textContent = state.lastError ? state.lastError.message : "無";
    diagFallbacks.textContent = state.fallbackHistory.length
      ? state.fallbackHistory.map((f) => `${f.t.slice(11, 19)} ${f.event}`).join("\n")
      : "無";
  } catch {}
}

function createSessionDiagnostics(now = Date.now()) {
  return {
    startedAt: Number(now) || 0,
    events: [],
    frameCount: 0,
    qualitySum: 0,
    qualitySamples: 0,
    confidenceSum: 0,
    confidenceSamples: 0,
    qualityIssueCounts: {},
    inferenceLatenciesMs: [],
    lateInferenceFrameCount: 0,
    droppedInferenceOpportunityCount: 0,
    lastEventStateByType: {},
    transitionEventCount: 0,
    emotionState: "",
    emotionSwitchCount: 0,
    faceLostCount: 0,
    reacquireCount: 0,
    lastFaceLostAtMs: null,
    reacquireLatenciesMs: [],
  };
}

function recordSessionEvent(session, event = {}) {
  const next = {
    ...session,
    events: Array.isArray(session?.events) ? session.events.map((entry) => ({ ...entry })) : [],
    qualityIssueCounts: { ...(session?.qualityIssueCounts || {}) },
    // Inference timings can grow for the full session. Events never modify them,
    // so retain the array instead of copying the complete history per event.
    inferenceLatenciesMs: Array.isArray(session?.inferenceLatenciesMs) ? session.inferenceLatenciesMs : [],
    lastEventStateByType: { ...(session?.lastEventStateByType || {}) },
    reacquireLatenciesMs: [...(session?.reacquireLatenciesMs || [])],
  };
  const type = String(event.type || "").slice(0, 40);
  const eventState = String(event.state || "").slice(0, 80);
  if (!type) return next;
  if (next.lastEventStateByType[type] === eventState) return next;
  const safe = { type, state: eventState, atMs: Math.max(0, Number(event.now || 0) - Number(next.startedAt || 0)) };
  for (const [key, value] of Object.entries(event.details || {})) {
    if (typeof value === "string") safe[key] = value.slice(0, 120);
    else if (typeof value === "number" && Number.isFinite(value)) safe[key] = value;
    else if (typeof value === "boolean") safe[key] = value;
  }
  next.lastEventStateByType[type] = eventState;
  next.transitionEventCount = Number(next.transitionEventCount || 0) + 1;
  if (type === "emotion") {
    if (next.emotionState && next.emotionState !== eventState) {
      next.emotionSwitchCount = Number(next.emotionSwitchCount || 0) + 1;
    }
    next.emotionState = eventState;
  } else if (type === "face" && eventState === "lost") {
    next.faceLostCount = Number(next.faceLostCount || 0) + 1;
    next.lastFaceLostAtMs = safe.atMs;
  } else if (type === "face" && eventState === "reacquired") {
    next.reacquireCount = Number(next.reacquireCount || 0) + 1;
    if (next.lastFaceLostAtMs != null && Number.isFinite(Number(next.lastFaceLostAtMs))) {
      safe.reacquireLatencyMs = Math.max(0, safe.atMs - Number(next.lastFaceLostAtMs));
      next.reacquireLatenciesMs.push(safe.reacquireLatencyMs);
      next.lastFaceLostAtMs = null;
    }
  }
  next.events.push(safe);
  while (next.events.length > 200) next.events.shift();
  return next;
}

function recordSessionInference(session, timing = {}) {
  const next = {
    ...session,
    events: Array.isArray(session?.events) ? session.events.map((entry) => ({ ...entry })) : [],
    qualityIssueCounts: { ...(session?.qualityIssueCounts || {}) },
    // Keep the complete numeric timing series for an exact session P95 without
    // repeatedly copying an ever-growing array on every inference.
    inferenceLatenciesMs: Array.isArray(session?.inferenceLatenciesMs) ? session.inferenceLatenciesMs : [],
    lastEventStateByType: { ...(session?.lastEventStateByType || {}) },
    reacquireLatenciesMs: [...(session?.reacquireLatenciesMs || [])],
  };
  const inferenceMs = Number(timing.inferenceMs);
  const cadenceMs = Number(timing.cadenceMs);
  if (!(Number.isFinite(inferenceMs) && inferenceMs >= 0)) return next;
  next.inferenceLatenciesMs.push(inferenceMs);
  if (Number.isFinite(cadenceMs) && cadenceMs > 0 && inferenceMs > cadenceMs) {
    next.lateInferenceFrameCount = Number(next.lateInferenceFrameCount || 0) + 1;
    next.droppedInferenceOpportunityCount =
      Number(next.droppedInferenceOpportunityCount || 0) + Math.max(0, Math.floor(inferenceMs / cadenceMs) - 1);
  }
  return next;
}

function accumulateSessionFrame(session, frame = {}) {
  const next = recordSessionInference(session, frame);
  next.frameCount = Number(next.frameCount || 0) + 1;
  if (Number.isFinite(Number(frame.faceQuality))) {
    next.qualitySum = Number(next.qualitySum || 0) + Number(frame.faceQuality);
    next.qualitySamples = Number(next.qualitySamples || 0) + 1;
  }
  if (Number.isFinite(Number(frame.confidence))) {
    next.confidenceSum = Number(next.confidenceSum || 0) + Number(frame.confidence);
    next.confidenceSamples = Number(next.confidenceSamples || 0) + 1;
  }
  for (const flag of frame.qualityFlags || []) {
    const key = String(flag).slice(0, 40);
    next.qualityIssueCounts[key] = Number(next.qualityIssueCounts[key] || 0) + 1;
  }
  return next;
}

function buildSessionSummary(session, now = Date.now()) {
  const events = Array.isArray(session?.events) ? session.events : [];
  const count = (type, state) => events.filter((event) => event.type === type && event.state === state).length;
  const round = (value) => Math.round(value * 1000) / 1000;
  const inferenceLatencies = (session?.inferenceLatenciesMs || []).map(Number).filter(Number.isFinite);
  const reacquireLatencies = Array.isArray(session?.reacquireLatenciesMs)
    ? session.reacquireLatenciesMs.map(Number).filter(Number.isFinite)
    : events
      .filter((event) => event.type === "face" && event.state === "reacquired" && Number.isFinite(Number(event.reacquireLatencyMs)))
      .map((event) => Number(event.reacquireLatencyMs));
  const emotionStates = events.filter((event) => event.type === "emotion");
  return {
    durationMs: Math.max(0, Number(now || 0) - Number(session?.startedAt || 0)),
    frameCount: Number(session?.frameCount || 0),
    averageFaceQuality: session?.qualitySamples ? round(Number(session.qualitySum || 0) / session.qualitySamples) : null,
    averageConfidence: session?.confidenceSamples ? round(Number(session.confidenceSum || 0) / session.confidenceSamples) : null,
    faceLostCount: Number.isFinite(Number(session?.faceLostCount)) ? Number(session.faceLostCount) : count("face", "lost"),
    reacquireCount: Number.isFinite(Number(session?.reacquireCount)) ? Number(session.reacquireCount) : count("face", "reacquired"),
    emotionSwitchCount: Number.isFinite(Number(session?.emotionSwitchCount)) ? Number(session.emotionSwitchCount) : Math.max(0, emotionStates.length - 1),
    inferenceMeanMs: inferenceLatencies.length ? round(inferenceLatencies.reduce((sum, value) => sum + value, 0) / inferenceLatencies.length) : null,
    inferenceP95Ms: inferenceLatencies.length ? round(computePercentile(inferenceLatencies, 95)) : null,
    lateInferenceFrameCount: Number(session?.lateInferenceFrameCount || 0),
    droppedInferenceOpportunityCount: Number(session?.droppedInferenceOpportunityCount || 0),
    reacquireLatencyLastMs: reacquireLatencies.length ? reacquireLatencies[reacquireLatencies.length - 1] : null,
    reacquireLatencyMeanMs: reacquireLatencies.length ? round(reacquireLatencies.reduce((sum, value) => sum + value, 0) / reacquireLatencies.length) : null,
    reacquireLatencyP95Ms: reacquireLatencies.length ? round(computePercentile(reacquireLatencies, 95)) : null,
    qualityIssueCounts: { ...(session?.qualityIssueCounts || {}) },
    eventCount: Number.isFinite(Number(session?.transitionEventCount)) ? Number(session.transitionEventCount) : events.length,
  };
}

function buildTransitionCsv(events = []) {
  const headers = ["atMs", "type", "state", "confidence", "mouthOnlyActivation", "reacquireLatencyMs"];
  const rows = (Array.isArray(events) ? events : []).map((event) => [
    Number.isFinite(Number(event.atMs)) ? Number(event.atMs) : "",
    String(event.type || ""),
    String(event.state || ""),
    Number.isFinite(Number(event.confidence)) ? Number(event.confidence) : "",
    Number.isFinite(Number(event.mouthOnlyActivation)) ? Number(event.mouthOnlyActivation) : "",
    Number.isFinite(Number(event.reacquireLatencyMs)) ? Number(event.reacquireLatencyMs) : "",
  ]);
  return [headers, ...rows].map((row) => row.map(csvEscape).join(",")).join("\r\n");
}

// 純函式：組診斷報告物件（不碰 DOM，便於測試與匯出）。
function buildDiagnosticsReport(input = {}) {
  return {
    app: "emotion-mvp-diagnostics",
    version: input.version || "",
    cacheName: input.cacheName || "",
    generatedAt: new Date(input.now || Date.now()).toISOString(),
    delegate: input.delegate || "unknown",
    cameraMode: input.cameraMode || "",
    requestedConstraints: input.requestedConstraints || null,
    trackSettings: input.trackSettings || null,
    preflight: input.preflight || null,
    latencyMsP50: input.latencyP50 != null ? Math.round(input.latencyP50) : null,
    latencyMsP95: input.latencyP95 != null ? Math.round(input.latencyP95) : null,
    fps: Number.isFinite(input.fps) && input.fps > 0 ? Math.round(input.fps * 10) / 10 : null,
    lastError: input.lastError || null,
    fallbackHistory: Array.isArray(input.fallbackHistory) ? input.fallbackHistory : [],
    qualityGate: input.qualityGate || null,
    // v16-6-12：最近一幀的偵測診斷（finalConfidence / raw 與平滑分數 / margin / 品質旗標 /
    // 主臉索引 / 臉數 / 不確定原因），Android 實機回報時可直接判讀。
    detection: input.detection || null,
    transitionLog: Array.isArray(input.transitionLog) ? input.transitionLog : [],
    sessionSummary: input.sessionSummary || null,
    policy: {
      stabilityRequiredCount: STABILITY_REQUIRED_COUNT,
      temporalWindowMs: TEMPORAL_WINDOW_MS,
      temporalVoteSlots: TEMPORAL_VOTE_SLOTS,
      uncertainThreshold: FINAL_CONFIDENCE_MIN,
      missClearCount: MISS_CLEAR_COUNT,
      missClearMs: MISS_CLEAR_MS,
    },
  };
}

function exportDiagnostics() {
  try {
    const report = buildDiagnosticsReport({
      version: APP_VERSION,
      cacheName: CACHE_NAME,
      delegate: perf.delegate,
      cameraMode: state.cameraModeLabel,
      requestedConstraints: state.requestedConstraints,
      trackSettings: state.trackSettings,
      preflight: state.preflight,
      latencyP50: computePercentile(perf.latencies, 50),
      latencyP95: computePercentile(perf.latencies, 95),
      fps: perf.fpsEma > 0 ? 1000 / perf.fpsEma : null,
      lastError: state.lastError,
      fallbackHistory: state.fallbackHistory,
      qualityGate: state.lastQualityGate,
      detection: state.lastDetectionDiag,
      transitionLog: state.sessionDiagnostics?.events || [],
      sessionSummary: buildSessionSummary(state.sessionDiagnostics, Date.now()),
    });
    const blob = new Blob([JSON.stringify(report, null, 2)], {
      type: "application/json;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `emotion-diagnostics-${APP_VERSION}-${formatDateForFilename(new Date())}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  } catch {}
}

function exportTransitionCsv() {
  const csv = buildTransitionCsv(state.sessionDiagnostics?.events || []);
  downloadTextFile(
    csv,
    "text/csv;charset=utf-8",
    `emotion-transitions-${APP_VERSION}-${formatDateForFilename(new Date())}.csv`
  );
}

// ---- v16-6-13 共用下載 helper（純本機下載，不上傳） ----
function downloadTextFile(content, mime, filename) {
  try {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    return true;
  } catch {
    return false;
  }
}

// ---- v16-6-13 維護工具 ----
async function clearCachesAndReload() {
  maintenanceStatus.textContent = "正在清除快取…";
  noteFallback("維護：清除快取並重新載入");
  try {
    if ("caches" in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map((key) => caches.delete(key)));
    }
    const reg = await navigator.serviceWorker?.getRegistration?.();
    await reg?.unregister?.();
  } catch (error) {
    noteLastError("清除快取失敗", error);
  }
  window.location.reload();
}

// 重新初始化相機：重用既有啟動流程；未開始辨識時只提示、不破壞任何狀態。
async function reinitCamera() {
  if (!state.running) {
    return { ok: false, message: "尚未開始辨識；請先按「開始辨識」，需要時再重新初始化相機。" };
  }
  try {
    noteFallback("維護：重新初始化相機");
    stopCameraOnly({ intentional: true });
    state.intentionalStop = false;
    await startCamera();
    return { ok: true, message: "相機已重新初始化。" };
  } catch (error) {
    noteLastError("相機重新初始化失敗", error);
    return { ok: false, message: `相機重新初始化失敗（${error?.name || error}），請按「停止」後重新開始。` };
  }
}

// 重新初始化模型：以目前 delegate 重建 landmarker；失敗回明確錯誤訊息（不黑畫面、不拋例外）。
async function reinitModel() {
  const vision = window.MPVision;
  if (!vision) {
    return { ok: false, message: "模型重新初始化失敗：MediaPipe 模組尚未載入，請重新整理並確認本機離線封裝完整。" };
  }
  try {
    noteFallback("維護：重新初始化模型");
    const next = await createFaceLandmarker(vision, perf.delegate === "CPU" ? "CPU" : "GPU");
    try {
      faceLandmarker?.close?.();
    } catch {}
    faceLandmarker = next;
    state.modelBroken = false;
    state.inferErrorCount = 0;
    state.lastDetectOkAt = performance.now();
    return { ok: true, message: `模型已重新初始化（${perf.delegate}）。` };
  } catch (error) {
    noteLastError("模型重新初始化失敗", error);
    return { ok: false, message: "模型重新初始化失敗，請重新整理並確認本機離線封裝完整。" };
  }
}

async function exportMaintenanceState() {
  let cacheKeys = [];
  let offlineMissing = [];
  try {
    if ("caches" in window) cacheKeys = await caches.keys();
  } catch {}
  try {
    offlineMissing = await checkOfflineAssets();
  } catch {}
  const report = buildMaintenanceReport({
    version: APP_VERSION,
    cacheName: CACHE_NAME,
    cacheKeys,
    offlineMissing,
    swState: await getServiceWorkerState(),
    online: navigator.onLine !== false,
  });
  downloadTextFile(
    JSON.stringify(report, null, 2),
    "application/json;charset=utf-8",
    `emotion-maintenance-${APP_VERSION}-${formatDateForFilename(new Date())}.json`
  );
  maintenanceStatus.textContent = "已匯出版本與快取狀態（JSON，僅本機）。";
}

function initMaintenanceTools() {
  clearCacheButton.addEventListener("click", clearCachesAndReload);
  reinitCameraButton.addEventListener("click", async () => {
    reinitCameraButton.disabled = true;
    try {
      const result = await reinitCamera();
      maintenanceStatus.textContent = result.message;
    } finally {
      reinitCameraButton.disabled = false;
    }
  });
  reinitModelButton.addEventListener("click", async () => {
    reinitModelButton.disabled = true;
    try {
      const result = await reinitModel();
      maintenanceStatus.textContent = result.message;
    } finally {
      reinitModelButton.disabled = false;
    }
  });
  exportMaintenanceButton.addEventListener("click", () => {
    exportMaintenanceState().catch(() => {
      maintenanceStatus.textContent = "匯出失敗，請重試。";
    });
  });
}

// ---- v16-6-13 實機驗收勾選表 ----
function readChecklistState() {
  try {
    const raw = localStorage.getItem(CHECKLIST_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function initChecklistPanel() {
  const saved = readChecklistState();
  for (const item of CHECKLIST_ITEMS) {
    const label = document.createElement("label");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.id = `chk-${item.key}`;
    input.checked = Boolean(saved[item.key]);
    input.addEventListener("change", () => {
      const current = readChecklistState();
      current[item.key] = input.checked;
      try {
        localStorage.setItem(CHECKLIST_STORAGE_KEY, JSON.stringify(current));
      } catch {}
    });
    const text = document.createElement("span");
    text.textContent = item.label;
    label.append(input, text);
    checklistItemsBox.append(label);
  }
  exportChecklistButton.addEventListener("click", exportChecklistReport);
}

function exportChecklistReport() {
  const saved = readChecklistState();
  const items = CHECKLIST_ITEMS.map((item) => ({ ...item, checked: Boolean(saved[item.key]) }));
  const report = buildChecklistReport(items, {
    version: APP_VERSION,
    userAgent: navigator.userAgent || "",
  });
  downloadTextFile(
    JSON.stringify(report, null, 2),
    "application/json;charset=utf-8",
    `emotion-checklist-${APP_VERSION}-${formatDateForFilename(new Date())}.json`
  );
  checklistStatus.textContent = `已匯出驗收報告（${report.checkedCount}/${report.totalCount} 項勾選，僅本機）。`;
}

// ---- v16-6-13 本機測試紀錄（人工確認；不存照片/影片） ----
function loadTestLog() {
  try {
    const raw = localStorage.getItem(TEST_LOG_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) state.testLog = parsed.slice(-TEST_LOG_MAX_ENTRIES);
  } catch {
    state.testLog = [];
  }
}

function persistTestLog() {
  try {
    localStorage.setItem(TEST_LOG_STORAGE_KEY, JSON.stringify(state.testLog));
  } catch {}
}

function updateTestLogStatus(message) {
  testLogStatus.textContent =
    message || (state.testLog.length ? `已有 ${state.testLog.length} 筆測試紀錄（僅存本機）。` : "尚無紀錄。");
}

function recordHumanLabel(labelKey, stabilizer = state.reacquireStabilizer) {
  if (!canWriteEmotionRecords(stabilizer)) {
    updateTestLogStatus("重新穩定中，暫不寫入人工驗證紀錄。");
    return null;
  }
  const item = HUMAN_LABELS.find((l) => l.key === labelKey);
  const entry = buildTestLogEntry({
    version: APP_VERSION,
    userAgent: navigator.userAgent || "",
    delegate: perf.delegate,
    cameraMode: state.cameraModeLabel,
    detection: state.lastDetectionDiag,
    humanLabel: item ? item.label : String(labelKey || ""),
  });
  state.testLog.push(entry);
  if (state.testLog.length > TEST_LOG_MAX_ENTRIES) state.testLog.shift();
  persistTestLog();
  updateTestLogStatus(
    `已記錄第 ${state.testLog.length} 筆：AI=${entry.finalEmotion || "--"}，實際=${entry.humanLabel}。`
  );
  return entry;
}

function initTestLog() {
  loadTestLog();
  for (const item of HUMAN_LABELS) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "secondary";
    button.textContent = item.label;
    button.addEventListener("click", () => recordHumanLabel(item.key));
    humanLabelButtonsBox.append(button);
  }
  exportTestLogJsonButton.addEventListener("click", () => {
    if (state.testLog.length === 0) return updateTestLogStatus("尚無紀錄可匯出。");
    downloadTextFile(
      JSON.stringify(state.testLog, null, 2),
      "application/json;charset=utf-8",
      `emotion-testlog-${APP_VERSION}-${formatDateForFilename(new Date())}.json`
    );
    updateTestLogStatus(`已匯出 ${state.testLog.length} 筆測試紀錄（JSON，僅本機）。`);
  });
  exportTestLogCsvButton.addEventListener("click", () => {
    if (state.testLog.length === 0) return updateTestLogStatus("尚無紀錄可匯出。");
    downloadTextFile(
      "﻿" + testLogToCsv(state.testLog),
      "text/csv;charset=utf-8",
      `emotion-testlog-${APP_VERSION}-${formatDateForFilename(new Date())}.csv`
    );
    updateTestLogStatus(`已匯出 ${state.testLog.length} 筆測試紀錄（CSV，僅本機）。`);
  });
  clearTestLogButton.addEventListener("click", () => {
    state.testLog = [];
    persistTestLog();
    updateTestLogStatus("已清除本機測試紀錄。");
  });
  updateTestLogStatus();
}

function shortAssetName(url) {
  try {
    const u = new URL(url, location.href);
    return u.pathname.split("/").filter(Boolean).pop() || u.pathname;
  } catch {
    return String(url);
  }
}

async function checkOfflineAssets() {
  const required = [...OFFLINE_REQUIRED_ASSETS, ...APP_SHELL_ASSETS];
  const results = await Promise.all(
    required.map(async (asset) => ({ asset, hit: Boolean(await caches.match(asset)) }))
  );
  return results.filter((r) => !r.hit).map((r) => shortAssetName(r.asset));
}

async function refreshOfflineReadiness() {
  if (!("caches" in window)) {
    setAccValue(accOffline, "瀏覽器不支援", "warn");
    return;
  }
  setAccValue(accOffline, "檢查中…", null);
  try {
    const missing = await checkOfflineAssets();
    state.lastOfflineMissing = missing;
    if (missing.length === 0) {
      setAccValue(accOffline, "離線就緒", "ok");
    } else {
      setAccValue(accOffline, "尚未就緒", "bad");
      // 明確列出缺的資源，方便在手機（尤其 Android）上判斷是模型沒進快取還是外殼沒進快取。
      acceptanceStatus.textContent =
        `離線尚未就緒（缺：${missing.join("、")}）。請重新整理，並確認部署包含完整本機 MediaPipe runtime。`;
    }
  } catch {
    setAccValue(accOffline, "無法檢查", "warn");
  }
}

async function getServiceWorkerState() {
  if (!("serviceWorker" in navigator)) return "unsupported";
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg) return "none";
    if (reg.active) return "active";
    if (reg.installing) return "installing";
    if (reg.waiting) return "waiting";
    return "registered";
  } catch {
    return "error";
  }
}

// 純函式：把量測值組成驗收報告物件（便於本機測試，不碰 DOM / 網路）。
function buildAcceptanceReport(input = {}) {
  const now = input.now instanceof Date ? input.now : new Date(input.now || Date.now());
  const round1 = (v) => (Number.isFinite(v) && v > 0 ? Math.round(v * 10) / 10 : null);
  const roundInt = (v) => (Number.isFinite(v) && v > 0 ? Math.round(v) : null);
  return {
    app: "emotion-mvp",
    version: input.version || "",
    generatedAt: now.toISOString(),
    platform: {
      userAgent: input.userAgent || "",
      isIOS: Boolean(input.isIOS),
      isAndroid: Boolean(input.isAndroid),
      language: input.language || "",
      devicePixelRatio: input.devicePixelRatio || null,
      screen: input.screen || null,
    },
    install: {
      standalone: Boolean(input.standalone),
      displayMode: input.displayMode || "browser",
      installPromptAvailable: Boolean(input.installPromptAvailable),
    },
    offline: {
      ready: Boolean(input.offlineReady),
      missingAssets: Array.isArray(input.missingAssets) ? input.missingAssets : [],
      serviceWorker: input.swState || "unknown",
    },
    performance: {
      delegate: input.delegate || "unknown",
      compatibilityModeCpu: input.delegate === "CPU",
      inferEmaMs: roundInt(input.inferEmaMs),
      detectIntervalMs: roundInt(input.intervalMs),
      estimatedFps:
        Number.isFinite(input.fpsEma) && input.fpsEma > 0 ? round1(1000 / input.fpsEma) : null,
    },
    network: {
      online: Boolean(input.online),
    },
  };
}

async function gatherAcceptanceInput() {
  let offlineReady = false;
  let missingAssets = [];
  if ("caches" in window) {
    try {
      missingAssets = await checkOfflineAssets();
      offlineReady = missingAssets.length === 0;
    } catch {}
  }
  return {
    version: APP_VERSION,
    now: new Date(),
    userAgent: navigator.userAgent || "",
    isIOS: IS_IOS,
    isAndroid: IS_ANDROID,
    language: navigator.language || "",
    devicePixelRatio: window.devicePixelRatio || null,
    screen:
      window.screen && window.screen.width
        ? `${window.screen.width}x${window.screen.height}`
        : null,
    standalone: isStandalone(),
    displayMode: getDisplayMode(),
    installPromptAvailable: Boolean(state.installPromptEvent),
    offlineReady,
    missingAssets,
    swState: await getServiceWorkerState(),
    delegate: perf.delegate,
    inferEmaMs: perf.inferEma,
    intervalMs: perf.intervalMs,
    fpsEma: perf.fpsEma,
    online: navigator.onLine !== false,
  };
}

async function exportAcceptanceReport() {
  exportAcceptanceButton.disabled = true;
  try {
    const input = await gatherAcceptanceInput();
    const report = buildAcceptanceReport(input);
    const json = JSON.stringify(report, null, 2);
    const blob = new Blob([json], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `emotion-acceptance-${APP_VERSION}-${formatDateForFilename(new Date())}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    window.__lastAcceptanceReport = report;
    acceptanceStatus.textContent = "已匯出實機驗收報告（JSON，僅本機，不會上傳）。";
  } catch {
    acceptanceStatus.textContent = "匯出驗收報告失敗，請重試。";
  } finally {
    exportAcceptanceButton.disabled = false;
  }
}

window.__emotionAppTestHooks = {
  RAW_EMOTIONS,
  PRIMARY_EMOTIONS,
  VALIDATION_EMOTIONS,
  REACQUIRE_STATES,
  createReacquireStabilizer,
  advanceReacquireState,
  areLandmarksStable,
  createReacquireHeldSnapshot,
  CAPTURE_PHASES,
  resolveCapturePhase,
  computeLandmarkIntegrity,
  evaluateCalibrationQuality,
  createBaselineCalibrationSession,
  advanceBaselineCalibration,
  advanceCalibrationMouthHistory,
  createEmotionStabilityState,
  advanceEmotionStability,
  pruneTemporalHistory,
  sampleTemporalHistory,
  clearTemporalHistories,
  computeMouthOnlyActivation,
  applyMouthOnlyGuard,
  createSessionDiagnostics,
  recordSessionEvent,
  recordSessionInference,
  accumulateSessionFrame,
  buildSessionSummary,
  buildTransitionCsv,
  canWriteEmotionRecords,
  normalizeRawScores,
  smoothRawScores,
  calibrateEmotion,
  getConfidenceLevel,
  applyStableDecision,
  estimateYaw,
  estimateYawMP,
  estimatePitchMP,
  estimateRollMP,
  estimateHeadPoseMP,
  MEDIAPIPE_BLENDSHAPE_NAMES,
  EMOTION_BLENDSHAPE_WEIGHTS,
  blendshapesToExpressions,
  blendshapesToWeightedEmotionScores,
  applyBlendshapeNeutralBaseline,
  computeNeutralLock,
  computeSadEvidence,
  pushBlendshapeHistory,
  medianFilterBlendshapes,
  computeHeadPoseTrust,
  holdLowConfidenceDecision,
  shouldUpdateUi,
  deriveSignals,
  signalsToExpressions,
  setBaselineForTest: (b) => { state.neutralBaseline = b; },
  setBlendshapeBaselineForTest: (b) => { state.neutralBlendshapeBaseline = b; },
  setSensitivityForTest: (s) => { state.sensitivity = s; },
  assessFaceQuality,
  toRoundedPercentages,
  buildCsv,
  buildAccuracyReport,
  buildAcceptanceReport,
  computeCadenceEma,
  computeFallbackModes,
  shouldClearOnMiss,
  shouldSwitchToCpu,
  buildCameraCandidates,
  shouldRestartVideo,
  shouldRebuildLandmarker,
  pickPrimaryFaceIndex,
  computeQualityGate,
  computeFaceSizeScore,
  computeCenterScore,
  computeBrightnessScore,
  computePoseScore,
  computeBlurScore,
  computeFinalConfidence,
  computePercentile,
  buildDiagnosticsReport,
  runDevicePreflight,
  computeEmotionMargin,
  pushEmotionHistory,
  medianFilterScores,
  qualityVerdict,
  computeQualityFlags,
  suggestAction,
  getLastDetectionDiag: () => (state.lastDetectionDiag ? { ...state.lastDetectionDiag } : null),
  // v16-6-13 更新提示 / 維護 / 驗收表 / 測試紀錄
  shouldPromptUpdate,
  canReloadForUpdate,
  buildChecklistReport,
  buildMaintenanceReport,
  buildTestLogEntry,
  testLogToCsv,
  reinitCameraForTest: reinitCamera,
  reinitModelForTest: reinitModel,
  recordHumanLabelForTest: recordHumanLabel,
  getTestLog: () => state.testLog.map((entry) => ({ ...entry })),
  CHECKLIST_ITEMS,
  HUMAN_LABELS,
  zeroRawScores,
  zeroPrimaryScores,
  startCameraForTest: startCamera,
  stopCameraForTest: stopCameraOnly,
  detectEmotionForTest: detectEmotion,
  resetDetectionStateForTest: resetDetectionState,
  setRunningForTest: (running) => { state.running = Boolean(running); },
  startNeutralCalibrationForTest: startNeutralCalibration,
  getState: () => ({
    running: state.running,
    modelReady: state.modelReady,
    primaryPercentages: { ...state.primaryPercentages },
    currentDecision: state.currentDecision ? { ...state.currentDecision } : null,
    calibratingNeutral: state.calibratingNeutral,
    calibrationSession: state.calibrationSession
      ? { ...state.calibrationSession, samples: [...state.calibrationSession.samples], blendshapeSamples: [...state.calibrationSession.blendshapeSamples] }
      : null,
    warmupEndsAt: state.warmupEndsAt,
    emotionHistoryLength: state.emotionHistory.length,
    blendshapeHistoryLength: state.blendshapeHistory.length,
    mouthOnlyActivation: state.mouthOnlyActivation,
    mouthOnlyActive: state.mouthOnlyActive,
    latestSnapshot: state.latestSnapshot ? { ...state.latestSnapshot } : null,
    validationSamples: state.validationSamples.map((sample) => ({ ...sample })),
    reacquire: { ...state.reacquireStabilizer, lastLandmarks: null },
  }),
};

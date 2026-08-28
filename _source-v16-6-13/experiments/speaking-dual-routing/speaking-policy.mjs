export const ARTICULATION_BLENDSHAPES = Object.freeze([
  "jawOpen",
  "mouthClose",
  "mouthFunnel",
  "mouthPucker",
  "mouthRollLower",
  "mouthRollUpper",
  "mouthShrugLower",
  "mouthShrugUpper",
  "mouthPressLeft",
  "mouthPressRight",
  "mouthStretchLeft",
  "mouthStretchRight",
  "mouthLowerDownLeft",
  "mouthLowerDownRight",
  "mouthUpperUpLeft",
  "mouthUpperUpRight",
]);

const ARTICULATION_SET = new Set(ARTICULATION_BLENDSHAPES);
const round = (value) => Math.round(value * 1_000_000) / 1_000_000;

function finiteBlendshapeMap(blendshapes) {
  if (!blendshapes || typeof blendshapes !== "object" || Array.isArray(blendshapes)) {
    throw new Error("blendshapes must be an object");
  }
  for (const [name, value] of Object.entries(blendshapes)) {
    if (!Number.isFinite(value)) throw new Error(`Blendshape ${name} must be finite`);
  }
  return blendshapes;
}

const averagePair = (blendshapes, left, right) => round(
  (Number(blendshapes[left] || 0) + Number(blendshapes[right] || 0)) / 2,
);

export function applySpeakingMouthWeight(blendshapes, { isSpeaking = false, mouthWeight = 1 } = {}) {
  const values = finiteBlendshapeMap(blendshapes);
  if (!Number.isFinite(mouthWeight) || mouthWeight < 0 || mouthWeight > 1) {
    throw new Error("mouthWeight must be a finite value between 0 and 1");
  }
  return Object.fromEntries(Object.entries(values).map(([name, value]) => [
    name,
    isSpeaking && ARTICULATION_SET.has(name) ? round(value * mouthWeight) : value,
  ]));
}

export function computeFacialRegionEvidence(blendshapes) {
  const values = finiteBlendshapeMap(blendshapes);
  const smile = averagePair(values, "mouthSmileLeft", "mouthSmileRight");
  const frown = averagePair(values, "mouthFrownLeft", "mouthFrownRight");
  const press = averagePair(values, "mouthPressLeft", "mouthPressRight");
  const lowerDown = averagePair(values, "mouthLowerDownLeft", "mouthLowerDownRight");
  const eyeSquint = averagePair(values, "eyeSquintLeft", "eyeSquintRight");
  const eyeLookDown = averagePair(values, "eyeLookDownLeft", "eyeLookDownRight");
  const eyeWide = averagePair(values, "eyeWideLeft", "eyeWideRight");
  const browDown = averagePair(values, "browDownLeft", "browDownRight");
  const browOuterUp = averagePair(values, "browOuterUpLeft", "browOuterUpRight");
  const browInnerUp = Number(values.browInnerUp || 0);
  const cheek = averagePair(values, "cheekSquintLeft", "cheekSquintRight");
  const nose = averagePair(values, "noseSneerLeft", "noseSneerRight");
  const mouth = round(Math.max(
    smile,
    frown,
    press,
    lowerDown,
    Number(values.jawOpen || 0),
    Number(values.mouthPucker || 0),
    Number(values.mouthFunnel || 0),
  ));
  const eye = round(Math.max(eyeSquint, eyeLookDown, eyeWide));
  const brow = round(Math.max(browDown, browInnerUp, browOuterUp));
  return {
    mouth,
    eye,
    brow,
    cheek,
    nose,
    byEmotion: {
      happy: { mouthSmile: smile, cheek, eyeSquint },
      angry: { mouthPress: press, browDown, noseSneer: nose, eyeSquint },
      sad: { mouth: Math.max(frown, lowerDown), browInnerUp, eyeLookDown },
    },
  };
}

function hasCorroboration(key, evidence) {
  if (key === "happy") {
    const happy = evidence.byEmotion.happy;
    return happy.mouthSmile >= 0.4 && (happy.cheek >= 0.3 || happy.eyeSquint >= 0.3);
  }
  if (key === "angry") {
    const angry = evidence.byEmotion.angry;
    return angry.browDown >= 0.4 && (angry.noseSneer >= 0.25 || angry.eyeSquint >= 0.3);
  }
  if (key === "sad") {
    const sad = evidence.byEmotion.sad;
    return sad.browInnerUp >= 0.4 && sad.eyeLookDown >= 0.2;
  }
  return true;
}

export function gateSpeakingDecision({
  decision,
  blendshapes,
  isSpeaking = false,
  currentDecision = null,
} = {}) {
  const original = decision ? { ...decision } : null;
  const evidence = computeFacialRegionEvidence(blendshapes || {});
  const emotionalCandidate = original && ["happy", "angry", "sad"].includes(original.key);
  const blocked = Boolean(isSpeaking && emotionalCandidate && !hasCorroboration(original.key, evidence));
  if (!blocked) {
    return {
      blocked: false,
      decision: original,
      reliableState: currentDecision ? { ...currentDecision } : null,
      evidence,
    };
  }
  return {
    blocked: true,
    decision: {
      ...original,
      key: "uncertain",
      label: "uncertain",
      confidenceLevel: "uncertain",
      isUncertain: true,
      auxiliary: original.auxiliary === "none"
        ? "speaking evidence requires non-mouth support"
        : `${original.auxiliary}; speaking evidence requires non-mouth support`,
      reason: "speaking-mouth-only",
    },
    reliableState: currentDecision ? { ...currentDecision } : null,
    evidence,
  };
}

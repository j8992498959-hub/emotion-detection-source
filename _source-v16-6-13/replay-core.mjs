function finiteValues(values) {
  return values.filter((value) => typeof value === "number" && Number.isFinite(value));
}

function mean(values) {
  const finite = finiteValues(values);
  return finite.length ? finite.reduce((sum, value) => sum + value, 0) / finite.length : null;
}

export function summarizeReplay(
  frames,
  { createReacquireStabilizer, advanceReacquireState, computePercentile } = {}
) {
  if (!Array.isArray(frames) || frames.length === 0) throw new TypeError("Replay frames must be a non-empty array");
  if (typeof createReacquireStabilizer !== "function" || typeof advanceReacquireState !== "function") {
    throw new TypeError("Replay requires the production Re-acquire Stabilizer functions");
  }
  if (typeof computePercentile !== "function") throw new TypeError("Replay requires computePercentile");

  let stabilizer = createReacquireStabilizer();
  let faceLostCount = 0;
  let reacquireCount = 0;
  let emotionSwitchCount = 0;
  let lastAcceptedEmotion = null;
  const timeline = [];

  for (const frame of frames) {
    const step = advanceReacquireState(stabilizer, {
      facePresent: Boolean(frame.facePresent),
      landmarksStable: Boolean(frame.landmarksStable),
    });
    stabilizer = step.stabilizer;
    if (step.faceLostTransition) faceLostCount += 1;
    if (step.reacquireTransition) reacquireCount += 1;

    const emotion = typeof frame.emotion === "string" && frame.emotion ? frame.emotion : null;
    if (step.allowEmotionUpdate && emotion) {
      if (lastAcceptedEmotion && emotion !== lastAcceptedEmotion) emotionSwitchCount += 1;
      lastAcceptedEmotion = emotion;
    }
    timeline.push({
      timestampMs: Number(frame.timestampMs),
      phase: stabilizer.phase,
      stableFrames: stabilizer.stableFrames,
      allowEmotionUpdate: step.allowEmotionUpdate,
      acceptedEmotion: step.allowEmotionUpdate ? emotion : null,
    });
  }

  const timestamps = finiteValues(frames.map((frame) => frame.timestampMs));
  const durationMs = timestamps.length > 1 ? timestamps[timestamps.length - 1] - timestamps[0] : 0;
  const latencies = finiteValues(frames.map((frame) => frame.inferenceMs));
  const quality = finiteValues(frames.map((frame) => frame.faceQuality));
  const confidence = finiteValues(frames.map((frame) => frame.emotionConfidence));

  return {
    fps: durationMs > 0 ? ((frames.length - 1) * 1000) / durationMs : 0,
    inference: {
      mean: mean(latencies),
      p50: computePercentile(latencies, 50),
      p95: computePercentile(latencies, 95),
    },
    faceQuality: mean(quality),
    emotionConfidence: mean(confidence),
    faceLostCount,
    reacquireCount,
    emotionSwitchCount,
    timeline,
  };
}

export const DIMENSIONS = 512;

export function validVector(vector) {
  return Array.isArray(vector) && vector.length === DIMENSIONS &&
    vector.every(value => typeof value === "number" && Number.isFinite(value));
}

function normalize(vector) {
  if (!validVector(vector)) throw new TypeError("Invalid embedding vector");
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  if (!Number.isFinite(norm) || norm === 0) throw new TypeError("Empty embedding vector");
  return vector.map(value => value / norm);
}

export function validateModelInput(reference, drawings) {
  if (!validVector(reference) || !drawings || typeof drawings !== "object" || Array.isArray(drawings)) {
    throw new TypeError("Invalid reference or drawings");
  }
  const rows = Object.entries(drawings);
  if (rows.length < 2 || rows.length > 4 ||
      rows.some(([id, vector]) => !id || !validVector(vector))) {
    throw new TypeError("Invalid drawing vectors");
  }
  normalize(reference);
  for (const [, vector] of rows) normalize(vector);
  return rows;
}

export function rankPairwise(model, reference, rows) {
  const weights = Array.isArray(model?.weights) && model.weights.length === DIMENSIONS &&
    model.weights.every(Number.isFinite) ? model.weights : Array(DIMENSIONS).fill(1);
  const normalizedReference = normalize(reference);
  const ranked = rows.map(([drawing_id, vector]) => {
    const normalizedDrawing = normalize(vector);
    let score = 0;
    for (let i = 0; i < DIMENSIONS; i++) score += weights[i] * normalizedReference[i] * normalizedDrawing[i];
    return { drawing_id, raw_score: score };
  }).sort((a, b) => b.raw_score - a.raw_score);
  const min = Math.min(...ranked.map(item => item.raw_score));
  const max = Math.max(...ranked.map(item => item.raw_score));
  return ranked.map((item, index) => ({
    drawing_id: item.drawing_id,
    rank: index + 1,
    score: max === min ? 50 : Math.round((item.raw_score - min) / (max - min) * 100),
    features: { learned_pairwise_score: Number(item.raw_score.toFixed(6)) }
  }));
}

export function updatePairwiseModel(model, reference, winner, loser) {
  if (![reference, winner, loser].every(validVector)) throw new TypeError("Invalid training vectors");
  const weights = Array.isArray(model?.weights) && model.weights.length === DIMENSIONS &&
    model.weights.every(Number.isFinite) ? [...model.weights] : Array(DIMENSIONS).fill(1);
  const trainedCount = Number.isSafeInteger(model?.trained_count) && model.trained_count >= 0
    ? model.trained_count : 0;
  const normalizedReference = normalize(reference);
  const normalizedWinner = normalize(winner);
  const normalizedLoser = normalize(loser);
  let margin = 0;
  const diff = new Array(DIMENSIONS);
  for (let i = 0; i < DIMENSIONS; i++) {
    diff[i] = normalizedReference[i] * (normalizedWinner[i] - normalizedLoser[i]);
    margin += weights[i] * diff[i];
  }
  const probability = 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, margin))));
  const rate = 0.12 / Math.sqrt(1 + trainedCount / 25);
  for (let i = 0; i < DIMENSIONS; i++) {
    weights[i] = Math.max(-5, Math.min(5,
      weights[i] + rate * ((1 - probability) * diff[i] - 0.0005 * (weights[i] - 1))
    ));
  }
  return { weights, trained_count: trainedCount + 1 };
}

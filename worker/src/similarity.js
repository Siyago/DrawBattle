export function cosineSimilarity(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length === 0 || left.length !== right.length) {
    throw new TypeError("Invalid embedding dimensions");
  }
  let dot = 0, leftNorm = 0, rightNorm = 0;
  for (let i = 0; i < left.length; i++) {
    const a = Number(left[i]), b = Number(right[i]);
    if (!Number.isFinite(a) || !Number.isFinite(b)) throw new TypeError("Non-finite embedding value");
    dot += a * b;
    leftNorm += a * a;
    rightNorm += b * b;
  }
  if (leftNorm === 0 || rightNorm === 0) throw new TypeError("Empty embedding vector");
  return dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm));
}

export function rankEmbeddings(submissions, embeddings) {
  if (!Array.isArray(submissions) || submissions.length < 2 || submissions.length > 4 ||
      !Array.isArray(embeddings) || embeddings.length !== submissions.length + 1) {
    throw new TypeError("Unexpected embedding collection");
  }
  const reference = embeddings[0]?.embedding;
  if (!Array.isArray(reference) || reference.length !== 512) throw new TypeError("Invalid reference embedding");
  return submissions.map((item, index) => {
    const similarity = cosineSimilarity(reference, embeddings[index + 1]?.embedding);
    return {
      drawing_id: item.drawing_id,
      score: Math.round(Math.max(0, Math.min(1, similarity)) * 100),
      similarity,
      features: { semantic_similarity: Number(similarity.toFixed(5)) }
    };
  }).sort((a, b) => b.similarity - a.similarity)
    .map((item, index) => ({
      drawing_id: item.drawing_id,
      rank: index + 1,
      score: item.score,
      features: item.features
    }));
}

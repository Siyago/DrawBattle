const MODEL = "@cf/google/embeddinggemma-2";
const DIMENSIONS = 512;

function pngDataUri(base64) {
  return base64.startsWith("data:image/png;base64,")
    ? base64
    : `data:image/png;base64,${base64}`;
}

function svgDataUri(svg) {
  const bytes = new TextEncoder().encode(svg);
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return `data:image/svg+xml;base64,${btoa(binary)}`;
}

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

export async function rankWithWorkersAI(env, referenceSvg, submissions) {
  if (!env?.AI || typeof env.AI.run !== "function") throw new Error("Workers AI binding is unavailable");
  if (typeof referenceSvg !== "string" || !referenceSvg.startsWith("<svg")) throw new Error("Invalid reference SVG");
  if (!Array.isArray(submissions) || submissions.length < 2 || submissions.length > 4) {
    throw new Error("Expected between two and four drawings");
  }

  const images = [
    svgDataUri(referenceSvg),
    ...submissions.map(item => pngDataUri(item.drawing_png_base64))
  ];
  const messages = images.map(url => [{
    role: "user",
    content: [{ type: "image_url", image_url: { url } }]
  }]);

  const response = await env.AI.run(MODEL, { messages, dimensions: DIMENSIONS });
  const embeddings = response?.data;
  if (!Array.isArray(embeddings) || embeddings.length !== images.length) {
    throw new Error("Workers AI returned an unexpected embedding count");
  }

  const reference = embeddings[0]?.embedding;
  if (!Array.isArray(reference) || reference.length !== DIMENSIONS) {
    throw new Error("Workers AI returned an invalid reference embedding");
  }

  const rankings = submissions.map((item, index) => {
    const embedding = embeddings[index + 1]?.embedding;
    const similarity = cosineSimilarity(reference, embedding);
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

  return {
    rankings,
    ranking_calibrated: false,
    model: "EmbeddingGemma 2 (Workers AI)",
    note: "ترتيب تشابه بصري آلي غير معاير بتفضيلات بشرية."
  };
}

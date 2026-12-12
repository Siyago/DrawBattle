import { initWasm, Resvg } from "@resvg/resvg-wasm";
import resvgWasm from "@resvg/resvg-wasm/index_bg.wasm?module";
import { rankEmbeddings } from "./similarity.js";

const MODEL = "@cf/google/embeddinggemma-2";
const DIMENSIONS = 512;
let resvgReady;

function referenceCanvasSvg(svg) {
  const open = svg.match(/^\s*<svg\b([^>]*)>/i);
  const close = /<\/svg>\s*$/i;
  if (!open || !close.test(svg)) throw new Error("Invalid reference SVG");
  const viewBox = open[1].match(/\bviewBox\s*=\s*["']\s*([\d.+-]+)[ ,]+([\d.+-]+)[ ,]+([\d.+-]+)[ ,]+([\d.+-]+)\s*["']/i);
  if (!viewBox) throw new Error("Reference SVG must define a viewBox");
  const [, minX, minY, rawWidth, rawHeight] = viewBox;
  const width = Number(rawWidth), height = Number(rawHeight);
  if (!(width > 0 && height > 0 && width <= 4096 && height <= 4096)) throw new Error("Invalid reference dimensions");
  const scale = Math.min(512 / width, 512 / height);
  const renderedWidth = width * scale, renderedHeight = height * scale;
  const x = (512 - renderedWidth) / 2, y = (512 - renderedHeight) / 2;
  const inner = svg.replace(/^\s*<svg\b[^>]*>/i, "").replace(close, "");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><rect width="512" height="512" fill="#ffffff"/><svg x="${x}" y="${y}" width="${renderedWidth}" height="${renderedHeight}" viewBox="${minX} ${minY} ${width} ${height}">${inner}</svg></svg>`;
}

async function svgToPngDataUri(svg) {
  if (!resvgReady) resvgReady = initWasm(resvgWasm);
  await resvgReady;
  const png = new Resvg(referenceCanvasSvg(svg), { fitTo: { mode: "width", value: 512 } }).render().asPng();
  let binary = "";
  for (let offset = 0; offset < png.length; offset += 0x8000) {
    binary += String.fromCharCode(...png.subarray(offset, offset + 0x8000));
  }
  return `data:image/png;base64,${btoa(binary)}`;
}

function pngDataUri(base64) {
  return base64.startsWith("data:image/png;base64,")
    ? base64
    : `data:image/png;base64,${base64}`;
}

export async function rankWithWorkersAI(env, referenceSvg, submissions) {
  if (!env?.AI || typeof env.AI.run !== "function") throw new Error("Workers AI binding is unavailable");
  if (typeof referenceSvg !== "string" || !referenceSvg.trimStart().startsWith("<svg")) throw new Error("Invalid reference SVG");
  if (!Array.isArray(submissions) || submissions.length < 2 || submissions.length > 4) {
    throw new Error("Expected between two and four drawings");
  }

  const images = [
    await svgToPngDataUri(referenceSvg),
    ...submissions.map(item => pngDataUri(item.drawing_png_base64))
  ];
  const messages = images.map(url => [{
    role: "user",
    content: [{ type: "image_url", image_url: { url } }]
  }]);

  const response = await env.AI.run(MODEL, { messages, dimensions: DIMENSIONS });
  const embeddings = response?.data?.map(item => item?.embedding);
  const rankings = rankEmbeddings(submissions, response?.data);
  if (!Array.isArray(embeddings) || embeddings.length !== submissions.length + 1 || embeddings.some(vector => !Array.isArray(vector) || vector.length !== DIMENSIONS)) {
    throw new Error("Workers AI returned invalid embedding vectors");
  }
  return {
    rankings,
    training_vectors: { reference: embeddings[0], drawings: Object.fromEntries(submissions.map((item, index) => [item.drawing_id, embeddings[index + 1]])) },
    ranking_calibrated: false,
    model: "EmbeddingGemma 2 (Workers AI)",
    note: "النسبة مؤشر تشابه بصري مستقل مع الصورة الأصلية، وليست نسبة إتقان معايرة."
  };
}

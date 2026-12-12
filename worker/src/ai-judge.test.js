import test from "node:test";
import assert from "node:assert/strict";
import { cosineSimilarity, rankWithWorkersAI } from "./ai-judge.js";

test("cosineSimilarity returns expected similarity", () => {
  assert.equal(cosineSimilarity([1, 0], [1, 0]), 1);
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
});

test("cosineSimilarity rejects mismatched and invalid vectors", () => {
  assert.throws(() => cosineSimilarity([1], [1, 2]), /dimensions/);
  assert.throws(() => cosineSimilarity([0], [1]), /Empty embedding/);
  assert.throws(() => cosineSimilarity([NaN], [1]), /Non-finite/);
});

test("rankWithWorkersAI ranks drawings by reference embedding similarity", async () => {
  const reference = Array(512).fill(0); reference[0] = 1;
  const close = Array(512).fill(0); close[0] = 1;
  const distant = Array(512).fill(0); distant[1] = 1;
  let calledModel, calledInput;
  const env = {
    AI: {
      async run(model, input) {
        calledModel = model; calledInput = input;
        return { data: [reference, close, distant].map(embedding => ({ embedding })) };
      }
    }
  };
  const result = await rankWithWorkersAI(env, '<svg xmlns="http://www.w3.org/2000/svg"></svg>', [
    { drawing_id: "p1", drawing_png_base64: "AAAA" },
    { drawing_id: "p2", drawing_png_base64: "BBBB" }
  ]);
  assert.equal(calledModel, "@cf/google/embeddinggemma-2");
  assert.equal(calledInput.dimensions, 512);
  assert.equal(calledInput.messages.length, 3);
  assert.match(calledInput.messages[0][0].content[0].image_url.url, /^data:image\/svg\+xml;base64,/);
  assert.deepEqual(result.rankings.map(item => item.drawing_id), ["p1", "p2"]);
  assert.equal(result.rankings[0].rank, 1);
  assert.equal(result.rankings[0].score, 100);
  assert.equal(result.ranking_calibrated, false);
});

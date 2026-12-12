import test from "node:test";
import assert from "node:assert/strict";
import { cosineSimilarity, rankEmbeddings } from "./similarity.js";

test("cosineSimilarity returns expected similarity", () => {
  assert.equal(cosineSimilarity([1, 0], [1, 0]), 1);
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
});

test("cosineSimilarity rejects mismatched and invalid vectors", () => {
  assert.throws(() => cosineSimilarity([1], [1, 2]), /dimensions/);
  assert.throws(() => cosineSimilarity([0], [1]), /Empty embedding/);
  assert.throws(() => cosineSimilarity([NaN], [1]), /Non-finite/);
});

test("rankEmbeddings orders drawings by similarity to the reference", () => {
  const reference = Array(512).fill(0); reference[0] = 1;
  const close = Array(512).fill(0); close[0] = 1;
  const distant = Array(512).fill(0); distant[1] = 1;
  const result = rankEmbeddings(
    [{ drawing_id: "p1" }, { drawing_id: "p2" }],
    [reference, close, distant].map(embedding => ({ embedding }))
  );
  assert.deepEqual(result.map(item => item.drawing_id), ["p1", "p2"]);
  assert.equal(result[0].rank, 1);
  assert.equal(result[0].score, 100);
  assert.equal(result[1].score, 0);
});

test("rankEmbeddings rejects incomplete model responses", () => {
  assert.throws(() => rankEmbeddings([{ drawing_id: "p1" }, { drawing_id: "p2" }], []), /Unexpected/);
});

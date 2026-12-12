import test from "node:test";
import assert from "node:assert/strict";
import { rankEmbeddings } from "./similarity.js";

const vector = (index) => {
  const values = Array(512).fill(0);
  values[index] = 1;
  return values;
};

test("scores measure each drawing against the reference, not against other players", () => {
  const reference = vector(0);
  const near = vector(0);
  const far = vector(1);

  const alone = rankEmbeddings([
    { drawing_id: "near" },
    { drawing_id: "far" }
  ], [
    { embedding: reference },
    { embedding: near },
    { embedding: far }
  ]);
  const inGroup = rankEmbeddings([
    { drawing_id: "near" },
    { drawing_id: "far" }
  ], [
    { embedding: reference },
    { embedding: near },
    { embedding: far }
  ]);

  assert.equal(alone[0].score, 100);
  assert.equal(inGroup.find(item => item.drawing_id === "near").score, alone[0].score);
  assert.equal(inGroup.find(item => item.drawing_id === "far").score, 0);
});

test("rankings are ordered by similarity to the original reference", () => {
  const rankings = rankEmbeddings([
    { drawing_id: "far" },
    { drawing_id: "near" },
    { drawing_id: "opposite" }
  ], [
    { embedding: vector(0) },
    { embedding: vector(1) },
    { embedding: vector(0) },
    { embedding: vector(2).map((value, index) => index === 2 ? -1 : value) }
  ]);

  assert.deepEqual(rankings.map(item => item.drawing_id), ["near", "far", "opposite"]);
  assert.deepEqual(rankings.map(item => item.score), [100, 0, 0]);
});

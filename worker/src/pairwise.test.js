import test from "node:test";
import assert from "node:assert/strict";
import { DIMENSIONS, validVector, validateModelInput, rankPairwise, updatePairwiseModel } from "./pairwise.js";

const vector = (index, value = 1) => {
  const result = Array(DIMENSIONS).fill(0);
  result[index] = value;
  return result;
};

test("validVector rejects wrong dimensions and non-finite or non-number values", () => {
  assert.equal(validVector(vector(0)), true);
  assert.equal(validVector([1]), false);
  assert.equal(validVector(vector(0).map((v, i) => i === 0 ? null : v)), false);
  assert.equal(validVector(vector(0).map((v, i) => i === 0 ? Infinity : v)), false);
});

test("validateModelInput requires two to four finite drawing vectors", () => {
  assert.throws(() => validateModelInput(vector(0), { only: vector(0) }), /Invalid drawing/);
  assert.throws(() => validateModelInput(vector(0), { a: vector(0), b: [1] }), /Invalid drawing/);
  assert.equal(validateModelInput(vector(0), { a: vector(0), b: vector(1) }).length, 2);
});

test("rankPairwise is invariant to embedding magnitude", () => {
  const reference = vector(0, 5);
  const result = rankPairwise({ weights: Array(DIMENSIONS).fill(1) }, reference,
    [["near", vector(0, 2)], ["far", vector(1, 100)]]);
  assert.deepEqual(result.map(item => item.drawing_id), ["near", "far"]);
});

test("rankPairwise orders drawings using persisted weights", () => {
  const rows = [["near", vector(0)], ["far", vector(1)]];
  const result = rankPairwise({ weights: Array(DIMENSIONS).fill(1), trained_count: 0 }, vector(0), rows);
  assert.deepEqual(result.map(item => item.drawing_id), ["near", "far"]);
  assert.equal(result[0].rank, 1);
  assert.equal(result[0].score, 100);
});

test("updatePairwiseModel learns in favor of the human-selected winner", () => {
  const model = { weights: Array(DIMENSIONS).fill(1), trained_count: 0 };
  const reference = vector(0); reference[1] = 1;
  const updated = updatePairwiseModel(model, reference, vector(0), vector(1));
  assert.ok(updated.weights[0] > model.weights[0]);
  assert.ok(updated.weights[1] < model.weights[1]);
  assert.equal(updated.trained_count, 1);
  assert.equal(model.trained_count, 0);
});

test("updatePairwiseModel rejects invalid vectors and bounds weights", () => {
  assert.throws(() => updatePairwiseModel({}, vector(0), [1], vector(1)), /Invalid training/);
  assert.throws(() => updatePairwiseModel({}, Array(DIMENSIONS).fill(0), vector(0), vector(1)), /Empty embedding/);
  const result = updatePairwiseModel({ weights: Array(DIMENSIONS).fill(99), trained_count: 0 },
    vector(0), vector(0), vector(1));
  assert.ok(result.weights.every(value => value <= 5 && value >= -5));
});

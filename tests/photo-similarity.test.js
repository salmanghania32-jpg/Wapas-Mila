import test from "node:test";
import assert from "node:assert/strict";
import { histogramSimilarity } from "../public/photo-similarity.js";

test("photo histogram similarity ranks matching coarse colour distributions", () => {
  const redDominant = Array(64).fill(0);
  redDominant[48] = 0.8;
  redDominant[49] = 0.2;
  const similar = Array(64).fill(0);
  similar[48] = 0.7;
  similar[49] = 0.3;
  const blueDominant = Array(64).fill(0);
  blueDominant[3] = 1;

  assert.ok(histogramSimilarity(redDominant, similar) > histogramSimilarity(redDominant, blueDominant));
});

test("invalid or differently sized histograms do not create a match score", () => {
  assert.equal(histogramSimilarity([0, 1], [0, 1]), 0);
  assert.equal(histogramSimilarity(Array(64).fill(-1), Array(64).fill(1)), 0);
  assert.equal(histogramSimilarity(Array(64).fill(1 / 64), Array(64).fill(1 / 64)), 1);
});

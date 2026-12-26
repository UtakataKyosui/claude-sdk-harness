import assert from "node:assert/strict";
import test from "node:test";
import { chunks } from "./chunks.ts";

test("splits a list and keeps the order", () => {
  assert.deepEqual(chunks([], 2), []);
  assert.deepEqual(chunks([1, 2], 2), [[1, 2]]);
  assert.deepEqual(chunks([1, 2, 3], 2), [[1, 2], [3]]);
});

test("refuses a size that is not a positive integer", () => {
  for (const size of [0, -1, 1.5, Number.NaN]) assert.throws(() => chunks([1], size), RangeError);
});

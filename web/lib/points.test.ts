import { test } from "node:test";
import assert from "node:assert/strict";
import { calcPoint, normalizeConf, purchaseQuote, type TaskConf } from "./points.ts";
import { checkLimits, FREE, PAID } from "./limits.ts";

const base: TaskConf = {
  type: "video", style: "photo", noise: -1, scale: 1, inter: 1, color: false, slow: false, frameNum: 145,
};

test("145 frames, no options = 15 (matches bigmp4 screenshot)", () => {
  assert.equal(calcPoint(base), 15);
});

test("rate multipliers stack", () => {
  // 145 * 0.1 * 2.6 * 1.8 * 1.3 = 88.218
  assert.equal(calcPoint({ ...base, scale: 4, inter: 4, color: true }), 89);
  // 145 * 0.1 * 1.3 = 18.85
  assert.equal(calcPoint({ ...base, scale: 2 }), 19);
});

test("float noise does not over-round", () => {
  // 100 * 0.1 * 1.3 = 13.000000000000002 in raw floats
  assert.equal(calcPoint({ ...base, frameNum: 100, scale: 2 }), 13);
});

test("single-frame and zip inputs ignore interpolation and slow", () => {
  const img = normalizeConf({ ...base, type: "gif", frameNum: 1, inter: 4, slow: true });
  assert.equal(img.inter, 1);
  assert.equal(img.slow, false);
  const zip = normalizeConf({ ...base, type: "zip", inter: 2 });
  assert.equal(zip.inter, 1);
  assert.equal(normalizeConf({ ...base, inter: 1, slow: true }).slow, false);
});

test("purchase bonus tiers", () => {
  assert.deepEqual(purchaseQuote(300), { points: 300, usd: 6 });
  assert.deepEqual(purchaseQuote(900), { points: 1080, usd: 18 });
  assert.deepEqual(purchaseQuote(1200), { points: 1560, usd: 24 });
  assert.deepEqual(purchaseQuote(500), { points: 500, usd: 10 });
});

test("free plan limits", () => {
  const file = { bytes: 5_000_000, width: 1920, height: 1080 };
  assert.equal(checkLimits(FREE, file, base), null);
  assert.equal(checkLimits(FREE, { ...file, bytes: 11_000_000 }, base), "oversize");
  assert.equal(checkLimits(FREE, { ...file, width: 3840 }, base), "resolution");
  assert.equal(checkLimits(FREE, file, { ...base, inter: 2 }), "interpolation_locked");
  assert.equal(checkLimits(PAID, { ...file, width: 3840, bytes: 90_000_000 }, { ...base, inter: 4 }), null);
});

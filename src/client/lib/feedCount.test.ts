import test from "node:test";
import assert from "node:assert/strict";
import {
  COUNT_STOPS,
  FEED_SAVE_MAX,
  clampCount,
  parseCount,
  saveEstimate,
  stopIndex,
} from "./feedCount.ts";

const ALL = { images: true, videos: true };
const IMAGES = { images: true, videos: false };
const NONE = { images: false, videos: false };

test("the slider's stops are fine at the low end and reach 500", () => {
  assert.deepEqual(COUNT_STOPS.slice(0, 5), [5, 10, 15, 20, 25]);
  assert.ok(COUNT_STOPS.includes(100) && COUNT_STOPS.includes(250));
  assert.equal(COUNT_STOPS.at(-1), FEED_SAVE_MAX);
  for (let i = 1; i < COUNT_STOPS.length; i++) assert.ok(COUNT_STOPS[i] > COUNT_STOPS[i - 1]);
});

test("a typed count moves the slider to its nearest stop", () => {
  assert.equal(COUNT_STOPS[stopIndex(25)], 25);
  assert.equal(COUNT_STOPS[stopIndex(1)], 5);
  assert.equal(COUNT_STOPS[stopIndex(37)], 35);
  assert.equal(COUNT_STOPS[stopIndex(137)], 125);
  assert.equal(COUNT_STOPS[stopIndex(480)], 500);
});

test("only whole numbers from 1 to 500 are counts", () => {
  assert.equal(parseCount("37"), 37);
  assert.equal(parseCount(" 12.4 "), 12);
  assert.equal(parseCount(500), 500);
  for (const bad of ["", "abc", "0", "501", "-5"]) assert.equal(parseCount(bad), null);
});

test("leaving the box brings the number within the limits", () => {
  assert.equal(clampCount("900", 25), 500);
  assert.equal(clampCount("0", 25), 1);
  assert.equal(clampCount("", 25), 25);
  assert.equal(clampCount(42.6, 25), 43);
});

test("saves of more than 100 posts say how long they take and how much they keep", () => {
  assert.equal(saveEstimate(100, ALL), null);
  assert.equal(saveEstimate(500, IMAGES), "About 30 min and roughly 1 GB");
  assert.equal(saveEstimate(500, ALL), "About 45 min and roughly 2.5 GB");
  assert.equal(saveEstimate(200, NONE), "About 10 min and roughly 10 MB");
  assert.equal(saveEstimate(150, IMAGES), "About 10 min and roughly 300 MB");
});

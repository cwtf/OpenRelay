import { test } from "node:test";
import assert from "node:assert/strict";
import { barsHidden } from "./hideBars.ts";

test("bars hide on scrolling down and show on scrolling up", () => {
  assert.equal(barsHidden(false, 400, 20, 1000), true);
  assert.equal(barsHidden(true, 400, -20, 1000), false);
  // Small moves either way change nothing.
  assert.equal(barsHidden(true, 400, 4, 1000), true);
  assert.equal(barsHidden(true, 400, -4, 1000), true);
  assert.equal(barsHidden(false, 400, 4, 1000), false);
});

test("bars stay near the top, and don't hide without room below", () => {
  assert.equal(barsHidden(true, 20, 20, 1000), false);
  assert.equal(barsHidden(false, 400, 20, 50), false);
  // Already hidden at the end of the list, they stay hidden.
  assert.equal(barsHidden(true, 400, 20, 0), true);
});

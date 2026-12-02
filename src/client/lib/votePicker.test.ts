import { test } from "node:test";
import assert from "node:assert/strict";
import { PICKER_REACH, pickerChoice, pickerPlacement } from "./votePicker.ts";

test("pickerChoice: More until the finger slides far enough up or down", () => {
  assert.equal(pickerChoice(0, 0), "more");
  assert.equal(pickerChoice(10, -20), "more");
  assert.equal(pickerChoice(0, 20), "more");
});

test("pickerChoice: sliding up upvotes and down downvotes, at the buttons too", () => {
  assert.equal(pickerChoice(0, -24), "up");
  assert.equal(pickerChoice(-30, -PICKER_REACH), "up");
  assert.equal(pickerChoice(0, 24), "down");
  assert.equal(pickerChoice(40, PICKER_REACH), "down");
});

test("pickerChoice: well off the picker cancels", () => {
  assert.equal(pickerChoice(120, 0), null);
  assert.equal(pickerChoice(-120, -PICKER_REACH), null);
  assert.equal(pickerChoice(0, -200), null);
  assert.equal(pickerChoice(0, 200), null);
});

test("pickerPlacement: centred on the press when it fits", () => {
  assert.deepEqual(pickerPlacement(200, 400, 400, 800), { x: 200, y: 400 });
});

test("pickerPlacement: moved in from the edges so both arrows show", () => {
  const top = pickerPlacement(2, 10, 400, 800);
  assert.ok(top.x >= 26 + 8);
  assert.ok(top.y - PICKER_REACH - 26 >= 8);
  const bottom = pickerPlacement(398, 795, 400, 800);
  assert.ok(bottom.x <= 400 - 26 - 8);
  assert.ok(bottom.y + PICKER_REACH + 26 <= 800 - 8);
});

test("pickerPlacement: a viewport too small for it centres it", () => {
  assert.deepEqual(pickerPlacement(5, 5, 40, 100), { x: 20, y: 50 });
});

// The pure parts of press-and-slide voting (`usePressVote` in gestures.ts):
// which choice the finger is on, and where the picker sits on screen.

export type PickerChoice = "up" | "more" | "down";

/** Distance (px) from the press point to the up and down buttons' centres. */
export const PICKER_REACH = 56;
/** Vertical travel (px) past which the finger leaves More for an arrow. */
const ZONE = 24;
/** Past these (px) from the press point, letting go does nothing. */
const CANCEL_X = 88;
const CANCEL_Y = PICKER_REACH + 56;

/**
 * The choice under the finger, `dx`/`dy` from where the long press fired, or
 * null when it has left the picker (letting go there cancels).
 */
export const pickerChoice = (dx: number, dy: number): PickerChoice | null => {
  if (Math.abs(dx) > CANCEL_X || Math.abs(dy) > CANCEL_Y) return null;
  if (dy <= -ZONE) return "up";
  if (dy >= ZONE) return "down";
  return "more";
};

/** The picker's half width and half height (px), for keeping it on screen. */
const HALF_W = 26;
const HALF_H = PICKER_REACH + 26;
const MARGIN = 8;

/**
 * Where to centre the picker for a press at (`x`, `y`) in a `width` × `height`
 * viewport: on the press point, moved in just enough to stay on screen.
 * `pickerChoice` measures from this centre, so the buttons stay where they're drawn.
 */
export const pickerPlacement = (
  x: number,
  y: number,
  width: number,
  height: number,
): { x: number; y: number } => {
  const clamp = (value: number, half: number, size: number) =>
    size < 2 * (half + MARGIN)
      ? size / 2
      : Math.min(size - half - MARGIN, Math.max(half + MARGIN, value));
  return { x: clamp(x, HALF_W, width), y: clamp(y, HALF_H, height) };
};

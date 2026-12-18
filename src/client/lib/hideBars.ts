/**
 * Slides a screen's app bar and bottom bar away while its list scrolls down,
 * and back as soon as it scrolls up (`.bars-hidden` on the `.screen`).
 */

/** Scrolled less than this from the top, the bars always show. */
const TOP = 56;
/** Travel in one direction before the bars change. */
const THRESHOLD = 8;
/** Hiding grows the list by both bars' height (53 + 57px); with less room
 *  left below, the browser would clamp the scroll back up and show them. */
const ROOM = 120;

/** Whether the bars should be hidden. `travel` is the distance scrolled in
 *  the current direction (negative is up), `room` what's left below. */
export const barsHidden = (
  hidden: boolean,
  top: number,
  travel: number,
  room: number,
): boolean => {
  if (top < TOP || travel < -THRESHOLD) return false;
  if (travel > THRESHOLD && room > ROOM) return true;
  return hidden;
};

export const installHideBars = (): (() => void) => {
  const seen = new WeakMap<Element, { y: number; travel: number }>();
  const onScroll = (event: Event) => {
    const scroller = event.target;
    if (!(scroller instanceof HTMLElement) || !scroller.classList.contains("scroller")) return;
    const screen = scroller.parentElement;
    if (!screen?.classList.contains("screen")) return;
    const y = scroller.scrollTop;
    const last = seen.get(scroller) ?? { y, travel: 0 };
    const delta = y - last.y;
    const travel = Math.sign(delta) === Math.sign(last.travel) ? last.travel + delta : delta;
    seen.set(scroller, { y, travel });
    const room = scroller.scrollHeight - scroller.clientHeight - y;
    screen.classList.toggle(
      "bars-hidden",
      barsHidden(screen.classList.contains("bars-hidden"), y, travel, room),
    );
  };
  // Scroll doesn't bubble; capturing sees every screen's scroller.
  document.addEventListener("scroll", onScroll, { capture: true, passive: true });
  return () => document.removeEventListener("scroll", onScroll, { capture: true });
};

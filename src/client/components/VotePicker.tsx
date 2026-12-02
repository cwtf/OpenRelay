// Press and slide to vote: hold a post or comment and a small picker opens
// under the finger, Upvote above, More in the middle, Downvote below. Slide to
// one and let go. Letting go on More opens the actions sheet, as a long press
// did before; letting go off the picker, or Escape, does nothing. Things that
// can't be voted on keep the plain long press. Right-click still opens More.

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Vote } from "../../providers/reddit/votes";
import { PICKER_REACH, pickerChoice, pickerPlacement, type PickerChoice } from "../lib/votePicker";
import { Icon } from "./Icon";

/** How long (ms) a press is held before the picker opens; matches useLongPress. */
const DELAY = 460;
/** Movement (px) before the picker opens that turns the press into a scroll or swipe. */
const SLOP = 8;

export type PressVote = {
  current: Vote;
  cast: (direction: Vote) => void;
};

type Open = { x: number; y: number; choice: PickerChoice | null };

const buzz = () => {
  try {
    navigator.vibrate?.(10);
  } catch {
    // Optional.
  }
};

/**
 * A long press that opens the vote picker when `vote` is given, else calls
 * `onLongPress` straight away. Spread `handlers` (it carries a ref) on the
 * pressed element, render `picker`, and call `consumeClick` first in its
 * click handler.
 */
export const usePressVote = (onLongPress: () => void, vote: PressVote | null) => {
  const latest = useRef({ onLongPress, vote });
  useLayoutEffect(() => {
    latest.current = { onLongPress, vote };
  });
  const [open, setOpen] = useState<Open | null>(null);
  const fired = useRef(false);
  const press = useRef<{ id: number; x: number; y: number; el: HTMLElement } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const stop = useRef<(() => void) | null>(null);
  const picking = useRef(false);

  const reset = () => {
    window.clearTimeout(timer.current);
    stop.current?.();
    stop.current = null;
    press.current = null;
  };

  const close = () => {
    picking.current = false;
    document.documentElement.classList.remove("is-vote-picking");
    setOpen(null);
  };

  /** The press has been held: open the picker, or the sheet if there's no vote. */
  const fire = () => {
    const start = press.current;
    window.clearTimeout(timer.current);
    stop.current?.();
    stop.current = null;
    fired.current = true;
    buzz();
    const target = latest.current.vote;
    if (!start || !target) {
      press.current = null;
      latest.current.onLongPress();
      return;
    }
    const centre = pickerPlacement(start.x, start.y, window.innerWidth, window.innerHeight);
    picking.current = true;
    window.getSelection()?.removeAllRanges();
    document.documentElement.classList.add("is-vote-picking");
    setOpen({ ...centre, choice: "more" });
    try {
      start.el.setPointerCapture(start.id);
    } catch {
      // Capture is best-effort.
    }

    let choice: PickerChoice | null = "more";
    const own = (event: PointerEvent) => event.pointerId === start.id;
    // Capture phase on window, ahead of React's root listener: while the
    // picker is open, no swipe, swipe-back or score drag sees the pointer.
    const onMove = (event: PointerEvent) => {
      if (!own(event)) return;
      event.stopPropagation();
      const next = pickerChoice(event.clientX - centre.x, event.clientY - centre.y);
      if (next === choice) return;
      choice = next;
      if (next) buzz();
      setOpen((was) => (was ? { ...was, choice: next } : was));
    };
    const finish = (event: PointerEvent | null, act: boolean) => {
      if (event && !own(event)) return;
      event?.stopPropagation();
      end();
      close();
      press.current = null;
      if (!act || !choice) return;
      const now = latest.current;
      if (choice === "more") now.onLongPress();
      else now.vote?.cast(choice === "up" ? 1 : -1);
    };
    const onUp = (event: PointerEvent) => finish(event, true);
    const onCancel = (event: PointerEvent) => finish(event, false);
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      finish(null, false);
    };
    const block = (event: Event) => event.preventDefault();
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onCancel, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("selectstart", block, true);
    window.addEventListener("contextmenu", block, true);
    const end = () => {
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onCancel, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("selectstart", block, true);
      window.removeEventListener("contextmenu", block, true);
      if (stop.current === end) stop.current = null;
    };
    stop.current = end;
  };

  // A finger that slides while the picker is open must not scroll the feed,
  // and only a non-passive touchmove on the element itself, registered before
  // the touch starts, can stop that (touch-action is fixed at touchstart).
  const ref = useCallback((el: HTMLElement | null) => {
    if (!el) return;
    const onTouchMove = (event: TouchEvent) => {
      if (picking.current && event.cancelable) event.preventDefault();
    };
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    return () => el.removeEventListener("touchmove", onTouchMove);
  }, []);

  useEffect(
    () => () => {
      reset();
      if (picking.current) document.documentElement.classList.remove("is-vote-picking");
    },
    [],
  );

  const handlers = {
    ref,
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
      // Any new press starts over, so a right-click after a long press still opens More.
      fired.current = false;
      if (event.button !== 0 || !event.isPrimary || picking.current) return;
      reset();
      press.current = { id: event.pointerId, x: event.clientX, y: event.clientY, el: event.currentTarget };
      // Movement is watched window-wide: a swipe may capture the pointer on an
      // ancestor, and this element would then never see the drag.
      const watch = (move: PointerEvent) => {
        const start = press.current;
        if (!start || move.pointerId !== start.id) return;
        if (Math.abs(move.clientX - start.x) > SLOP || Math.abs(move.clientY - start.y) > SLOP) reset();
      };
      const cancel = (up: PointerEvent) => {
        if (up.pointerId === press.current?.id) reset();
      };
      window.addEventListener("pointermove", watch, true);
      window.addEventListener("pointerup", cancel, true);
      window.addEventListener("pointercancel", cancel, true);
      stop.current = () => {
        window.removeEventListener("pointermove", watch, true);
        window.removeEventListener("pointerup", cancel, true);
        window.removeEventListener("pointercancel", cancel, true);
      };
      timer.current = window.setTimeout(fire, DELAY);
    },
    onContextMenu: (event: ReactMouseEvent) => {
      event.preventDefault();
      if (fired.current || picking.current) return;
      // A touch held long enough for the browser's own menu: open the picker
      // now. With no press under way it's a right-click or the menu key.
      if (press.current) {
        fire();
        return;
      }
      fired.current = true;
      latest.current.onLongPress();
    },
  };

  /** True if this click ends a long press and should be ignored. */
  const consumeClick = (): boolean => {
    if (!fired.current) return false;
    fired.current = false;
    return true;
  };

  const picker: ReactNode = open
    ? createPortal(
        <div
          className="vote-picker"
          style={{ left: open.x, top: open.y, ["--reach" as string]: `${PICKER_REACH}px` }}
          data-choice={open.choice ?? "none"}
          data-vote={vote?.current ?? 0}
          // Pointer only: keyboard and screen reader users have the vote buttons.
          aria-hidden="true"
        >
          <span className="vote-picker-item is-up">
            <Icon name="up" size={22} />
          </span>
          <span className="vote-picker-item is-more">
            <Icon name="more" size={18} />
          </span>
          <span className="vote-picker-item is-down">
            <Icon name="down" size={22} />
          </span>
        </div>,
        document.body,
      )
    : null;

  return { handlers, consumeClick, picker };
};

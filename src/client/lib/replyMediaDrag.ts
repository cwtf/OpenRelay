import { replyMedia } from "./replyMedia";

/** Capture only the thumbnail gesture. The draft stays untouched until pointerup. */
export function startMediaDrag(
  event: PointerEvent,
  handle: HTMLElement,
  field: HTMLTextAreaElement,
  drop: (at: number) => void,
) {
  if (!event.isPrimary || event.button !== 0 || !document.caretPositionFromPoint) return;
  event.preventDefault();
  const { pointerId, clientX, clientY } = event;
  const touch = event.pointerType === "touch";
  const draft = field.value;
  const media = replyMedia(draft);
  const controller = new AbortController();
  const { signal } = controller;
  const marker = document.createElement("div");
  marker.className = "reply-drop-marker";
  const ghost = handle.cloneNode(true) as HTMLElement;
  ghost.classList.add("reply-drag-ghost");
  ghost.setAttribute("aria-hidden", "true");
  let x = clientX;
  let y = clientY;
  let frame = 0;

  function cancel() {
    controller.abort();
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    ghost.remove();
    marker.remove();
    field.classList.remove("is-drop-target");
    if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
  }

  function target() {
    if (field.value !== draft || document.elementFromPoint(x, y) !== field) return;
    const caret = document.caretPositionFromPoint(x, y);
    if (caret?.offsetNode !== field) return;
    const at = caret.offset;
    if (media.some((item) => at > item.start && at < item.start + item.markdown.length)) return;
    return caret;
  }

  function draw() {
    if (!handle.isConnected || field.value !== draft) return cancel();
    ghost.style.transform = `translate(${x + 12}px, ${y - 54}px)`;
    const box = field.getBoundingClientRect();
    if (document.elementFromPoint(x, y) === field) {
      if (y < box.top + 25) field.scrollTop -= 7;
      if (y > box.bottom - 25) field.scrollTop += 7;
    }
    const caret = target();
    marker.hidden = !caret;
    if (caret) {
      // Chromium gives an empty rectangle on blank lines.
      const rect = caret.getClientRect();
      const left = rect?.height ? rect.left : box.left + field.clientLeft + parseFloat(getComputedStyle(field).paddingLeft);
      const top = rect?.height ? rect.top : y - 9;
      marker.style.transform = `translate(${left}px, ${top}px)`;
      marker.style.height = `${rect?.height || 18}px`;
    }
    frame = requestAnimationFrame(draw);
  }

  function begin() {
    document.body.append(ghost, marker);
    field.classList.add("is-drop-target");
    draw();
  }

  const timer = touch ? window.setTimeout(begin, 320) : undefined;
  handle.setPointerCapture(pointerId);
  handle.addEventListener("pointermove", (move) => {
    if (move.pointerId !== pointerId) return;
    x = move.clientX;
    y = move.clientY;
    if (!ghost.isConnected && Math.hypot(x - clientX, y - clientY) > 7) {
      if (touch) cancel();
      else begin();
    }
  }, { signal });
  handle.addEventListener("pointerup", (up) => {
    if (up.pointerId !== pointerId) return;
    x = up.clientX;
    y = up.clientY;
    const at = ghost.isConnected ? target()?.offset : undefined;
    cancel();
    if (at !== undefined) drop(at);
  }, { signal });
  handle.addEventListener("lostpointercapture", cancel, { signal });
  handle.addEventListener("pointercancel", cancel, { signal });
  window.addEventListener("blur", cancel, { signal });
  window.addEventListener("keydown", (key) => {
    if (key.key !== "Escape") return;
    key.stopPropagation();
    cancel();
  }, { signal, capture: true });
}

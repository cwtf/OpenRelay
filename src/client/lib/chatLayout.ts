export type ChatPosition = { x: number; y: number };
export const clamp = (value: number, max = 1) => Math.max(0, Math.min(value, max));

// The button uses fractions of its travel, so rotation keeps it within reach.
export function chatLayout(w: number, h: number, position: ChatPosition | null) {
  const edge = 10, button = 52, gap = 9;
  const dx = Math.max(1, w - button - 2 * edge);
  const dy = Math.max(1, h - button - 2 * edge);
  const left = edge + (Number.isFinite(position?.x) ? clamp(position!.x) * dx : dx);
  // Start above the reader's bottom toolbar without reserving space for chat.
  const top = edge + (Number.isFinite(position?.y) ? clamp(position!.y) * dy : Math.max(0, dy - 60));
  const width = Math.min(360, w - edge * 2);
  const above = top - edge - gap, below = h - top - button - gap - edge;
  const before = left - width - gap, after = left + button + gap;
  const beside = Math.max(above, below) < 540 && (before >= edge || after + width <= w - edge);
  const height = Math.min(540, beside ? h - edge * 2 : Math.max(above, below));
  return {
    dx, dy, button: { left, top, width: button, height: button },
    panel: {
      width, height,
      left: beside ? (before >= edge ? before : after) :
        edge + clamp(left + (button - width) / 2 - edge, w - width - 2 * edge),
      top: beside ? edge + clamp(top + (button - height) / 2 - edge, h - height - 2 * edge) :
        above >= below ? top - gap - height : top + button + gap,
    },
  };
}

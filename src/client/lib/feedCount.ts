/** How many posts "Save feed for offline" saves: the sheet's slider and number box. */

export const FEED_SAVE_MIN = 1;
export const FEED_SAVE_MAX = 500;
/** Above this, the sheet says how long the save takes and how much it keeps. */
const ESTIMATE_FROM = 100;

/**
 * The slider's stops: fine at the low end, coarser towards 500, so 10 and 25
 * are as easy to reach as 300. The number box takes anything in between.
 */
export const COUNT_STOPS: readonly number[] = [
  ...steps(5, 50, 5),
  ...steps(60, 100, 10),
  ...steps(125, 250, 25),
  ...steps(300, FEED_SAVE_MAX, 50),
];

function steps(from: number, to: number, by: number): number[] {
  const out: number[] = [];
  for (let n = from; n <= to; n += by) out.push(n);
  return out;
}

/** The slider stop nearest `count` (the lower one on a tie). */
export const stopIndex = (count: number): number => {
  let best = 0;
  for (const [index, stop] of COUNT_STOPS.entries())
    if (Math.abs(stop - count) < Math.abs(stopAt(best) - count)) best = index;
  return best;
};

/** The count at slider position `index`. */
export const stopAt = (index: number): number =>
  COUNT_STOPS[Math.min(COUNT_STOPS.length - 1, Math.max(0, index))] ?? FEED_SAVE_MAX;

/** A count typed or stored, as a whole number within the limits; null if it isn't one. */
export const parseCount = (value: string | number): number | null => {
  const n = typeof value === "number" ? value : value.trim() ? Number(value) : NaN;
  if (!Number.isFinite(n)) return null;
  const whole = Math.round(n);
  return whole >= FEED_SAVE_MIN && whole <= FEED_SAVE_MAX ? whole : null;
};

/** `value` brought within the limits, or `fallback` when it isn't a number. */
export const clampCount = (value: string | number, fallback: number): number => {
  const n = typeof value === "number" ? value : value.trim() ? Number(value) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(FEED_SAVE_MAX, Math.max(FEED_SAVE_MIN, Math.round(n)));
};

/*
 * Rough costs of one post, from saving real feeds: the 1.1 s pause and the
 * post with its comments, then what images and a feed's (15 MB at most)
 * video add. Only for a ballpark figure; the progress bar times the real one.
 */
const SECONDS = { text: 1.6, images: 2, videos: 1.5 };
const MB = { text: 0.05, images: 2, videos: 3 };

/**
 * "About 30 min and roughly 1 GB", for a save of more than 100 posts with
 * the images and videos chosen; null for smaller ones.
 */
export const saveEstimate = (
  count: number,
  media: { images: boolean; videos: boolean },
): string | null => {
  if (count <= ESTIMATE_FROM) return null;
  const pick = (cost: typeof SECONDS) =>
    cost.text + (media.images ? cost.images : 0) + (media.videos ? cost.videos : 0);
  const minutes = Math.max(5, Math.ceil((count * pick(SECONDS)) / 60 / 5) * 5);
  const mb = count * pick(MB);
  const size =
    mb >= 1000
      ? `${Number((mb / 1000).toFixed(1))} GB`
      : `${Math.max(10, Math.round(mb / (mb >= 100 ? 50 : 10)) * (mb >= 100 ? 50 : 10))} MB`;
  return `About ${minutes} min and roughly ${size}`;
};

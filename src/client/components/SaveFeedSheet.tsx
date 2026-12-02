import { useState } from "react";
import { usePrefs } from "../app/prefs";
import {
  COUNT_STOPS,
  FEED_SAVE_MAX,
  FEED_SAVE_MIN,
  clampCount,
  parseCount,
  saveEstimate,
  stopAt,
  stopIndex,
} from "../lib/feedCount";
import { plural } from "../lib/format";
import {
  TEXT_ONLY,
  saveFeedOffline,
  stopSaving,
  useSaveProgress,
  type OfflineFeed,
} from "../lib/offline";
import { secondsLeft, timeLeftLabel, type SaveProgress } from "../lib/saveProgress";
import { Icon } from "./Icon";
import { Toggle } from "./SettingsSheet";
import { Sheet, SheetItem } from "./Sheet";

/** "12 of 50 · about 2 min left", or what it's doing before that. */
const progressText = (progress: SaveProgress): string => {
  if (!progress.ids.length) return "Finding posts to save…";
  const left = secondsLeft(progress, Date.now());
  const count = `${progress.done} of ${plural(progress.ids.length, "post")}`;
  return left === null ? count : `${count} · ${timeLeftLabel(left)}`;
};

const RING = 2 * Math.PI * 9;

/** How much is saved, round the drawer row's icon; spinning while picking. */
const ProgressRing = ({ fraction }: { fraction: number | null }) => (
  <svg
    className={`icon progress-ring${fraction === null ? " is-spinning" : ""}`}
    width={24}
    height={24}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2.4}
    aria-hidden
  >
    <circle cx="12" cy="12" r="9" opacity={0.25} />
    <circle
      cx="12"
      cy="12"
      r="9"
      strokeLinecap="round"
      strokeDasharray={`${RING * (fraction ?? 0.25)} ${RING}`}
      transform="rotate(-90 12 12)"
    />
  </svg>
);

/** The drawer's "Save feed for offline" row while a save runs. */
export const SavingItem = ({
  progress,
  onClick,
}: {
  progress: SaveProgress;
  onClick: () => void;
}) => (
  <button type="button" className="drawer-item is-saving" data-ripple onClick={onClick}>
    <ProgressRing
      fraction={progress.ids.length ? progress.done / progress.ids.length : null}
    />
    <span className="label">
      {progress.stopping ? "Stopping…" : "Saving for offline"}
      <span className="hint">{progressText(progress)}</span>
    </span>
  </button>
);

/**
 * The bar at the bottom while a feed (or several posts) is saved: what, how
 * far, the time left, and Stop. Toasts show above it.
 */
export const SaveProgressBar = () => {
  const progress = useSaveProgress();
  if (!progress?.label) return null;
  const { ids, done, stopping } = progress;
  return (
    <div className="save-bar">
      <Icon name="download" size={20} />
      <div className="save-bar-text" role="status">
        <span className="save-bar-title">
          {stopping ? "Stopping…" : `Saving ${progress.label}`}
        </span>
        <span className="save-bar-detail">{progressText(progress)}</span>
      </div>
      {stopping ? null : (
        <button type="button" className="save-bar-stop" data-ripple onClick={stopSaving}>
          Stop
        </button>
      )}
      <div className={`save-bar-track${ids.length ? "" : " is-indeterminate"}`}>
        <span style={ids.length ? { width: `${(done / ids.length) * 100}%` } : undefined} />
      </div>
    </div>
  );
};

/** Opened from that row: the progress again, and Stop. */
export const SavingSheet = ({ onClosed }: { onClosed: () => void }) => {
  const progress = useSaveProgress();
  return (
    <Sheet title="Saving for offline" onClosed={onClosed}>
      {(close) =>
        !progress ? (
          <div className="sheet-section">Finished</div>
        ) : progress.stopping ? (
          <div className="sheet-section">Stopping after this post…</div>
        ) : (
          <SheetItem
            icon="close"
            label="Stop saving"
            hint={`${progressText(progress)}. Posts saved so far are kept.`}
            onClick={() => {
              stopSaving();
              close();
            }}
          />
        )
      }
    </Sheet>
  );
};

/**
 * "Save feed for offline": the feed's next posts that aren't saved yet, as
 * many as chosen, with the images and videos switched on here (a post's own
 * save uses the same choice), or only its text posts.
 */
export const SaveFeedSheet = ({
  title,
  feed,
  onClosed,
}: {
  title: string;
  feed: OfflineFeed;
  onClosed: () => void;
}) => {
  const { prefs, update } = usePrefs();
  const count = parseCount(prefs.offlineFeedCount) ?? 25;
  // What's in the number box, which may be half typed (or out of range).
  const [typed, setTyped] = useState(String(count));
  const typedCount = parseCount(typed);
  const setCount = (next: number) => {
    setTyped(String(next));
    update({ offlineFeedCount: next });
  };
  const media = { images: prefs.offlineImages, videos: prefs.offlineVideos };
  const estimate = saveEstimate(count, media);
  const withMedia =
    media.images && media.videos
      ? "with images and videos"
      : media.images
        ? "with images, without videos"
        : media.videos
          ? "with videos, without images"
          : "without images or videos";
  return (
    <Sheet title={`Save ${title} for offline`} onClosed={onClosed}>
      {(close) => {
        // In the click itself: saving images may ask for permission.
        const run = (save: () => void) => () => {
          close();
          save();
        };
        return (
          <>
            <div className="sheet-section">How many</div>
            <div className="range count-range">
              <input
                type="range"
                min={0}
                max={COUNT_STOPS.length - 1}
                step={1}
                value={stopIndex(count)}
                aria-label="Posts to save"
                aria-valuetext={plural(count, "post")}
                onChange={(event) => setCount(stopAt(Number(event.target.value)))}
              />
              <input
                className="count-input"
                type="number"
                inputMode="numeric"
                min={FEED_SAVE_MIN}
                max={FEED_SAVE_MAX}
                value={typed}
                aria-label="Number of posts to save"
                aria-invalid={typedCount === null}
                onChange={(event) => {
                  setTyped(event.target.value);
                  const next = parseCount(event.target.value);
                  if (next !== null) update({ offlineFeedCount: next });
                }}
                onBlur={() => setCount(clampCount(typed, count))}
              />
            </div>
            <div className={`count-note${typedCount === null ? " is-error" : ""}`}>
              {typedCount === null
                ? `Enter a number from ${FEED_SAVE_MIN} to ${FEED_SAVE_MAX}`
                : estimate
                  ? `${estimate}. Keep OpenRelay open until it's done.`
                  : null}
            </div>
            <div className="sheet-section">Include</div>
            <Toggle
              icon="image"
              label="Images"
              hint="Pictures, galleries, link previews and comment images, up to 40 MB a post"
              value={media.images}
              onChange={(offlineImages) => update({ offlineImages })}
            />
            <Toggle
              icon="play"
              label="Videos"
              hint="Reddit videos with their sound, up to 15 MB each"
              value={media.videos}
              onChange={(offlineVideos) => update({ offlineVideos })}
            />
            <div className="sheet-section">Save</div>
            <SheetItem
              icon="download"
              label="All posts"
              hint={`The next ${plural(count, "post")} you haven't saved, ${withMedia}`}
              onClick={run(() => void saveFeedOffline(feed, count, media, { title }))}
            />
            <SheetItem
              icon="comment"
              label="Text posts only"
              hint={`The next ${plural(count, "text post")} you haven't saved, skipping links, images and videos`}
              onClick={run(
                () => void saveFeedOffline(feed, count, TEXT_ONLY, { title, textPosts: true }),
              )}
            />
          </>
        );
      }}
    </Sheet>
  );
};

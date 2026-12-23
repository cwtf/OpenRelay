/**
 * The viewer's saved GIFs and images (see `savedMedia.ts`), one list for
 * every site.
 */
import { useEffect, useSyncExternalStore } from "react";
import { loadCachedPrefs } from "../app/prefs";
import { mediaAccess, offlineMode } from "./offline";
import { offlineStore } from "./offlineStore";
import { toast } from "./platform";
import { copyInfo, copyVersion, discardCopies, saveCopies, subscribeCopies, watchCopy } from "./savedCopies";
import {
  parseSavedMedia,
  redditHosted,
  savedKey,
  withSaved,
  withoutSaved,
  type SavedMedia,
} from "./savedMedia";
import { readJson, watchKey, writeJson } from "./storage";

const KEY = "saved-media";

let cache: SavedMedia[] | null = null;
let version = 0;
const listeners = new Set<() => void>();

const changed = () => {
  version++;
  listeners.forEach((listener) => listener());
};

watchKey(KEY, () => {
  cache = null;
  changed();
});

export const savedMedia = (): SavedMedia[] =>
  (cache ??= parseSavedMedia(readJson<unknown>(KEY, [])));

const store = (list: SavedMedia[]) => {
  const kept = new Set(list.map(savedKey));
  const removed = savedMedia().filter((item) => !kept.has(savedKey(item)));
  cache = list;
  writeJson(KEY, list);
  void discardCopies(removed).catch(() => toast("Couldn't remove some local files"));
  changed();
};

export const isSaved = (item: SavedMedia): boolean =>
  savedMedia().some((other) => savedKey(other) === savedKey(item));

/** Saves `item`, or forgets it when it's saved already; returns whether it's saved now. */
export const toggleSaved = (item: SavedMedia): boolean => {
  const saved = isSaved(item);
  store(saved ? withoutSaved(savedMedia(), savedKey(item)) : withSaved(savedMedia(), item));
  if (!saved && loadCachedPrefs().keepSavedCopies) downloadCopies([item], false);
  return !saved;
};

/**
 * Adds Reddit's asset ID to an image saved before IDs were kept, when the
 * viewer opens it again; it keeps its place in the list.
 */
export const updateSaved = (item: SavedMedia): void => {
  if (!item.asset) return;
  const list = savedMedia();
  const index = list.findIndex((other) => savedKey(other) === savedKey(item) && !other.asset);
  if (index < 0) return;
  store(list.map((other, i) => (i === index ? { ...other, asset: item.asset! } : other)));
};

export const forgetSaved = (...items: SavedMedia[]): void =>
  store(withoutSaved(savedMedia(), ...items.map(savedKey)));

export const forgetAllSaved = (): void => store([]);

/** The whole list, as Edit as text saves it (see `parseSavedText`). */
export const replaceSaved = (list: SavedMedia[]): void => store(list);

/** Puts a saved item first, where the composer lists it first. */
export const moveSavedToFront = (item: SavedMedia): void => store(withSaved(savedMedia(), item));

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The saved list, re-rendering when it changes. */
export const useSavedMedia = (): SavedMedia[] => {
  useSyncExternalStore(subscribe, () => version);
  return savedMedia();
};

let progress = "";
const canFetch = (item: SavedMedia) =>
  offlineMode ? redditHosted(item) : !item.giphy || loadCachedPrefs().giphyGifs;

/** Request Reddit access synchronously while the save/download click is active. */
export function downloadCopies(items: SavedMedia[], bulk = true) {
  if (!offlineStore() || (bulk && progress)) return;
  const missing = items.filter((item) => !copyInfo(item) && canFetch(item));
  if (!missing.length) return;
  const access = !offlineMode && missing.some(redditHosted) ? mediaAccess() : Promise.resolve(null);
  const report = (done: number) => {
    if (!bulk) return;
    progress = `Saving ${done} of ${missing.length}…`;
    changed();
  };
  report(0);
  void saveCopies(missing, access, (item) => isSaved(item) && canFetch(item), bulk || offlineMode, report)
    .then((failed) => {
      if (bulk) toast(failed ? `Couldn't save ${failed} locally. Links kept.` : "Local copies saved");
      else if (failed) toast("Saved the link only. Retry in Saved GIFs & images.");
    })
    .finally(() => {
      if (bulk) {
        progress = "";
        changed();
      }
    });
}

export function useCopySummary() {
  const items = useSavedMedia();
  useSyncExternalStore(subscribeCopies, copyVersion);
  useEffect(() => {
    const stop = items.map(watchCopy);
    return () => stop.forEach((unsubscribe) => unsubscribe());
  }, [items]);
  const copies = items.map(copyInfo);
  const bytes = copies.reduce((sum, copy) => sum + (copy?.bytes ?? 0), 0);
  const count = copies.filter(Boolean).length;
  const size = bytes < 1048576 ? Math.ceil(bytes / 1024) + " KB" : (bytes / 1048576).toFixed(1) + " MB";
  return {
    summary: `${count} of ${items.length} on this device · ${size}`,
    progress,
    action: offlineMode ? "Recover from offline posts" : "Download missing copies",
    missing: items.some((item) => !copyInfo(item) && canFetch(item)),
    download: () => downloadCopies(items),
  };
}

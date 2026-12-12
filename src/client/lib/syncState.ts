/**
 * Cloud sync: the pure parts. The file kept with a storage service, and the
 * three-way merge of what a device had at its last sync (the base), what it
 * has now (local) and what the service holds now (remote). Removals and
 * additions made anywhere survive, so nothing that changes the lists has to
 * record what it removed.
 */
import { muteKey, parseMuted } from "./muteState.ts";
import {
  SAVED_MEDIA_MAX,
  parseSavedMedia,
  savedKey,
  type SavedMedia,
} from "./savedMedia.ts";

export const SYNC_FORMAT = "openrelay-sync";
export const SYNC_VERSION = 1;
export const SYNC_FILE = "openrelay-sync.json";

/** What's synced. `muted` is keyed by site: `reddit`, or a Lemmy instance's host. */
export type SyncLists = {
  muted: Record<string, string[]>;
  savedMedia: SavedMedia[];
};

export type SyncFile = SyncLists & {
  format: typeof SYNC_FORMAT;
  version: number;
  updatedAt: string;
  /** Which device wrote it, as Settings names it ("Chrome on Windows"). */
  device: string;
};

/** Which lists a device syncs. One turned off is left as it is on both sides. */
export type SyncParts = { muted: boolean; savedMedia: boolean };

const SITE = /^(?:reddit|[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+)$/;
/** A community name on any site, or a hybrid feed's `name@host`. */
const MUTE_NAME = /^[A-Za-z0-9_]{1,50}(?:@[a-z0-9.-]{1,253})?$/i;

export const emptyLists = (): SyncLists => ({ muted: {}, savedMedia: [] });

/** Only valid sites and names, each list as `parseMuted` keeps it; empty sites dropped. */
export function parseMutedSites(value: unknown): Record<string, string[]> {
  const muted: Record<string, string[]> = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return muted;
  for (const [site, names] of Object.entries(value)) {
    if (!SITE.test(site)) continue;
    const list = parseMuted(names).filter((name) => MUTE_NAME.test(name));
    if (list.length) muted[site] = list;
  }
  return muted;
}

export const parseLists = (value: unknown): SyncLists => {
  const entry = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  return { muted: parseMutedSites(entry.muted), savedMedia: parseSavedMedia(entry.savedMedia) };
};

export const buildFile = (lists: SyncLists, device: string, now: number): SyncFile => ({
  format: SYNC_FORMAT,
  version: SYNC_VERSION,
  updatedAt: new Date(now).toISOString(),
  device: device.slice(0, 80),
  muted: lists.muted,
  savedMedia: lists.savedMedia,
});

export type ParsedFile =
  | { kind: "ok"; lists: SyncLists; device: string; updatedAt: number }
  /** Written by a newer OpenRelay: never overwritten. */
  | { kind: "newer" }
  | { kind: "invalid" };

/** The service's file, as text. Anything a device couldn't have saved is dropped. */
export function parseFile(text: string): ParsedFile {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { kind: "invalid" };
  }
  if (!value || typeof value !== "object") return { kind: "invalid" };
  const file = value as Record<string, unknown>;
  if (file.format !== SYNC_FORMAT || typeof file.version !== "number") return { kind: "invalid" };
  if (file.version > SYNC_VERSION) return { kind: "newer" };
  const updatedAt = typeof file.updatedAt === "string" ? Date.parse(file.updatedAt) : NaN;
  return {
    kind: "ok",
    lists: parseLists(file),
    device: typeof file.device === "string" ? file.device.slice(0, 80) : "",
    updatedAt: Number.isFinite(updatedAt) ? updatedAt : 0,
  };
}

/**
 * Whether an item is kept: on either side now, and not removed on either
 * side since the base. Without a base (a first sync) everything is kept.
 */
const keeps = (inBase: boolean, inLocal: boolean, inRemote: boolean, hasBase: boolean) =>
  (inLocal || inRemote) && !(hasBase && inBase && (!inLocal || !inRemote));

/** One site's muted names: local spelling first, sorted as `parseMuted` sorts. */
export function mergeMuted(
  base: readonly string[] | null,
  local: readonly string[],
  remote: readonly string[],
): string[] {
  const set = (list: readonly string[] | null) => new Set((list ?? []).map(muteKey));
  const [inBase, inLocal, inRemote] = [set(base), set(local), set(remote)];
  return parseMuted(
    [...local, ...remote].filter((name) => {
      const key = muteKey(name);
      return keeps(inBase.has(key), inLocal.has(key), inRemote.has(key), base !== null);
    }),
  );
}

/** What syncing this device's muted list with the site's own (Reddit's) changes. */
export type SiteMutePlan = {
  /** Both lists after the sync. */
  merged: string[];
  muteThere: string[];
  unmuteThere: string[];
  addedHere: string[];
  removedHere: string[];
};

const missingFrom = (list: readonly string[], other: readonly string[]): string[] => {
  const keys = new Set(other.map(muteKey));
  return list.filter((name) => !keys.has(muteKey(name)));
};

/**
 * `mergeMuted` against the site's list. When the site listed only part of
 * it (`partial`), a name it left out may still be muted there, so nothing
 * is removed on either side: the lists are combined.
 */
export function planSiteMutes(
  base: readonly string[] | null,
  local: readonly string[],
  remote: readonly string[],
  partial: boolean,
): SiteMutePlan {
  const merged = mergeMuted(partial ? null : base, local, remote);
  return {
    merged,
    muteThere: missingFrom(merged, remote),
    unmuteThere: missingFrom(remote, merged),
    addedHere: missingFrom(merged, local),
    removedHere: missingFrom(local, merged),
  };
}

/** The fuller of two entries for the same item: local's, with what only remote knows. */
const fuller = (local: SavedMedia, remote: SavedMedia): SavedMedia => ({
  ...local,
  ...(!local.asset && remote.asset ? { asset: remote.asset } : {}),
  ...(!local.mp4 && remote.mp4 ? { mp4: remote.mp4 } : {}),
  ...(!local.width && !local.height && remote.width && remote.height
    ? { width: remote.width, height: remote.height }
    : {}),
});

/**
 * Saved GIFs and images. Local order is kept (the composer lists them as
 * this device last arranged them); items only remote has are placed among
 * them by when they were saved. The newest `SAVED_MEDIA_MAX` are kept.
 */
export function mergeSaved(
  base: readonly SavedMedia[] | null,
  local: readonly SavedMedia[],
  remote: readonly SavedMedia[],
): SavedMedia[] {
  const keys = (list: readonly SavedMedia[] | null) => new Set((list ?? []).map(savedKey));
  const [inBase, inLocal] = [keys(base), keys(local)];
  const remoteByKey = new Map(remote.map((item) => [savedKey(item), item]));
  const kept = (key: string) =>
    keeps(inBase.has(key), inLocal.has(key), remoteByKey.has(key), base !== null);
  const fromLocal = local
    .filter((item) => kept(savedKey(item)))
    .map((item) => {
      const other = remoteByKey.get(savedKey(item));
      return other ? fuller(item, other) : item;
    });
  const fromRemote = remote
    .filter((item) => !inLocal.has(savedKey(item)) && kept(savedKey(item)))
    .sort((a, b) => b.savedAt - a.savedAt);
  const merged: SavedMedia[] = [];
  let r = 0;
  for (const item of fromLocal) {
    while (r < fromRemote.length && fromRemote[r]!.savedAt > item.savedAt) merged.push(fromRemote[r++]!);
    merged.push(item);
  }
  merged.push(...fromRemote.slice(r));
  return merged.slice(0, SAVED_MEDIA_MAX);
}

export function mergeLists(
  base: SyncLists | null,
  local: SyncLists,
  remote: SyncLists,
): SyncLists {
  const sites = new Set([
    ...Object.keys(base?.muted ?? {}),
    ...Object.keys(local.muted),
    ...Object.keys(remote.muted),
  ]);
  const muted: Record<string, string[]> = {};
  for (const site of [...sites].sort()) {
    const list = mergeMuted(
      base ? (base.muted[site] ?? []) : null,
      local.muted[site] ?? [],
      remote.muted[site] ?? [],
    );
    if (list.length) muted[site] = list;
  }
  return {
    muted,
    savedMedia: mergeSaved(base?.savedMedia ?? null, local.savedMedia, remote.savedMedia),
  };
}

/** How a first sync treats lists on both sides (see the first-sync sheet). */
export type FirstSync = "combine" | "remote" | "local";

export type SyncPlan = {
  /** What this device keeps. */
  local: SyncLists;
  /** What the service gets; also the next base. */
  remote: SyncLists;
};

/**
 * One sync. A part that's turned off stays as each side has it. `first`
 * applies only without a base.
 */
export function planSync(
  base: SyncLists | null,
  local: SyncLists,
  remote: SyncLists | null,
  parts: SyncParts,
  first: FirstSync = "combine",
): SyncPlan {
  const theirs = remote ?? emptyLists();
  const merged =
    base === null && first === "remote"
      ? theirs
      : base === null && first === "local"
        ? local
        : mergeLists(base, local, theirs);
  return {
    local: {
      muted: parts.muted ? merged.muted : local.muted,
      savedMedia: parts.savedMedia ? merged.savedMedia : local.savedMedia,
    },
    remote: {
      muted: parts.muted ? merged.muted : theirs.muted,
      savedMedia: parts.savedMedia ? merged.savedMedia : theirs.savedMedia,
    },
  };
}

const mutedKeys = (lists: SyncLists): Set<string> =>
  new Set(
    Object.entries(lists.muted).flatMap(([site, names]) => names.map((name) => `${site}\n${muteKey(name)}`)),
  );

export type ListChanges = {
  mutedAdded: number;
  mutedRemoved: number;
  savedAdded: number;
  savedRemoved: number;
};

/** What a sync changed on this device. */
export function listChanges(before: SyncLists, after: SyncLists): ListChanges {
  const count = (a: Set<string>, b: Set<string>) => [...a].filter((key) => !b.has(key)).length;
  const [mutedBefore, mutedAfter] = [mutedKeys(before), mutedKeys(after)];
  const savedBefore = new Set(before.savedMedia.map(savedKey));
  const savedAfter = new Set(after.savedMedia.map(savedKey));
  return {
    mutedAdded: count(mutedAfter, mutedBefore),
    mutedRemoved: count(mutedBefore, mutedAfter),
    savedAdded: count(savedAfter, savedBefore),
    savedRemoved: count(savedBefore, savedAfter),
  };
}

export const changeCount = (changes: ListChanges): number =>
  changes.mutedAdded + changes.mutedRemoved + changes.savedAdded + changes.savedRemoved;

const counted = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "2 muted communities added, 1 GIF or image removed", or "No changes". */
export function describeChanges(changes: ListChanges): string {
  const parts = [
    changes.mutedAdded && `${counted(changes.mutedAdded, "muted community", "muted communities")} added`,
    changes.mutedRemoved &&
      `${counted(changes.mutedRemoved, "muted community", "muted communities")} removed`,
    changes.savedAdded && `${counted(changes.savedAdded, "GIF or image", "GIFs and images")} added`,
    changes.savedRemoved &&
      `${counted(changes.savedRemoved, "GIF or image", "GIFs and images")} removed`,
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : "No changes";
}

/** Counts for the first-sync sheet: "12 muted on 2 sites". */
export function listCounts(lists: SyncLists): { muted: number; sites: number; saved: number } {
  const sites = Object.values(lists.muted).filter((names) => names.length);
  return {
    muted: sites.reduce((total, names) => total + names.length, 0),
    sites: sites.length,
    saved: lists.savedMedia.length,
  };
}

export const isEmpty = (lists: SyncLists): boolean => {
  const counts = listCounts(lists);
  return !counts.muted && !counts.saved;
};

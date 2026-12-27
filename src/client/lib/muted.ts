import { useSyncExternalStore } from "react";
import { site } from "./api";
import { currentAccount, watchAccount } from "./account";
import {
  muteKey,
  mutedListKey,
  mutedListOwner,
  parseMuted,
  waitingChanges,
  withMuted,
  withoutMuted,
} from "./muteState";
import { planSiteMutes } from "./syncState";
import { readJson, storedKeys, writeJson } from "./storage";
import { siteKey } from "./site";

// Muted communities: their posts are left out of every other feed. Each
// account has its own list, and so does signed out. Signed in on a site with
// its own muted list (Reddit), the list is kept in step with it: when the site
// can't be reached, changes wait here and are sent on the next sync.

const SITE = siteKey("");
/** Whose list is in use: the signed-in account, or "" signed out. */
const owner = (): string => muteKey(currentAccount()?.name ?? "");

let version = 0;
const listeners = new Set<() => void>();
const emit = () => {
  version++;
  for (const listener of listeners) listener();
};

let cache: { account: string; list: string[] } | null = null;

export const mutedCommunities = (): string[] => {
  const account = owner();
  if (cache?.account !== account)
    cache = { account, list: parseMuted(readJson<unknown>(mutedListKey(account, SITE), [])) };
  return cache.list;
};

const save = (next: string[]) => {
  const account = owner();
  cache = { account, list: next };
  writeJson(mutedListKey(account, SITE), next);
  emit();
};

export const isMuted = (name: string): boolean =>
  mutedCommunities().some((item) => muteKey(item) === muteKey(name));

export const muteCommunity = (name: string): void => {
  save(withMuted(mutedCommunities(), name));
  void sendWaiting();
};

export const unmuteCommunity = (name: string): void => {
  save(withoutMuted(mutedCommunities(), name));
  void sendWaiting();
};

/** The whole list, as Edit as text saves it. */
export const replaceMuted = (names: readonly string[]): void => {
  save(parseMuted(names));
  void sendWaiting();
};

// A hybrid feed's Lemmy community, as its posts name it in the Reddit tab.
const HYBRID_COMMUNITY = /^[a-z0-9_]{1,50}@[a-z0-9.-]{1,253}$/i;

/** Whether a name typed or pasted in can be muted here (not Home, Popular…). */
export const validMuteName = (name: string): boolean =>
  site.isCommunity(name) &&
  (site.validCommunityName(name) || HYBRID_COMMUNITY.test(name));

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  const stop = watchAccount(() => {
    version++;
    listener();
  });
  return () => {
    listeners.delete(listener);
    stop();
  };
};

/** The muted names, re-rendering when the list or the account changes. */
export const useMutedCommunities = (): string[] =>
  useSyncExternalStore(subscribe, mutedCommunities);

// -- Other accounts' lists, imported only when asked

/** `account` is "" for the signed-out list. */
export type MuteList = { account: string; names: string[] };

/** This site's other non-empty lists, signed out first. */
export const otherMuteLists = (): MuteList[] => {
  const me = owner();
  return storedKeys()
    .flatMap((key) => {
      const account = mutedListOwner(key, SITE);
      if (account === null || account === me) return [];
      const names = parseMuted(readJson<unknown>(key, []));
      return names.length ? [{ account, names }] : [];
    })
    .sort((a, b) => a.account.localeCompare(b.account));
};

/** Adds another list's names to this one; returns how many were new. */
export const importMuted = (names: readonly string[]): number => {
  const before = mutedCommunities();
  const next = parseMuted([...before, ...names]);
  save(next);
  void sendWaiting();
  return next.length - before.length;
};

// -- The site's own list

type Synced = {
  /** The site's list as last known, for the three-way merge and what waits. */
  base: string[];
  /** The site listed only part of its list. */
  partial: boolean;
  /** When the site's list was last read. */
  at: number;
};

const syncedKey = (account: string) => siteKey(`muted-synced:${account}`);

const readSynced = (account: string): Synced | null => {
  const stored = readJson<any>(syncedKey(account), null);
  return Array.isArray(stored?.base)
    ? {
        base: parseMuted(stored.base),
        partial: stored.partial === true,
        at: typeof stored.at === "number" ? stored.at : 0,
      }
    : null;
};

const writeSynced = (account: string, next: Synced) => {
  writeJson(syncedKey(account), next);
  emit();
};

/** Whether this list is kept in step with the site's own: signed in, on a site that has one. */
export const syncsWithSite = (): boolean =>
  Boolean(site.siteMutes) && Boolean(owner()) && !currentAccount()?.fromPage;

/** The Mute menu item's hint. */
export const muteHint = (name: string): string =>
  syncsWithSite() && !name.includes("@")
    ? `Leave its posts out of other feeds, and mute it on ${site.name}`
    : "Leave its posts out of other feeds, only on this device";

export type MuteSync = {
  busy: boolean;
  /** Why the last sync stopped, if it did. */
  error: string;
  /** Changes not yet on the site. */
  waiting: { mute: string[]; unmute: string[] };
  partial: boolean;
  at: number;
};

let busy = false;
let error = "";

export const muteSync = (): MuteSync => {
  const synced = readSynced(owner());
  return {
    busy,
    error,
    // Before the first read, all of it waits (the first sync combines the lists).
    waiting: waitingChanges(synced?.base ?? [], mutedCommunities()),
    partial: synced?.partial ?? false,
    at: synced?.at ?? 0,
  };
};

export const useMuteSync = (): MuteSync => {
  useSyncExternalStore(subscribe, () => version);
  return muteSync();
};

/** Time between requests to the site, as saving a feed for offline paces itself. */
const PAUSE_MS = 1100;
let nextRequest = 0;
/** Waits for the next free slot, then books `requests` slots. */
const paced = async (requests: number) => {
  const wait = nextRequest - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  nextRequest = Date.now() + requests * PAUSE_MS;
};

const messageOf = (failure: unknown) => (failure instanceof Error ? failure.message : String(failure));

/** One pass: read the site's list if asked (or never read), then send what waits, one at a time. */
async function pass(read: boolean): Promise<void> {
  const account = owner();
  if (!syncsWithSite()) return;
  const mutes = site.siteMutes!;
  error = "";
  try {
    let synced = readSynced(account);
    if (read || !synced) {
      await paced(1);
      const remote = await mutes.list();
      if (owner() !== account) return;
      // The first time (no base), the account's list is Reddit's, plus anything muted here meanwhile.
      const plan = planSiteMutes(synced?.base ?? null, mutedCommunities(), remote.names, remote.partial);
      save(plan.merged);
      synced = { base: parseMuted(remote.names), partial: remote.partial, at: Date.now() };
      writeSynced(account, synced);
    }
    const tried = new Set<string>();
    let failures = 0;
    for (;;) {
      if (owner() !== account) return;
      const { mute, unmute } = waitingChanges(synced.base, mutedCommunities());
      const next = [
        ...mute.map((name) => [name, true] as const),
        ...unmute.map((name) => [name, false] as const),
      ].find(([name]) => !tried.has(muteKey(name)));
      if (!next) break;
      const [name, muted] = next;
      tried.add(muteKey(name));
      // Reddit's mute is two requests: the community's ID, then the change.
      await paced(2);
      try {
        await mutes.mute(name, muted);
        failures = 0;
        synced = { ...synced, base: muted ? withMuted(synced.base, name) : withoutMuted(synced.base, name) };
        writeSynced(account, synced);
      } catch (failure) {
        error = messageOf(failure);
        emit();
        // Twice in a row is the site, not the name: the rest waits for the next sync.
        if (++failures === 2) break;
      }
    }
  } catch (failure) {
    error = messageOf(failure);
  }
  emit();
}

let running: Promise<void> | null = null;
let wantRead = false;
let wantSend = false;

function run(read: boolean): Promise<void> {
  if (!syncsWithSite()) return Promise.resolve();
  if (read) wantRead = true;
  else wantSend = true;
  return (running ??= (async () => {
    busy = true;
    emit();
    try {
      while (wantRead || wantSend) {
        const full = wantRead;
        wantRead = wantSend = false;
        await pass(full);
      }
    } finally {
      busy = false;
      running = null;
      emit();
    }
  })());
}

/** Reads the site's list, merges it with this one, then sends what waits. */
export const syncMutes = (): Promise<void> => run(true);

/** Sends what waits, after a change here. */
const sendWaiting = (): Promise<void> => run(false);

let openedFor: string | null = null;

/** Once per account each time the reader opens. */
export function syncMutesOnOpen(): void {
  if (!syncsWithSite() || openedFor === owner()) return;
  openedFor = owner();
  void syncMutes();
}

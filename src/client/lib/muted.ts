import { useSyncExternalStore } from "react";
import { site } from "./api";
import { currentAccount } from "./account";
import { muteKey, parseMuted, withMuted, withoutMuted } from "./muteState";
import { planSiteMutes, type SiteMutePlan } from "./syncState";
import { readJson, writeJson } from "./storage";
import { siteKey } from "./site";
import { toast } from "./platform";

// Muted communities: their posts are left out of every other feed. Kept on
// this device, per site. On a site with its own muted list (Reddit), the
// Muted screen can also show that list instead, or keep the two in sync.

const KEY = siteKey("muted-communities");

const listeners = new Set<() => void>();
let list: string[] | null = null;
const emit = () => {
  for (const listener of listeners) listener();
};

export const mutedCommunities = (): string[] =>
  (list ??= parseMuted(readJson<unknown>(KEY, [])));

const save = (next: string[]) => {
  list = next;
  writeJson(KEY, next);
  emit();
};

export const isMuted = (name: string): boolean =>
  mutedCommunities().some((item) => muteKey(item) === muteKey(name));

export const muteCommunity = (name: string): void => {
  save(withMuted(mutedCommunities(), name));
  pushToSite(name, true);
};

export const unmuteCommunity = (name: string): void => {
  save(withoutMuted(mutedCommunities(), name));
  pushToSite(name, false);
};

/** The whole list, as Edit as text saves it. */
export const replaceMuted = (names: readonly string[]): void =>
  save(parseMuted(names));

// A hybrid feed's Lemmy community, as its posts name it in the Reddit tab.
const HYBRID_COMMUNITY = /^[a-z0-9_]{1,50}@[a-z0-9.-]{1,253}$/i;

/** Whether a name typed or pasted in can be muted here (not Home, Popular…). */
export const validMuteName = (name: string): boolean =>
  site.isCommunity(name) &&
  (site.validCommunityName(name) || HYBRID_COMMUNITY.test(name));

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** The muted names, re-rendering when the list changes. */
export const useMutedCommunities = (): string[] =>
  useSyncExternalStore(subscribe, mutedCommunities);

// -- The site's own list

/**
 * `local`: this device's list only. `site`: the site's list (the device's own
 * is put aside and comes back on leaving). `sync`: both, kept in step.
 */
export type MuteMode = "local" | "site" | "sync";

type SiteState = {
  mode: MuteMode;
  /** The account `base` belongs to. */
  account: string;
  /** What the site held after the last sync, for the three-way merge. */
  base?: string[];
  /** This device's list, put aside while the site's is shown. */
  backup?: string[];
};

const STATE_KEY = siteKey("muted-site");
let state: SiteState | null = null;

const readState = (): SiteState => {
  const stored = readJson<any>(STATE_KEY, null);
  return {
    mode: stored?.mode === "site" || stored?.mode === "sync" ? stored.mode : "local",
    account: typeof stored?.account === "string" ? stored.account : "",
    ...(Array.isArray(stored?.base) ? { base: parseMuted(stored.base) } : {}),
    ...(Array.isArray(stored?.backup) ? { backup: parseMuted(stored.backup) } : {}),
  };
};
const getState = (): SiteState => (state ??= readState());
const writeState = (next: SiteState) => {
  state = next;
  writeJson(STATE_KEY, next);
  emit();
};

const accountName = (): string => currentAccount()?.name ?? "";

/** Whether this site has its own list to show or sync with. */
export const canUseSiteMutes = (): boolean => Boolean(site.siteMutes) && Boolean(accountName());

export const muteMode = (): MuteMode => (canUseSiteMutes() ? getState().mode : "local");

export const useMuteMode = (): MuteMode => useSyncExternalStore(subscribe, muteMode);

export function setMuteMode(next: MuteMode): void {
  const before = getState();
  if (before.mode === next) return;
  const { backup, base, ...rest } = before;
  if (before.mode === "site" && backup) save(backup);
  writeState({
    ...rest,
    mode: next,
    // A first sync combines the lists, so it never removes anything.
    ...(next === "sync" ? {} : base ? { base } : {}),
    ...(next === "site" ? { backup: mutedCommunities() } : {}),
  });
}

/** The site's list. Showing it (`site`), it becomes the list feeds leave out. */
export async function loadSiteMutes(): Promise<{ names: string[]; partial: boolean }> {
  const remote = await site.siteMutes!.list();
  if (muteMode() === "site") save(parseMuted(remote.names));
  return remote;
}

/** What syncing with the site's list `remote` would change. */
export function planMuteSync(remote: { names: string[]; partial: boolean }): SiteMutePlan {
  const current = getState();
  const base = current.account === accountName() ? (current.base ?? null) : null;
  return planSiteMutes(base, mutedCommunities(), remote.names, remote.partial);
}

/** Carries out a plan; returns the names the site refused. */
export async function applyMuteSync(
  plan: SiteMutePlan,
  remote: readonly string[],
): Promise<string[]> {
  const failed: string[] = [];
  let there = [...remote];
  for (const [names, muted] of [
    [plan.muteThere, true],
    [plan.unmuteThere, false],
  ] as const)
    for (const name of names)
      try {
        await site.siteMutes!.mute(name, muted);
        there = muted ? withMuted(there, name) : withoutMuted(there, name);
      } catch {
        failed.push(name);
      }
  save(plan.merged);
  writeState({ ...getState(), account: accountName(), base: parseMuted(there) });
  return failed;
}

/** A mute or unmute made here, sent on to the site when its list is in use. */
function pushToSite(name: string, muted: boolean): void {
  // Hybrid Lemmy names are never the site's.
  if (muteMode() === "local" || name.includes("@")) return;
  site.siteMutes!.mute(name, muted).then(
    () => {
      const current = getState();
      if (current.base && current.account === accountName())
        writeState({
          ...current,
          base: muted ? withMuted(current.base, name) : withoutMuted(current.base, name),
        });
    },
    (error: unknown) =>
      toast(`Not changed on ${site.name}: ${error instanceof Error ? error.message : error}`),
  );
}

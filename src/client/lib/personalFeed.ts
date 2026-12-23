import { useSyncExternalStore } from "react";
import type { FeedSort, PostSummary, Timeframe } from "../../shared/api";
import { useAccount } from "./account";
import { fetchFeed, site } from "./api";
import { mutedCommunities } from "./muted";
import { mutedSet } from "./muteState";
import { initial, rankFeed, type Preferences } from "./recommendations";
import { hiddenPosts, readJson, removeKey, watchKey, writeJson } from "./storage";
import { isDeleted } from "./deleted";

const listeners = new Set<() => void>();
const key = (account: string) => "for-you-v1:" + account.toLowerCase();
export const preferences = (account: string) => account && site.name === "Reddit"
  ? readJson<Preferences>(key(account), initial) : initial;

export function usePersonalFeed() {
  const account = useAccount()?.name ?? "";
  const prefs = useSyncExternalStore(fn => {
    listeners.add(fn);
    const stop = watchKey(key(account), fn);
    return () => { stop(); listeners.delete(fn); };
  }, () => preferences(account));
  function update(change: Partial<Preferences> | null) {
    if (!account || site.name !== "Reddit") return;
    if (change) writeJson(key(account), { ...preferences(account), ...change });
    else removeKey(key(account));
    listeners.forEach(fn => fn());
  }
  return { account, prefs, update };
}

export type PersonalPost = PostSummary & { recommendation?: { reason: string; discovery: boolean } };

// Keep Home's cursor separate from the rotating discovery source. Neither goes to the model.
export async function personalPage(sort: FeedSort, time: Timeframe, after: string | null,
  prefs: Preferences, names: string[], favourites: string[]) {
  if (!names.length) return { posts: [], after: null };
  const joined = mutedSet(names);
  const muted = mutedSet(mutedCommunities());
  const { cursor, page, cursors }: { cursor: string | null; page: number; cursors: Record<string, string | null> } =
    after ? JSON.parse(after) : { cursor: null, page: 0, cursors: {} };
  const priority = (name: string) => prefs.promoted.includes(name.toLowerCase()) ? 1 :
    prefs.reduced.includes(name.toLowerCase()) ? -1 : 0;
  const sources = prefs.picks.filter(({ name }) => site.validCommunityName(name) &&
    !joined.has(name.toLowerCase()) && !muted.has(name.toLowerCase()) && !prefs.dismissed.includes(name.toLowerCase()))
    .sort((a, b) => priority(b.name) - priority(a.name));
  const next = sources.map((_, i) => sources[(page + i) % sources.length]!)
    .find(p => cursors[p.name] !== null);
  const token = next && Object.hasOwn(cursors, next.name) ? cursors[next.name] : undefined;
  const [home, discovery] = await Promise.all([
    fetchFeed("Home", sort, time, cursor),
    next && prefs.mix !== "Joined only" ? fetchFeed(next.name, sort, time, token).catch(() => null) : null,
  ]);
  if (next) cursors[next.name] = discovery?.after ?? null;
  const candidates = [...home.posts, ...(discovery?.posts ?? [])].filter(p => !hiddenPosts.has(p.id) && !isDeleted(p.id));
  const posts: PersonalPost[] = rankFeed(candidates, prefs, joined, mutedSet(favourites), muted)
    .map(({ post, reason, discovery }) => ({ ...post, recommendation: { reason, discovery } }));
  return { posts, after: home.after && home.after !== cursor ? JSON.stringify({ cursor: home.after, page: page + 1, cursors }) : null };
}

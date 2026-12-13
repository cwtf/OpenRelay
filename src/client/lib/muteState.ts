// Muted communities: the pure parts (see muted.ts for the stored list).
// Names are kept as first written, compared without case. A hybrid feed's
// Lemmy community is `name@host`, so it can't match a Reddit one.

/** How a community name is compared. */
export const muteKey = (name: string): string => name.trim().toLowerCase();

const sorted = (list: string[]): string[] =>
  list.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));

/** The stored list, whatever storage held: names only, once each, sorted. */
export const parseMuted = (stored: unknown): string[] => {
  if (!Array.isArray(stored)) return [];
  const seen = new Set<string>();
  const names: string[] = [];
  for (const item of stored) {
    if (typeof item !== "string" || !item.trim()) continue;
    const key = muteKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(item.trim());
  }
  return sorted(names);
};

export const withMuted = (list: readonly string[], name: string): string[] =>
  parseMuted([...list, name]);

export const withoutMuted = (list: readonly string[], name: string): string[] =>
  list.filter((item) => muteKey(item) !== muteKey(name));

/** The lookup set for `hidesPost`. */
export const mutedSet = (list: readonly string[]): Set<string> =>
  new Set(list.map(muteKey));

/**
 * Whether a feed leaves out a post from `community`. Every feed does, except
 * that community's own, so a muted community can still be visited.
 */
export const hidesPost = (
  muted: ReadonlySet<string>,
  community: string,
  feed: string,
): boolean => {
  const key = muteKey(community);
  return muted.has(key) && key !== muteKey(feed);
};

/**
 * A community name as typed or pasted: without the `r/`, `/r/`, `c/` or
 * `!` in front, or a trailing `/`. Whether it's valid is the site's call.
 */
export const cleanMuteName = (input: string): string =>
  input
    .trim()
    .replace(/^\/?(?:r|c)\//i, "")
    .replace(/^!/, "")
    .replace(/\/$/, "");

/** The list as Edit as text shows it, one name per line. */
export const mutedText = (list: readonly string[]): string => list.join("\n");

export type MutedTextResult = {
  /** The names to keep, once each, sorted. */
  names: string[];
  /** Line numbers (from 1) that aren't a valid community name. */
  errors: number[];
  /** [line, first line] for a name written twice; it's kept once. */
  repeats: [number, number][];
};

/**
 * Edit as text read back: one name per line, blank lines skipped, each
 * cleaned by `cleanMuteName` and checked with `valid`.
 */
export const parseMutedText = (
  text: string,
  valid: (name: string) => boolean,
): MutedTextResult => {
  const errors: number[] = [];
  const repeats: [number, number][] = [];
  const first = new Map<string, number>();
  const names: string[] = [];
  text.split(/\r?\n/).forEach((line, index) => {
    const name = cleanMuteName(line);
    if (!name) return;
    if (!valid(name)) return void errors.push(index + 1);
    const seen = first.get(muteKey(name));
    if (seen !== undefined) return void repeats.push([index + 1, seen]);
    first.set(muteKey(name), index + 1);
    names.push(name);
  });
  return { names: sorted(names), errors, repeats };
};

/** How many names saving `after` over `before` adds and removes. */
export const mutedChanges = (
  before: readonly string[],
  after: readonly string[],
): { added: number; removed: number } => {
  const was = mutedSet(before);
  const now = mutedSet(after);
  return {
    added: [...now].filter((key) => !was.has(key)).length,
    removed: [...was].filter((key) => !now.has(key)).length,
  };
};

// -- Each account's own list

const LIST = "muted-communities";

/**
 * The storage key of an account's list (`""`: signed out, the list kept
 * before lists were per account). `site` is `siteKey("")`: "" on Reddit,
 * `@host` on a Lemmy instance.
 */
export const mutedListKey = (account: string, site: string): string =>
  account ? `${LIST}:${muteKey(account)}${site}` : `${LIST}${site}`;

/** Whose list a storage key holds on `site` ("" signed out), or null if it isn't one. */
export function mutedListOwner(key: string, site: string): string | null {
  if (key === `${LIST}${site}`) return "";
  if (!key.startsWith(`${LIST}:`) || !key.endsWith(site)) return null;
  const account = key.slice(LIST.length + 1, key.length - site.length);
  return /^[a-z0-9_-]{1,64}$/.test(account) ? account : null;
}

/**
 * What still has to reach the site: `base` is the site's list as last
 * known. A hybrid feed's `name@host` is never the site's, so never waits.
 */
export function waitingChanges(
  base: readonly string[],
  local: readonly string[],
): { mute: string[]; unmute: string[] } {
  const ours = (list: readonly string[]) => list.filter((name) => !name.includes("@"));
  const there = mutedSet(base);
  const here = mutedSet(local);
  return {
    mute: ours(local).filter((name) => !there.has(muteKey(name))),
    unmute: ours(base).filter((name) => !here.has(muteKey(name))),
  };
}

/**
 * The hybrid feed's reading half, in the Reddit tab: Reddit's front page
 * through the bridge, mixed with each listed instance's Local feed read
 * straight from the instance's API. Those reads are signed out (no cookies),
 * and Lemmy's API allows any origin, so no sign-in ever reaches the reader.
 * Lemmy's posts, communities and profiles open over the feed, read the same
 * way; voting and replying stay on the instance's own tab.
 */
import type {
  AboutResponse,
  LinkTarget,
  FeedResponse,
  FeedSort,
  ListingResponse,
  PostResponse,
  RepliesResponse,
  Timeframe,
  UserAbout,
} from "../../shared/api";
import { ApiFailure } from "../../shared/api";
import { pageUrl } from "../../extension/bridge";
import { providerOf } from "../../providers/hosts";
import { lemmyFeed, lemmyReads, type LemmyReads } from "../../providers/lemmy/reader";
import type { ReaderProvider } from "../../providers/types";
import {
  allowedApiPath,
  hostTag,
  lemmyNumber,
  resolveLink as resolveLemmyLink,
} from "../../providers/lemmy/lemmy";
import {
  actorInstance,
  decodeCursor,
  encodeCursor,
  hybridComments,
  hybridListing,
  hybridPost,
  mergeFeeds,
  qualifiedName,
} from "../../providers/hybrid";
import { hybridMode, instances } from "./sources";
import { toast } from "./platform";

/** Reddit's feed that the instances' Local feeds are mixed into. */
const HYBRID_FEED = "Home";

/** Whether `sub` is shown as the hybrid feed here. */
export const isHybridFeed = (sub: string): boolean =>
  sub === HYBRID_FEED && hybridMode();

/**
 * The hybrid feed's header title: Reddit's feed and the instances mixed
 * into it, named while there are few enough to read.
 */
export function hybridTitle(): string {
  const hosts = instances();
  return `Your Reddit feed + ${
    hosts.length <= 2 ? hosts.join(" + ") : `${hosts.length} Lemmy instances`
  }`;
}

const LEMMY_ID = /^t[13]_(\d{1,12})_([a-z0-9]{1,8})$/;

/** Whether `id` is a Lemmy post or comment's, in whichever tab. */
export const isLemmyId = (id: unknown): boolean =>
  typeof id === "string" && LEMMY_ID.test(id);

/**
 * Whether `id` is a Lemmy post or comment shown in the Reddit tab (from the
 * hybrid feed). Reddit's writes and votes must never get one.
 */
export const isLemmyItem = (id: unknown): boolean =>
  isLemmyId(id) && providerOf(pageUrl) === "reddit";

/**
 * Whether a community or user name is a Lemmy one in the Reddit tab: the
 * hybrid feed writes them `name@host`, and Reddit's names never have one.
 */
export const isLemmyName = (name: string): boolean =>
  name.includes("@") && providerOf(pageUrl) === "reddit";

/** The listed instance a Lemmy item's ID came from, if it's still listed. */
const itemHost = (id: string): string | null => {
  const tag = LEMMY_ID.exec(id)?.[2];
  return instances().find((host) => hostTag(host) === tag) ?? null;
};

/** The item's page on its instance, where OpenRelay opens on it. */
export function lemmyItemUrl(id: string): string | null {
  const host = itemHost(id);
  const kind = id.startsWith("t1_") ? "t1" : "t3";
  const n = lemmyNumber(id, kind);
  if (!host || n === null) return null;
  return `https://${host}/${kind === "t1" ? "comment" : "post"}/${n}`;
}

/**
 * A community's or user's page for a hybrid `name@host`: on that instance
 * if it's listed, else seen from the first listed one.
 */
export function lemmyActorUrl(kind: "c" | "u", name: string): string | null {
  const at = name.indexOf("@");
  if (at < 1) return null;
  const listed = instances();
  const host = name.slice(at + 1).toLowerCase();
  if (listed.includes(host)) return `https://${host}/${kind}/${name.slice(0, at)}`;
  return listed[0] ? `https://${listed[0]}/${kind}/${name}` : null;
}

/** A signed-out read of the instance's API, only on its read allowlist. */
const instanceGet = (host: string) => async (path: string): Promise<any> => {
  if (!allowedApiPath(path)) throw new ApiFailure("Invalid Lemmy request");
  const response = await fetch(`https://${host}${path}`, {
    credentials: "omit",
    headers: { Accept: "application/json" },
  });
  if (!response.ok)
    throw new ApiFailure(`${host} answered ${response.status}`, response.status);
  return response.json();
};

// Each instance's failure is shown once per reader, not on every page.
const reported = new Set<string>();

/**
 * One page of the hybrid feed. Reddit failing fails the page; an instance
 * failing drops it from the rest of this feed and says so.
 */
export async function fetchHybridFeed(
  redditFeed: (after?: string | null) => Promise<FeedResponse>,
  sort: FeedSort,
  t: Timeframe,
  after?: string | null,
): Promise<FeedResponse> {
  const first = !after;
  const cursor = decodeCursor(after, instances());
  const hosts = Object.keys(cursor.lemmy);
  const [reddit, ...lemmy] = await Promise.allSettled([
    first || cursor.reddit !== null
      ? redditFeed(cursor.reddit)
      : Promise.resolve({ posts: [], after: null }),
    ...hosts.map((host) =>
      lemmyFeed(
        `https://${host}`,
        instanceGet(host),
        "Local",
        sort,
        t,
        cursor.lemmy[host],
      ),
    ),
  ]);
  if (reddit!.status === "rejected") throw reddit!.reason;
  const pages = [reddit!.value.posts];
  const next = { reddit: reddit!.value.after, lemmy: {} as Record<string, string | null> };
  lemmy.forEach((result, index) => {
    const host = hosts[index]!;
    if (result.status === "fulfilled") {
      pages.push(result.value.posts.map((post) => hybridPost(post, host)));
      next.lemmy[host] = result.value.after;
    } else if (!reported.has(host)) {
      reported.add(host);
      toast(`Couldn't load ${host} into the hybrid feed`);
    }
  });
  return { posts: mergeFeeds(pages, sort), after: encodeCursor(next) };
}

const readers = new Map<string, LemmyReads>();
/** The signed-out reads of a listed instance, made once per reader. */
const instanceReads = (host: string): LemmyReads => {
  let reads = readers.get(host);
  if (!reads) readers.set(host, (reads = lemmyReads(`https://${host}`, instanceGet(host))));
  return reads;
};

const UNLISTED = "Add its Lemmy instance to open it.";

/** The instance a hybrid post or comment is read from. */
function itemInstance(id: string): { host: string; reads: LemmyReads } {
  const host = itemHost(id);
  if (!host) throw new ApiFailure(UNLISTED);
  return { host, reads: instanceReads(host) };
}

/** The instance a hybrid community or user is read from, and its name there. */
function actor(name: string): { host: string; name: string; reads: LemmyReads } {
  const found = actorInstance(name, instances());
  if (!found) throw new ApiFailure(UNLISTED);
  return { ...found, reads: instanceReads(found.host) };
}

const postPage = (page: PostResponse, host: string): PostResponse => ({
  ...page,
  post: hybridPost(page.post, host),
  comments: hybridComments(page.comments, host),
});
const feedPage = (page: FeedResponse, host: string): FeedResponse => ({
  ...page,
  posts: page.posts.map((post) => hybridPost(post, host)),
});
const listingPage = (page: ListingResponse, host: string): ListingResponse => ({
  ...page,
  items: hybridListing(page.items, host),
});

type Reads = Pick<
  ReaderProvider,
  | "fetchPost"
  | "fetchContext"
  | "fetchReplies"
  | "fetchFeed"
  | "fetchSearch"
  | "fetchAbout"
  | "fetchRules"
  | "fetchModerators"
  | "fetchUserAbout"
  | "fetchUserListing"
  | "searchUser"
>;

/**
 * The reads that open a hybrid item over the feed, from its own instance and
 * signed out. Each takes the Reddit tab's ID or `name@host` and gives back
 * names written with their instance, like the feed's.
 */
export const hybridReads: Reads = {
  fetchPost: async (id, sort, limit, fresh) => {
    const { host, reads } = itemInstance(id);
    return postPage(await reads.fetchPost(id, sort, limit, fresh), host);
  },
  fetchContext: async (id, comment, sort, context) => {
    const { host, reads } = itemInstance(id);
    return postPage(await reads.fetchContext(id, comment, sort, context), host);
  },
  fetchReplies: async (post, comment, sort): Promise<RepliesResponse> => {
    const { host, reads } = itemInstance(post);
    const page = await reads.fetchReplies(post, comment, sort);
    return { ...page, replies: hybridComments(page.replies, host) };
  },
  fetchFeed: async (sub, sort, t, after) => {
    const { host, name, reads } = actor(sub);
    return feedPage(await reads.fetchFeed(name, sort, t, after), host);
  },
  fetchSearch: async (sub, q, sort, after) => {
    const { host, name, reads } = actor(sub);
    return feedPage(await reads.fetchSearch(name, q, sort, after), host);
  },
  fetchAbout: async (sub): Promise<AboutResponse> => {
    const { name, reads } = actor(sub);
    const { about } = await reads.fetchAbout(name);
    // Shown under the name it was opened by, `name@host`.
    return { about: { ...about, name: sub } };
  },
  // A Lemmy community's rules are part of its sidebar.
  fetchRules: async () => [],
  fetchModerators: async (sub) => {
    const { host, name, reads } = actor(sub);
    const mods = await reads.fetchModerators(name);
    return mods.map((mod) => ({ ...mod, name: qualifiedName(mod.name, host) }));
  },
  fetchUserAbout: async (user): Promise<UserAbout> => {
    const { name, reads } = actor(user);
    return { ...(await reads.fetchUserAbout(name)), name: user };
  },
  fetchUserListing: async (user, section, sort, t, after) => {
    const { host, name, reads } = actor(user);
    return listingPage(await reads.fetchUserListing(name, section, sort, t, after), host);
  },
  searchUser: async (user, search, kind, sort, after) => {
    const { host, name, reads } = actor(user);
    return listingPage(await reads.searchUser(name, search, kind, sort, after), host);
  },
};

/**
 * Where a link to a listed instance leads in the Reddit tab: its posts and
 * communities open over the feed like the hybrid feed's. `null` for any
 * other link, which Reddit's rules resolve.
 */
export function resolveInstanceLink(href: string): LinkTarget | null {
  if (providerOf(pageUrl) !== "reddit") return null;
  let host: string;
  try {
    host = new URL(href.trim()).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (!instances().includes(host)) return null;
  const target = resolveLemmyLink(href, `https://${host}`);
  return target?.kind === "sub" ? { kind: "sub", name: qualifiedName(target.name, host) } : target;
}

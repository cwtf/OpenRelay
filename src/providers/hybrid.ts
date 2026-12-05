/**
 * The hybrid feed: Reddit's front page with the listed Lemmy instances'
 * Local feeds mixed in, in the Reddit tab. These are its pure parts: the
 * merge, the paging cursor and the names; `client/lib/hybrid.ts` fetches.
 */
import type { CommentNode, FeedSort, ListingItem, PostSummary } from "../shared/api.ts";

/**
 * Where each source's next page starts: Reddit's `after`, then each
 * instance's `page_cursor`. A source that's missing or `null` has no more.
 */
export type HybridCursor = {
  reddit: string | null;
  lemmy: Record<string, string | null>;
};

const PREFIX = "hybrid:";

/** The feed's `after`: `null` once every source has run out. */
export function encodeCursor(cursor: HybridCursor): string | null {
  const lemmy = Object.fromEntries(
    Object.entries(cursor.lemmy).filter(([, after]) => after !== null),
  );
  if (cursor.reddit === null && !Object.keys(lemmy).length) return null;
  return PREFIX + JSON.stringify({ reddit: cursor.reddit, lemmy });
}

/**
 * The cursor in `after`, keeping only the `hosts` still listed; the first
 * page (no `after`) starts every source. Anything else is an error.
 */
export function decodeCursor(
  after: string | null | undefined,
  hosts: readonly string[],
): HybridCursor {
  if (!after)
    return {
      reddit: null,
      lemmy: Object.fromEntries(hosts.map((host) => [host, null])),
    };
  let raw: any;
  try {
    if (!after.startsWith(PREFIX)) throw new Error();
    raw = JSON.parse(after.slice(PREFIX.length));
  } catch {
    throw new Error("Invalid hybrid feed cursor");
  }
  const text = (value: unknown) =>
    typeof value === "string" && value.length <= 200 ? value : null;
  const lemmy: Record<string, string | null> = {};
  for (const host of hosts) {
    const next = text(raw?.lemmy?.[host]);
    if (next !== null) lemmy[host] = next;
  }
  return { reddit: text(raw?.reddit), lemmy };
}

/**
 * One page from each source as one list. New is by time. The other sorts
 * aren't comparable across sites (Reddit's scores are far larger), so each
 * source is spread evenly by its own rank: a post halfway down its page
 * lands halfway down the merged one.
 */
export function mergeFeeds(
  pages: readonly (readonly PostSummary[])[],
  sort: FeedSort,
): PostSummary[] {
  const ranked = pages.flatMap((posts, source) =>
    posts.map((post, index) => ({
      post,
      source,
      key: sort === "new" ? -post.createdAt : (index + 0.5) / posts.length,
    })),
  );
  ranked.sort((a, b) => a.key - b.key || a.source - b.source);
  return ranked.map(({ post }) => post);
}

/** `name@host` for a name `host` writes bare because it's local there. */
export const qualifiedName = (name: string, host: string): string =>
  !name || name.includes("@") || name === "[deleted]" ? name : `${name}@${host}`;

/**
 * A post from `host` as the hybrid feed shows it: its community and author
 * with their instance, so they can't be taken for Reddit's.
 */
export const hybridPost = <T extends PostSummary>(post: T, host: string): T => ({
  ...post,
  subreddit: qualifiedName(post.subreddit, host),
  author: qualifiedName(post.author, host),
});

/** A comment tree from `host`, with every author's instance. */
export const hybridComments = (nodes: readonly CommentNode[], host: string): CommentNode[] =>
  nodes.map((node) => ({
    ...node,
    author: qualifiedName(node.author, host),
    replies: hybridComments(node.replies, host),
  }));

/** A profile listing from `host`, with its communities' and authors' instances. */
export const hybridListing = (items: readonly ListingItem[], host: string): ListingItem[] =>
  items.map((item) =>
    item.type === "post"
      ? { type: "post", post: hybridPost(item.post, host) }
      : {
          type: "comment",
          comment: {
            ...item.comment,
            author: qualifiedName(item.comment.author, host),
            subreddit: qualifiedName(item.comment.subreddit, host),
          },
        },
  );

/**
 * Which listed instance reads a hybrid `name@host`, and the name to ask it
 * for: its own host by the bare name, else the first listed one by the full
 * name (Lemmy resolves federated names it knows). `null` with none listed.
 */
export function actorInstance(
  name: string,
  listed: readonly string[],
): { host: string; name: string } | null {
  const at = name.indexOf("@");
  if (at < 1) return null;
  const host = name.slice(at + 1).toLowerCase();
  if (listed.includes(host)) return { host, name: name.slice(0, at) };
  return listed[0] ? { host: listed[0], name } : null;
}

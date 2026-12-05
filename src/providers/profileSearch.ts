/**
 * Searching a profile's posts and comments together. No site searches both
 * at once (Lemmy can, but alike for all sites is simpler), so each page asks
 * for a page of each and merges them: by date for New, and otherwise
 * alternating, each in its own search's order, since a post's score or
 * relevance can't be compared with a comment's.
 */
import type { ListingItem } from "../shared/api.ts";

/** What a profile search looks for. */
export type SearchScope = "all" | "post" | "comment";
export type SearchKind = "post" | "comment";

/**
 * Where each search is: `null` before its first page, a site's cursor, or
 * "end" once it has no more ("failed" when it failed, so it isn't asked
 * again until the search is run again).
 */
export type KindCursor = string | null | "end" | "failed";
export type BothCursor = { post: KindCursor; comment: KindCursor };

const PREFIX = "both:";

export const startCursor = (): BothCursor => ({ post: null, comment: null });

export const encodeCursor = (cursor: BothCursor): string | null =>
  isDone(cursor.post) && isDone(cursor.comment) ? null : PREFIX + JSON.stringify(cursor);

const isDone = (cursor: KindCursor) => cursor === "end" || cursor === "failed";
/** Whether a search still has pages to ask for. */
export const wants = (cursor: KindCursor): boolean => !isDone(cursor);

export function decodeCursor(after: string | null | undefined): BothCursor {
  if (!after?.startsWith(PREFIX)) return startCursor();
  try {
    const raw = JSON.parse(after.slice(PREFIX.length));
    const read = (value: unknown): KindCursor =>
      typeof value === "string" ? value.slice(0, 3000) : null;
    return { post: read(raw?.post), comment: read(raw?.comment) };
  } catch {
    return startCursor();
  }
}

/** When it was posted, for merging by date. */
export const itemTime = (item: ListingItem): number =>
  item.type === "post" ? item.post.createdAt : item.comment.createdAt;
export const itemId = (item: ListingItem): string =>
  item.type === "post" ? item.post.id : item.comment.id;

/**
 * One page of each, as one list: newest first for New; otherwise alternating
 * (posts first), each keeping its own order, the longer one's rest at the end.
 */
export function mergeItems(
  posts: ListingItem[],
  comments: ListingItem[],
  sort: string,
): ListingItem[] {
  if (sort === "new")
    // A stable sort, so equal times keep posts before comments.
    return [...posts, ...comments].sort((a, b) => itemTime(b) - itemTime(a));
  const merged: ListingItem[] = [];
  for (let i = 0; i < Math.max(posts.length, comments.length); i++) {
    if (posts[i]) merged.push(posts[i]!);
    if (comments[i]) merged.push(comments[i]!);
  }
  return merged;
}

/** The text a search's words are checked against: a post's title and body. */
export const itemText = (item: ListingItem): string =>
  item.type === "post"
    ? [item.post.title, (item.post as { body?: string }).body ?? item.post.excerpt ?? ""].join("\n")
    : item.comment.body;

/** What to say when one of the two searches failed and the other didn't. */
export const failedNotice = (kind: SearchKind, site: string): string =>
  `Couldn't search ${kind === "post" ? "posts" : "comments"} on ${site}. Refresh to try again.`;

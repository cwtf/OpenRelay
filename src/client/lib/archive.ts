import type {
  CommentNode,
  CommentSort,
  ListingComment,
  ListingItem,
  PostSummary,
  PostDetail,
  PostResponse,
  RepliesResponse,
} from "../../shared/api.ts";
import {
  normalizeComments,
  normalizeListingComment,
  normalizePost,
} from "../../providers/reddit/reddit.ts";
import { matchesText, webSearchText, type CommentQuery } from "../../providers/commentQuery.ts";
import { itemId, itemText } from "../../providers/profileSearch.ts";
import { allComments } from "./replies.ts";

/**
 * Arctic Shift handles restoration and profile search. A separate tap asks
 * PullPush for missing items in a thread. The reader fetches from
 * its own frame, so requests carry only the IDs, or the username and search:
 * no Reddit cookies and no referrer.
 */
const ARCHIVE = "https://arctic-shift.photon-reddit.com/api";
export const ARCHIVE_NAME = "Arctic Shift";
export type ArchiveSource = typeof ARCHIVE_NAME | "PullPush";
/** Remember author deletions across providers, even if another request fails. */
type Lookup = { source: ArchiveSource; deleted: Set<string> };

export type ArchiveFailure = "missing" | "unreachable" | "busy" | "timeout";

const FAILURES: Record<ArchiveFailure, string> = {
  missing: "The archive has no copy of this thread.",
  unreachable: "Couldn't reach the archive. Check your connection and try again.",
  busy: "Arctic Shift is busy. Try again in a minute.",
  timeout:
    "Arctic Shift took too long. Pick a community or dates in Advanced search, then try again.",
};

export class ArchiveError extends Error {
  /** "missing": the archive answered without a copy; "unreachable": it
   *  didn't answer, refused or timed out. Searches also tell "busy" (rate
   *  limited, `retryAfter` seconds) and "timeout" (the query was too slow). */
  kind: ArchiveFailure;
  retryAfter?: number;
  constructor(kind: ArchiveFailure, retryAfter?: number) {
    super(
      kind === "busy" && retryAfter
        ? `Arctic Shift is busy. Try again in ${retryAfter} second${retryAfter === 1 ? "" : "s"}.`
        : FAILURES[kind],
    );
    this.name = "ArchiveError";
    this.kind = kind;
    if (retryAfter) this.retryAfter = retryAfter;
  }
}

type Raw = Record<string, any>;
const bare = (id: string) => id.replace(/^t\d_/, "");
/** Arctic Shift accepts 500 IDs. PullPush returns at most one page of 100. */
const ID_BATCH = 500;
export const PULLPUSH_LIMIT = 100;

/** Only the thread path goes to Wayback, never a comment, query or fragment. */
export function waybackThreadUrl(id: string, permalink?: string): string {
  const post = bare(id);
  const match = permalink?.match(
    /^(?:https?:\/\/(?:(?:www|old)\.)?reddit\.com)?(\/(?:r\/\w+\/)?comments\/([a-z0-9]+)\/(?:[\w-]+\/?)?)/i,
  );
  const thread = match && match[2] === post ? match[1] : `/comments/${encodeURIComponent(post)}/`;
  return "https://www.reddit.com" + thread;
}

export function waybackUrl(id: string, permalink?: string): string {
  return "https://web.archive.org/web/*/" + waybackThreadUrl(id, permalink);
}

function pullPush(kind: "submission" | "comment", params: Record<string, string | number>) {
  return request(new URL(`https://api.pullpush.io/reddit/search/${kind}/`), params, false);
}

function get(
  path: string,
  params: Record<string, string | number>,
  /** Tell a rate limit and a slow query apart from other failures. */
  detailed = false,
): Promise<Raw[]> {
  return request(new URL(ARCHIVE + path), params, detailed);
}

async function request(
  url: URL,
  params: Record<string, string | number>,
  detailed: boolean,
): Promise<Raw[]> {
  for (const [key, value] of Object.entries(params))
    url.searchParams.set(key, String(value));
  let response: Response;
  try {
    response = await fetch(url, {
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new ArchiveError("unreachable");
  }
  if (detailed && response.status === 429) {
    const wait = Math.ceil(Number(response.headers.get("X-RateLimit-Reset")));
    throw new ArchiveError("busy", wait > 0 && wait < 3600 ? wait : undefined);
  }
  const body = await response.json().catch(() => null);
  // A failed query answers `{ data: null, error: "…" }`.
  if (!response.ok || !Array.isArray(body?.data))
    throw new ArchiveError(
      detailed && /timed? ?out/i.test(String(body?.error ?? "")) ? "timeout" : "unreachable",
    );
  return body.data;
}

/** A moderator placeholder may have a backup. An author deletion stays deleted. */
const deletedByAuthor = (raw: Raw, text: unknown) =>
  raw?._meta?.removal_type === "deleted" ||
  raw?.removed_by_category === "deleted" ||
  raw?.removed_by_category === "author" ||
  text === "[deleted]";
const usable = (raw: Raw, text: unknown) =>
  !deletedByAuthor(raw, text) && text !== "[removed]";

/** Archived comments, with the ones their authors deleted blanked again. */
const scrub = (children: Raw[]): Raw[] =>
  children.map((child) => {
    if (child?.kind !== "t1") return child;
    const c = child.data ?? {};
    const replies = c.replies?.data?.children;
    return {
      kind: "t1",
      data: {
        ...c,
        ...(usable(c, c.body)
          ? {}
          : {
              author: "[deleted]",
              body: c.body === "[removed]" ? "[removed]" : "[deleted]",
            }),
        ...(Array.isArray(replies)
          ? {
              replies: {
                ...c.replies,
                data: { ...c.replies.data, children: scrub(replies) },
              },
            }
          : {}),
      },
    };
  });

/** The post as the archive captured it. */
export async function archivedPost(id: string, lookup?: Lookup): Promise<PostDetail> {
  const ids = bare(id);
  const key = "t3_" + ids;
  if (lookup?.deleted.has(key)) throw new ArchiveError("missing");
  const posts = lookup?.source === "PullPush"
    ? await pullPush("submission", { ids })
    : await get("/posts/ids", { ids });
  const raw = posts.find((p) => p?.id === ids && (!p.name || p.name === key));
  if (raw && deletedByAuthor(raw, raw.selftext)) lookup?.deleted.add(key);
  if (!raw || !usable(raw, raw.selftext) || !raw.title) throw new ArchiveError("missing");
  const captured = Number(raw.retrieved_on ?? raw.retrieved_utc) * 1000;
  return {
    ...normalizePost(raw),
    ...(captured > 0 ? { capturedAt: captured } : {}),
  };
}

/** Archived copies of these comments, by fullname; absent ones are missing. */
export async function archivedComments(
  ids: string[],
  lookup?: Lookup,
): Promise<Map<string, CommentNode>> {
  const found = new Map<string, CommentNode>();
  const backup = lookup?.source === "PullPush";
  const size = backup ? PULLPUSH_LIMIT : ID_BATCH;
  const wanted = ids.filter((id) => !lookup?.deleted.has(id));
  for (let start = 0; start < wanted.length; start += size) {
    const batch = wanted.slice(start, start + size).map(bare);
    const params = { ids: batch.join(",") };
    const raw = backup
      ? await pullPush("comment", { ...params, size: batch.length })
      : await get("/comments/ids", params);
    const usableOnes = raw.filter((c) => {
      if (!batch.includes(c?.id) || (c.name && c.name !== "t1_" + c.id)) return false;
      if (deletedByAuthor(c, c.body)) lookup?.deleted.add("t1_" + c.id);
      return typeof c.body === "string" && c.body.trim() && usable(c, c.body);
    });
    for (const node of normalizeComments(
      usableOnes.map((data) => ({ kind: "t1", data: { ...data, replies: "" } })),
    ).comments)
      found.set(node.id, node);
  }
  return found;
}

/**
 * The whole thread from the archive, for a post Reddit no longer shows. The
 * archive collapses comments past `limit` into "more" markers, like Reddit.
 */
export async function archivedThread(
  id: string,
  limit: number,
  lookup?: Lookup,
): Promise<PostResponse> {
  const post = await archivedPost(id, lookup);
  if (lookup?.source === "PullPush") return pullPushThread(post);
  const children = await get("/comments/tree", {
    link_id: "t3_" + bare(id),
    limit,
  });
  const tree = normalizeComments(scrub(children));
  return { post, comments: tree.comments, moreComments: tree.more };
}

/** PullPush returns one flat page. Keep orphan replies visible and never
 * send its partial tree to Arctic Shift for pagination. */
async function pullPushThread(post: PostDetail): Promise<PostResponse> {
  let raw: Raw[];
  try {
    raw = await pullPush("comment", { link_id: post.id, size: PULLPUSH_LIMIT });
  } catch {
    return { post, comments: [], moreComments: false, notice: "Couldn't load comments from PullPush." };
  }
  const rows = raw.slice(0, PULLPUSH_LIMIT)
    .filter((c) => c?.link_id === post.id && typeof c.id === "string" && /^[a-z0-9]+$/.test(c.id))
    .map((c) => ({ kind: "t1", data: { ...c, name: "t1_" + c.id, replies: "" } }));
  const nodes = normalizeComments(scrub(rows)).comments;
  return { post, comments: threadTree(new Map(nodes.map((node) => [node.id, node]))), moreComments: false };
}

function threadTree(byId: Map<string, CommentNode>): CommentNode[] {
  const comments: CommentNode[] = [];
  for (const node of byId.values()) {
    const parent = byId.get(node.parentId);
    if (parent) parent.replies.push(node);
    else comments.push(node);
  }
  return comments;
}

/** Keep existing text and author deletions. An orphan can rejoin its parent in another capture. */
export function addWaybackComments(current: CommentNode[], extra: CommentNode[]): CommentNode[] {
  const byId = new Map<string, CommentNode>();
  for (const { node } of allComments([...current, ...extra])) {
    const previous = byId.get(node.id);
    if (!previous || (previous.removed === "mods" && node.waybackAt))
      byId.set(node.id, { ...node, replies: [] });
  }
  return threadTree(byId);
}

/** A comment's replies from the archive (its "Load more replies"). */
export async function archivedReplies(
  postId: string,
  parentId: string,
): Promise<RepliesResponse> {
  // The tree under `parent_id` starts at the parent itself.
  const [parent] = await get("/comments/tree", {
    link_id: "t3_" + bare(postId),
    parent_id: parentId,
    limit: 200,
  });
  const children = parent?.data?.replies?.data?.children;
  const tree = normalizeComments(scrub(Array.isArray(children) ? children : []));
  return { replies: tree.comments, more: tree.more };
}

/** IDs of the comments Reddit shows as removed by moderators. */
export const removedComments = (nodes: CommentNode[]): string[] =>
  nodes.flatMap((node) => [
    ...(node.removed === "mods" ? [node.id] : []),
    ...removedComments(node.replies),
  ]);

/**
 * Reddit's comments with archived copies in place of the removed ones. Votes,
 * scores and the thread's shape stay Reddit's. Comments that were looked up
 * (`tried`) but not found are marked missing.
 */
export function withArchived(
  nodes: CommentNode[],
  found: ReadonlyMap<string, CommentNode>,
  tried: ReadonlySet<string>,
): CommentNode[] {
  return nodes.map((node) => {
    const replies = node.replies.length
      ? withArchived(node.replies, found, tried)
      : node.replies;
    if (node.removed !== "mods") return { ...node, replies };
    const copy = found.get(node.id);
    if (!copy)
      return tried.has(node.id)
        ? { ...node, replies, archive: "missing" }
        : { ...node, replies };
    const { removed: _removed, media: _media, ...live } = node;
    return {
      ...live,
      author: copy.author,
      body: copy.body,
      isSubmitter: copy.isSubmitter,
      ...(copy.media ? { media: copy.media } : {}),
      archive: "restored",
      ...(copy.waybackAt ? { waybackAt: copy.waybackAt } : {}),
      replies,
    };
  });
}

/** Reddit's post with the archived title, author, text and media. */
export function withArchivedPost(post: PostDetail, copy: PostDetail): PostDetail {
  const { removed: _removed, ...live } = post;
  return {
    ...live,
    title: copy.title,
    author: copy.author,
    body: copy.body ?? "",
    media: copy.media,
    ...(copy.excerpt ? { excerpt: copy.excerpt } : {}),
    ...(copy.thumb ? { thumb: copy.thumb } : {}),
    ...(copy.flair ? { flair: copy.flair } : {}),
    ...(copy.capturedAt ? { capturedAt: copy.capturedAt } : {}),
    ...(copy.waybackAt ? { waybackAt: copy.waybackAt } : {}),
  };
}

/** The sorts an archived thread offers: Reddit's Best can't be rebuilt. */
export const ARCHIVE_SORTS: CommentSort[] = ["top", "new", "old"];

/** An archived thread in the chosen order, stickied comments first. */
export function sortArchived(
  nodes: CommentNode[],
  sort: CommentSort,
): CommentNode[] {
  const order = (a: CommentNode, b: CommentNode) =>
    sort === "new"
      ? b.createdAt - a.createdAt
      : sort === "old"
        ? a.createdAt - b.createdAt
        : b.score - a.score;
  return [...nodes]
    .sort((a, b) => Number(b.stickied) - Number(a.stickied) || order(a, b))
    .map((node) =>
      node.replies.length
        ? { ...node, replies: sortArchived(node.replies, sort) }
        : node,
    );
}

// -- searching one user's comments

/** The archive returns at most 100 comments a request. */
const SEARCH_PAGE = 100;
const DAY = 86400;

/** A `YYYY-MM-DD` date as epoch seconds (UTC), or undefined. */
export function dayStart(date: string | undefined): number | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date?.trim() ?? "");
  if (!match) return undefined;
  const time = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isFinite(time) ? time / 1000 : undefined;
}

export type ArchiveRange = { from?: string; to?: string };
export type ArchiveSearchPage<T> = {
  items: T[];
  /** Where the next page starts (epoch seconds), or null at the end. */
  before: number | null;
};

/** The dates a search asks for: `range` (both days included) up to `before`. */
function window_(range: ArchiveRange, before?: number | null) {
  const from = dayStart(range.from);
  const until = dayStart(range.to);
  const ends = [before, until === undefined ? undefined : until + DAY].filter(
    (value): value is number => typeof value === "number",
  );
  return { from, end: ends.length ? Math.min(...ends) : undefined };
}

/**
 * One user's archived comments that match a search, newest first. The
 * archive has no cursor: each page asks for comments older than the last
 * one. `range` is inclusive of both days. Post titles come from the archive
 * too, in one more request.
 */
export async function archivedUserComments(
  author: string,
  search: CommentQuery,
  range: ArchiveRange = {},
  before?: number | null,
): Promise<ArchiveSearchPage<ListingComment>> {
  const { from, end } = window_(range, before);
  const body = webSearchText(search);
  const raw = await get(
    "/comments/search",
    {
      author,
      ...(body ? { body } : {}),
      ...(search.community ? { subreddit: search.community } : {}),
      ...(from !== undefined ? { after: from } : {}),
      ...(end !== undefined ? { before: end } : {}),
      sort: "desc",
      limit: SEARCH_PAGE,
    },
    true,
  );
  const usableOnes = raw.filter((c) => usable(c, c?.body) && c?.id && c?.link_id);
  const titles = new Map<string, string>();
  const posts = [...new Set(usableOnes.map((c) => bare(String(c.link_id))))];
  if (posts.length)
    try {
      for (const post of await get("/posts/ids", { ids: posts.join(","), fields: "id,title" }))
        titles.set(String(post?.id), String(post?.title ?? ""));
    } catch {
      // The comments are still worth showing without their posts' titles.
    }
  const comments = usableOnes.map((c) => {
    const post = bare(String(c.link_id));
    return {
      ...normalizeListingComment({
        ...c,
        permalink: c.permalink ?? `/r/${c.subreddit}/comments/${post}/_/${c.id}/`,
      }),
      postTitle: titles.get(post) ?? "",
    };
  });
  const oldest = raw.at(-1)?.created_utc;
  return {
    items: comments,
    before: raw.length >= SEARCH_PAGE && Number(oldest) > 0 ? Number(oldest) : null,
  };
}

/**
 * One user's archived posts that match a search, newest first, like
 * `archivedUserComments`. The archive's post search is a plain keyword
 * search of the title and text, so it gets the phrase and words, and "any
 * of" and "none of" are checked here.
 */
export async function archivedUserPosts(
  author: string,
  search: CommentQuery,
  range: ArchiveRange = {},
  before?: number | null,
): Promise<ArchiveSearchPage<PostSummary>> {
  const { from, end } = window_(range, before);
  const words = [search.phrase, ...search.all].filter(Boolean).join(" ");
  const raw = await get(
    "/posts/search",
    {
      author,
      ...(words ? { query: words } : {}),
      ...(search.community ? { subreddit: search.community } : {}),
      ...(from !== undefined ? { after: from } : {}),
      ...(end !== undefined ? { before: end } : {}),
      sort: "desc",
      limit: SEARCH_PAGE,
    },
    true,
  );
  const posts = raw
    .filter((p) => usable(p, p?.selftext) && p?.id)
    .map((p) => normalizePost(p))
    .filter((post) => matchesText(itemText({ type: "post", post }), search));
  const oldest = raw.at(-1)?.created_utc;
  return {
    items: posts,
    before: raw.length >= SEARCH_PAGE && Number(oldest) > 0 ? Number(oldest) : null,
  };
}

/** A Reddit post or comment no longer showing its text. */
const isGone = (item: ListingItem): boolean =>
  item.type === "post"
    ? Boolean(item.post.removed) || item.post.author === "[deleted]"
    : item.comment.body === "[deleted]" || item.comment.body === "[removed]";

/**
 * The archive's finds as Reddit shows them now: Reddit's copy (score, vote,
 * current text) where it still has one, the archived copy where Reddit's is
 * gone, and for a comment edited since, `archived` set to the text the
 * search matched. Items already in `shown` are left out.
 */
export function withLive(
  archived: ListingItem[],
  live: ListingItem[] | null,
  shown: ReadonlySet<string>,
): ArchivedResult[] {
  const current = new Map(live?.map((item) => [itemId(item), item]));
  return archived
    .filter((item) => !shown.has(itemId(item)))
    .map((copy): ArchivedResult => {
      if (!live) return { item: copy, unverified: true };
      const now = current.get(itemId(copy));
      if (!now) return { item: copy, ...(copy.type === "comment" ? { archived: copy.comment.body } : {}), gone: true };
      if (now.type === "post" || copy.type === "post")
        return isGone(now) ? { item: copy, gone: true } : { item: now };
      if (isGone(now))
        return {
          item: {
            type: "comment",
            comment: {
              ...now.comment,
              body: copy.comment.body,
              postTitle: now.comment.postTitle || copy.comment.postTitle,
            },
          },
          archived: copy.comment.body,
          gone: true,
        };
      return {
        item: {
          type: "comment",
          comment: { ...now.comment, postTitle: now.comment.postTitle || copy.comment.postTitle },
        },
        ...(now.comment.body.trim() !== copy.comment.body.trim()
          ? { archived: copy.comment.body }
          : {}),
      };
    });
}
export type ArchivedResult = {
  item: ListingItem;
  unverified?: true;
  /** A comment's archived text, when it differs from Reddit's (or Reddit's is gone). */
  archived?: string;
  /** Reddit no longer shows it. */
  gone?: true;
};

import type {
  AboutResponse,
  Account,
  ProfileSearchSort,
  Community,
  FeedResponse,
  InboxResponse,
  InboxSection,
  ListingResponse,
  PostResponse,
  RepliesResponse,
} from "../../shared/api";
import { ApiFailure } from "../../shared/api";
import { bridge, pageUrl } from "../../extension/bridge";
import type { ReaderProvider } from "../types";
import { matchesText, type CommentQuery } from "../commentQuery";
import { itemText, type SearchKind } from "../profileSearch";
import { encodeImage, UPLOAD_TIMEOUT } from "../upload";
import {
  LEMMY_FEEDS,
  commentSort,
  feedSort,
  isCommunityName,
  lemmyNumber,
  normalizeAbout,
  normalizeComments,
  normalizeCommunity,
  normalizeFollows,
  normalizeInbox,
  normalizeModerators,
  normalizePost,
  normalizeUser,
  normalizeUserListing,
  parseRoute,
  resolveLink,
  searchSort,
} from "./lemmy";

/**
 * Lemmy's half of the reader's data layer: Lemmy's v3 API (0.19) through
 * the page bridge, on the instance the reader was opened from. Moderation
 * isn't supported yet.
 */
const origin = pageUrl.origin;
const entryRoute = parseRoute(pageUrl.href)!;
/** Lemmy pages comments and search results at most 50 at a time. */
const PAGE = 50;

const query = (params: Record<string, string | number | null | undefined>) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params))
    if (value !== undefined && value !== null && value !== "") search.set(key, String(value));
  return "?" + search;
};
const json = (path: string) => bridge<any>("json", path);

/** Home is the viewer's default listing; All and Local are Lemmy's. */
const listingParams = (sub: string) =>
  sub === "Home"
    ? {}
    : LEMMY_FEEDS.includes(sub)
      ? { type_: sub }
      : { community_name: sub, type_: "All" };

const unavailable = (what: string) =>
  Promise.reject(new ApiFailure(`${what} isn't available on Lemmy in OpenRelay yet.`));

const postNumber = (id: string) => {
  const n = lemmyNumber(id, "t3");
  if (n === null) throw new ApiFailure("This post is unavailable.");
  return n;
};
const commentNumber = (id: string) => {
  const n = lemmyNumber(id, "t1");
  if (n === null) throw new ApiFailure("This comment is unavailable.");
  return n;
};

const posts = (views: unknown, from = origin) =>
  (Array.isArray(views) ? views : []).map((view) => normalizePost(view, from));

/**
 * A listing from the instance at `from`, read with `get`: through the page
 * bridge here, or straight from the reader for the hybrid feed on Reddit.
 */
export async function lemmyFeed(
  from: string,
  get: (path: string) => Promise<any>,
  sub: string,
  sort: Parameters<ReaderProvider["fetchFeed"]>[1],
  t: Parameters<ReaderProvider["fetchFeed"]>[2],
  after?: string | null,
): Promise<FeedResponse> {
  const data = await get(
    "/api/v3/post/list" +
      query({ ...listingParams(sub), sort: feedSort(sort, t), limit: 25, page_cursor: after }),
  );
  if (!Array.isArray(data?.posts))
    throw new ApiFailure("Lemmy did not return a post listing. Use Original Lemmy to continue.");
  const found = posts(data.posts, from);
  return { posts: found, after: found.length && typeof data.next_page === "string" ? data.next_page : null };
}

/** Reads one API path of an instance and returns its JSON. */
export type LemmyGet = (path: string) => Promise<any>;

/**
 * The Lemmy reader's reads for the instance at `origin`, made with `json`:
 * through the page bridge on the instance's own tab, or signed out straight
 * from the reader for the hybrid feed on Reddit, where a Lemmy post, community
 * or profile opens over the feed instead of leaving Reddit.
 */
export function lemmyReads(origin: string, json: LemmyGet) {
  const posts = (views: unknown) =>
    (Array.isArray(views) ? views : []).map((view) => normalizePost(view, origin));

  const fetchFeed: ReaderProvider["fetchFeed"] = (sub, sort, t, after) =>
    lemmyFeed(origin, json, sub, sort, t, after);

  async function fetchSearch(
    sub: string,
    q: string,
    sort: Parameters<ReaderProvider["fetchSearch"]>[2],
    after?: string | null,
  ): Promise<FeedResponse> {
    const page = Number(after) || 1;
    const data = await json(
      "/api/v3/search" +
        query({
          q,
          type_: "Posts",
          sort: searchSort(sort),
          listing_type: "All",
          ...(isCommunityName(sub) && !LEMMY_FEEDS.includes(sub) && sub !== "Home"
            ? { community_name: sub }
            : {}),
          page,
          limit: 25,
        }),
    );
    const found = posts(data?.posts);
    return { posts: found, after: found.length >= 25 ? String(page + 1) : null };
  }

  /** Up to `limit` top-level comments with their replies, `PAGE` at a time. */
  async function commentViews(post: number, sort: string, limit: number) {
    const views: unknown[] = [];
    let full = false;
    for (let page = 1; (page - 1) * PAGE < limit; page++) {
      const data = await json(
        "/api/v3/comment/list" +
          query({ post_id: post, sort, max_depth: 8, type_: "All", limit: PAGE, page }),
      );
      const list: any[] = Array.isArray(data?.comments) ? data.comments : [];
      views.push(...list);
      const roots = list.filter((view) => String(view?.comment?.path).split(".").length === 2);
      full = roots.length >= PAGE;
      if (!full) break;
    }
    return { views, more: full };
  }

  const memo = new Map<string, { at: number; value: Promise<PostResponse> }>();
  /** A post and its comments, kept for a minute unless `fresh`. */
  function fetchPost(
    id: string,
    sort: Parameters<ReaderProvider["fetchPost"]>[1],
    limit: number,
    fresh: boolean,
  ): Promise<PostResponse> {
    const key = id + ":" + sort + ":" + limit;
    const hit = memo.get(key);
    if (!fresh && hit && Date.now() - hit.at < 60000) return hit.value;
    const value = (async () => {
      const n = postNumber(id);
      const [data, comments] = await Promise.all([
        json("/api/v3/post" + query({ id: n })),
        commentViews(n, commentSort(sort), Math.max(limit, 1)),
      ]);
      if (!data?.post_view) throw new ApiFailure("This post is unavailable.");
      return {
        post: normalizePost(data.post_view, origin),
        comments: normalizeComments(comments.views as any[], origin),
        moreComments: comments.more,
      };
    })();
    memo.set(key, { at: Date.now(), value });
    value.catch(() => memo.delete(key));
    return value;
  }

  /** A comment with up to `context` parents above it and its replies below. */
  async function fetchContext(
    id: string,
    comment: string,
    sort: Parameters<ReaderProvider["fetchContext"]>[2],
    context = 3,
  ): Promise<PostResponse> {
    const c = commentNumber(comment);
    const [data, below] = await Promise.all([
      json("/api/v3/post" + query({ id: postNumber(id) })),
      json("/api/v3/comment/list" + query({ parent_id: c, sort: commentSort(sort), max_depth: 8, type_: "All" })),
    ]);
    if (!data?.post_view) throw new ApiFailure("This post is unavailable.");
    const views: any[] = Array.isArray(below?.comments) ? below.comments : [];
    const own = views.find((view) => view?.comment?.id === c);
    const ancestors = String(own?.comment?.path ?? "")
      .split(".")
      .map(Number)
      .filter((n) => n && n !== c)
      .slice(-context);
    const above = await Promise.all(
      ancestors.map((n) =>
        json("/api/v3/comment" + query({ id: n }))
          .then((reply) => reply?.comment_view)
          .catch(() => null),
      ),
    );
    return {
      post: normalizePost(data.post_view, origin),
      comments: normalizeComments([...above.filter(Boolean), ...views], origin),
      moreComments: false,
    };
  }

  async function fetchReplies(
    _post: string,
    comment: string,
    sort: Parameters<ReaderProvider["fetchReplies"]>[2],
  ): Promise<RepliesResponse> {
    const data = await json(
      "/api/v3/comment/list" +
        query({ parent_id: commentNumber(comment), sort: commentSort(sort), max_depth: 8, type_: "All" }),
    );
    // The list starts at the comment itself.
    const tree = normalizeComments(data?.comments, origin);
    const parent = tree.find((node) => node.id === comment) ?? tree[0];
    if (!parent)
      throw new ApiFailure("Lemmy did not return this thread. Open it on Lemmy to continue.");
    return { replies: parent.replies, more: parent.moreReplies };
  }

  const FEED_TITLES: Record<string, string> = {
    Home: "Your Lemmy feed",
    All: "Everything this instance knows",
    Local: `Posts on ${new URL(origin).hostname}`,
  };
  async function fetchAbout(sub: string): Promise<AboutResponse> {
    if (FEED_TITLES[sub]) return { about: { name: sub, title: FEED_TITLES[sub], nsfw: false } };
    return normalizeAbout(await json("/api/v3/community" + query({ name: sub })), sub);
  }
  async function fetchUserAbout(name: string) {
    const about = normalizeUser(await json("/api/v3/user" + query({ username: name, limit: 1 })));
    if (!about) throw new ApiFailure("This account is unavailable.");
    return about;
  }

  async function fetchUserListing(
    name: string,
    section: Parameters<ReaderProvider["fetchUserListing"]>[1],
    sort: Parameters<ReaderProvider["fetchUserListing"]>[2],
    t: Parameters<ReaderProvider["fetchUserListing"]>[3],
    after?: string | null,
  ): Promise<ListingResponse> {
    // Lemmy shows a profile's posts and comments together; voted, hidden
    // and saved lists aren't public.
    if (!["overview", "comments", "submitted"].includes(section))
      return { items: [], after: null };
    const page = Number(after) || 1;
    const data = await json(
      "/api/v3/user" + query({ username: name, sort: feedSort(sort, t), page, limit: 20 }),
    );
    const items = normalizeUserListing(data, origin).filter(
      (item) =>
        section === "overview" ||
        (section === "comments" ? item.type === "comment" : item.type === "post"),
    );
    const more =
      (Array.isArray(data?.posts) && data.posts.length >= 20) ||
      (Array.isArray(data?.comments) && data.comments.length >= 20);
    return { items, after: more ? String(page + 1) : null };
  }

  /**
   * One user's posts or comments that match a search. Lemmy's search finds the
   * words in order and knows nothing of "any of" or "none of", so it gets the
   * phrase and words, and the rest is checked here.
   */
  async function searchUser(
    name: string,
    search: CommentQuery,
    kind: SearchKind,
    sort: ProfileSearchSort,
    after?: string | null,
  ): Promise<ListingResponse> {
    const user = await json("/api/v3/user" + query({ username: name, limit: 1 }));
    const creator = Number(user?.person_view?.person?.id);
    if (!Number.isInteger(creator)) throw new ApiFailure("This account is unavailable.");
    const page = Number(after) || 1;
    const data = await json(
      "/api/v3/search" +
        query({
          q: [search.phrase, ...search.all].filter(Boolean).join(" "),
          type_: kind === "post" ? "Posts" : "Comments",
          creator_id: creator,
          sort: searchSort(sort),
          listing_type: "All",
          ...(search.community && isCommunityName(search.community)
            ? { community_name: search.community }
            : {}),
          page,
          limit: PAGE,
        }),
    );
    const list = kind === "post" ? data?.posts : data?.comments;
    const items = normalizeUserListing(
      kind === "post" ? { posts: list } : { comments: list },
      origin,
    ).filter((item) => matchesText(itemText(item), search));
    const more = Array.isArray(list) && list.length >= PAGE;
    return { items, after: more ? String(page + 1) : null };
  }

  return {
    fetchFeed,
    fetchSearch,
    fetchPost,
    fetchContext,
    fetchReplies,
    fetchAbout,
    fetchUserAbout,
    fetchUserListing,
    searchUser,
    fetchModerators: async (sub: string) =>
      normalizeModerators(await json("/api/v3/community" + query({ name: sub }))),
  } satisfies Partial<ReaderProvider>;
}
export type LemmyReads = ReturnType<typeof lemmyReads>;

const reads = lemmyReads(origin, json);
const {
  fetchFeed,
  fetchSearch,
  fetchPost,
  fetchContext,
  fetchReplies,
  fetchAbout,
  fetchUserAbout,
  fetchUserListing,
  searchUser,
} = reads;


async function fetchSubscriptions(): Promise<Community[]> {
  const data = await json("/api/v3/site");
  // The wording matches what `subscriptions.ts` reads as signed out.
  if (!data?.my_user) throw new ApiFailure("Sign in to Lemmy to see your communities (401).");
  return normalizeFollows(data).sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
  );
}

const fetchAccount = (): Promise<Account | null> => bridge<Account | null>("me");


let me: Promise<Account | null> | null = null;
/**
 * A page of the inbox. Lemmy keeps replies, mentions and private messages
 * apart; the mixed sections take a page of each. Read with `unread_only`,
 * so nothing is marked read by opening it.
 */
async function fetchInbox(
  section: InboxSection,
  after?: string | null,
  pageSize = 20,
): Promise<InboxResponse> {
  const page = Number(after) || 1;
  // Lemmy allows 50 a page.
  const limit = Math.min(50, Math.max(1, Math.round(pageSize)));
  const unread_only = section === "unread" ? "true" : "false";
  const params = query({ sort: "New", unread_only, page, limit });
  const wants = {
    replies: ["inbox", "unread", "comments", "selfreply"].includes(section),
    mentions: ["inbox", "unread", "mentions"].includes(section),
    messages: ["inbox", "unread", "messages", "sent"].includes(section),
  };
  if (!wants.replies && !wants.mentions && !wants.messages) return { items: [], after: null };
  const [replies, mentions, messages] = await Promise.all([
    wants.replies ? json("/api/v3/user/replies" + params) : null,
    wants.mentions ? json("/api/v3/user/mention" + params) : null,
    wants.messages
      ? json("/api/v3/private_message/list" + query({ unread_only, page, limit }))
      : null,
  ]);
  let items = normalizeInbox(
    { replies: replies?.replies, mentions: mentions?.mentions, messages: messages?.private_messages },
    origin,
  );
  if (section === "comments") items = items.filter((item) => item.kind === "comment_reply");
  if (section === "selfreply") items = items.filter((item) => item.kind === "post_reply");
  if (section === "messages" || section === "sent") {
    const name = (await (me ??= fetchAccount()))?.name;
    items = items.filter((item) => (item.author === name) === (section === "sent"));
  }
  const full = [replies?.replies, mentions?.mentions, messages?.private_messages].some(
    (list) => Array.isArray(list) && list.length >= limit,
  );
  return { items, after: full ? String(page + 1) : null };
}

async function searchCommunities(text: string): Promise<Community[]> {
  const data = await json(
    "/api/v3/search" + query({ q: text, type_: "Communities", sort: "TopAll", listing_type: "All", limit: 10 }),
  );
  return (Array.isArray(data?.communities) ? data.communities : [])
    .map(normalizeCommunity)
    .filter((c: Community | null): c is Community => Boolean(c));
}

export const lemmyReader: ReaderProvider = {
  name: "Lemmy",
  features: {
    writes: true,
    inbox: true,
    chat: false,
    modmail: false,
    friends: false,
    moderation: false,
    wiki: false,
    archive: false,
    images: { comments: true, messages: true, posts: true },
    galleries: false,
  },
  communityLabel: (name) => (name === "Home" || LEMMY_FEEDS.includes(name) ? name : `c/${name}`),
  isCommunity: (name) => name !== "Home" && !LEMMY_FEEDS.includes(name),
  validCommunityName: isCommunityName,
  userLabel: (name) => `@${name}`,
  baseUrl: origin,
  resolveLink: (href) => resolveLink(href, origin),
  communityUrl: (name) => new URL(`/c/${name}`, origin).href,
  loginUrl: new URL("/login", origin).href,
  // lemmy-ui picks a community by its number, so this searches the whole instance.
  searchPageUrl: (_sub, q) => new URL("/search" + query({ q, type: "Posts" }), origin).href,
  parseRoute,
  fetchInit: async () => ({
    subreddit: entryRoute.sub,
    username: null,
    loggedIn: false,
    featured: LEMMY_FEEDS,
    defaultSort: entryRoute.sort,
  }),
  fetchFeed,
  fetchSearch,
  fetchPost,
  fetchContext,
  fetchReplies,
  fetchAbout,
  fetchSubscriptions,
  fetchAccount,
  fetchUserAbout,
  fetchUserListing,
  searchUser,
  fetchInbox,
  fetchModListing: () => unavailable("Moderation"),
  searchCommunities,
  fetchModerated: async () => [],
  fetchFriends: async () => [],
  // A Lemmy community's rules are part of its sidebar.
  fetchRules: async () => [],
  fetchLinkFlairs: async () => [],
  fetchModerators: reads.fetchModerators,
  fetchWiki: async () => "",
  runAction: (op, args = {}) => bridge("action", undefined, { op, args }),
  // An image on the instance's image server, embedded by its URL.
  uploadImage: async (file) => {
    const { url } = await bridge<{ url: string }>(
      "upload",
      undefined,
      { file: await encodeImage(file) },
      UPLOAD_TIMEOUT,
    );
    return { markdown: `![](${url})`, ref: url, url };
  },
};

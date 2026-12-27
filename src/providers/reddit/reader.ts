import type {
  AboutResponse,
  Account,
  Friend,
  InboxResponse,
  InboxSection,
  Moderator,
  ModFilter,
  ModSection,
  ListingResponse,
  ProfileSection,
  ProfileSort,
  SubredditRule,
  PostFlair,
  UserAbout,
  CommentNode,
  ProfileSearchSort,
  CommentSort,
  ListingComment,
  Community,
  FeedResponse,
  FeedSort,
  InitResponse,
  PostResponse,
  PostSummary,
  RepliesResponse,
  SearchSort,
  Timeframe,
} from "../../shared/api";
import { ApiFailure, type PostTypes } from "../../shared/api";
import { bridge, pageUrl } from "../../extension/bridge";
import type { ReaderProvider, Subscriptions } from "../types";
import { encodeImage, UPLOAD_TIMEOUT } from "../upload";
import {
  eachItem,
  hideYoungScores,
  safeUrl,
  normalizeCommunity,
  normalizeFriends,
  normalizeInbox,
  normalizeListing,
  normalizeListingComment,
  normalizeModerators,
  normalizeRules,
  normalizeLinkFlairs,
  normalizeUserAbout,
  normalizeComments,
  normalizePost,
  parseRoute,
} from "./reddit";
import {
  commentSearchPath,
  searchPagePath,
  type CommentSearchPage,
  type SearchPage,
} from "./search";
import { redditQuery, type CommentQuery } from "../commentQuery";
import type { SearchKind } from "../profileSearch";
import {
  commentsPath,
  feedPagePath,
  postPagePath,
  type MoreComments,
} from "./shreddit";
import type { HtmlPage, Snapshot } from "./snapshot";

/**
 * Reddit's half of the reader's data layer: listings, posts and account
 * screens from Reddit's JSON through the page bridge, seeded from (and
 * falling back to) what the Reddit page had already loaded.
 */
const entryRoute = parseRoute(pageUrl.href)!;
const query = (params: Record<string, string | number | null | undefined>) => {
  const search = new URLSearchParams({ raw_json: "1" });
  for (const [key, value] of Object.entries(params))
    if (value !== undefined && value !== null) search.set(key, String(value));
  return "?" + search;
};
const prefix = (sub: string) =>
  sub === "Home" ? "" : "/r/" + encodeURIComponent(sub);
const json = (path: string) => bridge<any>("json", path);
let seededFeed = false;
let seededSearch = false;
/** A refused route needn't mean other reads are blocked. Retry on demand after a minute. */
const retryAt = new Map<string, number>();
const paused = (route: string) => (retryAt.get(route) ?? 0) > Date.now();
const pause = (route: string) => retryAt.set(route, Date.now() + 60_000);
const oldReddit = pageUrl.hostname === "old.reddit.com";
const refused = (error: unknown) =>
  error instanceof Error &&
  /blocked this request|sign-in or access page/.test(error.message);
const html = (path: string, cursor?: string) =>
  bridge<HtmlPage>("html", path, cursor === undefined ? undefined : { cursor });
/** Posts read from HTML, for when a post's own page is refused. */
const htmlPosts = new Map<string, PostSummary>();
/** Where to load each comment's further replies, from the HTML. */
const moreReplies = new Map<string, MoreComments>();
/**
 * Each community's `comment_score_hide_mins` (0 when it hides none or can't
 * be read), for comments read from HTML, which don't say they're hidden.
 */
const hideMinutes = new Map<string, Promise<number>>();
function scoreHideMinutes(sub: string | undefined): Promise<number> {
  if (!sub) return Promise.resolve(0);
  const key = sub.toLowerCase();
  let minutes = hideMinutes.get(key);
  if (!minutes) {
    minutes = json(prefix(sub) + "/about.json?raw_json=1").then(
      (result) => {
        const value = result?.data?.comment_score_hide_mins;
        return typeof value === "number" && value > 0 ? value : 0;
      },
      () => 0,
    );
    hideMinutes.set(key, minutes);
  }
  return minutes;
}
function remember(page: { posts?: PostSummary[]; more?: MoreComments[] }) {
  for (const post of page.posts ?? []) htmlPosts.set(post.id, post);
  for (const more of page.more ?? []) if (more.parent) moreReplies.set(more.parent, more);
}
/** Only a recognized access refusal switches sources. Leave rate limits and private pages alone. */
async function orHtml<T>(
  route: string,
  read: () => Promise<T>,
  fromHtml: () => Promise<T>,
): Promise<T> {
  if (paused(route)) return fromHtml();
  try {
    return await read();
  } catch (error) {
    if (!refused(error)) throw error;
    pause(route);
    return fromHtml();
  }
}
const fetchInit = async (): Promise<InitResponse> => ({
  subreddit: entryRoute.sub,
  username: null,
  loggedIn: false,
  featured: ["popular"],
  defaultSort: entryRoute.sort,
});
const snapshot = () => bridge<Snapshot>("snapshot");
const listing = (data: any): FeedResponse => {
  if (!Array.isArray(data?.data?.children))
    throw new ApiFailure(
      "Reddit did not return a post listing. Use Original Reddit to continue.",
    );
  const sent = data.data.children.filter((c: any) => c?.kind === "t3");
  const posts = eachItem(sent, (c) => [normalizePost(c.data)]);
  // Skipping a post Reddit sent in a new shape is fine; skipping all of them
  // would look like an empty feed.
  if (sent.length && !posts.length)
    throw new ApiFailure(
      "Reddit sent posts OpenRelay could not read. Use Original Reddit to continue.",
    );
  return { posts, after: data.data.after ?? null };
};
async function fetchFeed(
  sub: string,
  sort: FeedSort,
  t: Timeframe,
  after?: string | null,
): Promise<FeedResponse> {
  if (
    !seededFeed &&
    !after &&
    !entryRoute.postId &&
    entryRoute.query === undefined &&
    sub === entryRoute.sub &&
    sort === entryRoute.sort &&
    t === entryRoute.timeframe
  ) {
    seededFeed = true;
    const loaded = await snapshot();
    remember(loaded);
    if (loaded.posts.length)
      return { posts: loaded.posts, after: loaded.posts.at(-1)!.id };
  }
  return orHtml(
    "feed:" + sub.toLowerCase(),
    async () =>
      listing(
        await json(
          prefix(sub) + "/" + sort + ".json" + query({ t, after, limit: 25 }),
        ),
      ),
    () => htmlFeed(sub, sort, t, after),
  );
}
async function htmlFeed(
  sub: string,
  sort: FeedSort,
  t: Timeframe,
  after?: string | null,
): Promise<FeedResponse> {
  const ordinaryPage = async (): Promise<FeedResponse> => {
    const base = sub === "Home" ? "/" : "/r/" + sub + "/";
    const route = base + (sort === "hot" ? "" : sort + "/");
    const params = new URLSearchParams();
    if (sort === "top" || sort === "controversial") params.set("t", t);
    if (after) params.set("after", after);
    const page = await bridge<HtmlPage>("listing-page", route + (params.size ? "?" + params : ""));
    remember(page);
    return { posts: page.posts, after: page.posts.at(-1)?.id ?? null };
  };
  if (oldReddit || sub === "Home" || sub.includes("+")) return ordinaryPage();
  const posts: PostSummary[] = [];
  let cursor = after ?? null;
  // A community's page has about 25 posts; the popular feed's, a few.
  for (let page = 0; page < 5 && posts.length < 10; page++) {
    const path = feedPagePath(sub, sort, t, cursor);
    if (!path)
      throw new ApiFailure(
        "Reddit refused this feed, and has no other page of it. Use Original Reddit to continue.",
      );
    let loaded: HtmlPage;
    try {
      loaded = await html(path);
    } catch (error) {
      if (!refused(error)) throw error;
      return posts.length ? { posts, after: cursor } : ordinaryPage();
    }
    remember(loaded);
    const fresh = loaded.posts.filter((post) => post.id !== after && !posts.some((p) => p.id === post.id));
    if (!fresh.length) return { posts, after: null };
    posts.push(...fresh);
    cursor = fresh.at(-1)!.id;
  }
  return { posts, after: cursor };
}
async function fetchSearch(
  sub: string,
  q: string,
  sort: SearchSort,
  after?: string | null,
): Promise<FeedResponse> {
  if (
    !seededSearch &&
    !after &&
    entryRoute.query === q &&
    sub === entryRoute.sub &&
    (entryRoute.searchSort ?? "relevance") === sort
  ) {
    seededSearch = true;
    const loaded = await snapshot();
    if (loaded.posts.length)
      return { posts: loaded.posts, after: loaded.posts.at(-1)!.id };
  }
  // A cursor from the HTML search is the path of its next page.
  if (after?.startsWith("/")) return searchPage(after);
  const html = () =>
    searchPage(searchPagePath(sub, q, sort, pageUrl.hostname === "old.reddit.com"));
  return orHtml("search", async () =>
    listing(
      await json(
        prefix(sub) +
          "/search.json" +
          query({
            q,
            sort,
            after,
            limit: 25,
            restrict_sr: sub === "Home" ? 0 : 1,
          }),
      ),
    ),
    html,
  );
}
async function searchPage(path: string): Promise<FeedResponse> {
  const page = await bridge<SearchPage & { rendered?: PostSummary[] }>("search-page", path);
  if (!page.ids.length) return { posts: page.rendered ?? [], after: null };
  const posts = await postsById(page.ids, page.rendered);
  remember({ posts });
  if (!posts.length)
    throw new ApiFailure(
      "Reddit found results but would not load them. Try Original Reddit.",
    );
  const order = new Map(page.ids.map((id, index) => [id, index]));
  return {
    posts: posts.sort(
      (a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0),
    ),
    after: page.next === path ? null : page.next,
  };
}
/** Posts by full name: one /api/info call, else each post's own page. */
async function postsById(ids: string[], rendered: PostSummary[] = []): Promise<PostSummary[]> {
  if (!paused("info"))
    try {
      return listing(await json("/api/info.json" + query({ id: ids.join(",") })))
        .posts;
    } catch (error) {
      if (!refused(error)) throw error;
      pause("info");
    }
  const posts = rendered.filter(post => ids.includes(post.id));
  const missing = ids.filter(id => !posts.some(post => post.id === id));
  // Sessions refused /api/info can still open posts, a few at a time.
  for (let i = 0; i < missing.length && !paused("thread"); i += 5)
    for (const post of await Promise.all(
      missing.slice(i, i + 5).map((id) =>
        json(
          "/comments/" + id.replace(/^t3_/, "") + ".json" + query({ limit: 1, depth: 1 }),
        )
          .then((data) => listing(data?.[0]).posts[0])
          .catch(error => {
            if (refused(error)) pause("thread");
            return undefined;
          }),
      ),
    ))
      if (post) posts.push(post);
  return posts;
}
async function jsonPost(
  id: string,
  sort: CommentSort,
  limit: number,
): Promise<PostResponse> {
  const result = await json(
    "/comments/" +
      id.replace(/^t3_/, "") +
      ".json" +
      query({ sort, limit: Math.min(limit, 500) }),
  );
  if (!result?.[0]?.data?.children?.[0]?.data)
    throw new Error("This post is unavailable.");
  const tree = normalizeComments(result[1]?.data?.children);
  return {
    post: normalizePost(result[0].data.children[0].data),
    comments: tree.comments,
    moreComments: tree.more && limit < 500,
    ...(tree.more && limit >= 500
      ? {
          notice:
            "Reddit limits the comments returned here. Open the original thread to read further.",
        }
      : {}),
  };
}
/** A post from its own page, and its comments in the pieces new Reddit loads. */
async function htmlPost(
  id: string,
  sort: CommentSort,
  limit: number,
): Promise<PostResponse> {
  const known = htmlPosts.get(id);
  const page = await html(postPagePath(id) + (oldReddit ? "?sort=" + sort : "")).catch((error: unknown) => {
    if (known && !oldReddit && refused(error)) return null;
    throw error;
  });
  const post = page?.posts.find((p) => p.id === id) ?? known;
  if (!post) throw new ApiFailure("This post is unavailable.");
  htmlPosts.set(id, post);
  const hide = scoreHideMinutes(post.subreddit);
  const embedded = page && page.posts[0]?.id === id ? page : null;
  let partial = oldReddit;
  const thread = oldReddit
    ? { comments: embedded?.comments ?? [], more: false }
    : await htmlComments(id, post.subreddit, sort, limit).catch((error: unknown) => {
        if (!embedded?.comments.length || !refused(error)) throw error;
        partial = true;
        remember(embedded);
        return { comments: embedded.comments, more: false };
      });
  return {
    post,
    comments: hideYoungScores(thread.comments, await hide),
    moreComments: thread.more,
    ...(partial ? { notice: "Showing only the comments available on Reddit’s page." }
      : page ? {} : { notice: "Reddit refused this post's own page, so its text may be missing." }),
  };
}
/** Top-level comments, a page of about 25 and then pieces of about 10. */
async function htmlComments(
  id: string,
  sub: string,
  sort: CommentSort,
  limit: number,
): Promise<{ comments: CommentNode[]; more: boolean }> {
  const comments: CommentNode[] = [];
  let next: MoreComments | undefined;
  for (let piece = 0; piece < 6 && (!piece || (next && comments.length < limit / 2)); piece++) {
    const page = next ? await html(next.path, next.cursor) : await html(commentsPath(id, sub, sort));
    remember(page);
    comments.push(...page.comments.filter((c) => !comments.some((seen) => seen.id === c.id)));
    next = page.more.find((more) => !more.parent);
  }
  return { comments, more: Boolean(next) };
}
/**
 * A comment's replies from the "more replies" piece its page left; the rest
 * of a long list follows the last piece. Reddit sends only the replies after
 * those already shown, so the screen keeps those.
 */
async function htmlReplies(
  post: string,
  comment: string,
  sort: CommentSort,
): Promise<RepliesResponse> {
  // The thread on screen may not have come from this session's HTML (read
  // from JSON before Reddit refused it, a single thread, or a minute-old
  // copy): read the post's HTML to learn where this comment's replies are.
  if (!moreReplies.has(comment)) await htmlPost(post, sort, 500).catch(() => undefined);
  let next = moreReplies.get(comment);
  if (!next)
    throw new ApiFailure("Reddit did not return this thread. Open it on Reddit to continue.");
  const hide = scoreHideMinutes(htmlPosts.get(post)?.subreddit);
  const replies: CommentNode[] = [];
  for (let piece = 0; next && piece < 6; piece++) {
    const page: HtmlPage = await html(next.path, next.cursor);
    remember(page);
    replies.push(...page.comments);
    next = page.more.find((more) => !more.parent);
  }
  // The next tap carries on from here, not from the first piece again.
  if (next) moreReplies.set(comment, next);
  else moreReplies.delete(comment);
  return { replies: hideYoungScores(replies, await hide), more: Boolean(next) };
}
const memo = new Map<string, { at: number; value: Promise<PostResponse> }>();
/** A post and its comments, kept for a minute unless `fresh`. */
function redditPost(
  id: string,
  sort: CommentSort,
  limit: number,
  fresh: boolean,
): Promise<PostResponse> {
  const key = id + ":" + sort + ":" + limit;
  const hit = memo.get(key);
  if (!fresh && hit && Date.now() - hit.at < 60000) return hit.value;
  const value = (async () => {
    try {
      return await orHtml(
        "thread",
        () => jsonPost(id, sort, limit),
        () => htmlPost(id, sort, limit),
      );
    } catch (error) {
      if (id === entryRoute.postId && !fresh) {
        const loaded = await snapshot();
        const post = loaded.posts.find((p) => p.id === id);
        if (post)
          return {
            post,
            comments: hideYoungScores(loaded.comments, await scoreHideMinutes(post.subreddit)),
            moreComments: false,
            notice:
              "Showing content already loaded on Reddit. Refresh and additional comments require Reddit access.",
          };
      }
      throw error;
    }
  })();
  memo.set(key, { at: Date.now(), value });
  value.catch(() => memo.delete(key));
  return value;
}
/**
 * A single comment thread: the comment with up to `context` parents above it
 * and its replies below, as Reddit's "context" links show it.
 */
async function fetchContext(
  id: string,
  comment: string,
  sort: CommentSort,
  context = 3,
): Promise<PostResponse> {
  // Asked of JSON even once the session reads HTML: one refused read sets
  // that, while the inbox and profiles still load from JSON. The HTML has no
  // single thread, so when this is refused too the post screen shows the
  // whole post.
  const result = await json(
    "/comments/" +
      id.replace(/^t3_/, "") +
      ".json" +
      query({ comment: comment.replace(/^t1_/, ""), context, sort, limit: 100 }),
  );
  if (!result?.[0]?.data?.children?.[0]?.data)
    throw new Error("This post is unavailable.");
  const tree = normalizeComments(result[1]?.data?.children);
  return {
    post: normalizePost(result[0].data.children[0].data),
    comments: tree.comments,
    moreComments: false,
  };
}
function findComment(
  nodes: CommentNode[],
  id: string,
): CommentNode | undefined {
  for (const node of nodes) {
    if (node.id === id) return node;
    const found = findComment(node.replies, id);
    if (found) return found;
  }
}
async function fetchReplies(
  post: string,
  comment: string,
  sort: CommentSort,
  _op: string,
): Promise<RepliesResponse> {
  return orHtml("thread", () => jsonReplies(post, comment, sort), () => htmlReplies(post, comment, sort));
}
async function jsonReplies(
  post: string,
  comment: string,
  sort: CommentSort,
): Promise<RepliesResponse> {
  const result = await json(
    "/comments/" +
      post.replace(/^t3_/, "") +
      ".json" +
      query({
        comment: comment.replace(/^t1_/, ""),
        context: 0,
        sort,
        limit: 100,
      }),
  );
  const tree = normalizeComments(result?.[1]?.data?.children);
  const parent = findComment(tree.comments, comment);
  if (!parent)
    throw new ApiFailure(
      "Reddit did not return this thread. Open it on Reddit to continue.",
    );
  return { replies: parent.replies, more: parent.moreReplies };
}
async function fetchAbout(sub: string): Promise<AboutResponse> {
  if (["Home", "popular"].includes(sub))
    return {
      about: {
        name: sub,
        title: sub === "Home" ? "Your Reddit feed" : "Popular on Reddit",
        nsfw: false,
      },
    };
  return orHtml("about:" + sub.toLowerCase(), () => jsonAbout(sub), async () => {
    const subscribed = await bridge<boolean | null>("membership", sub);
    if (subscribed === null) throw new ApiFailure("Community information unavailable");
    return { about: { name: sub, title: sub, nsfw: false, subscribed } };
  });
}
async function jsonAbout(sub: string): Promise<AboutResponse> {
  const result = await json(prefix(sub) + "/about.json?raw_json=1");
  const d = result?.data;
  if (typeof d?.display_name !== "string" || !d.display_name)
    throw new ApiFailure("Community information unavailable");
  const icon = safeUrl(d.community_icon) || safeUrl(d.icon_img);
  const banner =
    safeUrl(d.banner_background_image) || safeUrl(d.banner_img) || safeUrl(d.mobile_banner_image);
  return {
    about: {
      name: d.display_name,
      ...(icon ? { icon } : {}),
      ...(banner ? { banner } : {}),
      ...(typeof d.description === "string" && d.description
        ? { sidebar: d.description }
        : {}),
      ...(typeof d.user_is_subscriber === "boolean"
        ? { subscribed: d.user_is_subscriber }
        : {}),
      ...(Array.isArray(d.allowed_media_in_comments)
        ? {
            commentMedia: d.allowed_media_in_comments.filter(
              (kind: unknown): kind is string => typeof kind === "string",
            ),
          }
        : {}),
      ...postTypes(d),
      ...(typeof d.comment_score_hide_mins === "number" && d.comment_score_hide_mins > 0
        ? { scoreHideMinutes: d.comment_score_hide_mins }
        : {}),
      title: d.title,
      description: d.public_description,
      subscribers: d.subscribers,
      active: d.accounts_active,
      nsfw: Boolean(d.over18),
    },
  };
}
/**
 * Which posts a subreddit takes, by its about page: `submission_type` is
 * `any`, `link` or `self`, and image and gallery posts count as links.
 */
const postTypes = (d: any): { postTypes?: PostTypes } => {
  const type = d?.submission_type;
  if (type !== "any" && type !== "link" && type !== "self") return {};
  const links = type !== "self";
  return {
    postTypes: {
      text: type !== "link",
      links,
      images: links && d.allow_images !== false,
      galleries: links && d.allow_galleries !== false,
    },
  };
};

/** A rendered sidebar is a partial view, even if all its links were readable. */
const fetchSubscriptions = () =>
  orHtml<Subscriptions>("subscriptions", jsonSubscriptions, () => bridge("communities"));

async function jsonSubscriptions(): Promise<Community[]> {
  const found = new Map<string, Community>();
  let after: string | null = null;
  const cursors = new Set<string>();
  for (;;) {
    const data = await json(
      "/subreddits/mine/subscriber.json" + query({ limit: 100, after }),
    );
    const children = data?.data?.children;
    if (!Array.isArray(children))
      throw new ApiFailure("Reddit did not return your subscriptions.");
    for (const child of children) {
      const community = child?.kind === "t5" && normalizeCommunity(child.data);
      if (community) found.set(community.name.toLowerCase(), community);
    }
    after = typeof data.data.after === "string" ? data.data.after : null;
    if (!after) break;
    if (cursors.has(after) || !children.length)
      throw new ApiFailure("Reddit returned an incomplete subscription list. Try again.");
    cursors.add(after);
  }
  return [...found.values()].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
  );
}
/** The signed-in account's name and profile picture, or null. */
const fetchAccount = (): Promise<Account | null> =>
  bridge<Account | null>("me");
// -- profile, inbox, moderation, friends, posting

const user = (name: string) => "/user/" + encodeURIComponent(name);

async function fetchUserAbout(name: string): Promise<UserAbout> {
  const about = normalizeUserAbout(await json(user(name) + "/about.json?raw_json=1"));
  if (!about) throw new ApiFailure("This account is unavailable.");
  return about;
}
async function fetchUserListing(
  name: string,
  section: ProfileSection,
  sort: ProfileSort,
  t: Timeframe,
  after?: string | null,
): Promise<ListingResponse> {
  return orHtml("profile:" + section, async () => {
    const data = await json(
      user(name) + "/" + section + ".json" + query({ sort, t, after, limit: 25 }),
    );
    return { items: normalizeListing(data?.data?.children), after: data?.data?.after ?? null };
  }, () => {
    const params = new URLSearchParams({ sort, t });
    if (after) params.set("after", after);
    const path = user(name) + "/" + (section === "overview" ? "" : section + "/");
    return bridge<ListingResponse>("listing-page", path + "?" + params);
  });
}
/**
 * One user's posts or comments that match a search, limited by `author:`.
 * Posts come from the post search (JSON, or Reddit's search page when that's
 * refused). Comments come from new Reddit's comment search page
 * (`/search.json` has no comments): it gives the comments' IDs and posts, and
 * the comments themselves come from `/api/info`, in the page's order; a
 * cursor is the path of the next page.
 */
async function searchUser(
  name: string,
  search: CommentQuery,
  kind: SearchKind,
  sort: ProfileSearchSort,
  after?: string | null,
): Promise<ListingResponse> {
  if (kind === "post") {
    const page = await fetchSearch("Home", redditQuery(name, search), sort, after);
    return {
      items: page.posts.map((post) => ({ type: "post" as const, post })),
      after: page.after,
    };
  }
  const path = after?.startsWith("/") ? after : commentSearchPath(redditQuery(name, search), sort);
  const page = await bridge<CommentSearchPage & { rendered?: ListingComment[] }>("search-page", path, { kind: "comments" });
  // A content script from before comment search reads the page for posts.
  if (!Array.isArray(page?.comments))
    throw new ApiFailure(
      "OpenRelay was updated. Reload it in chrome://extensions, then refresh this Reddit tab.",
    );
  if (!page.comments.length && page.rendered?.length)
    return { items: page.rendered.map(comment => ({ type: "comment", comment })), after: page.next };
  if (!page.comments.length) return { items: [], after: null };
  const found = new Map(
    (await commentsById(page.comments.map((result) => result.id), page.comments, page.rendered)).map(
      (comment) => [comment.id, comment],
    ),
  );
  if (!found.size)
    throw new ApiFailure("Reddit found comments but would not load them. Try Original Reddit.");
  const items = page.comments.flatMap((result) => {
    const comment = found.get(result.id);
    return comment
      ? [
          {
            type: "comment" as const,
            comment: {
              ...comment,
              postTitle: comment.postTitle || result.postTitle,
              subreddit: comment.subreddit || result.subreddit,
            },
          },
        ]
      : [];
  });
  return { items, after: page.next && page.next !== path ? page.next : null };
}
/**
 * Comments by fullname: one `/api/info` call, then each missing one from its
 * post's page (some old comments' long IDs aren't found by `/api/info`).
 * `/api/info` has no post titles, so those come from `known` when given.
 */
async function commentsById(
  ids: string[],
  known: { id: string; postId?: string }[] = [],
  rendered: ListingComment[] = [],
): Promise<ListingComment[]> {
  const comments: ListingComment[] = [];
  if (!paused("info"))
    try {
      for (let i = 0; i < ids.length; i += 100) {
        const data = await json("/api/info.json" + query({ id: ids.slice(i, i + 100).join(",") }));
        for (const item of normalizeListing(data?.data?.children))
          if (item.type === "comment") comments.push(item.comment);
      }
    } catch (error) {
      if (!refused(error)) throw error;
      pause("info");
    }
  for (const item of rendered)
    if (ids.includes(item.id) && !comments.some(c => c.id === item.id)) comments.push(item);
  const missing = ids.filter((id) => !comments.some((comment) => comment.id === id));
  const posts = new Map(known.map((ref) => [ref.id, ref.postId]));
  for (let i = 0; i < missing.length && !paused("thread"); i += 5)
    for (const comment of await Promise.all(
      missing.slice(i, i + 5).map(async (id) => {
        const post = posts.get(id);
        if (!post) return undefined;
        try {
          const data = await json(
            "/comments/" +
              post.replace(/^t3_/, "") +
              ".json" +
              query({ comment: id.replace(/^t1_/, ""), context: 0, limit: 1, depth: 1 }),
          );
          const raw = data?.[1]?.data?.children?.find(
            (child: any) =>
              child?.kind === "t1" && (child.data?.name === id || "t1_" + child.data?.id === id),
          )?.data;
          if (!raw) return undefined;
          return {
            ...normalizeListingComment(raw),
            postTitle: String(data?.[0]?.data?.children?.[0]?.data?.title ?? ""),
          };
        } catch (error) {
          if (refused(error)) pause("thread");
          return undefined;
        }
      }),
    ))
      if (comment) comments.push(comment);
  return comments;
}
async function fetchInbox(
  section: InboxSection,
  after?: string | null,
  limit = 25,
): Promise<InboxResponse> {
  // mark=false: opening the inbox does not mark everything read.
  const data = await json(
    "/message/" +
      section +
      ".json" +
      query({ mark: "false", after, limit: Math.min(100, Math.max(1, Math.round(limit))) }),
  );
  return { items: normalizeInbox(data?.data?.children), after: data?.data?.after ?? null };
}
async function fetchModListing(
  sub: string,
  section: ModSection,
  filter: ModFilter,
  after?: string | null,
): Promise<ListingResponse> {
  const data = await json(
    prefix(sub) +
      "/about/" +
      section +
      ".json" +
      query({ only: filter === "all" ? undefined : filter, after, limit: 25 }),
  );
  return { items: normalizeListing(data?.data?.children), after: data?.data?.after ?? null };
}
const communities = (data: any): Community[] =>
  Array.isArray(data?.data?.children)
    ? data.data.children
        .map((child: any) => (child?.kind === "t5" ? normalizeCommunity(child.data) : null))
        .filter((community: Community | null): community is Community => Boolean(community))
    : [];

/**
 * Communities matching a partial name, as Reddit's own search box suggests
 * them; falls back to community search if autocomplete is unavailable.
 */
async function searchCommunities(text: string): Promise<Community[]> {
  try {
    return communities(
      await json(
        "/api/subreddit_autocomplete_v2.json" +
          query({ query: text, include_over_18: "true", include_profiles: "false", limit: 10 }),
      ),
    );
  } catch {
    return communities(
      await json("/subreddits/search.json" + query({ q: text, include_over_18: "on", limit: 10 })),
    );
  }
}

/** Communities the viewer moderates, alphabetically. */
async function fetchModerated(): Promise<string[]> {
  const data = await json("/subreddits/mine/moderator.json" + query({ limit: 100 }));
  const names: string[] = Array.isArray(data?.data?.children)
    ? data.data.children
        .map((child: any) => normalizeCommunity(child?.data)?.name)
        .filter(Boolean)
    : [];
  return names.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
}
async function fetchFriends(): Promise<Friend[]> {
  return normalizeFriends(await json("/prefs/friends.json?raw_json=1"));
}
async function fetchRules(sub: string): Promise<SubredditRule[]> {
  return normalizeRules(await json(prefix(sub) + "/about/rules.json?raw_json=1"));
}

async function fetchLinkFlairs(sub: string): Promise<PostFlair[]> {
  return orHtml("flair:" + sub.toLowerCase(),
    async () => normalizeLinkFlairs(await json(prefix(sub) + "/api/link_flair_v2.json?raw_json=1")),
    () => bridge<PostFlair[]>("post-flairs", sub));
}

async function fetchModerators(sub: string): Promise<Moderator[]> {
  return normalizeModerators(await json(prefix(sub) + "/about/moderators.json?raw_json=1"));
}
/** The community wiki's index page as Markdown ("" when there is none). */
async function fetchWiki(sub: string): Promise<string> {
  const data = await json(prefix(sub) + "/wiki/index.json?raw_json=1");
  return typeof data?.data?.content_md === "string" ? data.data.content_md : "";
}

/** A validated write performed by the Reddit tab with the viewer's session. */
/**
 * A reply or edit may be sent twice (its media as links) with Reddit's
 * rate limit waited out in between, and a new image post is looked for
 * among the account's posts once Reddit has made it, so they get longer
 * than other writes.
 */
const LONG_WRITES = ["comment", "edit", "submit", "submit_gallery", "compose"];
const WRITE_TIMEOUT = 60000;

const runAction = (
  op: string,
  args: Record<string, unknown> = {},
): Promise<{ id?: string; url?: string; comment?: CommentNode; linked?: true; reason?: string }> =>
  bridge(
    "action",
    undefined,
    { op, args },
    LONG_WRITES.includes(op) ? (args.kind === "image" || op === "submit_gallery" ||
      String(args.text ?? "").includes("![") ? WRITE_TIMEOUT + UPLOAD_TIMEOUT : WRITE_TIMEOUT) : undefined,
  );

/**
 * An image for a reply or post, uploaded by the Reddit tab: `![img](<asset id>)`
 * in a body, the ID in a gallery, its `url` in an image post.
 */
async function uploadImage(file: Blob): Promise<{ markdown: string; ref: string; url?: string }> {
  const { id, url } = await bridge<{ id: string; url?: string }>(
    "upload",
    undefined,
    { file: await encodeImage(file) },
    UPLOAD_TIMEOUT,
  );
  return {
    markdown: `![${file.type === "image/gif" ? "gif" : "img"}](${id})`,
    ref: id,
    ...(typeof url === "string" ? { url } : {}),
  };
}

const FEEDS = ["home", "popular"];

export const redditReader: ReaderProvider = {
  name: "Reddit",
  features: {
    writes: true,
    inbox: true,
    chat: true,
    modmail: true,
    friends: true,
    moderation: true,
    wiki: true,
    archive: true,
    // Reddit's messages are plain Markdown.
    images: { comments: true, messages: false, posts: true },
    galleries: true,
  },
  communityLabel: (name) => `r/${name}`,
  isCommunity: (name) => !FEEDS.includes(name.toLowerCase()) && !name.includes("+"),
  validCommunityName: (name) => /^[A-Za-z0-9][A-Za-z0-9_]{1,20}$/.test(name),
  userLabel: (name) => `u/${name}`,
  baseUrl: "https://www.reddit.com",
  communityUrl: (name) => `https://www.reddit.com/r/${name}/`,
  loginUrl: "https://www.reddit.com/login",
  searchPageUrl: (sub, q, sort) =>
    pageUrl.origin + searchPagePath(sub, q, sort, pageUrl.hostname === "old.reddit.com"),
  parseRoute,
  fetchInit,
  fetchFeed,
  fetchSearch,
  fetchPost: redditPost,
  fetchContext,
  fetchReplies,
  fetchAbout,
  fetchSubscriptions,
  fetchAccount,
  fetchUserAbout,
  fetchUserListing,
  searchUser,
  fetchItemsById: async (refs) => {
    const posts = refs.filter((ref) => ref.id.startsWith("t3_")).map((ref) => ref.id);
    const comments = refs.filter((ref) => ref.id.startsWith("t1_"));
    const [foundPosts, foundComments] = await Promise.all([
      posts.length ? postsById(posts) : [],
      comments.length ? commentsById(comments.map((ref) => ref.id), comments) : [],
    ]);
    if (paused("thread") && foundPosts.length + foundComments.length < refs.length)
      throw new ApiFailure("Reddit couldn't verify the archived results.");
    return [
      ...foundPosts.map((post) => ({ type: "post" as const, post })),
      ...foundComments.map((comment) => ({ type: "comment" as const, comment })),
    ];
  },
  fetchInbox,
  fetchModListing,
  searchCommunities,
  fetchModerated,
  fetchFriends,
  fetchRules,
  fetchLinkFlairs,
  fetchModerators,
  fetchWiki,
  runAction,
  uploadImage,
  siteMutes: {
    list: () => bridge("muted", undefined, { op: "list" }),
    mute: (name, muted) => bridge("muted", undefined, { op: muted ? "mute" : "unmute", name }),
  },
};

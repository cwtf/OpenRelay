import type { ProfileSearchSort } from "../../shared/api.ts";

/**
 * Reddit's HTML search, for sessions that get 403 from `/search.json`. Only
 * post IDs and the next page are read from the page; the posts themselves
 * then come from `/api/info.json`, so results match every other listing.
 */
export type SearchPage = { ids: string[]; next: string | null };

/** The search page Reddit itself shows for this query, as a same-origin path. */
export function searchPagePath(
  sub: string,
  q: string,
  sort: string,
  old: boolean,
): string {
  const params = new URLSearchParams({ q, sort });
  if (sub !== "Home") params.set("restrict_sr", old ? "on" : "1");
  // Old Reddit calls posts "links"; new Reddit's search tabs say "posts".
  params.set("type", old ? "link" : "posts");
  return (
    (sub === "Home" ? "" : "/r/" + encodeURIComponent(sub)) +
    (old ? "/search" : "/search/") +
    "?" +
    params
  );
}

const SEARCH_ROUTES = [
  /^\/(?:r\/[\w+]+\/)?search\/?$/i,
  // New Reddit loads further results as HTML partials while scrolling.
  /^\/svc\/shreddit\/(?:[\w-]+\/)*[\w-]*search[\w-]*\/?$/i,
];
export function allowedSearchPagePath(path: unknown): path is string {
  if (
    typeof path !== "string" ||
    path.length > 3000 ||
    !path.startsWith("/") ||
    path.startsWith("//") ||
    path.includes("\\")
  )
    return false;
  const url = new URL(path, "https://www.reddit.com");
  if (url.origin !== "https://www.reddit.com") return false;
  return SEARCH_ROUTES.some((route) => route.test(url.pathname));
}

const decode = (value: string) =>
  value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(Number(dec)))
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
const attr = (tag: string, name: string) =>
  tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i"))?.slice(1).find(
    (value) => value !== undefined,
  );
/** A same-origin search path from a link on the page, or null. */
const searchLink = (href: string | undefined) => {
  if (!href) return null;
  let url: URL;
  try {
    url = new URL(decode(href), "https://www.reddit.com");
  } catch {
    return null;
  }
  if (!/^(?:www\.|old\.)?reddit\.com$/.test(url.hostname)) return null;
  const path = url.pathname + url.search;
  return allowedSearchPagePath(path) ? path : null;
};

/**
 * The next page of results: old Reddit's "next ›" link, or new Reddit's
 * partial that loads more.
 */
function nextPage(html: string): string | null {
  let next: string | null = null;
  for (const [tag] of html.matchAll(/<(?:a|link)\b[^>]*>/gi))
    if (/(?:^|\s)next(?:\s|$)/i.test(attr(tag, "rel") ?? ""))
      next = searchLink(attr(tag, "href")) ?? next;
  if (!next)
    for (const [tag] of html.matchAll(/<faceplate-partial\b[^>]*>/gi))
      next = searchLink(attr(tag, "src")) ?? next;
  return next;
}

/** Post IDs in page order, and the path of the next page of results. */
export function parseSearchPage(html: string): SearchPage {
  const unique = (values: Iterable<string>) => [...new Set(values)].slice(0, 100);
  // Result units carry the post's full name (`.search-result-link` on old
  // Reddit, the telemetry trackers on new Reddit); comment, community and
  // user results use other prefixes and are skipped.
  let ids = unique(
    Array.from(
      html.matchAll(
        /\s(?:data-fullname|data-thingid|thingid|post-id|data-post-id|id)\s*=\s*["'](t3_[a-z0-9]+)["']/gi,
      ),
      (match) => match[1]!.toLowerCase(),
    ),
  );
  // Without those, fall back to the posts the page links to.
  if (!ids.length)
    ids = unique(
      Array.from(
        html.matchAll(
          /\shref\s*=\s*["'](?:https:\/\/(?:www\.|old\.)?reddit\.com)?\/r\/[\w]+\/comments\/([a-z0-9]+)\//gi,
        ),
        (match) => "t3_" + match[1]!.toLowerCase(),
      ),
    );
  return { ids, next: ids.length ? nextPage(html) : null };
}

// -- comment search (new Reddit's comments tab)

/** A comment the search found, with what the page says of its post. */
export type CommentResult = {
  id: string;
  postId: string;
  postTitle: string;
  subreddit: string;
};
export type CommentSearchPage = { comments: CommentResult[]; next: string | null };

/** New Reddit's comment search for a query (`author:` and all). */
export function commentSearchPath(q: string, sort: ProfileSearchSort): string {
  return "/search/?" + new URLSearchParams({ q, type: "comments", sort });
}

const T1 = /^t1_[a-z0-9]{1,16}$/;
const T3 = /^t3_[a-z0-9]{1,16}$/;
const SUB = /^\w{1,30}$/;

/**
 * Comments in page order, and the next page. Each result carries a tracking
 * blob naming the comment, its parent (also shown on the page, so never
 * taken) and its post; without those, the comments' own links are used.
 */
export function parseCommentSearchPage(html: string): CommentSearchPage {
  const found = new Map<string, CommentResult>();
  for (const match of html.matchAll(
    /\sdata-faceplate-tracking-context\s*=\s*"([^"]*)"/gi,
  )) {
    if (found.size >= 100) break;
    let context: any;
    try {
      context = JSON.parse(decode(match[1]!));
    } catch {
      continue;
    }
    const id = String(context?.comment?.id ?? "").toLowerCase();
    if (!T1.test(id) || found.has(id)) continue;
    const postId = String(context.comment.post_id ?? context.post?.id ?? "").toLowerCase();
    const subreddit = String(context.subreddit?.name ?? "");
    found.set(id, {
      id,
      postId: T3.test(postId) ? postId : "",
      postTitle: String(context.post?.title ?? "").slice(0, 300),
      subreddit: SUB.test(subreddit) ? subreddit : "",
    });
  }
  if (!found.size)
    for (const match of html.matchAll(
      /\shref\s*=\s*["'](?:https:\/\/(?:www\.|old\.)?reddit\.com)?\/r\/(\w+)\/comments\/([a-z0-9]+)\/[^/"'?#]*\/([a-z0-9]+)\/?["'?#]/gi,
    )) {
      if (found.size >= 100) break;
      const id = "t1_" + match[3]!.toLowerCase();
      if (!T1.test(id) || found.has(id)) continue;
      found.set(id, {
        id,
        postId: "t3_" + match[2]!.toLowerCase(),
        postTitle: "",
        subreddit: match[1]!,
      });
    }
  const comments = [...found.values()];
  return { comments, next: comments.length ? nextPage(html) : null };
}

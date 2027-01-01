import { normalizePost, normalizeComments, normalizeListingComment, safeUrl } from "./reddit";
import { REDDIT_HOSTS } from "../hosts";
import { allowedHtmlPath, htmlToMarkdown, type MoreComments } from "./shreddit";
import type { PostDetail, CommentNode, ListingItem, ListingResponse, PostSummary } from "../../shared/api";

export type Snapshot = { posts: PostDetail[]; comments: CommentNode[] };
/** A page of new Reddit's HTML, and where to load the comments it left out. */
export type HtmlPage = Snapshot & { more: MoreComments[] };

type Raw = Record<string, unknown>;
const time = (value: string | null | undefined) => (Date.parse(value || "") || Date.now()) / 1000;
/** What `el` holds itself, not a post or comment nested in it. */
const own = (el: Element, selector: string): Element[] =>
  Array.from(el.querySelectorAll(selector)).filter(
    (found) => found.parentElement?.closest(el.localName) === el,
  );
/** A body slot as Reddit Markdown: Reddit renders it as HTML from its richtext. */
const bodyOf = (slot: Element | undefined, post: string) =>
  slot ? htmlToMarkdown(slot, post) : undefined;
/** The widest picture a `srcset` offers, else `src`. */
function picture(img: Element) {
  let url = img.getAttribute("src") || img.getAttribute("data-lazy-src") || "";
  let widest = 0;
  for (const entry of (img.getAttribute("srcset") || img.getAttribute("data-lazy-srcset") || "").split(",")) {
    const [src, size] = entry.trim().split(/\s+/);
    const width = parseInt(size ?? "", 10);
    if (src && width > widest) [url, widest] = [src, width];
  }
  const width = Number(img.getAttribute("width"));
  const height = Number(img.getAttribute("height"));
  return { url, ...(width && height ? { width, height } : {}) };
}

/** A post's text; a feed wraps its preview in a link to the post. */
function textBody(el: Element, permalink: string): Element | undefined {
  const slot = own(el, '[slot="text-body"]')[0];
  const link = slot?.querySelector("a[href]");
  return link &&
    safeUrl(link.getAttribute("href")) === safeUrl(permalink) &&
    link.textContent?.trim() === slot!.textContent?.trim()
    ? link
    : slot;
}

/** A `<shreddit-post>` as Reddit's JSON describes a post. */
function shredditPost(el: Element, readBody = bodyOf): Raw | null {
  const attr = (name: string) => el.getAttribute(name) ?? "";
  const id = attr("id");
  if (!/^t3_[a-z0-9]+$/i.test(id) || el.hasAttribute("promoted")) return null;
  const title = attr("post-title") || own(el, '[slot="title"]')[0]?.textContent?.trim();
  if (!title) return null;
  const type = attr("post-type");
  const permalink = attr("permalink");
  const raw: Raw = {
    name: id,
    id: id.slice(3),
    title,
    author: attr("author"),
    subreddit: attr("subreddit-name") || attr("subreddit-prefixed-name").replace(/^r\//, ""),
    permalink,
    url: attr("content-href") || permalink,
    domain: attr("domain"),
    created_utc: time(attr("created-timestamp") || own(el, "time")[0]?.getAttribute("datetime")),
    score: Number(attr("score")),
    num_comments: Number(attr("comment-count")),
    is_self: type === "text",
    selftext: readBody(textBody(el, permalink), id),
    over_18: el.hasAttribute("nsfw"),
    spoiler: el.hasAttribute("spoiler"),
    saved: el.hasAttribute("saved") ? attr("saved") !== "false" : undefined,
    post_hint: type === "image" ? "image" : undefined,
  };
  const flair = own(el, "shreddit-post-flair")[0]?.textContent?.replace(/\s+/g, " ").trim();
  if (flair) raw.link_flair_text = flair;
  // Media pictures are labelled "r/<community> - <title>"; avatars and
  // blurred backdrops aren't.
  const shown =
    own(el, "img[data-post-media-primary]")[0] ??
    own(el, "img").find((img) => /^r\/\w+ - /.test(img.getAttribute("alt") ?? ""));
  const player = own(el, "shreddit-player, shreddit-player-2")[0];
  const poster = player?.getAttribute("poster");
  const preview = poster ? { url: poster } : shown && picture(shown);
  if (preview?.url) raw.preview = { images: [{ source: preview }] };
  const source = safeUrl(player?.getAttribute("src"));
  if (source) {
    // Reddit can serve a GIF as a direct MP4 (a .gif URL with format=mp4).
    // Keep its source type and GIF flag for muted, looping playback.
    const src = new URL(source);
    const mp4 = /\.mp4$/i.test(src.pathname) || src.searchParams.get("format") === "mp4";
    raw.media = { reddit_video: {
      [mp4 ? "fallback_url" : "hls_url"]: source,
      is_gif: type === "gif" || Boolean(player?.hasAttribute("gif")),
    } };
  }
  const slides = own(el, "gallery-carousel li").flatMap((slide) => {
    const sized = slide.querySelector("img[width]");
    const full = slide.querySelector("zoomable-img img") ?? sized;
    const url = full && (full.getAttribute("src") || full.getAttribute("data-lazy-src"));
    return url
      ? [{ u: url, x: Number(sized?.getAttribute("width")), y: Number(sized?.getAttribute("height")) }]
      : [];
  });
  if (slides.length) {
    raw.gallery_data = { items: slides.map((_, i) => ({ media_id: String(i) })) };
    raw.media_metadata = Object.fromEntries(slides.map((s, i) => [String(i), { s }]));
  }
  return raw;
}

/** An old Reddit `.thing.link`. */
function oldRedditPost(el: Element): Raw | null {
  const attr = (name: string) => el.getAttribute(name) ?? "";
  const id = attr("data-fullname");
  if (!/^t3_[a-z0-9]+$/i.test(id)) return null;
  const title = el.querySelector("a.title")?.textContent?.trim();
  if (!title) return null;
  const img = el.querySelector<HTMLImageElement>(
    "img.preview-img, .thumbnail img, img.media-lightbox-img",
  );
  const permalink =
    attr("data-permalink") || el.querySelector<HTMLAnchorElement>("a.comments")?.href;
  return {
    name: id,
    id: id.slice(3),
    title,
    author: attr("data-author"),
    subreddit: attr("data-subreddit"),
    permalink,
    url: attr("data-url") || permalink,
    domain: attr("data-domain"),
    created_utc: time(el.querySelector("time")?.getAttribute("datetime")),
    score: Number(attr("data-score")),
    num_comments: Number(attr("data-comments-count")),
    is_self: el.classList.contains("self"),
    selftext: el.querySelector(".usertext-body .md")?.textContent?.trim(),
    over_18: el.classList.contains("over18"),
    spoiler: el.classList.contains("spoiler"),
    saved: el.classList.contains("saved"),
    thumbnail: img?.src,
    preview: img
      ? {
          images: [
            {
              source: {
                url: img.src,
                width: img.naturalWidth || 640,
                height: img.naturalHeight || 480,
              },
            },
          ],
        }
      : undefined,
  };
}

/** A `<shreddit-comment>` or old Reddit `.thing.comment`, as Reddit's JSON describes it. */
function comment(el: Element, postId: string, readBody = bodyOf): Raw | null {
  const attr = (name: string) => el.getAttribute(name);
  const id = attr("thingid") || attr("data-fullname") || "";
  if (!/^t1_[a-z0-9]+$/i.test(id)) return null;
  const parentEl = el.parentElement?.closest("shreddit-comment, .thing.comment");
  const author = attr("author") || attr("data-author");
  const slot = own(el, '[slot="comment"]')[0];
  return {
    name: id,
    parent_id:
      attr("parentid") ||
      parentEl?.getAttribute("thingid") ||
      parentEl?.getAttribute("data-fullname") ||
      attr("postid") ||
      postId,
    author,
    body: slot
      ? readBody(slot, attr("postid") || postId)
      : el.querySelector(":scope > .entry .usertext-body .md")?.textContent?.trim() ||
        (author ? "" : "[deleted]"),
    score: Number(attr("score") || attr("data-score")),
    // Old Reddit writes "[score hidden]" in place of the score.
    score_hidden: Boolean(el.querySelector(":scope > .entry .score-hidden")),
    created_utc: time(attr("created") || el.querySelector("time")?.getAttribute("datetime")),
    permalink:
      safeUrl(attr("permalink") || el.querySelector<HTMLAnchorElement>("a.bylink")?.href) ||
      "",
    is_submitter: el.hasAttribute("is-op"),
  };
}

/** Where to load the comments a page of new Reddit's HTML left out. */
function moreComments(doc: Document | DocumentFragment): MoreComments[] {
  const found: MoreComments[] = [];
  for (const el of doc.querySelectorAll('faceplate-partial[src*="/more-comments/"]')) {
    const path = el.getAttribute("src");
    const cursor = el.querySelector('input[name="cursor"]')?.getAttribute("value");
    if (allowedHtmlPath(path, cursor ?? ""))
      found.push({
        parent: el.closest("shreddit-comment")?.getAttribute("thingid") ?? "",
        path,
        cursor: cursor!,
      });
  }
  return found;
}

/**
 * A page or piece Reddit sent, read away from the page: Reddit's own script
 * would first unpack the posts and comments it defers into `<template>`s.
 */
function unpack(doc: Document | DocumentFragment) {
  for (let round = 0; round < 5; round++) {
    const deferred = Array.from(doc.querySelectorAll("template")).filter((t) =>
      t.content.querySelector(
        'shreddit-post, shreddit-comment, faceplate-partial[src*="/more-comments/"]',
      ),
    );
    if (!deferred.length) break;
    for (const t of deferred) t.replaceWith(t.content);
  }
}
export function readHtmlPage(doc: Document): HtmlPage {
  unpack(doc);
  return readSnapshot(doc);
}

/** Template contents stay inert. Never attach the capture to a live document. */
export function readWaybackSnapshot(html: string, postId: string): Snapshot {
  const template = document.createElement("template");
  template.innerHTML = html;
  const doc = template.content;
  unpack(doc);
  for (const el of doc.querySelectorAll(
    "script, style, noscript, template, iframe, object, embed, svg, img, video, audio, link, base, shreddit-player, shreddit-player-2, faceplate-partial",
  )) el.remove();
  for (const el of doc.querySelectorAll("shreddit-comment[postid]")) {
    if (el.getAttribute("postid") !== postId) el.remove();
  }
  // Older Reddit pages put the byline and score in the visible row only.
  for (const el of doc.querySelectorAll(".thing.comment, .thing.link")) {
    const author = el.querySelector(":scope > .entry .tagline a.author")?.textContent?.trim();
    if (author && !el.hasAttribute("data-author")) el.setAttribute("data-author", author);
    const score = el.querySelector(":scope > .entry .score.unvoted, :scope > .midcol .score.unvoted")
      ?.textContent?.match(/^-?\d+/)?.[0];
    if (score && !el.hasAttribute("data-score")) el.setAttribute("data-score", score);
  }
  for (const el of doc.querySelectorAll("p, br, li, blockquote, pre")) el.after("\n");
  return readSnapshot(doc, (el) => el?.textContent?.trim());
}

/** Compact search cards have permalinks and titles even without a full post element. */
export function searchCards(doc: Document): PostSummary[] {
  const posts = readHtmlPage(doc).posts;
  for (const card of doc.querySelectorAll('search-telemetry-tracker[data-thingid^="t3_"], .search-result-link, [data-testid="search-sdui-post"]')) {
    const link = card.querySelector('a[data-testid="post-title"], a.search-title, a[href*="/comments/"]');
    const title = link?.textContent?.trim();
    const permalink = safeUrl(link?.getAttribute("href"));
    if (!title || !permalink) continue;
    const url = new URL(permalink);
    const match = /^\/r\/(\w+)\/comments\/([a-z0-9]+)\//i.exec(url.pathname);
    if (!match || !/^(?:www\.|old\.)?reddit\.com$/.test(url.hostname)) continue;
    const id = "t3_" + match[2];
    const claimed = card.getAttribute("data-thingid") || card.getAttribute("data-fullname");
    if ((claimed && claimed !== id) || posts.some(p => p.id === id)) continue;
    posts.push(normalizePost({
      name: id, id: match[2], title, permalink, url: permalink, subreddit: match[1],
      author: card.querySelector('a[href*="/user/"]')?.textContent?.trim().replace(/^u\//, ""),
      created_utc: time(card.querySelector("time")?.getAttribute("datetime")),
      over_18: card.hasAttribute("nsfw") || !!card.querySelector(".nsfw-stamp"),
      hide_score: true,
    }));
  }
  return posts;
}

const postSelector = "shreddit-post, .thing.link";

/** Some previews have a full post, others just a linked title and byline. */
function linkedOriginal(preview: Element, outer: Raw): Raw | undefined {
  const links = [...preview.querySelectorAll('a[href*="/comments/"]'), preview];
  for (const link of links) {
    if (link.closest('[slot="text-body"], .usertext-body, shreddit-comment')) continue;
    const href = safeUrl(link.matches(postSelector) ? link.getAttribute("content-href") :
      link.getAttribute("permalink") || link.getAttribute("href"));
    if (!href) continue;
    const url = new URL(href);
    if (!REDDIT_HOSTS.includes(url.hostname)) continue;
    const match = /^\/r\/(\w+)\/comments\/([a-z0-9]+)(?:\/[^/]*)?\/?$/i.exec(url.pathname);
    if (!match || "t3_" + match[2] === outer.name) continue;
    if (link.matches(postSelector)) {
      // Only a destination is available. Don't copy the wrapper's byline or stats.
      return {
        name: "t3_" + match[2], id: match[2], subreddit: match[1], permalink: href,
        url: href, title: "Original post", author: "[unknown]", created_utc: 0,
        hide_score: true, num_comments: null,
      };
    }
    const card = preview.matches(postSelector) ? link : preview;
    const title = card.getAttribute("post-title") ||
      card.querySelector('[slot="title"], .crosspost-preview-title, h1, h2, h3, a.title')?.textContent?.trim() ||
      link.getAttribute("aria-label") || link.textContent?.trim();
    if (!title) continue;
    const author = card.querySelector('a[href*="/user/"]')?.getAttribute("href")?.match(/\/user\/([\w-]+)/i);
    const score = card.getAttribute("score") ?? card.getAttribute("data-score");
    const date = card.getAttribute("created-timestamp") || card.querySelector("time")?.getAttribute("datetime");
    return {
      name: "t3_" + match[2], id: match[2], subreddit: match[1], title,
      permalink: href, url: outer.url || href,
      author: card.getAttribute("author") || author?.[1] || "[unknown]",
      created_utc: date ? time(date) : 0,
      score, hide_score: score === null,
      num_comments: card.getAttribute("comment-count") ?? card.getAttribute("data-comments-count"),
    };
  }
}

/** Keep embedded originals out of the listing and apply the JSON crosspost rules. */
function listingPost(el: Element, readBody = bodyOf): Raw | null {
  if (el.parentElement?.closest(postSelector)) return null;
  const read = (node: Element) => node.localName === "shreddit-post"
    ? shredditPost(node, readBody) : oldRedditPost(node);
  const raw = read(el);
  if (!raw) return null;
  const nested = el.querySelector(postSelector);
  const marked = el.getAttribute("post-type") === "crosspost";
  const preview = el.querySelector('shreddit-crosspost, [slot="crosspost"], .crosspost-preview') ??
    (marked ? el.querySelector('[slot="post-media-container"]') ?? el : null);
  const original = (nested && read(nested)) ?? (preview && linkedOriginal(preview, raw)) ??
    (marked && preview !== el && linkedOriginal(el, raw));
  if (original && original.name !== raw.name) raw.crosspost_parent_list = [original];
  else if (marked || preview) raw.crosspost_parent = true;
  return raw;
}

/** Preserve native profile order. Never attach a comment to a guessed post. */
export function profileListing(doc: Document): ListingResponse {
  unpack(doc);
  const items: ListingItem[] = [];
  const seen = new Set<string>();
  for (const el of doc.querySelectorAll("shreddit-post, .thing.link, shreddit-comment, .thing.comment")) {
    if (el.matches("shreddit-post, .thing.link")) {
      const raw = listingPost(el);
      if (raw && !seen.has(String(raw.name))) {
        items.push({ type: "post", post: normalizePost(raw) });
        seen.add(String(raw.name));
      }
      continue;
    }
    const raw = comment(el, "");
    if (!raw || seen.has(String(raw.name))) continue;
    const link = safeUrl(raw.permalink);
    const match = link && /^\/r\/(\w+)\/comments\/([a-z0-9]+)\//i.exec(new URL(link).pathname);
    if (!match) continue;
    seen.add(String(raw.name));
    items.push({ type: "comment", comment: normalizeListingComment({
      ...raw, link_id: "t3_" + match[2], subreddit: match[1],
      link_title: el.getAttribute("post-title") || el.querySelector(".title")?.textContent,
    }) });
  }
  const next = safeUrl(doc.querySelector('a[rel~="next"], .next-button a')?.getAttribute("href"));
  const after = next && new URL(next).searchParams.get("after");
  return { items, after: after && /^t[13]_[a-z0-9]+$/i.test(after) ? after : null };
}

/** The posts and comment tree on a page. */
export function readSnapshot(doc: Document | DocumentFragment, readBody = bodyOf): HtmlPage {
  const posts: PostDetail[] = [];
  const seen = new Set<string>();
  for (const el of doc.querySelectorAll(postSelector)) {
    const raw = listingPost(el, readBody);
    if (!raw || seen.has(String(raw.name))) continue;
    seen.add(String(raw.name));
    posts.push(normalizePost(raw));
  }
  const more = moreComments(doc);
  const withMore = new Set(more.map((m) => m.parent));
  const comments: CommentNode[] = [];
  const byId = new Map<string, CommentNode>();
  for (const el of doc.querySelectorAll("shreddit-comment, .thing.comment")) {
    const raw = comment(el, posts[0]?.id ?? "", readBody);
    if (!raw || byId.has(String(raw.name))) continue;
    if (!raw.permalink) raw.permalink = posts[0]?.permalink ?? "";
    const [node] = normalizeComments([{ kind: "t1", data: raw }]).comments;
    if (node) byId.set(node.id, { ...node, moreReplies: withMore.has(node.id) });
  }
  for (const node of byId.values()) {
    const parent = byId.get(node.parentId);
    if (parent) parent.replies.push(node);
    else comments.push(node);
  }
  return { posts, comments, more };
}

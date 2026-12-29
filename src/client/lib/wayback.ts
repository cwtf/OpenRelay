import { readerHost } from "../../hosts/reader";
import { readWaybackSnapshot } from "../../providers/reddit/snapshot";
import type { PostResponse } from "../../shared/api";
import { addWaybackComments, waybackThreadUrl } from "./archive";
import { allComments } from "./replies";

const options = {
  credentials: "omit",
  referrerPolicy: "no-referrer",
  redirect: "error",
} as const;

/** Chrome has an optional host grant. Native hosts read the same bounded HTML outside the WebView. */
async function replay(url: string, signal: AbortSignal): Promise<string> {
  const host = readerHost();
  if (host.fetchWayback) return host.fetchWayback(url);
  const response = await fetch(url, { ...options, signal });
  if (!response.ok || !response.body || !response.headers.get("content-type")?.startsWith("text/html"))
    throw new Error("Unavailable capture");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let html = "";
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return html + decoder.decode();
    size += value.length;
    if (size > 8 * 1024 * 1024) {
      await reader.cancel();
      throw new Error("Capture too large");
    }
    html += decoder.decode(value, { stream: true });
  }
}

/** The availability response is untrusted. Only replay this exact Reddit path on Wayback. */
async function closest(thread: string, timestamp: string, signal: AbortSignal) {
  const url = new URL("https://archive.org/wayback/available");
  url.searchParams.set("url", thread);
  if (timestamp) url.searchParams.set("timestamp", timestamp);
  const response = await fetch(url, { ...options, signal });
  if (!response.ok) throw new Error("Lookup failed");
  const hit = (await response.json())?.archived_snapshots?.closest;
  if (!hit?.available || String(hit.status) !== "200") return;
  const match = /^https?:\/\/web\.archive\.org\/web\/(\d{14})\/(https?:\/\/(?:(?:www|old)\.)?reddit\.com(?::80)?\/[^?#]+)$/i.exec(hit.url);
  if (!match || match[1] !== hit.timestamp) return;
  const original = new URL(match[2]!);
  if (original.port || original.pathname.replace(/\/$/, "").toLowerCase() !==
    new URL(thread).pathname.replace(/\/$/, "").toLowerCase()) return;
  const iso = match[1]!.replace(/(....)(..)(..)(..)(..)(..)/, "$1-$2-$3T$4:$5:$6Z");
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return;
  return { at, url: "https://web.archive.org/web/" + match[1] + "/" + original.href };
}

const placeholder = /^\[\s*(?:deleted|removed)(?: by [^\]]*)?\s*\]$/i;

function parseCapture(html: string, thread: string, id: string, at: number, deleted: ReadonlySet<string>) {
  const { posts, comments } = readWaybackSnapshot(html, id);
  const post = posts.find((p) => p.id === id);
  if (!post) return;
  // An older snapshot must never undo a deletion recorded by a newer one.
  if (post.removed === "author" || deleted.has(id) || /^\[\s*deleted\s*\]$/i.test(post.title) ||
      (post.author === "[deleted]" && post.removed !== "mods")) return null;
  // Keep only text. Snapshot links, previews and reply cursors don't belong to the live reader.
  post.permalink = thread;
  post.url = thread;
  post.subreddit ||= new URL(thread).pathname.match(/^\/r\/(\w+)\//)?.[1] ?? "";
  post.media = { kind: "self" };
  delete post.thumb;
  post.capturedAt = post.waybackAt = at;
  if (placeholder.test(post.body ?? "") || placeholder.test(post.title)) {
    post.removed = "mods";
    post.body = post.excerpt = "";
  }
  for (const { node } of allComments(comments)) {
    node.moreReplies = false;
    node.permalink = thread.replace(/\/?$/, "/") + node.id.slice(3) + "/";
    if (deleted.has(node.id) || node.author === "[deleted]" || !node.body || placeholder.test(node.body)) {
      node.removed = deleted.has(node.id) || node.removed !== "mods" ? "author" : "mods";
      node.author = "[deleted]";
      node.body = node.removed === "author" ? "[deleted]" : "[removed]";
    } else {
      node.waybackAt = at;
      node.archive = "restored";
    }
  }
  return { post, comments, moreComments: false };
}

/** Request optional access during the restore tap. Only send the URL if a gap remains. */
export function prepareWayback(
  postId: string, permalink: string | undefined, createdAt: number | undefined,
  deleted: ReadonlySet<string>,
) {
  const allowed = readerHost().allowWayback?.().catch(() => false) ?? true;
  return async (wanted?: ReadonlySet<string>) => {
    if (!(await allowed))
      throw new Error("Wayback access was declined. You can still open the calendar.");
    return waybackThread(postId, permalink, createdAt, deleted, wanted);
  };
}

/** Try the latest capture, then one near publication if the requested text is missing. */
async function waybackThread(
  postId: string, permalink: string | undefined, createdAt: number | undefined,
  deleted: ReadonlySet<string>, wanted?: ReadonlySet<string>,
): Promise<PostResponse> {
  const thread = waybackThreadUrl(postId, permalink);
  const id = "t3_" + postId.replace(/^t3_/, "");
  const signal = AbortSignal.timeout(30000);
  let page: PostResponse | undefined;
  let previous: number | undefined;
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const start = createdAt || page?.post.createdAt;
      if (attempt && !start) break;
      const stamp = attempt ? new Date(start! + 3600000).toISOString().replace(/\D/g, "").slice(0, 14) : "";
      const capture = await closest(thread, stamp, signal);
      if (!capture || capture.at === previous) break;
      previous = capture.at;
      const copy = parseCapture(await replay(capture.url, signal), thread, id, capture.at, deleted);
      if (copy === null) break;
      if (!copy) continue;
      if (!page) page = copy;
      else {
        if ((!page.post.body || page.post.removed) && copy.post.body && !copy.post.removed) page.post = copy.post;
        page.comments = addWaybackComments(page.comments, copy.comments);
      }
      const found = new Set(allComments(page.comments).filter(({ node }) => node.waybackAt).map(({ node }) => node.id));
      if (!page.post.removed && (page.post.body || !wanted)) found.add(id);
      if (wanted ? [...wanted].every((key) => found.has(key)) : found.has(id) && found.size > 1) break;
    }
  } catch {
    if (!page) throw new Error("Couldn't load the Wayback snapshot. Try again or open the calendar.");
  }
  if (!page) throw new Error("Wayback has no readable copy of this thread.");
  return page;
}

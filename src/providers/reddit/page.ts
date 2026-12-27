import type { PageProvider, PageRequest } from "../types";
import { apiAction, apiUpload, apiVote, csrfToken, SessionUnavailable, stagedMedia } from "./writes";
import { nativeToggle, pageAccount, pageCommunities, pageMembership } from "./dom";
import { nativeCompose, nativeFlairs } from "./composer";
import { rememberFile } from "./nativeMedia";
import { decodeImage } from "../upload";
import { forwardVote, readNativeVote, isThingId } from "./votes";
import { allowedJsonPath, CHAT_BADGE, normalizeAccount, parseRoute } from "./reddit";
import { allowedSearchPagePath, parseCommentSearchPage, parseSearchPage } from "./search";
import { profileListing, readHtmlPage, readSnapshot, searchCards } from "./snapshot";
import { allowedHtmlPath, allowedListingPath } from "./shreddit";
import { apiMute, parseMutedState } from "./mutes";

/**
 * Reddit's half of the page bridge, in the content script on Reddit's
 * origin. Requests run same-origin with the tab's session; the session
 * modhash stays in `writes.ts` and never reaches the reader.
 */
async function read(path: string, accept: string, form?: URLSearchParams) {
  const response = await fetch(new URL(path, location.origin), {
    credentials: "same-origin",
    mode: "same-origin",
    signal: AbortSignal.timeout(18000),
    headers: { Accept: accept },
    ...(form ? { method: "POST", body: form } : {}),
  });
  if (response.status === 403 || response.status === 401) {
    // A community that is private or quarantined says why; a session Reddit
    // won't serve at all (signed out, it refuses all JSON) gets a block page.
    const reason = await response.json().then((body) => body?.reason, () => undefined);
    if (typeof reason !== "string")
      throw new Error("Reddit blocked this request (" + response.status + "). Try Original Reddit.");
  }
  if (!response.ok)
    throw new Error(
      response.status === 429
        ? "Reddit is rate limiting requests. Please wait and try again."
        : "Reddit could not load this content (" +
            response.status +
            "). Try Original Reddit.",
    );
  return response;
}

/** Use the live feed when Reddit has appended another batch. For other routes
 * parse the requested page without navigating away from the reader's stack. */
async function listingPage(path: string) {
  const url = new URL(path, location.origin);
  const after = url.searchParams.get("after");
  const here = parseRoute(location.href);
  const target = parseRoute(url.href);
  if (after && target && here && !here.postId && here.query === undefined &&
      target.sub === here.sub && target.sort === here.sort && target.timeframe === here.timeframe) {
    const page = readSnapshot(document);
    const last = page.posts.findIndex(post => post.id === after);
    if (last >= 0 && last + 1 < page.posts.length)
      return { ...page, posts: page.posts.slice(last + 1) };
  }
  const response = await read(path, "text/html");
  const arrived = new URL(response.url);
  if (!response.headers.get("content-type")?.includes("html") ||
      arrived.origin !== url.origin ||
      arrived.pathname.replace(/\/$/, "") !== url.pathname.replace(/\/$/, ""))
    throw new Error("Reddit returned a different page. Try Original Reddit.");
  const doc = new DOMParser().parseFromString(await response.text(), "text/html");
  if (isGatePage(doc)) throw new Error("Open Original Reddit to continue.");
  if (path.startsWith("/user/")) {
    const listing = profileListing(doc);
    if (listing.after === after) listing.after = null;
    if (!listing.items.length && !doc.querySelector(".noresults, shreddit-empty-state"))
      throw new Error("Reddit didn't show this profile section. Try Original Reddit.");
    return listing;
  }
  const page = readHtmlPage(doc);
  const last = page.posts.findIndex(post => post.id === after);
  if (last >= 0) page.posts = page.posts.slice(last + 1);
  if (!after && !page.posts.length) throw new Error("Reddit didn't show this feed. Try Original Reddit.");
  return page;
}
/** The native header and sidebar can hydrate after the initial listing. */
async function whenRendered<T>(sample: () => T | undefined): Promise<T | undefined> {
  for (let attempt = 0; attempt < 6; attempt++) {
    const value = sample();
    if (value !== undefined) return value;
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  return sample();
}

/** The form new Reddit posts for more comments, with its CSRF cookie if set. */
function moreCommentsForm(cursor: string) {
  const form = new URLSearchParams({ cursor });
  const csrf = csrfToken(document.cookie);
  if (csrf) form.set("csrf_token", csrf);
  return form;
}

let blockedViewer: string | undefined;
async function handle(
  { action, path, payload }: PageRequest,
  active: boolean,
): Promise<unknown> {
  if (action === "vote") {
    if (!active) throw new Error("OpenRelay is not active");
    const current = payload?.current;
    if (current !== 1 && current !== 0 && current !== -1)
      throw new Error("Invalid vote request");
    const clicked = await forwardVote(
      document,
      payload?.thingId,
      payload?.direction,
    );
    // Reader-fetched content has no buttons on the page; vote via the API.
    return clicked.status === "missing"
      ? await apiVote(
          fetch,
          location.origin,
          payload.thingId,
          current === payload.direction ? 0 : payload.direction,
        )
      : clicked;
  }
  if (action === "vote-status") {
    if (
      !Array.isArray(payload?.ids) ||
      payload.ids.length > 100 ||
      !payload.ids.every(isThingId)
    )
      throw new Error("Invalid vote status request");
    return Object.fromEntries(
      payload.ids.map((thingId: string) => [
        thingId,
        readNativeVote(document, thingId),
      ]),
    );
  }
  if (action === "post-flairs" && active && typeof path === "string" && /^[a-z0-9][a-z0-9_]{1,20}$/i.test(path))
    return nativeFlairs(path);
  if (action === "action") {
    if (!active) throw new Error("OpenRelay is not active");
    const startedOn = location.href;
    const stillHere = () => document.body?.inert && location.href === startedOn;
    if (stagedMedia(payload?.op, payload?.args))
      return nativeCompose(payload.op, payload.args, stillHere);
    try {
      return await apiAction(fetch, location.origin, payload?.op, payload?.args);
    } catch (error) {
      // The user may have left the reader while the session check was pending.
      if (error instanceof SessionUnavailable && stillHere()) {
        if (["submit", "submit_gallery", "comment", "edit"].includes(payload.op) ||
            (payload.op === "compose" && payload.args.to.startsWith("/r/")))
          return nativeCompose(payload.op, payload.args, stillHere);
        if (await nativeToggle(document, payload.op, payload.args)) return {};
      }
      throw error;
    }
  }
  if (action === "upload") {
    if (!active) throw new Error("OpenRelay is not active");
    // The CSRF token, like the modhash, stays in the content script.
    const image = decodeImage(payload?.file);
    const viewer = pageAccount(document)?.name;
    if (viewer && viewer === blockedViewer) return rememberFile(viewer, image);
    const uploaded = await apiUpload(fetch, location.origin, image, csrfToken(document.cookie));
    if (viewer) rememberFile(viewer, image, uploaded);
    return uploaded;
  }
  if (action === "muted") {
    // Reddit's own muted list lives on new Reddit's settings page.
    if (location.hostname !== "www.reddit.com")
      throw new Error("Reddit's muted communities work only on www.reddit.com.");
    if (payload?.op === "list") {
      const response = await read("/settings/preferences", "text/html");
      if (!response.headers.get("content-type")?.includes("html"))
        throw new Error("Sign in to Reddit first.");
      const page = new DOMParser().parseFromString(await response.text(), "text/html");
      // Only the names reach the reader, never the page.
      return parseMutedState(page.querySelector("settings-preferences")?.getAttribute("initialState"));
    }
    if (payload?.op === "mute" || payload?.op === "unmute") {
      if (!active) throw new Error("OpenRelay is not active");
      await apiMute(fetch, location.origin, payload.name, payload.op === "mute", csrfToken(document.cookie));
      return true;
    }
    throw new Error("Unsupported request");
  }
  if (action === "me") {
    blockedViewer = undefined;
    // Only the name, picture and unread counts reach the reader, never the
    // session modhash.
    const response = await fetch(new URL("/api/me.json", location.origin), {
      credentials: "same-origin",
      signal: AbortSignal.timeout(15000),
      headers: { Accept: "application/json" },
    });
    if (response.ok && response.headers.get("content-type")?.includes("json")) {
      const data = await response.json();
      return normalizeAccount(data, document.querySelector(CHAT_BADGE)?.getAttribute("initial-count"));
    }
    if (response.status === 403 || response.status === 401 || response.ok) {
      const viewer = await whenRendered(() => pageAccount(document));
      if (response.status === 403 || (response.ok && response.headers.get("content-type")?.includes("html")))
        blockedViewer = viewer?.name;
      if (viewer !== undefined) return viewer;
    }
    throw new Error("Could not verify your Reddit account. Try Original Reddit.");
  }
  if (action === "communities") {
    const communities = await whenRendered(() => {
      const viewer = pageAccount(document);
      if (viewer === null) return null;
      const visible = viewer ? pageCommunities(document) : [];
      return visible.length ? visible : undefined;
    });
    return { visible: communities === undefined ? [] : communities };
  }
  if (action === "membership" && typeof path === "string" && /^\w{2,21}$/.test(path)) {
    return (await whenRendered(() => pageMembership(document, path))) ?? null;
  }
  if (action === "listing-page" && allowedListingPath(path)) return listingPage(path);
  if (action === "snapshot") {
    let loaded = readSnapshot(document);
    for (let i = 0; !loaded.posts.length && i < 10; i++) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      loaded = readSnapshot(document);
    }
    return loaded;
  }
  if (action === "json" && allowedJsonPath(path)) {
    const response = await read(path, "application/json");
    if (!response.headers.get("content-type")?.includes("json"))
      throw new Error(
        "Reddit returned a sign-in or access page. Use Original Reddit to continue.",
      );
    return response.json();
  }
  if (action === "search-page" && allowedSearchPagePath(path)) {
    // Only normalized results reach the reader, never arbitrary markup.
    const response = await read(path, "text/html");
    if (!response.headers.get("content-type")?.includes("html"))
      throw new Error("Reddit did not return a search page.");
    const text = await response.text();
    const doc = new DOMParser().parseFromString(text, "text/html");
    if (isGatePage(doc)) throw new Error("Open Original Reddit to continue.");
    if (payload?.kind === "comments") {
      const items = profileListing(doc).items;
      return { ...parseCommentSearchPage(text), rendered: items.flatMap(item => item.type === "comment" ? [item.comment] : []) };
    }
    return { ...parseSearchPage(text), rendered: searchCards(doc) };
  }
  if (action === "html" && allowedHtmlPath(path, payload?.cursor)) {
    // Only the posts and comments reach the reader, never the page.
    const cursor: string | undefined = payload?.cursor;
    const response = await read(
      path,
      "text/html",
      cursor === undefined ? undefined : moreCommentsForm(cursor),
    );
    if (!response.headers.get("content-type")?.includes("html"))
      throw new Error("Reddit did not return a page.");
    return readHtmlPage(
      new DOMParser().parseFromString(await response.text(), "text/html"),
    );
  }
  throw new Error("Unsupported request");
}

// Wait briefly for client-rendered listings, without touching login, settings or mod pages.
const isGatePage = (doc: Document): boolean =>
  !doc.querySelector("shreddit-post, .thing.link") &&
  (/prove your humanity|security check|you.ve been blocked|access denied/i.test(
    doc.title,
  ) ||
    Boolean(
      doc.querySelector('iframe[src*="recaptcha"], iframe[src*="hcaptcha"]'),
    ));

export const redditPage: PageProvider = {
  name: "Reddit",
  parseRoute,
  isGatePage,
  handle,
};

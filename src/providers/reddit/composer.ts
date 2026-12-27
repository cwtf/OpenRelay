import type { CommentNode } from "../../shared/api";
import { pageAccount } from "./dom";
import { parseRoute, safeUrl } from "./reddit";
import { hasMediaRef } from "./richtext";
import { readSnapshot } from "./snapshot";
import { belongsTo, deepQuery, identity, isThingId, ownerSelector } from "./votes";

// apiAction has already validated the action's fields. viewer and postId are
// reader context only and must be checked against the native page.
type Draft = {
  viewer?: string;
  postId?: string;
  parent: string;
  text?: string;
  sr: string;
  title: string;
  kind: string;
  url?: string;
  flair_id?: string;
  nsfw?: boolean;
  spoiler?: boolean;
  sendreplies?: boolean;
  resubmit?: boolean;
};
const unavailable = "Couldn't verify Reddit's editor. Your draft is still here. Try Original Reddit.";
const uncertain = "Couldn't confirm submission. Check Reddit before trying again.";
let composing = false;

function requireMatch(condition: unknown): asserts condition {
  if (!condition) throw new Error(unavailable);
}

async function until<T>(read: () => T | undefined, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  do {
    const result = read();
    if (result !== undefined) return result;
    await new Promise(resolve => setTimeout(resolve, 150));
  } while (Date.now() < end);
  throw new Error(unavailable);
}

function only<T>(items: T[]) {
  requireMatch(items.length <= 1);
  return items[0];
}

function within(root: Element | Document, selector: string) {
  const items = deepQuery(root, selector);
  if ("shadowRoot" in root && root.shadowRoot) items.push(...deepQuery(root.shadowRoot, selector));
  return items as HTMLElement[];
}

function controls(root: Element | Document, selector: string) {
  return within(root, selector).filter(el => el.getClientRects().length &&
    !el.closest('[hidden], [aria-hidden="true"], [slot="comment"], [slot="text-body"], .usertext-body') &&
    el.checkVisibility?.({ visibilityProperty: true }) !== false);
}

const enabled = (el: HTMLElement) => !el.matches(':disabled, [aria-disabled="true"], [readonly]');
const buttons = (root: Element | Document, label: RegExp) =>
  controls(root, 'button, input[type="submit"], [role="button"], a.reply-button, .reply-button a')
    .filter(el => label.test((el.getAttribute("aria-label") || el.textContent ||
      el.getAttribute("value") || "").trim()));

const titleSelector = 'textarea[name="title"], input[name="title"], textarea[aria-label="Title"], input[aria-label="Title"], textarea[placeholder="Title"], input[placeholder="Title"]';
const urlSelector = 'input[name="url"], input[type="url"], textarea[name="url"], input[aria-label="URL"]';
const bodySelector = 'textarea[name="text"], textarea[name="body"], textarea[name="comment"], ' +
  'textarea[aria-label="Comment"], textarea[aria-label="Body"], textarea[placeholder="Body (optional)"], ' +
  '[contenteditable="true"][role="textbox"], [data-lexical-editor="true"]';
const value = (field: HTMLElement) => field.matches("textarea, input")
  ? (field as HTMLInputElement).value : field.innerText.replace(/\n$/, "");

function fill(field: HTMLElement, text: string) {
  requireMatch(enabled(field) && !value(field) && !field.querySelector("img, video, [contenteditable=false]"));
  if (!text) return;
  const win = field.ownerDocument.defaultView!;
  if (field.matches("textarea, input")) {
    const proto = field.matches("textarea") ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(field, text);
  } else {
    // A rich editor would publish literal Markdown. Require a Markdown field
    // for formatting, and never insert user input as HTML.
    requireMatch(!/[*_~\x60]|!\[|\]\(|^(?:>|#|[-+] |\d+\. )/m.test(text));
    field.focus();
    if (field.matches(":focus") && field.ownerDocument.execCommand("insertText", false, text)) {
      requireMatch(value(field) === text);
      return;
    }
    field.innerText = text;
  }
  field.dispatchEvent(new win.InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: text }));
  field.dispatchEvent(new win.Event("change", { bubbles: true, composed: true }));
  requireMatch(value(field) === text);
}

const replyHost = "comment-composer-host, shreddit-comment-composer, shreddit-composer, form.usertext, form[action*='/api/comment']";
function target(host: Element) {
  const ids = [host.getAttribute("parent-id"), host.getAttribute("parentid"),
    host.getAttribute("thingid"), host.querySelector<HTMLInputElement>('input[name="thing_id"]')?.value];
  return only([...new Set(ids.filter(Boolean))]) ?? host.getAttribute("post-id");
}

function matchesParent(host: Element, parent: string) {
  const id = target(host);
  if (id && id !== parent) return false;
  // A top-level composer can sit outside the post. Inside a comment, its
  // owner's ID must agree with the editor even when both have a post ID.
  if (host.closest("shreddit-comment, .thing.comment")) return belongsTo(host, parent);
  return id === parent || belongsTo(host, parent);
}

function replyEditor(doc: Document, parent: string) {
  const matches = deepQuery(doc, replyHost).filter(host => {
    if (host.matches('form[action*="edit"], [mode="edit"]')) return false;
    return matchesParent(host, parent) && controls(host, bodySelector).length;
  });
  // A host may itself contain a composer. Keep the outer controls together.
  return only(matches.filter(host => !matches.some(other => other !== host &&
    (other.contains(host) || other.shadowRoot?.contains(host)))));
}

async function openReply(doc: Document, parent: string, check: () => void) {
  const label = parent.startsWith("t3_") ? /^(join the conversation|add a comment)$/i : /^reply$/i;
  const found = await until(() => {
    check();
    const editor = replyEditor(doc, parent);
    if (editor) return { editor };
    const action = only(buttons(doc, label).filter(el => {
      // A submit button can also say "Reply". Never click it as an opener.
      if ((el as HTMLButtonElement).form || el.matches('[type="submit"]')) return false;
      const host = el.closest(replyHost);
      if (host && (parent.startsWith("t1_") || controls(host, bodySelector).length)) return false;
      return matchesParent(host ?? el, parent);
    }));
    if (action && enabled(action)) return { action };
  });
  if (found.editor) return found.editor;
  check();
  found.action.click();
  return until(() => { check(); return replyEditor(doc, parent); });
}

const communitySelector = 'input[name="sr"], input[name="subreddit"]';
function verifyPost(host: Element, draft: Draft) {
  const community = only(within(host, communitySelector)) as HTMLInputElement | undefined;
  const selected = only(within(host, 'input[name="kind"]:checked, input[type="hidden"][name="kind"]')) as HTMLInputElement | undefined;
  const sub = community?.value ?? host.getAttribute("subreddit-name") ?? draft.sr;
  requireMatch(matchesName(sub.replace(/^r\//i, ""), draft.sr));
  requireMatch(!selected || selected.value === draft.kind);
  // Never include an existing body or URL from another draft.
  const other = draft.kind === "link" ? bodySelector : urlSelector;
  requireMatch(controls(host, other).every(el => !value(el)));
}

async function postEditor(doc: Document, link: boolean, check: () => void) {
  return until(() => {
    check();
    const field = only(controls(doc, titleSelector));
    if (!field) return;
    const selector = "form, shreddit-post-composer, shreddit-post-submit";
    const host = field.closest(selector) ?? (field.getRootNode() as ShadowRoot).host?.closest(selector);
    if (host && controls(host, link ? urlSelector : bodySelector).length) return host;
  });
}

function* flatten(nodes: CommentNode[]): Generator<CommentNode> {
  for (const node of nodes) {
    yield node;
    yield* flatten(node.replies);
  }
}

const normalized = (s = "") => s.trim().replace(/\s+/g, " ");
const matchesName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Only called on a blocked session lookup, before a write. A click is final:
 * do not retry even if the editor disappears, the page changes or it times out. */
export async function nativeCompose(op: "comment" | "submit", draft: Draft, active: () => boolean) {
  const { viewer, parent, sr, kind, title, text = "" } = draft;
  const reply = op === "comment";
  const postId = reply && parent.startsWith("t3_") ? parent : draft.postId;
  const link = !reply && kind === "link";
  requireMatch(!composing && typeof viewer === "string" && viewer && !hasMediaRef(text));
  if (reply) {
    requireMatch(isThingId(parent) && typeof postId === "string" && /^t3_[a-z0-9]{1,16}$/i.test(postId));
  } else {
    requireMatch((link || kind === "self") && !draft.flair_id && !draft.resubmit);
    if (link) requireMatch(/^https?:\/\//i.test(draft.url ?? ""));
  }
  const signedIn = (doc: Document) => matchesName(pageAccount(doc)?.name ?? "", viewer);
  const checkTab = () => requireMatch(active() && signedIn(document));
  checkTab();
  composing = true;
  let frame: HTMLIFrameElement | undefined;
  let clicked = false;
  try {
    // Reader navigation doesn't move the tab. Load only a validated Reddit
    // route, never the draft or a caller-supplied URL, in a temporary frame.
    const onThread = reply && parseRoute(document.URL)?.postId === postId &&
      [...document.querySelectorAll("shreddit-post, shreddit-comment")].some(el => identity(el) === parent);
    if (!onThread) {
      frame = document.createElement("iframe");
      frame.setAttribute("sandbox", "allow-forms allow-scripts allow-same-origin");
      frame.setAttribute("aria-hidden", "true");
      frame.tabIndex = -1;
      frame.style.cssText = "position:fixed;inset:0;width:100%;height:100%;opacity:0;pointer-events:none;z-index:-1";
      const path = reply
        ? "/comments/" + postId!.slice(3) + "/" + (parent === postId ? "" : "_/" + parent.slice(3) + "/")
        : "/r/" + sr + "/submit/?" + (link ? "type=LINK" : "type=TEXT&selftext=true");
      frame.src = new URL(path, location.origin).href;
      document.documentElement.append(frame);
    }
    const current = () => frame ? frame.contentDocument : document;
    const ready = () => {
      checkTab();
      const doc = current();
      if (!doc || doc.URL === "about:blank" || doc.readyState === "loading") return;
      const url = new URL(doc.URL);
      requireMatch(url.origin === location.origin && (reply ? parseRoute(doc.URL)?.postId === postId :
        matchesName(url.pathname.replace(/\/$/, ""), "/r/" + sr + "/submit")));
      requireMatch(!doc.querySelector('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], [role="dialog"][aria-modal="true"]'));
      if (!signedIn(doc)) return;
      if (reply) {
        const owners = [...doc.querySelectorAll("shreddit-comment, shreddit-post, .thing.link, .thing.comment")];
        const owner = only(owners.filter(el => identity(el) === parent));
        if (!owner || !owners.some(el => identity(el) === postId)) return;
        requireMatch(!owner.hasAttribute("postid") || owner.getAttribute("postid") === postId);
      }
      return doc;
    };
    const doc = await until(ready, 8000);
    const check = () => requireMatch(ready() === doc);
    const host = reply ? await openReply(doc, parent, check) : await postEditor(doc, link, check);
    check();
    const fields = new Map<HTMLElement, string>();
    const set = (selector: string, content: string) => {
      check();
      const field = only(controls(host, selector));
      requireMatch(field);
      fill(field, content);
      fields.set(field, content);
    };
    const options = new Map<HTMLInputElement, boolean>();
    if (!reply) {
      const community = only(within(host, communitySelector)) as HTMLInputElement | undefined;
      if (community && !community.value) set(communitySelector, sr);
      verifyPost(host, draft);
      set(titleSelector, title);
      for (const name of ["nsfw", "spoiler", "sendreplies"] as const) {
        const defaultValue = name === "sendreplies";
        const wanted = draft[name] ?? defaultValue;
        const box = only(within(host, 'input[type="checkbox"][name="' + name + '"]')) as HTMLInputElement | undefined;
        if (!box) { requireMatch(wanted === defaultValue); continue; }
        if (box.checked !== wanted) { requireMatch(enabled(box)); box.click(); }
        options.set(box, wanted);
      }
    }
    set(link ? urlSelector : bodySelector, link ? safeUrl(draft.url) : text);
    const submit = await until(() => {
      check();
      const button = only(buttons(host, reply ? /^(reply|comment|save)$/i : /^(post|submit)$/i));
      return button && enabled(button) ? button : undefined;
    });
    check();
    requireMatch(host.isConnected && submit.isConnected);
    if (reply) requireMatch(replyEditor(doc, parent) === host);
    else verifyPost(host, draft);
    const form = (submit as HTMLButtonElement).form;
    if (form) {
      const destination = new URL(submit.getAttribute("formaction") ?? form.action, doc.URL);
      requireMatch(form === host || host.contains(form) || host.shadowRoot?.contains(form));
      requireMatch(destination.origin === location.origin && (!form.target || form.target === "_self") &&
        !submit.hasAttribute("formtarget") && !destination.pathname.includes("editusertext"));
    }
    for (const [field, content] of fields) requireMatch(field.isConnected && value(field) === content);
    for (const [box, wanted] of options) requireMatch(box.isConnected && box.checked === wanted);
    const before = new Set([...doc.querySelectorAll(ownerSelector)].map(identity));
    clicked = true;
    submit.click();
    return await until(() => {
      checkTab();
      const result = current();
      if (!result || !signedIn(result)) return;
      const id = parseRoute(result.URL)?.postId;
      if (!id || (reply && id !== postId)) return;
      if (reply && ![...result.querySelectorAll("shreddit-comment, .thing.comment")]
        .some(el => !before.has(identity(el)))) return;
      const snapshot = readSnapshot(result);
      if (reply) {
        const comment = [...flatten(snapshot.comments)].find(c => !before.has(c.id) &&
          c.parentId === parent && matchesName(c.author, viewer) && normalized(c.body) === normalized(text));
        if (comment) return { id: comment.id, comment };
      } else {
        const post = snapshot.posts.find(p => p.id === id && !before.has(p.id) &&
          matchesName(p.author, viewer) && matchesName(p.subreddit, sr) && p.title === title &&
          (link ? p.url === safeUrl(draft.url) : normalized(p.body) === normalized(text)));
        if (post) return { id: post.id, url: post.permalink };
      }
    }, 10000);
  } catch {
    throw new Error(clicked ? uncertain : unavailable);
  } finally {
    frame?.remove();
    composing = false;
  }
}

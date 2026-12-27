import type { CommentNode } from "../../shared/api";
import { pageAccount } from "./dom";
import { FLAIR_ID, normalizeLinkFlairs, parseRoute, safeUrl } from "./reddit";
import { attachments, type MediaDraft } from "./nativeMedia";
import { readSnapshot } from "./snapshot";
import { belongsTo, deepQuery, identity, isThingId, ownerSelector } from "./votes";

// apiAction has already validated the action's fields. viewer and postId are
// reader context only and must be checked against the native page.
type Draft = MediaDraft & {
  viewer?: string;
  postId?: string;
  parent: string;
  original?: string;
  id: string;
  to: string;
  subject: string;
  sr: string;
  title: string;
  kind: string;
  flair_id?: string;
  flair_text?: string;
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
  controls(root, 'button, input[type="submit"], [role="button"], [role="menuitem"], a.reply-button, .reply-button a, .edit-button a')
    .filter(el => label.test((el.getAttribute("aria-label") || el.textContent ||
      el.getAttribute("value") || "").trim()));

const titleSelector = 'textarea[name="title"], input[name="title"], textarea[aria-label="Title"], input[aria-label="Title"], textarea[placeholder="Title"], input[placeholder="Title"]';
const urlSelector = 'input[name="url"], input[type="url"], textarea[name="url"], input[aria-label="URL"]';
const bodySelector = 'textarea[name="text"], textarea[name="body"], textarea[name="comment"], ' +
  'textarea[aria-label="Comment"], textarea[aria-label="Body"], textarea[placeholder="Body (optional)"], ' +
  '[contenteditable="true"][role="textbox"], [data-lexical-editor="true"]';
const value = (field: HTMLElement) => field.matches("textarea, input")
  ? (field as HTMLInputElement).value : field.innerText.replace(/\n$/, "");

function fill(field: HTMLElement, text: string, original = "") {
  requireMatch(enabled(field) && value(field) === original && !field.querySelector("img, video, [contenteditable=false]"));
  if (text === original) return;
  const win = field.ownerDocument.defaultView!;
  if (field.matches("textarea, input")) {
    const proto = field.matches("textarea") ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(field, text);
  } else {
    // A rich editor would publish literal Markdown. Require a Markdown field
    // for formatting, and never insert user input as HTML.
    requireMatch(!/[*_~\x60]|!\[|\]\(|^(?:>|#|[-+] |\d+\. )/m.test(text));
    field.focus();
    if (original && field.matches(":focus")) {
      const selection = win.getSelection();
      requireMatch(selection);
      selection.selectAllChildren(field);
    }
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
  requireMatch(!selected || selected.value === draft.kind ||
    ((draft.kind === "image" || draft.items) && ["image", "media", "gallery"].includes(selected.value)));
  // Never include an existing body or URL from another draft.
  const other = draft.kind === "link" ? bodySelector : urlSelector;
  requireMatch(controls(host, other).every(el => !value(el)));
  if (draft.kind === "image" || draft.items)
    requireMatch(controls(host, bodySelector).every(el => !value(el)));
}

async function postEditor(doc: Document, check: () => void, fieldSelector?: string) {
  return until(() => {
    check();
    const field = only(controls(doc, titleSelector));
    if (!field) return;
    const selector = "form, shreddit-post-composer, shreddit-post-submit";
    const host = field.closest(selector) ?? (field.getRootNode() as ShadowRoot).host?.closest(selector);
    if (host && (!fieldSelector || within(host, fieldSelector).length)) return host;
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

function composerFrame(path: string) {
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-forms allow-scripts allow-same-origin");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.style.cssText = "position:fixed;inset:0;width:100%;height:100%;opacity:0;pointer-events:none;z-index:-1";
  frame.src = new URL(path, location.origin).href;
  document.documentElement.append(frame);
  return frame;
}

const flairSelector = 'select[name="flair_id"] option, input[type="radio"][name="flair_id"], ' +
  '[data-flair-id], [data-flair-template-id], .flairselector [data-flair-template]';
function flairChoices(root: Element) {
  return within(root, flairSelector).flatMap(el => {
    const id = el.dataset.flairId ?? el.dataset.flairTemplateId ?? el.dataset.flairTemplate ??
      el.getAttribute("value") ?? "";
    if (!FLAIR_ID.test(id) || !enabled(el) ||
        el.closest('select:disabled, [aria-disabled="true"], [data-mod-only="true"], [data-mod-only="1"]')) return [];
    const label = el.closest("label") ?? (el as HTMLInputElement).labels?.[0] ?? el;
    const text = (el.dataset.flairText ?? label.textContent ?? "").trim();
    return [{ el, id, text, text_editable: el.dataset.editable === "true" ||
      el.dataset.textEditable === "true", background_color: el.dataset.backgroundColor ?? "" }];
  });
}

const flairButton = /^(?:add |edit |select )?(?:post )?flair(?: and tags)?(?: \*)?$/i;
function auxiliary(button: HTMLElement) {
  requireMatch(enabled(button) && !(button.matches("button,input") &&
    (button as HTMLButtonElement).form && (button as HTMLButtonElement).type === "submit"));
  button.click();
}
async function openFlair(host: Element, check: () => void) {
  check();
  if (flairChoices(host).length) return host;
  const open = only(buttons(host, flairButton));
  if (!open || !enabled(open)) return host;
  auxiliary(open);
  return until(() => {
    check();
    const dialog = only(controls(host.ownerDocument,
      '[role="dialog"], dialog[open], .flairselector').filter(el =>
        /flair/i.test(el.getAttribute("aria-label") || el.querySelector("h1,h2,h3,header")?.textContent || "") ||
        el.matches(".flairselector")));
    if (dialog && flairChoices(dialog).length) return dialog;
    if (flairChoices(host).length) return host;
  });
}

/** Read the account's available templates, never post from a discovery frame. */
export async function nativeFlairs(sr: string) {
  const viewer = pageAccount(document)?.name;
  const start = location.href;
  if (!viewer || !document.body.inert) return [];
  const frame = composerFrame("/r/" + sr + "/submit/?type=TEXT");
  try {
    const current = () => {
      requireMatch(document.body.inert && location.href === start && pageAccount(document)?.name === viewer);
      const doc = frame.contentDocument;
      if (!doc || doc.URL === "about:blank" || doc.readyState === "loading") return;
      const url = new URL(doc.URL);
      requireMatch(url.origin === location.origin && matchesName(url.pathname.replace(/\/$/, ""), "/r/" + sr + "/submit"));
      if (pageAccount(doc)?.name === viewer) return doc;
    };
    const doc = await until(current, 7000);
    const check = () => requireMatch(current() === doc);
    const host = await postEditor(doc, check);
    const sub = only(within(host, communitySelector)) as HTMLInputElement | undefined;
    requireMatch(!sub?.value || matchesName(sub.value.replace(/^r\//i, ""), sr));
    const root = await openFlair(host, check);
    check();
    const choices = flairChoices(root);
    return normalizeLinkFlairs(choices.filter(c => choices.filter(other => other.id === c.id).length === 1));
  } finally {
    frame.remove();
  }
}

async function applyFlair(host: Element, draft: Draft, check: () => void) {
  const id = draft.flair_id;
  const selected = () => {
    const controls = within(host, 'select[name="flair_id"], input[type="hidden"][name="flair_id"], ' +
      'input[name="flair_id"]:checked, [data-selected-flair-id], [data-flair-id][aria-checked="true"], [data-flair-id][aria-selected="true"]');
    return only([...new Set(controls.map(el => el.dataset.selectedFlairId ?? el.dataset.flairId ??
      (el as HTMLInputElement).value).filter(Boolean))]);
  };
  requireMatch(!selected() || selected() === id);
  if (!id) {
    requireMatch(!host.querySelector('select[name="flair_id"]:required, [data-flair-required="true"]'));
    return () => requireMatch(!selected());
  }
  const root = await openFlair(host, check);
  const choice = only(flairChoices(root).filter(c => c.id === id));
  requireMatch(choice);
  const select = choice.el.closest("select");
  if (select) {
    requireMatch(enabled(select));
    select.value = id;
    select.dispatchEvent(new select.ownerDocument.defaultView!.Event("change", { bubbles: true, composed: true }));
  } else {
    auxiliary(choice.el);
  }
  const custom = draft.flair_text;
  const customField = (el: Element) => only(within(el, 'input[name="flair_text"], textarea[name="flair_text"]'));
  if (custom !== undefined) {
    requireMatch(choice.text_editable);
    const input = await until(() => { check(); return customField(root); });
    requireMatch(!value(input) || value(input) === choice.text);
    fill(input, custom, value(input));
  }
  if (root !== host && root.isConnected && root.getClientRects().length) {
    check();
    const apply = only(buttons(root, /^(apply|done|save flair)$/i));
    requireMatch(apply && enabled(apply) && !(apply as HTMLButtonElement).form?.isSameNode(host));
    auxiliary(apply);
  }
  const confirmed = () => selected() === id && (custom === undefined ||
    (customField(host) as HTMLInputElement | undefined)?.value === custom ||
    host.querySelector('[data-selected-flair-id]')?.textContent?.trim() === custom);
  await until(() => { check(); return confirmed() || undefined; });
  return () => requireMatch(confirmed());
}

async function editEditor(doc: Document, id: string, check: () => void) {
  const editor = () => only(deepQuery(doc,
    'form[action*="editusertext"], form.usertext.edit-usertext, shreddit-composer[mode="edit"], ' +
    'shreddit-comment-composer[mode="edit"], shreddit-post-edit, [data-testid="edit-form"]')
      .filter(el => matchesParent(el, id) && !el.matches('form[action*="/api/comment"]') &&
      controls(el, bodySelector).length));
  if (!editor()) {
    const action = (label: RegExp) => only(buttons(doc, label).filter(el =>
      belongsTo(el, id) && !(el as HTMLButtonElement).form && enabled(el)));
    const edit = () => action(/^edit(?: post| comment)?$/i);
    if (!edit()) {
      const more = action(/^(?:open )?(?:more|more options|more actions|post options|comment options|overflow menu)$/i);
      requireMatch(more);
      more.click();
    }
    const start = await until(() => { check(); return edit(); });
    check();
    start.click();
  }
  return until(() => { check(); return editor(); });
}

const mailTo = 'input[name="to"], input[name="recipient"], input[aria-label="To"]';
function verifyRecipient(host: Element, to: string) {
  const recipient = only(within(host, mailTo));
  requireMatch(recipient && matchesName(value(recipient).replace(/^\/?r\//i, "/r/"), to));
}

const previewSelector = '[data-testid="media-preview"], [data-testid="image-preview"], ' +
  '[data-upload-state], [data-media-id], .image-preview, shreddit-media-preview';

/** Only choose an exact GIF already offered by the native picker. Never
 * substitute a search result or turn an unverified ID into an external URL. */
async function attachGif(host: Element, id: string, check: () => void) {
  requireMatch(/^[a-zA-Z0-9]+$/.test(id) && !controls(host, previewSelector).length);
  const open = only(buttons(host, /^(?:add |insert |choose )?gif$/i));
  requireMatch(open);
  auxiliary(open);
  const item = await until(() => {
    check();
    const picker = only(controls(host.ownerDocument, 'shreddit-gif-picker, [data-testid="gif-picker"], [role="dialog"][aria-label*="GIF" i]'));
    if (picker) return only(controls(picker, 'button, [role="option"]').filter(el => el.dataset.giphyId === id));
  });
  check();
  auxiliary(item);
  const confirmed = () => {
    const preview = only(controls(host, previewSelector));
    return preview && (preview.dataset.giphyId === id || preview.dataset.mediaId === "giphy|" + id);
  };
  await until(() => { check(); return confirmed() || undefined; });
  return () => requireMatch(confirmed());
}

/** A rich editor may append every attachment regardless of selection. Only
 * submit an inline group if the rendered preview actually splits the text
 * at the requested position. */
function inlinePosition(field: HTMLElement, before: string, after: string, count: number) {
  requireMatch(field.isContentEditable);
  field.focus();
  const doc = field.ownerDocument;
  const selection = doc.getSelection();
  const text = doc.createTreeWalker(field, NodeFilter.SHOW_TEXT).nextNode();
  requireMatch(selection && text && text.textContent === before + after);
  selection.collapse(text, before.length);
  return () => {
    const copy = field.cloneNode(true) as HTMLElement;
    for (const preview of copy.querySelectorAll(previewSelector)) preview.replaceWith("\uFFFC");
    requireMatch(normalized(copy.textContent ?? "") === normalized(before + "\uFFFC".repeat(count) + after));
  };
}
async function attachFiles(host: Element, files: File[], check: () => void) {
  const input = await until(() => {
    check();
    return only(within(host, 'input[type="file"]').filter(el =>
      !el.getAttribute("accept") || /image|png|jpe?g|webp|gif/i.test(el.getAttribute("accept")!))) as HTMLInputElement | undefined;
  });
  const previews = () => controls(host, previewSelector).filter(el =>
    !el.parentElement?.closest(previewSelector));
  requireMatch(enabled(input) && !input.files?.length && !previews().length && (input.multiple || files.length === 1));
  const win = input.ownerDocument.defaultView!;
  const transfer = new win.DataTransfer();
  for (const file of files) transfer.items.add(file);
  input.files = transfer.files;
  const inOrder = () => input.files?.length === files.length &&
    files.every((file, i) => input.files![i] === file);
  requireMatch(inOrder());
  for (const type of ["input", "change"]) input.dispatchEvent(new win.Event(type, { bubbles: true, composed: true }));
  const complete = () => {
    const items = previews();
    requireMatch(!items.some(el => el.matches('[data-upload-state="error"], [data-upload-state="failed"]')));
    if (input.files?.length) requireMatch(inOrder());
    return items.length === files.length && !controls(host, 'progress, [role="progressbar"], [aria-busy="true"]').length &&
      items.every((el, index) => (!el.dataset.index || Number(el.dataset.index) === index) &&
        (el.dataset.uploadState ? /^(complete|success|ready|uploaded)$/.test(el.dataset.uploadState) :
          !!el.dataset.mediaId || /^https:\/\/(?:[a-z0-9-]+\.)*(?:redd\.it|redditmedia\.com)\//i.test(
            (el.matches("img") ? el : el.querySelector("img"))?.getAttribute("src") ?? "")));
  };
  await until(() => { check(); return complete() || undefined; }, 75000);
  const ordered = previews();
  return () => requireMatch(complete() && previews().every((el, i) => el === ordered[i]));
}

/** A click is final, even if the editor disappears or the response times out. */
export async function nativeCompose(
  op: "comment" | "submit" | "submit_gallery" | "edit" | "compose",
  draft: Draft, active: () => boolean,
) {
  const { viewer, title, text = "" } = draft;
  const edit = op === "edit";
  const thread = op === "comment" || edit;
  const mail = op === "compose";
  const parent = edit ? draft.id : draft.parent;
  const postId = thread && parent.startsWith("t3_") ? parent : draft.postId;
  const sr = mail ? draft.to.slice(3) : draft.sr;
  const link = op === "submit" && draft.kind === "link";
  const mediaPost = op === "submit_gallery" || (op === "submit" && draft.kind === "image");
  requireMatch(!composing && typeof viewer === "string" && viewer);
  if (thread) {
    requireMatch(isThingId(parent) && typeof postId === "string" && /^t3_[a-z0-9]{1,16}$/i.test(postId));
    if (edit) requireMatch(typeof draft.original === "string" && normalized(draft.original) !== normalized(text));
  } else {
    requireMatch(/^[a-z0-9][a-z0-9_]{1,20}$/i.test(sr) && !draft.resubmit);
    if (mail) requireMatch(draft.to === "/r/" + sr);
    if (link) requireMatch(/^https?:\/\//i.test(draft.url ?? ""));
  }
  const signedIn = (doc: Document) => matchesName(pageAccount(doc)?.name ?? "", viewer);
  const checkTab = () => requireMatch(active() && signedIn(document));
  checkTab();
  const media = attachments(op, draft, viewer);
  requireMatch(!mail || !media.count);
  composing = true;
  let frame: HTMLIFrameElement | undefined;
  let clicked = false;
  try {
    // Only a verified Reddit route enters the frame URL. Never include body,
    // subject, title, upload URL or any other private draft material.
    const onThread = thread && !edit && !media.count && parseRoute(document.URL)?.postId === postId &&
      [...document.querySelectorAll("shreddit-post, shreddit-comment")].some(el => identity(el) === parent);
    const path = thread
      ? "/comments/" + postId!.slice(3) + "/" + (parent === postId ? "" : "_/" + parent.slice(3) + "/")
      : mail ? "/message/compose/?to=" + encodeURIComponent(draft.to)
      : "/r/" + sr + "/submit/?" + (mediaPost ? "type=IMAGE" : link ? "type=LINK" : "type=TEXT&selftext=true");
    if (!onThread) frame = composerFrame(path);
    const current = () => frame ? frame.contentDocument : document;
    const ready = () => {
      checkTab();
      const doc = current();
      if (!doc || doc.URL === "about:blank" || doc.readyState === "loading") return;
      const url = new URL(doc.URL);
      requireMatch(url.origin === location.origin && (thread ? parseRoute(doc.URL)?.postId === postId :
        matchesName(url.pathname.replace(/\/$/, ""), mail ? "/message/compose" : "/r/" + sr + "/submit")));
      requireMatch(!doc.querySelector('iframe[src*="recaptcha"], iframe[src*="hcaptcha"]'));
      if (!signedIn(doc)) return;
      if (thread) {
        const owners = [...doc.querySelectorAll("shreddit-comment, shreddit-post, .thing.link, .thing.comment")];
        const owner = only(owners.filter(el => identity(el) === parent));
        if (!owner || !owners.some(el => identity(el) === postId)) return;
        requireMatch(!owner.hasAttribute("postid") || owner.getAttribute("postid") === postId);
        if (edit) requireMatch(matchesName(owner.getAttribute("author") || owner.getAttribute("data-author") || "", viewer));
      }
      return doc;
    };
    const doc = await until(ready, 8000);
    const check = () => requireMatch(ready() === doc);
    const noModal = () => requireMatch(!controls(doc, '[role="dialog"][aria-modal="true"], dialog[open]').length);
    noModal();
    const host = mail ? await until(() => {
      check();
      return only(controls(doc, 'form, shreddit-message-composer').filter(el => within(el, mailTo).length));
    }) : edit ? await editEditor(doc, parent, check)
        : thread ? await openReply(doc, parent, check)
        : await postEditor(doc, check, mediaPost ? 'input[type="file"]' : link ? urlSelector : bodySelector);
    check();
    requireMatch(!controls(host, previewSelector).length);
    const fields = new Map<HTMLElement, string>();
    const set = (selector: string, content: string, original = "") => {
      check();
      const field = only(controls(host, selector));
      requireMatch(field);
      fill(field, content, original);
      fields.set(field, content);
    };
    const options = new Map<HTMLInputElement, boolean>();
    let checkFlair: (() => void) | undefined;
    if (mail) {
      verifyRecipient(host, draft.to);
      set('input[name="subject"], textarea[name="subject"], input[aria-label="Subject"]', draft.subject);
    } else if (!thread) {
      const community = only(within(host, communitySelector)) as HTMLInputElement | undefined;
      if (community && !community.value) set(communitySelector, sr);
      verifyPost(host, draft);
      set(titleSelector, title);
      checkFlair = await applyFlair(host, draft, check);
      for (const name of ["nsfw", "spoiler", "sendreplies"] as const) {
        const defaultValue = name === "sendreplies";
        const wanted = draft[name] ?? defaultValue;
        const box = only(within(host, 'input[type="checkbox"][name="' + name + '"]')) as HTMLInputElement | undefined;
        if (!box) { requireMatch(wanted === defaultValue); continue; }
        if (box.checked !== wanted) { requireMatch(enabled(box)); box.click(); }
        options.set(box, wanted);
      }
    }
    if (!mediaPost) set(link ? urlSelector : bodySelector, link ? safeUrl(draft.url) : media.body + media.after, edit ? draft.original : "");
    const checkPosition = media.after
      ? inlinePosition(only(controls(host, bodySelector))!, media.body, media.after, media.count) : undefined;
    const checkFiles = media.giphy ? await attachGif(host, media.giphy, check) :
      media.selected.length ? await attachFiles(host, media.selected, check) : undefined;
    const label = mail ? /^(send|send message)$/i : edit ? /^(save|save changes|save edits)$/i :
      thread ? /^(reply|comment|save)$/i : /^(post|submit)$/i;
    const submit = await until(() => {
      check();
      const button = only(buttons(host, label));
      return button && enabled(button) ? button : undefined;
    });
    check();
    noModal();
    requireMatch(host.isConnected && submit.isConnected);
    if (mail) verifyRecipient(host, draft.to);
    else if (edit) requireMatch(matchesParent(host, parent));
    else if (thread) requireMatch(replyEditor(doc, parent) === host);
    else verifyPost(host, draft);
    checkFlair?.();
    checkFiles?.();
    checkPosition?.();
    const form = (submit as HTMLButtonElement).form;
    if (form) {
      const destination = new URL(submit.getAttribute("formaction") ?? form.action, doc.URL);
      requireMatch(form === host || host.contains(form) || host.shadowRoot?.contains(form));
      const expected = mail ? "compose" : edit ? "editusertext" : thread ? "comment" :
        op === "submit_gallery" ? "submit_gallery_post" : "submit";
      const apiPath = destination.pathname.replace(/\.json$/, "").replace(/\/$/, "");
      requireMatch(destination.origin === location.origin && (!form.target || form.target === "_self") &&
        !submit.hasAttribute("formtarget") && (destination.pathname === new URL(doc.URL).pathname ||
          apiPath === "/api/" + expected));
    }
    for (const [field, content] of fields)
      requireMatch(field.isConnected && ((checkPosition && field.isContentEditable) || value(field) === content));
    for (const [box, wanted] of options) requireMatch(box.isConnected && box.checked === wanted);
    const before = new Set([...doc.querySelectorAll(ownerSelector)].map(identity));
    const sent = (page: Document) => controls(page, '[role="status"], .status, [data-testid="message-sent"]')
      .some(el => /^(?:your )?message (?:has been |was )?sent(?: successfully)?[.!]?$/i.test(el.innerText.trim()));
    if (mail) requireMatch(!sent(doc));
    clicked = true;
    submit.click();
    const confirmed = await until(() => {
      checkTab();
      const result = current();
      if (!result || !signedIn(result)) return;
      if (mail) {
        if (new URL(result.URL).pathname.replace(/\/$/, "") === "/message/compose" && sent(result)) return {};
        return;
      }
      const id = parseRoute(result.URL)?.postId;
      if (!id || (thread && id !== postId)) return;
      if (op === "comment" && ![...result.querySelectorAll("shreddit-comment, .thing.comment")]
        .some(el => !before.has(identity(el)))) return;
      const snapshot = readSnapshot(result);
      const sameBody = (body = "") => {
        if (!media.count) return normalized(body) === normalized(text);
        const images = /!\[[^\]]*\]\(https?:\/\/[^)]+\)/g;
        const parts = body.split(images);
        return parts.length === media.count + 1 && normalized(parts[0]) === normalized(media.body) &&
          parts.slice(1, -1).every(part => !part.trim()) && normalized(parts.at(-1)) === normalized(media.after);
      };
      if (thread && !(edit && parent === postId)) {
        const comment = [...flatten(snapshot.comments)].find(c =>
          (edit ? c.id === parent : !before.has(c.id) && c.parentId === parent) &&
          matchesName(c.author, viewer) && sameBody(c.body));
        if (comment) return { id: comment.id, comment };
      } else {
        const post = snapshot.posts.find(p => p.id === id && matchesName(p.author, viewer) &&
          (edit ? p.id === parent && sameBody(p.body) :
            !before.has(p.id) && matchesName(p.subreddit, sr) && p.title === title &&
            (link ? p.url === safeUrl(draft.url) : mediaPost ? (op === "submit_gallery"
              ? p.media.kind === "gallery" && p.media.items.length === media.selected.length
              : p.media.kind === "image") : sameBody(p.body))));
        if (post) return { id: post.id, url: post.permalink };
      }
    }, media.count ? 30000 : 10000);
    media.release();
    return confirmed;
  } catch {
    throw new Error(clicked ? uncertain : unavailable);
  } finally {
    frame?.remove();
    composing = false;
  }
}

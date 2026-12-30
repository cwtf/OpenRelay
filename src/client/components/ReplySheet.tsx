// Reply composer, after Relay's reply screen: a "Replying to" line with the
// parent's text, the editor, a Markdown format bar, a preview, and Send.
// The reply is posted with the viewer's Reddit session; drafts are kept per
// parent until sent. Images and GIFs are uploaded as soon as they're picked
// (or pasted), and the editor gets the Markdown that embeds them. GIFs and
// images saved from comments (the viewer's Save) can be picked again.

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { IMAGE_TYPES } from "../../providers/upload";
import type { CommentNode, InlineMedia } from "../../shared/api";
import { SavedImage } from "./SavedImage";
import { copyInfo, copyVersion, readSavedCopy, subscribeCopies } from "../lib/savedCopies";
import { useNav } from "../app/nav";
import { useAccount } from "../lib/account";
import { useAccounts } from "../lib/accounts";
import { Avatar } from "../screens/FeedScreen";
import { isLemmyName } from "../lib/hybrid";
import { fetchAbout, runAction, site, uploadImage } from "../lib/api";
import { Markdown } from "../lib/markdown";
import { insertMedia, replyMedia, repositionMedia, type ReplyMedia } from "../lib/replyMedia";
import { startMediaDrag } from "../lib/replyMediaDrag";
import { applyFormat, type FormatKind } from "../lib/markdownFormat";
import { promptLogin, toast } from "../lib/platform";
import { mediaAccess } from "../lib/offline";
import {
  linkTo,
  redditTakes,
  reuploads,
  reuseOf,
  savedFile,
  savedKey,
  withLinks,
  type SavedMedia,
} from "../lib/savedMedia";
import { forgetSaved, useSavedMedia } from "../lib/savedMediaStore";
import { readJson, writeJson } from "../lib/storage";
import { Icon, type IconName } from "./Icon";
import { Sheet } from "./Sheet";
import { useWritingAssist } from "./WritingAssist";

const DRAFTS = "reply-drafts";

const loadDraft = (parentId: string) =>
  readJson<Record<string, string>>(DRAFTS, {})[parentId] ?? "";

/** Keep the most recent drafts, keyed by the parent being replied to. */
const saveDraft = (parentId: string, text: string) => {
  const drafts = { ...readJson<Record<string, string>>(DRAFTS, {}) };
  delete drafts[parentId];
  if (text.trim()) drafts[parentId] = text;
  const keys = Object.keys(drafts);
  for (const key of keys.slice(0, Math.max(0, keys.length - 30))) delete drafts[key];
  writeJson(DRAFTS, drafts);
};

const FORMATS: { kind: FormatKind; icon: IconName; label: string }[] = [
  { kind: "bold", icon: "formatBold", label: "Bold" },
  { kind: "italic", icon: "formatItalic", label: "Italic" },
  { kind: "strike", icon: "formatStrike", label: "Strikethrough" },
  { kind: "spoiler", icon: "hide", label: "Spoiler" },
  { kind: "quote", icon: "formatQuote", label: "Quote" },
  { kind: "link", icon: "link", label: "Link" },
  { kind: "code", icon: "formatCode", label: "Code" },
  { kind: "bullets", icon: "formatBullets", label: "Bulleted list" },
  { kind: "numbers", icon: "formatNumbers", label: "Numbered list" },
  { kind: "rule", icon: "formatRule", label: "Horizontal rule" },
  { kind: "header", icon: "formatHeader", label: "Header" },
  { kind: "superscript", icon: "formatSuperscript", label: "Superscript" },
];

/** Each community's allowed comment media, once asked for (undefined: unknown). */
const commentMedia = new Map<string, Promise<string[] | undefined>>();

/**
 * What comments in `community` may embed, by its about page; undefined
 * while loading, when unknown, and off Reddit.
 */
const useCommentMedia = (community: string | undefined): string[] | undefined => {
  const [allowed, setAllowed] = useState<string[] | undefined>();
  useEffect(() => {
    if (!community || site.name !== "Reddit" || isLemmyName(community)) return;
    const key = community.toLowerCase();
    let request = commentMedia.get(key);
    if (!request) {
      request = fetchAbout(community).then(
        ({ about }) => about.commentMedia,
        () => undefined,
      );
      commentMedia.set(key, request);
    }
    let live = true;
    void request.then((value) => live && setAllowed(value));
    return () => {
      live = false;
    };
  }, [community]);
  return allowed;
};

type ReplySheetProps = {
  /** The post (`t3_`), comment (`t1_`) or message (`t4_`) replied to. */
  parentId: string;
  /** Thread to open when Reddit's native reply editor isn't on this page. */
  postId?: string | undefined;
  /** The community it's in, whose rules say which images comments may embed. */
  community?: string;
  author: string;
  quote: string;
  /** The thread can preview uploads while Reddit finishes processing them. */
  onPosted?: (comment: CommentNode | undefined, text: string, files: ReadonlyMap<string, File>) => void;
  /** Edit your own comment or post (`t1_`/`t3_`) instead of replying. */
  editing?: { id: string; text: string };
  onClosed: () => void;
};

export const ReplySheet = ({
  parentId,
  postId,
  community,
  author,
  quote,
  onPosted,
  editing,
  onClosed,
}: ReplySheetProps) => {
  const account = useAccount();
  const accounts = useAccounts();
  // Edits keep their own drafts, separate from replies to the same item.
  const draftKey = editing ? `edit:${editing.id}` : parentId;
  const editingPost = editing?.id.startsWith("t3_");
  const MAX_LENGTH = editingPost ? 40000 : 10000;
  const [text, setText] = useState(() => loadDraft(draftKey) || editing?.text || "");
  const [preview, setPreview] = useState(false);
  const [sending, setSending] = useState(false);
  const [uploading, setUploading] = useState(false);
  // What the preview shows for images uploaded here, by the ID they go by.
  const [uploads, setUploads] = useState<Record<string, InlineMedia>>({});
  // Saved items put in by ID, as links: sent instead if Reddit refuses the ID.
  const [links, setLinks] = useState<Record<string, string>>({});
  const field = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const pendingSelection = useRef<[number, number] | null>(null);
  const uploadUrls = useRef<string[]>([]);
  const uploadFiles = useRef(new Map<string, File>());
  const latestText = useRef(text);
  latestText.current = text;
  const nav = useNav();
  const saved = useSavedMedia();
  useSyncExternalStore(subscribeCopies, copyVersion);
  const [showSaved, setShowSaved] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [moving, setMoving] = useState<ReplyMedia>();
  const attachments = replyMedia(text);
  useEffect(() => {
    if (!expanded && !moving) return;
    // Handle Escape before the sheet dismisses the whole draft.
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setExpanded(false);
      setMoving(undefined);
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [expanded, moving]);
  const message = parentId.startsWith("t4_") && !editing;
  const assist = useWritingAssist({
    kind: editing?.id.startsWith("t3_") ? "post" : "reply",
    context: editing ? "" : quote, text, setText, maxLength: MAX_LENGTH,
    enabled: !message && !preview, disabled: uploading || sending,
  });
  const allowed = useCommentMedia(message ? undefined : community);
  const canAttach = site.features.images[message ? "messages" : "comments"];
  // Uploading (the picker and pasting) is off in a community that takes
  // neither still nor animated images.
  const canUpload =
    canAttach && (!allowed || allowed.includes("static") || allowed.includes("animated"));
  const reuseSite = site.name === "Lemmy" ? "Lemmy" : "Reddit";
  // Reddit won't show an image it doesn't host, so those aren't offered there.
  const offered = reuseSite === "Lemmy" ? saved : saved.filter(redditTakes);

  useEffect(() => () => uploadUrls.current.forEach((url) => URL.revokeObjectURL(url)), []);

  useEffect(
    () => saveDraft(draftKey, text === editing?.text ? "" : text),
    [draftKey, text, editing?.text],
  );

  // Restore the selection after a format action re-renders the text.
  useEffect(() => {
    const el = field.current;
    const selection = pendingSelection.current;
    if (!el || !selection) return;
    pendingSelection.current = null;
    el.focus();
    el.setSelectionRange(...selection);
  }, [text]);

  const format = (kind: FormatKind) => {
    const el = field.current;
    if (!el) return;
    const next = applyFormat(
      { text, start: el.selectionStart, end: el.selectionEnd },
      kind,
    );
    if (next.text.length > MAX_LENGTH) return;
    pendingSelection.current = [next.start, next.end];
    setText(next.text);
  };

  const cursor = () => {
    const el = field.current;
    return [el?.selectionStart ?? text.length, el?.selectionEnd ?? text.length] as const;
  };

  const applyMedia = (next: { text: string; cursor: number }) => {
    if (next.text.length > MAX_LENGTH) {
      toast("The reply is too long to add the image.");
      return;
    }
    setMoving(undefined);
    if (next.text === latestText.current) {
      field.current?.focus();
      return;
    }
    pendingSelection.current = [next.cursor, next.cursor];
    setText(next.text);
  };

  const insert = (markdown: string, at: readonly [number, number]) =>
    applyMedia(insertMedia(latestText.current, markdown, ...at));

  /** Why `allowed` refuses this file, or null. */
  const refused = (type: string): string | null => {
    if (!allowed) return null;
    const gif = type === "image/gif";
    if (gif && !allowed.includes("animated")) return "Comments here can't have GIFs.";
    if (!gif && !allowed.includes("static")) return "Comments here can only have GIFs.";
    return null;
  };

  /**
   * Uploads a picked image file and inserts it. A saved image uploaded again
   * passes its `link`, which goes in instead if the upload fails, and is
   * sent instead if Reddit refuses the upload's ID.
   */
  const upload = (file: Promise<File>, at: readonly [number, number], link?: string) => {
    setUploading(true);
    file
      .then(async (picked) => {
        const reason = refused(picked.type);
        if (reason) throw new Error(reason);
        const { markdown, ref } = await uploadImage(picked);
        const url = URL.createObjectURL(picked);
        uploadUrls.current.push(url);
        uploadFiles.current.set(ref, picked);
        setUploads((current) => ({ ...current, [ref]: { url, width: 0, height: 0 } }));
        if (link) setLinks((current) => ({ ...current, [ref]: link }));
        insert(markdown, at);
      })
      .catch((error: unknown) => {
        const reason = error instanceof Error ? error.message : `${site.name} could not take the image.`;
        if (!link) return toast(reason);
        insert(link, at);
        toast(`Added as a link: ${reason}`);
      })
      .finally(() => setUploading(false));
  };

  const attach = (file: File | undefined) => {
    if (!file || uploading) return;
    if (!IMAGE_TYPES.includes(file.type)) {
      toast("Attach a PNG, JPEG, GIF or WebP image.");
      return;
    }
    upload(Promise.resolve(file), cursor());
  };

  // Keep the native Giphy ID when supported. A local upload also works
  // after the original is gone, if the community accepts animated files.
  const reuse = (item: SavedMedia, asFile = false) => {
    if (uploading) return;
    const at = cursor();
    setShowSaved(false);
    setExpanded(false);
    const local = copyInfo(item);
    const redditImage = reuseSite === "Reddit" && canAttach && reuploads(item, allowed);
    const gifFile = reuseSite === "Reddit" && canAttach && item.giphy && local &&
      (account?.fromPage || (allowed?.includes("animated") && !allowed.includes("giphy")));
    if (asFile || redditImage || gifFile) {
      // Only a link-only Reddit image needs a permission prompt on this click.
      const access = !local && redditImage ? mediaAccess() : Promise.resolve(null);
      upload(
        access.then(async (fetcher) => {
          const file = await readSavedCopy(item);
          if (file) return savedFile(file);
          if (!fetcher) throw new Error("No local copy. Try Download missing copies.");
          return savedFile(await fetcher.fetch(item.url));
        }),
        at,
        linkTo(item),
      );
      return;
    }
    const way = reuseOf(item, reuseSite, allowed);
    const { ref } = way;
    if (ref) {
      setUploads((current) => ({
        ...current,
        [ref]: {
          url: item.url,
          width: item.width,
          height: item.height,
          ...(item.mp4 ? { mp4: item.mp4 } : {}),
        },
      }));
      setLinks((current) => ({ ...current, [ref]: linkTo(item) }));
    }
    insert(way.markdown, at);
  };

  const send = (close: () => void) => {
    if (!text.trim() || sending || uploading || assist.active || moving) return;
    setSending(true);
    const fallback = withLinks(text, links);
    runAction(editing ? "edit" : "comment", {
      ...(editing ? { id: editing.id } : { parent: parentId }),
      ...(site.name === "Reddit" ? {
        viewer: account?.name, postId, ...(editing ? { original: editing.text } : {}),
      } : {}),
      text,
      ...(fallback !== text ? { fallback } : {}),
    })
      .then((result) => {
        saveDraft(draftKey, "");
        setText("");
        toast(
          result.linked
            ? `${editing ? "Edit saved" : "Reply sent"}, with the saved image as a link: ${site.name} wouldn't take it again${result.reason ? ` ("${result.reason}")` : ""}`
            : editing
              ? "Edit saved"
              : "Reply sent",
        );
        onPosted?.(result.comment, result.linked ? fallback : text, uploadFiles.current);
        close();
      })
      .catch((error: unknown) => {
        // The draft stays, so nothing typed is lost.
        toast(error instanceof Error ? error.message : `${site.name} could not post the reply.`);
        setSending(false);
      });
  };

  return (
    <Sheet className={expanded ? "is-tall reply-expanded" : undefined}
      title={editingPost ? "Edit post" : editing ? "Edit comment" : `Reply to ${author}`} onClosed={onClosed}>
      {(close) =>
        !account ? (
          <div className="composer">
            <p style={{ margin: 0, color: "var(--text-2)" }}>
              Sign in to {site.name} in this browser to reply.
            </p>
            <div className="row-actions">
              <span className="grow" />
              <button type="button" className="btn is-text" onClick={close}>
                Cancel
              </button>
              <button type="button" className="btn" onClick={promptLogin}>
                Sign in
              </button>
            </div>
          </div>
        ) : (
          <div className={moving ? "composer is-moving" : "composer"}>
            {accounts.list.length > 1 ? (
              <div className="reply-as">
                <Avatar name={account.name} size="small" src={account.icon} />
                {editing ? "Editing as" : "Replying as"} {site.userLabel(account.name)}
              </div>
            ) : null}
            {quote && !editing ? (
              <>
                <div className="reply-parent">Replying to {site.userLabel(author)}</div>
                <div className="quote">{quote}</div>
              </>
            ) : null}
            {preview ? (
              <div className="reply-preview">
                {text.trim() ? (
                  <Markdown source={text} media={uploads} />
                ) : (
                  <p className="sub-hint">Nothing to preview yet.</p>
                )}
              </div>
            ) : (
              <textarea
                ref={field}
                autoFocus
                value={text}
                maxLength={MAX_LENGTH}
                placeholder={editing ? "Edit text" : "Write a reply"}
                aria-label={editingPost ? "Post text" : editing ? "Comment text" : "Reply"}
                onChange={(event) => {
                  setMoving(undefined);
                  setText(event.target.value);
                }}
                onPaste={(event) => {
                  const file = event.clipboardData.files[0];
                  if (moving || !canUpload || !file?.type.startsWith("image/")) return;
                  event.preventDefault();
                  attach(file);
                }}
                onKeyDown={(event) => {
                  // Ctrl/Cmd+Enter sends, as in most editors.
                  if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                    event.preventDefault();
                    send(close);
                  }
                }}
              />
            )}
            {moving ? (
              <div className="reply-media-row">
                <span role="status">Place the cursor where the media should go.</span>
                <button type="button" className="btn is-text" onClick={() => setMoving(undefined)}>Cancel</button>
                <button type="button" className="btn" onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    const [at] = cursor();
                    if (attachments.some((item) => at > item.start && at < item.start + item.markdown.length)) {
                      toast("Place the cursor outside a media link.");
                      return;
                    }
                    applyMedia(repositionMedia(text, moving, at));
                  }}>Move here</button>
              </div>
            ) : !preview && attachments.map((item) => {
              const gif = /^(?:!\[gif\]|\[GIF\])/.test(item.markdown);
              const source = saved.find((entry) => entry.url === item.ref || (entry.giphy && `giphy|${entry.giphy}` === item.ref));
              const image = uploads[item.ref]?.url;
              return (
                <div className="reply-media-row" key={item.start}>
                  <span className="reply-drag-handle" data-no-swipe
                    title="Drag into the reply to move. On touchscreens, press and hold first."
                    onContextMenu={(event) => event.preventDefault()}
                    onDragStart={(event) => event.preventDefault()}
                    onPointerDown={(event) => {
                      if (!field.current || uploading || sending || assist.active) return;
                      startMediaDrag(event.nativeEvent, event.currentTarget, field.current,
                        (at) => applyMedia(repositionMedia(text, item, at)));
                    }}>
                    {source ? <SavedImage item={source} /> : image ? <img src={image} alt="" /> : <Icon name="image" />}
                  </span>
                  <button type="button" className="btn is-tonal" disabled={uploading || sending || assist.active}
                    onClick={() => {
                      setShowSaved(false);
                      setMoving(item);
                      field.current?.focus();
                      field.current?.setSelectionRange(item.start, item.start);
                    }}>Move {gif ? "GIF" : "image"}</button>
                  <button type="button" className="btn is-text" disabled={uploading || sending || assist.active}
                    onClick={() => applyMedia(repositionMedia(text, item))}>Remove</button>
                </div>
              );
            })}
            {showSaved && !preview ? (
              <div className="reply-saved" role="group" aria-label="Saved GIFs and images">
                {offered.length ? (
                  <div className="reply-saved-head">
                    <span>Saved · {offered.length}</span>
                    <button
                      type="button"
                      className="btn is-text"
                      onClick={() => {
                        close();
                        nav.openSavedMedia();
                      }}
                    >
                      Manage
                    </button>
                    <button type="button" className="btn is-tonal" aria-expanded={expanded}
                      onClick={() => setExpanded(!expanded)}>
                      <Icon name={expanded ? "restoreSize" : "maximize"} size={18} />
                      {expanded ? "Restore" : "Expand"}
                    </button>
                  </div>
                ) : null}
                {offered.length ? (
                  offered.map((item) => (
                    <div className="reply-saved-item" key={savedKey(item)}>
                      <button
                        type="button"
                        className="reply-saved-pick"
                        aria-label={item.giphy ? "Add this GIF" : "Add this image"}
                        disabled={uploading}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => reuse(item)}
                      >
                        <SavedImage item={item} />
                      </button>
                      {canUpload && copyInfo(item) && (reuseSite === "Lemmy" ||
                        (item.giphy && (!allowed || (allowed.includes("giphy") && allowed.includes("animated"))))) ? (
                        <button type="button" className="btn is-text" disabled={uploading}
                          onClick={() => reuse(item, true)}>
                          Upload copy
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="reply-saved-forget"
                        aria-label="Remove from saved"
                        title="Remove from saved"
                        onClick={() => {
                          if (offered.length === 1) setExpanded(false);
                          forgetSaved(item);
                        }}
                      >
                        <Icon name="close" size={14} />
                      </button>
                    </div>
                  ))
                ) : (
                  <p className="sub-hint">
                    Save GIFs and images from comments and posts with the star in the viewer.
                  </p>
                )}
              </div>
            ) : null}
            <div className="format-bar" role="toolbar" aria-label="Formatting">
              {FORMATS.map((option) => (
                <button
                  key={option.kind}
                  type="button"
                  className="icon-btn"
                  aria-label={option.label}
                  title={option.label}
                  disabled={preview}
                  // Keep the textarea's selection when pressing a format button.
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => format(option.kind)}
                >
                  <Icon name={option.icon} size={20} />
                </button>
              ))}
              {canAttach && offered.length ? (
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Saved GIFs and images"
                  title="Saved GIFs and images"
                  aria-pressed={showSaved}
                  disabled={preview}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => setShowSaved((value) => !value)}
                >
                  <Icon name={showSaved ? "starFilled" : "star"} size={20} />
                </button>
              ) : null}
              {canUpload ? (
                <>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="Add image or GIF"
                    title="Add image or GIF"
                    disabled={preview || uploading}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => picker.current?.click()}
                  >
                    <Icon name="image" size={20} />
                  </button>
                  <input
                    ref={picker}
                    type="file"
                    accept={IMAGE_TYPES.join(",")}
                    hidden
                    onChange={(event) => {
                      attach(event.target.files?.[0]);
                      event.target.value = "";
                    }}
                  />
                </>
              ) : null}
            </div>
            {assist.panel}
            <span className="reply-status" role="status">
              {uploading
                ? "Uploading image…"
                : text.length > MAX_LENGTH - 500
                  ? `${text.length}/${MAX_LENGTH}`
                  : ""}
            </span>
            <div className="row-actions reply-actions">
              <button
                type="button"
                className="btn is-text"
                aria-pressed={preview}
                onClick={() => setPreview((value) => !value)}
              >
                <Icon name={preview ? "edit" : "eye"} />
                {preview ? "Edit" : "Preview"}
              </button>
              {assist.toggle}
              <button type="button" className="btn is-text" onClick={close}>
                Cancel
              </button>
              <button
                type="button"
                className="btn"
                disabled={!text.trim() || sending || uploading || assist.active}
                onClick={() => send(close)}
              >
                <Icon name="send" />
                {sending ? "Sending…" : editing ? "Save" : "Send"}
              </button>
            </div>
          </div>
        )
      }
    </Sheet>
  );
};

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  COMMENT_SORTS,
  type CommentNode,
  type CommentSort,
  type InlineMedia,
  type PostDetail,
  type PostResponse,
  type PostSummary,
} from "../../shared/api";
import { offlineMode, pageUrl } from "../../extension/bridge";
import { useNav, usePane } from "../app/nav";
import { usePrefs } from "../app/prefs";
import { CommentRow, MoreRow, type CommentSwipe } from "../components/CommentRow";
import { BottomBar, DeleteSheet, ModActionsSheet } from "../components/Relay";
import { Icon, type IconName } from "../components/Icon";
import { openPostActions } from "../components/PostActions";
import {
  inlineViewerItem,
  MediaFrame,
  PostFlags,
  PostMeta,
  Thumb,
  wantsThumb,
} from "../components/PostParts";
import { ReplySheet } from "../components/ReplySheet";
import { SaveBodyMediaSheet } from "./SavedMediaScreen";
import { Sheet, SheetItem } from "../components/Sheet";
import { VoteLinks } from "../components/VoteLinks";
import { useAbout } from "./FeedScreen";
import { currentAccount, useAccount } from "../lib/account";
import { fetchContext, fetchItemsById, fetchPost, fetchReplies, entryRoute, site } from "../lib/api";
import { isLemmyItem } from "../lib/hybrid";
import {
  ARCHIVE_NAME,
  ARCHIVE_SORTS,
  PULLPUSH_LIMIT,
  ArchiveError,
  addWaybackComments,
  archivedComments,
  archivedPost,
  archivedReplies,
  archivedThread,
  removedComments,
  sortArchived,
  waybackUrl,
  type ArchiveSource,
  withArchived,
  withArchivedPost,
} from "../lib/archive";
import { prepareWayback } from "../lib/wayback";
import {
  animateLayout,
  fadeOutRows,
  snapshotLayout,
  subtreeRows,
  type LayoutSnapshot,
} from "../lib/itemAnimator";
import { compact, fullDate, plural, sortLabel } from "../lib/format";
import {
  Markdown,
  MarkdownContext,
  decodeEntities,
  savableInBody,
} from "../lib/markdown";
import {
  allComments,
  keepLoadedReplies,
  unloadedBranches,
  withMoreReplies,
} from "../lib/replies";
import { isAnimated, type SavedMedia } from "../lib/savedMedia";
import { isSaved, toggleSaved } from "../lib/savedMediaStore";
import {
  openUrl,
  copyText,
  redditUrl,
  sharePost,
  toast,
} from "../lib/platform";
import { readPosts } from "../lib/storage";
import { useTranslation, type TranslationMenu } from "../components/Translation";
import type { ActiveThread } from "../lib/ai";

type Row =
  | {
      type: "comment";
      node: CommentNode;
      depth: number;
      collapsed: boolean;
      hidden: number;
    }
  | { type: "more"; parent: CommentNode; depth: number };

type NavMode = "top" | "op" | "me" | "search";

const NAV_MODES: {
  mode: NavMode;
  label: string;
  icon: IconName;
  description: string;
  none: string;
}[] = [
  { mode: "top", label: "Threads", icon: "comment", description: "top-level threads", none: "No comments to jump to" },
  { mode: "op", label: "OP", icon: "op", description: "OP comments", none: "No comments from OP" },
  { mode: "me", label: "You", icon: "user", description: "your comments", none: "No comments from you here" },
];

const SORT_ICONS: Record<CommentSort, IconName> = {
  confidence: "rising",
  top: "top",
  new: "new",
  controversial: "controversial",
  old: "clock",
  qa: "comment",
};

const countDescendants = (() => {
  const memo = new WeakMap<CommentNode, number>();
  const count = (node: CommentNode): number => {
    const hit = memo.get(node);
    if (hit !== undefined) return hit;
    const total = node.replies.reduce(
      (sum, child) => sum + 1 + count(child),
      0,
    );
    memo.set(node, total);
    return total;
  };
  return count;
})();

const mapTree = (
  nodes: CommentNode[],
  id: string,
  fn: (node: CommentNode) => CommentNode,
): CommentNode[] =>
  nodes.map((node) =>
    node.id === id
      ? fn(node)
      : node.replies.length
        ? { ...node, replies: mapTree(node.replies, id, fn) }
        : node,
  );

const dropFromTree = (nodes: CommentNode[], id: string): CommentNode[] =>
  nodes
    .filter((node) => node.id !== id)
    .map((node) =>
      node.replies.length
        ? { ...node, replies: dropFromTree(node.replies, id) }
        : node,
    );

const findPath = (
  nodes: CommentNode[],
  id: string,
  path: CommentNode[] = [],
): CommentNode[] | null => {
  for (const node of nodes) {
    if (node.id === id) return [...path, node];
    const found = findPath(node.replies, id, [...path, node]);
    if (found) return found;
  }
  return null;
};

/** Time between requests while loading every comment, as saving a feed for offline paces itself. */
const LOAD_ALL_PAUSE_MS = 1100;

const escapeRegExp = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

type PostScreenProps = {
  chatThread?: React.Ref<ActiveThread | null>;
  postId: string;
  seed?: PostSummary | undefined;
  /** A `t1_` comment to show in context, scroll to and highlight. */
  focus?: string | undefined;
};

/** True when `id` is anywhere in the loaded comment tree. */
const inTree = (nodes: CommentNode[], id: string): boolean =>
  nodes.some((node) => node.id === id || inTree(node.replies, id));

/**
 * Archived copies of a removed post and its removed comments, loaded only
 * when the reader presses "Restore from archive". `tried` holds the comments
 * already looked up; `show` switches between them and Reddit's version.
 */
type Restore = {
  source: ArchiveSource | "Wayback";
  pullPushCount?: number;
  deleted: ReadonlySet<string>;
  status: "idle" | "loading" | "done" | "missing" | "unreachable";
  post?: PostDetail;
  postTried: boolean;
  comments: ReadonlyMap<string, CommentNode>;
  tried: ReadonlySet<string>;
  show: boolean;
};
const NO_RESTORE: Restore = {
  source: ARCHIVE_NAME,
  deleted: new Set(),
  status: "idle",
  postTried: false,
  comments: new Map(),
  tried: new Set(),
  show: true,
};
/** Comments asked of the archive at first, and how many more each time. */
const ARCHIVE_LIMIT = 100;
const ARCHIVE_MORE = 200;
const ARCHIVE_NOTE = "Arctic Shift receives Reddit IDs. For missing items, PullPush gets the remaining IDs, then Wayback gets the thread URL if allowed.";
const ARCHIVES = [ARCHIVE_NAME, "PullPush"] as const;
const archiveMessage = (error: unknown) =>
  error instanceof ArchiveError
    ? error.message
    : new ArchiveError("unreachable").message;
/** How much of the scroller's top the sticky bars cover: the 44px comments
 *  bar, plus the archive bar pinned with it when there is one. */
const coveredTop = (scroller: HTMLElement) =>
  44 + (scroller.querySelector<HTMLElement>(".archive-restore")?.offsetHeight ?? 0);

export const PostScreen = ({ postId, seed, focus, chatThread }: PostScreenProps) => {
  const nav = useNav();
  /** In the dual-pane layout, the post pane closes instead of going back. */
  const inPane = usePane() === "detail";
  const { prefs } = usePrefs();
  /** Compact and List show the feed's thumbnail row instead of full media. */
  const asRow = (p: PostSummary) =>
    prefs.layout !== "cards" &&
    prefs.showThumbnails &&
    wantsThumb(p) &&
    p.media.kind !== "poll";
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [post, setPost] = useState<PostDetail | null>(
    seed ?? null,
  );
  const [bodyLoaded, setBodyLoaded] = useState(false);
  const [tree, setTree] = useState<CommentNode[] | null>(null);
  const [moreRoot, setMoreRoot] = useState(false);
  const [sort, setSort] = useState<CommentSort>(
    postId === entryRoute.postId &&
      COMMENT_SORTS.includes(entryRoute.commentSort as CommentSort)
      ? (entryRoute.commentSort as CommentSort)
      : prefs.commentSort,
  );
  const [limit, setLimit] = useState(40);
  const [status, setStatus] = useState<"loading" | "idle" | "error" | "more">(
    "loading",
  );
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [loadingIds, setLoadingIds] = useState<Set<string>>(() => new Set());
  const [chosenNavMode, setNavMode] = useState<NavMode>("top");
  const account = useAccount();
  const me = account?.name.toLowerCase();
  // "You" needs a signed-in account; signed out, the pill cycles Threads/OP.
  const navMode: NavMode = chosenNavMode === "me" && !me ? "top" : chosenNavMode;
  const navEntry = NAV_MODES.find((entry) => entry.mode === navMode) ?? NAV_MODES[0]!;
  const [search, setSearch] = useState<{ open: boolean; query: string }>({
    open: false,
    query: "",
  });
  const [matchIndex, setMatchIndex] = useState(-1);
  // Context mode: only the focused comment's thread, until "View all".
  const [thread, setThread] = useState(focus ?? null);
  const focused = useRef(false);
  const [restore, setRestore] = useState<Restore>(NO_RESTORE);
  const [waybackNote, setWaybackNote] = useState("");
  // Reddit refused the thread and it was rebuilt from the archive: read-only,
  // sorted here, and "more" loads from the archive. The ref stops the sort
  // effect from going back to Reddit.
  const [archiveOnly, setArchiveOnly] = useState(false);
  const archiveOnlyRef = useRef(false);
  const [archiveLimit, setArchiveLimit] = useState(ARCHIVE_LIMIT);
  /** "Load all" in progress: how many loads it has done. */
  const [loadingAll, setLoadingAll] = useState<number | null>(null);
  const stopAll = useRef(false);
  useEffect(() => () => void (stopAll.current = true), []);
  /** A comment to scroll to once the collapsed comments above it have opened. */
  const pendingScroll = useRef<string | null>(null);

  // List animations: snapshot row positions before a tree change, then play
  // fade/move animations once React has committed the new rows.
  const listRef = useRef<HTMLDivElement>(null);
  const pendingLayout = useRef<LayoutSnapshot | null>(null);
  const collapsedRef = useRef(collapsed);
  // Outside a comment's context (inbox, profile), threads arrive collapsed;
  // each top-level comment only once, so one the reader expanded stays open.
  const seenTop = useRef(new Set<string>());
  // A ref, so changing the setting doesn't reload an open thread.
  const collapseByDefault = useRef(prefs.collapseComments);
  collapseByDefault.current = prefs.collapseComments;
  const removing = useRef(false);
  const captureLayout = useCallback(() => {
    if (listRef.current)
      pendingLayout.current = snapshotLayout(listRef.current);
  }, []);

  useEffect(() => {
    readPosts.add(postId.startsWith("t3_") ? postId : `t3_${postId}`);
  }, [postId]);

  const requestId = useRef(0);
  const load = useCallback(
    (nextSort: CommentSort, nextLimit: number, fresh: boolean, keep = false) => {
      const id = ++requestId.current;
      const request = thread
        ? fetchContext(postId, thread, nextSort).catch(() => {
            // Context unavailable (deleted parent etc.): use the full thread.
            setThread(null);
            return fetchPost(postId, nextSort, nextLimit, fresh);
          })
        : fetchPost(postId, nextSort, nextLimit, fresh);
      return request.then(
        (data) => {
          if (id !== requestId.current) return;
          setPost(data.post);
          setBodyLoaded(true);
          captureLayout();
          setTree((current) =>
            keep && current ? keepLoadedReplies(current, data.comments) : data.comments,
          );
          if (!focus && collapseByDefault.current) {
            const fresh = data.comments.filter(
              (node) =>
                !seenTop.current.has(node.id) &&
                (node.replies.length || node.moreReplies),
            );
            for (const node of data.comments) seenTop.current.add(node.id);
            if (fresh.length)
              setCollapsed((current) => {
                const next = new Set(current);
                for (const node of fresh) next.add(node.id);
                return next;
              });
          }
          setMoreRoot(data.moreComments);
          setNotice(data.notice ?? "");
          setStatus("idle");
        },
        (err: unknown) => {
          if (id !== requestId.current) return;
          setError(
            err instanceof Error ? err.message : "Could not load comments",
          );
          setStatus("error");
        },
      );
    },
    [postId, thread, focus, captureLayout],
  );

  useEffect(() => {
    if (archiveOnlyRef.current) return;
    void load(sort, 40, false);
  }, [load, sort]);

  const showArchivedThread = (page: PostResponse, limit: number, source: Restore["source"]) => {
    requestId.current++; // Drop any Reddit request still on its way.
    archiveOnlyRef.current = true;
    setArchiveOnly(true);
    setArchiveLimit(limit);
    if (!ARCHIVE_SORTS.includes(sort)) setSort("top");
    setPost(page.post);
    setBodyLoaded(true);
    captureLayout();
    setTree(page.comments);
    setMoreRoot(page.moreComments);
    setNotice(page.notice ?? "");
    setStatus("idle");
    setRestore((current) => ({ ...current, source, status: "done" }));
  };

  const threadLink = post?.permalink ?? pageUrl.href;
  const beginRestore = () => {
    const deleted = new Set(restore.deleted);
    const read = prepareWayback(postId, threadLink, post?.createdAt, deleted);
    setWaybackNote("");
    const loading = (source: Restore["source"]) =>
      setRestore((current) => ({ ...current, source, status: "loading" }));
    const wayback = async (wanted?: ReadonlySet<string>) => {
      loading("Wayback");
      try {
        return await read(wanted);
      } catch (err) {
        setWaybackNote(err instanceof Error ? err.message : "Couldn't load Wayback.");
      }
    };
    return { deleted, loading, wayback };
  };

  /** Keep a recovered post even if its comment tree needs another archive. */
  const restoreThread = async () => {
    const { deleted, loading, wayback } = beginRestore();
    let copy: PostDetail | undefined;
    let page: PostResponse | undefined;
    let failed = false;
    for (const source of ARCHIVES) {
      loading(source);
      try {
        copy ??= await archivedPost(postId, { source, deleted });
        page = await archivedThread(copy, ARCHIVE_LIMIT, source);
        // Arctic Shift paginates its tree. Only PullPush returns a single, possibly partial page.
        const expected = Math.max(copy.comments, post?.comments ?? 0);
        const complete = source === ARCHIVE_NAME
          ? page.comments.length > 0 || page.moreComments
          : allComments(page.comments).length >= expected;
        if (!page.notice && (!expected || complete)) {
          return showArchivedThread(page, ARCHIVE_LIMIT, source);
        }
      } catch (err) {
        if (deleted.size) {
          setRestore({ ...restore, deleted, status: "missing" });
          return;
        }
        if (!(err instanceof ArchiveError && err.kind === "missing")) failed = true;
      }
    }
    const snapshot = await wayback();
    if (page) {
      if (snapshot) {
        page.comments = addWaybackComments(page.comments, snapshot.comments);
        if (page.comments.length) delete page.notice;
      }
      return showArchivedThread(page, ARCHIVE_LIMIT, "PullPush");
    }
    if (snapshot) return showArchivedThread(snapshot, ARCHIVE_LIMIT, "Wayback");
    setRestore({ ...restore, deleted, status: failed ? "unreachable" : "missing" });
  };

  /** Fills in the removed post and comments Reddit still shows. */
  const restoreRemoved = async (wantPost: boolean, ids: string[]) => {
    if (!post) return;
    const { deleted, loading, wayback } = beginRestore();
    const comments = new Map(restore.comments);
    let copy = restore.post;
    let pullPushCount = restore.pullPushCount ?? 0;
    let failed = false;
    const missingPost = () => wantPost && !copy && !deleted.has(post.id);
    const missingIds = () => ids.filter((id) => !comments.has(id) && !deleted.has(id));
    for (const source of ARCHIVES) {
      const remaining = missingIds();
      if (!missingPost() && !remaining.length) break;
      loading(source);
      const lookup = { source, deleted };
      const [saved, found] = await Promise.allSettled([
        missingPost() ? archivedPost(post.id, lookup) : undefined,
        archivedComments(remaining, lookup),
      ]);
      if (saved.status === "rejected") {
        if (!(saved.reason instanceof ArchiveError && saved.reason.kind === "missing")) failed = true;
      } else if (saved.value) {
        copy = saved.value;
        if (source === "PullPush") pullPushCount++;
      }
      if (found.status === "fulfilled") {
        for (const [id, node] of found.value) comments.set(id, node);
        if (source === "PullPush") pullPushCount += found.value.size;
      } else failed = true;
      // Show recovered text while the next archive is still being queried.
      if ((copy || comments.size) && (missingPost() || missingIds().length)) {
        captureLayout();
        setRestore({
          ...restore, source, status: "loading", post: copy, comments: new Map(comments),
          tried: new Set([...restore.tried, ...comments.keys()]),
        });
      }
    }
    const wanted = new Set(missingIds());
    if (missingPost()) wanted.add(post.id);
    if (wanted.size) {
      const snapshot = await wayback(wanted);
      if (snapshot) {
        if (missingPost() && !snapshot.post.removed && snapshot.post.body) copy = snapshot.post;
        for (const { node } of allComments(snapshot.comments)) {
          if (node.waybackAt && wanted.has(node.id)) comments.set(node.id, node);
        }
        if (missingPost() || missingIds().length) setWaybackNote("Wayback didn't capture all the missing text.");
      }
    }
    captureLayout();
    setRestore({
      ...restore,
      pullPushCount,
      deleted,
      status: copy || comments.size ? "done" : failed ? "unreachable" : "missing",
      post: copy,
      postTried: restore.postTried || wantPost,
      comments,
      tried: new Set([...restore.tried, ...ids]),
      show: true,
    });
  };

  const loadMoreRoot = async (): Promise<void> => {
    if (archiveOnly && post) {
      const nextLimit = archiveLimit + ARCHIVE_MORE;
      setStatus("more");
      try {
        showArchivedThread(await archivedThread(post, nextLimit), nextLimit, ARCHIVE_NAME);
      } catch (err) {
        toast(archiveMessage(err));
        setStatus("idle");
      }
      return;
    }
    const next = limit + 60;
    setLimit(next);
    setStatus("more");
    return load(sort, next, true, true);
  };

  // Automatic "Load more comments": the root row's next page loads as the list
  // nears its end. Only top-level comments, never from the archive, and never
  // again until a load has added some, so a source that keeps offering more
  // without sending any can't loop. After an error it waits for a tap.
  const autoMoreRef = useRef<HTMLDivElement>(null);
  const autoCount = useRef(-1);
  const topLevel = tree?.length ?? 0;
  const autoLoad =
    prefs.autoLoadComments && !archiveOnly && Boolean(tree) && moreRoot && status === "idle";
  const loadMoreRootRef = useRef(loadMoreRoot);
  loadMoreRootRef.current = loadMoreRoot;
  // A new sort or thread starts counting again.
  useEffect(() => {
    autoCount.current = -1;
  }, [sort, thread]);
  useEffect(() => {
    const sentinel = autoMoreRef.current;
    const root = scrollerRef.current;
    if (!autoLoad || !sentinel || !root || typeof IntersectionObserver === "undefined")
      return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting || autoCount.current === topLevel) return;
        autoCount.current = topLevel;
        void loadMoreRootRef.current();
      },
      { root, rootMargin: "800px 0px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [autoLoad, topLevel]);

  const retry = () => {
    setStatus("loading");
    void load(sort, limit, true, true);
  };

  const changeSort = (next: CommentSort) => {
    if (next === sort) return;
    if (archiveOnly) {
      // An archived thread is sorted here, so nothing reloads.
      setSort(next);
      scrollerRef.current?.scrollTo({ top: 0 });
      return;
    }
    setTree(null);
    setStatus("loading");
    setLimit(40);
    setSort(next);
    scrollerRef.current?.scrollTo({ top: 0 });
  };

  const toggle = useCallback(
    (id: string) => {
      if (removing.current) return;
      const commit = () => {
        captureLayout();
        setCollapsed((current) => {
          const next = new Set(current);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          return next;
        });
      };
      const list = listRef.current;
      const collapsing = !collapsedRef.current.has(id);
      const doomed = collapsing && list ? subtreeRows(list, id) : [];
      if (!doomed.length) {
        commit();
        return;
      }
      // Fade the subtree out first, then let the rows below slide up.
      removing.current = true;
      void fadeOutRows(doomed).then(() => {
        removing.current = false;
        commit();
      });
    },
    [captureLayout],
  );

  const loadRepliesRef = useRef<(parent: CommentNode) => Promise<boolean>>(undefined);
  const rowsRef = useRef<Row[]>([]);
  /** Expanding a comment also loads the replies Reddit held back under it. */
  const toggleComment = useCallback(
    (id: string) => {
      const expanding = collapsedRef.current.has(id);
      toggle(id);
      if (!expanding) return;
      const row = rowsRef.current.find(
        (r) => r.type === "comment" && r.node.id === id,
      );
      if (row?.type === "comment" && row.node.moreReplies)
        void loadRepliesRef.current?.(row.node);
    },
    [toggle],
  );

  const loadReplies = useCallback(
    async (parent: CommentNode): Promise<boolean> => {
      if (!post) return false;
      setLoadingIds((current) => new Set(current).add(parent.id));
      try {
        const result = archiveOnly
          ? await archivedReplies(post.id, parent.id)
          : await fetchReplies(post.id, parent.id, sort, post.author);
        captureLayout();
        setTree((current) =>
          current
            ? mapTree(current, parent.id, (node) => withMoreReplies(node, result))
            : current,
        );
        return true;
      } catch (err) {
        toast(err instanceof Error ? err.message : "Could not load replies");
        return false;
      } finally {
        setLoadingIds((current) => {
          const next = new Set(current);
          next.delete(parent.id);
          return next;
        });
      }
    },
    [post, sort, captureLayout, archiveOnly],
  );
  loadRepliesRef.current = loadReplies;

  // What the archive can restore in a thread Reddit still shows. Removals by
  // their authors are left alone. The archive only has Reddit's posts.
  const canRestore = site.features.archive && !isLemmyItem(postId);
  const postRemoved =
    canRestore &&
    !archiveOnly && bodyLoaded && post?.removed && post.removed !== "author"
      ? post.removed
      : undefined;
  const removedIds = useMemo(
    () => (tree && !archiveOnly && canRestore ? removedComments(tree) : []),
    [tree, archiveOnly, canRestore],
  );
  const untried = removedIds.filter((id) => !restore.tried.has(id));
  const shownTree = useMemo(
    () =>
      !tree
        ? tree
        : archiveOnly
          ? sortArchived(tree, sort)
          : restore.show && restore.tried.size
            ? withArchived(tree, restore.comments, restore.tried)
            : tree,
    [tree, archiveOnly, sort, restore],
  );

  // The community's info says how long it hides new scores; it's read only
  // for a thread that has hidden ones.
  const anyHidden = useMemo(() => {
    const hidden = (nodes: CommentNode[]): boolean =>
      nodes.some((node) => node.scoreHidden || hidden(node.replies));
    return Boolean(tree && !archiveOnly && hidden(tree));
  }, [tree, archiveOnly]);
  const scoreHideMinutes = useAbout(anyHidden && post ? post.subreddit : "")?.scoreHideMinutes;

  const rows = useMemo(() => {
    const out: Row[] = [];
    const walk = (nodes: CommentNode[], depth: number) => {
      for (const node of nodes) {
        const isCollapsed = collapsed.has(node.id);
        out.push({
          type: "comment",
          node,
          depth,
          collapsed: isCollapsed,
          hidden: isCollapsed ? countDescendants(node) : 0,
        });
        if (isCollapsed) continue;
        walk(node.replies, depth + 1);
        if (node.moreReplies)
          out.push({ type: "more", parent: node, depth: depth + 1 });
      }
    };
    if (shownTree) walk(shownTree, 0);
    return out;
  }, [shownTree, collapsed]);

  rowsRef.current = rows;
  useLayoutEffect(() => {
    collapsedRef.current = collapsed;
    const before = pendingLayout.current;
    pendingLayout.current = null;
    if (before && listRef.current) animateLayout(listRef.current, before);
    const target = pendingScroll.current;
    pendingScroll.current = null;
    if (target) scrollToComment(target);
  }, [rows, collapsed]);

  const query = search.open ? search.query.trim() : "";
  const highlight = useMemo(
    () =>
      query.length >= 2 ? new RegExp(`(${escapeRegExp(query)})`, "gi") : null,
    [query],
  );
  // Search and jumps cover every loaded comment, under collapsed ones too.
  const loaded = useMemo(() => (shownTree ? allComments(shownTree) : []), [shownTree]);
  const matches = useMemo(() => {
    if (!highlight) return [];
    const test = new RegExp(escapeRegExp(query), "i");
    return loaded.flatMap(({ node }) =>
      test.test(decodeEntities(node.body)) ? [node.id] : [],
    );
  }, [loaded, highlight, query]);

  const targets = useMemo(() => {
    if (search.open && highlight) return matches;
    return loaded.flatMap(({ node, depth }) => {
      if (navMode === "op") return node.isSubmitter ? [node.id] : [];
      if (navMode === "me")
        return node.author.toLowerCase() === me ? [node.id] : [];
      return depth === 0 ? [node.id] : [];
    });
  }, [loaded, navMode, me, matches, search.open, highlight]);

  const unloaded = useMemo(() => (tree ? unloadedBranches(tree).length : 0), [tree]);
  const moreLeft = unloaded > 0 || (moreRoot && !archiveOnly);
  const treeRef = useRef(tree);
  treeRef.current = tree;
  const moreRootRef = useRef(moreRoot);
  moreRootRef.current = moreRoot && !archiveOnly;

  /**
   * Loads every comment Reddit held back, one request at a time: the next
   * top-level page while there is one, then each "more replies" branch. Each
   * branch is tried once, and the top level stops when a page adds nothing.
   */
  const loadAll = async () => {
    stopAll.current = false;
    const tried = new Set<string>();
    let done = 0;
    let rootTried = -1;
    setLoadingAll(done);
    while (!stopAll.current) {
      const current = treeRef.current ?? [];
      let ok = true;
      if (moreRootRef.current && rootTried !== current.length) {
        rootTried = current.length;
        await loadMoreRootRef.current();
      } else {
        const next = unloadedBranches(current, tried)[0];
        if (!next) break;
        tried.add(next.id);
        ok = (await loadRepliesRef.current?.(next)) ?? false;
      }
      if (!ok) break;
      setLoadingAll(++done);
      // Also lets the loaded comments render before the next pick.
      await new Promise((resolve) => setTimeout(resolve, LOAD_ALL_PAUSE_MS));
    }
    setLoadingAll(null);
  };

  /** Opens the collapsed comments above `id`, then scrolls to it. */
  const reveal = (id: string) => {
    const path = findPath(shownTree ?? [], id) ?? [];
    const closed = path.slice(0, -1).filter((node) => collapsed.has(node.id));
    if (!closed.length) {
      scrollToComment(id);
      return;
    }
    pendingScroll.current = id;
    captureLayout();
    setCollapsed((current) => {
      const next = new Set(current);
      for (const node of closed) next.delete(node.id);
      return next;
    });
  };

  useImperativeHandle<ActiveThread | null, ActiveThread | null>(chatThread, () => post && shownTree ? ({
    post, comments: shownTree,
    reveal: (id: string) => {
      if (inTree(shownTree, id)) reveal(id);
      else nav.openPost(post.id, id);
    },
  }) : null);

  const scrollToComment = useCallback((id: string) => {
    const scroller = scrollerRef.current;
    const el = scroller?.querySelector<HTMLElement>(`[data-cid="${id}"]`);
    if (!scroller || !el) return;
    const covered = coveredTop(scroller);
    const top =
      el.getBoundingClientRect().top -
      scroller.getBoundingClientRect().top +
      scroller.scrollTop -
      covered;
    const reduced = document.documentElement.dataset.motion === "reduced";
    scroller.scrollTo({ top, behavior: reduced ? "auto" : "smooth" });
    // Comments off screen use estimated heights (content-visibility), so the
    // target moves as they render. Once the scroll ends, re-measure and
    // correct until it holds (bounded, e.g. at the end of the thread).
    const offset = () =>
      el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - covered;
    const correct = (attempt: number) => {
      const delta = offset();
      if (Math.abs(delta) <= 2 || attempt >= 8) return;
      const before = scroller.scrollTop;
      scroller.scrollBy({ top: delta });
      if (scroller.scrollTop === before) return; // Cannot scroll any further.
      requestAnimationFrame(() => correct(attempt + 1));
    };
    window.setTimeout(() => correct(0), reduced ? 0 : 500);
    el.classList.remove("is-focus");
    void el.offsetWidth;
    el.classList.add("is-focus");
    window.setTimeout(() => el.classList.remove("is-focus"), 1200);
  }, []);

  // Opened from Inbox "Context" (or a profile comment): bring the comment
  // into view once it has rendered and the screen has slid in.
  useEffect(() => {
    if (!focus || focused.current || !tree) return;
    if (!inTree(tree, focus)) {
      // The whole thread loaded in place of the comment's own, without it.
      if (!thread) {
        focused.current = true;
        toast("That comment isn't among the comments loaded here");
      }
      return;
    }
    // Marked once it has scrolled: a new tree before then cancels the timer.
    const timer = window.setTimeout(() => {
      focused.current = true;
      scrollToComment(focus);
    }, 380);
    return () => window.clearTimeout(timer);
    // `thread` is read only when the tree arrives, which is what this follows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tree, focus, scrollToComment]);

  const jump = (direction: 1 | -1) => {
    const scroller = scrollerRef.current;
    if (!scroller || !targets.length) {
      toast(navEntry.none);
      return;
    }
    if (search.open && highlight) {
      const next = (matchIndex + direction + targets.length) % targets.length;
      setMatchIndex(next);
      const id = targets[next];
      if (id) reveal(id);
      return;
    }
    const base = scroller.getBoundingClientRect().top;
    const viewTop = scroller.scrollTop + coveredTop(scroller);
    const row = (id: string) => scroller.querySelector<HTMLElement>(`[data-cid="${id}"]`);
    // A comment under a collapsed one sits just after that comment's row.
    const offsets = targets.map((id) => {
      let el = row(id);
      let after = 0;
      if (!el) {
        const closed = findPath(shownTree ?? [], id)?.find((node) => collapsed.has(node.id));
        el = closed ? row(closed.id) : null;
        after = el?.offsetHeight ?? 0;
      }
      return el
        ? el.getBoundingClientRect().top - base + scroller.scrollTop + after
        : 0;
    });
    let index = -1;
    if (direction === 1) {
      index = offsets.findIndex((offset) => offset > viewTop + 6);
    } else {
      for (let i = offsets.length - 1; i >= 0; i--) {
        if ((offsets[i] ?? 0) < viewTop - 6) {
          index = i;
          break;
        }
      }
      if (index === -1) {
        scroller.scrollTo({ top: 0, behavior: "smooth" });
        return;
      }
    }
    const id = index >= 0 ? targets[index] : undefined;
    if (id) reveal(id);
    else toast(moreLeft ? "End of the loaded comments" : "End of comments");
  };

  // The composer's own preview URLs expire as soon as its sheet closes.
  const previews = useRef(new Map<Record<string, InlineMedia>, string[]>());
  useEffect(() => {
    for (const [media, urls] of previews.current) {
      if (loaded.some(({ node }) => node.media === media)) continue;
      urls.forEach((url) => URL.revokeObjectURL(url));
      previews.current.delete(media);
    }
  }, [loaded]);
  useEffect(() => () => {
    for (const urls of previews.current.values()) urls.forEach((url) => URL.revokeObjectURL(url));
    previews.current.clear();
  }, []);

  const previewUploads = (posted: CommentNode, text: string, files: ReadonlyMap<string, File>) => {
    if (site.name !== "Reddit" || posted.removed) return posted;
    const pending = [...files].filter(([id]) =>
      !posted.media?.[id] && (text.includes(`![img](${id})`) || text.includes(`![gif](${id})`)),
    );
    if (!pending.length) return posted;
    const media = { ...posted.media };
    const urls = pending.map(([id, file]) => {
      const url = URL.createObjectURL(file);
      media[id] = { url, width: 0, height: 0 };
      return url;
    });
    previews.current.set(media, urls);
    // Reddit may list the comment before its body or media_metadata. Only
    // replace this preview, never a newer edit, deletion or refreshed thread.
    const refresh = async () => {
      for (const delay of [1500, 3000]) {
        await new Promise((resolve) => setTimeout(resolve, delay));
        if (!fetchItemsById || !previews.current.has(media)) return;
        const [item] = await fetchItemsById([{ id: posted.id, postId }]).catch(() => []);
        if (item?.type !== "comment" || item.comment.id !== posted.id) continue;
        const fresh = item.comment;
        if (!pending.every(([id]) => fresh.media?.[id])) continue;
        setTree((current) => current && mapTree(current, posted.id, (node) =>
          node.media === media && node.body === text
            ? { ...node, body: fresh.body, media: fresh.media }
            : node,
        ));
        return;
      }
    };
    void refresh();
    return { ...posted, body: text, media };
  };

  const openReply = (parentId: string, author: string, quote: string) => {
    nav.openSheet((onClosed) => (
      <ReplySheet
        parentId={parentId}
        postId={postId}
        {...(post ? { community: post.subreddit } : {})}
        author={author}
        quote={quote}
        onClosed={onClosed}
        onPosted={(posted, text, files) => {
          // Not found in Reddit's answer or listings: show the thread afresh.
          if (!posted) {
            void load(sort, limit, true);
            return;
          }
          const comment = {
            ...previewUploads(posted, text, files),
            isSubmitter: Boolean(post && posted.author === post.author),
          };
          captureLayout();
          if (parentId.startsWith("t3_")) {
            setTree((current) => [comment, ...(current ?? [])]);
            requestAnimationFrame(() => scrollToComment(comment.id));
          } else {
            setTree((current) =>
              current
                ? mapTree(current, parentId, (node) => ({
                    ...node,
                    replies: [comment, ...node.replies],
                  }))
                : current,
            );
            setCollapsed((current) => {
              const next = new Set(current);
              next.delete(parentId);
              return next;
            });
            requestAnimationFrame(() => scrollToComment(comment.id));
          }
        }}
      />
    ));
  };

  // Swipe actions need the latest thread state but must stay stable so the
  // memoized rows do not all re-render.
  const swipeLatest = useRef({
    reply: (_node: CommentNode) => {},
    edit: (_node: CommentNode) => {},
  });
  swipeLatest.current = {
    reply: (node) =>
      openReply(
        node.id,
        node.author,
        decodeEntities(node.body).replace(/\s+/g, " ").slice(0, 220),
      ),
    edit: (node) =>
      nav.openSheet((onClosed) => (
        <ReplySheet
          parentId={node.parentId}
          postId={postId}
          {...(post ? { community: post.subreddit } : {})}
          author={node.author}
          quote=""
          editing={{ id: node.id, text: decodeEntities(node.body) }}
          onClosed={onClosed}
          onPosted={(updated, text, files) => {
            if (!updated) return void load(sort, limit, true);
            const { body, media } = previewUploads(updated, text, files);
            setTree((current) =>
              current && mapTree(current, node.id, (n) => ({ ...n, body, media, edited: true })),
            );
          }}
        />
      )),
  };
  const locked = Boolean(post?.locked || post?.archived);
  const commentSwipe = useMemo<CommentSwipe>(
    () => ({
      ...(locked ? {} : { reply: (node: CommentNode) => swipeLatest.current.reply(node) }),
      parent: (node) => scrollToComment(node.parentId),
      edit: (node) => swipeLatest.current.edit(node),
      moderate: (node) =>
        nav.openSheet((onClosed) => <ModActionsSheet id={node.id} onClosed={onClosed} />),
    }),
    [locked, scrollToComment, nav],
  );

  // Relay drops a deleted comment's row and leaves its replies in the list.
  // In the tree, a comment with replies stays as "[deleted]" to hold them.
  const removeComment = (node: CommentNode) => {
    if (node.replies.length || node.moreReplies) {
      setTree((current) =>
        current
          ? mapTree(current, node.id, (n) => ({ ...n, author: "[deleted]", body: "[deleted]" }))
          : current,
      );
      return;
    }
    const row = listRef.current?.querySelector<HTMLElement>(
      `[data-cid="${CSS.escape(node.id)}"]`,
    );
    void fadeOutRows(row ? [row] : []).then(() => {
      captureLayout();
      setTree((current) => (current ? dropFromTree(current, node.id) : current));
    });
  };

  const commentActions = useCallback(
    (node: CommentNode, translationMenu: TranslationMenu) => {
      const own =
        currentAccount()?.name.toLowerCase() === node.author.toLowerCase();
      const path = tree ? findPath(tree, node.id) : null;
      const root = path?.[0];
      const parent =
        path && path.length > 1 ? path[path.length - 2] : undefined;
      const snippet = decodeEntities(node.body)
        .replace(/\s+/g, " ")
        .slice(0, 220);
      const media = savableInBody(node.body, node.media, prefs.giphyGifs);
      const gifs = media.filter(isAnimated).length;
      const kinds =
        media.length === 1
          ? gifs
            ? "GIF"
            : "image"
          : !gifs
            ? "images"
            : gifs === media.length
              ? "GIFs"
              : "GIFs and images";
      const saved = media.length === 1 && isSaved(media[0]!);
      nav.openSheet((onClosed) => (
        <Sheet
          title={`${node.author} · ${node.scoreHidden ? "score hidden" : `${compact(node.score)} points`}`}
          onClosed={onClosed}
        >
          {(close) => {
            const run = (action: () => void) => () => {
              close();
              action();
            };
            return (
              <>
                {!node.locked && !post?.locked && !archiveOnly ? (
                  <SheetItem
                    icon="reply"
                    label="Reply"
                    onClick={run(() =>
                      openReply(node.id, node.author, snippet),
                    )}
                  />
                ) : null}
                {parent ? (
                  <SheetItem
                    icon="up"
                    label="Go to parent"
                    onClick={run(() => scrollToComment(parent.id))}
                  />
                ) : null}
                {root && root.id !== node.id ? (
                  <SheetItem
                    icon="collapse"
                    label="Collapse thread"
                    onClick={run(() => {
                      captureLayout();
                      setCollapsed((current) => new Set(current).add(root.id));
                      requestAnimationFrame(() => scrollToComment(root.id));
                    })}
                  />
                ) : null}
                {media.length ? (
                  <SheetItem
                    icon={saved ? "starFilled" : "star"}
                    label={
                      saved
                        ? `Remove ${kinds} from saved`
                        : `Save ${kinds} for replies`
                    }
                    onClick={run(() => {
                      if (media.length > 1) {
                        nav.openSheet((onClosed) => (
                          <SaveBodyMediaSheet items={media} onClosed={onClosed} />
                        ));
                        return;
                      }
                      const now = toggleSaved({ ...media[0]!, savedAt: Date.now() });
                      toast(now ? "Saved for replies" : "Removed from saved");
                    })}
                  />
                ) : null}
                {translationMenu(close)}
                <SheetItem
                  icon="copy"
                  label="Copy text"
                  onClick={run(
                    () =>
                      void copyText(
                        decodeEntities(node.body),
                        "Comment copied",
                      ),
                  )}
                />
                <SheetItem
                  icon="link"
                  label="Copy link"
                  onClick={run(
                    () =>
                      void copyText(redditUrl(node.permalink), "Link copied"),
                  )}
                />
                <SheetItem
                  icon="external"
                  label={`View on ${site.name}`}
                  onClick={run(() => openUrl(redditUrl(node.permalink)))}
                />
                {own && !archiveOnly ? (
                  <SheetItem
                    icon="trash"
                    label="Delete"
                    onClick={run(() =>
                      nav.openSheet((onClosed) => (
                        <DeleteSheet
                          id={node.id}
                          onDeleted={() => removeComment(node)}
                          onClosed={onClosed}
                        />
                      )),
                    )}
                  />
                ) : null}
              </>
            );
          }}
        </Sheet>
      ));
    },
    // openReply/scrollToComment/removeComment are stable enough for sheet lifetimes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tree, post, nav, archiveOnly, prefs.giphyGifs],
  );

  const openSortSheet = () =>
    nav.openSheet((onClosed) => (
      <Sheet title="Sort comments" onClosed={onClosed}>
        {(close) =>
          (archiveOnly ? ARCHIVE_SORTS : COMMENT_SORTS).map((option) => (
            <SheetItem
              key={option}
              icon={SORT_ICONS[option]}
              label={sortLabel[option]}
              selected={option === sort}
              onClick={() => {
                close();
                changeSort(option);
              }}
            />
          ))
        }
      </Sheet>
    ));

  const markdownActions = useMemo(
    () => ({
      onLink: nav.openLink,
      onImage: (url: string, media?: InlineMedia, save?: SavedMedia) =>
        nav.openMedia({
          items: [inlineViewerItem(url, media, save)],
          index: 0,
          sourceUrl: url,
        }),
      highlight,
      autoplayGifs: prefs.autoplayGifs,
      giphyGifs: prefs.giphyGifs,
      saveImages: true,
    }),
    [nav, highlight, prefs.autoplayGifs, prefs.giphyGifs],
  );

  const shown: PostDetail | null =
    post && postRemoved && restore.show && restore.post
      ? withArchivedPost(post, restore.post)
      : post;
  // A removed post's "[removed]" body gives way to the restore bar.
  const body = postRemoved && shown === post ? undefined : shown?.body;
  const excerpt = !bodyLoaded && shown?.media.kind === "self" ? shown.excerpt : undefined;
  const translation = useTranslation(body || excerpt || "", shown?.title);
  const editPost = post && post.media.kind === "self" && !post.crosspostParent &&
    bodyLoaded && !archiveOnly && !post.removed && shown === post && body !== undefined
    ? () => nav.openSheet((onClosed) => (
        <ReplySheet
          parentId={post.id}
          postId={post.id}
          author={post.author}
          community={post.subreddit}
          quote=""
          editing={{ id: post.id, text: decodeEntities(body) }}
          onClosed={onClosed}
          onPosted={(_, text) => setPost({ ...post, body: text, excerpt: text.slice(0, 280), edited: true })}
        />
      ))
    : undefined;
  const heading = <>
    {translation.result && <h1 className="post-title" dir="auto">{translation.result.title}</h1>}
    {translation.original && <h1 className="post-title translation-original">{shown?.title}</h1>}
  </>;
  const capturedAt = shown?.capturedAt;
  const captured = capturedAt ? (
    <p className="archive-captured">
      {shown?.waybackAt ? <span className="badge archive">WAYBACK</span> : null}
      {archiveOnly
        ? `Captured ${fullDate(capturedAt)} · score and counts as of then`
        : `Archived copy · captured ${fullDate(capturedAt)}`}
    </p>
  ) : null;

  const calendar = (retryArchive?: () => void) => (
    <>
      <div className="archive-backups">
        {retryArchive ? (
          <button type="button" className="btn is-text" onClick={retryArchive}>Retry archive</button>
        ) : null}
        <button
          type="button"
          className="btn is-text"
          onClick={() => openUrl(waybackUrl(postId, threadLink))}
        >
          <Icon name="external" /> Open Wayback calendar
        </button>
      </div>
      {waybackNote ? <p className="archive-note" role="status">{waybackNote}</p> : null}
    </>
  );

  /** The bar on a removed post, or above removed comments, that restores
   *  them from the archive when pressed, and reports what it found. */
  const restoreBar = () => {
    const removedCount = plural(removedIds.length, "comment");
    const lead = postRemoved
      ? `Removed by ${postRemoved === "reddit" ? "Reddit" : "the moderators"}${
          removedIds.length ? ` · ${removedCount} removed` : ""
        }`
      : `${removedCount} removed by the moderators`;
    const button = (label: string, onClick: () => void) => (
      <button type="button" className="btn is-text" onClick={onClick}>
        {label}
      </button>
    );
    const missingPost = Boolean(postRemoved && post && !restore.post && !restore.deleted.has(post.id));
    const missingIds = removedIds.filter((id) =>
      !restore.comments.has(id) && !restore.deleted.has(id) && restore.tried.has(id));
    const restoreButton = (label: string) =>
      button(label, () => void restoreRemoved(missingPost && !restore.postTried, untried));
    const retryMissing = () => void restoreRemoved(missingPost, missingIds);
    let icon: IconName = "shield";
    let message = lead;
    let failed = false;
    let actions: ReactNode = null;
    switch (restore.status) {
      case "idle":
        actions = restoreButton("Restore from archive");
        break;
      case "loading":
        message = `Looking in ${restore.source}…`;
        break;
      case "unreachable":
        icon = "info";
        message = "Couldn't reach all archives.";
        failed = true;
        actions = button("Retry archive", retryMissing);
        break;
      case "missing":
        icon = "info";
        message = `No archived copy of ${
          !postRemoved
            ? "these comments"
            : restore.tried.size
              ? "this post or its comments"
              : "this post"
        }.`;
        failed = true;
        if (untried.length) actions = restoreButton(`Restore ${untried.length} more`);
        break;
      case "done":
        if (!restore.show) {
          actions = button("Show archive copy", () => {
            captureLayout();
            setRestore((current) => ({ ...current, show: true }));
          });
          break;
        }
        icon = "archive";
        message = [
          restore.post || !restore.postTried
            ? "Restored from archive"
            : "No archived copy of the post",
          restore.tried.size
            ? `${[...restore.tried].filter((id) => restore.comments.has(id)).length} of ${plural(restore.tried.size, "comment")}`
            : "",
          !restore.pullPushCount ? "" : `${restore.pullPushCount} from PullPush`,
        ]
          .filter(Boolean)
          .join(" · ");
        actions = (
          <>
            {untried.length ? restoreButton(`Restore ${untried.length} more`) : null}
            {button("Show removed", () => {
              captureLayout();
              setRestore((current) => ({ ...current, show: false }));
            })}
          </>
        );
    }
    // The bar sticks to the top like the comments bar; the note scrolls away.
    return (
      <>
        <div className="archive-restore">
          <div className={`archive-bar${failed ? " is-error" : ""}`} role="status">
            {restore.status === "loading" ? (
              <span className="spinner" aria-hidden />
            ) : (
              <Icon name={icon} />
            )}
            <span className="grow">{message}</span>
            {actions}
          </div>
        </div>
        {restore.status === "idle" || restore.status === "loading" ? (
          <p className="archive-note">{ARCHIVE_NOTE}</p>
        ) : restore.show && waybackNote
          ? calendar(restore.status !== "unreachable" && (missingPost || missingIds.length) ? retryMissing : undefined)
          : null}
      </>
    );
  };

  /** In place of the comments when Reddit refuses the whole thread. */
  const refusedPanel = () => {
    const removedBy = post?.removed && post.removed !== "author" ? post.removed : undefined;
    const { status } = restore;
    const failed = status === "missing" || status === "unreachable";
    const message = failed
      ? new ArchiveError(status).message
      : removedBy
        ? `This post was removed by ${removedBy === "reddit" ? "Reddit" : "the moderators"}, and Reddit no longer shows the thread.`
        : /\((403|404)\)|unavailable/.test(error)
          ? "Reddit won't show this post. It may have been removed, or its community may be private or banned."
          : error;
    const loading = restore.status === "loading";
    return (
      <div className="comments-empty archive-refused">
        <Icon name={failed ? "info" : "shield"} />
        <p className={failed ? "is-error" : undefined}>{message}</p>
        <div className="archive-refused-actions">
          {restore.status === "missing" ? (
            <button
              type="button"
              className="btn is-tonal"
              onClick={() =>
                openUrl(
                  redditUrl(
                    post?.permalink ??
                      `https://www.reddit.com/comments/${postId.replace(/^t3_/, "")}/`,
                  ),
                )
              }
            >
              <Icon name="external" /> Open on Reddit
            </button>
          ) : (
            <button
              type="button"
              className="btn is-tonal"
              disabled={loading}
              onClick={() => void restoreThread()}
            >
              {loading ? (
                <>
                  <span className="spinner" aria-hidden /> Looking in {restore.source}…
                </>
              ) : (
                <>
                  <Icon name="archive" />
                  {restore.status === "unreachable" ? "Retry archive" : "Restore from archive"}
                </>
              )}
            </button>
          )}
          {loading ? null : (
            <button
              type="button"
              className="btn is-text"
              onClick={() => {
                setRestore(NO_RESTORE);
                retry();
              }}
            >
              <Icon name="refresh" /> Retry Reddit
            </button>
          )}
        </div>
        {failed
          ? waybackNote && calendar(status === "missing" ? restoreThread : undefined)
          : <p className="archive-note">{ARCHIVE_NOTE}</p>}
      </div>
    );
  };
  const commentCount = post?.comments ?? 0;
  const expandAll = () => {
    captureLayout();
    setCollapsed(new Set());
  };
  const collapseAll = () => {
    if (!tree) return;
    captureLayout();
    setCollapsed(
      new Set(
        tree
          .filter((node) => node.replies.length || node.moreReplies)
          .map((node) => node.id),
      ),
    );
  };

  return (
    <MarkdownContext.Provider value={markdownActions}>
      <header className="appbar is-static is-raised">
        <button
          type="button"
          className="icon-btn"
          data-ripple
          aria-label={inPane ? "Close post" : "Back"}
          onClick={nav.back}
        >
          <Icon name={inPane ? "close" : "back"} />
        </button>
        {search.open ? (
          <>
            <input
              className="appbar-search"
              autoFocus
              placeholder="Find in comments"
              value={search.query}
              aria-label="Find in comments"
              onChange={(event) => {
                setSearch({ open: true, query: event.target.value });
                setMatchIndex(-1);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") jump(event.shiftKey ? -1 : 1);
                if (event.key === "Escape")
                  setSearch({ open: false, query: "" });
              }}
            />
            {highlight ? (
              <span className="appbar-count">
                {matches.length
                  ? `${Math.max(0, matchIndex) + 1}/${matches.length}`
                  : "0"}
              </span>
            ) : null}
            <button
              type="button"
              className="icon-btn"
              data-ripple
              aria-label="Close search"
              onClick={() => setSearch({ open: false, query: "" })}
            >
              <Icon name="close" />
            </button>
          </>
        ) : (
          <>
            <div className="appbar-title">
              <span className="name">{site.communityLabel(post?.subreddit ?? "…")}</span>
              <span className="sub">
                {plural(commentCount, "comment")} · {sortLabel[sort]}
              </span>
            </div>
            {tree && !archiveOnly && !offlineMode ? (
              <button
                type="button"
                className={`icon-btn${status === "loading" ? " is-spinning" : ""}`}
                data-ripple
                aria-label="Refresh comments"
                title="Refresh comments"
                disabled={status === "loading" || status === "more" || loadingAll !== null || loadingIds.size > 0}
                onClick={retry}
              >
                <Icon name="refresh" />
              </button>
            ) : null}
            <button
              type="button"
              className="icon-btn"
              data-ripple
              aria-label="Find in comments"
              title="Find in comments"
              onClick={() => setSearch({ open: true, query: "" })}
            >
              <Icon name="search" />
            </button>
          </>
        )}
      </header>
      {tree && (loadingAll !== null || moreLeft) && ((search.open && highlight) || navMode !== "top") ? (
        <div className="load-all">
          <div className="archive-bar" role="status">
            {loadingAll !== null ? (
              <>
                <span className="spinner" aria-hidden />
                <span className="grow">
                  Loading comments · {plural(loadingAll, "load")} done
                  {unloaded ? `, ${unloaded} left` : ""}
                </span>
                <button type="button" className="btn is-text" onClick={() => (stopAll.current = true)}>
                  Stop
                </button>
              </>
            ) : (
              <>
                <Icon name="info" />
                <span className="grow">
                  {unloaded
                    ? `${plural(unloaded, "branch", "branches")} of replies not loaded`
                    : "More comments not loaded"}
                </span>
                <button type="button" className="btn is-text" onClick={() => void loadAll()}>
                  {search.open && highlight ? "Search all" : "Load all"}
                </button>
              </>
            )}
          </div>
        </div>
      ) : null}

      <div className="scroller post-page" ref={scrollerRef}>
        {archiveOnly ? (
          <div className="archive-banner" role="status">
            <Icon name="archive" />
            <span>
              {post?.waybackAt ? "Wayback snapshot · text only." : restore.source === "PullPush"
                ? `PullPush copy · up to ${PULLPUSH_LIMIT} comments.`
                : "Archived copy."}{" "}
              Reddit no longer shows this thread, so voting and replying are off.
            </span>
          </div>
        ) : null}
        {post && shown ? (
          <>
            {/* Like Relay's comments header (its feed row plus the post text),
                the post follows the Layout setting: full media for Cards, the
                feed's thumbnail row for Compact and List. */}
            {asRow(shown) ? (
              <section
                className="post-head post-head-row"
                data-layout={prefs.layout}
              >
                <div className="row-main">
                  <PostMeta post={shown} showSub showControversial />
                  {heading}
                  <PostFlags post={shown} />
                  {captured}
                </div>
                <Thumb post={shown} />
              </section>
            ) : (
              <section className="post-head">
                <PostMeta post={shown} showSub showControversial />
                {heading}
                <PostFlags post={shown} />
                {captured}
              </section>
            )}
            {shown.media.kind !== "self" && !asRow(shown) ? (
              <section className="post-head-media">
                <MediaFrame post={shown} variant="detail" />
              </section>
            ) : null}
            {body || excerpt ? (
              <section className="post-selftext">
                {translation.translated}
                {translation.original && (shown.waybackAt ? <div className="md wayback-text">{body}</div> : body ? <Markdown source={body} /> : (
                  <div className="md"><p style={{ color: "var(--text-2)" }}>{excerpt}</p></div>
                ))}
              </section>
            ) : null}
            {translation.controls && <section className="post-selftext">{translation.controls}</section>}
            {postRemoved ? restoreBar() : null}
            {/* Relay's row of circles under the post: score, comments, reply,
                share. View on Reddit lives in the post actions sheet. */}
            <div className="post-actions">
              {archiveOnly ? (
                <span className="post-action" title="Score when archived">
                  <span
                    className={`action-circle is-score${compact(post.score).length > 3 ? " is-long" : ""}`}
                  >
                    {compact(post.score)}
                  </span>
                  <span className="action-label">Score</span>
                </span>
              ) : (
                <VoteLinks
                  thingId={post.id}
                  permalink={post.permalink}
                  score={post.score}
                  scoreHidden={post.scoreHidden}
                  vote={post.vote}
                  kind="post"
                  variant="pill"
                />
              )}
              <span className="post-action">
                <span
                  className={`action-circle is-comments${compact(post.comments).length > 3 ? " is-long" : ""}`}
                >
                  {compact(post.comments)}
                </span>
                <span className="action-label">Comments</span>
              </span>
              {!post.locked && !post.archived && !archiveOnly && !isLemmyItem(post.id) ? (
                <button
                  type="button"
                  className="post-action"
                  aria-label="Reply to post"
                  onClick={() => openReply(post.id, shown.author, shown.title)}
                >
                  <span className="action-circle is-reply" data-ripple>
                    <Icon name="reply" />
                  </span>
                  <span className="action-label">Reply</span>
                </button>
              ) : null}
              <button
                type="button"
                className="post-action"
                aria-label="Share"
                onClick={() => void sharePost(post.id, post.permalink)}
              >
                <span className="action-circle is-share" data-ripple>
                  <Icon name="share" />
                </span>
                <span className="action-label">Share</span>
              </button>
            </div>
          </>
        ) : (
          <section className="post-head" aria-busy>
            <div className="skel" style={{ width: "40%", height: 12 }} />
            <div className="skel" style={{ width: "95%", height: 20 }} />
            <div className="skel" style={{ width: "60%", height: 20 }} />
          </section>
        )}

        <div className="comments" aria-live="polite" ref={listRef}>
          {status === "loading" && !tree
            ? Array.from({ length: 5 }, (_, index) => (
                <div className="comment-skeleton" key={index} aria-hidden>
                  <div className="skel" style={{ width: "30%", height: 11 }} />
                  <div className="skel" style={{ width: "94%", height: 13 }} />
                  <div className="skel" style={{ width: "76%", height: 13 }} />
                </div>
              ))
            : null}
          {thread && tree ? (
            <div className="context-bar" role="status">
              <Icon name="thread" />
              <span className="grow">Single comment thread</span>
              <button
                type="button"
                className="btn is-text"
                onClick={() => {
                  focused.current = false; // Find the comment again in the full thread.
                  setThread(null);
                  setStatus("loading");
                }}
              >
                View all comments
              </button>
            </div>
          ) : null}
          {!postRemoved && removedIds.length ? restoreBar() : null}
          {notice ? (
            <div className="feed-end" role="status">
              {notice}
            </div>
          ) : null}
          {status === "error" && !bodyLoaded && canRestore && post?.removed !== "author" ? (
            refusedPanel()
          ) : status === "error" ? (
            <div className="comments-empty">
              <p>{error}</p>
              <button type="button" className="btn is-tonal" onClick={retry}>
                <Icon name="refresh" /> Retry
              </button>
            </div>
          ) : null}
          {archiveOnly && (post?.waybackAt || waybackNote || restore.source === "PullPush") ? calendar() : null}
          {tree && !tree.length && !(archiveOnly && notice) ? (
            <div className="comments-empty">
              {archiveOnly
                ? "The archive has no comments for this post."
                : "No comments yet. Start the conversation."}
            </div>
          ) : null}
          {rows.map((row) =>
            row.type === "comment" ? (
              <CommentRow
                key={row.node.id}
                node={row.node}
                depth={row.depth}
                collapsed={row.collapsed}
                hiddenCount={row.hidden}
                focused={row.node.id === focus}
                onToggle={toggleComment}
                onActions={commentActions}
                swipe={commentSwipe}
                readOnly={archiveOnly}
                scoreHideMinutes={scoreHideMinutes}
              />
            ) : (
              <MoreRow
                key={`more-${row.parent.id}`}
                animKey={`more-${row.parent.id}`}
                depth={row.depth}
                label={
                  row.depth >= 8 ? "Continue this thread" : "Load more replies"
                }
                loading={loadingIds.has(row.parent.id)}
                onClick={() => void loadReplies(row.parent)}
              />
            ),
          )}
          {tree && moreRoot ? (
            <MoreRow
              root
              animKey="more-root"
              depth={0}
              label={archiveOnly ? "Load more from archive" : "Load more comments"}
              loading={status === "more"}
              onClick={() => void loadMoreRoot()}
            />
          ) : null}
          {autoLoad ? <div ref={autoMoreRef} aria-hidden="true" /> : null}
        </div>
      </div>

      <BottomBar
        original={false}
        actions={[
          {
            icon: "sort",
            label: sortLabel[sort] ?? "Sort",
            title: `Sort comments: ${sortLabel[sort] ?? sort}`,
            onClick: openSortSheet,
          },
          collapsed.size
            ? { icon: "collapse", label: "Expand all", onClick: expandAll }
            : {
                icon: "fold",
                label: "Collapse all",
                disabled: !(tree && tree.length > 1),
                onClick: collapseAll,
              },
          ...(tree && tree.length
            ? [
                <div
                  key="comment-nav"
                  className={`comment-nav${navMode === "me" && !(search.open && highlight) ? " is-self" : ""}`}
                  role="toolbar"
                  aria-label="Comment navigation"
                >
                  <button
                    type="button"
                    className="icon-btn"
                    data-ripple
                    aria-label="Previous"
                    onClick={() => jump(-1)}
                  >
                    <Icon name="chevronUp" />
                  </button>
                  {search.open && highlight ? (
                    <span className="mode">
                      <Icon name="search" /> Match
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="mode"
                      data-ripple
                      aria-label={`Navigation mode: ${navEntry.description}. Tap to switch`}
                      onClick={() => {
                        const next: NavMode =
                          navMode === "top" ? "op" : navMode === "op" && me ? "me" : "top";
                        setNavMode(next);
                        toast(
                          `Jumping between ${next === "top" ? "threads" : NAV_MODES.find((entry) => entry.mode === next)!.description}`,
                        );
                      }}
                    >
                      <Icon name={navEntry.icon} />
                      {navEntry.label}
                    </button>
                  )}
                  <button
                    type="button"
                    className="icon-btn"
                    data-ripple
                    aria-label="Next"
                    onClick={() => jump(1)}
                  >
                    <Icon name="chevronDown" />
                  </button>
                </div>,
              ]
            : []),
          {
            icon: "more",
            label: "More",
            title: "Post actions",
            disabled: !post,
            onClick: () => post && openPostActions(nav, post, undefined, nav.back, translation.menu, editPost),
          },
        ]}
      />
    </MarkdownContext.Provider>
  );
};

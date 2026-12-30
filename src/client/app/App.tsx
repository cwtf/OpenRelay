import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import type {
  FeedSort,
  InitResponse,
  PostSummary,
  Timeframe,
} from "../../shared/api";
import { readerHost } from "../../hosts/reader";
import { Drawer } from "../components/Drawer";
import { Icon } from "../components/Icon";
import { SaveProgressBar } from "../components/SaveFeedSheet";
import { MediaViewer } from "../components/MediaViewer";
import { SettingsSheet } from "../components/SettingsSheet";
import { fetchInit, entryRoute, site } from "../lib/api";
import { useSwipeBack } from "../lib/gestures";
import { resolveLink } from "../lib/links";
import { openUrl, toast } from "../lib/platform";
import {
  isLemmyItem,
  isLemmyName,
  lemmyActorUrl,
  lemmyItemUrl,
  resolveInstanceLink,
} from "../lib/hybrid";
import { paneLayout, setSelectedPost, useWindowSize } from "../lib/panes";
import { installHideBars } from "../lib/hideBars";
import { installRipple } from "../lib/ripple";
import { recentCommunities } from "../lib/site";
import { ensureAccount, useAccount } from "../lib/account";
import { syncMutesOnOpen } from "../lib/muted";
import { ensureSubscriptions } from "../lib/subscriptions";
import { FOR_YOU } from "../lib/recommendations";
import { preferences } from "../lib/personalFeed";
import { offlineMode } from "../lib/offline";
import { loadOfflineIndex } from "../lib/offlineStore";
import { FeedScreen } from "../screens/FeedScreen";
import { PostScreen } from "../screens/PostScreen";
import { AIChat } from "../components/AIChat";
import type { ChatPageRef } from "../lib/chatPage";
import type { ActiveThread } from "../lib/ai";
import { SearchScreen } from "../screens/SearchScreen";
import { OfflineScreen } from "../screens/OfflineScreen";
import { SavedMediaScreen } from "../screens/SavedMediaScreen";
import { SavedTextScreen } from "../screens/SavedTextScreen";
import { MutedScreen, MutedTextScreen } from "../screens/MutedScreen";
import { SyncGitHubScreen, SyncScreen } from "../screens/SyncScreen";
import { syncOnOpen } from "../lib/cloudSync";
import {
  ComposeScreen,
  FriendsScreen,
  InboxScreen,
  InboxSearchScreen,
  ModeratorScreen,
  ProfileScreen,
  ProfileSearchScreen,
  SubmitScreen,
} from "../screens/AccountScreens";
import {
  NavContext,
  PaneContext,
  useNav,
  type Nav,
  type Pane,
  type Session,
  type SheetRenderer,
  type ViewerSpec,
} from "./nav";
import { PrefsProvider, usePrefs } from "./prefs";

/**
 * The hybrid feed's Lemmy posts, communities and users open over it like
 * Reddit's, read from their instance, as long as one is listed to read them
 * from. `true` when the item can't open (and says so).
 */
const unlisted = (lemmy: boolean, url: () => string | null): boolean => {
  if (!lemmy || url()) return false;
  toast("Add its Lemmy instance to open it");
  return true;
};

type Route =
  | {
      kind: "post";
      id: string;
      seed?: PostSummary | undefined;
      focus?: string | undefined;
    }
  | { kind: "community"; sub: string }
  | { kind: "search"; sub: string }
  | { kind: "profile"; user: string }
  | { kind: "profile-search"; user: string }
  | { kind: "inbox" }
  | { kind: "inbox-search" }
  | { kind: "moderator" }
  | { kind: "friends" }
  | { kind: "offline" }
  | { kind: "saved-media" }
  | { kind: "saved-media-text" }
  | { kind: "muted" }
  | { kind: "muted-text" }
  | { kind: "sync" }
  | { kind: "sync-github" }
  | { kind: "submit"; sub?: string | undefined; post?: "self" | "link" | undefined }
  | { kind: "compose"; to?: string | undefined; subject?: string | undefined };
type Entry = {
  key: string;
  route: Route;
  phase: "entering" | "idle" | "exiting";
};

let keySeed = 0;
const nextKey = () => `s${++keySeed}`;
/** Keys count up, so they order screens by when they were opened. */
const seq = (entry: Entry) => Number(entry.key.slice(1));
const bySeq = (a: Entry, b: Entry) => seq(a) - seq(b);

/**
 * Relay's listing fragments (profile, inbox, moderator, search) replace the
 * feed in the dual-pane layout's left pane, so posts opened from them show
 * beside them. Compose screens are activities in Relay and stay full screen.
 */
const LIST_ROUTES = new Set<Route["kind"]>([
  "community",
  "search",
  "profile",
  "profile-search",
  "inbox",
  "inbox-search",
  "moderator",
  "friends",
  "offline",
]);
const isListRoute = (route: Route) => LIST_ROUTES.has(route.kind);

/** The community shown by the top-most open community screen, if any. */
const topCommunity = (entries: Entry[]): string | null => {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!;
    if (entry.phase !== "exiting" && entry.route.kind === "community")
      return entry.route.sub;
  }
  return null;
};

/**
 * A community opened over another screen: a feed with its own sort, whose
 * back arrow returns to the screen it was opened from.
 */
const CommunityScreen = ({ sub, chatPage }: { sub: string; chatPage?: ChatPageRef }) => {
  const { session } = useNav();
  const [sort, setSort] = useState<FeedSort>(session.defaultSort);
  const [timeframe, setTimeframe] = useState<Timeframe>(entryRoute.timeframe);
  return (
    <FeedScreen
      chatPage={chatPage}
      sub={sub}
      sort={sort}
      timeframe={timeframe}
      stacked
      onSort={(nextSort, nextTime) => {
        setSort(nextSort);
        setTimeframe(nextTime);
      }}
    />
  );
};

/** The page URL's post or search, opened over the feed once at start. */
const initialStack = (): Entry[] => {
  if (offlineMode) return [];
  if (entryRoute.postId)
    return [
      {
        key: nextKey(),
        route: { kind: "post", id: entryRoute.postId, focus: entryRoute.commentId },
        phase: "idle",
      },
    ];
  if (entryRoute.query !== undefined)
    return [
      {
        key: nextKey(),
        route: { kind: "search", sub: entryRoute.sub },
        phase: "idle",
      },
    ];
  return [];
};

// ------------------------------------------------------------------ screen frame

type FrameProps = {
  entry: Entry;
  /** Full screen, or one side of the dual-pane layout. */
  pane: Pane;
  covered: boolean;
  top: boolean;
  onEntered: (key: string) => void;
  onExited: (key: string) => void;
  onSwiped: (key: string) => void;
  /** Closes this screen, whichever pane it is in. */
  onClose: (key: string) => void;
  children: ReactNode;
};

const ScreenFrame = ({
  entry,
  pane,
  covered,
  top,
  onEntered,
  onExited,
  onSwiped,
  onClose,
  children,
}: FrameProps) => {
  const ref = useRef<HTMLDivElement | null>(null);
  const nav = useNav();
  // A screen's back arrow closes that screen: with both panes open, the one
  // opened last is not necessarily the one being tapped.
  const frameNav = useMemo<Nav>(
    () => ({ ...nav, back: () => onClose(entry.key) }),
    [nav, onClose, entry.key],
  );

  useSwipeBack(ref, {
    enabled: top && pane === "screen" && entry.phase === "idle",
    onCommit: () => onSwiped(entry.key),
  });

  useEffect(() => {
    if (entry.phase === "idle") return;
    // Safety net if animationend is skipped (hidden document, reduced motion).
    const timer = window.setTimeout(
      () =>
        entry.phase === "exiting" ? onExited(entry.key) : onEntered(entry.key),
      800,
    );
    return () => window.clearTimeout(timer);
  }, [entry.phase, entry.key, onEntered, onExited]);

  const className = [
    "screen",
    pane === "screen" ? "screen-shadow" : `is-${pane}`,
    entry.phase === "entering" ? "is-entering" : "",
    entry.phase === "exiting" ? "is-exiting" : "",
    covered ? "is-covered" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      ref={ref}
      className={className}
      aria-hidden={covered || undefined}
      onAnimationEnd={(event) => {
        if (event.target !== event.currentTarget) return;
        if (entry.phase === "exiting") onExited(entry.key);
        else if (entry.phase === "entering") onEntered(entry.key);
      }}
    >
      <NavContext.Provider value={frameNav}>
        <PaneContext.Provider value={pane}>{children}</PaneContext.Provider>
      </NavContext.Provider>
    </div>
  );
};

// ------------------------------------------------------------------ reader

const Reader = ({ init }: { init: InitResponse }) => {
  const { prefs } = usePrefs();
  const windowSize = useWindowSize();
  const panes = paneLayout(windowSize.width, windowSize.height, {
    portrait: prefs.paneModePortrait,
    landscape: prefs.paneModeLandscape,
  });
  const session = useMemo<Session>(
    () => ({
      home: init.subreddit,
      username: init.username,
      loggedIn: init.loggedIn,
      featured: init.featured,
      defaultSort: init.defaultSort,
    }),
    [init],
  );
  /** The base feed's community; links open others as screens over it. */
  const accountName = useAccount()?.name;
  const [base, setBase] = useState(() =>
    !offlineMode && init.subreddit === "Home" && !entryRoute.postId && entryRoute.query === undefined &&
    preferences(accountName ?? "").startup ? FOR_YOU : init.subreddit);
  const [sort, setSort] = useState<FeedSort>(init.defaultSort);
  const [timeframe, setTimeframe] = useState<Timeframe>(entryRoute.timeframe);
  const [stack, setStack] = useState<Entry[]>(initialStack);
  /** The post in the right-hand pane while the layout is dual pane. */
  const [detail, setDetail] = useState<Entry | null>(null);
  const [sheet, setSheet] = useState<{
    key: number;
    render: SheetRenderer;
  } | null>(null);
  const [viewer, setViewer] = useState<ViewerSpec | null>(null);
  const [drawer, setDrawer] = useState(false);
  /** Which pane fills the reader, or null for split view. */
  const [expanded, setExpanded] = useState<"list" | "detail" | null>(null);
  const [localToast, setLocalToast] = useState<{
    id: number;
    text: string;
  } | null>(null);

  const stackRef = useRef(stack);
  const detailRef = useRef(detail);
  const dualRef = useRef(panes.dual);
  const [chatOpen, setChatOpen] = useState(false);
  const [personalizeRequest, setPersonalizeRequest] = useState(0);
  const chatThread = useRef<ActiveThread | null>(null);
  const chatPage = useRef<ChatPageRef["current"]>(null);
  const overlayRef = useRef({ sheet, viewer, drawer, expanded, chatOpen });
  useLayoutEffect(() => {
    stackRef.current = stack;
    detailRef.current = detail;
    dualRef.current = panes.dual;
    overlayRef.current = { sheet, viewer, drawer, expanded, chatOpen };
  });
  const pushedStates = useRef(0);
  const pendingBack = useRef<number | null>(null);
  const ignorePops = useRef(0);

  useEffect(() => installRipple(), []);
  useEffect(() => installHideBars(), []);

  // Load the viewer's subscribed communities in the background for the drawer.
  useEffect(() => {
    void loadOfflineIndex().catch(() => undefined);
    if (offlineMode) return;
    ensureAccount();
    ensureSubscriptions();
  }, []);

  useEffect(() => {
    const onToast = (event: Event) => {
      const text = (event as CustomEvent<string>).detail;
      setLocalToast({ id: Date.now(), text });
    };
    window.addEventListener("openrelay:toast", onToast);
    return () => window.removeEventListener("openrelay:toast", onToast);
  }, []);

  useEffect(() => {
    if (!localToast) return;
    const timer = window.setTimeout(() => setLocalToast(null), 2400);
    return () => window.clearTimeout(timer);
  }, [localToast]);

  // -- stack primitives

  const pushState = () => {
    try {
      window.history.pushState({ openrelay: true }, "");
      pushedStates.current++;
    } catch {
      // History may be unavailable in some embeds; in-app back still works.
    }
  };

  const push = useCallback((route: Route) => {
    // A left-hand page needs the listing side back.
    if (isListRoute(route)) setExpanded(null);
    setStack((current) => [
      ...current,
      { key: nextKey(), route, phase: "entering" },
    ]);
    pushState();
  }, []);

  const popScreen = useCallback(() => {
    // Back closes whichever was opened last: the right-hand pane, or the top
    // page (full screen, or in the left-hand pane).
    const shown = detailRef.current;
    const live = stackRef.current.filter((entry) => entry.phase !== "exiting");
    const top = live[live.length - 1];
    if (shown && (!top || seq(shown) > seq(top))) {
      detailRef.current = null;
      setDetail(null);
      return;
    }
    setStack((current) => {
      const index = current.map((entry) => entry.phase).lastIndexOf("idle");
      const alt =
        index === -1
          ? current.map((entry) => entry.phase).lastIndexOf("entering")
          : index;
      if (alt === -1) return current;
      return current.map((entry, i) =>
        i === alt ? { ...entry, phase: "exiting" } : entry,
      );
    });
  }, []);

  /** Close the top-most thing: viewer, sheet, drawer, full screen, then screens. */
  const dismissTop = useCallback((): boolean => {
    const overlays = overlayRef.current;
    if (overlays.viewer) {
      setViewer(null);
      return true;
    }
    if (overlays.sheet) {
      setSheet(null);
      return true;
    }
    if (overlays.drawer) {
      setDrawer(false);
      return true;
    }
    if (overlays.chatOpen) {
      setChatOpen(false);
      return true;
    }
    if (overlays.expanded) {
      setExpanded(null);
      return true;
    }
    if (
      detailRef.current ||
      stackRef.current.some((entry) => entry.phase !== "exiting")
    ) {
      popScreen();
      return true;
    }
    return false;
  }, [popScreen]);

  useEffect(() => {
    const onPop = () => {
      if (ignorePops.current > 0) {
        ignorePops.current--;
        return;
      }
      pushedStates.current = Math.max(0, pushedStates.current - 1);
      if (pendingBack.current !== null) {
        window.clearTimeout(pendingBack.current);
        pendingBack.current = null;
        popScreen();
        return;
      }
      // Hardware / browser back: close overlays (and leave full screen) first,
      // keeping history in sync.
      const overlays = overlayRef.current;
      if (
        overlays.viewer ||
        overlays.sheet ||
        overlays.drawer ||
        overlays.chatOpen ||
        overlays.expanded
      ) {
        dismissTop();
        pushState();
        return;
      }
      popScreen();
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [dismissTop, popScreen]);

  // The host's back gesture (Android) acts like the browser's back button,
  // and is left to the host once there's nothing left to close.
  useEffect(() => {
    readerHost().onBack?.(() => {
      const overlays = overlayRef.current;
      const open =
        overlays.viewer ||
        overlays.sheet ||
        overlays.drawer ||
        overlays.chatOpen ||
        overlays.expanded ||
        detailRef.current ||
        stackRef.current.some((entry) => entry.phase !== "exiting");
      if (!open) return false;
      if (pushedStates.current > 0) window.history.back();
      else dismissTop();
      return true;
    });
  }, [dismissTop]);

  const back = useCallback(() => {
    if (pushedStates.current > 0) {
      try {
        pendingBack.current = window.setTimeout(() => {
          // popstate never arrived; fall back to an in-app pop.
          pendingBack.current = null;
          pushedStates.current = Math.max(0, pushedStates.current - 1);
          popScreen();
        }, 350);
        window.history.back();
        return;
      } catch {
        // fall through
      }
    }
    popScreen();
  }, [popScreen]);

  const onEntered = useCallback((key: string) => {
    setStack((current) =>
      current.map((entry) =>
        entry.key === key && entry.phase === "entering"
          ? { ...entry, phase: "idle" }
          : entry,
      ),
    );
  }, []);

  const onExited = useCallback((key: string) => {
    setStack((current) => current.filter((entry) => entry.key !== key));
  }, []);

  /** Drop the history entry of a screen closed without going back. */
  const consumeHistory = useCallback(() => {
    if (pushedStates.current <= 0) return;
    ignorePops.current++;
    pushedStates.current--;
    try {
      window.history.back();
    } catch {
      ignorePops.current--;
    }
  }, []);

  const onSwiped = useCallback(
    (key: string) => {
      setStack((entries) => entries.filter((entry) => entry.key !== key));
      consumeHistory();
    },
    [consumeHistory],
  );

  const closeScreen = useCallback(
    (key: string) => {
      if (detailRef.current?.key === key) {
        detailRef.current = null;
        setDetail(null);
      } else if (
        stackRef.current.some(
          (entry) => entry.key === key && entry.phase !== "exiting",
        )
      ) {
        setStack((entries) =>
          entries.map((entry) =>
            entry.key === key ? { ...entry, phase: "exiting" } : entry,
          ),
        );
      } else return;
      consumeHistory();
    },
    [consumeHistory],
  );

  // -- navigation API

  const openCommunity = useCallback(
    (name: string) => {
      if (unlisted(isLemmyName(name), () => lemmyActorUrl("c", name)))
        return;
      if (offlineMode) {
        toast("Communities need a connection");
        return;
      }
      // Opens over the current screen, so back returns to it (a post, a
      // profile, or the feed it was opened from). Nothing to do when that
      // community is already the page on top.
      const live = stackRef.current.filter((entry) => entry.phase !== "exiting");
      const top = live[live.length - 1];
      const shown = top
        ? top.route.kind === "community"
          ? top.route.sub
          : null
        : base;
      if (shown?.toLowerCase() === name.toLowerCase()) {
        setExpanded(null);
        return;
      }
      // Reddit's recent communities are Reddit's own.
      if (name !== FOR_YOU && !isLemmyName(name) && name.toLowerCase() !== init.subreddit.toLowerCase())
        recentCommunities.add(name);
      push({ kind: "community", sub: name });
    },
    [base, init.subreddit, push],
  );

  const switchCommunity = useCallback(
    (name: string) => {
      const live = stackRef.current.filter((entry) => entry.phase !== "exiting");
      const top = live[live.length - 1];
      if (
        (top && top.route.kind !== "community") ||
        isLemmyName(name) ||
        offlineMode
      ) {
        openCommunity(name);
        return;
      }
      // The feed on top shows the other community in place, as Relay's
      // title sheet does; back still leads where it did before.
      setExpanded(null);
      if (name !== FOR_YOU && name.toLowerCase() !== init.subreddit.toLowerCase())
        recentCommunities.add(name);
      if (!top) {
        setBase(name);
        return;
      }
      setStack((entries) =>
        entries.map((entry) =>
          entry.key === top.key ? { ...entry, route: { kind: "community", sub: name } } : entry,
        ),
      );
    },
    [init.subreddit, openCommunity],
  );

  const openPost = useCallback(
    (post: PostSummary | string, focus?: string) => {
      const id = typeof post === "string" ? post : post.id;
      if (unlisted(isLemmyItem(id), () => lemmyItemUrl(id))) return;
      const route: Route =
        typeof post === "string"
          ? {
              kind: "post",
              id: post.startsWith("t3_") ? post : `t3_${post}`,
              focus,
            }
          : { kind: "post", id: post.id, seed: post, focus };
      // Pages in the left-hand pane leave the right-hand one free for posts.
      const fullScreen = stackRef.current.some(
        (entry) => entry.phase !== "exiting" && !isListRoute(entry.route),
      );
      if (!dualRef.current || fullScreen) {
        push(route);
        return;
      }
      // Reveal the post even when reselecting the current one.
      setExpanded((pane) => (pane === "list" ? null : pane));
      // Dual pane: the post replaces whatever the right-hand pane shows. Only
      // the first one adds a history entry, so back closes the pane.
      const shown = detailRef.current;
      if (shown?.route.kind === "post" && shown.route.id === route.id && !focus)
        return;
      if (!shown) pushState();
      const entry: Entry = { key: nextKey(), route, phase: "idle" };
      detailRef.current = entry;
      setDetail(entry);
    },
    [push],
  );

  // Moving between single and dual pane keeps the open post: it becomes the
  // right-hand pane, or a full-screen page in the order it was opened, under
  // the same key. Profiles, the inbox and search move to the left-hand pane.
  useLayoutEffect(() => {
    if (panes.dual) {
      if (detailRef.current) return;
      const first = stackRef.current.find(
        (entry) => entry.phase !== "exiting" && !isListRoute(entry.route),
      );
      if (first?.route.kind !== "post") return;
      const entry: Entry = { ...first, phase: "idle" };
      detailRef.current = entry;
      setDetail(entry);
      setStack((entries) => entries.filter((other) => other.key !== first.key));
    } else {
      const shown = detailRef.current;
      if (!shown) return;
      detailRef.current = null;
      setDetail(null);
      setStack((entries) => [...entries, shown].sort(bySeq));
    }
  }, [panes.dual]);

  useEffect(() => {
    const post = panes.dual && detail?.route.kind === "post" ? detail.route : null;
    setSelectedPost(post?.id ?? null, post?.focus ?? null);
  }, [panes.dual, detail]);

  // Both expansion directions require an open split view.
  const hasDetail = detail !== null;
  useEffect(() => {
    if (!hasDetail || !panes.dual) setExpanded(null);
  }, [hasDetail, panes.dual]);

  const openLink = useCallback(
    (href: string) => {
      const target =
        resolveInstanceLink(href) ??
        (site.resolveLink ? site.resolveLink(href) : resolveLink(href));
      if (!target) return;
      if (target.kind === "post") openPost(target.id, target.comment);
      else if (target.kind === "sub") openCommunity(target.name);
      else openUrl(target.url);
    },
    [openPost, openCommunity],
  );

  const openSheet = useCallback((render: SheetRenderer) => {
    setSheet({ key: Date.now() + Math.random(), render });
  }, []);

  // The community on show: the top-most community screen's, else the feed's.
  const current = topCommunity(stack) ?? base;

  const nav = useMemo<Nav>(
    () => ({
      session,
      current,
      openPost,
      openCommunity,
      switchCommunity,
      personalize: () => { setPersonalizeRequest(n => n + 1); setChatOpen(true); },
      openSearch: () => push({ kind: "search", sub: current === FOR_YOU ? "Home" : current }),
      back,
      openLink,
      openProfile: (user) => {
        if (!unlisted(isLemmyName(user), () => lemmyActorUrl("u", user)))
          push({ kind: "profile", user });
      },
      openProfileSearch: (user) => push({ kind: "profile-search", user }),
      openInbox: () => push({ kind: "inbox" }),
      openInboxSearch: () => push({ kind: "inbox-search" }),
      openModerator: () => push({ kind: "moderator" }),
      openFriends: () => push({ kind: "friends" }),
      openOffline: () => push({ kind: "offline" }),
      openSavedMedia: () => push({ kind: "saved-media" }),
      openSavedMediaText: () => push({ kind: "saved-media-text" }),
      openMuted: () => push({ kind: "muted" }),
      openMutedText: () => push({ kind: "muted-text" }),
      openSync: () => push({ kind: "sync" }),
      openSyncGitHub: () => push({ kind: "sync-github" }),
      openSubmit: (sub, post) => push({ kind: "submit", sub, post }),
      openCompose: (draft) => push({ kind: "compose", ...draft }),
      openMedia: (spec) => setViewer(spec),
      openSheet,
      openDrawer: () => setDrawer(true),
      openSettings: () =>
        openSheet((onClosed) => (
          <SettingsSheet onClosed={onClosed} />
        )),
    }),
    [
      session,
      current,
      openPost,
      openCommunity,
      switchCommunity,
      push,
      back,
      openLink,
      openSheet,
    ],
  );

  // Muted communities follow the account's Reddit list: synced once per account per open.
  useEffect(() => {
    if (!offlineMode) syncMutesOnOpen();
  }, [accountName]);

  // Settings' "Sync when OpenRelay opens": once, quietly unless something changed.
  useEffect(() => {
    if (offlineMode) return;
    void syncOnOpen()
      .then((outcome) => {
        if (outcome?.kind === "done" && outcome.changes) toast(`Synced · ${outcome.summary}`);
      })
      .catch(() => undefined);
  }, []);

  // Give a deep-linked first screen a history entry so back returns to the feed.
  useEffect(() => {
    if (stackRef.current.length || detailRef.current) pushState();
  }, []);

  const paneOf = (entry: Entry): Pane =>
    entry === detail
      ? "detail"
      : panes.dual && isListRoute(entry.route)
        ? "list"
        : "screen";
  const live = stack.filter((entry) => entry.phase !== "exiting");
  const feedCovered = live.length > 0;
  const bothCovered = live.some((entry) => paneOf(entry) === "screen");
  const listHidden = panes.dual && !!detail && expanded === "detail";
  const detailHidden = panes.dual && !!detail && expanded === "list";
  // The right-hand pane renders in the same keyed list as the full-screen
  // pages, in the order they were opened, so moving a post between them keeps
  // it mounted and in place.
  const frames = detail ? [detail, ...stack].sort(bySeq) : stack;
  const activeScreen = bothCovered || detailHidden ? live.at(-1) : detail ?? live.at(-1);
  const postId = activeScreen?.route.kind === "post" ? activeScreen.route.id : undefined;

  return (
    <NavContext.Provider value={nav}>
      <div
        className={[
          "app",
          panes.dual ? "is-dual" : "",
          panes.dual && panes.wide ? "is-wide" : "",
          listHidden ? "is-expanded" : "",
          detailHidden ? "is-list-expanded" : "",
        ]
          .filter(Boolean)
          .join(" ")}
      >
        <div
          className={`screen is-feed${feedCovered || listHidden ? " is-covered" : ""}`}
          aria-hidden={feedCovered || listHidden || undefined}
        >
          {offlineMode ? (
            <OfflineScreen base />
          ) : (
            <FeedScreen
              chatPage={!activeScreen ? chatPage : undefined}
              sub={base}
              sort={sort}
              timeframe={timeframe}
              onSort={(nextSort, nextTime) => {
                setSort(nextSort);
                setTimeframe(nextTime);
              }}
            />
          )}
        </div>
        {panes.dual && !detail ? (
          <div
            className={`pane-empty${bothCovered ? " is-covered" : ""}`}
            aria-hidden={bothCovered || undefined}
          >
            <Icon name="comment" size={40} />
            <span>Select a post to read it here</span>
          </div>
        ) : null}
        {frames.map((entry, index) => {
          const pane = paneOf(entry);
          // Full-screen pages cover both panes; a pane covers only its side.
          const covered =
            (listHidden && pane === "list") ||
            (detailHidden && pane === "detail") ||
            frames.slice(index + 1).some((other) => {
              if (other.phase === "exiting") return false;
              const over = paneOf(other);
              return over === "screen" || over === pane;
            });
          const isTop = !covered && entry.phase !== "exiting";
          return (
            <ScreenFrame
              key={entry.key}
              entry={entry}
              pane={pane}
              covered={covered}
              top={isTop}
              onEntered={onEntered}
              onExited={onExited}
              onSwiped={onSwiped}
              onClose={closeScreen}
            >
              {entry.route.kind === "post" ? (
                <PostScreen
                  chatThread={entry === activeScreen ? chatThread : undefined}
                  postId={entry.route.id}
                  seed={entry.route.seed}
                  focus={entry.route.focus}
                />
              ) : entry.route.kind === "community" ? (
                <CommunityScreen sub={entry.route.sub} chatPage={entry === activeScreen ? chatPage : undefined} />
              ) : entry.route.kind === "search" ? (
                <SearchScreen sub={entry.route.sub} chatPage={entry === activeScreen ? chatPage : undefined} />
              ) : entry.route.kind === "profile" ? (
                <ProfileScreen user={entry.route.user} chatPage={entry === activeScreen ? chatPage : undefined} />
              ) : entry.route.kind === "profile-search" ? (
                <ProfileSearchScreen user={entry.route.user} />
              ) : entry.route.kind === "inbox" ? (
                <InboxScreen />
              ) : entry.route.kind === "inbox-search" ? (
                <InboxSearchScreen />
              ) : entry.route.kind === "moderator" ? (
                <ModeratorScreen />
              ) : entry.route.kind === "friends" ? (
                <FriendsScreen />
              ) : entry.route.kind === "offline" ? (
                <OfflineScreen />
              ) : entry.route.kind === "saved-media" ? (
                <SavedMediaScreen />
              ) : entry.route.kind === "saved-media-text" ? (
                <SavedTextScreen />
              ) : entry.route.kind === "muted" ? (
                <MutedScreen />
              ) : entry.route.kind === "muted-text" ? (
                <MutedTextScreen />
              ) : entry.route.kind === "sync" ? (
                <SyncScreen />
              ) : entry.route.kind === "sync-github" ? (
                <SyncGitHubScreen />
              ) : entry.route.kind === "submit" ? (
                <SubmitScreen sub={entry.route.sub} kind={entry.route.post} />
              ) : (
                <ComposeScreen to={entry.route.to} subject={entry.route.subject} />
              )}
            </ScreenFrame>
          );
        })}
        {panes.dual && detail && !bothCovered ? (
          <div className="pane-handles">
            {(["detail", "list"] as const).map((pane) => {
              if (expanded === pane) return null;
              const label = expanded
                ? "Exit full screen"
                : pane === "detail" ? "Expand post" : "Expand listing";
              return (
                <button
                  key={pane}
                  type="button"
                  className="pane-handle"
                  aria-label={label}
                  title={label}
                  onClick={() => setExpanded(expanded ? null : pane)}
                >
                  <Icon name={pane === "detail" ? "chevronLeft" : "chevronRight"} size={18} />
                </button>
              );
            })}
          </div>
        ) : null}
        <AIChat open={chatOpen} setOpen={setChatOpen} thread={chatThread} postId={postId} personalizeRequest={personalizeRequest}
          page={chatPage} pageKey={activeScreen?.key ?? base}
          listing={!offlineMode && (!activeScreen || ["community", "search", "profile"].includes(activeScreen.route.kind))}
          hidden={!!(drawer || sheet || viewer)} />
        {drawer ? <Drawer onClosed={() => setDrawer(false)} /> : null}
        {sheet ? (
          <Fragment key={sheet.key}>
            {sheet.render(() =>
              setSheet((currentSheet) =>
                currentSheet?.key === sheet.key ? null : currentSheet,
              ),
            )}
          </Fragment>
        ) : null}
        {viewer ? (
          <MediaViewer spec={viewer} onClosed={() => setViewer(null)} />
        ) : null}
        <SaveProgressBar />
        {localToast ? (
          <div className="toast" key={localToast.id} role="status">
            {localToast.text}
          </div>
        ) : null}
      </div>
    </NavContext.Provider>
  );
};

// ------------------------------------------------------------------ root

const BootScreen = ({
  error,
  onRetry,
}: {
  error?: string;
  onRetry: () => void;
}) => (
  <div className="app">
    <div className="screen">
      <header className="appbar is-static">
        <span className="icon-btn" />
        <div className="appbar-title">
          <span className="skel" style={{ width: 140, height: 16 }} />
        </div>
      </header>
      <div className="scroller">
        {error ? (
          <div className="feed-state">
            <strong>OpenRelay couldn't start</strong>
            <span>{error}</span>
            <button type="button" className="btn is-tonal" onClick={onRetry}>
              Try again
            </button>
          </div>
        ) : (
          <div className="feed" data-layout="cards">
            {Array.from({ length: 3 }, (_, index) => (
              <div className="skeleton-card" key={index}>
                <div className="skel" style={{ width: "40%", height: 12 }} />
                <div className="skel" style={{ width: "90%", height: 16 }} />
                <div
                  className="skel"
                  style={{ width: "100%", height: 160, borderRadius: 10 }}
                />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  </div>
);

export const Root = () => {
  const [init, setInit] = useState<InitResponse | null>(null);
  const [error, setError] = useState<string | undefined>();

  const boot = useCallback(() => {
    fetchInit()
      .then(setInit)
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : "Unknown error");
      });
  }, []);

  useEffect(boot, [boot]);

  return (
    <PrefsProvider>
      {init ? (
        <Reader init={init} />
      ) : (
        <BootScreen
          onRetry={() => {
            setError(undefined);
            boot();
          }}
          {...(error ? { error } : {})}
        />
      )}
    </PrefsProvider>
  );
};

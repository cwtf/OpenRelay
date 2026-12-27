import {
  useCallback,
  useImperativeHandle,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type TouchEvent as ReactTouchEvent,
} from "react";
import {
  type FeedSort,
  type PostSummary,
  type SubredditAbout,
  type Timeframe,
} from "../../shared/api";
import { useNav } from "../app/nav";
import { usePrefs } from "../app/prefs";
import { Icon, type IconName } from "../components/Icon";
import {
  CommunityMenu,
  SidebarPanel,
  SubscribeButton,
  isCommunity,
} from "../components/CommunityPanels";
import { SubredditSheet } from "../components/Drawer";
import { PostCard } from "../components/PostCard";
import { PersonalHeader } from "../components/PersonalFeed";
import { personalPage, usePersonalFeed } from "../lib/personalFeed";
import { FOR_YOU } from "../lib/recommendations";
import { ensureSubscriptions, useFavourites, useSubscriptions } from "../lib/subscriptions";
import { snapshot, type ChatPageRef } from "../lib/chatPage";
import { BottomBar } from "../components/Relay";
import { SortDropdown } from "../components/SortDropdown";
import { useAccount } from "../lib/account";
import { fetchAbout, fetchFeed, site } from "../lib/api";
import { compact, hueOf, sortLabel, timeframeLabel } from "../lib/format";
import {
  animateLayout,
  fadeOutRows,
  snapshotLayout,
  type LayoutSnapshot,
} from "../lib/itemAnimator";
import { isDeleted, useDeletedVersion } from "../lib/deleted";
import { hiddenPosts, readPosts } from "../lib/storage";
import { mutedCommunities, useMutedCommunities } from "../lib/muted";
import { hidesPost, muteKey, mutedSet } from "../lib/muteState";
import { setOfflineFeed } from "../lib/offline";
import {
  feedHidesRead,
  onMarkedRead,
  readAmong,
  setFeedHidesRead,
} from "../lib/readState";

const LAYOUT_ICONS = {
  cards: "cards",
  compact: "compact",
  list: "list",
} as const;
const NEXT_LAYOUT = {
  cards: "compact",
  compact: "list",
  list: "cards",
} as const;

type FeedState = {
  posts: PostSummary[];
  after: string | null;
  status: "idle" | "loading" | "more" | "error" | "refreshing";
  error?: string;
};

type CachedFeed = {
  posts: PostSummary[];
  after: string | null;
  scrollTop: number;
  at: number;
};
const feedCache = new Map<string, CachedFeed>();
const aboutCache = new Map<string, SubredditAbout>();

/** A round picture, or the name's initial when there is none or it fails. */
export const Avatar = ({
  name,
  size,
  src,
}: {
  name: string;
  size?: "small" | "large";
  src?: string | undefined;
}) => {
  const [failed, setFailed] = useState<string | null>(null);
  const className = `avatar${size ? ` is-${size}` : ""}`;
  if (src && failed !== src)
    return (
      <img
        className={className}
        src={src}
        alt=""
        referrerPolicy="no-referrer"
        onError={() => setFailed(src)}
      />
    );
  return (
    <span
      className={className}
      style={{ ["--hue" as string]: hueOf(name.toLowerCase()) }}
      aria-hidden
    >
      {name.slice(0, 1)}
    </span>
  );
};

/** Home shows the signed-in account's picture; communities their icon. */
export const useFeedPicture = (
  sub: string,
  about: SubredditAbout | null,
): string | undefined => {
  const account = useAccount();
  return sub === "Home" ? account?.icon : about?.icon;
};

const aboutListeners = new Set<() => void>();
/** Change cached community info (e.g. after subscribing) and re-render users. */
export const updateAbout = (sub: string, patch: Partial<SubredditAbout>) => {
  const key = sub.toLowerCase();
  const info = aboutCache.get(key);
  if (info) aboutCache.set(key, { ...info, ...patch });
  for (const listener of aboutListeners) listener();
};

/** A community's info, loaded once and cached; none for an empty `sub`. */
export const useAbout = (sub: string): SubredditAbout | null => {
  const key = sub.toLowerCase();
  const [, setLoaded] = useState(0);
  useEffect(() => {
    const listener = () => setLoaded((n) => n + 1);
    aboutListeners.add(listener);
    return () => {
      aboutListeners.delete(listener);
    };
  }, []);
  useEffect(() => {
    if (!key || aboutCache.has(key)) return;
    let live = true;
    fetchAbout(sub)
      .then(({ about: info }) => {
        aboutCache.set(key, info);
        if (live) setLoaded((n) => n + 1);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [key, sub]);
  return (key && aboutCache.get(key)) || null;
};

const Skeletons = ({ layout }: { layout: string }) => (
  <>
    {Array.from({ length: 4 }, (_, index) => (
      <div className="skeleton-card" key={index} aria-hidden>
        <div className="skel" style={{ width: "42%", height: 12 }} />
        <div className="skel" style={{ width: "92%", height: 16 }} />
        <div className="skel" style={{ width: "70%", height: 16 }} />
        {layout === "cards" ? (
          <div
            className="skel"
            style={{ width: "100%", height: 180, borderRadius: 10 }}
          />
        ) : null}
      </div>
    ))}
  </>
);

const FeedMessage = ({
  icon,
  title,
  children,
}: {
  icon: IconName;
  title: string;
  children?: ReactNode;
}) => (
  <div className="feed-state">
    <div className="glyph">
      <Icon name={icon} size={30} />
    </div>
    <strong>{title}</strong>
    {children}
  </div>
);

type FeedScreenProps = {
  chatPage?: ChatPageRef;
  sub: string;
  sort: FeedSort;
  timeframe: Timeframe;
  onSort: (sort: FeedSort, timeframe: Timeframe) => void;
  /** Opened over another screen: a back arrow in place of the menu. */
  stacked?: boolean;
};

export const FeedScreen = ({
  chatPage,
  sub,
  sort,
  timeframe,
  onSort,
  stacked = false,
}: FeedScreenProps) => {
  const nav = useNav();
  const { prefs, update } = usePrefs();
  const personal = sub === FOR_YOU;
  const { account, prefs: settings } = usePersonalFeed();
  const subscriptions = useSubscriptions();
  const favourites = useFavourites();
  const plan = useMemo(() => personal ? {
    settings, favourites, names: account ? subscriptions.items.map(item => item.name) : [],
  } : null, [personal, account, settings, subscriptions.items, favourites]);
  const about = useAbout(personal ? "" : sub);
  const picture = useFeedPicture(sub, about);
  const key = `${sub.toLowerCase()}|${sort}|${timeframe}`;
  const scrollerRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const requestId = useRef(0);
  const [state, setState] = useState<FeedState>(() => {
    const cached = feedCache.get(key);
    return cached
      ? { posts: cached.posts, after: cached.after, status: "idle" }
      : { posts: [], after: null, status: "loading" };
  });
  const [hidden, setHidden] = useState(() => new Set(hiddenPosts.values()));
  // Muted communities as this feed applies them: a newly muted one's cards
  // fade out first (see below), so this follows the stored list a little late.
  const mutedNames = useMutedCommunities();
  const [muted, setMuted] = useState(() => mutedSet(mutedCommunities()));
  // Read posts are hidden only if they were read when they arrived (or were
  // marked read from their menu): a post you open stays where it is until the
  // feed reloads, so the list doesn't jump under you.
  const [readOnArrival, setReadOnArrival] = useState(() =>
    readAmong(feedCache.get(key)?.posts ?? []),
  );
  const [, setOverrideVersion] = useState(0);
  const hideRead = feedHidesRead(sub, prefs.hideRead);
  // "Show" in the hidden-posts bar: reveal them for now, without turning hiding off.
  const [peek, setPeek] = useState(false);
  const hiding = hideRead && !peek;
  const readVersion = useSyncExternalStore(
    readPosts.subscribe,
    readPosts.getVersion,
  );
  const [raised, setRaised] = useState(false);
  const barRef = useRef<HTMLElement>(null);

  const load = useCallback(
    async (
      mode: "initial" | "more" | "refresh",
      after: string | null = null,
    ) => {
      const id = ++requestId.current;
      setState((current) => ({
        ...current,
        status:
          mode === "initial"
            ? "loading"
            : mode === "more"
              ? "more"
              : "refreshing",
      }));
      try {
        const page = plan
          ? await personalPage(sort, timeframe, after, plan.settings, plan.names, plan.favourites)
          : await fetchFeed(sub, sort, timeframe, after);
        if (id !== requestId.current) return;
        const arrivedRead = readAmong(page.posts);
        setReadOnArrival((current) =>
          mode === "more" ? new Set([...current, ...arrivedRead]) : arrivedRead,
        );
        setState((current) => {
          const base = mode === "more" ? current.posts : [];
          const seen = new Set(base.map((post) => post.id));
          const posts = [
            ...base,
            ...page.posts.filter((post) => !seen.has(post.id)),
          ];
          // A Reddit page may ignore the requested cursor and repeat an earlier batch.
          const repeated = page.after?.startsWith("t3_") && seen.has(page.after) && posts.length === base.length;
          return { posts, after: repeated ? null : page.after, status: "idle" };
        });
        if (mode === "refresh") scrollerRef.current?.scrollTo({ top: 0 });
      } catch (error) {
        if (id !== requestId.current) return;
        setState((current) => ({
          ...current,
          status: "error",
          error:
            error instanceof Error ? error.message : "Something went wrong",
        }));
      }
    },
    [sub, sort, timeframe, plan],
  );

  // Switch feeds: restore from memory when we can, otherwise fetch.
  useEffect(() => {
    const cached = feedCache.get(key);
    if (cached && Date.now() - cached.at < 10 * 60_000) {
      requestId.current++;
      setState({ posts: cached.posts, after: cached.after, status: "idle" });
      setReadOnArrival(readAmong(cached.posts));
      requestAnimationFrame(() =>
        scrollerRef.current?.scrollTo({ top: cached.scrollTop }),
      );
    } else {
      setState({ posts: [], after: null, status: "loading" });
      setReadOnArrival(new Set());
      scrollerRef.current?.scrollTo({ top: 0 });
      void load("initial");
    }
    setPeek(false);
  }, [key, load]);

  // Refresh only an idle, visible For you feed at the top. Never move a reader mid-scroll.
  useEffect(() => {
    if (!plan?.names.length || state.status !== "idle") return;
    const timer = window.setInterval(() => {
      const root = scrollerRef.current;
      if (document.hidden || !root || root.scrollTop > 0 || root.closest(".is-covered") ||
        document.querySelector("dialog[open], .layer")) return;
      ensureSubscriptions();
      void load("refresh");
    }, 15 * 60_000);
    return () => window.clearInterval(timer);
  }, [plan, load, state.status]);

  // Persist the feed for instant back-navigation between communities/sorts.
  useEffect(() => {
    if (personal || state.status !== "idle" || !state.posts.length || "recommendation" in state.posts[0]!) return;
    feedCache.set(key, {
      posts: state.posts,
      after: state.after,
      scrollTop: scrollerRef.current?.scrollTop ?? 0,
      at: feedCache.get(key)?.at ?? Date.now(),
    });
  }, [key, state, personal]);

  // Infinite scroll.
  useEffect(() => {
    const sentinel = sentinelRef.current;
    const root = scrollerRef.current;
    if (!sentinel || !root || typeof IntersectionObserver === "undefined")
      return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting && state.status === "idle" && state.after) {
          void load("more", state.after);
        }
      },
      { root, rootMargin: "1200px 0px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [state.status, state.after, load]);

  // The app bar stays at the top; it gets a divider once the feed scrolls.
  const onScroll = () => {
    const el = scrollerRef.current;
    if (!el) return;
    const y = el.scrollTop;
    setRaised(y > 4);
    const cached = feedCache.get(key);
    if (cached) cached.scrollTop = y;
  };

  // Pull to refresh.
  const ptrRef = useRef<HTMLDivElement>(null);
  const pull = useRef<{ y: number; dy: number } | null>(null);
  const refreshing = state.status === "refreshing";
  const onTouchStart = (event: ReactTouchEvent) => {
    if ((scrollerRef.current?.scrollTop ?? 1) > 0 || refreshing) return;
    pull.current = { y: event.touches[0]?.clientY ?? 0, dy: 0 };
  };
  const onTouchMove = (event: ReactTouchEvent) => {
    const ptr = ptrRef.current;
    if (!pull.current || !ptr) return;
    const dy = (event.touches[0]?.clientY ?? 0) - pull.current.y;
    pull.current.dy = dy;
    if (dy <= 0 || (scrollerRef.current?.scrollTop ?? 0) > 0) {
      ptr.style.opacity = "0";
      return;
    }
    const offset = Math.min(110, dy * 0.5);
    ptr.style.transition = "none";
    ptr.style.opacity = String(Math.min(1, offset / 60));
    ptr.style.transform = `translateY(${offset}px) rotate(${offset * 4}deg)`;
  };
  const onTouchEnd = () => {
    const ptr = ptrRef.current;
    const gesture = pull.current;
    pull.current = null;
    if (!ptr || !gesture) return;
    // Settle into the refreshing slot, then shrink away when done.
    ptr.style.transition =
      "transform var(--dur-short) var(--ease-out), opacity var(--dur-short)";
    if (gesture.dy * 0.5 > 64) {
      ptr.style.transform = "translateY(64px)";
      void load("refresh").finally(() => {
        ptr.style.transition = "transform 150ms var(--ease-in), opacity 150ms";
        ptr.style.transform = "translateY(64px) scale(0)";
        ptr.style.opacity = "0";
      });
    } else {
      ptr.style.transform = "";
      ptr.style.opacity = "0";
    }
  };

  // readPosts is read directly below; its version keeps these current. The
  // visible list only follows it while hiding (marking unread brings a post
  // back), so marking posts read on scroll doesn't rebuild it.
  const hidingVersion = hiding ? readVersion : 0;
  const visible = useMemo(
    () =>
      state.posts.filter(
        (post) =>
          !hidden.has(post.id) &&
          !hidesPost(muted, post.subreddit, sub) &&
          !(hiding && readOnArrival.has(post.id) && readPosts.has(post.id)),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state.posts, hidden, muted, sub, hiding, readOnArrival, hidingVersion],
  );
  const readHiddenCount = useMemo(
    () =>
      hideRead
        ? state.posts.filter(
            (post) =>
              !hidden.has(post.id) &&
              !hidesPost(muted, post.subreddit, sub) &&
              readOnArrival.has(post.id) &&
              readPosts.has(post.id),
          ).length
        : 0,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state.posts, hidden, muted, sub, hideRead, readOnArrival, readVersion],
  );
  const visibleIds = useMemo(
    () => visible.map((post) => post.id).join(" "),
    [visible],
  );
  const feedOwner = useRef({});
  useImperativeHandle(chatPage, () => () => snapshot(scrollerRef.current,
    { kind: "feed", name: sub, sort, timeframe }, visible, personal ? undefined : { sub, sort, timeframe, after: state.after }));
  useEffect(
    () =>
      setOfflineFeed(feedOwner.current, {
        sub,
        sort,
        timeframe,
        posts: visible,
        after: personal ? null : state.after,
      }),
    [sub, sort, timeframe, visible, state.after],
  );
  useEffect(() => {
    const owner = feedOwner.current;
    return () => setOfflineFeed(owner, null);
  }, []);
  // Hiding a post: fade the card out, then let the rest of the list close
  // the gap, as a RecyclerView removal does.
  const feedRef = useRef<HTMLDivElement>(null);
  const pendingLayout = useRef<LayoutSnapshot | null>(null);
  const onHide = useCallback((id: string) => {
    const list = feedRef.current;
    const card = list?.querySelector<HTMLElement>(
      `[data-anim-key="${CSS.escape(id)}"]`,
    );
    void fadeOutRows(card ? [card] : []).then(() => {
      if (list) pendingLayout.current = snapshotLayout(list);
      setHidden((current) => new Set(current).add(id));
    });
  }, []);
  useLayoutEffect(() => {
    const before = pendingLayout.current;
    pendingLayout.current = null;
    if (before && feedRef.current) animateLayout(feedRef.current, before);
  }, [visible]);

  // "Mark as read" from a post's menu: while hiding, the post leaves at once.
  const hidingRef = useRef(hiding);
  hidingRef.current = hiding;
  useEffect(
    () =>
      onMarkedRead((id) => {
        const add = () =>
          setReadOnArrival((current) => new Set(current).add(id));
        const list = feedRef.current;
        const card = hidingRef.current
          ? list?.querySelector<HTMLElement>(
              `[data-anim-key="${CSS.escape(id)}"]`,
            )
          : null;
        if (!card) return add();
        void fadeOutRows([card]).then(() => {
          if (list) pendingLayout.current = snapshotLayout(list);
          add();
        });
      }),
    [],
  );

  // Turning hiding on (here or in Settings) hides what you've read so far.
  const postsRef = useRef(state.posts);
  postsRef.current = state.posts;
  // (A union: on a feed switch this runs after the switch has set the new set.)
  useEffect(() => {
    if (hideRead)
      setReadOnArrival(
        (current) => new Set([...current, ...readAmong(postsRef.current)]),
      );
  }, [hideRead]);

  // Muting a community (from a post's menu, or anywhere else): its cards fade
  // out together before the list closes up. Unmuting brings them straight back.
  useEffect(() => {
    const next = mutedSet(mutedNames);
    if (next.size === muted.size && [...next].every((key) => muted.has(key)))
      return;
    const list = feedRef.current;
    const leaving = postsRef.current
      .filter(
        (post) =>
          hidesPost(next, post.subreddit, sub) &&
          !muted.has(muteKey(post.subreddit)),
      )
      .map((post) =>
        list?.querySelector<HTMLElement>(
          `[data-anim-key="${CSS.escape(post.id)}"]`,
        ),
      )
      .filter((card): card is HTMLElement => Boolean(card));
    if (!leaving.length) return setMuted(next);
    void fadeOutRows(leaving).then(() => {
      if (list) pendingLayout.current = snapshotLayout(list);
      setMuted(next);
    });
    // Only a change to the stored list should run this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mutedNames]);

  const toggleHideRead = () => {
    setFeedHidesRead(sub, !hideRead, prefs.hideRead);
    setOverrideVersion((n) => n + 1);
    setPeek(false);
  };

  // "Mark read on scroll": a post is read once it has left the top of the feed.
  useEffect(() => {
    const root = scrollerRef.current;
    const list = feedRef.current;
    if (
      !prefs.markReadOnScroll ||
      !root ||
      !list ||
      typeof IntersectionObserver === "undefined"
    )
      return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).dataset.animKey;
          if (
            id &&
            !entry.isIntersecting &&
            entry.rootBounds &&
            entry.boundingClientRect.bottom <= entry.rootBounds.top &&
            !readPosts.has(id)
          )
            readPosts.add(id);
        }
      },
      { root },
    );
    for (const card of list.querySelectorAll<HTMLElement>("[data-anim-key]"))
      observer.observe(card);
    return () => observer.disconnect();
  }, [prefs.markReadOnScroll, visibleIds]);
  // A post you deleted (here or from its post screen) leaves like a hidden one.
  const deletedVersion = useDeletedVersion();
  useEffect(() => {
    for (const post of visible) if (isDeleted(post.id)) onHide(post.id);
    // Only a new deletion should remove cards; `visible` is read as it is now.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deletedVersion, onHide]);

  const subtitle =
    sort === "top" || sort === "controversial"
      ? `${sortLabel[sort]} · ${timeframeLabel[timeframe]}`
      : sortLabel[sort];

  return (
    <>
      <header
        ref={barRef}
        className={`appbar is-pinned${raised ? " is-raised" : ""}`}
      >
        <button
          type="button"
          className="icon-btn"
          data-ripple
          aria-label={stacked ? "Back" : "Open menu"}
          onClick={stacked ? nav.back : nav.openDrawer}
        >
          <Icon name={stacked ? "back" : "menu"} />
        </button>
        <button
          type="button"
          className="appbar-title"
          data-ripple
          aria-label={`${sub === "Home" ? "Home" : site.communityLabel(sub)}, ${subtitle}. Subreddit search`}
          // As in Relay, the title opens the subscriptions / search sheet.
          onClick={() =>
            nav.openSheet((onClosed) => <SubredditSheet onClosed={onClosed} />)
          }
        >
          <span className="name">{sub === "Home" ? "Home" : site.communityLabel(sub)}</span>
          <span className="sub">
            {subtitle}
            <Icon name="chevronDown" size={16} />
          </span>
        </button>
        <button
          type="button"
          className="icon-btn"
          data-ripple
          aria-label="Search"
          onClick={nav.openSearch}
        >
          <Icon name="search" />
        </button>
        <button
          type="button"
          className={`icon-btn${refreshing ? " is-spinning" : ""}`}
          data-ripple
          aria-label="Refresh"
          title="Refresh"
          disabled={refreshing || state.status === "loading"}
          onClick={() => void load("refresh")}
        >
          <Icon name="refresh" />
        </button>
        <button
          type="button"
          className="icon-btn"
          data-ripple
          aria-label={`Layout:${prefs.layout}. Switch layout`}
          onClick={() => update({ layout: NEXT_LAYOUT[prefs.layout] })}
        >
          <Icon name={LAYOUT_ICONS[prefs.layout]} />
        </button>
        <button
          type="button"
          className="icon-btn"
          data-ripple
          aria-label="Settings"
          onClick={nav.openSettings}
        >
          <Icon name="tune" />
        </button>
      </header>
      <div className="ptr" ref={ptrRef} aria-hidden>
        <span className={refreshing ? "is-spinning" : ""}>
          <Icon name="refresh" size={22} />
        </span>
      </div>
      <div
        className="scroller"
        ref={scrollerRef}
        onScroll={onScroll}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
      >
        <div className="appbar-spacer" />
        <div className="feed" data-layout={prefs.layout} ref={feedRef}>
          {/* Relay's community header: banner, 72px icon, title, member
              count and description, with Subscribe and the ⋮ menu. */}
          {personal ? <PersonalHeader /> : <div className={`feed-banner${isCommunity(sub) ? " is-community" : ""}`}>
            {isCommunity(sub) ? (
              <div
                className="community-banner"
                style={
                  about?.banner
                    ? { backgroundImage: `url("${about.banner.replaceAll('"', "%22")}")` }
                    : { ["--hue" as string]: hueOf(sub.toLowerCase()) }
                }
                aria-hidden
              />
            ) : null}
            <div className="community-row">
              <Avatar name={sub} src={picture} size={isCommunity(sub) ? "large" : undefined} />
              <div className="meta">
                <div className="title">{about?.title || site.communityLabel(sub)}</div>
                <div className="stats">
                  {isCommunity(sub) ? <Icon name="people" size={15} /> : null}
                  {about?.subscribers !== undefined
                    ? `${compact(about.subscribers)} members`
                    : isCommunity(sub)
                      ? site.communityLabel(sub)
                      : "Feed"}
                  {about?.active ? ` · ${compact(about.active)} online` : ""}
                </div>
              </div>
              {refreshing ? <div className="spinner" /> : null}
              {isCommunity(sub) ? (
                <div className="header-actions">
                  <SubscribeButton sub={sub} />
                  <button
                    type="button"
                    className="header-action"
                    data-ripple
                    aria-label={`${site.communityLabel(sub)} menu`}
                    title="More"
                    onClick={() =>
                      nav.openSheet((onClosed) => (
                        <CommunityMenu sub={sub} onClosed={onClosed} />
                      ))
                    }
                  >
                    <Icon name="more" />
                  </button>
                </div>
              ) : null}
            </div>
            {isCommunity(sub) && about?.description ? (
              <button
                type="button"
                className="community-description"
                onClick={() =>
                  nav.openSheet((onClosed) => (
                    <SidebarPanel sub={sub} onClosed={onClosed} />
                  ))
                }
              >
                {about.description}
              </button>
            ) : null}
          </div>}
          {state.status === "loading" ? (
            <Skeletons layout={prefs.layout} />
          ) : null}

          {state.status === "error" && !state.posts.length ? (
            <FeedMessage icon="info" title="Couldn't load posts">
              <span>{state.error}</span>
              <button
                type="button"
                className="btn is-tonal"
                data-ripple
                onClick={() => void load("initial")}
              >
                <Icon name="refresh" /> Try again
              </button>
            </FeedMessage>
          ) : null}

          {/* Everything loaded is read and hidden: the next page loads on its
              own while there is one (the sentinel is in view). */}
          {state.status === "idle" && !visible.length && hiding && readHiddenCount ? (
            state.after ? null : (
              <FeedMessage icon="checkCircle" title="You've read everything here">
                <span>
                  {readHiddenCount} read {readHiddenCount === 1 ? "post is" : "posts are"} hidden.
                </span>
                <button
                  type="button"
                  className="btn is-tonal"
                  data-ripple
                  onClick={() => setPeek(true)}
                >
                  <Icon name="eye" /> Show them
                </button>
              </FeedMessage>
            )
          ) : state.status === "idle" && !visible.length && (!personal || plan?.names.length) ? (
            <FeedMessage icon="new" title="Nothing here yet">
              <span>No posts match this sort. Try another view.</span>
            </FeedMessage>
          ) : null}

          {visible.map((post) => (
            <PostCard
              key={post.id}
              post={post}
              layout={prefs.layout}
              showThumbnails={prefs.showThumbnails}
              showSub={post.subreddit.toLowerCase() !== sub.toLowerCase()}
              onHide={onHide}
            />
          ))}

          <div ref={sentinelRef} />
          {state.status === "more" ? (
            <div className="feed-end">
              <div className="spinner" />
            </div>
          ) : null}
          {state.status === "error" && state.posts.length ? (
            <div className="feed-end">
              <span>{state.error}</span>
              <button
                type="button"
                className="btn is-tonal"
                data-ripple
                onClick={() => void load("more", state.after)}
              >
                Retry
              </button>
            </div>
          ) : null}
          {state.status === "idle" && visible.length && !state.after ? (
            <div className="feed-end">You're all caught up</div>
          ) : null}
        </div>
      </div>
      <BottomBar
        actions={[
          <SortDropdown key="sort" bar sort={sort} timeframe={timeframe} onSort={onSort} />,
          {
            icon: "hide",
            label: "Hide read",
            // The badge counts the read posts it leaves out of this feed.
            title: readHiddenCount
              ? `Hide read: ${readHiddenCount} read ${readHiddenCount === 1 ? "post" : "posts"} hidden`
              : "Hide read",
            pressed: hideRead,
            badge: hiding ? readHiddenCount : 0,
            onClick: toggleHideRead,
          },
        ]}
      />
    </>
  );
};

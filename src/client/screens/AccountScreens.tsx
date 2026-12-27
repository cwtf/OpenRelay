// Profile, Inbox, Moderator, Friends, New Post and Compose screens, after
// Relay's listing_fragment_profile / _messages / _moderator, friendslist,
// submit_text / submit_link and newmessage layouts.

import { isLemmyName } from "../lib/hybrid";
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { snapshot, type ChatPageRef } from "../lib/chatPage";
import { GALLERY_MAX, GALLERY_MIN, IMAGE_TYPES } from "../../providers/upload";
import type {
  Friend,
  PostTypes,
  PostFlair,
  InboxItem,
  ListingItem,
  ModInfo,
  Timeframe,
  UserAbout,
} from "../../shared/api";
import { useNav } from "../app/nav";
import { usePrefs } from "../app/prefs";
import { Icon } from "../components/Icon";
import {
  AdvancedSearchSheet,
  ArchiveSearch,
  ProfileSearchHeader,
  ScopeSwitch,
  boxText,
  newSearch,
  searchFilterCount,
  withTypedText,
  type ProfileSearch,
} from "../components/ProfileSearch";
import {
  CommentCard,
  MessageCard,
  ModBlock,
  ReaderMarkdown,
} from "../components/ListingCards";
import { PostCard } from "../components/PostCard";
import { FlairChip } from "../components/PostParts";
import { PostImageGrid, usePostImages } from "../components/PostImages";
import { ReplySheet } from "../components/ReplySheet";
import { useWritingAssist } from "../components/WritingAssist";
import {
  ActionStrip,
  BottomBar,
  ChoiceSheet,
  ConfirmSheet,
  Field,
  ListFooter,
  ScreenHeader,
  type BarAction,
  type Choice,
} from "../components/Relay";
import { Sheet } from "../components/Sheet";
import { ensureAccount, useAccount } from "../lib/account";
import {
  fetchAbout,
  fetchFriends,
  fetchInbox,
  fetchModListing,
  fetchModerated,
  fetchRules,
  fetchLinkFlairs,
  fetchUserAbout,
  fetchUserListing,
  runAction,
  type ProfileSearchSort,
  uploadImage,
  type InboxSection,
  type ModFilter,
  type ModSection,
  type ProfileSection,
  type ProfileSort,
  site,
} from "../lib/api";
import { isDeleted, useDeletedVersion } from "../lib/deleted";
import { compact, plural, timeframeLabel } from "../lib/format";
import { hasTerms } from "../../providers/commentQuery";
import { toast } from "../lib/platform";
import { useListing } from "../lib/useListing";
import { searchProfile } from "../lib/profileSearch";
import { useInboxSearch } from "../lib/inboxSearch";
import { useHighlight } from "../lib/highlight";
import {
  INBOX_SCOPE_LABEL,
  InboxAdvancedSheet,
  InboxScopeSwitch,
  SINCE_LABEL,
  withInboxText,
} from "../components/InboxSearch";
import {
  highlightWords,
  inboxFilterCount,
  newInboxSearch,
  searchable,
  type InboxScope,
  type InboxSearch,
} from "../../providers/inboxSearch";
import { itemId as listingItemId, type SearchScope } from "../../providers/profileSearch";
import { Avatar } from "./FeedScreen";

/** A username; on Lemmy also `name@instance`. */
const USER_RE = /^[\w-]{3,20}(?:@[a-z0-9.-]{1,253})?$/i;

/** Run a write and report failures; resolves to false when it failed. */
const attempt = async (work: () => Promise<unknown>, done?: string) => {
  try {
    await work();
    if (done) toast(done);
    return true;
  } catch (error) {
    toast(error instanceof Error ? error.message : `${site.name} could not do that.`);
    return false;
  }
};

const labelOf = <T extends string>(choices: Choice<T>[], value: T) =>
  choices.find((choice) => choice.value === value)?.label ?? value;

/** Posts and comments from profile and moderator listings. */
const ListingRows = ({
  items,
  extra,
}: {
  items: ListingItem[];
  extra?: (item: ListingItem) => React.ReactNode;
}) => {
  const { prefs } = usePrefs();
  useDeletedVersion();
  return (
    <>
      {items
        .filter((item) => !isDeleted(item.type === "post" ? item.post.id : item.comment.id))
        .map((item) =>
          item.type === "post" ? (
            <div className="listing-post" key={item.post.id}>
              <PostCard
                post={item.post}
                layout={prefs.layout}
                showThumbnails={prefs.showThumbnails}
                showSub
              />
              {extra ? extra(item) : null}
            </div>
          ) : (
            <CommentCard key={item.comment.id} comment={item.comment}>
              {extra ? extra(item) : null}
            </CommentCard>
          ),
        )}
    </>
  );
};

// ------------------------------------------------------------------ profile

const PROFILE_SECTIONS: Choice<ProfileSection>[] = [
  { value: "overview", label: "Overview", icon: "eye" },
  { value: "comments", label: "Comments", icon: "comment" },
  { value: "submitted", label: "Posts", icon: "list" },
  { value: "upvoted", label: "Upvoted", icon: "up" },
  { value: "downvoted", label: "Downvoted", icon: "down" },
  { value: "hidden", label: "Hidden", icon: "hide" },
  { value: "saved", label: "Saved", icon: "star" },
];
const PRIVATE_SECTIONS = new Set<ProfileSection>(["upvoted", "downvoted", "hidden", "saved"]);
const PROFILE_SORTS: Choice<ProfileSort>[] = [
  { value: "new", label: "New", icon: "new" },
  { value: "hot", label: "Hot", icon: "hot" },
  { value: "top", label: "Top", icon: "top" },
  { value: "controversial", label: "Controversial", icon: "controversial" },
];
const TIMES: Choice<Timeframe>[] = (
  ["hour", "day", "week", "month", "year", "all"] as const
).map((value) => ({ value, label: timeframeLabel[value] ?? value, icon: "clock" }));

export const ProfileScreen = ({ user, chatPage }: { user: string; chatPage?: ChatPageRef }) => {
  const nav = useNav();
  const { prefs } = usePrefs();
  const account = useAccount();
  const own = account?.name.toLowerCase() === user.toLowerCase();
  // A hybrid feed's Lemmy user, read signed out from their instance.
  const lemmy = isLemmyName(user);
  const [about, setAbout] = useState<UserAbout | null>(null);
  const [aboutError, setAboutError] = useState("");
  const [section, setSection] = useState<ProfileSection>("overview");
  const [sort, setSort] = useState<ProfileSort>("new");
  const [time, setTime] = useState<Timeframe>("all");
  const list = useListing(`${user}:${section}:${sort}:${time}`, (after) =>
    fetchUserListing(user, section, sort, time, after),
  );
  const scroller = useRef<HTMLDivElement>(null);
  useImperativeHandle(chatPage, () => () => PRIVATE_SECTIONS.has(section) || list.status === "loading" ? null :
    snapshot(scroller.current, { kind: "profile", name: user, section, sort, timeframe: time },
      list.items.filter(item => !isDeleted(item.type === "post" ? item.post.id : item.comment.id))));

  const loadAbout = useCallback(() => {
    fetchUserAbout(user)
      .then((info) => {
        setAbout(info);
        setAboutError("");
      })
      .catch((error: unknown) =>
        setAboutError(error instanceof Error ? error.message : "Unavailable"),
      );
  }, [user]);
  useEffect(loadAbout, [loadAbout]);

  const sections = PROFILE_SECTIONS.filter(
    (choice) => own || !PRIVATE_SECTIONS.has(choice.value),
  );
  const pickSection = () =>
    nav.openSheet((onClosed) => (
      <ChoiceSheet
        title="Section"
        choices={sections}
        selected={section}
        onPick={setSection}
        onClosed={onClosed}
      />
    ));
  const pickSort = () =>
    nav.openSheet((onClosed) => (
      <ChoiceSheet
        title="Sort"
        choices={PROFILE_SORTS}
        selected={sort}
        onPick={(next) => {
          if (next === "top" || next === "controversial")
            nav.openSheet((onTimeClosed) => (
              <ChoiceSheet
                title={labelOf(PROFILE_SORTS, next)}
                choices={TIMES}
                selected={time}
                onPick={(nextTime) => {
                  setTime(nextTime);
                  setSort(next);
                }}
                onClosed={onTimeClosed}
              />
            ));
          else setSort(next);
        }}
        onClosed={onClosed}
      />
    ));

  const sortText =
    sort === "top" || sort === "controversial"
      ? `${labelOf(PROFILE_SORTS, sort)} · ${timeframeLabel[time]}`
      : labelOf(PROFILE_SORTS, sort);
  const friend = about?.isFriend ?? false;
  const actions: BarAction[] = [
    { icon: "sort", label: "Sort", onClick: pickSort },
    {
      icon: "refresh",
      label: "Refresh",
      onClick: () => {
        loadAbout();
        list.reload();
      },
    },
    { icon: "category", label: "Section", onClick: pickSection },
    ...(own || !account || lemmy
      ? []
      : [
          {
            icon: friend ? "personRemove" : "personAdd",
            label: friend ? "UnFriend" : "Friend",
            onClick: () =>
              void attempt(
                () => runAction(friend ? "unfriend" : "friend", { name: user }),
                friend ? `Removed ${site.userLabel(user)} from friends` : `Added ${site.userLabel(user)} as a friend`,
              ).then((ok) => {
                if (ok) setAbout((current) => current && { ...current, isFriend: !friend });
              }),
          } satisfies BarAction,
        ]),
  ];

  return (
    <>
      <ScreenHeader
        title={`${site.userLabel(user)}`}
        subtitle={`${labelOf(PROFILE_SECTIONS, section)} · ${sortText}`}
        onTitle={pickSection}
        actions={
          <button
            type="button"
            className="icon-btn"
            data-ripple
            aria-label={`Search ${site.userLabel(user)}`}
            title="Search posts and comments"
            onClick={() => nav.openProfileSearch(user)}
          >
            <Icon name="search" />
          </button>
        }
      />
      <div className="scroller" ref={scroller}>
        <div className="feed has-bottom-bar" data-layout={prefs.layout}>
          <div className="profile-head">
            <Avatar name={user} size="large" src={about?.icon} />
            <div className="profile-meta">
              <div className="profile-name">{about?.name ?? user}</div>
              {about ? (
                <div className="profile-karma">
                  {about.linkKarma !== undefined
                    ? `Karma: ${compact(about.linkKarma)} / ${compact(about.commentKarma ?? 0)}`
                    : `${plural(about.postCount ?? 0, "post")} · ${plural(about.commentCount ?? 0, "comment")}`}
                  {about.createdAt
                    ? ` · ${site.name === "Reddit" ? "Redditor since" : "Joined"} ${new Date(about.createdAt).getFullYear()}`
                    : ""}
                </div>
              ) : (
                <div className="profile-karma">{aboutError || "Loading…"}</div>
              )}
            </div>
          </div>
          <ListingRows items={list.items} />
          <ListFooter
            status={list.status}
            error={list.error}
            count={list.items.length}
            hasMore={Boolean(list.after)}
            onMore={list.more}
            onRetry={list.reload}
            empty={`Nothing in ${labelOf(PROFILE_SECTIONS, section)} yet.`}
          />
        </div>
      </div>
      <BottomBar
        actions={actions}
        fabIndex={2}
        fab={
          own || !account || lemmy
            ? undefined
            : {
                icon: "mail",
                label: "Send Message",
                onClick: () => nav.openCompose({ to: user }),
              }
        }
      />
    </>
  );
};

// ----------------------------------------------------------- comment search

const SEARCH_SORT_LABEL: Record<ProfileSearchSort, string> = {
  relevance: "Relevance",
  new: "New",
  top: "Top",
};

const SCOPE_LABEL: Record<SearchScope, string> = {
  all: "Posts and comments",
  post: "Posts",
  comment: "Comments",
};

/**
 * A profile's posts and comments that match a search, opened from the
 * profile's search icon: its own screen, so back closes it like any other.
 */
export const ProfileSearchScreen = ({ user }: { user: string }) => {
  const nav = useNav();
  const { prefs } = usePrefs();
  // The box's text, the switch, and the search it ran (none until one is run).
  const [draft, setDraft] = useState("");
  const [scope, setScope] = useState<SearchScope>("all");
  const [search, setSearch] = useState<ProfileSearch | null>(null);
  const searchKey = search ? JSON.stringify(search) : "";
  const list = useListing(`${user}:search:${searchKey}`, (after) =>
    search
      ? searchProfile(user, search.query, search.scope, search.sort, after)
      : Promise.resolve({ items: [], after: null }),
  );
  const clear = () => {
    setDraft("");
    setSearch(null);
  };
  const run = (next: ProfileSearch) => {
    if (!hasTerms(next.query)) return clear();
    setSearch(next);
    setDraft(boxText(next));
  };
  const current = () => withTypedText({ ...(search ?? newSearch("new")), scope }, draft);
  const openAdvanced = () =>
    nav.openSheet((onClosed) => (
      <AdvancedSearchSheet user={user} initial={current()} onSearch={run} onClosed={onClosed} />
    ));
  const pickScope = (next: SearchScope) => {
    setScope(next);
    // A search already run runs again for the new choice.
    if (search) setSearch({ ...search, scope: next });
  };
  const shown = useMemo(() => new Set(list.items.map(listingItemId)), [list.items]);

  return (
    <>
      <ProfileSearchHeader
        label={`Search ${site.userLabel(user)}`}
        draft={draft}
        onDraft={setDraft}
        onSubmit={() => run(current())}
        onClear={clear}
        filters={searchFilterCount(search)}
        onAdvanced={openAdvanced}
      />
      <div className="scroller">
        <div className="feed has-bottom-bar" data-layout={prefs.layout}>
          <ScopeSwitch scope={scope} onScope={pickScope} />
          <div className="search-scope">
            {SCOPE_LABEL[scope]} by {site.userLabel(user)}
            {search ? ` · ${SEARCH_SORT_LABEL[search.sort]}` : ""}
          </div>
          {search ? (
            <>
              {list.notice ? (
                <p className="search-notice" role="status">
                  {list.notice}
                </p>
              ) : null}
              <ListingRows items={list.items} />
              <ListFooter
                status={list.status}
                error={list.error}
                count={list.items.length}
                hasMore={Boolean(list.after)}
                onMore={list.more}
                onRetry={list.reload}
                empty={`${site.name} found nothing for this search.`}
              />
              {site.features.archive && list.status !== "loading" && !list.after ? (
                <ArchiveSearch key={searchKey} user={user} search={search} shown={shown} />
              ) : null}
            </>
          ) : (
            <div className="feed-state">
              <span>
                Type words to search {site.userLabel(user)}'s posts and comments, or use Advanced
                search for phrases, communities and words to leave out.
              </span>
            </div>
          )}
        </div>
      </div>
      <BottomBar
        actions={search ? [{ icon: "refresh", label: "Refresh", onClick: list.reload }] : []}
      />
    </>
  );
};

// ------------------------------------------------------------------ inbox

const INBOX_SECTIONS: Choice<InboxSection>[] = [
  { value: "inbox", label: "Inbox All", icon: "inbox" },
  { value: "unread", label: "Unread", icon: "mail" },
  { value: "messages", label: "Messages", icon: "mailOpen" },
  { value: "comments", label: "Comment Replies", icon: "comment" },
  { value: "selfreply", label: "Post Replies", icon: "list" },
  { value: "sent", label: "Sent Messages", icon: "send" },
  { value: "mentions", label: "Username Mentions", icon: "at" },
  { value: "moderator", label: "Mod Mail", icon: "modShield" },
  { value: "moderator/unread", label: "Mod Mail Unread", icon: "shield" },
];

/**
 * What an inbox entry can do (open, mark read, reply, delete, block), for
 * the Inbox and its search. `update` changes the screen's loaded entries.
 */
function useInboxActions(update: (change: (items: InboxItem[]) => InboxItem[]) => void) {
  const nav = useNav();
  const [open, setOpen] = useState<string | null>(null);

  const setUnread = (id: string, unread: boolean) =>
    update((items) =>
      items.map((item) => (item.id === id ? { ...item, unread } : item)),
    );
  // Update at once, as Relay does; restore the old state if Reddit refuses.
  const markRead = (item: InboxItem, unread: boolean) => {
    setUnread(item.id, unread);
    void attempt(() =>
      runAction(unread ? "unread_message" : "read_message", { id: item.id }),
    ).then((ok) => {
      if (ok) ensureAccount(0); // Update the drawer's unread count.
      else setUnread(item.id, item.unread);
    });
  };

  const toggle = (item: InboxItem) => {
    setOpen((current) => (current === item.id ? null : item.id));
    if (item.unread) markRead(item, false);
  };

  // Comment notifications open the thread at that comment.
  const openContext = (item: InboxItem) => {
    if (!item.postId) return;
    if (item.unread) markRead(item, false);
    nav.openPost(item.postId, item.id.startsWith("t1_") ? item.id : undefined);
  };

  const actionsFor = (item: InboxItem): BarAction[] => [
    ...(USER_RE.test(item.author)
      ? [{ icon: "user", label: "User", onClick: () => nav.openProfile(item.author) } as BarAction]
      : []),
    ...(item.postId
      ? [{ icon: "comment", label: "Context", onClick: () => openContext(item) } as BarAction]
      : []),
    {
      icon: "reply",
      label: "Reply",
      onClick: () =>
        nav.openSheet((onClosed) => (
          <ReplySheet
            parentId={item.id}
            postId={item.postId}
            {...(item.subreddit ? { community: item.subreddit } : {})}
            author={item.author}
            quote={item.body}
            onClosed={onClosed}
          />
        )),
    },
    ...(item.id.startsWith("t4_")
      ? [
          {
            icon: "trash",
            label: "Delete",
            onClick: () =>
              nav.openSheet((onClosed) => (
                <ConfirmSheet
                  title="Delete message?"
                  message={`It will be removed from your inbox on ${site.name}.`}
                  confirm="Delete"
                  onConfirm={() =>
                    void attempt(() => runAction("del_msg", { id: item.id }), "Message deleted").then(
                      (ok) => {
                        if (ok) update((items) => items.filter((i) => i.id !== item.id));
                      },
                    )
                  }
                  onClosed={onClosed}
                />
              )),
          } as BarAction,
        ]
      : []),
    ...(USER_RE.test(item.author)
      ? [
          {
            icon: "block",
            label: "Block",
            onClick: () =>
              nav.openSheet((onClosed) => (
                <ConfirmSheet
                  title={`Block ${site.userLabel(item.author)}?`}
                  message="You will no longer see their posts, comments or messages."
                  confirm="Block"
                  onConfirm={() =>
                    void attempt(() => runAction("block", { id: item.id }), `Blocked ${site.userLabel(item.author)}`)
                  }
                  onClosed={onClosed}
                />
              )),
          } as BarAction,
        ]
      : []),
    {
      icon: item.unread ? "mailOpen" : "mail",
      label: item.unread ? "Read" : "Unread",
      onClick: () => markRead(item, !item.unread),
    },
  ];

  /** One entry's card. */
  const card = (item: InboxItem) => (
    <MessageCard
      key={item.id}
      item={item}
      expanded={open === item.id}
      onToggle={() => toggle(item)}
      onOpen={item.postId ? () => openContext(item) : undefined}
      actions={actionsFor(item)}
    />
  );
  return { card, setOpen };
}

export const InboxScreen = () => {
  const nav = useNav();
  const { prefs } = usePrefs();
  const account = useAccount();
  const [section, setSection] = useState<InboxSection>("inbox");
  const list = useListing(section, (after) => fetchInbox(section, after));
  const { card, setOpen } = useInboxActions(list.update);

  const sections = INBOX_SECTIONS.filter(
    (choice) =>
      (account?.isMod && site.features.moderation) || !choice.value.startsWith("moderator"),
  );
  const pickSection = () =>
    nav.openSheet((onClosed) => (
      <ChoiceSheet
        title="Section"
        choices={sections}
        selected={section}
        onPick={(next) => {
          setOpen(null);
          setSection(next);
        }}
        onClosed={onClosed}
      />
    ));

  return (
    <>
      <ScreenHeader
        title="Inbox"
        subtitle={labelOf(INBOX_SECTIONS, section)}
        onTitle={pickSection}
        actions={
          <button
            type="button"
            className="icon-btn"
            data-ripple
            aria-label="Search your inbox"
            title="Search your inbox"
            onClick={nav.openInboxSearch}
          >
            <Icon name="search" />
          </button>
        }
      />
      <div className="scroller">
        <div className="feed has-bottom-bar" data-layout={prefs.layout}>
          {list.items.map(card)}
          <ListFooter
            status={list.status}
            error={list.error}
            count={list.items.length}
            hasMore={Boolean(list.after)}
            onMore={list.more}
            onRetry={list.reload}
            empty="No messages here."
          />
        </div>
      </div>
      <BottomBar
        actions={[
          { icon: "mail", label: "Message", onClick: () => nav.openCompose() },
          { icon: "refresh", label: "Refresh", onClick: list.reload },
          { icon: "category", label: "Section", onClick: pickSection },
          {
            icon: "doneAll",
            label: "Read All",
            onClick: () =>
              void attempt(() => runAction("read_all_messages"), "All messages marked read").then(
                (ok) => {
                  if (!ok) return;
                  list.update((items) => items.map((item) => ({ ...item, unread: false })));
                  ensureAccount(0);
                },
              ),
          },
        ]}
      />
    </>
  );
};

// ------------------------------------------------------------- inbox search

/**
 * The inbox's entries that match a search, opened from the Inbox's search
 * icon. Neither site searches an inbox, so it reads the inbox a few pages
 * at a time and shows matches as they're found.
 */
export const InboxSearchScreen = () => {
  const { prefs } = usePrefs();
  const nav = useNav();
  const [draft, setDraft] = useState("");
  const [scope, setScope] = useState<InboxScope>("all");
  const [search, setSearch] = useState<InboxSearch | null>(null);
  const found = useInboxSearch(search, scope);
  const { card, setOpen } = useInboxActions(found.update);
  const results = useRef<HTMLDivElement>(null);
  useHighlight(
    results,
    ".message-card .list-title, .message-card .list-body",
    search ? highlightWords(search.query) : [],
    found.items,
  );

  const clear = () => {
    setDraft("");
    setSearch(null);
    setOpen(null);
  };
  const run = (next: InboxSearch) => {
    if (!searchable(next)) return clear();
    setOpen(null);
    setSearch(next);
    setDraft(next.query.all.join(" "));
  };
  const current = () => withInboxText(search ?? newInboxSearch(), draft);
  const openAdvanced = () =>
    nav.openSheet((onClosed) => (
      <InboxAdvancedSheet initial={current()} onSearch={run} onClosed={onClosed} />
    ));
  const pickScope = (next: InboxScope) => {
    setOpen(null);
    setScope(next);
  };
  const searching = found.status === "searching";
  const filters = [
    INBOX_SCOPE_LABEL[scope],
    ...(search?.unread ? ["Unread only"] : []),
    ...(search && search.since !== "any" ? [SINCE_LABEL[search.since]] : []),
  ];

  return (
    <>
      <ProfileSearchHeader
        label="Search your inbox"
        draft={draft}
        onDraft={setDraft}
        onSubmit={() => run(current())}
        onClear={clear}
        filters={inboxFilterCount(search)}
        onAdvanced={openAdvanced}
      />
      <div className="scroller">
        <div className="feed has-bottom-bar" data-layout={prefs.layout} ref={results}>
          <InboxScopeSwitch scope={scope} onScope={pickScope} />
          <div className="search-scope" role="status">
            {filters.join(" · ")}
            {search
              ? ` · ${plural(found.items.length, "match", "matches")} in ${plural(found.searched, "item")} searched`
              : ""}
          </div>
          {search ? (
            <>
              {found.items.map(card)}
              <div className="inbox-search-foot">
                {searching ? (
                  <div className="feed-state">
                    <div className="spinner" aria-hidden />
                    <span>
                      {found.searched
                        ? `Searching… ${plural(found.searched, "item")} read`
                        : "Searching your inbox…"}
                    </span>
                  </div>
                ) : found.status === "error" ? (
                  <div className="feed-state">
                    <span>{found.error}</span>
                    <button type="button" className="btn is-tonal" onClick={found.older}>
                      Try again
                    </button>
                  </div>
                ) : found.after ? (
                  <div className="feed-state">
                    {found.items.length ? null : <span>Nothing found in your newest items.</span>}
                    <button type="button" className="btn is-tonal" onClick={found.older}>
                      Search older
                    </button>
                  </div>
                ) : (
                  <div className="feed-state">
                    <span>
                      {found.items.length
                        ? `That’s everything ${site.name} lists.`
                        : "Nothing in your inbox matches this search."}
                    </span>
                  </div>
                )}
                {site.name === "Reddit" ? (
                  <p className="inbox-search-note">
                    Reddit lists about your newest 1,000 items in each section, so older ones can't
                    be searched.
                  </p>
                ) : null}
              </div>
            </>
          ) : (
            <div className="feed-state">
              <span>
                Type words to search your inbox, or use Advanced search for a sender, a community,
                unread items or a date.
              </span>
            </div>
          )}
        </div>
      </div>
      <BottomBar
        actions={search ? [{ icon: "refresh", label: "Refresh", onClick: found.refresh }] : []}
      />
    </>
  );
};

// ------------------------------------------------------------------ moderator

const MOD_SECTIONS: Choice<ModSection>[] = [
  { value: "modqueue", label: "Modqueue", icon: "modShield" },
  { value: "reports", label: "Reports", icon: "flag" },
  { value: "spam", label: "Spam", icon: "spam" },
  { value: "edited", label: "Edited", icon: "edit" },
  { value: "unmoderated", label: "Unmoderated", icon: "shield" },
];
const MOD_FILTERS: Choice<ModFilter>[] = [
  { value: "links", label: "Posts Only", icon: "list" },
  { value: "comments", label: "Comments Only", icon: "comment" },
  { value: "all", label: "No Filter", icon: "filter" },
];

const itemId = (item: ListingItem) =>
  item.type === "post" ? item.post.id : item.comment.id;

export const ModeratorScreen = () => {
  const nav = useNav();
  const { prefs } = usePrefs();
  const [sub, setSub] = useState("mod");
  const [section, setSection] = useState<ModSection>("modqueue");
  const [filter, setFilter] = useState<ModFilter>("all");
  const [moderated, setModerated] = useState<string[] | null>(null);
  const list = useListing(`${sub}:${section}:${filter}`, (after) =>
    fetchModListing(sub, section, filter, after),
  );

  const setMod = (id: string, change: (mod: ModInfo) => ModInfo) =>
    list.update((items) =>
      items.map((item) => {
        if (itemId(item) !== id) return item;
        const mod = change(
          (item.type === "post" ? item.post.mod : item.comment.mod) ?? { reports: [] },
        );
        return item.type === "post"
          ? { ...item, post: { ...item.post, mod } }
          : { ...item, comment: { ...item.comment, mod } };
      }),
    );

  const modActions = (item: ListingItem): BarAction[] => {
    const id = itemId(item);
    const act = (op: string, args: Record<string, unknown>, done: string, change: (mod: ModInfo) => ModInfo) =>
      void attempt(() => runAction(op, { id, ...args }), done).then((ok) => {
        if (ok) setMod(id, change);
      });
    return [
      {
        icon: "check",
        label: "Approve",
        // Approving also clears the item's reports on Reddit.
        onClick: () => act("approve", {}, "Approved", () => ({ reports: [], state: "approved" })),
      },
      {
        icon: "removeCircle",
        label: "Remove",
        onClick: () => act("remove", { spam: false }, "Removed", (mod) => ({ ...mod, state: "removed" })),
      },
      {
        icon: "spam",
        label: "Spam",
        onClick: () => act("remove", { spam: true }, "Removed as spam", (mod) => ({ ...mod, state: "spam" })),
      },
      {
        icon: "flag",
        label: "Ignore",
        onClick: () => act("ignore_reports", {}, "Reports ignored", (mod) => ({ ...mod, reports: [] })),
      },
    ];
  };

  const pickSection = () =>
    nav.openSheet((onClosed) => (
      <ChoiceSheet title="Section" choices={MOD_SECTIONS} selected={section} onPick={setSection} onClosed={onClosed} />
    ));
  const pickFilter = () =>
    nav.openSheet((onClosed) => (
      <ChoiceSheet title="Filter" choices={MOD_FILTERS} selected={filter} onPick={setFilter} onClosed={onClosed} />
    ));
  const pickSub = () => {
    if (!moderated)
      fetchModerated()
        .then(setModerated)
        .catch(() => setModerated([]));
    nav.openSheet((onClosed) => (
      <ModSubSheet selected={sub} initial={moderated} onPick={setSub} onClosed={onClosed} />
    ));
  };

  return (
    <>
      <ScreenHeader
        title={sub === "mod" ? "Moderator" : site.communityLabel(sub)}
        subtitle={`${labelOf(MOD_SECTIONS, section)}${filter === "all" ? "" : ` · ${labelOf(MOD_FILTERS, filter)}`}`}
        onTitle={pickSection}
      />
      <div className="scroller">
        <div className="feed has-bottom-bar" data-layout={prefs.layout}>
          <ListingRows
            items={list.items}
            extra={(item) => (
              <>
                {item.type === "post" ? <ModBlock mod={item.post.mod} /> : null}
                <ActionStrip actions={modActions(item)} />
              </>
            )}
          />
          <ListFooter
            status={list.status}
            error={list.error}
            count={list.items.length}
            hasMore={Boolean(list.after)}
            onMore={list.more}
            onRetry={list.reload}
            empty={`Nothing in the ${labelOf(MOD_SECTIONS, section).toLowerCase()}.`}
          />
        </div>
      </div>
      <BottomBar
        actions={[
          { icon: "filter", label: "Filter", onClick: pickFilter },
          { icon: "category", label: "Section", onClick: pickSection },
          { icon: "subreddit", label: "Subreddit", onClick: pickSub },
          { icon: "refresh", label: "Refresh", onClick: list.reload },
        ]}
      />
    </>
  );
};

const ModSubSheet = ({
  selected,
  initial,
  onPick,
  onClosed,
}: {
  selected: string;
  initial: string[] | null;
  onPick: (sub: string) => void;
  onClosed: () => void;
}) => {
  const [subs, setSubs] = useState(initial);
  useEffect(() => {
    if (subs) return;
    fetchModerated()
      .then(setSubs)
      .catch(() => setSubs([]));
  }, [subs]);
  const choices: Choice<string>[] = [
    { value: "mod", label: "All moderated communities", icon: "modShield" },
    ...(subs ?? []).map((name) => ({ value: name, label: site.communityLabel(name), icon: "subreddit" as const })),
  ];
  return subs ? (
    <ChoiceSheet title="Subreddit" choices={choices} selected={selected} onPick={onPick} onClosed={onClosed} />
  ) : (
    <Sheet title="Subreddit" onClosed={onClosed}>
      {() => (
        <div className="feed-end">
          <div className="spinner" />
        </div>
      )}
    </Sheet>
  );
};

// ------------------------------------------------------------------ friends

export const FriendsScreen = () => {
  const nav = useNav();
  const list = useListing<Friend>("friends", async () => ({
    items: await fetchFriends(),
    after: null,
  }));
  return (
    <>
      <ScreenHeader
        title="Friends"
        subtitle={list.status === "idle" ? `${list.items.length} friends` : undefined}
      />
      <div className="scroller">
        <div className="friends-list">
          {list.items.map((friend) => (
            <div className="friend-row" key={friend.name}>
              <button
                type="button"
                className="friend-main"
                data-ripple
                onClick={() => nav.openProfile(friend.name)}
              >
                <span className="avatar friend-circle" aria-hidden>
                  {friend.name.slice(0, 1)}
                </span>
                <span className="label">{friend.name}</span>
              </button>
              <button
                type="button"
                className="icon-btn friend-remove"
                aria-label={`Remove ${site.userLabel(friend.name)} from friends`}
                onClick={() =>
                  nav.openSheet((onClosed) => (
                    <ConfirmSheet
                      title={`Remove ${site.userLabel(friend.name)}?`}
                      message="They will be removed from your Reddit friends."
                      confirm="Remove"
                      onConfirm={() =>
                        void attempt(
                          () => runAction("unfriend", { name: friend.name }),
                          `Removed ${site.userLabel(friend.name)}`,
                        ).then((ok) => {
                          if (ok)
                            list.update((items) => items.filter((f) => f.name !== friend.name));
                        })
                      }
                      onClosed={onClosed}
                    />
                  ))
                }
              >
                <Icon name="removeCircle" />
              </button>
            </div>
          ))}
          <ListFooter
            status={list.status}
            error={list.error}
            count={list.items.length}
            hasMore={false}
            onMore={() => undefined}
            onRetry={list.reload}
            empty="You haven’t added any friends. Use Friend on someone’s profile."
          />
        </div>
      </div>
      <BottomBar actions={[{ icon: "refresh", label: "Re-sync", onClick: list.reload }]} />
    </>
  );
};

// ------------------------------------------------------------------ new post

const SwitchRow = ({
  label,
  value,
  onChange,
}: {
  label: string;
  value: boolean;
  onChange: (value: boolean) => void;
}) => (
  <button
    type="button"
    className="setting"
    role="switch"
    aria-checked={value}
    data-ripple
    onClick={() => onChange(!value)}
    style={{ width: "100%" }}
  >
    <span className="label">{label}</span>
    <span className={`switch${value ? " is-on" : ""}`} aria-hidden />
  </button>
);

type PostOptions = { sendreplies: boolean; nsfw: boolean; spoiler: boolean; resubmit: boolean };

const OptionsSheet = ({
  initial,
  onChange,
  onClosed,
}: {
  initial: PostOptions;
  onChange: (options: PostOptions) => void;
  onClosed: () => void;
}) => {
  const [options, setOptions] = useState(initial);
  const set = (key: keyof PostOptions) => (value: boolean) => {
    const next = { ...options, [key]: value };
    setOptions(next);
    onChange(next);
  };
  return (
    <Sheet title="Options" onClosed={onClosed}>
      {() => (
        <>
          <SwitchRow label="Send Replies to Inbox" value={options.sendreplies} onChange={set("sendreplies")} />
          <SwitchRow label="Mark as NSFW" value={options.nsfw} onChange={set("nsfw")} />
          <SwitchRow label="Mark as Spoiler" value={options.spoiler} onChange={set("spoiler")} />
          <SwitchRow label="Repost if already submitted?" value={options.resubmit} onChange={set("resubmit")} />
        </>
      )}
    </Sheet>
  );
};

type PostKind = "self" | "link" | "image";

/** Each community's post types, once asked for (undefined: unknown). */
const postTypesOf = new Map<string, Promise<PostTypes | undefined>>();

/**
 * Which posts `community` takes, by its about page, asked for once the name
 * has stopped changing; undefined while loading and when unknown.
 */
const usePostTypes = (community: string): PostTypes | undefined => {
  const [types, setTypes] = useState<PostTypes | undefined>();
  useEffect(() => {
    setTypes(undefined);
    if (!site.validCommunityName(community)) return;
    let live = true;
    const timer = window.setTimeout(() => {
      const key = community.toLowerCase();
      let request = postTypesOf.get(key);
      if (!request) {
        request = fetchAbout(community).then(
          ({ about }) => about.postTypes,
          () => undefined,
        );
        postTypesOf.set(key, request);
      }
      void request.then((value) => live && setTypes(value));
    }, 400);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [community]);
  return types;
};

/**
 * The post flairs `community` offers, asked for once the name has stopped
 * changing; empty while loading, when it has none or won't say.
 */
const useLinkFlairs = (community: string): PostFlair[] => {
  const [flairs, setFlairs] = useState<PostFlair[]>([]);
  useEffect(() => {
    setFlairs([]);
    if (!site.validCommunityName(community)) return;
    let live = true;
    const timer = window.setTimeout(() => {
      fetchLinkFlairs(community).then(
        (value) => live && setFlairs(value),
        () => undefined,
      );
    }, 400);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [community]);
  return flairs;
};

const POST_KINDS = [
  { value: "self", label: "Text", icon: "text", subtitle: "Text post" },
  { value: "link", label: "Link", icon: "link", subtitle: "Link post" },
  { value: "image", label: "Image", icon: "image", subtitle: "Image post" },
] as const;

const BODY_MAX = 40000;

export const SubmitScreen = ({
  sub,
  kind: initialKind = "self",
}: {
  sub?: string | undefined;
  kind?: "self" | "link" | undefined;
}) => {
  const nav = useNav();
  const [kind, setKind] = useState<PostKind>(initialKind);
  const account = useAccount();
  const [sr, setSr] = useState(sub ?? "");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [url, setUrl] = useState("");
  const [options, setOptions] = useState<PostOptions>({
    sendreplies: true,
    nsfw: false,
    spoiler: false,
    resubmit: false,
  });
  const [sending, setSending] = useState(false);
  const [bodyUploading, setBodyUploading] = useState(false);
  const assist = useWritingAssist({
    kind: "post", context: title, text: body, setText: setBody, maxLength: BODY_MAX,
    enabled: kind === "self", disabled: bodyUploading || sending,
  });
  const bodyField = useRef<HTMLTextAreaElement>(null);
  const bodyPicker = useRef<HTMLInputElement>(null);
  const latestBody = useRef(body);
  latestBody.current = body;
  const community = sr.trim().replace(/^\/?[rc]\/|^!/i, "");
  const types = usePostTypes(community);
  const flairs = useLinkFlairs(community);
  const [flairId, setFlairId] = useState("");
  const [flairText, setFlairText] = useState("");
  const flair = flairs.find((option) => option.id === flairId);
  const canImages = site.features.images.posts;
  const offered = POST_KINDS.filter(
    (option) =>
      (option.value !== "image" || canImages) &&
      (!types ||
        (option.value === "self"
          ? types.text
          : option.value === "link"
            ? types.links
            : types.images || types.galleries)),
  );
  // Several images make a gallery, where the site and community take them.
  const maxImages = site.features.galleries && types?.galleries !== false ? GALLERY_MAX : 1;
  const images = usePostImages(maxImages);
  const done = images.images.filter((image) => image.ref);
  const gallery = done.length > 1;

  // A community that doesn't take the chosen kind switches to one it does.
  useEffect(() => {
    if (offered.length && !offered.some((option) => option.value === kind))
      setKind(offered[0]!.value);
  }, [offered, kind]);

  const validUrl = /^https?:\/\/\S+\.\S+/i.test(url.trim());
  const imagesReady =
    done.length > 0 &&
    !images.uploading &&
    !images.failed &&
    (gallery
      ? done.length >= GALLERY_MIN && types?.galleries !== false
      : Boolean(done[0]?.url) && types?.images !== false);
  const ready =
    site.validCommunityName(community) &&
    title.trim().length > 0 &&
    (kind === "self" ? !bodyUploading && !assist.active : kind === "link" ? validUrl : imagesReady);

  const showRules = () =>
    nav.openSheet((onClosed) => <RulesSheet sub={community} onClosed={onClosed} />);

  /** Uploads an image for the body and puts its Markdown where the cursor was. */
  const attachToBody = (file: File | undefined) => {
    if (!file || bodyUploading) return;
    if (!IMAGE_TYPES.includes(file.type)) {
      toast("Attach a PNG, JPEG, GIF or WebP image.");
      return;
    }
    const el = bodyField.current;
    const at = [el?.selectionStart ?? body.length, el?.selectionEnd ?? body.length] as const;
    setBodyUploading(true);
    uploadImage(file)
      .then(({ markdown }) => {
        // The text as it is now; it may have changed during the upload.
        const current = latestBody.current;
        const before = current.slice(0, Math.min(at[0], current.length));
        const after = current.slice(Math.min(at[1], current.length)).replace(/^\n+/, "");
        const lead = !before || before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
        const next = `${before}${lead}${markdown}\n\n${after}`;
        if (next.length > BODY_MAX) toast("The post is too long to add the image.");
        else setBody(next);
      })
      .catch((error: unknown) =>
        toast(error instanceof Error ? error.message : `${site.name} could not take the image.`),
      )
      .finally(() => setBodyUploading(false));
  };

  const send = () => {
    if (!ready || sending) return;
    setSending(true);
    const common = {
      sr: community,
      ...(site.name === "Reddit" ? { viewer: account?.name } : {}),
      title: title.trim(),
      ...options,
      ...(flair
        ? {
            flair_id: flair.id,
            ...(flair.editable && flairText.trim() ? { flair_text: flairText.trim() } : {}),
          }
        : {}),
    };
    void attempt(async () => {
      const result =
        kind === "image" && gallery
          ? await runAction("submit_gallery", {
              ...common,
              items: done.map((image) => ({ id: image.ref })),
            })
          : await runAction("submit", {
              ...common,
              kind,
              ...(kind === "self"
                ? { text: body }
                : kind === "link"
                  ? { url: url.trim() }
                  : { url: done[0]!.url }),
            });
      nav.back();
      if (result.id) window.setTimeout(() => nav.openPost(result.id!), 380);
    }, "Posted").then(() => setSending(false));
  };

  const subtitle =
    kind === "image" && gallery
      ? "Gallery"
      : (POST_KINDS.find((option) => option.value === kind)?.subtitle ?? "");

  return (
    <>
      <ScreenHeader title="New Post" subtitle={subtitle} />
      <div className="scroller">
        <div className="compose-form has-bottom-bar">
          <div className="segmented" role="radiogroup" aria-label="Post type">
            {offered.map((option) => (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={kind === option.value}
                className={kind === option.value ? "is-selected" : ""}
                onClick={() => setKind(option.value)}
              >
                <Icon name={kind === option.value ? "check" : option.icon} />
                {option.label}
              </button>
            ))}
          </div>
          {types && !offered.length ? (
            <p className="sub-hint">{site.communityLabel(community)} doesn't take posts from OpenRelay.</p>
          ) : null}
          <div className="field-row">
            <Field icon="subreddit" label="Subreddit" prefix={site.communityLabel("")} value={sr} onChange={setSr} />
            <button
              type="button"
              className="btn is-tonal"
              disabled={!site.validCommunityName(community)}
              onClick={showRules}
            >
              <Icon name="book" />
              Rules
            </button>
          </div>
          <Field icon="text" label="Title" value={title} onChange={setTitle} max={300} />
          {flairs.length ? (
            <div className="field-row">
              <button
                type="button"
                className="btn is-tonal"
                onClick={() =>
                  nav.openSheet((onClosed) => (
                    <ChoiceSheet
                      title="Flair"
                      choices={[
                        { value: "", label: "No flair", icon: "close" },
                        ...flairs.map((option) => ({
                          value: option.id,
                          label: option.text || "(custom)",
                          icon: "category" as const,
                        })),
                      ]}
                      selected={flair?.id ?? ""}
                      onPick={(id) => {
                        setFlairId(id);
                        setFlairText(flairs.find((option) => option.id === id)?.text ?? "");
                      }}
                      onClosed={onClosed}
                    />
                  ))
                }
              >
                <Icon name="category" />
                Flair
              </button>
              {flair ? (
                flair.editable ? (
                  <Field label="Flair text" value={flairText} onChange={setFlairText} max={64} />
                ) : (
                  <FlairChip flair={flair} />
                )
              ) : null}
            </div>
          ) : null}
          {kind === "self" ? (
            <>
              <Field
                label="Text (optional)"
                value={body}
                onChange={setBody}
                multiline
                max={BODY_MAX}
                inputRef={bodyField}
              />
              {canImages || assist.toggle ? (
                <div className="post-body-tools">
                  {canImages && <>
                    <button
                      type="button"
                      className="btn is-text"
                      disabled={bodyUploading}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => bodyPicker.current?.click()}
                    >
                      <Icon name="image" />
                      {bodyUploading ? "Uploading…" : "Add image or GIF"}
                    </button>
                    <input
                      ref={bodyPicker}
                      type="file"
                      accept={IMAGE_TYPES.join(",")}
                      hidden
                      onChange={(event) => {
                        attachToBody(event.target.files?.[0]);
                        event.target.value = "";
                      }}
                    />
                  </>}
                  {assist.toggle}
                </div>
              ) : null}
              {assist.panel}
            </>
          ) : kind === "link" ? (
            <Field icon="link" label="Url" type="url" value={url} onChange={setUrl} />
          ) : (
            <>
              <PostImageGrid
                images={images.images}
                max={maxImages}
                onAdd={images.add}
                onRemove={images.remove}
              />
              {done.length === 1 && !done[0]!.url && !images.uploading ? (
                <p className="sub-hint">
                  {site.name} didn't say where it put the image. Add another to post a gallery, or
                  use a text post.
                </p>
              ) : maxImages > 1 && !images.images.length ? (
                <p className="sub-hint">Add one image, or several for a gallery.</p>
              ) : null}
            </>
          )}
        </div>
      </div>
      <BottomBar
        actions={[
          {
            icon: "tune",
            label: "Options",
            onClick: () =>
              nav.openSheet((onClosed) => (
                <OptionsSheet initial={options} onChange={setOptions} onClosed={onClosed} />
              )),
          },
        ]}
        fab={{ icon: "send", label: sending ? "Posting…" : "Post", onClick: send, disabled: !ready || sending }}
      />
    </>
  );
};

export const RulesSheet = ({ sub, onClosed }: { sub: string; onClosed: () => void }) => {
  const [rules, setRules] = useState<{ title: string; description: string }[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    fetchRules(sub)
      .then(setRules)
      .catch((err: unknown) => setError(err instanceof Error ? err.message : "Unavailable"));
  }, [sub]);
  return (
    <Sheet title={`${site.communityLabel(sub)} rules`} onClosed={onClosed}>
      {() => (
        <div className="about-body">
          {error ? (
            <p style={{ color: "var(--text-3)" }}>{error}</p>
          ) : !rules ? (
            <div className="spinner" />
          ) : !rules.length ? (
            <p style={{ color: "var(--text-3)" }}>This community has no posted rules.</p>
          ) : (
            <ol className="rules">
              {rules.map((rule, index) => (
                <li key={index}>
                  <strong>{rule.title}</strong>
                  {rule.description ? <ReaderMarkdown source={rule.description} /> : null}
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </Sheet>
  );
};

// ------------------------------------------------------------------ compose

export const ComposeScreen = ({
  to,
  subject,
}: {
  to?: string | undefined;
  subject?: string | undefined;
}) => {
  const nav = useNav();
  const [recipient, setRecipient] = useState(to ?? "");
  const viewer = useAccount()?.name;
  const [title, setTitle] = useState(subject ?? "");
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const toCommunity = site.features.modmail
    ? /^\/?r\/([A-Za-z0-9][A-Za-z0-9_]{1,20})$/i.exec(recipient.trim())
    : null;
  const name = toCommunity
    ? `/r/${toCommunity[1]}`
    : recipient.trim().replace(/^\/?u(?:ser)?\/|^@/i, "");
  const ready =
    (toCommunity || USER_RE.test(name)) && title.trim() && message.trim();

  const send = () => {
    if (!ready || sending) return;
    setSending(true);
    void attempt(async () => {
      await runAction("compose", {
        to: name, subject: title.trim(), text: message,
        ...(site.name === "Reddit" && toCommunity ? { viewer } : {}),
      });
      nav.back();
    }, "Message sent").then(() => setSending(false));
  };

  return (
    <>
      <ScreenHeader title="New Message" />
      <div className="scroller">
        <div className="compose-form">
          {toCommunity ? (
            <Field icon="modShield" label="Moderators of" value={recipient} onChange={setRecipient} />
          ) : (
            <Field icon="user" label="Username" prefix={site.userLabel("")} value={recipient} onChange={setRecipient} autoFocus={!to} />
          )}
          <Field icon="text" label="Title" value={title} onChange={setTitle} max={100} />
          <Field icon="mail" label="Message" value={message} onChange={setMessage} multiline max={10000} autoFocus={Boolean(to)} />
        </div>
      </div>
      <BottomBar
        actions={[]}
        fab={{ icon: "send", label: sending ? "Sending…" : "Send", onClick: send, disabled: !ready || sending }}
      />
    </>
  );
};

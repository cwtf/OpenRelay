/**
 * What OpenRelay needs from a site it reads (Reddit; later Lemmy). A provider
 * has two halves, one on each side of the page bridge:
 *
 * - a `PageProvider` in the content script, on the site's own origin, which
 *   answers the reader's bridge requests with the viewer's session, and is
 *   the only code that talks to the site; and
 * - a `ReaderProvider` in the reader frame, which turns what the screens ask
 *   for into bridge requests and the answers into the models in
 *   `shared/api.ts`.
 *
 * `hosts.ts` says which provider a page's URL belongs to.
 */
import type {
  AboutResponse,
  Account,
  CommentNode,
  ProfileSearchSort,
  CommentSort,
  Community,
  FeedResponse,
  FeedSort,
  Friend,
  InboxResponse,
  InboxSection,
  InitResponse,
  LinkTarget,
  ListingItem,
  ListingResponse,
  ModFilter,
  ModSection,
  Moderator,
  PageRoute,
  PostResponse,
  ProfileSection,
  ProfileSort,
  RepliesResponse,
  SearchSort,
  SubredditRule,
  PostFlair,
  Timeframe,
  UserAbout,
} from "../shared/api.ts";
import type { CommentQuery } from "./commentQuery.ts";
import type { SearchKind } from "./profileSearch.ts";

/** One request from the reader, as the bridge carries it. */
export type PageRequest = {
  action: string;
  path?: unknown;
  payload?: any;
};

export type PageProvider = {
  /** The site's name, as in the "Original Reddit" control. */
  name: string;
  /** The reader's starting point for a page, or `null` where it doesn't open. */
  parseRoute(href: string): PageRoute | null;
  /** A captcha or block page, where the reader must stay out of the way. */
  isGatePage(doc: Document): boolean;
  /**
   * Answers one bridge request. `active` says whether the reader is showing;
   * writes need it. Throws "Unsupported request" for anything else.
   */
  handle(request: PageRequest, active: boolean): Promise<unknown>;
};

/** What a site supports beyond reading; the reader hides the rest. */
export type ReaderFeatures = {
  /** Voting, replying, saving, subscribing and the other `runAction` writes. */
  writes: boolean;
  inbox: boolean;
  /** The drawer's Chats item, which opens the site's own chat page. */
  chat: boolean;
  /** Messages to a community's moderators (`/r/name` as the recipient). */
  modmail: boolean;
  friends: boolean;
  moderation: boolean;
  wiki: boolean;
  /** Restoring removed posts from Arctic Shift's Reddit archive. */
  archive: boolean;
  /**
   * Images and GIFs attached to replies and edits, to message replies, and
   * to new posts (an image post, and images in a text post's body).
   */
  images: { comments: boolean; messages: boolean; posts: boolean };
  /** Posts of several images (Reddit's galleries). */
  galleries: boolean;
};

/** A sidebar is partial. A null list indicates the page explicitly shows a signed-out viewer. */
export type Subscriptions = Community[] | { visible: Community[] | null };

export type ReaderProvider = {
  /** The site's name, as in "Sign in to Reddit". */
  name: string;
  features: ReaderFeatures;
  /** How the site writes a community's name: `r/name`, `c/name`. Feeds keep theirs. */
  communityLabel(name: string): string;
  /** Whether `name` is a community, not a feed like Home or Popular. */
  isCommunity(name: string): boolean;
  /** Whether a typed name could be a community's (`linux`, `linux@lemmy.ml`). */
  validCommunityName(name: string): boolean;
  /** How the site writes a username: `u/name`, `@name`. */
  userLabel(name: string): string;
  /** Where links relative to the site lead (`/c/linux`). */
  baseUrl: string;
  /**
   * Where a link leads, for a site that resolves its own; Reddit's links are
   * resolved by `client/lib/links.ts`.
   */
  resolveLink?(href: string): LinkTarget | null;
  /** A community's page on the site. */
  communityUrl(name: string): string;
  /** The site's sign-in page. */
  loginUrl: string;
  /** The site's own search page for a query, offered when the reader's search fails. */
  searchPageUrl(sub: string, q: string, sort: SearchSort): string;
  parseRoute(href: string): PageRoute | null;
  fetchInit(): Promise<InitResponse>;
  fetchFeed(
    sub: string,
    sort: FeedSort,
    t: Timeframe,
    after?: string | null,
  ): Promise<FeedResponse>;
  fetchSearch(
    sub: string,
    q: string,
    sort: SearchSort,
    after?: string | null,
  ): Promise<FeedResponse>;
  /** A post and its comments from the site (never a saved copy). */
  fetchPost(
    id: string,
    sort: CommentSort,
    limit: number,
    fresh: boolean,
  ): Promise<PostResponse>;
  fetchContext(
    id: string,
    comment: string,
    sort: CommentSort,
    context?: number,
  ): Promise<PostResponse>;
  fetchReplies(
    post: string,
    comment: string,
    sort: CommentSort,
    op: string,
  ): Promise<RepliesResponse>;
  fetchAbout(sub: string): Promise<AboutResponse>;
  fetchSubscriptions(): Promise<Subscriptions>;
  fetchAccount(): Promise<Account | null>;
  fetchUserAbout(name: string): Promise<UserAbout>;
  fetchUserListing(
    name: string,
    section: ProfileSection,
    sort: ProfileSort,
    t: Timeframe,
    after?: string | null,
  ): Promise<ListingResponse>;
  /** A page of one user's posts, or comments, that match a search. */
  searchUser(
    name: string,
    query: CommentQuery,
    kind: SearchKind,
    sort: ProfileSearchSort,
    after?: string | null,
  ): Promise<ListingResponse>;
  /**
   * Posts and comments by fullname as the site shows them now, in no set
   * order; missing ones are left out. For what the archive found. A
   * comment's `postId` lets the site look it up on its post's page.
   */
  fetchItemsById?(refs: { id: string; postId?: string }[]): Promise<ListingItem[]>;
  /** `limit`: items per page, for the inbox search (the site caps it). */
  fetchInbox(
    section: InboxSection,
    after?: string | null,
    limit?: number,
  ): Promise<InboxResponse>;
  fetchModListing(
    sub: string,
    section: ModSection,
    filter: ModFilter,
    after?: string | null,
  ): Promise<ListingResponse>;
  searchCommunities(text: string): Promise<Community[]>;
  fetchModerated(): Promise<string[]>;
  fetchFriends(): Promise<Friend[]>;
  fetchRules(sub: string): Promise<SubredditRule[]>;
  /** The post flairs a community offers for a new post. */
  fetchLinkFlairs(sub: string): Promise<PostFlair[]>;
  fetchModerators(sub: string): Promise<Moderator[]>;
  fetchWiki(sub: string): Promise<string>;
  /**
   * A validated write, performed by the page with the viewer's session.
   * `linked`: a reply went in with its `fallback` text (saved media as links),
   * because the site refused the media for `reason`.
   */
  runAction(
    op: string,
    args?: Record<string, unknown>,
  ): Promise<{ id?: string; url?: string; comment?: CommentNode; linked?: true; reason?: string }>;
  /**
   * Uploads an image for a reply or post, by the page with the viewer's
   * session. `markdown` embeds it; `ref` is the ID or URL that Markdown
   * refers to (a gallery's item); `url` is where the image is, for an image
   * post, when the site said.
   */
  uploadImage(file: Blob): Promise<{ markdown: string; ref: string; url?: string }>;
  /**
   * The signed-in account's muted communities on the site itself, for a site
   * that keeps such a list (Reddit). `partial`: the site has more than it listed.
   */
  siteMutes?: {
    list(): Promise<{ names: string[]; partial: boolean }>;
    mute(name: string, muted: boolean): Promise<void>;
  };
};

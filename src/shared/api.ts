// Types shared by the extension's page script and the reader.

export type FeedSort = "hot" | "new" | "top" | "rising" | "controversial";
export type Timeframe = "hour" | "day" | "week" | "month" | "year" | "all";
export type CommentSort =
  "confidence" | "top" | "new" | "controversial" | "old" | "qa";
export type SearchSort = "relevance" | "hot" | "top" | "new" | "comments";

export const FEED_SORTS: readonly FeedSort[] = [
  "hot",
  "new",
  "top",
  "rising",
  "controversial",
];
export const TIMEFRAMES: readonly Timeframe[] = [
  "hour",
  "day",
  "week",
  "month",
  "year",
  "all",
];
export const COMMENT_SORTS: readonly CommentSort[] = [
  "confidence",
  "top",
  "new",
  "controversial",
  "old",
  "qa",
];

export type ImageRef = {
  url: string;
  width: number;
  height: number;
};

/**
 * An image a Markdown body refers to by ID instead of URL, such as
 * `![gif](giphy|<id>)` or an uploaded `![img](<id>)`.
 */
export type InlineMedia = ImageRef & {
  /** Silent looping MP4 of an animated image. */
  mp4?: string;
  /** Stream of a video posted in a comment; `url` is then its player page. */
  hls?: string;
};

export type Flair = {
  text: string;
  /** Background colour as provided by Reddit (may be empty). */
  background?: string;
  /** Reddit tells us whether the flair text should be light or dark. */
  tone?: "light" | "dark";
};

export type VideoSource = {
  mp4?: string;
  hls?: string;
  width: number;
  height: number;
  duration?: number;
  isGif: boolean;
};

export type PollChoice = { text: string; votes?: number };

export type PostMedia =
  | { kind: "self" }
  | { kind: "image"; image: ImageRef; animated: boolean }
  | { kind: "gallery"; items: ImageRef[] }
  | { kind: "video"; video: VideoSource; poster?: ImageRef }
  | {
      kind: "embed";
      provider: string;
      title?: string;
      poster?: ImageRef;
      url: string;
    }
  | { kind: "link"; url: string; domain: string; poster?: ImageRef }
  | {
      kind: "poll";
      choices: PollChoice[];
      totalVotes?: number;
      endsAt?: number;
    };

export type Distinguished = "moderator" | "admin";

/** The signed-in viewer's vote: 1 up, -1 down, 0 none. */
export type ViewerVote = -1 | 0 | 1;

/** Moderation details, present only in moderator listings. */
export type ModInfo = {
  /** "n: reason" for user reports, "u/mod: reason" for moderator reports. */
  reports: string[];
  state?: "approved" | "removed" | "spam";
};

export type PostSummary = {
  privateCommunity?: true;
  id: string;
  title: string;
  author: string;
  subreddit: string;
  permalink: string;
  url: string;
  domain: string;
  createdAt: number;
  score: number;
  /** Set while the community hides new scores; `score` is then a placeholder. */
  scoreHidden?: true;
  /** Share of votes that are upvotes (0–1), when the site reports it. */
  upvoteRatio?: number;
  comments: number;
  /** Linked HTML crosspost previews can omit the comment count. */
  commentsUnknown?: true;
  nsfw: boolean;
  spoiler: boolean;
  stickied: boolean;
  locked: boolean;
  archived: boolean;
  edited: boolean;
  crosspost: boolean;
  /** The crossposted original, from `crosspost_parent_list`. */
  crosspostParent?: PostSummary;
  distinguished?: Distinguished;
  flair?: Flair;
  authorFlair?: Flair;
  /** Plain-text excerpt of a self post body. */
  excerpt?: string;
  thumb?: ImageRef;
  media: PostMedia;
  /** Present when Reddit reports the signed-in viewer's vote. */
  vote?: ViewerVote;
  /** Whether the signed-in viewer saved it, when Reddit reports it. */
  saved?: boolean;
  mod?: ModInfo;
  /** Who removed it, when Reddit shows it as removed or deleted. */
  removed?: Removal;
};

/** Moderators (AutoModerator included), Reddit itself, or the author. */
export type Removal = "mods" | "reddit" | "author";

export type PostDetail = PostSummary & {
  /** Raw Reddit markdown body for self posts. */
  body?: string;
  /** When the archive captured it, on a copy restored from the archive. */
  capturedAt?: number;
  /** Plain text from an inert Wayback capture, never rendered as Markdown. */
  waybackAt?: number;
};

export type CommentNode = {
  id: string;
  parentId: string;
  author: string;
  body: string;
  score: number;
  /** Set while the community hides new scores; `score` is then a placeholder. */
  scoreHidden?: true;
  createdAt: number;
  edited: boolean;
  stickied: boolean;
  locked: boolean;
  isSubmitter: boolean;
  /** Many upvotes and many downvotes: Reddit's `controversiality`. */
  controversial?: boolean;
  distinguished?: Distinguished;
  authorFlair?: Flair;
  permalink: string;
  replies: CommentNode[];
  /** True when Reddit reports more replies that were not included. */
  moreReplies: boolean;
  /** Media the body refers to by ID, keyed by that ID. */
  media?: Record<string, InlineMedia>;
  /** Present when Reddit reports the signed-in viewer's vote. */
  vote?: ViewerVote;
  /** Set when Reddit shows the body as "[removed]" or "[deleted]". */
  removed?: Removal;
  /** "restored": the body and author come from the archive; "missing": the
   *  archive has no copy. */
  archive?: "restored" | "missing";
  waybackAt?: number;
};

/** A comment shown outside its thread (profiles, moderator queues). */
export type ListingComment = {
  privateCommunity?: true;
  id: string;
  author: string;
  body: string;
  score: number;
  /** Set while the community hides new scores; `score` is then a placeholder. */
  scoreHidden?: true;
  createdAt: number;
  subreddit: string;
  postId: string;
  postTitle: string;
  permalink: string;
  vote?: ViewerVote;
  mod?: ModInfo;
  media?: Record<string, InlineMedia>;
};

/** A profile or moderator listing entry. */
export type ListingItem =
  | { type: "post"; post: PostSummary }
  | { type: "comment"; comment: ListingComment };

export type ListingResponse = { items: ListingItem[]; after: string | null };

export type InboxKind =
  | "message"
  | "comment_reply"
  | "post_reply"
  | "mention"
  | "mod_message";

export type InboxItem = {
  /** Fullname: `t4_` for messages, `t1_` for comment notifications. */
  id: string;
  kind: InboxKind;
  subject: string;
  body: string;
  author: string;
  recipient: string;
  createdAt: number;
  unread: boolean;
  subreddit?: string;
  /** Post the comment notification belongs to, and its context link. */
  postId?: string;
  context?: string;
  replies: number;
};

export type InboxResponse = { items: InboxItem[]; after: string | null };

export type UserAbout = {
  name: string;
  bio?: string;
  icon?: string;
  /** Reddit's scores; Lemmy keeps none and counts posts and comments instead. */
  linkKarma?: number;
  commentKarma?: number;
  postCount?: number;
  commentCount?: number;
  createdAt: number;
  isFriend: boolean;
  suspended: boolean;
};

export type Friend = { name: string; addedAt: number };

export type SubredditRule = { title: string; description: string };
/** A post flair a community offers; `editable` lets the poster change its text. */
export type PostFlair = Flair & { id: string; editable: boolean };

export type Moderator = { name: string; since: number; permissions: string[] };

/** Which posts a community takes. */
export type PostTypes = { text: boolean; links: boolean; images: boolean; galleries: boolean };

export type SubredditAbout = {
  name: string;
  title?: string;
  /** Community icon, when Reddit provides one. */
  icon?: string;
  /** Header banner image. */
  banner?: string;
  /** Full sidebar Markdown (old Reddit's "description"). */
  sidebar?: string;
  /** Whether the signed-in viewer subscribes; absent when unknown. */
  subscribed?: boolean;
  /**
   * What comments here may embed (Reddit's `allowed_media_in_comments`:
   * `giphy`, `static`, `animated`, `expression`); absent when unknown.
   */
  commentMedia?: string[];
  /** Which posts the community takes; absent when unknown (all of them). */
  postTypes?: PostTypes;
  /** How long new comments' scores stay hidden (`comment_score_hide_mins`), when set. */
  scoreHideMinutes?: number;
  description?: string;
  subscribers?: number;
  active?: number;
  nsfw: boolean;
  createdAt?: number;
};

/** A community the signed-in viewer subscribes to. */
export type Community = {
  name: string;
  /** Community icon, when Reddit provides one. */
  icon?: string;
  /** Community key colour (hex), used behind the letter fallback. */
  color?: string;
  subscribers?: number;
  nsfw: boolean;
  /** Whether the viewer subscribes, when Reddit reports it (search results). */
  subscribed?: boolean;
};

/** The signed-in Reddit account, as far as the reader needs it. */
export type Account = {
  name: string;
  /** Displayed by the current page, insufficient for managing saved sign-ins. */
  fromPage?: true;
  icon?: string;
  /** Moderates at least one community. */
  isMod?: boolean;
  /** Unread inbox items. */
  inboxCount?: number;
  /** Unread chats, as new Reddit's page showed them when it loaded. */
  chatCount?: number;
};

export type Prefs = {
  theme: "system" | "dark" | "black" | "light";
  layout: "cards" | "compact" | "list";
  textScale: number;
  commentColors: "muted" | "vivid" | "mono";
  commentSort: CommentSort;
  blurNsfw: boolean;
  blurSpoilers: boolean;
  reduceMotion: boolean;
  autoplayGifs: boolean;
  /** Load comment GIFs from Giphy when Reddit has no copy of them. */
  giphyGifs: boolean;
  keepSavedCopies: boolean;
  showThumbnails: boolean;
  /** Relay's "Compact Crosspost Layout": one link to the original instead of its card. */
  compactCrossposts: boolean;
  /** Hide posts you've read from feeds; the feed's "Hide read" button overrides it per feed. */
  hideRead: boolean;
  markReadOnMediaOpen: boolean;
  /** Also mark posts read once they scroll off the top of a feed. */
  markReadOnScroll: boolean;
  /** Relay's tablet setting: single or dual pane, per orientation. */
  paneModePortrait: "auto" | "single" | "dual";
  paneModeLandscape: "auto" | "single" | "dual";
  /** Save images with posts saved for offline reading. */
  offlineImages: boolean;
  /** Save Reddit videos (with their sound) with posts saved for offline reading. */
  offlineVideos: boolean;
  /** How many posts "Save feed for offline" saves at a time. */
  offlineFeedCount: number;
  /**
   * Open other sites' links inside the app (a Custom Tab on Android, a view
   * over the reader on the desktop) instead of the system browser. The host
   * reads it from the saved prefs; only hosts with `ReaderHost.inAppLinks`.
   */
  linksInApp: boolean;
  /** Load the next top-level comments when the list nears its end. */
  autoLoadComments: boolean;
  /** Open threads with top-level comments collapsed (not a comment's context). */
  collapseComments: boolean;
};

export const DEFAULT_PREFS: Prefs = {
  theme: "system",
  layout: "cards",
  textScale: 1,
  commentColors: "muted",
  commentSort: "confidence",
  blurNsfw: true,
  blurSpoilers: true,
  reduceMotion: false,
  autoplayGifs: true,
  giphyGifs: true,
  keepSavedCopies: true,
  showThumbnails: true,
  compactCrossposts: false,
  hideRead: false,
  markReadOnMediaOpen: true,
  markReadOnScroll: false,
  paneModePortrait: "auto",
  paneModeLandscape: "auto",
  offlineImages: true,
  offlineVideos: true,
  offlineFeedCount: 25,
  linksInApp: true,
  autoLoadComments: true,
  collapseComments: true,
};

export type InitResponse = {
  subreddit: string;
  username: string | null;
  loggedIn: boolean;
  featured: string[];
  defaultSort: FeedSort;
};

export type FeedResponse = {
  posts: PostSummary[];
  after: string | null;
};

export type PostResponse = {
  notice?: string;
  post: PostDetail;
  comments: CommentNode[];
  moreComments: boolean;
};

export type RepliesResponse = {
  /** Fresh replies of the requested comment (or top-level comments). */
  replies: CommentNode[];
  more: boolean;
};

export type AboutResponse = { about: SubredditAbout };

export type ReplyRequest = { parentId: string; text: string };
export type ReplyResponse = { comment: CommentNode };

export type ApiError = { status: "error"; message: string };

/** Where the reader starts for a page: its feed, post or search. */
export type PageRoute = {
  sub: string;
  sort: FeedSort;
  timeframe: Timeframe;
  postId?: string;
  /** The linked comment (`t1_…`) a post URL opens at. */
  commentId?: string;
  commentSort?: string;
  query?: string;
  searchSort?: string;
};

export type ProfileSection =
  | "overview"
  | "comments"
  | "submitted"
  | "upvoted"
  | "downvoted"
  | "hidden"
  | "saved";
export type ProfileSort = "new" | "hot" | "top" | "controversial";
/** The orders a search of a user's comments offers. */
export type ProfileSearchSort = "relevance" | "new" | "top";
export type InboxSection =
  | "inbox"
  | "unread"
  | "messages"
  | "comments"
  | "selfreply"
  | "sent"
  | "mentions"
  | "moderator"
  | "moderator/unread";
export type ModSection = "modqueue" | "reports" | "spam" | "edited" | "unmoderated";
export type ModFilter = "all" | "links" | "comments";

/** Where a link leads: a post or community in the reader, or elsewhere. */
export type LinkTarget =
  | { kind: "post"; id: string; comment?: string }
  | { kind: "sub"; name: string }
  | { kind: "external"; url: string };

/** A request the site refused or answered with something unusable. */
export class ApiFailure extends Error {
  status: number;
  constructor(message: string, status = 0) {
    super(message);
    this.status = status;
  }
}

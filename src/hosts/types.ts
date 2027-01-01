/**
 * What OpenRelay needs from the app that runs it. The browser extension gets
 * these from the `chrome.*` APIs (see `reader.ts` and `page.ts`). A wrapper
 * app (Android WebView, Electron) instead defines a global object before
 * OpenRelay's scripts run:
 *
 * - `openRelayReaderHost` (a `ReaderHost`) in the reader frame only, and
 * - `openRelayPageHost` (a `PageHost`) in the Reddit page, before `content.js`.
 *
 * Every method is async so a host can answer over a message channel.
 */

/** Key/value storage that survives restarts. Values are JSON-compatible. */
export type HostStorage = {
  /** Every stored entry. */
  getAll(): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string[]): Promise<void>;
  /** Changes saved by another reader (another tab or window), if any. */
  onChanged?(
    listener: (changes: Record<string, { newValue?: unknown }>) => void,
  ): void;
};

/**
 * Posts saved for offline reading. Kept apart from `HostStorage`, which is
 * read whole at start, and read one entry at a time. Keys match
 * `OFFLINE_KEY`; values are JSON-compatible. A missing entry reads as
 * `undefined`.
 */
export type OfflineStore = {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  remove(keys: string[]): Promise<void>;
};

/** Offline keys are safe as file names: `index`, `post:t3_abc123`. */
export const OFFLINE_KEY = /^[a-z]+(?::[A-Za-z0-9_]{1,40})?$/;

/**
 * Reddit's image hosts. Images on them are saved with offline posts, fetched
 * by the host because they don't allow the reader to fetch them (no CORS).
 */
export const MEDIA_HOSTS: readonly string[] = [
  "i.redd.it",
  "preview.redd.it",
  "external-preview.redd.it",
  "a.thumbs.redditmedia.com",
  "b.thumbs.redditmedia.com",
];
/** Larger files aren't saved. */
export const MEDIA_MAX_BYTES = 10 * 1024 * 1024;

/** A fetched file: its media type and its bytes as base64. */
export type MediaFile = { type: string; data: string };

/**
 * Fetches an image from `MEDIA_HOSTS` (https only, at most `MEDIA_MAX_BYTES`,
 * without cookies), rejecting anything else.
 */
export type MediaFetcher = { fetch(url: string): Promise<MediaFile> };

/** A file to save: a remote URL, or bytes the reader built (a video with sound). */
export type SaveFile =
  | { url: string; filename?: string }
  | { data: Uint8Array; filename: string; type: string };

export type Downloads = { save(file: SaveFile): Promise<void> };

/**
 * Running OpenRelay on the Lemmy instances the viewer added, as it runs on
 * Reddit. Host names are bare (`lemmy.world`), already checked.
 */
export type InstanceAccess = {
  /**
   * Asks for access to an instance. Call it straight from the click handler,
   * before awaiting anything: the browser's prompt needs the user gesture.
   */
  allow(host: string): Promise<"granted" | "declined">;
  /** Gives up access to an instance the viewer removed. */
  forget(host: string): Promise<void>;
  /** Runs OpenRelay on exactly those of `hosts` it has access to. */
  sync(hosts: string[]): Promise<void>;
};

/**
 * Saved sign-ins, one per account, for switching accounts. The host copies a
 * site's cookies under an account name and puts them back on switch; the
 * reader sees only names, never cookie values. `site` is a bare host name:
 * one of Reddit's (its cookies are the whole `reddit.com` domain) or a listed
 * Lemmy instance. The host refuses any other site and any name that doesn't
 * match `ACCOUNT_NAME`.
 */
export type AccountSessions = {
  /**
   * Asks for cookie access to `site`. Call it straight from the click
   * handler, before awaiting anything: the browser's prompt needs the user
   * gesture. Hosts that own their cookies answer "granted".
   */
  allow(site: string): Promise<"granted" | "declined">;
  /** Copies the site's current cookies under `name`, replacing an older copy. */
  save(site: string, name: string): Promise<void>;
  /** Replaces the site's cookies with the copy saved under `name`; false if there's none. */
  restore(site: string, name: string): Promise<boolean>;
  /** Removes the site's cookies, which signs this browser out of it. */
  clear(site: string): Promise<void>;
  /** Deletes the copy saved under `name`. */
  forget(site: string, name: string): Promise<void>;
  /** Deletes every copy saved for the site and gives cookie access back. */
  revoke?(site: string): Promise<void>;
};

/** Account names a host keeps a sign-in for (Reddit's and Lemmy's). */
export const ACCOUNT_NAME = /^[\w-]{1,64}$/;

/**
 * Inbox notifications the host checks for by itself, in the background, with
 * the signed-in sessions it already has (Android only; there's no push server).
 */
export type InboxNotifications = {
  /** On, and the system still lets the host notify. */
  enabled(): Promise<boolean>;
  /** Turns them on, asking for the system's permission first if needed. */
  enable(): Promise<"granted" | "declined">;
  disable(): Promise<void>;
};

/** Storage services muted communities and saved media can be synced through. */
export type CloudProvider = "google" | "microsoft" | "dropbox" | "github";
export const CLOUD_PROVIDERS: readonly CloudProvider[] = ["google", "microsoft", "dropbox", "github"];

/**
 * The only addresses `CloudAuth.post` sends to: the services' token
 * endpoints, and GitHub's device sign-in (which allows no cross-origin
 * requests). The wrapper apps keep the same list.
 */
export const CLOUD_POST_URLS: readonly string[] = [
  "https://oauth2.googleapis.com/token",
  "https://login.microsoftonline.com/common/oauth2/v2.0/token",
  "https://api.dropboxapi.com/oauth2/token",
  "https://github.com/login/device/code",
  "https://github.com/login/oauth/access_token",
];

/**
 * Signing in to a storage service for cloud sync. The reader runs the OAuth
 * flows (`lib/cloudAuth.ts`); the host opens the sign-in page, sends the
 * requests the reader can't, and keeps each service's tokens. Tokens are
 * never put in `HostStorage`.
 */
export type CloudAuth = {
  /**
   * How sign-in comes back, which picks the service's client:
   * `extension` (`identity.launchWebAuthFlow`), `loopback` (a local port,
   * the desktop app) or `app` (the Android app's own address).
   */
  kind: "extension" | "loopback" | "app";
  /**
   * Asks for what signing in to `provider` needs (the extension's `identity`
   * permission, and access to github.com). Call it straight from the click
   * handler: the browser's prompt needs the user gesture.
   */
  allow(provider: CloudProvider): Promise<"granted" | "declined">;
  /** Where the service sends the viewer back to. */
  redirectUri(): Promise<string>;
  /**
   * Opens the service's sign-in page at `url` and resolves with the address
   * it sent the viewer back to (starting with `redirectUri()`), or null if
   * the viewer closed it. `interactive: false` must not show anything: it
   * resolves null when the service would need to ask.
   */
  signIn(url: string, interactive: boolean): Promise<string | null>;
  /** POSTs a form to one of `CLOUD_POST_URLS`; anything else is refused. */
  post(url: string, form: Record<string, string>): Promise<{ status: number; body: string }>;
  /** Local credentials, separate from synced reader settings. */
  secrets: {
    get(provider: CloudProvider | "ai"): Promise<string | null>;
    set(provider: CloudProvider | "ai", value: string): Promise<void>;
    remove(provider: CloudProvider | "ai"): Promise<void>;
  };
};

/** The sync file in a synced folder, as `SyncFolder` reads it. */
export const SYNC_FOLDER_FILE = "openrelay-sync.json";

/**
 * Cloud sync through a folder the viewer picks, which their own Dropbox,
 * OneDrive, Google Drive or Syncthing app keeps in sync: no sign-in, and
 * OpenRelay contacts no service. The host restricts file names to
 * `SYNC_FOLDER_FILE` and OpenRelay's media index and numbered parts. `version` is the file's content hash;
 * a write with an `ifVersion` the file no longer has answers "conflict".
 * Methods reject with `Error("folder-missing")` when the folder can't be
 * reached any more (moved, or access taken back).
 */
export type SyncFolder = {
  /** Shows the system's folder picker. Call it from the click handler. Null if cancelled. */
  pick(): Promise<{ name: string } | null>;
  read(media?: string): Promise<{ text: string; version: string } | null>;
  /** `ifVersion` null: only if there's no file yet. */
  write(text: string, ifVersion: string | null, media?: string): Promise<"ok" | "conflict">;
  remove(media?: string): Promise<void>;
  /** Forgets the folder (and gives up access to it). */
  forget(): Promise<void>;
};

/**
 * A message channel between the reader and the Reddit page, for a host that
 * shows the reader outside the page (see `PageHost.readerView`). It carries the
 * same `openrelay:*` messages as the iframe's `postMessage`; the host checks
 * both ends' origins.
 */
export type HostChannel = {
  post(message: unknown): void;
  onMessage(listener: (message: unknown) => void): void;
};

/**
 * The reader shown by the host itself, over the page, instead of in an iframe
 * the content script adds. Android needs this: Reddit's CSP `frame-src` blocks
 * the reader's origin, and a WebView can't exempt a frame from it.
 */
export type ReaderView = HostChannel & {
  /** Loads the reader with this hash (as `readerUrl` would), still hidden. */
  open(hash: string): void;
  /** Shows or hides the reader that's already open. */
  setVisible(visible: boolean): void;
  /** Unloads the reader. */
  close(): void;
  /** The host's own "Original Reddit" control was used. */
  onExit(listener: () => void): void;
};

export type ReaderHost = {
  /** The reader attaches cancellation locally. AbortSignals cannot cross native bridges. */
  nativeWeb?: {
    search(id: string, query: string): Promise<import("../shared/webSearch.ts").WebResult[]>;
    read(id: string, url: string): Promise<string>;
    cancel(id: string): Promise<void>;
  };
  /** Extensions request individual host grants during the user's click. */
  web?: {
    allow(): Promise<boolean>;
    search(query: string, signal: AbortSignal, onChallenge: () => void): Promise<import("../shared/webSearch.ts").WebResult[]>;
    read(url: string, signal: AbortSignal): Promise<string>;
  };
  /** A reliable on-device language hint, when the host provides one. */
  detectLanguage?(text: string): Promise<string | undefined>;
  /** The extension needs a user gesture. Native readers fetch the replay outside the WebView. */
  allowWayback?(): Promise<boolean>;
  fetchWayback?(url: string): Promise<string>;
  /** Only the extension needs a per-origin grant. Native apps post outside the WebView. */
  allowAI?(origin: string): Promise<boolean>;
  /** A null body requests the model list via GET. */
  postAI?(url: string, key: string, body: string | null): Promise<{ status: number; body: string }>;
  /** Shown in diagnostics only. */
  name: string;
  /**
   * The channel to the Reddit page when the host shows the reader itself.
   * Without one, the reader is in an iframe and uses `window.parent`.
   */
  channel?: HostChannel;
  /** `null` falls back to the frame's `localStorage` when it has one. */
  storage: HostStorage | null;
  /** Absent or `null` when the host can't keep posts for offline reading. */
  offline?: OfflineStore | null;
  /**
   * Access to fetching images for offline posts. As with `downloads`, call
   * it straight from the click handler: the extension asks for permission.
   * Absent when the host can't fetch them.
   */
  media?(): Promise<MediaFetcher | "declined" | "unavailable">;
  /**
   * Access to saving files. Call it straight from the click handler, before
   * awaiting anything: Chrome's permission prompt needs the user gesture.
   * Resolves to "declined" if the user refused, "unavailable" if the host
   * can't save files.
   */
  downloads(): Promise<Downloads | "declined" | "unavailable">;
  /**
   * Absent when the host can't run OpenRelay on Lemmy instances; they then
   * open in the instance's own web app.
   */
  instances?: InstanceAccess;
  /** Absent when the host can't switch accounts; the drawer then lists none. */
  accounts?: AccountSessions;
  /**
   * The host can show other sites' links inside the app. It reads the
   * choice from the reader's saved prefs (`linksInApp` under
   * `openrelay:prefs`) when a link opens; Settings offers it only when set.
   */
  inAppLinks?: boolean;
  /** Absent when the host can't notify; Settings then leaves the option out. */
  notifications?: InboxNotifications;
  /** Absent when the host can't sign in to storage services; Settings then has no Sync. */
  cloud?: CloudAuth;
  /** Absent when the host can't keep a picked folder (the browser extension). */
  syncFolder?: SyncFolder;
  /**
   * The host's own back control (Android's back gesture), for a host whose
   * back doesn't reach the reader's history. The listener returns whether the
   * reader went back; if not, the host does its own back. A later call
   * replaces the listener.
   */
  onBack?(listener: () => boolean): void;
  /**
   * The offline reader's "Try Reddit": closes the reader and loads the site
   * again. Absent when the reader can just navigate there itself.
   */
  leaveOffline?(): void;
};

export type PageHost = {
  /** Where the reader is served, with the given hash appended. */
  readerUrl(hash: string): string;
  /** The toolbar button / menu item that shows or hides the reader. */
  onToggle(listener: () => void): void;
  /** Set when the host shows the reader itself; otherwise it's an iframe. */
  readerView?: ReaderView;
};

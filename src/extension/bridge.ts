import { readerHost } from "../hosts/reader";
import { providerOf } from "../providers/hosts";
import type { ImagePayload } from "../providers/upload";

const params = new URLSearchParams(location.hash.slice(1));
const source = params.get("source");
/**
 * Opened without Reddit (`#offline`), by the host, to read saved posts: there
 * is no page to ask, so every request fails at once.
 */
export const offlineMode = params.has("offline");
export const pageUrl = new URL(source || "https://www.reddit.com/");
if (!providerOf(pageUrl)) throw new Error("Invalid source page");
const siteName = providerOf(pageUrl) === "lemmy" ? "Lemmy" : "Reddit";
let nextId = 0;
const pending = new Map<
  number,
  {
    resolve: (value: any) => void;
    reject: (error: Error) => void;
    timer: number;
  }
>();
// The host's channel when it shows the reader itself, otherwise the parent page.
const channel = readerHost().channel;
const toPage = (message: unknown): void => {
  if (offlineMode) return;
  if (channel) channel.post(message);
  else window.parent.postMessage(message, pageUrl.origin);
};
if (channel) channel.onMessage(receive);
else
  window.addEventListener("message", (event) => {
    if (event.source === window.parent && event.origin === pageUrl.origin)
      receive(event.data);
  });
function receive(data: any) {
  if (data?.type !== "openrelay:response") return;
  const task = pending.get(data.id);
  if (!task) return;
  pending.delete(data.id);
  clearTimeout(task.timer);
  // The reader loads straight from disk, but Chrome keeps the old page script
  // until the extension is reloaded, so newer requests are rejected.
  if (data.error === "Unsupported request")
    task.reject(
      new Error(
        "OpenRelay was updated. Reload it in chrome://extensions, then refresh this Reddit tab.",
      ),
    );
  else if (data.error) task.reject(new Error(String(data.error)));
  else task.resolve(data.value);
}
/** The tray's "Original" button: hide the reader and show the site's own page. */
export const exitToSite = (): void => toPage({ type: "openrelay:exit" });
export function bridge<T>(
  action:
    | "snapshot"
    | "communities"
    | "membership"
    | "listing-page"
    | "post-flairs"
    | "json"
    | "search-page"
    | "html"
    | "vote"
    | "vote-status"
    | "me"
    | "action"
    | "upload"
    | "muted"
    | "navigate",
  path?: string,
  payload?: {
    thingId?: string;
    direction?: number;
    current?: number;
    ids?: string[];
    op?: string;
    args?: Record<string, unknown>;
    file?: ImagePayload;
    cursor?: string;
    /** `muted`: a community to mute or unmute. */
    name?: string;
    /** `search-page`: read comment results instead of posts. */
    kind?: "comments";
  },
  /** How long the page gets to answer; uploads take longer. */
  timeout = 22000,
): Promise<T> {
  if (offlineMode)
    return Promise.reject(new Error("You're offline. Open Reddit to do this."));
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      pending.delete(id);
      reject(
        new Error(`${siteName} did not respond. Use Original ${siteName} or try again.`),
      );
    }, timeout);
    pending.set(id, { resolve, reject, timer });
    toPage({ type: "openrelay:request", id, action, path, payload });
  });
}

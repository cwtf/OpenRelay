/**
 * The sites the drawer's source switcher can send the tab to: Reddit, or a
 * Lemmy instance the viewer added. Switching loads that site's front page in
 * the tab; the hybrid feed's Lemmy posts, communities and users also open
 * on their instance, and the drawer's Chats item opens Reddit's chat. The
 * reader can't send the tab anywhere else.
 */

export const REDDIT_HOME = "https://www.reddit.com/";
/** Where adding an account signs in, in the tab whose sign-in was just cleared. */
export const REDDIT_LOGIN = "https://www.reddit.com/login/";
/** Reddit's chat, which OpenRelay leaves to Reddit (its content script doesn't run there). */
export const REDDIT_CHAT = "https://chat.reddit.com/";

/**
 * The Lemmy instances listed until the viewer changes the list. Removing one
 * keeps it removed. (The desktop and Android apps keep the same default.)
 */
export const DEFAULT_INSTANCES: readonly string[] = ["lemmy.world"];

const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

const isReddit = (host: string): boolean =>
  host === "reddit.com" || host.endsWith(".reddit.com");

/**
 * The host name of a Lemmy instance typed as `lemmy.world`,
 * `https://lemmy.world/c/memes` or `!memes@lemmy.world`; `null` if it isn't
 * a public https host name (no port, IP address or Reddit).
 */
export function instanceHost(input: string): string | null {
  let text = input.trim().toLowerCase();
  const handle = /^[!@][^@\s]+@([^@\s/]+)$/.exec(text);
  if (handle) text = handle[1]!;
  if (/^[a-z][a-z0-9+.-]*:\/\//.test(text) && !text.startsWith("https://"))
    return null;
  let url: URL;
  try {
    url = new URL(text.startsWith("https://") ? text : "https://" + text);
  } catch {
    return null;
  }
  const host = url.hostname;
  const labels = host.split(".");
  if (
    url.port ||
    url.username ||
    url.password ||
    host.length > 253 ||
    labels.length < 2 ||
    !labels.every((label) => LABEL.test(label)) ||
    /^\d+$/.test(labels.at(-1)!) ||
    isReddit(host)
  )
    return null;
  return host;
}

/** An instance's front page. */
export const instanceHome = (host: string): string => `https://${host}/`;

/** An instance's front page, its sign-in page, a post or comment, or a community or user. */
const INSTANCE_PAGE =
  /^\/(?:|login|(?:post|comment)\/\d{1,12}|[cu]\/[A-Za-z0-9_]{1,50}(?:@[a-z0-9.-]{1,253})?)$/;

/**
 * `value` if the reader may send the tab there: Reddit's front page, sign-in
 * page or chat, or a page `INSTANCE_PAGE` allows on a host `instanceHost`
 * accepts. Otherwise `null`.
 */
export function sourceUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 300) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (
    url.protocol !== "https:" ||
    url.search ||
    url.hash ||
    url.username ||
    url.password ||
    url.port
  )
    return null;
  if (url.href === REDDIT_HOME || url.href === REDDIT_LOGIN || url.href === REDDIT_CHAT)
    return url.href;
  return instanceHost(url.hostname) === url.hostname && INSTANCE_PAGE.test(url.pathname)
    ? url.href
    : null;
}

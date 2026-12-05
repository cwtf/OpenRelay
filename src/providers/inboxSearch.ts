/**
 * Searching the inbox. Neither Reddit nor Lemmy can search an inbox, so the
 * reader reads it a page at a time (the same read-only listing the Inbox
 * shows, never marking anything read) and keeps what matches. These are the
 * pure parts: which listing a search reads, and what matches.
 */
import type { InboxItem, InboxSection } from "../shared/api.ts";
import { emptyQuery, filterCount, hasTerms, matchesText, type CommentQuery } from "./commentQuery.ts";

/** The search screen's switch. */
export type InboxScope = "all" | "messages" | "replies" | "mentions" | "sent";
export type InboxSince = "any" | "week" | "month" | "year";

export type InboxSearch = {
  /** Words, phrase, any, none and community, as the profile search has them. */
  query: CommentQuery;
  /** Sender, without `u/`. */
  from: string;
  unread: boolean;
  since: InboxSince;
};

export const newInboxSearch = (): InboxSearch => ({
  query: emptyQuery(),
  from: "",
  unread: false,
  since: "any",
});

/** Items read per request, and requests per run before asking to go on. */
export const PAGE_SIZE = 100;
export const PAGES_PER_RUN = 3;

/** Something to look for: words, a community or a sender. */
export const searchable = (search: InboxSearch): boolean =>
  hasTerms(search.query) || Boolean(search.from);

/** Filters beyond plain words, for the count on the Advanced button. */
export const inboxFilterCount = (search: InboxSearch | null): number =>
  search
    ? filterCount(search.query) +
      Number(Boolean(search.from)) +
      Number(search.unread) +
      Number(search.since !== "any")
    : 0;

/**
 * The listing a search reads. Replies have two sections on Reddit (comment
 * and post replies), so they read the whole inbox and keep only replies.
 * An unread search of everything reads the unread section, which is shorter.
 */
export function sectionFor(scope: InboxScope, unread: boolean): InboxSection {
  switch (scope) {
    case "messages":
      return "messages";
    case "mentions":
      return "mentions";
    case "sent":
      return "sent";
    case "replies":
      return "inbox";
    default:
      return unread ? "unread" : "inbox";
  }
}

const DAY = 24 * 60 * 60 * 1000;
const SINCE_DAYS: Record<InboxSince, number> = { any: 0, week: 7, month: 30, year: 365 };

/** The oldest time a search keeps, or 0 for any time. */
export const cutoff = (since: InboxSince, now: number): number =>
  SINCE_DAYS[since] ? now - SINCE_DAYS[since] * DAY : 0;

/** A sender as typed: `u/name`, `/u/name` or `name`. */
export const fieldSender = (text: string): string => {
  const name = text.trim().replace(/^\/?u\//i, "").replace(/\/$/, "");
  return /^[\w-]{1,20}(?:@[a-z0-9.-]{1,253})?$/i.test(name) ? name : "";
};

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Whether an inbox item matches the search, in the switch's scope. */
export function matchesInbox(
  item: InboxItem,
  search: InboxSearch,
  scope: InboxScope,
  now: number,
): boolean {
  if (scope === "replies" && item.kind !== "comment_reply" && item.kind !== "post_reply")
    return false;
  if (search.unread && !item.unread) return false;
  const oldest = cutoff(search.since, now);
  if (oldest && item.createdAt < oldest) return false;
  // Lemmy names people from other instances `name@host`; `name` matches them too.
  if (search.from && !same(item.author, search.from) && !same(item.author.split("@")[0]!, search.from))
    return false;
  if (search.query.community && !same(item.subreddit ?? "", search.query.community)) return false;
  return matchesText(item.subject + "\n" + item.body, search.query);
}

/**
 * Whether a page reached items older than the search wants. The inbox is
 * newest first, so there's no need to read on.
 */
export const pastCutoff = (items: InboxItem[], since: InboxSince, now: number): boolean => {
  const oldest = cutoff(since, now);
  return Boolean(oldest) && items.some((item) => item.createdAt < oldest);
};

/** The words to highlight in matching items. */
export const highlightWords = (query: CommentQuery): string[] =>
  [...query.all, ...(query.phrase ? [query.phrase] : []), ...query.any].filter(Boolean);

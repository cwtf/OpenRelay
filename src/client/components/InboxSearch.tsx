// Searching the inbox (its header's search icon): the All / Messages /
// Replies / Mentions / Sent switch and the Advanced sheet. The screen itself
// is InboxSearchScreen in AccountScreens.tsx.

import { useState } from "react";
import {
  fieldCommunity,
  fieldPhrase,
  fieldWords,
  parseQuery,
  type CommentQuery,
} from "../../providers/commentQuery";
import {
  fieldSender,
  searchable,
  type InboxScope,
  type InboxSearch,
  type InboxSince,
} from "../../providers/inboxSearch";
import { site } from "../lib/api";
import { Icon } from "./Icon";
import { Field } from "./Relay";
import { Sheet } from "./Sheet";

const SCOPES: { value: InboxScope; label: string }[] = [
  { value: "all", label: "All" },
  { value: "messages", label: "Messages" },
  { value: "replies", label: "Replies" },
  { value: "mentions", label: "Mentions" },
  { value: "sent", label: "Sent" },
];
export const INBOX_SCOPE_LABEL: Record<InboxScope, string> = {
  all: "Inbox",
  messages: "Messages",
  replies: "Replies",
  mentions: "Mentions",
  sent: "Sent messages",
};

const SINCE: { value: InboxSince; label: string }[] = [
  { value: "any", label: "Any time" },
  { value: "week", label: "Past week" },
  { value: "month", label: "Past month" },
  { value: "year", label: "Past year" },
];
export const SINCE_LABEL: Record<InboxSince, string> = {
  any: "",
  week: "Past week",
  month: "Past month",
  year: "Past year",
};

export const InboxScopeSwitch = ({
  scope,
  onScope,
}: {
  scope: InboxScope;
  onScope: (scope: InboxScope) => void;
}) => (
  <div className="sort-strip search-scope-switch inbox-scope-switch" role="radiogroup" aria-label="Search in">
    {SCOPES.map((choice) => (
      <button
        key={choice.value}
        type="button"
        role="radio"
        aria-checked={scope === choice.value}
        className={`filter-chip${scope === choice.value ? " is-selected" : ""}`}
        onClick={() => onScope(choice.value)}
      >
        {choice.label}
      </button>
    ))}
  </div>
);

/**
 * The search as the box's words change: words typed in the box replace the
 * box's words; filters typed in it (`NOT`, `subreddit:`) replace the
 * Advanced ones they name; the rest stay.
 */
export function withInboxText(search: InboxSearch, text: string): InboxSearch {
  const typed = parseQuery(text);
  const kept = search.query;
  return {
    ...search,
    query: {
      all: typed.all,
      phrase: typed.phrase || kept.phrase,
      any: typed.any.length ? typed.any : kept.any,
      none: typed.none.length ? typed.none : kept.none,
      community: typed.community || kept.community,
    },
  };
}

/** Advanced inbox search: words, sender, community, unread and date. */
export const InboxAdvancedSheet = ({
  initial,
  onSearch,
  onClosed,
}: {
  initial: InboxSearch;
  onSearch: (search: InboxSearch) => void;
  onClosed: () => void;
}) => {
  const [all, setAll] = useState(initial.query.all.join(" "));
  const [phrase, setPhrase] = useState(initial.query.phrase);
  const [any, setAny] = useState(initial.query.any.join(" "));
  const [none, setNone] = useState(initial.query.none.join(" "));
  const [from, setFrom] = useState(initial.from);
  const [community, setCommunity] = useState(initial.query.community);
  const [unread, setUnread] = useState(initial.unread);
  const [since, setSince] = useState(initial.since);
  const [error, setError] = useState("");
  const edit = (set: (value: string) => void) => (value: string) => {
    set(value);
    setError("");
  };

  const query: CommentQuery = {
    all: fieldWords(all),
    phrase: fieldPhrase(phrase),
    any: fieldWords(any),
    none: fieldWords(none),
    community: fieldCommunity(community),
  };
  const next: InboxSearch = { query, from: fieldSender(from), unread, since };

  const check = (): string => {
    if (from.trim() && !next.from) return "That isn't a username.";
    if (community.trim() && !query.community) return "That isn't a community name.";
    if (!searchable(next)) return "Enter a word, a phrase, a sender or a community.";
    return "";
  };

  return (
    <Sheet
      title="Advanced search"
      label="Advanced inbox search"
      onClosed={onClosed}
      headerAction={
        <button
          type="button"
          className="btn is-text"
          onClick={() => {
            for (const set of [setAll, setPhrase, setAny, setNone, setFrom, setCommunity]) set("");
            setUnread(false);
            setSince("any");
            setError("");
          }}
        >
          Reset
        </button>
      }
    >
      {(close) => (
        <form
          className="advanced-search"
          onSubmit={(event) => {
            event.preventDefault();
            const problem = check();
            if (problem) {
              setError(problem);
              return;
            }
            close();
            onSearch(next);
          }}
        >
          <Field label="All of these words" value={all} onChange={edit(setAll)} autoFocus />
          <Field label="This exact phrase" value={phrase} onChange={edit(setPhrase)} />
          <Field label="Any of these words" value={any} onChange={edit(setAny)} />
          <Field label="None of these words" value={none} onChange={edit(setNone)} />
          <div className="field-row">
            <Field
              label="From"
              prefix={site.userLabel("")}
              value={from}
              onChange={(value) => edit(setFrom)(value.replace(/^\/?u\//i, ""))}
            />
            <Field
              label="Community"
              prefix={site.communityLabel("")}
              value={community}
              onChange={(value) => edit(setCommunity)(value.replace(/^\/?[rc]\//i, ""))}
            />
          </div>
          <button
            type="button"
            className="setting"
            role="switch"
            aria-checked={unread}
            data-ripple
            onClick={() => setUnread(!unread)}
            style={{ width: "100%" }}
          >
            <span className="label">Unread only</span>
            <span className={`switch${unread ? " is-on" : ""}`} aria-hidden />
          </button>
          <div className="sheet-section">Date</div>
          <div className="sort-strip" role="radiogroup" aria-label="Date">
            {SINCE.map((choice) => (
              <button
                key={choice.value}
                type="button"
                role="radio"
                aria-checked={since === choice.value}
                className={`filter-chip${since === choice.value ? " is-selected" : ""}`}
                onClick={() => setSince(choice.value)}
              >
                {choice.label}
              </button>
            ))}
          </div>
          {error ? (
            <p className="search-error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="sheet-actions">
            <button type="submit" className="btn">
              <Icon name="search" />
              Search
            </button>
          </div>
        </form>
      )}
    </Sheet>
  );
};

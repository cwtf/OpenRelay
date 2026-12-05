// Searching a profile's comments (its header's search icon): the search
// screen's app bar, the Advanced sheet that builds the search for you, and
// the "Search more on Arctic Shift" section under Reddit's results.

import { useEffect, useRef, useState } from "react";
import {
  emptyQuery,
  fieldCommunity,
  fieldPhrase,
  fieldWords,
  filterCount,
  hasTerms,
  parseQuery,
  redditQuery,
  type CommentQuery,
} from "../../providers/commentQuery";
import type { CommentSearchSort } from "../../shared/api";
import {
  ARCHIVE_NAME,
  ArchiveError,
  archivedUserComments,
  dayStart,
  withLive,
  type ArchiveRange,
  type ArchivedResult,
} from "../lib/archive";
import { useNav } from "../app/nav";
import { fetchCommentsById, site } from "../lib/api";
import { Icon } from "./Icon";
import { CommentCard, ReaderMarkdown } from "./ListingCards";
import { Field } from "./Relay";
import { Sheet } from "./Sheet";

/** A search of one profile's comments, as the screen keeps it. */
export type CommentSearch = {
  query: CommentQuery;
  sort: CommentSearchSort;
  /** Dates, for Arctic Shift only: Reddit's comment search has none. */
  range: ArchiveRange;
};

export const newSearch = (sort: CommentSearchSort): CommentSearch => ({
  query: emptyQuery(),
  sort,
  range: {},
});

/** Filters set beyond plain words, for the count on the Advanced button. */
export const searchFilterCount = (search: CommentSearch | null): number =>
  search
    ? filterCount(search.query) + Number(Boolean(search.range.from || search.range.to))
    : 0;

/**
 * The search as the box's words change. Filters typed in the box (Reddit's
 * own syntax) replace the Advanced ones they name; the rest stay.
 */
export function withTypedText(search: CommentSearch, text: string): CommentSearch {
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

const SORTS: { value: CommentSearchSort; label: string }[] = [
  { value: "relevance", label: "Relevance" },
  { value: "new", label: "New" },
  { value: "top", label: "Top" },
];

/**
 * The comment search screen's app bar: back, the search box (focused when the
 * screen opens), and the Advanced button with how many filters are on.
 */
export const CommentSearchHeader = ({
  user,
  draft,
  onDraft,
  onSubmit,
  onClear,
  filters,
  onAdvanced,
}: {
  user: string;
  draft: string;
  onDraft: (text: string) => void;
  onSubmit: () => void;
  onClear: () => void;
  filters: number;
  onAdvanced: () => void;
}) => {
  const nav = useNav();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // After the screen's slide-in, as the post search does.
    const timer = window.setTimeout(() => input.current?.focus(), 340);
    return () => window.clearTimeout(timer);
  }, []);
  const label = `Search ${site.userLabel(user)}'s comments`;
  return (
    <header className="appbar is-static is-raised">
      <button type="button" className="icon-btn" data-ripple aria-label="Back" onClick={nav.back}>
        <Icon name="back" />
      </button>
      <form
        className="comment-search-box"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          input.current?.blur();
          onSubmit();
        }}
      >
        <input
          ref={input}
          type="search"
          enterKeyHint="search"
          placeholder={label}
          aria-label={label}
          value={draft}
          maxLength={500}
          onChange={(event) => onDraft(event.target.value)}
        />
        {draft || filters ? (
          <button
            type="button"
            className="icon-btn"
            aria-label="Clear search"
            onClick={() => {
              onClear();
              input.current?.focus();
            }}
          >
            <Icon name="close" size={18} />
          </button>
        ) : null}
      </form>
      <button
        type="button"
        className={`icon-btn comment-search-advanced${filters ? " is-active" : ""}`}
        data-ripple
        aria-label={
          filters
            ? `Advanced search, ${filters} filter${filters === 1 ? "" : "s"} on`
            : "Advanced search"
        }
        onClick={onAdvanced}
      >
        <Icon name="tune" />
        {filters ? <span className="comment-search-count">{filters}</span> : null}
      </button>
    </header>
  );
};

/** A labelled date field, laid out like `Field`. */
const DateField = ({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) => (
  <label className="field">
    <span className="field-body">
      <span className="field-label">{label}</span>
      <span className="field-input">
        <input type="date" value={value} onChange={(event) => onChange(event.target.value)} />
      </span>
    </span>
  </label>
);

/**
 * Advanced search: one field per kind of filter, for people who'd rather not
 * remember Reddit's search syntax. It starts from the box's search, and shows
 * the search text it makes.
 */
export const AdvancedSearchSheet = ({
  user,
  initial,
  onSearch,
  onClosed,
}: {
  user: string;
  initial: CommentSearch;
  onSearch: (search: CommentSearch) => void;
  onClosed: () => void;
}) => {
  const [all, setAll] = useState(initial.query.all.join(" "));
  const [phrase, setPhrase] = useState(initial.query.phrase);
  const [any, setAny] = useState(initial.query.any.join(" "));
  const [none, setNone] = useState(initial.query.none.join(" "));
  const [community, setCommunity] = useState(initial.query.community);
  const [sort, setSort] = useState(initial.sort);
  const [from, setFrom] = useState(initial.range.from ?? "");
  const [to, setTo] = useState(initial.range.to ?? "");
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
  const reddit = site.name === "Reddit";
  const archive = site.features.archive;

  const check = (): string => {
    if (community.trim() && !query.community) return "That isn't a community name.";
    if (!hasTerms(query)) return "Enter a word, a phrase or a community.";
    if (archive && from && to && (dayStart(from) ?? 0) > (dayStart(to) ?? 0))
      return "The start date is after the end date.";
    return "";
  };

  return (
    <Sheet
      title="Advanced search"
      label="Advanced search"
      onClosed={onClosed}
      headerAction={
        <button
          type="button"
          className="btn is-text"
          onClick={() => {
            for (const set of [setAll, setPhrase, setAny, setNone, setCommunity, setFrom, setTo]) set("");
            setSort("relevance");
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
            onSearch({
              query,
              sort,
              range: archive ? { ...(from ? { from } : {}), ...(to ? { to } : {}) } : {},
            });
          }}
        >
          <Field label="All of these words" value={all} onChange={edit(setAll)} autoFocus />
          <Field label="This exact phrase" value={phrase} onChange={edit(setPhrase)} />
          <Field label="Any of these words" value={any} onChange={edit(setAny)} />
          <Field label="None of these words" value={none} onChange={edit(setNone)} />
          <Field
            label="Community"
            prefix={site.communityLabel("")}
            value={community}
            // The label is already there: typing or pasting "r/name" keeps "name".
            onChange={(value) => edit(setCommunity)(value.replace(/^\/?[rc]\//i, ""))}
          />
          <div className="sheet-section">Sort</div>
          <div className="sort-strip" role="radiogroup" aria-label="Sort">
            {SORTS.map((choice) => (
              <button
                key={choice.value}
                type="button"
                role="radio"
                aria-checked={sort === choice.value}
                className={`filter-chip${sort === choice.value ? " is-selected" : ""}`}
                onClick={() => setSort(choice.value)}
              >
                {choice.label}
              </button>
            ))}
          </div>
          {archive ? (
            <>
              <div className="sheet-section">Date · {ARCHIVE_NAME} only</div>
              <div className="field-row">
                <DateField label="From" value={from} onChange={edit(setFrom)} />
                <DateField label="To" value={to} onChange={edit(setTo)} />
              </div>
            </>
          ) : null}
          {reddit ? (
            <>
              <div className="sheet-section">Search text</div>
              <p className="search-preview">{redditQuery(user, query)}</p>
            </>
          ) : null}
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

type ArchiveState = {
  status: "idle" | "loading" | "done" | "error";
  results: ArchivedResult[];
  /** Where the next page starts, or null at the end. */
  before: number | null;
  error: string;
};

/**
 * "Search more on Arctic Shift", under Reddit's results: nothing is sent
 * until it's pressed. Its finds are shown as Reddit has them now, with the
 * text the search matched when that has changed. Mount it with a `key` per
 * search, so a new search starts over.
 */
export const ArchiveCommentSearch = ({
  user,
  search,
  shown,
}: {
  user: string;
  search: CommentSearch;
  /** Comments Reddit's search already listed. */
  shown: ReadonlySet<string>;
}) => {
  const [state, setState] = useState<ArchiveState>({
    status: "idle",
    results: [],
    before: null,
    error: "",
  });

  const load = async (before: number | null) => {
    setState((current) => ({ ...current, status: "loading", error: "" }));
    try {
      const page = await archivedUserComments(user, search.query, search.range, before);
      const live = fetchCommentsById
        ? await fetchCommentsById(page.comments.map((comment) => comment.id)).catch(() => [])
        : [];
      setState((current) => {
        const seen = new Set([...shown, ...current.results.map((result) => result.comment.id)]);
        return {
          status: "done",
          results: [...current.results, ...withLive(page.comments, live, seen)],
          before: page.before,
          error: "",
        };
      });
    } catch (error) {
      setState((current) => ({
        ...current,
        status: "error",
        error:
          error instanceof ArchiveError ? error.message : new ArchiveError("unreachable").message,
      }));
    }
  };

  const started = state.results.length > 0 || state.status === "done" || state.before !== null;
  const button = (label: string) => (
    <button type="button" className="btn is-tonal" onClick={() => void load(state.before)}>
      <Icon name="archive" />
      {label}
    </button>
  );

  return (
    <section className="archive-search" aria-label={`Results from ${ARCHIVE_NAME}`}>
      {state.results.map((result) => (
        <CommentCard key={result.comment.id} comment={result.comment}>
          <div className="archive-match">
            <span className="archive-tag">
              <Icon name="archive" size={14} />
              {result.gone
                ? `From ${ARCHIVE_NAME}: ${site.name} no longer shows this text`
                : result.archived
                  ? `Edited since. ${ARCHIVE_NAME} matched an earlier version:`
                  : `Found by ${ARCHIVE_NAME}`}
            </span>
            {result.archived && !result.gone ? (
              <div className="archive-earlier">
                <ReaderMarkdown source={result.archived} />
              </div>
            ) : null}
          </div>
        </CommentCard>
      ))}
      <div className="archive-search-foot">
        {state.status === "loading" ? (
          <div className="archive-bar" role="status">
            <span className="spinner" aria-hidden />
            <span className="grow">Searching {ARCHIVE_NAME}…</span>
          </div>
        ) : state.status === "error" ? (
          <>
            <div className="archive-bar is-error" role="alert">
              <Icon name="info" />
              <span className="grow">{state.error}</span>
            </div>
            {button("Try again")}
          </>
        ) : !started ? (
          <>
            {button(`Search more on ${ARCHIVE_NAME}`)}
            <p className="archive-note">
              Sends {site.userLabel(user)} and your search to {ARCHIVE_NAME}.
            </p>
          </>
        ) : state.before !== null ? (
          button(`More from ${ARCHIVE_NAME}`)
        ) : (
          <p className="archive-note">
            {state.results.length
              ? `That's everything ${ARCHIVE_NAME} found.`
              : `${ARCHIVE_NAME} found nothing more.`}
          </p>
        )}
      </div>
    </section>
  );
};

/** What the box shows after a search: its words; filters stay on the button. */
export const boxText = (search: CommentSearch): string => search.query.all.join(" ");

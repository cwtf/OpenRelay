import { useEffect, useImperativeHandle, useRef, useState } from "react";
import { snapshot, type ChatPageRef } from "../lib/chatPage";
import type { PostSummary, SearchSort } from "../../shared/api";
import { useNav } from "../app/nav";
import { usePrefs } from "../app/prefs";
import { Icon, type IconName } from "../components/Icon";
import { PostCard } from "../components/PostCard";
import { BottomBar, ChoiceSheet } from "../components/Relay";
import { fetchSearch, entryRoute, site } from "../lib/api";
import { isDeleted, useDeletedVersion } from "../lib/deleted";
import { sortLabel } from "../lib/format";
import { openUrl } from "../lib/platform";
import { readJson, writeJson } from "../lib/storage";
import { siteKey } from "../lib/site";

const HISTORY = siteKey("search-history");

const SORTS: SearchSort[] = ["relevance", "new", "top", "comments"];
const label = (sort: SearchSort): string => sortLabel[sort] ?? sort;
const SORT_ICONS: Record<SearchSort, IconName> = {
  relevance: "star",
  hot: "hot",
  new: "new",
  top: "top",
  comments: "comment",
};

export const SearchScreen = ({ sub, chatPage }: { sub: string; chatPage?: ChatPageRef }) => {
  const nav = useNav();
  const { prefs } = usePrefs();
  useDeletedVersion();
  const [draft, setDraft] = useState(entryRoute.query ?? "");
  const [query, setQuery] = useState(entryRoute.query ?? "");
  const [sort, setSort] = useState<SearchSort>(
    SORTS.includes(entryRoute.searchSort as SearchSort)
      ? (entryRoute.searchSort as SearchSort)
      : "relevance",
  );
  const [posts, setPosts] = useState<PostSummary[]>([]);
  const [after, setAfter] = useState<string | null>(null);
  const [status, setStatus] = useState<"idle" | "loading" | "more" | "error">(
    "idle",
  );
  const [error, setError] = useState("");
  const [history, setHistory] = useState<string[]>(() =>
    readJson<string[]>(HISTORY, []),
  );
  const request = useRef(0);
  const input = useRef<HTMLInputElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  useImperativeHandle(chatPage, () => () => !query || status === "loading" ? null :
    snapshot(scroller.current, { kind: "search", name: sub, query, sort }, posts.filter(p => !isDeleted(p.id))));

  useEffect(() => {
    const timer = window.setTimeout(() => input.current?.focus(), 340);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!query) return;
    const id = ++request.current;
    fetchSearch(sub, query, sort)
      .then((page) => {
        if (id !== request.current) return;
        setPosts(page.posts);
        setAfter(page.after);
        setStatus("idle");
      })
      .catch((err: unknown) => {
        if (id !== request.current) return;
        setError(err instanceof Error ? err.message : "Search failed");
        setStatus("error");
      });
  }, [sub, query, sort]);

  const submit = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    input.current?.blur();
    if (trimmed !== query) {
      setStatus("loading");
      setPosts([]);
    }
    setQuery(trimmed);
    const next = [
      trimmed,
      ...history.filter((entry) => entry !== trimmed),
    ].slice(0, 8);
    setHistory(next);
    writeJson(HISTORY, next);
  };

  const forget = (entry: string) => {
    const next = history.filter((item) => item !== entry);
    setHistory(next);
    writeJson(HISTORY, next);
  };

  const more = () => {
    if (!after || status !== "idle") return;
    const id = ++request.current;
    setStatus("more");
    fetchSearch(sub, query, sort, after)
      .then((page) => {
        if (id !== request.current) return;
        setPosts((current) => {
          const seen = new Set(current.map((post) => post.id));
          return [
            ...current,
            ...page.posts.filter((post) => !seen.has(post.id)),
          ];
        });
        setAfter(page.after);
        setStatus("idle");
      })
      .catch(() => {
        if (id === request.current) setStatus("idle");
      });
  };

  return (
    <>
      <header className="appbar is-static is-raised">
        <button
          type="button"
          className="icon-btn"
          data-ripple
          aria-label="Back"
          onClick={nav.back}
        >
          <Icon name="back" />
        </button>
        <form
          style={{ flex: 1, display: "flex" }}
          onSubmit={(event) => {
            event.preventDefault();
            submit(draft);
          }}
        >
          <input
            ref={input}
            className="appbar-search"
            type="search"
            enterKeyHint="search"
            placeholder={`Search ${site.communityLabel(sub)}`}
            value={draft}
            aria-label={`Search ${site.communityLabel(sub)}`}
            onChange={(event) => setDraft(event.target.value)}
          />
        </form>
        {draft ? (
          <button
            type="button"
            className="icon-btn"
            data-ripple
            aria-label="Clear"
            onClick={() => {
              setDraft("");
              input.current?.focus();
            }}
          >
            <Icon name="close" />
          </button>
        ) : null}
      </header>
      <div className="scroller" ref={scroller}>
        <div
          className="feed"
          data-layout={prefs.layout}
          style={{ paddingTop: 8 }}
        >
          {query ? null : history.length ? (
            <>
              <div className="sheet-section">Recent searches</div>
              <div className="sort-strip" style={{ flexWrap: "wrap" }}>
                {history.map((entry) => (
                  <span key={entry} className="filter-chip is-removable">
                    <button
                      type="button"
                      className="filter-chip-main"
                      data-ripple
                      onClick={() => {
                        setDraft(entry);
                        submit(entry);
                      }}
                    >
                      <Icon name="clock" /> {entry}
                    </button>
                    <button
                      type="button"
                      className="filter-chip-remove"
                      data-ripple
                      aria-label={`Remove “${entry}” from recent searches`}
                      onClick={() => forget(entry)}
                    >
                      <Icon name="close" />
                    </button>
                  </span>
                ))}
              </div>
            </>
          ) : (
            <div className="feed-state">
              <div className="glyph">
                <Icon name="search" size={30} />
              </div>
              <strong>Search {site.communityLabel(sub)}</strong>
              <span>Find posts by title and text.</span>
            </div>
          )}

          {status === "loading" ? (
            <div className="feed-end">
              <div className="spinner" />
            </div>
          ) : null}
          {status === "error" ? (
            <div className="feed-end">
              <span>{error}</span>
              <button
                type="button"
                className="btn is-tonal"
                data-ripple
                onClick={() => openUrl(site.searchPageUrl(sub, query, sort))}
              >
                Search on Original {site.name}
              </button>
            </div>
          ) : null}
          {query && status === "idle" && !posts.length ? (
            <div className="feed-state">
              <strong>No results</strong>
              <span>
                Nothing in {site.communityLabel(sub)} matched “{query}”.
              </span>
            </div>
          ) : null}
          {posts.filter((post) => !isDeleted(post.id)).map((post) => (
            <PostCard
              key={post.id}
              post={post}
              layout={prefs.layout}
              showThumbnails={prefs.showThumbnails}
              showSub={false}
            />
          ))}
          {after && posts.length ? (
            <div className="feed-end">
              <button
                type="button"
                className="btn is-tonal"
                data-ripple
                onClick={more}
                disabled={status === "more"}
              >
                {status === "more" ? "Loading…" : "More results"}
              </button>
            </div>
          ) : null}
        </div>
      </div>
      <BottomBar
        actions={[
          {
            icon: SORT_ICONS[sort],
            label: label(sort),
            title: `Sort results: ${label(sort)}`,
            disabled: !query,
            onClick: () =>
              nav.openSheet((onClosed) => (
                <ChoiceSheet
                  title="Sort results"
                  choices={SORTS.map((option) => ({
                    value: option,
                    label: label(option),
                    icon: SORT_ICONS[option],
                  }))}
                  selected={sort}
                  onPick={(option) => {
                    if (option === sort) return;
                    setStatus("loading");
                    setPosts([]);
                    setSort(option);
                  }}
                  onClosed={onClosed}
                />
              )),
          },
        ]}
      />
    </>
  );
};

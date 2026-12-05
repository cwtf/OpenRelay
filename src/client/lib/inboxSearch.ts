// The inbox search screen's state: reads the inbox a page at a time and keeps
// what matches, showing results as each page arrives. After a few pages it
// stops and waits for "Search older", so a long inbox isn't read in one go.

import { useCallback, useEffect, useRef, useState } from "react";
import type { InboxItem } from "../../shared/api";
import {
  PAGES_PER_RUN,
  PAGE_SIZE,
  matchesInbox,
  pastCutoff,
  sectionFor,
  type InboxScope,
  type InboxSearch,
} from "../../providers/inboxSearch";
import { fetchInbox } from "./api";

type State = {
  items: InboxItem[];
  /** How many inbox items were read. */
  searched: number;
  /** The next page, or null once the inbox (or the date range) is read. */
  after: string | null;
  status: "idle" | "searching" | "error";
  error: string;
};

const START: State = { items: [], searched: 0, after: null, status: "idle", error: "" };

export function useInboxSearch(search: InboxSearch | null, scope: InboxScope) {
  const [state, setState] = useState<State>(START);
  const run = useRef(0);
  const current = useRef(state);
  current.current = state;

  const read = useCallback(
    async (from: string | null, fresh: boolean) => {
      if (!search) return;
      const id = ++run.current;
      const section = sectionFor(scope, search.unread);
      setState((latest) =>
        fresh ? { ...START, status: "searching" } : { ...latest, status: "searching", error: "" },
      );
      let after = from;
      try {
        for (let page = 0; page < PAGES_PER_RUN; page++) {
          const result = await fetchInbox(section, after, PAGE_SIZE);
          if (id !== run.current) return;
          const now = Date.now();
          const found = result.items.filter((item) => matchesInbox(item, search, scope, now));
          const next = pastCutoff(result.items, search.since, now) ? null : result.after;
          after = next;
          setState((latest) => {
            const seen = new Set(latest.items.map((item) => item.id));
            return {
              ...latest,
              items: [...latest.items, ...found.filter((item) => !seen.has(item.id))],
              searched: latest.searched + result.items.length,
              after: next,
            };
          });
          if (!after) break;
        }
        if (id === run.current) setState((latest) => ({ ...latest, status: "idle" }));
      } catch (error) {
        if (id === run.current)
          setState((latest) => ({
            ...latest,
            status: "error",
            error: error instanceof Error ? error.message : "Could not read your inbox.",
          }));
      }
    },
    [search, scope],
  );

  // A new search, or a new scope, starts over.
  useEffect(() => {
    if (search) void read(null, true);
    else {
      run.current++;
      setState(START);
    }
  }, [read, search]);

  /** Read further back: the next few pages, or the failed page again. */
  const older = useCallback(() => {
    const latest = current.current;
    if (latest.status === "searching") return;
    if (latest.status === "error") void read(latest.after, latest.searched === 0);
    else if (latest.after) void read(latest.after, false);
  }, [read]);

  /** Update found items in place (after marking one read, say). */
  const update = useCallback((change: (items: InboxItem[]) => InboxItem[]) => {
    setState((latest) => ({ ...latest, items: change(latest.items) }));
  }, []);

  return { ...state, older, update, refresh: () => void read(null, true) };
}

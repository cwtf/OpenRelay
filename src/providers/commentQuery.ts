/**
 * A search of one user's comments, as the profile's search box and its
 * Advanced sheet describe it. Each site gets it in its own form: Reddit as
 * search text (`subreddit:`, `OR`, `NOT`), Arctic Shift as parameters and
 * Postgres web-search text, Lemmy as plain words.
 */
export type CommentQuery = {
  /** Words that must all appear. */
  all: string[];
  /** One exact phrase. */
  phrase: string;
  /** At least one of these. */
  any: string[];
  /** None of these. */
  none: string[];
  /** One community, without its `r/`. */
  community: string;
};

export const emptyQuery = (): CommentQuery => ({
  all: [],
  phrase: "",
  any: [],
  none: [],
  community: "",
});

export const isEmptyQuery = (query: CommentQuery): boolean =>
  !query.all.length &&
  !query.phrase &&
  !query.any.length &&
  !query.none.length &&
  !query.community;

/** Text has something to search for, not only words to leave out. */
export const hasTerms = (query: CommentQuery): boolean =>
  Boolean(query.all.length || query.phrase || query.any.length || query.community);

/** How many of the Advanced fields beyond plain words are in use. */
export const filterCount = (query: CommentQuery): number =>
  [query.phrase, query.any.length, query.none.length, query.community].filter(Boolean).length;

const MAX_WORDS = 20;
const MAX_WORD = 60;
/** Words a field holds: no quotes, brackets or filter syntax of their own. */
export const fieldWords = (text: string): string[] =>
  text
    .replace(/["()]/g, " ")
    .split(/\s+/)
    .map((word) => word.replace(/^[-+]+/, "").replace(/:+$/, "").slice(0, MAX_WORD))
    .filter((word) => word && !/^(?:AND|OR|NOT)$/.test(word))
    .slice(0, MAX_WORDS);
export const fieldPhrase = (text: string): string =>
  text.replace(/["()]/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
/** A community name as typed: `r/name`, `/r/name/` or `name`. */
export const fieldCommunity = (text: string): string => {
  const name = text.trim().replace(/^\/?r\//i, "").replace(/\/$/, "");
  return /^[\w]{1,30}$/.test(name) ? name : "";
};

type Token =
  | { kind: "word"; text: string }
  | { kind: "phrase"; text: string }
  | { kind: "or" }
  | { kind: "not" };

function tokens(text: string): Token[] {
  const found: Token[] = [];
  for (const [, quoted, bare] of text.matchAll(/"([^"]*)"?|([^\s"]+)/g)) {
    if (quoted !== undefined) {
      const phrase = fieldPhrase(quoted);
      if (phrase) found.push({ kind: "phrase", text: phrase });
      continue;
    }
    const word = bare!.replace(/[()]/g, "");
    if (word === "OR" || word === "|") found.push({ kind: "or" });
    else if (word === "NOT") found.push({ kind: "not" });
    else if (word.startsWith("-") && word.length > 1) {
      found.push({ kind: "not" });
      found.push({ kind: "word", text: word.slice(1) });
    } else if (word && word !== "AND") found.push({ kind: "word", text: word });
  }
  return found;
}

/**
 * The search box's text as a query. It reads what `formatQuery` writes, and
 * what people type on Reddit: `subreddit:` (or `r/name`), quotes, `OR`, and
 * `NOT` or `-word`. `author:` is dropped: the profile says whose comments.
 */
export function parseQuery(text: string): CommentQuery {
  const query = emptyQuery();
  const list = tokens(text.slice(0, 1000));
  // Which OR group the current word is in: the first is "any of"; later
  // groups can't be said in the Advanced fields, so they count as words.
  let group: "none" | "first" | "other" = "none";
  for (let i = 0; i < list.length; i++) {
    const token = list[i]!;
    if (token.kind === "not") {
      const next = list[i + 1];
      if (next?.kind === "word") query.none.push(...fieldWords(next.text));
      if (next?.kind === "phrase") query.none.push(...fieldWords(next.text));
      if (next && next.kind !== "or" && next.kind !== "not") i++;
      continue;
    }
    if (token.kind === "or") continue;
    if (token.kind === "phrase") {
      if (!query.phrase) query.phrase = token.text;
      else query.all.push(...fieldWords(token.text));
      continue;
    }
    const filter = /^(\w+):(.*)$/.exec(token.text);
    if (filter) {
      const [, key, value] = filter;
      if (/^(?:subreddit|sub|community)$/i.test(key!)) {
        query.community = fieldCommunity(value!) || query.community;
        continue;
      }
      if (/^author$/i.test(key!)) continue;
    }
    if (/^\/?r\/\w+\/?$/i.test(token.text)) {
      query.community = fieldCommunity(token.text);
      continue;
    }
    const afterOr = list[i - 1]?.kind === "or";
    if (!afterOr)
      group = list[i + 1]?.kind === "or" ? (query.any.length ? "other" : "first") : "none";
    (group === "first" ? query.any : query.all).push(...fieldWords(token.text));
  }
  const unique = (words: string[]) =>
    words
      .filter((word, index) =>
        words.findIndex((other) => other.toLowerCase() === word.toLowerCase()) === index,
      )
      .slice(0, MAX_WORDS);
  query.all = unique(query.all);
  query.any = unique(query.any);
  query.none = unique(query.none);
  // One word "any of" is a word that must appear.
  if (query.any.length === 1) query.all = unique([...query.all, ...query.any.splice(0)]);
  return query;
}

/** The query as Reddit search text, without `author:`. */
export function formatQuery(query: CommentQuery): string {
  return [
    ...query.all,
    ...(query.phrase ? [`"${query.phrase}"`] : []),
    ...(query.any.length > 1
      ? [`(${query.any.join(" OR ")})`]
      : query.any),
    ...query.none.map((word) => `NOT ${word}`),
    ...(query.community ? [`subreddit:${query.community}`] : []),
  ].join(" ");
}

/** What Reddit's comment search is asked: the query, limited to `author`. */
export const redditQuery = (author: string, query: CommentQuery): string =>
  `author:${author} ${formatQuery(query)}`.trim();

/**
 * The words as Postgres web-search text, for Arctic Shift's `body`: OR binds
 * only its neighbours there, so the "any of" group goes last, before the
 * words to leave out.
 */
export function webSearchText(query: CommentQuery): string {
  return [
    ...(query.phrase ? [`"${query.phrase}"`] : []),
    ...query.all,
    ...(query.any.length ? [query.any.join(" OR ")] : []),
    ...query.none.map((word) => `-${word}`),
  ].join(" ");
}

/**
 * Whether a comment's text matches the query's words, for sites whose own
 * search can't say "any of" or "none of" (Lemmy).
 */
export function matchesText(body: string, query: CommentQuery): boolean {
  const text = body.toLowerCase();
  const has = (word: string) => text.includes(word.toLowerCase());
  return (
    query.all.every(has) &&
    (!query.phrase || has(query.phrase)) &&
    (!query.any.length || query.any.some(has)) &&
    !query.none.some(has)
  );
}

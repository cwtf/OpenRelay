import test from "node:test";
import assert from "node:assert/strict";
import {
  emptyQuery,
  fieldCommunity,
  fieldWords,
  filterCount,
  formatQuery,
  hasTerms,
  matchesText,
  parseQuery,
  redditQuery,
  webSearchText,
  type CommentQuery,
} from "./commentQuery.ts";

const query = (fields: Partial<CommentQuery>): CommentQuery => ({ ...emptyQuery(), ...fields });

test("plain keywords are words that must all appear", () => {
  assert.deepEqual(parseQuery("  milk  tea "), query({ all: ["milk", "tea"] }));
  assert.equal(formatQuery(parseQuery("milk tea")), "milk tea");
  assert.equal(filterCount(parseQuery("milk tea")), 0);
});

test("reads Reddit's filter syntax as typed", () => {
  assert.deepEqual(
    parseQuery(`milk "oat milk" (fresh OR soy) NOT coffee -tea subreddit:Singapore author:someone`),
    query({
      all: ["milk"],
      phrase: "oat milk",
      any: ["fresh", "soy"],
      none: ["coffee", "tea"],
      community: "Singapore",
    }),
  );
  assert.equal(parseQuery("r/singapore milk").community, "singapore");
  // A second OR group can't be said in the fields, so its words must appear.
  assert.deepEqual(
    parseQuery("a OR b c OR d"),
    query({ any: ["a", "b"], all: ["c", "d"] }),
  );
  // One word "any of" is just a word; repeats are dropped.
  assert.deepEqual(parseQuery("milk OR"), query({ all: ["milk"] }));
  assert.deepEqual(parseQuery("Milk milk"), query({ all: ["Milk"] }));
});

test("writes the fields as Reddit search text and reads it back", () => {
  const fields = query({
    all: ["milk"],
    phrase: "oat milk",
    any: ["fresh", "soy"],
    none: ["coffee"],
    community: "singapore",
  });
  const text = formatQuery(fields);
  assert.equal(text, `milk "oat milk" (fresh OR soy) NOT coffee subreddit:singapore`);
  assert.deepEqual(parseQuery(text), fields);
  assert.equal(filterCount(fields), 4);
  assert.equal(
    redditQuery("someone", fields),
    `author:someone milk "oat milk" (fresh OR soy) NOT coffee subreddit:singapore`,
  );
  assert.equal(redditQuery("someone", emptyQuery()), "author:someone");
});

test("cleans what the Advanced fields take", () => {
  assert.deepEqual(fieldWords(` "a" (b) -c d: OR AND NOT e `), ["a", "b", "c", "d", "e"]);
  assert.equal(fieldCommunity("/r/singapore/"), "singapore");
  assert.equal(fieldCommunity("r/sing apore"), "");
  assert.equal(hasTerms(query({ none: ["coffee"] })), false);
  assert.equal(hasTerms(query({ community: "singapore" })), true);
});

test("writes Postgres web-search text for the archive, OR group last", () => {
  assert.equal(
    webSearchText(
      query({ all: ["milk"], phrase: "oat milk", any: ["fresh", "soy"], none: ["coffee"] }),
    ),
    `"oat milk" milk fresh OR soy -coffee`,
  );
});

test("matches comment text for sites that can't filter words", () => {
  const fields = query({ all: ["milk"], any: ["oat", "soy"], none: ["coffee"] });
  assert.equal(matchesText("Oat MILK in teh", fields), true);
  assert.equal(matchesText("milk alone", fields), false);
  assert.equal(matchesText("soy milk coffee", fields), false);
  assert.equal(matchesText("anything", emptyQuery()), true);
});

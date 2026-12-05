import test from "node:test";
import assert from "node:assert/strict";
import type { InboxItem } from "../shared/api.ts";
import { parseQuery } from "./commentQuery.ts";
import {
  fieldSender,
  inboxFilterCount,
  matchesInbox,
  newInboxSearch,
  pastCutoff,
  searchable,
  sectionFor,
  type InboxSearch,
} from "./inboxSearch.ts";

const NOW = Date.UTC(2026, 11, 5);
const DAY = 24 * 60 * 60 * 1000;
const item = (over: Partial<InboxItem>): InboxItem => ({
  id: "t1_a",
  kind: "comment_reply",
  subject: "Oat milk thread",
  body: "Did you scald the milk first?",
  author: "bakerbee",
  recipient: "me",
  createdAt: NOW - DAY,
  unread: false,
  subreddit: "Cooking",
  replies: 0,
  ...over,
});
const search = (text: string, over: Partial<InboxSearch> = {}): InboxSearch => ({
  ...newInboxSearch(),
  query: parseQuery(text),
  ...over,
});

test("reads the listing each scope needs", () => {
  assert.equal(sectionFor("all", false), "inbox");
  assert.equal(sectionFor("all", true), "unread");
  assert.equal(sectionFor("replies", true), "inbox");
  assert.equal(sectionFor("messages", false), "messages");
  assert.equal(sectionFor("mentions", false), "mentions");
  assert.equal(sectionFor("sent", false), "sent");
});

test("matches words in the subject and body, and the filters", () => {
  assert.ok(matchesInbox(item({}), search("milk"), "all", NOW));
  assert.ok(matchesInbox(item({}), search('"oat milk"'), "all", NOW));
  assert.ok(!matchesInbox(item({}), search("milk NOT scald"), "all", NOW));
  assert.ok(matchesInbox(item({}), search("milk subreddit:cooking"), "all", NOW));
  assert.ok(!matchesInbox(item({}), search("milk subreddit:baking"), "all", NOW));
  assert.ok(matchesInbox(item({}), search("milk", { from: "BakerBee" }), "all", NOW));
  assert.ok(matchesInbox(item({ author: "bakerbee@lemmy.ml" }), search("", { from: "bakerbee" }), "all", NOW));
  assert.ok(!matchesInbox(item({}), search("milk", { from: "someone" }), "all", NOW));
  assert.ok(!matchesInbox(item({}), search("milk", { unread: true }), "all", NOW));
  assert.ok(matchesInbox(item({ unread: true }), search("milk", { unread: true }), "all", NOW));
  assert.ok(!matchesInbox(item({ kind: "message" }), search("milk"), "replies", NOW));
  assert.ok(matchesInbox(item({ kind: "post_reply" }), search("milk"), "replies", NOW));
});

test("keeps only items since the chosen time, and stops reading past it", () => {
  const old = item({ createdAt: NOW - 10 * DAY });
  assert.ok(!matchesInbox(old, search("milk", { since: "week" }), "all", NOW));
  assert.ok(matchesInbox(old, search("milk", { since: "month" }), "all", NOW));
  assert.equal(pastCutoff([item({}), old], "week", NOW), true);
  assert.equal(pastCutoff([item({}), old], "any", NOW), false);
});

test("needs something to look for, and counts filters beyond words", () => {
  assert.equal(searchable(search("")), false);
  assert.equal(searchable(search("NOT coffee")), false);
  assert.equal(searchable(search("", { from: "x" })), true);
  assert.equal(inboxFilterCount(search("milk")), 0);
  assert.equal(inboxFilterCount(search("milk NOT coffee", { from: "x", unread: true, since: "week" })), 4);
  assert.equal(fieldSender("u/Baker_Bee"), "Baker_Bee");
  assert.equal(fieldSender("not a name"), "");
});

import test from "node:test";
import assert from "node:assert/strict";

import type { CommentNode } from "../../shared/api.ts";
import { allComments, keepLoadedReplies, unloadedBranches, withMoreReplies } from "./replies.ts";

const node = (id: string, replies: CommentNode[] = []): CommentNode => ({
  id,
  parentId: "",
  author: "someone",
  body: id,
  score: 1,
  createdAt: 0,
  edited: false,
  stickied: false,
  locked: false,
  isSubmitter: false,
  permalink: "",
  replies,
  moreReplies: true,
});
const ids = (n: CommentNode) => n.replies.map((reply) => reply.id);

test("keeps the replies shown when only later ones arrive, as from Reddit's HTML", () => {
  const parent = node("t1_p", [node("t1_a")]);
  const next = withMoreReplies(parent, { replies: [node("t1_b"), node("t1_c")], more: true });
  assert.deepEqual(ids(next), ["t1_a", "t1_b", "t1_c"]);
  assert.equal(next.moreReplies, true);
  const last = withMoreReplies(next, { replies: [node("t1_d")], more: false });
  assert.deepEqual(ids(last), ["t1_a", "t1_b", "t1_c", "t1_d"]);
  assert.equal(last.moreReplies, false);
});

test("takes the whole list when all replies arrive again, as from Reddit's JSON", () => {
  const parent = node("t1_p", [node("t1_a")]);
  const next = withMoreReplies(parent, {
    replies: [node("t1_b"), node("t1_a", [node("t1_x")])],
    more: false,
  });
  assert.deepEqual(ids(next), ["t1_b", "t1_a"]);
  assert.deepEqual(ids(next.replies[1]!), ["t1_x"]);
});

test("stops offering more when a load adds nothing", () => {
  const parent = node("t1_p", [node("t1_a")]);
  const next = withMoreReplies(parent, { replies: [node("t1_a")], more: true });
  assert.equal(next.moreReplies, false);
});

test("a reloaded thread keeps replies opened in the shown one", () => {
  const opened = { ...node("a", [node("a1"), node("a2"), node("a3")]), moreReplies: false };
  const shown = [opened, node("b", [node("b1")])];
  const fresh = [
    { ...node("a", [{ ...node("a1"), score: 17 }]), score: 9 },
    node("b", [node("b1", [node("b1x")])]),
    node("c"),
  ];
  const merged = keepLoadedReplies(shown, fresh);
  assert.deepEqual(merged.map((n) => n.id), ["a", "b", "c"]);
  assert.equal(merged[0]!.score, 9);
  assert.equal(merged[0]!.replies[0]!.score, 17);
  assert.deepEqual(merged[0]!.replies.map((n) => n.id), ["a1", "a2", "a3"]);
  assert.equal(merged[0]!.moreReplies, false);
  // The new copy wins where it has as much or more.
  assert.deepEqual(merged[1]!.replies[0]!.replies.map((n) => n.id), ["b1x"]);
});

test("lists every loaded comment in reading order, and the branches left to load", () => {
  const tree = [node("t1_a", [node("t1_b", [node("t1_c")])]), node("t1_d")];
  tree[0]!.replies[0]!.moreReplies = false;
  assert.deepEqual(
    allComments(tree).map((entry) => `${entry.node.id}:${entry.depth}`),
    ["t1_a:0", "t1_b:1", "t1_c:2", "t1_d:0"],
  );
  assert.deepEqual(unloadedBranches(tree).map((n) => n.id), ["t1_a", "t1_c", "t1_d"]);
  assert.deepEqual(unloadedBranches(tree, new Set(["t1_a"])).map((n) => n.id), ["t1_c", "t1_d"]);
});

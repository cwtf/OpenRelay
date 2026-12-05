import test from "node:test";
import assert from "node:assert/strict";
import type { ListingItem } from "../shared/api.ts";
import {
  decodeCursor,
  encodeCursor,
  itemId,
  mergeItems,
  startCursor,
  wants,
} from "./profileSearch.ts";

const post = (id: string, createdAt: number): ListingItem => ({
  type: "post",
  post: { id, createdAt } as any,
});
const comment = (id: string, createdAt: number): ListingItem => ({
  type: "comment",
  comment: { id, createdAt } as any,
});

test("merges posts and comments by date for New", () => {
  assert.deepEqual(
    mergeItems([post("p1", 50), post("p2", 10)], [comment("c1", 40), comment("c2", 50)], "new").map(itemId),
    ["p1", "c2", "c1", "p2"],
  );
});

test("alternates posts and comments for other sorts, keeping each order", () => {
  assert.deepEqual(
    mergeItems([post("p1", 1), post("p2", 9)], [comment("c1", 5), comment("c2", 3), comment("c3", 7)], "relevance").map(itemId),
    ["p1", "c1", "p2", "c2", "c3"],
  );
  assert.deepEqual(mergeItems([], [comment("c1", 1)], "top").map(itemId), ["c1"]);
});

test("keeps each search's place in one cursor, and ends when both are done", () => {
  assert.deepEqual(decodeCursor(null), startCursor());
  const cursor = { post: "t3_x", comment: "/svc/shreddit/search/?q=a&cursor=b" } as const;
  assert.deepEqual(decodeCursor(encodeCursor(cursor)), cursor);
  assert.deepEqual(decodeCursor(encodeCursor({ post: "end", comment: "2" })), { post: "end", comment: "2" });
  assert.equal(encodeCursor({ post: "end", comment: "failed" }), null);
  assert.equal(wants("failed"), false);
  assert.equal(wants(null), true);
  // A cursor that isn't ours starts over.
  assert.deepEqual(decodeCursor("both:{bad"), startCursor());
  assert.deepEqual(decodeCursor("t3_x"), startCursor());
});

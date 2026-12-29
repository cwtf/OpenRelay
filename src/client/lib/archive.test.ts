import test from "node:test";
import assert from "node:assert/strict";
import type { CommentNode } from "../../shared/api";
import { normalizeComments } from "../../providers/reddit/reddit.ts";
import {
  ArchiveError,
  addWaybackComments,
  archivedComments,
  archivedPost,
  archivedReplies,
  archivedThread,
  archivedUserComments,
  archivedUserPosts,
  dayStart,
  type ItemRestore,
  sortArchived,
  waybackUrl,
  withArchived,
  withArchivedPost,
  withLive,
} from "./archive.ts";
import { emptyQuery } from "../../providers/commentQuery.ts";

const g = globalThis as any;
const requests: { url: URL; init: RequestInit }[] = [];
/** Answers each archive request from `routes`, by path. */
const serve = (routes: Record<string, unknown>) => {
  requests.length = 0;
  g.fetch = async (input: URL, init: RequestInit) => {
    requests.push({ url: input, init });
    if (!(input.pathname in routes)) return new Response("", { status: 404 });
    const body = routes[input.pathname];
    if (body instanceof Error) throw body;
    if (body instanceof Response) return body;
    return new Response(JSON.stringify(body), { status: 200 });
  };
};

const comment = (id: string, body: string, extra: object = {}) => ({
  kind: "t1",
  data: { id, name: `t1_${id}`, author: `u${id}`, body, created_utc: 1, ...extra },
});

test("restores a removed post from the archive without cookies or referrer", async () => {
  serve({
    "/api/posts/ids": {
      data: [
        { id: "p", title: "Original", author: "op", selftext: "Body", is_self: true, retrieved_on: 50 },
      ],
    },
  });
  const copy = await archivedPost("t3_p");
  assert.equal(requests[0]?.url.searchParams.get("ids"), "p");
  assert.equal(requests[0]?.init.credentials, "omit");
  assert.equal(requests[0]?.init.referrerPolicy, "no-referrer");
  assert.equal(copy.capturedAt, 50000);
  const live = {
    ...copy,
    title: "[ Removed by moderator ]",
    author: "[deleted]",
    body: "[removed]",
    score: 9,
    removed: "mods" as const,
  };
  const merged = withArchivedPost(live, copy);
  assert.equal(merged.title, "Original");
  assert.equal(merged.body, "Body");
  assert.equal(merged.score, 9);
  assert.equal("removed" in merged, false);
});

test("tells a missing copy from an unreachable archive", async () => {
  serve({ "/api/posts/ids": { data: [] } });
  await assert.rejects(archivedPost("p"), (e: ArchiveError) => e.kind === "missing");
  // The author deleted it later, so the archive's copy isn't shown.
  serve({
    "/api/posts/ids": { data: [{ id: "p", selftext: "x", _meta: { removal_type: "deleted" } }] },
  });
  await assert.rejects(archivedPost("p"), (e: ArchiveError) => e.kind === "missing");
  serve({ "/api/posts/ids": new TypeError("Failed to fetch") });
  await assert.rejects(archivedPost("p"), (e: ArchiveError) => e.kind === "unreachable");
  serve({ "/api/posts/ids": { data: null, error: "Query timed out" } });
  await assert.rejects(archivedPost("p"), (e: ArchiveError) => e.kind === "unreachable");
  serve({});
  await assert.rejects(archivedPost("p"), (e: ArchiveError) => e.kind === "unreachable");
});

test("fills removed comments with archived copies and marks the rest missing", async () => {
  const live = normalizeComments([
    comment("a", "[removed]", {
      author: "[deleted]",
      score: 12,
      replies: { kind: "Listing", data: { children: [comment("b", "[removed]", { author: "[deleted]" })] } },
    }),
    comment("c", "[deleted]", { author: "[deleted]" }),
    comment("d", "Visible"),
  ]).comments;
  const ids = ["t1_a", "t1_b"];
  serve({
    "/api/comments/ids": {
      data: [comment("a", "Restored text", { is_submitter: true }).data],
    },
  });
  const found = await archivedComments(ids);
  assert.equal(requests[0]?.url.searchParams.get("ids"), "a,b");
  const items = new Map<string, ItemRestore>([
    ["t1_a", { status: "done", source: "Arctic Shift", comment: found.get("t1_a") }],
    ["t1_b", { status: "missing" }],
  ]);
  const tree = withArchived(live, items);
  const [a, c, d] = tree as [CommentNode, CommentNode, CommentNode];
  assert.equal(a.body, "Restored text");
  assert.equal(a.author, "ua");
  assert.equal(a.score, 12);
  assert.equal(a.isSubmitter, true);
  assert.equal(a.archive, "restored");
  assert.equal("removed" in a, false);
  assert.equal(a.replies[0]?.archive, "missing");
  assert.equal(a.replies[0]?.body, "[removed]");
  // Deleted by its author: never looked up.
  assert.equal(c.removed, "author");
  assert.equal(c.archive, undefined);
  assert.equal(d.body, "Visible");
  items.set("t1_a", { status: "done", source: "Arctic Shift", comment: found.get("t1_a"), hidden: true });
  const hidden = withArchived(live, items);
  assert.equal(hidden[0]?.body, "[removed]");
  assert.equal(hidden[0]?.replies[0]?.archive, "missing");
});

test("looks up comments in batches of 500", async () => {
  serve({ "/api/comments/ids": { data: [] } });
  const ids = Array.from({ length: 501 }, (_, i) => `t1_${i.toString(36)}`);
  const found = await archivedComments(ids);
  assert.equal(found.size, 0);
  assert.equal(requests.length, 2);
  assert.equal(requests[1]?.url.searchParams.get("ids"), (500).toString(36));
});

test("builds a whole thread from the archive, blanking author deletions", async () => {
  serve({
    "/api/posts/ids": { data: [{ id: "p", title: "T", selftext: "Body", is_self: true }] },
    "/api/comments/tree": {
      data: [
        comment("a", "Kept", {
          score: 1,
          replies: {
            kind: "Listing",
            data: {
              children: [
                comment("b", "Gone later", { _meta: { removal_type: "deleted" } }),
                { kind: "more", data: { id: "m", children: ["x"] } },
              ],
            },
          },
        }),
        comment("z", "Top", { score: 5 }),
      ],
    },
  });
  const page = await archivedThread(await archivedPost("t3_p"), 100);
  const tree = requests.find((r) => r.url.pathname === "/api/comments/tree");
  assert.equal(tree?.url.searchParams.get("link_id"), "t3_p");
  assert.equal(tree?.url.searchParams.get("limit"), "100");
  assert.equal(page.post.body, "Body");
  const [a] = page.comments;
  assert.equal(a?.replies[0]?.body, "[deleted]");
  assert.equal(a?.replies[0]?.author, "[deleted]");
  assert.equal(a?.replies[0]?.removed, "author");
  assert.equal(a?.moreReplies, true);
  assert.deepEqual(
    sortArchived(page.comments, "top").map((c) => c.id),
    ["t1_z", "t1_a"],
  );
  assert.deepEqual(
    sortArchived(page.comments, "new").map((c) => c.id),
    ["t1_a", "t1_z"],
  );
});

test("PullPush gets only missing IDs, excluding known deletions, and ignores unrelated hits", async () => {
  const deleted = new Set<string>();
  serve({
    "/api/posts/ids": { data: [{ id: "p", title: "Gone", removed_by_category: "deleted" }] },
    "/api/comments/ids": { data: [
      comment("a", "Private", { _meta: { removal_type: "deleted" } }).data,
      comment("b", "[removed]").data,
    ] },
    "/reddit/search/comment/": { data: [
      comment("a", "Never show").data,
      comment("b", "Found").data,
      comment("c", "[deleted]").data,
      comment("other", "Wrong ID").data,
    ] },
  });
  const primary = { source: "Arctic Shift" as const, deleted };
  const backup = { source: "PullPush" as const, deleted };
  await assert.rejects(archivedPost("t3_p", primary), ArchiveError);
  await assert.rejects(archivedPost("t3_p", backup), ArchiveError);
  const ids = ["t1_a", "t1_b", "t1_c"];
  assert.equal((await archivedComments(ids, primary)).size, 0);
  const found = await archivedComments(ids, backup);
  assert.deepEqual([...found.keys()], ["t1_b"]);
  assert.equal(found.get("t1_b")?.body, "Found");
  assert.equal(requests.length, 3);
  assert.equal(requests[2]?.url.origin, "https://api.pullpush.io");
  assert.equal(requests[2]?.url.searchParams.get("ids"), "b,c");
  assert.equal(requests[2]?.init.credentials, "omit");
  assert.equal(requests[2]?.init.referrerPolicy, "no-referrer");
});

test("PullPush rebuilds a bounded thread from unordered comments, excluding other threads", async () => {
  const lookup = { source: "PullPush" as const, deleted: new Set<string>() };
  const post = { id: "p", title: "Right", selftext: "Body", is_self: true };
  serve({
    "/reddit/search/submission/": { data: [{ ...post, id: "q", title: "Wrong" }, post] },
    "/reddit/search/comment/": { data: [
      comment("b", "Reply", { link_id: "t3_p", parent_id: "t1_a" }).data,
      comment("a", "Deleted later", { link_id: "t3_p", parent_id: "t3_p", _meta: { removal_type: "deleted" } }).data,
      comment("c", "Unrelated", { link_id: "t3_q" }).data,
      comment("d", "Orphan", { link_id: "t3_p", parent_id: "t1_unknown" }).data,
    ] },
  });
  const result = await archivedThread(await archivedPost("t3_p", lookup), 100, lookup.source);
  assert.equal(requests[0]?.url.searchParams.get("ids"), "p");
  assert.equal(requests[1]?.url.searchParams.get("link_id"), "t3_p");
  assert.equal(requests[1]?.url.searchParams.get("size"), "100");
  assert.equal(result.post.title, "Right");
  assert.deepEqual(result.comments.map((c) => c.body), ["[deleted]", "Orphan"]);
  assert.equal(result.comments[0]?.replies[0]?.body, "Reply");
  assert.equal(result.moreComments, false);
  serve({});
  const partial = await archivedThread(result.post, 100, lookup.source);
  assert.equal(requests.length, 1, "reuse the recovered post when retrying comments");
  assert.equal(partial.post.body, "Body");
  assert.match(partial.notice!, /Couldn't load comments/);
});

test("Wayback fills gaps without replacing recoveries or reviving author deletions", () => {
  const first = normalizeComments([
    comment("a", "Original"), comment("b", "[deleted]"), comment("c", "[removed]"),
    comment("d", "Orphan", { parent_id: "t1_c" }),
  ]).comments;
  const more = normalizeComments([
    comment("a", "Different"), comment("b", "Private"), comment("c", "From Wayback"),
    comment("d", "Duplicate", { parent_id: "t1_c" }),
  ]).comments.map((node) => ({ ...node, waybackAt: 123 }));
  const merged = addWaybackComments(first, more);
  assert.deepEqual(merged.map((c) => c.body), ["Original", "[deleted]", "From Wayback"]);
  assert.deepEqual(merged[2]?.replies.map((c) => c.body), ["Orphan"]);
  assert.equal(first[2]?.replies.length, 0);
  const live = withArchived(first, new Map([["t1_c", { status: "done", source: "Wayback", comment: more[2] }]]));
  assert.equal(live[2]?.waybackAt, 123);
});

test("Wayback gets the thread path without tracking data or a focused comment", () => {
  const prefix = "https://web.archive.org/web/*/https://www.reddit.com";
  assert.equal(waybackUrl("t3_p", "https://old.reddit.com/r/sub/comments/p/title/c/?context=3#foo"),
    prefix + "/r/sub/comments/p/title/");
  assert.equal(waybackUrl("p", "/r/sub/comments/p/title/?utm_source=share"), prefix + "/r/sub/comments/p/title/");
  assert.equal(waybackUrl("p", "https://www.reddit.com/r/sub/comments/other/title/"), prefix + "/comments/p/");
  assert.equal(waybackUrl("t3_p"), prefix + "/comments/p/");
});

test("loads a comment's replies from the archive's subtree", async () => {
  serve({
    "/api/comments/tree": {
      data: [
        comment("a", "Parent", {
          replies: { kind: "Listing", data: { children: [comment("b", "Child")] } },
        }),
      ],
    },
  });
  const result = await archivedReplies("t3_p", "t1_a");
  assert.equal(requests[0]?.url.searchParams.get("parent_id"), "t1_a");
  assert.deepEqual(result.replies.map((c) => c.body), ["Child"]);
  assert.equal(result.more, false);
});

const archivedComment = (id: string, created: number, extra: object = {}) => ({
  id,
  author: "someone",
  body: `text ${id}`,
  link_id: "t3_post1",
  subreddit: "singapore",
  score: 2,
  created_utc: created,
  ...extra,
});

test("searches one user's archived comments with the query as parameters", async () => {
  serve({
    "/api/comments/search": {
      data: [
        archivedComment("c2", 2000),
        archivedComment("c1", 1000, { body: "[deleted]" }),
      ],
    },
    "/api/posts/ids": { data: [{ id: "post1", title: "The post" }] },
  });
  const page = await archivedUserComments(
    "someone",
    { ...emptyQuery(), all: ["milk"], none: ["coffee"], community: "singapore" },
    { from: "2020-01-01", to: "2020-12-31" },
  );
  const params = requests[0]!.url.searchParams;
  assert.equal(params.get("author"), "someone");
  assert.equal(params.get("body"), "milk -coffee");
  assert.equal(params.get("subreddit"), "singapore");
  assert.equal(params.get("after"), String(Date.UTC(2020, 0, 1) / 1000));
  // The last day is included.
  assert.equal(params.get("before"), String(Date.UTC(2021, 0, 1) / 1000));
  assert.equal(params.get("sort"), "desc");
  assert.equal(requests[0]!.init.credentials, "omit");
  assert.equal(requests[1]!.url.searchParams.get("ids"), "post1");
  // Deleted by the author: not shown. Fewer than a page: no next page.
  assert.deepEqual(
    page.items.map((c) => [c.id, c.postTitle, c.postId]),
    [["t1_c2", "The post", "t3_post1"]],
  );
  assert.equal(page.before, null);
});

test("pages the archive by date and tells a rate limit and a slow query apart", async () => {
  serve({
    "/api/comments/search": {
      data: Array.from({ length: 100 }, (_, i) => archivedComment(`c${i}`, 5000 - i)),
    },
    "/api/posts/ids": new TypeError("Failed to fetch"),
  });
  const page = await archivedUserComments("someone", emptyQuery(), {}, 9000);
  assert.equal(requests[0]!.url.searchParams.get("before"), "9000");
  assert.equal(requests[0]!.url.searchParams.has("body"), false);
  assert.equal(page.before, 4901);
  // Titles failed: the comments still come back.
  assert.equal(page.items.length, 100);
  serve({
    "/api/comments/search": new Response("", { status: 429, headers: { "X-RateLimit-Reset": "12" } }),
  });
  await assert.rejects(
    archivedUserComments("someone", emptyQuery()),
    (e: ArchiveError) => e.kind === "busy" && e.retryAfter === 12 && /12 seconds/.test(e.message),
  );
  serve({ "/api/comments/search": { data: null, error: "Query timed out" } });
  await assert.rejects(
    archivedUserComments("someone", emptyQuery()),
    (e: ArchiveError) => e.kind === "timeout",
  );
  assert.equal(dayStart("2020-02-30x"), undefined);
});

test("searches one user's archived posts, checking the words the archive can't", async () => {
  serve({
    "/api/posts/search": {
      data: [
        { id: "a1", title: "Oat milk curdles", selftext: "why", author: "someone", subreddit: "cooking", created_utc: 3 },
        { id: "a2", title: "Coffee with milk", selftext: "", author: "someone", subreddit: "cooking", created_utc: 2 },
        { id: "a3", title: "milk", selftext: "[deleted]", author: "someone", subreddit: "cooking", created_utc: 1 },
      ],
    },
  });
  const page = await archivedUserPosts(
    "someone",
    { ...emptyQuery(), all: ["milk"], none: ["coffee"], community: "cooking" },
    { to: "2020-01-01" },
  );
  const params = requests[0]!.url.searchParams;
  assert.equal(params.get("query"), "milk");
  assert.equal(params.get("subreddit"), "cooking");
  assert.equal(params.get("before"), String(Date.UTC(2020, 0, 2) / 1000));
  assert.deepEqual(page.items.map((p) => p.id), ["t3_a1"]);
  assert.equal(page.before, null);
});

const asItem = (comment: ReturnType<typeof listingOf>) => ({ type: "comment" as const, comment });
const listingOf = (id: string, body: string) => ({
  id,
  author: "someone",
  body,
  score: 1,
  createdAt: 0,
  subreddit: "s",
  postId: "t3_p",
  postTitle: "",
  permalink: "",
});

test("shows the archive's finds as Reddit has them now", () => {
  const listing = listingOf;
  const archived = [
    { ...listing("t1_same", "same"), postTitle: "Title" },
    listing("t1_edited", "old words"),
    listing("t1_deleted", "kept words"),
    listing("t1_gone", "only here"),
    listing("t1_shown", "already listed"),
  ].map(asItem);
  const live = [
    { ...listing("t1_same", "same"), score: 40 },
    listing("t1_edited", "new words"),
    listing("t1_deleted", "[deleted]"),
  ].map(asItem);
  const results = withLive(archived, live, new Set(["t1_shown"]));
  assert.deepEqual(withLive(archived.slice(0, 1), null, new Set()), [{ item: archived[0], unverified: true }]);
  const comments = results.map((r) => (r.item.type === "comment" ? r.item.comment : null)!);
  assert.deepEqual(
    results.map((r, i) => [comments[i]!.id, comments[i]!.body, r.archived ?? null, r.gone ?? false]),
    [
      ["t1_same", "same", null, false],
      ["t1_edited", "new words", "old words", false],
      ["t1_deleted", "kept words", "kept words", true],
      ["t1_gone", "only here", "only here", true],
    ],
  );
  assert.equal(comments[0]!.score, 40);
  assert.equal(comments[0]!.postTitle, "Title");
  // Posts: Reddit's copy while it shows one, else the archive's.
  const post = (id: string, extra: object = {}) => ({ type: "post" as const, post: { id, title: id, author: "someone", ...extra } as any });
  assert.deepEqual(
    withLive([post("t3_live"), post("t3_removed"), post("t3_missing")], [post("t3_live", { score: 9 }), post("t3_removed", { removed: "mods" })], new Set())
      .map((r) => [r.item.type === "post" ? r.item.post.id : "", r.gone ?? false, (r.item as any).post.score ?? null]),
    [["t3_live", false, 9], ["t3_removed", true, null], ["t3_missing", true, null]],
  );
});

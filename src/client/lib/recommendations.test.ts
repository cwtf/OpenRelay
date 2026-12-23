import test from "node:test";
import assert from "node:assert/strict";
import { initial, recommend, rankFeed } from "./recommendations.ts";
import type { PostSummary } from "../../shared/api.ts";

const signal = new AbortController().signal;
const pick = (name: string) => ({ name, reason: "Related to r/test" });

test("recommendations cover all batches, verify names, and exclude joined, muted, duplicate and invalid results", async () => {
  const names = Array.from({ length: 1001 }, (_, i) => "test" + i);
  const sent: string[] = [], checked: string[] = [];
  const plan = await recommend(names, "find communities", "For you", undefined, new Set(["ignored"]), async (_, messages) => {
    const input = JSON.parse(messages[0]!.content);
    sent.push(...input.subscriptions);
    assert.deepEqual(Object.keys(input), ["request", "style", "subscriptions"]);
    return JSON.stringify({ topics: ["Space"], boost: ["test5", "invalid"], picks:
      ["Test1000", "u_user", "Ignored", "r/Stars", "stars", "https://example.org", "missing", "mature", "joined", "all"].map(pick) });
  }, async name => {
    checked.push(name);
    if (name === "missing") throw new Error("missing");
    return { name, nsfw: name === "mature", subscribed: name === "joined" };
  }, signal, () => {});
  assert.deepEqual(sent, names);
  assert.deepEqual(checked, ["Stars", "missing", "mature", "joined"]);
  assert.deepEqual(plan.picks.map(p => p.name), ["Stars"]);
  assert.deepEqual(plan.boost, ["test5"]);
  assert.deepEqual(plan.topics, ["space"]);
});

test("cancellation and malformed model output cannot trigger community lookups", async () => {
  const controller = new AbortController();
  const run = (complete: () => Promise<string>) => recommend(["test"], "test", "For you", initial,
    new Set(), complete, async () => { assert.fail("unexpected lookup"); }, controller.signal, () => {});
  await assert.rejects(run(async () => "bad reply"), /invalid recommendation/);
  await assert.rejects(run(async () => {
    controller.abort();
    return JSON.stringify({ picks: [pick("example")] });
  }), { name: "AbortError" });
});

const post = (subreddit: string, i: number) => ({
  subreddit, id: "t3_" + i, title: "Post " + i, createdAt: 1000, score: 5, comments: 2,
} as PostSummary);

test("feed filters sources and duplicates and applies the chosen discovery mix", () => {
  const mine = Array.from({ length: 8 }, (_, i) => post("HomeSub", i));
  const extra = Array.from({ length: 8 }, (_, i) => post("NewSub", i + 10));
  const pool = [...mine, ...extra, ...mine, post("unverified", 30), post("muted", 31),
    post("dismissed", 32), { ...post("NewSub", 33), nsfw: true }, { ...post("NewSub", 34), privateCommunity: true as const }];
  const run = (mix: typeof initial.mix) => rankFeed(pool, { ...initial, mix, dismissed: ["dismissed"],
    picks: ["newsub", "dismissed"].map(pick) }, new Set(["homesub", "muted"]), new Set(), new Set(["muted"]));
  assert.deepEqual(run("Joined only").map(r => r.post), mine);
  assert.equal(run("Balanced").filter(r => r.discovery).length, 2);
  assert.deepEqual(run("More discovery").map(r => r.post), mine.flatMap((p, i) => [p, extra[i]]));
});

test("local feedback, favourites and topic preferences affect ranking", () => {
  const posts = [post("one", 1), post("two", 2), { ...post("three", 3), title: "Hiking" }];
  const rank = (prefs: Partial<typeof initial>) => rankFeed(posts, { ...initial, ...prefs },
    new Set(["one", "two", "three"]), new Set(["two"]), new Set()).map(item => item.post.subreddit);
  assert.equal(rank({})[0], "two");
  assert.equal(rank({ focus: "hiking" })[0], "three");
  assert.equal(rank({ reduced: ["two"] }).at(-1), "two");
  assert.equal(rank({ promoted: ["one"] })[0], "one");
});

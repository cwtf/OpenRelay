import assert from "node:assert/strict";
import test from "node:test";
import { SAVED_MEDIA_MAX, type SavedMedia } from "./savedMedia.ts";
import {
  buildFile,
  describeChanges,
  listChanges,
  listCounts,
  mergeMuted,
  mergeSaved,
  parseFile,
  planSiteMutes,
  planSync,
  type SyncLists,
} from "./syncState.ts";

const image = (n: number, savedAt = n): SavedMedia => ({
  url: `https://i.redd.it/abcde${n}.png`,
  width: 0,
  height: 0,
  savedAt,
});
const urls = (list: SavedMedia[]) => list.map((item) => item.url);
const lists = (savedMedia: SavedMedia[] = []): SyncLists => ({ savedMedia });

test("a first sync combines both sides", () => {
  assert.deepEqual(mergeMuted(null, ["funny", "pics"], ["Pics", "news"]), ["funny", "news", "pics"]);
});

test("a removal on either side wins over the side that still has it", () => {
  const base = ["funny", "news", "pics"];
  // Unmuted news here, pics on another device, muted memes there.
  assert.deepEqual(mergeMuted(base, ["funny", "pics"], ["funny", "memes", "news"]), [
    "funny",
    "memes",
  ]);
});

test("additions on both sides are kept", () => {
  assert.deepEqual(mergeMuted(["a"], ["a", "b"], ["a", "c"]), ["a", "b", "c"]);
});

test("a device with an older base still takes removals made since", () => {
  // Device C last synced when a, b and c were muted; others removed b since.
  assert.deepEqual(mergeMuted(["a", "b", "c"], ["a", "b", "c", "d"], ["a", "c"]), ["a", "c", "d"]);
});

test("saved media keeps local order and places remote-only items by date", () => {
  const local = [image(5), image(1)];
  const remote = [image(9), image(5), image(3)];
  assert.deepEqual(urls(mergeSaved(null, local, remote)), urls([image(9), image(5), image(3), image(1)]));
});

test("saved media removed on another device is removed here", () => {
  const base = [image(2), image(1)];
  assert.deepEqual(urls(mergeSaved(base, [image(2), image(1)], [image(1)])), urls([image(1)]));
});

test("saved media takes what only the other side knows about an item", () => {
  const local = [{ ...image(1) }];
  const remote = [{ ...image(1), asset: "abcde1", width: 400, height: 300 }];
  const [merged] = mergeSaved(null, local, remote);
  assert.equal(merged?.asset, "abcde1");
  assert.equal(merged?.width, 400);
});

test("saved media is cut to the newest limit", () => {
  const local = Array.from({ length: SAVED_MEDIA_MAX }, (_, i) => image(1000 - i));
  const remote = [image(2000)];
  const merged = mergeSaved(null, local, remote);
  assert.equal(merged.length, SAVED_MEDIA_MAX);
  assert.equal(merged[0]?.url, image(2000).url);
});

test("a first sync can take either side's lists instead", () => {
  const local = lists([image(1)]);
  const remote = lists([image(2)]);
  assert.deepEqual(urls(planSync(null, local, remote, "remote").local.savedMedia), [image(2).url]);
  assert.deepEqual(urls(planSync(null, local, remote, "local").remote.savedMedia), [image(1).url]);
  // With a base, the choice doesn't apply.
  assert.equal(planSync(lists(), local, remote, "remote").local.savedMedia.length, 2);
});

test("the file round-trips and drops what a device couldn't save", () => {
  const file = buildFile(lists([image(1)]), "Chrome", 0);
  assert.equal("muted" in file, false);
  const parsed = parseFile(
    JSON.stringify({ ...file, savedMedia: [...file.savedMedia, { url: "javascript:alert(1)" }] }),
  );
  assert.equal(parsed.kind, "ok");
  if (parsed.kind !== "ok") return;
  assert.deepEqual(urls(parsed.lists.savedMedia), [image(1).url]);
  assert.equal(parsed.device, "Chrome");
});

test("muted communities older versions synced are kept in the file, checked", () => {
  const parsed = parseFile(
    JSON.stringify({
      ...buildFile(lists(), "Chrome", 0),
      muted: { reddit: ["funny", "<script>", 4], "bad host!": ["x"], "lemmy.world": ["memes"] },
    }),
  );
  assert.equal(parsed.kind, "ok");
  if (parsed.kind !== "ok") return;
  assert.deepEqual(parsed.muted, { reddit: ["funny"], "lemmy.world": ["memes"] });
  assert.deepEqual(buildFile(parsed.lists, "Chrome", 0, parsed.muted).muted, parsed.muted);
});

test("a file from a newer version is refused, and junk is invalid", () => {
  assert.equal(parseFile(JSON.stringify({ format: "openrelay-sync", version: 99 })).kind, "newer");
  assert.equal(parseFile("not json").kind, "invalid");
  assert.equal(parseFile(JSON.stringify({ format: "other", version: 1 })).kind, "invalid");
});

test("changes are counted and described", () => {
  const before = lists([image(1), image(3)]);
  const after = lists([image(1), image(2)]);
  const changes = listChanges(before, after);
  assert.deepEqual(changes, { savedAdded: 1, savedRemoved: 1 });
  assert.equal(describeChanges(changes), "1 GIF or image added, 1 GIF or image removed");
  assert.deepEqual(listCounts(after), { saved: 2 });
});

test("syncing with the site's muted list copies changes both ways", () => {
  // Muted here since the last sync: a; unmuted here: b. On the site: c added, d removed.
  const plan = planSiteMutes(["b", "d", "e"], ["a", "d", "e"], ["b", "c", "e"], false);
  assert.deepEqual(plan, {
    merged: ["a", "c", "e"],
    muteThere: ["a"],
    unmuteThere: ["b"],
    addedHere: ["c"],
    removedHere: ["d"],
  });
});

test("a first or partial sync with the site only combines the lists", () => {
  const expected = {
    merged: ["a", "B", "c"],
    muteThere: ["a"],
    unmuteThere: [],
    addedHere: ["c"],
    removedHere: [],
  };
  assert.deepEqual(planSiteMutes(null, ["a", "B"], ["b", "c"], false), expected);
  assert.deepEqual(planSiteMutes(["a", "b", "c"], ["a", "B"], ["b", "c"], true), expected);
});

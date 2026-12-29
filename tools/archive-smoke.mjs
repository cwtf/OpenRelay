import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

// Restoring removed threads from Arctic Shift and the backups, against fixture
// Reddit and fixture archive answers: nothing reaches the archive until the
// button is pressed. Only Wayback needs the thread URL.
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright"
);
const out = resolve("test-results");
await mkdir(out, { recursive: true });
const profile = await mkdtemp(resolve(out, "archive-profile-"));
// Headless Chrome cannot accept the optional replay-host prompt.
const ext = await mkdtemp(resolve(out, "archive-dist-"));
await cp(resolve("dist"), ext, { recursive: true });
const manifest = JSON.parse(await readFile(resolve(ext, "manifest.json"), "utf8"));
manifest.host_permissions = ["https://web.archive.org/*"];
await writeFile(resolve(ext, "manifest.json"), JSON.stringify(manifest));
const context = await chromium.launchPersistentContext(profile, {
  channel: "chromium",
  headless: true,
  executablePath: process.env.CHROMIUM_PATH || undefined,
  args: [
    `--disable-extensions-except=${ext}`,
    `--load-extension=${ext}`,
  ],
  viewport: { width: 1280, height: 900 },
});
const errors = [];
const t1 = (id, body, extra = {}) => ({
  kind: "t1",
  data: { id, name: `t1_${id}`, author: `user_${id}`, body, score: 1, created_utc: 1700000100, ...extra },
});
// Removed by the moderators, as Reddit shows it now.
const removed = {
  id: "rem1",
  name: "t3_rem1",
  title: "[ Removed by moderator ]",
  author: "[deleted]",
  subreddit: "test",
  permalink: "/r/test/comments/rem1/removed/",
  is_self: true,
  selftext: "[removed]",
  removed_by_category: "moderator",
  score: 40,
  num_comments: 4,
  created_utc: 1700000000,
};
const removedComments = [
  t1("ca", "[removed]", { author: "[deleted]", parent_id: "t3_rem1" }),
  t1("cb", "Still visible on Reddit", { parent_id: "t3_rem1" }),
  t1("cc", "[deleted]", { author: "[deleted]", parent_id: "t3_rem1" }),
  t1("cd", "[removed]", { author: "[deleted]", parent_id: "t3_rem1" }),
];
let currentPost = removed;
// Reddit refuses these threads outright.
const gone = { ...removed, id: "gone1", name: "t3_gone1", title: "Gone thread", permalink: "/r/test/comments/gone1/gone/", author: "op_gone", selftext: "", removed_by_category: undefined };
const missing = { ...gone, id: "miss1", name: "t3_miss1", title: "Missing thread", permalink: "/r/test/comments/miss1/missing/" };

await context.route(/^https:\/\/(www|old)\.reddit\.com\//, (route) => {
  const url = new URL(route.request().url());
  if (/^\/(r\/test\/)?comments\/rem1\.json$/.test(url.pathname))
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify([
        { data: { children: [{ kind: "t3", data: currentPost }] } },
        { data: { children: removedComments } },
      ]),
    });
  if (/^\/(r\/test\/)?comments\/(gone1|miss1)\.json$/.test(url.pathname))
    return route.fulfill({ status: 404, contentType: "application/json", body: "{}" });
  if (url.pathname.endsWith(".json"))
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(
        url.pathname.includes("/comments/")
          ? [{ data: { children: [] } }, { data: { children: [] } }]
          : {
              data: {
                after: null,
                children: [removed, gone, missing].map((data) => ({ kind: "t3", data })),
              },
            },
      ),
    });
  return route.fulfill({
    contentType: "text/html",
    body: "<!doctype html><title>Reddit fixture</title><h1>Reddit fixture</h1>",
  });
});

const archive = [];
let arcticOffline = false;
let deletedComment = false;
let goneTries = 0;
await context.route(/^https:\/\/arctic-shift\.photon-reddit\.com\//, (route) => {
  const request = route.request();
  const url = new URL(request.url());
  archive.push({ path: url.pathname, params: Object.fromEntries(url.searchParams), headers: request.headers() });
  if (arcticOffline) return route.abort("failed");
  const answer = (data) =>
    route.fulfill({
      contentType: "application/json",
      headers: { "Access-Control-Allow-Origin": "*" },
      body: JSON.stringify({ data }),
    });
  const ids = url.searchParams.get("ids");
  if (url.pathname === "/api/posts/ids") {
    if (ids === "rem1")
      return answer([{ ...removed, title: "Original title", author: "op_user", selftext: "Original **body** text", removed_by_category: null, retrieved_on: 1700000050 }]);
    if (ids === "gone1") {
      // The first try finds the archive down; the retry gets through.
      if (++goneTries === 1) return route.abort("failed");
      return answer([{ ...gone, selftext: "The archived body", is_self: true, retrieved_on: 1700000060 }]);
    }
    return answer([]);
  }
  if (url.pathname === "/api/comments/ids")
    return answer([
      t1("ca", "Restored comment text", { author: "commenter" }).data,
      ...(deletedComment ? [t1("cd", "[deleted]").data] : []),
    ]);
  if (url.pathname === "/api/comments/tree" && url.searchParams.get("parent_id") === "t1_low")
    return answer([t1("low", "Low score", { replies: { kind: "Listing", data: { children: [t1("deep", "A reply from the archive", { parent_id: "t1_low" })] } } })]);
  if (url.pathname === "/api/comments/tree")
    return answer([
      t1("low", "Low score", {
        score: 2,
        replies: { kind: "Listing", data: { children: [{ kind: "more", data: { id: "m1", children: ["deep"] } }] } },
      }),
      t1("high", "High score", { score: 50 }),
      t1("bye", "Gone later", { score: 9, _meta: { removal_type: "deleted" } }),
    ]);
  return route.fulfill({ status: 404, body: "" });
});

const backups = [];
const firstBackup = Promise.withResolvers();
let failBackup = false;
let backupMissing = true;
await context.route("https://api.pullpush.io/**", async (route) => {
  const request = route.request();
  const url = new URL(request.url());
  backups.push({ path: url.pathname, params: Object.fromEntries(url.searchParams), headers: request.headers() });
  if (backups.length === 1) await firstBackup.promise;
  if (failBackup) return route.abort("failed");
  const data = url.searchParams.has("link_id")
    ? [t1("child", "Backup reply", { link_id: "t3_miss1", parent_id: "t3_miss1" }).data]
    : url.searchParams.get("ids") === "cd"
      ? [t1("cd", "Only on PullPush").data]
      : backupMissing ? [] : [{ ...missing, selftext: "Backup post" }];
  return route.fulfill({
    contentType: "application/json",
    headers: { "Access-Control-Allow-Origin": "*" },
    body: JSON.stringify({ data }),
  });
});
const wayback = [];
const lookups = [];
const leaks = [];
await context.route("https://trap.invalid/**", (route) => {
  leaks.push(route.request().url());
  return route.abort();
});
await context.route("https://archive.org/wayback/available**", (route) => {
  const url = new URL(route.request().url());
  const thread = url.searchParams.get("url");
  lookups.push(thread);
  const timestamp = url.searchParams.has("timestamp") ? "20231115011515" : "20240102123456";
  const target = backupMissing ? "https://trap.invalid/" : thread;
  return route.fulfill({
    headers: { "Access-Control-Allow-Origin": "*" },
    json: { archived_snapshots: { closest: {
      available: true, status: "200", timestamp, url: `http://web.archive.org/web/${timestamp}/${target}`,
    } } },
  });
});
await context.route("https://web.archive.org/**", (route) => {
  const url = route.request().url();
  wayback.push(url);
  if (url.includes("/web/*/")) return route.fulfill({ contentType: "text/html", body: "Wayback calendar" });
  const headers = route.request().headers();
  assert.equal(headers.cookie, undefined);
  assert.equal(headers.referer, undefined);
  const post = '<shreddit-post id="t3_rem1" author="op" post-title="Captured title" post-type="text"><div slot="text-body"><p>Restored Wayback post</p></div></shreddit-post>';
  const html = url.includes("/rem1/") ? post + (url.includes("20240102") ? "" : `
    <template><shreddit-comment thingid="t1_cd" postid="t3_rem1" author="archivist">
      <div slot="comment"><p>Captured comment</p><img src="https://trap.invalid/img">
        <script>fetch("https://trap.invalid/script")</script>![tracker](https://trap.invalid/pixel.png)
      </div></shreddit-comment></template>
    <shreddit-comment thingid="t1_cc" author="private"><p slot="comment">Do not restore</p></shreddit-comment>
    <iframe src="https://trap.invalid/frame"></iframe>`) : `
    <div class="thing link self" data-fullname="t3_miss1" data-author="user">
      <a class="title">Old snapshot title</a><div class="usertext-body"><div class="md">Old post text</div></div>
    </div>
    <div class="thing comment" data-fullname="t1_old">
      <div class="entry"><p class="tagline"><a class="author">writer</a></p><div class="usertext-body"><div class="md">Old comment</div></div></div>
      <div class="thing comment" data-fullname="t1_kid" data-author="other">
        <div class="entry"><div class="usertext-body"><div class="md">Old reply</div></div></div>
      </div>
    </div>`;
  return route.fulfill({ contentType: "text/html", body: html });
});

const page = await context.newPage();
page.on("pageerror", (err) => errors.push(err.message));
async function reader() {
  await page.waitForFunction(() => document.getElementById("openrelay-extension"));
  for (let i = 0; i < 60; i++) {
    const frame = page.frames().find((f) => f.url().startsWith("chrome-extension://"));
    if (frame) {
      await frame.locator(".post-title").first().waitFor();
      return frame;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("Reader iframe did not load");
}
try {
  await page.goto("https://www.reddit.com/r/test/");
  const app = await reader();
  const detail = app.locator(".screen.is-detail");

  // A post removed by the moderators: the bar, and nothing sent yet.
  await app.getByRole("button", { name: removed.title, exact: true }).click();
  const bar = detail.locator(".archive-restore > .archive-bar");
  const restored = detail.locator('.comment[data-cid="t1_ca"]');
  const backup = detail.locator('.comment[data-cid="t1_cd"]');
  const restore = (item) => item.getByRole("button", { name: "Restore from archive" });
  await bar.getByText("Removed by the moderators").waitFor();
  await detail.getByText(/Arctic Shift receives Reddit IDs.*PullPush.*Wayback/).waitFor();
  await detail.getByText("Still visible on Reddit").waitFor();
  await detail.getByText("Deleted by its author").waitFor();
  await restore(restored).waitFor();
  await restore(backup).waitFor();
  assert.equal(await restore(detail).count(), 3, "only the removed post and two moderator removals");
  assert.equal(await detail.locator(".post-selftext").count(), 0, "the [removed] body gives way to the bar");
  await page.waitForTimeout(300);
  assert.deepEqual(archive, [], "nothing reaches the archive before the button is pressed");
  assert.deepEqual(backups, []);
  assert.deepEqual(lookups, []);

  // Leave one lookup pending while another finishes. Neither affects the post.
  await restore(backup).click();
  await backup.getByText("Looking in PullPush…").waitFor();
  assert.deepEqual(archive.map((r) => r.params.ids), ["cd"]);
  await restore(restored).click();
  await restored.getByText("Restored comment text").waitFor();
  await restore(bar).waitFor();
  firstBackup.resolve();
  await backup.getByText("Restored from PullPush").waitFor();
  await restore(bar).click();
  await detail.locator(".post-title", { hasText: "Original title" }).waitFor();
  await detail.locator(".post-selftext strong", { hasText: "body" }).waitFor();
  await detail.getByText(/^Archived copy · captured /).waitFor();
  await restored.getByText("Restored comment text").waitFor();
  await restored.locator(".badge.archive").waitFor();
  await restored.getByText("commenter", { exact: true }).waitFor();
  await backup.getByText("Only on PullPush").waitFor();
  // The author's deletion stays, and was never asked for.
  await detail.locator('.comment[data-cid="t1_cc"]').getByText("Deleted by its author").waitFor();
  assert.deepEqual(
    archive.map((r) => [r.path, r.params.ids]).sort(),
    [["/api/comments/ids", "ca"], ["/api/comments/ids", "cd"], ["/api/posts/ids", "rem1"]],
  );
  for (const { headers } of archive) {
    assert.equal(headers.cookie, undefined, "no cookies go to the archive");
    assert.equal(headers.referer, undefined, "no referrer goes to the archive");
  }

  // Switch back to Reddit's version and again, without asking the archive twice.
  await bar.getByRole("button", { name: "Show removed" }).click();
  await detail.locator(".post-title", { hasText: removed.title }).waitFor();
  await restored.getByText("Restored comment text").waitFor();
  await bar.getByRole("button", { name: "Show archive copy" }).click();
  await detail.locator(".post-title", { hasText: "Original title" }).waitFor();
  await restored.getByRole("button", { name: "Show removed" }).click();
  await restored.getByText("[removed]", { exact: true }).waitFor();
  await backup.getByText("Only on PullPush").waitFor();
  await detail.locator(".post-title", { hasText: "Original title" }).waitFor();
  await restored.getByRole("button", { name: "Show archive copy" }).click();
  await restored.getByText("Restored comment text").waitFor();
  assert.equal(archive.length, 3);
  assert.deepEqual(lookups, [], "PullPush completed the restoration");
  assert.deepEqual(backups.map((r) => [r.path, r.params.ids]), [
    ["/reddit/search/comment/", "cd"],
  ]);
  assert.equal(await detail.getByRole("button", { name: /Try PullPush|Try Wayback/ }).count(), 0);

  // A thread Reddit refuses: offered, the archive is down, then the retry works.
  archive.length = 0;
  await app.getByRole("button", { name: gone.title, exact: true }).click();
  const panel = detail.locator(".archive-refused");
  await panel.getByText("Reddit won't show this post. It may have been removed, or its community may be private or banned.").waitFor();
  await page.waitForTimeout(300);
  assert.deepEqual(archive, []);
  await panel.getByRole("button", { name: "Restore from archive" }).click();
  await panel.getByText("Couldn't reach the archive. Check your connection and try again.").waitFor();
  assert.equal(backups.at(-1).params.ids, "gone1");
  assert.deepEqual(lookups, ["https://www.reddit.com/r/test/comments/gone1/gone/"]);
  await panel.getByRole("button", { name: "Retry archive" }).click();
  await detail.getByText("Archived copy. Reddit no longer shows this thread, so voting and replying are off.").waitFor();
  await detail.getByText("The archived body").waitFor();
  await detail.getByText(/^Captured .* · score and counts as of then$/).waitFor();
  await detail.locator(".action-circle.is-score").waitFor();
  assert.equal(await detail.getByRole("button", { name: "Reply to post" }).count(), 0);
  assert.equal(await detail.locator(".comment .vote-btn").count(), 0, "no voting on an archived thread");
  // Top order, with the author's later deletion blanked again.
  assert.deepEqual(
    await detail.locator(".comment").evaluateAll((rows) => rows.map((r) => r.dataset.cid)),
    ["t1_high", "t1_bye", "t1_low"],
  );
  await detail.locator('.comment[data-cid="t1_bye"]').getByText("Deleted by its author").waitFor();
  assert.equal(await detail.getByText("Gone later").count(), 0);
  // Sorting stays here: New and Old, no Reddit-only sorts.
  await detail.getByRole("button", { name: "Sort comments" }).click();
  const sheet = app.locator(".sheet");
  await sheet.getByText("Old", { exact: true }).waitFor();
  assert.equal(await sheet.getByText("Best", { exact: true }).count(), 0);
  await page.keyboard.press("Escape");
  await sheet.waitFor({ state: "detached" });
  // "Load more replies" asks the archive for that comment's subtree.
  await detail.getByRole("button", { name: "Load more replies" }).click();
  await detail.getByText("A reply from the archive").waitFor();
  assert.ok(archive.some((r) => r.path === "/api/comments/tree" && r.params.parent_id === "t1_low"));
  assert.equal(backups.length, 2);
  assert.equal(lookups.length, 1);

  // Not in the archive: says so, and offers Reddit.
  await app.getByRole("button", { name: missing.title, exact: true }).click();
  const none = detail.locator(".archive-refused");
  await none.getByRole("button", { name: "Restore from archive" }).click();
  await none.getByText("The archive has no copy of this thread.").waitFor();
  await none.getByRole("button", { name: "Open on Reddit" }).waitFor();
  await none.getByRole("button", { name: "Retry Reddit" }).waitFor();
  assert.equal(backups.at(-1).params.ids, "miss1");
  assert.equal(lookups.length, 2);
  await none.getByText("Wayback has no readable copy of this thread.").waitFor();
  assert.deepEqual(wayback, []);
  const tab = context.waitForEvent("page");
  await none.getByRole("button", { name: "Open Wayback calendar" }).click();
  const calendar = await tab;
  await calendar.getByText("Wayback calendar").waitFor();
  assert.deepEqual(wayback, ["https://web.archive.org/web/*/https://www.reddit.com/r/test/comments/miss1/missing/"]);
  await calendar.close();
  // A deletion recorded by the first archive must stop the fallback.
  deletedComment = true;
  await app.getByRole("button", { name: removed.title, exact: true }).click();
  await restore(backup).click();
  await backup.getByText("Not in the archive").waitFor();
  assert.equal(await backup.getByRole("button", { name: "Retry archive" }).count(), 0);
  assert.equal(backups.length, 3);
  assert.equal(lookups.length, 2);

  // A partial PullPush discussion gets additional Wayback replies automatically.
  backupMissing = false;
  await app.getByRole("button", { name: missing.title, exact: true }).click();
  await none.getByRole("button", { name: "Restore from archive" }).click();
  await detail.getByText("Backup post", { exact: true }).waitFor();
  await detail.getByText("Backup reply").waitFor();
  await detail.getByText(/PullPush copy/).waitFor();
  assert.equal(await detail.locator(".comment .vote-btn").count(), 0);
  assert.deepEqual(backups.slice(3).map((r) => [r.path, r.params.ids ?? r.params.link_id]), [
    ["/reddit/search/submission/", "miss1"],
    ["/reddit/search/comment/", "t3_miss1"],
  ]);
  for (const { headers } of backups) {
    assert.equal(headers.cookie, undefined);
    assert.equal(headers.referer, undefined);
  }
  await detail.getByText("Old reply").waitFor();
  await detail.getByText("Backup reply").waitFor();
  await detail.getByText("Backup post", { exact: true }).waitFor();
  assert.equal(await detail.getByText("Old post text").count(), 0);

  // Restore individual removals, trying an earlier capture for a missing comment.
  arcticOffline = true;
  failBackup = true;
  await app.getByRole("button", { name: removed.title, exact: true }).click();
  await restore(bar).click();
  await detail.getByText("Restored Wayback post").waitFor();
  await restore(backup).click();
  await detail.locator('.comment[data-cid="t1_cd"] .wayback-text').getByText(/Captured comment/).waitFor();
  await detail.locator('.comment[data-cid="t1_cd"] .badge').getByText("WAYBACK").waitFor();
  assert.equal(await detail.getByText("Do not restore").count(), 0);
  assert.equal(await detail.locator(".wayback-text img, .wayback-text iframe").count(), 0);
  await bar.getByRole("button", { name: "Show removed" }).click();
  await detail.locator(".post-title", { hasText: removed.title }).waitFor();
  await bar.getByRole("button", { name: "Show archive copy" }).click();
  await detail.getByText("Restored Wayback post").waitFor();
  assert.deepEqual(lookups.slice(3), Array(3).fill("https://www.reddit.com/r/test/comments/rem1/removed/"));

  await app.getByRole("button", { name: missing.title, exact: true }).click();
  await none.getByRole("button", { name: "Restore from archive" }).click();
  await detail.getByText("Old post text").waitFor();
  await detail.getByText("Old comment", { exact: true }).waitFor();
  await detail.getByText("writer", { exact: true }).waitFor();
  await detail.getByText("Old reply").waitFor();
  await detail.getByText(/Wayback snapshot · text only/).waitFor();
  assert.equal(await detail.locator(".comment .vote-btn").count(), 0);
  assert.equal(await detail.getByRole("button", { name: "Reply to post" }).count(), 0);

  // Reddit reinstated the post. Restore is offered only on the removed comments.
  currentPost = { ...removed, title: "Reinstated", author: "op", selftext: "Visible again", removed_by_category: null };
  arcticOffline = false;
  deletedComment = false;
  const beforeDenial = lookups.length;
  await app.evaluate(() => { chrome.permissions.request = async () => false; });
  await app.getByRole("button", { name: removed.title, exact: true }).click();
  await detail.getByRole("button", { name: "Refresh comments" }).click();
  await detail.getByText("Visible again").waitFor();
  assert.equal(await bar.count(), 0);
  assert.equal(await restore(detail).count(), 2);

  // Denying the optional grant leaves the earlier results usable and sends no URL.
  await restore(restored).click();
  await restore(backup).click();
  await backup.getByText(/Wayback access was declined/).waitFor();
  await restored.getByText("Restored comment text").waitFor();
  assert.equal(backups.at(-1).params.ids, "cd");
  assert.equal(lookups.length, beforeDenial);
  failBackup = false;
  await backup.getByRole("button", { name: "Retry archive" }).click();
  await backup.getByText("Only on PullPush").waitFor();
  await restored.getByText("Restored comment text").waitFor();
  assert.equal(archive.at(-1).params.ids, "cd");
  assert.equal(lookups.length, beforeDenial);
  assert.deepEqual(leaks, []);
  assert.deepEqual(errors, []);
  console.log(
    "PASS: independent inline restores, automatic archive fallback, Wayback text in live and read-only threads, earlier capture, inert HTML, deletions, permission denial, retry and calendar.",
  );
} catch (error) {
  await page.screenshot({ path: resolve(out, "archive-smoke-failure.png"), fullPage: true }).catch(() => {});
  throw error;
} finally {
  await context.close();
}

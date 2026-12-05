// Loads the real built extension against Reddit fixtures and walks the
// Relay-style account screens: Profile, User, Compose, Inbox, Moderator,
// Friends and New Post. Every write is captured; nothing reaches Reddit.
import assert from "node:assert/strict";
import { mkdir, mkdtemp } from "node:fs/promises";
import { resolve } from "node:path";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const out = resolve("test-results");
await mkdir(out, { recursive: true });
const context = await chromium.launchPersistentContext(
  await mkdtemp(resolve(out, "account-profile-")),
  {
    channel: "chromium",
    headless: true,
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: [
      `--disable-extensions-except=${resolve("dist")}`,
      `--load-extension=${resolve("dist")}`,
    ],
    viewport: { width: 900, height: 900 },
  },
);
// New Reddit's CSRF cookie, which its image upload lease sends back.
await context.addCookies([
  { name: "csrf_token", value: "fixturecsrf1234", domain: "www.reddit.com", path: "/", secure: true, sameSite: "Strict" },
]);
const errors = [];
const writes = [];
const uploads = [];
const commentSearches = [];
const postSearches = [];
const archiveRequests = [];
// 1x1 PNG, picked as a post's images.
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const pngFile = (name) => ({ name, mimeType: "image/png", buffer: png });
let leases = 0;
const post = (id, title, extra = {}) => ({
  kind: "t3",
  data: {
    id, name: "t3_" + id, title, author: "fixture_user", subreddit: "test",
    permalink: `/r/test/comments/${id}/x/`, url: `https://www.reddit.com/r/test/comments/${id}/x/`,
    is_self: true, selftext: "", score: 5, num_comments: 1, created_utc: 1700000000, ...extra,
  },
});
const comment = (id, body, extra = {}) => ({
  kind: "t1",
  data: {
    id, name: "t1_" + id, body, author: "fixture_user", score: 7, created_utc: 1700000100,
    subreddit: "test", link_id: "t3_p1", link_title: "Profile post",
    permalink: `/r/test/comments/p1/x/${id}/`, ...extra,
  },
});
const listing = (children) => ({ kind: "Listing", data: { after: null, children } });
/** Refuse the feed's JSON, as Reddit sometimes does mid-session. */
let refuseFeed = false;
const htmlPieces = [];
// The inbox as the inbox search reads it: four pages, newest first.
const inboxSearchReads = [];
const inboxEntry = (id, kind, data) => ({
  kind,
  data: { name: id, dest: "fixture_user", new: false, created_utc: Math.floor(Date.now() / 1000) - 3600, ...data },
});
const inboxBob = inboxEntry("t4_s2", "t4", { subject: "Question", body: "Is the milk fresh?", author: "bob", new: true });
const inboxPages = {
  "": [[
    inboxEntry("t4_s0", "t4", { subject: "Hello there", body: "Nothing to see", author: "spez" }),
    inboxEntry("t1_s1", "t1", { type: "comment_reply", link_title: "Oat milk thread", subreddit: "test", body: "Scald it first", author: "carol", context: "/r/test/comments/p1/x/s1/?context=3" }),
  ], "t1_s1"],
  t1_s1: [[inboxBob], "t4_s2"],
  t4_s2: [[inboxEntry("t4_s3", "t4", { subject: "Tea", body: "Unrelated", author: "dan" })], "t4_s3"],
  t4_s3: [[inboxEntry("t1_s4", "t1", { type: "username_mention", link_title: "Breakfast", subreddit: "food", body: "u/fixture_user knows milk", author: "erin" })], null],
};
// Reddit's context view for the inbox reply r1: a long parent, then r1.
const threadWithReply = comment("c0", Array.from({ length: 80 }, (_, i) => "Parent line " + i).join("\n\n"), {
  replies: listing([comment("r1", "A reply to you", { author: "carol", parent_id: "t1_c0" })]),
});
const json = {
  "/api/me.json": { data: { name: "fixture_user", id: "u1", modhash: "fixturemodhash1", is_mod: true, inbox_count: 2 } },
  "/r/test/hot.json": listing([post("p1", "Profile post")]),
  "/r/test/about.json": { data: { display_name: "test", title: "Test community" } },
  "/user/fixture_user/about.json": { data: { name: "fixture_user", link_karma: 1200, comment_karma: 3400, created_utc: 1500000000 } },
  "/user/spez/about.json": { data: { name: "spez", link_karma: 10, comment_karma: 20, created_utc: 1100000000, is_friend: false } },
  "/user/fixture_user/overview.json": listing([post("p1", "Profile post"), comment("c1", "A profile comment")]),
  "/user/spez/overview.json": listing([comment("c2", "Spez speaks", { author: "spez" })]),
  "/user/fixture_user/saved.json": listing([post("s1", "A saved post")]),
  "/message/inbox.json": listing([
    { kind: "t4", data: { name: "t4_m1", subject: "Hello there", body: "A private message", author: "spez", dest: "fixture_user", new: true, created_utc: 1700000200 } },
    { kind: "t1", data: { name: "t1_r1", type: "comment_reply", link_title: "Profile post", subreddit: "test", body: "A reply to you", author: "carol", dest: "fixture_user", new: true, created_utc: 1700000300, context: "/r/test/comments/p1/x/r1/?context=3" } },
  ]),
  "/r/mod/about/modqueue.json": listing([
    post("q1", "Reported post", { user_reports: [["spam", 2]], mod_reports: [] }),
    comment("q2", "Reported comment", { user_reports: [["rude", 1]], mod_reports: [] }),
  ]),
  "/prefs/friends.json": [{ kind: "UserList", data: { children: [{ name: "zed", date: 2 }, { name: "amy", date: 1 }] } }],
  "/r/test/about/rules.json": { rules: [{ short_name: "Be kind", description: "No **insults**." }] },
};
await context.route(/^https:\/\/reddit-uploaded-media\.s3-accelerate\.amazonaws\.com\//, async (route) => {
  const headers = await route.request().allHeaders();
  uploads.push(route.request().url());
  return route.fulfill({
    status: 201,
    headers: { "access-control-allow-origin": headers.origin ?? "*" },
    body: "",
  });
});
// Arctic Shift, for "Search more on Arctic Shift" under a comment search.
await context.route(/^https:\/\/arctic-shift\.photon-reddit\.com\//, async (route) => {
  const request = route.request();
  const url = new URL(request.url());
  archiveRequests.push({ url, headers: await request.allHeaders() });
  return route.fulfill({
    contentType: "application/json",
    headers: { "access-control-allow-origin": "*" },
    body: JSON.stringify({
      data:
        url.pathname === "/api/comments/search"
          ? [
              // Reddit's search already listed this one.
              { id: "k1", author: "fixture_user", body: "Oat milk in teh", link_id: "t3_p9", subreddit: "test", score: 1, created_utc: 1600000000 },
              { id: "k3", author: "fixture_user", body: "Old milk story", link_id: "t3_p9", subreddit: "test", score: 3, created_utc: 1500000000 },
            ]
          : [{ id: "p9", title: "Milk thread" }],
    }),
  });
});
/** New Reddit's comment search results, as its page renders them (trimmed). */
const commentResultsPage = (ids) =>
  ids
    .map((id) => {
      const context = JSON.stringify({
        action_info: { position: 0, type: "comment" },
        comment: { id, parent_id: "t3_p9", post_id: "t3_p9" },
        post: { id: "t3_p9", title: "Milk thread" },
        subreddit: { name: "test" },
      }).replace(/"/g, "&quot;");
      return `<search-telemetry-tracker data-faceplate-tracking-context="${context}"><a href="/r/test/comments/p9/milk/${id.slice(3)}/">Go to comment</a></search-telemetry-tracker>`;
    })
    .join("");
const searchComment = (id, body) =>
  comment(id, body, { link_id: "t3_p9", link_title: undefined });
await context.route(/^https:\/\/www\.reddit\.com\//, async (route) => {
  const request = route.request();
  const url = new URL(request.url());
  // The post half of a profile search: Reddit's post search with author:.
  if (url.pathname === "/search.json" && url.searchParams.get("q")?.startsWith("author:fixture_user")) {
    postSearches.push(url.searchParams);
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(listing([post("m1", "Milk post")])),
    });
  }
  if (url.pathname === "/search/" && url.searchParams.get("type") === "comments") {
    commentSearches.push(url.searchParams);
    return route.fulfill({ contentType: "text/html", body: commentResultsPage(["t1_k1", "t1_k2long0000"]) });
  }
  // /api/info knows k1 but not the long ID, which comes from its post's page.
  if (url.pathname === "/api/info.json" && url.searchParams.get("id")?.startsWith("t1_"))
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(
        listing(
          url.searchParams.get("id").split(",").flatMap((id) =>
            id === "t1_k1" ? [searchComment("k1", "Oat milk in teh")] : [],
          ),
        ),
      ),
    });
  if (url.pathname === "/comments/p9.json")
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify([
        listing([post("p9", "Milk thread")]),
        listing([searchComment("k2long0000", "Long ID milk")]),
      ]),
    });
  if (request.method() !== "GET") {
    const isJson = (request.headers()["content-type"] ?? "").includes("application/json");
    const body = isJson
      ? JSON.parse(request.postData() ?? "null")
      : Object.fromEntries(new URLSearchParams(request.postData()));
    // New Reddit's image upload lease, as its own composer asks for it.
    if (url.pathname === "/svc/shreddit/graphql") {
      const mediaId = `fixtureasset${++leases}`;
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          data: {
            createMediaUploadLease: {
              mediaId,
              uploadLease: {
                uploadLeaseUrl: "https://reddit-uploaded-media.s3-accelerate.amazonaws.com/",
                uploadLeaseHeaders: [{ header: "key", value: `uploads/${mediaId}` }],
              },
              ok: true,
              errors: null,
            },
          },
          errors: [],
        }),
      });
    }
    writes.push({ path: url.pathname, body });
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(
        // An image post is made once Reddit has processed the image: its
        // answer names no post, only a websocket to wait on.
        url.pathname === "/api/submit" && body.kind === "image"
          ? { json: { errors: [], data: { websocket_url: "wss://fixture.invalid/x", user_submitted_page: "/user/fixture_user/submitted/" } } }
          : url.pathname === "/api/submit"
            ? { json: { errors: [], data: { name: "t3_new1", url: "https://www.reddit.com/r/test/comments/new1/x/" } } }
            : url.pathname === "/api/submit_gallery_post.json"
              ? { json: { errors: [], data: { id: "t3_gal1", url: "https://www.reddit.com/gallery/gal1" } } }
              : {},
      ),
    });
  }
  if (url.pathname === "/user/fixture_user/submitted.json")
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(listing([post("img1", "My image post", { created_utc: Math.floor(Date.now() / 1000) })])),
    });
  // The inbox search reads 100 at a time, page after page.
  if (/^\/message\/\w+\.json$/.test(url.pathname) && url.searchParams.get("limit") === "100") {
    inboxSearchReads.push(url);
    const after = url.searchParams.get("after") ?? "";
    const pages = url.pathname === "/message/unread.json" ? { "": [[inboxBob], null] } : inboxPages;
    const [children, next] = pages[after] ?? [[], null];
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ kind: "Listing", data: { after: next, children } }),
    });
  }
  if (url.pathname.startsWith("/svc/shreddit/")) htmlPieces.push(url.pathname);
  if (refuseFeed && url.pathname === "/r/test/hot.json")
    return route.fulfill({ status: 403, contentType: "text/html", body: "<p>blocked</p>" });
  if (url.pathname.endsWith(".json"))
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(
        json[url.pathname] ??
          (url.pathname.startsWith("/comments/")
            ? [
                listing([post(url.pathname.split("/")[2].replace(".json", ""), "Opened post")]),
                listing(
                  url.searchParams.get("comment") === "r1"
                    ? [threadWithReply]
                    : Array.from({ length: 12 }, (_, i) =>
                        comment("top" + i, "Top-level comment " + i, { link_id: "t3_p1" }),
                      ),
                ),
              ]
            : listing([])),
      ),
    });
  return route.fulfill({
    contentType: "text/html",
    body: '<title>Reddit fixture</title><shreddit-post id="t3_p1" post-title="Profile post" author="fixture_user" subreddit-prefixed-name="r/test" permalink="/r/test/comments/p1/x/" post-type="text"></shreddit-post>',
  });
});

const page = await context.newPage();
page.on("pageerror", (err) => errors.push(err.message));
const lastWrite = () => writes.at(-1);
const settle = () => page.waitForTimeout(450); // Let screen/sheet motion finish.

try {
  await page.goto("https://www.reddit.com/r/test/");
  let app;
  for (let i = 0; i < 60 && !app; i++) {
    app = page.frames().find((f) => f.url().startsWith("chrome-extension://"));
    if (!app) await page.waitForTimeout(100);
  }
  await app.locator(".post-title").first().waitFor();
  const drawer = async (item) => {
    await app.getByRole("button", { name: "Open menu" }).click();
    await app.locator(".drawer-item", { hasText: item }).first().click();
    await app.locator(".has-drawer").waitFor({ state: "detached" });
  };
  const top = () => app.locator(".screen").last();
  const back = async () => {
    await top().getByRole("button", { name: "Back", exact: true }).click();
    await settle();
  };
  const bar = (label) => top().locator(".bottom-bar .bar-btn", { hasText: label });

  // Profile: own account, Relay header and sections, no Friend/Message.
  // A 900px window is dual pane: as in Relay, drawer pages replace the feed
  // on the left and leave the post pane beside them.
  await drawer("Profile");
  await top().getByText("A profile comment").waitFor();
  assert.equal(await app.locator(".app.is-dual .screen.is-list").count(), 1);
  assert.equal(await app.locator(".screen.is-feed.is-covered").count(), 1);
  assert.equal(await app.locator(".pane-empty:not(.is-covered)").count(), 1);
  assert.equal(await top().locator(".appbar-title .name").textContent(), "u/fixture_user");
  assert.match(await top().locator(".profile-karma").textContent(), /^Karma: 1\.2K \/ 3\.4K/);
  assert.deepEqual(
    await top().locator(".bottom-bar .bar-btn span").allTextContents(),
    ["Original", "Sort", "Refresh", "Section"],
  );
  await settle();
  await page.screenshot({ path: resolve(out, "account-profile.png") });
  await bar("Section").click();
  await app.getByRole("button", { name: "Saved" }).click();
  await top().getByText("A saved post").waitFor();
  assert.match(await top().locator(".appbar-title .sub").textContent(), /^Saved · New/);

  // The header's search icon: a keyword search of the profile's posts and
  // comments (Reddit's post search, and new Reddit's comment search), the
  // switch, the Advanced sheet, then more from Arctic Shift. Back returns to
  // the profile as it was.
  await top().getByRole("button", { name: "Search u/fixture_user" }).click();
  await settle();
  const searchBox = top().getByRole("searchbox");
  await top().getByText("Posts and comments by u/fixture_user").waitFor();
  assert.deepEqual(
    await top().locator(".bottom-bar .bar-btn span").allTextContents(),
    ["Original"],
  );
  await searchBox.fill("milk");
  await searchBox.press("Enter");
  await top().getByText("Long ID milk").waitFor();
  await top().getByText("Oat milk in teh").waitFor();
  await top().getByText("Milk post").waitFor();
  assert.equal(postSearches.at(-1).get("q"), "author:fixture_user milk");
  assert.equal(postSearches.at(-1).get("sort"), "new");
  assert.equal(commentSearches.at(-1).get("q"), "author:fixture_user milk");
  assert.equal(commentSearches.at(-1).get("sort"), "new");
  await settle();
  await page.screenshot({ path: resolve(out, "account-profile-search-all.png") });
  // Comments only: the search runs again, without the post search.
  const postCount = postSearches.length;
  await top().getByRole("radio", { name: "Comments" }).click();
  await top().getByText("Milk post").waitFor({ state: "detached" });
  await top().getByText("Long ID milk").waitFor();
  assert.equal(postSearches.length, postCount);
  assert.equal(await top().locator(".list-title", { hasText: "Milk thread" }).count(), 2);
  assert.equal(archiveRequests.length, 0); // Nothing until it's pressed.
  await top().getByRole("button", { name: "Advanced search" }).click();
  await settle();
  assert.equal(await app.getByLabel("All of these words").inputValue(), "milk");
  await app.getByLabel("None of these words").fill("coffee");
  await app.getByLabel("Community").fill("r/test");
  assert.equal(
    await app.locator(".search-preview").textContent(),
    "author:fixture_user milk NOT coffee subreddit:test",
  );
  await page.screenshot({ path: resolve(out, "account-comment-search-advanced.png") });
  await app.locator(".advanced-search").getByRole("button", { name: "Search" }).click();
  await app.locator(".has-sheet").waitFor({ state: "detached" });
  for (let i = 0; i < 50 && commentSearches.at(-1).get("q").indexOf("NOT") < 0; i++)
    await page.waitForTimeout(100);
  assert.equal(commentSearches.at(-1).get("q"), "author:fixture_user milk NOT coffee subreddit:test");
  assert.equal(await searchBox.inputValue(), "milk");
  await top().getByRole("button", { name: "Advanced search, 2 filters on" }).waitFor();
  await top().getByRole("button", { name: "Search more on Arctic Shift" }).click();
  await top().getByText("Old milk story").waitFor();
  const archived = archiveRequests.find((r) => r.url.pathname === "/api/comments/search");
  assert.equal(archived.url.searchParams.get("author"), "fixture_user");
  assert.equal(archived.url.searchParams.get("body"), "milk -coffee");
  assert.equal(archived.url.searchParams.get("subreddit"), "test");
  assert.ok(archiveRequests.every((r) => !r.headers.cookie && !r.headers.referer));
  // k1 was already listed; k3 isn't on Reddit any more.
  assert.equal(await top().getByText("Oat milk in teh").count(), 1);
  await top().getByText("Reddit no longer shows this").waitFor();
  await top().getByText("That's everything Arctic Shift found.").waitFor();
  await top().getByText("Comments by u/fixture_user · New").waitFor();
  await settle();
  await page.screenshot({ path: resolve(out, "account-comment-search.png") });
  await back(); // Search -> profile, still on Saved.
  await top().getByText("A saved post").waitFor();
  assert.match(await top().locator(".appbar-title .sub").textContent(), /^Saved · New/);
  await back();

  // Profile posts follow the Layout setting: cards by default, then List.
  const profilePosts = async () => {
    await drawer("Profile");
    await top().locator(".listing-post").first().waitFor();
    return top().locator(".feed");
  };
  let feed = await profilePosts();
  assert.equal(await feed.getAttribute("data-layout"), "cards");
  assert.notEqual(
    await feed.locator(".listing-post").first().evaluate((el) => getComputedStyle(el).borderTopLeftRadius),
    "0px",
  );
  await back();
  await drawer("Settings");
  await app.getByRole("radio", { name: "List", exact: true }).click();
  await app.locator("body").press("Escape");
  await app.locator(".has-sheet").waitFor({ state: "detached" });
  feed = await profilePosts();
  assert.equal(await feed.getAttribute("data-layout"), "list");
  await feed.locator(".listing-post .row").first().waitFor(); // List row markup.
  await settle();
  await page.screenshot({ path: resolve(out, "account-profile-list.png") });
  await back();

  // User: another profile with Friend and a Send Message FAB that composes.
  await drawer("User");
  await app.getByLabel("Username").fill("spez");
  await app.getByLabel("Username").press("Enter");
  await top().getByText("Spez speaks").waitFor();
  await bar("Friend").click();
  await bar("UnFriend").waitFor();
  assert.deepEqual(lastWrite(), {
    path: "/api/friend",
    body: { name: "spez", type: "friend", container: "t2_u1", uh: "fixturemodhash1", api_type: "json" },
  });
  await top().getByRole("button", { name: "Send Message" }).click();
  await settle();
  assert.equal(await top().getByLabel("Username").inputValue(), "spez");
  await top().getByLabel("Title").fill("Hi");
  await top().getByLabel("Message").fill("Hello from OpenRelay");
  await top().locator(".bottom-bar .fab:not(:disabled)").waitFor();
  await app.locator(".screen.is-entering").waitFor({ state: "detached" });
  await page.screenshot({ path: resolve(out, "account-compose.png") });
  await top().getByRole("button", { name: "Send" }).click();
  await app.locator(".toast", { hasText: "Message sent" }).waitFor();
  assert.deepEqual(lastWrite().body, {
    to: "spez", subject: "Hi", text: "Hello from OpenRelay", uh: "fixturemodhash1", api_type: "json",
  });
  await settle();
  await back(); // Profile -> feed

  // Inbox: unread items, tap to expand (marks read), reply, Read All.
  await drawer("Inbox");
  const message = top().locator('[data-mid="t4_m1"]');
  await message.waitFor();
  assert.equal(await top().locator(".message-card.is-unread").count(), 2);
  assert.deepEqual(
    await top().locator(".bottom-bar .bar-btn span").allTextContents(),
    ["Original", "Message", "Refresh", "Section", "Read All"],
  );
  await message.getByText("A private message").click();
  await message.locator(".action-strip").waitFor();
  assert.deepEqual(lastWrite(), { path: "/api/read_message", body: { id: "t4_m1", uh: "fixturemodhash1", api_type: "json" } });
  assert.deepEqual(
    await message.locator(".strip-btn span").allTextContents(),
    ["User", "Reply", "Delete", "Block", "Unread"],
  );
  await settle();
  await page.screenshot({ path: resolve(out, "account-inbox.png") });
  await message.locator(".strip-btn", { hasText: "Reply" }).click();
  await app.getByRole("textbox", { name: "Reply" }).fill("Thanks!");
  await app.getByRole("button", { name: "Send" }).click();
  await app.locator(".toast", { hasText: "Reply sent" }).waitFor();
  assert.deepEqual(lastWrite().body, { thing_id: "t4_m1", text: "Thanks!", uh: "fixturemodhash1", api_type: "json" });
  await settle();
  await bar("Read All").click();
  await app.locator(".toast", { hasText: "All messages marked read" }).waitFor();
  assert.equal(lastWrite().path, "/api/read_all_messages");
  assert.equal(await top().locator(".message-card.is-unread").count(), 0);
  // Swiping a reply left reveals its actions, as on other cards.
  const reply = top().locator('[data-mid="t1_r1"]');
  const box = await reply.boundingBox();
  const y = box.y + Math.min(box.height / 2, 40);
  await page.mouse.move(box.x + box.width - 30, y);
  await page.mouse.down();
  for (let step = 1; step <= 8; step++) await page.mouse.move(box.x + box.width - 30 - step * 35, y + step);
  await page.mouse.up();
  await app.locator(".swipe.is-open").waitFor();
  assert.deepEqual(
    await app.locator(".swipe.is-open .swipe-btn span").allTextContents(),
    ["User", "Context", "Reply", "Block", "Unread"],
  );
  await page.keyboard.press("Escape");
  await app.locator(".swipe.is-open").waitFor({ state: "detached" });
  // Tapping a reply opens its thread, scrolled to and highlighting the reply.
  await reply.getByText("A reply to you").click();
  const target = app.locator('.comment.is-context[data-cid="t1_r1"]');
  await target.waitFor();
  await app.getByText("Single comment thread").waitFor();
  // Scrolled into view below the 80-line parent (which has scrolled away).
  await app.waitForFunction(() => {
    const box = document
      .querySelector('.comment.is-context[data-cid="t1_r1"]')
      ?.getBoundingClientRect();
    const parent = document.querySelector('[data-cid="t1_c0"]')?.getBoundingClientRect();
    return (
      box && parent && parent.top < 0 && box.top >= 0 && box.bottom <= window.innerHeight
    );
  });
  await settle();
  await page.screenshot({ path: resolve(out, "account-context.png") });
  await app.getByRole("button", { name: "View all comments" }).click();
  await app.getByText("Top-level comment 0").waitFor();
  assert.equal(await app.getByText("Single comment thread").count(), 0);
  // The thread opened beside the inbox, which stays usable on the left.
  await app.locator(".screen.is-detail").getByText("Top-level comment 0").waitFor();
  assert.ok(await app.locator(".screen.is-list:not(.is-covered) .message-card").count());
  await app.locator(".screen.is-detail").getByRole("button", { name: "Close post" }).click();
  await app.locator(".pane-empty").waitFor();
  await back(); // Inbox -> feed
  assert.equal(await app.locator(".screen.is-feed.is-covered").count(), 0);

  // Inbox search: the header's search icon reads the inbox 100 at a time
  // (never marking it read), three pages a run, and shows what matches.
  await drawer("Inbox");
  await top().getByRole("button", { name: "Search your inbox" }).click();
  await settle();
  assert.deepEqual(await top().locator(".bottom-bar .bar-btn span").allTextContents(), ["Original"]);
  const inboxBox = top().getByRole("searchbox", { name: "Search your inbox" });
  await inboxBox.fill("milk");
  await inboxBox.press("Enter");
  await top().getByRole("button", { name: "Search older" }).waitFor();
  assert.deepEqual(
    inboxSearchReads.map((url) => [url.pathname, url.searchParams.get("after"), url.searchParams.get("mark")]),
    [["/message/inbox.json", null, "false"], ["/message/inbox.json", "t1_s1", "false"], ["/message/inbox.json", "t4_s2", "false"]],
  );
  assert.deepEqual(await top().locator(".message-card").evaluateAll((cards) => cards.map((card) => card.dataset.mid)), ["t1_s1", "t4_s2"]);
  await top().getByText("Inbox · 2 matches in 4 items searched").waitFor();
  assert.ok(await app.evaluate(() => (CSS.highlights?.get("openrelay-search")?.size ?? 1) > 0));
  await settle();
  await page.screenshot({ path: resolve(out, "account-inbox-search.png") });
  await top().getByRole("button", { name: "Search older" }).click();
  await top().getByText("That’s everything Reddit lists.").waitFor();
  assert.equal(inboxSearchReads.at(-1).searchParams.get("after"), "t4_s3");
  assert.equal(await top().locator(".message-card").count(), 3);
  // The switch searches again, keeping only replies.
  await top().getByRole("radio", { name: "Replies" }).click();
  await top().getByText("Replies · 1 match in 4 items searched").waitFor();
  assert.deepEqual(await top().locator(".message-card").evaluateAll((cards) => cards.map((card) => card.dataset.mid)), ["t1_s1"]);
  // Advanced: a sender and unread only read the unread section.
  await top().getByRole("radio", { name: "All" }).click();
  await top().getByRole("button", { name: "Advanced search" }).click();
  await app.getByRole("textbox", { name: "From" }).fill("u/bob");
  await app.getByRole("switch", { name: "Unread only" }).click();
  await app.locator(".advanced-search").getByRole("button", { name: "Search" }).click();
  await top().getByRole("button", { name: "Advanced search, 2 filters on" }).waitFor();
  await top().getByText("Inbox · Unread only · 1 match in 1 item searched").waitFor();
  assert.equal(inboxSearchReads.at(-1).pathname, "/message/unread.json");
  await settle();
  await page.screenshot({ path: resolve(out, "account-inbox-search-advanced.png") });
  // Found entries act as in the Inbox: opening one marks it read.
  await top().locator('[data-mid="t4_s2"]').getByText("Is the milk fresh?").click();
  await top().locator('[data-mid="t4_s2"] .action-strip').waitFor();
  assert.deepEqual(lastWrite(), { path: "/api/read_message", body: { id: "t4_s2", uh: "fixturemodhash1", api_type: "json" } });
  await settle();
  await back(); // Inbox search -> Inbox
  await back(); // Inbox -> feed

  // Moderator: queue with reports and approve/remove/spam/ignore actions.
  await drawer("Moderator");
  await top().getByText("Reported comment").waitFor();
  assert.ok(await top().getByText("2: spam").count());
  assert.deepEqual(
    await top().locator(".bottom-bar .bar-btn span").allTextContents(),
    ["Original", "Filter", "Section", "Subreddit", "Refresh"],
  );
  await settle();
  await page.screenshot({ path: resolve(out, "account-moderator.png") });
  await top().locator(".listing-post").first().locator(".strip-btn", { hasText: "Approve" }).click();
  await top().locator(".mod-state.is-approved").waitFor();
  assert.deepEqual(lastWrite(), { path: "/api/approve", body: { id: "t3_q1", uh: "fixturemodhash1", api_type: "json" } });
  await back();

  // Friends: alphabetical list; removing asks first.
  await drawer("Friends");
  await top().locator(".friend-row").first().waitFor();
  assert.deepEqual(await top().locator(".friend-main .label").allTextContents(), ["amy", "zed"]);
  await settle();
  await page.screenshot({ path: resolve(out, "account-friends.png") });
  await top().getByRole("button", { name: "Remove u/amy from friends" }).click();
  await app.getByRole("button", { name: "Remove", exact: true }).click();
  await top().locator(".friend-main", { hasText: "amy" }).waitFor({ state: "detached" });
  assert.deepEqual(lastWrite().body, { name: "amy", type: "friend", container: "t2_u1", uh: "fixturemodhash1", api_type: "json" });
  await settle();
  await back();

  // New Post: community prefilled, rules, options, then opens the new post.
  await drawer("New Post");
  assert.equal(await top().getByLabel("Subreddit").inputValue(), "test");
  // Compose screens are full screen over both panes, as Relay's activities.
  assert.equal(await app.locator(".screen.screen-shadow").count(), 1);
  assert.equal(await app.locator(".pane-empty.is-covered").count(), 1);
  await top().getByRole("button", { name: "Rules" }).click();
  await app.getByText("Be kind").waitFor();
  await app.locator("body").press("Escape");
  await app.locator(".has-sheet").waitFor({ state: "detached" });
  await top().getByLabel("Title").fill("My new post");
  await top().getByLabel("Text (optional)").fill("Body text");
  await bar("Options").click();
  await app.getByRole("switch", { name: "Mark as Spoiler" }).click();
  await app.locator("body").press("Escape");
  await app.locator(".has-sheet").waitFor({ state: "detached" });
  await page.screenshot({ path: resolve(out, "account-submit.png") });
  await top().getByRole("button", { name: "Post" }).click();
  await app.locator(".toast", { hasText: "Posted" }).waitFor();
  assert.deepEqual(lastWrite().body, {
    sr: "test", kind: "self", title: "My new post", text: "Body text", sendreplies: "true",
    nsfw: "false", spoiler: "true", resubmit: "false", uh: "fixturemodhash1", api_type: "json",
  });
  await app.locator(".screen.is-detail").getByText("Opened post").waitFor();

  // A text post with an image in its body goes as richtext.
  await drawer("New Post");
  await top().getByLabel("Title").fill("With a picture");
  await top().getByLabel("Text (optional)").fill("Look:");
  await top().locator('input[type="file"]').setInputFiles(pngFile("cat.png"));
  await top().getByRole("button", { name: "Add image or GIF" }).waitFor();
  assert.match(await top().getByLabel("Text (optional)").inputValue(), /^Look:\n\n!\[img\]\(fixtureasset1\)\n\n$/);
  await top().getByRole("button", { name: "Post" }).click();
  await app.locator(".toast", { hasText: "Posted" }).last().waitFor();
  assert.equal(lastWrite().path, "/api/submit");
  assert.equal(lastWrite().body.text, undefined);
  assert.deepEqual(JSON.parse(lastWrite().body.richtext_json).document[1], { e: "img", id: "fixtureasset1" });
  await settle();

  // An image post: the image's S3 URL, then the post Reddit made is found
  // among the account's newest posts and opened.
  await drawer("New Post");
  await top().getByRole("radio", { name: "Image" }).click();
  await top().getByLabel("Title").fill("My image post");
  await top().locator('input[type="file"]').setInputFiles(pngFile("one.png"));
  await top().getByRole("img", { name: "Image 1" }).waitFor();
  await top().locator(".post-image-state").waitFor({ state: "detached" });
  await page.screenshot({ path: resolve(out, "account-submit-image.png") });
  await top().getByRole("button", { name: "Post" }).click();
  await app.locator(".toast", { hasText: "Posted" }).last().waitFor({ timeout: 15000 });
  assert.deepEqual(lastWrite().body, {
    sr: "test", kind: "image", title: "My image post",
    url: "https://reddit-uploaded-media.s3-accelerate.amazonaws.com/uploads/fixtureasset2",
    sendreplies: "true", nsfw: "false", spoiler: "false", resubmit: "false", uh: "fixturemodhash1", api_type: "json",
  });
  await settle();

  // Two images make a gallery, sent as JSON by media ID.
  await drawer("New Post");
  await top().getByRole("radio", { name: "Image" }).click();
  await top().getByLabel("Title").fill("My gallery");
  await top().locator('input[type="file"]').setInputFiles([pngFile("a.png"), pngFile("b.png")]);
  await top().getByRole("img", { name: "Image 2" }).waitFor();
  await top().locator(".post-image-state").first().waitFor({ state: "detached" });
  await top().locator(".post-image-state").waitFor({ state: "detached" });
  await top().getByText("Gallery", { exact: true }).waitFor();
  await top().getByRole("button", { name: "Post" }).click();
  await app.locator(".toast", { hasText: "Posted" }).last().waitFor();
  assert.equal(lastWrite().path, "/api/submit_gallery_post.json");
  assert.deepEqual(lastWrite().body, {
    sr: "test", title: "My gallery",
    items: [
      { media_id: "fixtureasset3", caption: "", outbound_url: "" },
      { media_id: "fixtureasset4", caption: "", outbound_url: "" },
    ],
    sendreplies: true, nsfw: false, spoiler: false, show_error_list: true, validate_on_submit: true, api_type: "json",
  });
  assert.equal(uploads.length, 4);
  await settle();

  // Reddit refuses the feed's JSON once: the session reads its HTML from then
  // on, but the inbox and a reply's context still load from JSON.
  refuseFeed = true;
  await app.locator(".screen.is-feed").getByRole("button", { name: "Refresh", exact: true }).click();
  for (let i = 0; i < 50 && !htmlPieces.some((p) => p.includes("community-more-posts")); i++)
    await page.waitForTimeout(100);
  assert.ok(htmlPieces.some((p) => p.includes("community-more-posts")));
  refuseFeed = false;
  await drawer("Inbox");
  await top().locator('[data-mid="t1_r1"]').getByText("A reply to you").click();
  await app.locator('.comment.is-context[data-cid="t1_r1"]').waitFor();
  await app.getByText("Single comment thread").waitFor();
  await app.locator(".screen.is-detail").getByRole("button", { name: "Close post" }).click();
  await app.locator(".pane-empty").waitFor();

  assert.ok(writes.every((write) => write.path.startsWith("/api/")));
  assert.equal(context.pages().length, 2); // No tabs opened for these screens.
  assert.deepEqual(errors, []);
  console.log(
    "PASS: in-reader Profile (sections, karma, follows Layout, search of posts and comments from the header's search icon (Reddit's post and comment searches merged, the All / Posts / Comments switch, the Advanced sheet) and more from Arctic Shift only when pressed), User (friend, message), Compose, Inbox (read, reply, read all, swipe actions, search from the header's search icon: read 100 at a time without marking read, three pages a run then Search older, the section switch, the Advanced sheet's sender and unread only, tapping a reply opens its context scrolled to the comment, from JSON even after the session fell back to Reddit's HTML), Moderator (reports, approve), Friends (remove), New Post (rules, options, submit; an image in the body as richtext, an image post, a gallery); writes only to /api/*.",
  );
} finally {
  await context.close();
}

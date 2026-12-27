import assert from "node:assert/strict";
import { mkdir, mkdtemp } from "node:fs/promises";
import { resolve } from "node:path";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
await mkdir("test-results", { recursive: true });
const profile = await mkdtemp(resolve("test-results/dom-profile-"));
const dist = resolve("dist");
const context = await chromium.launchPersistentContext(profile, {
  channel: "chromium", headless: true,
  executablePath: process.env.CHROMIUM_PATH || undefined,
  args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
  viewport: { width: 1100, height: 850 },
});
context.setDefaultTimeout(7500);
const paths = [], writes = [], errors = [];
const post = (id, title) => `<shreddit-post id="t3_${id}" post-title="${title}" author="other_user"
  subreddit-name="test" permalink="/r/test/comments/${id}/title/">
  <button aria-label="Save" onclick="this.ariaLabel='Unsave';document.body.dataset.saved=this.parentNode.id">Save</button>
</shreddit-post>`;
const fixture = `<!doctype html><title>Test</title>
  <header><div id="user-drawer-dropdown"><a href="/user/dom_user/">Profile</a></div></header>
  <nav id="communities_section"><a href="/r/alpha/">r/alpha</a></nav>
  <shreddit-join-button subreddit-name="test"><button onclick="this.textContent='Joined';document.body.dataset.joined='yes'">Join</button></shreddit-join-button>
  ${post("abc", "First post")}${post("def", "Other post")}`;
let blocked = true;
await context.route(/^https?:/, route => {
  const req = route.request();
  const url = new URL(req.url());
  if (url.hostname !== "www.reddit.com") return route.abort();
  const path = url.pathname;
  paths.push(path);
  if (req.method() !== "GET") {
    writes.push(path);
    return route.fulfill({ status: 500 });
  }
  const html = body => route.fulfill({ contentType: "text/html", body });
  if (path === "/api/me.json" && !blocked)
    return route.fulfill({ json: { data: { name: "json_user", modhash: "fixturehash" } } });
  if (path.endsWith(".json"))
    return route.fulfill({ status: 403, contentType: "text/html", body: "<p>blocked</p>" });
  if (path === "/") return html(post("home", "My home feed"));
  if (path === "/r/test/") return html(fixture);
  if (path === "/r/test/search/") return html(`<search-telemetry-tracker data-thingid="t3_result">
    <a data-testid="post-title" href="/r/test/comments/result/slug/">Result from HTML</a></search-telemetry-tracker>`);
  if (path === "/user/dom_user/") return html(post("profile", "Profile from HTML") +
    '<shreddit-comment thingid="t1_com" author="dom_user" permalink="/r/test/comments/abc/title/com/">' +
    '<div slot="comment">Profile comment from HTML</div></shreddit-comment>');
  if (path.startsWith("/svc/shreddit/community-more-posts/")) return html("");
  return route.fulfill({ status: 404 });
});
try {
  const page = await context.newPage();
  page.on("pageerror", e => errors.push(e.message));
  const open = async () => {
    await page.goto("https://www.reddit.com/r/test/");
    await page.waitForFunction(() => document.querySelector("#openrelay-extension"));
    const reader = f => f.url().startsWith("chrome-extension://");
    const app = page.frames().find(reader) ?? await page.waitForEvent("framenavigated", reader);
    await app.locator(".post-title").first().waitFor().catch(async error => {
      console.error(errors, paths, await app.locator("body").innerText());
      throw error;
    });
    return app;
  };
  let app = await open();
  await page.evaluate(() => {
    window.clicks = [];
    document.addEventListener("click", event => window.clicks.push(event.target.textContent), true);
  });
  await app.getByRole("button", { name: "Subscribe to r/test" }).click();
  await app.getByRole("button", { name: "Unsubscribe from r/test" }).waitFor();
  assert.equal(await page.locator("body").getAttribute("data-joined"), "yes");

  const box = await app.locator(".post").first().boundingBox();
  await page.mouse.move(box.x + box.width - 25, box.y + 30);
  await page.mouse.down();
  await page.mouse.move(box.x + 5, box.y + 30, { steps: 9 });
  await page.mouse.up();
  await app.locator(".swipe.is-open .swipe-btn", { hasText: "Save" }).click();
  await app.locator(".toast", { hasText: "Saved" }).waitFor();
  assert.equal(await page.locator("body").getAttribute("data-saved"), "t3_abc");
  assert.deepEqual(await page.evaluate(() => window.clicks), ["Join", "Save"]);
  assert.deepEqual(writes, []);
  await app.getByRole("button", { name: /Subreddit search$/ }).click();
  await app.locator(".sub-row-main", { hasText: "alpha" }).waitFor();
  await app.getByText(/Showing communities visible/).waitFor();
  await app.locator(".sub-row-main", { hasText: "Home" }).click();
  await app.getByText("My home feed", { exact: true }).waitFor();
  assert.ok(!paths.includes("/svc/shreddit/feeds/popular-feed"));

  app = await open();
  await app.getByRole("button", { name: "Open menu" }).click();
  await app.locator(".drawer-account-name", { hasText: "u/dom_user" }).waitFor();
  await app.locator(".drawer-item", { hasText: "Profile" }).first().click();
  await app.getByText("Profile from HTML", { exact: true }).waitFor();
  await app.getByText("Profile comment from HTML", { exact: true }).waitFor();
  app = await open();
  await app.getByRole("button", { name: "Search", exact: true }).click();
  await app.getByLabel("Search r/test").fill("result");
  await app.getByLabel("Search r/test").press("Enter");
  await app.getByText("Result from HTML", { exact: true }).waitFor();
  assert.ok(paths.includes("/api/info.json"));
  assert.ok(!paths.includes("/comments/result.json"));
  assert.deepEqual(await app.evaluate(() => chrome.storage.local.get(["openrelay:subscriptions", "openrelay:account"])), {});

  // Existing user data survives an outage, even if the sidebar only contains one row.
  const cache = {
    "openrelay:subscriptions": { at: 1, items: [{ name: "previous", nsfw: false }] },
    "openrelay:account": { at: 1, account: { name: "previous_user" } },
  };
  await app.evaluate(saved => chrome.storage.local.set(saved), cache);
  app = await open();
  await app.getByRole("button", { name: "Open menu" }).click();
  await app.locator(".drawer-account-name", { hasText: "u/dom_user" }).waitFor();
  await app.locator("body").press("Escape");
  await app.locator(".has-drawer").waitFor({ state: "detached" });
  await app.getByRole("button", { name: /Subreddit search$/ }).click();
  await app.getByText(/Showing communities visible/).waitFor();
  assert.deepEqual(await app.evaluate(keys => chrome.storage.local.get(keys), Object.keys(cache)), cache);
  await app.locator("body").press("Escape");
  await app.locator(".has-sheet").waitFor({ state: "detached" });

  // The next account refresh restores JSON without reloading the extension or tab.
  blocked = false;
  await app.getByRole("button", { name: "Open menu" }).click();
  await app.locator(".drawer-account-name", { hasText: "u/json_user" }).waitFor();
  assert.deepEqual(errors, []);
  console.log("PASS: blocked JSON, native join/save, sidebar, Home, profile, search, no stale cache, account recovery.");
} finally {
  await context.close();
}

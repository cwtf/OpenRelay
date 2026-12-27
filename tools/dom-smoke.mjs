import assert from "node:assert/strict";
import { nativeFixture, testNativeComposers } from "./native-composer-fixture.mjs";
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
const header = '<header><div id="user-drawer-dropdown"><a href="/user/dom_user/">Profile</a></div></header>';
const comment = `<shreddit-comment thingid="t1_root" postid="t3_abc" author="other_user">
  <div slot="comment"><p>Parent comment</p></div>
  <shreddit-comment-action-row thingid="t1_root"><button id="respond">Reply</button></shreddit-comment-action-row>
  <shreddit-comment thingid="t1_child" parentid="t1_root" author="elsewhere">
    <div slot="comment">Another reply</div><button onclick="throw Error('wrong target')">Reply</button>
  </shreddit-comment>
</shreddit-comment>`;
const thread = `<!doctype html>${header}${post("abc", "First post")}${comment}
  <form class="usertext"><input type="hidden" name="thing_id" value="t3_abc">
    <textarea name="text"></textarea><button type="button" onclick="publish(this,'t3_abc')">Comment</button>
  </form>
  <script>
    respond.onclick = () => {
      const host = document.createElement("shreddit-composer");
      host.setAttribute("parent-id", "t1_root");
      respond.after(host);
      const root = host.attachShadow({ mode: "open" });
      root.innerHTML = '<div contenteditable="true" role="textbox"></div><button disabled>Reply</button>';
      const button = root.querySelector("button");
      root.addEventListener("input", () => button.disabled = false);
      button.onclick = () => publish(button, "t1_root");
    };
    function publish(button, parent) {
      const field = button.parentNode.querySelector("textarea, [contenteditable]");
      const body = field.value || field.innerText;
      top.sent.push({ parent, body });
      const node = document.createElement("shreddit-comment");
      node.setAttribute("thingid", "t1_new" + top.sent.length);
      node.setAttribute("parentid", parent);
      node.setAttribute("author", "dom_user");
      node.innerHTML = '<div slot="comment"></div>';
      node.firstChild.textContent = body;
      setTimeout(() => document.body.append(node), 50);
    }
  </script>`;
let blocked = true, formMode = "normal";
function submitPage(link) {
  return `<!doctype html>${header}
    <form id="newlink">
      <input name="sr" value="${formMode === "wrong" ? "another" : "test"}">
      <input name="title" value="${formMode === "draft" ? "Existing draft" : ""}">
      ${link ? '<input type="url" name="url">' : '<textarea name="text"></textarea>'}
      <button type="button">Post</button>
    </form>
    <script>
      const form = document.querySelector("form");
      if ("${formMode}" === "switched") form.oninput = () => {
        document.querySelector("header a").href = "/user/another_user/";
      };
      form.querySelector("button").onclick = () => {
        top.sent.push(Object.fromEntries(new FormData(form)));
        if ("${formMode}" !== "unconfirmed") location.assign("/r/test/comments/${link ? "linked" : "posted"}/new/");
      };
    </script>`;
}
const created = id => header + `<shreddit-post id="t3_${id}" author="dom_user" subreddit-name="test"
    post-title="Native post" permalink="/r/test/comments/${id}/new/"
    ${id === "linked" ? 'content-href="https://example.org/article"' : 'post-type="text"'}>
    ${id === "posted" ? '<div slot="text-body"><p>Body text</p></div>' : ""}
  </shreddit-post>`;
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
  const native = nativeFixture(url);
  if (native) return html("<!doctype html>" + header + native);
  if (path === "/comments/abc/" || path === "/comments/abc/_/root/") return html(thread);
  if (path === "/svc/shreddit/comments/r/test/t3_abc") return html(comment);
  if (path === "/r/test/submit/") return html(submitPage(url.searchParams.get("type") === "LINK"));
  if (path === "/r/test/comments/posted/new/" || path === "/comments/posted/") return html(created("posted"));
  if (path === "/r/test/comments/linked/new/") return html(created("linked"));
  if (path === "/svc/shreddit/comments/r/test/t3_posted") return html("");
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
  await page.addInitScript(() => { window.sent = []; });
  page.on("pageerror", e => errors.push(e.message));
  const open = async (path = "/r/test/") => {
    await page.goto("https://www.reddit.com" + path);
    await page.waitForFunction(() => document.querySelector("#openrelay-extension"));
    const reader = f => f.url().startsWith("chrome-extension://");
    const app = page.frames().find(reader) ?? await page.waitForEvent("framenavigated", reader);
    const ready = path === "/r/test/" ? ".post-title" :
      path === "/comments/own/" ? '[data-cid="t1_mine"]' : '[data-cid="t1_root"]';
    await app.locator(ready).first().waitFor().catch(async error => {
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
  await app.getByRole("button", { name: "First post", exact: true }).press("Enter");
  await app.locator('[data-cid="t1_root"] .comment-more').first().click();
  await app.locator(".sheet-item", { hasText: "Reply" }).click();
  await app.getByRole("textbox", { name: "Reply" }).fill("Nested reply");
  await app.getByRole("button", { name: "Send", exact: true }).click();
  await app.locator(".toast", { hasText: "Reply sent" }).waitFor();
  await app.locator('[data-cid="t1_new1"]').getByText("Nested reply").waitFor();
  await app.getByRole("button", { name: "Reply to post" }).click();
  await app.getByRole("textbox", { name: "Reply" }).fill("Top level");
  await app.getByRole("button", { name: "Send", exact: true }).click();
  await app.locator('[data-cid="t1_new2"]').getByText("Top level").waitFor();
  assert.deepEqual(await page.evaluate(() => window.sent), [
    { parent: "t1_root", body: "Nested reply" }, { parent: "t3_abc", body: "Top level" },
  ]);

  app = await open();
  await app.getByRole("button", { name: "Open menu" }).click();
  await app.locator(".drawer-item", { hasText: "New Post" }).click();
  await app.locator(".screen").last().getByLabel("Title").fill("Native post");
  await app.getByLabel("Text (optional)").fill("Body text");
  const publish = app.getByRole("button", { name: "Post", exact: true });
  formMode = "draft";
  await publish.click();
  await app.locator(".toast", { hasText: "Your draft is still here" }).waitFor();
  assert.equal(await app.getByLabel("Text (optional)").inputValue(), "Body text");
  assert.deepEqual(await page.evaluate(() => window.sent), []);
  formMode = "normal";
  await publish.click();
  await app.locator(".toast", { hasText: "Posted" }).waitFor();
  await app.locator(".screen.is-detail").getByText("Native post", { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.sent), [{ sr: "test", title: "Native post", text: "Body text" }]);
  // Use the reader bridge for edge cases without publishing anything to Reddit.
  const bridge = (action, payload, path) => app.evaluate(({ action, payload, path }) => new Promise(resolve => {
    const id = -1;
    const receive = ({ source, data }) => {
      if (source !== parent || data?.type !== "openrelay:response" || data.id !== id) return;
      window.removeEventListener("message", receive);
      resolve(data);
    };
    window.addEventListener("message", receive);
    parent.postMessage({ type: "openrelay:request", id, action, payload, path }, "https://www.reddit.com");
  }), { action, payload, path });
  const action = (op, args) => bridge("action", { op, args });
  app = await open();
  await testNativeComposers(page, bridge);
  assert.deepEqual(writes, []);
  app = await open("/comments/own/");
  await app.getByRole("button", { name: "Post actions" }).click();
  await app.locator(".sheet-item", { hasText: "Edit post" }).click();
  const editor = app.getByRole("textbox", { name: "Post text" });
  assert.equal(await editor.inputValue(), "Original body");
  await editor.fill("Changed in OpenRelay");
  await app.getByRole("button", { name: "Save", exact: true }).click();
  await app.locator(".toast", { hasText: "Edit saved" }).waitFor();
  await editor.waitFor({ state: "detached" });
  await app.getByText("Changed in OpenRelay", { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.sent), ["Changed in OpenRelay"]);
  app = await open();
  await app.getByRole("button", { name: "Open menu" }).click();
  await app.locator(".drawer-item", { hasText: "New Post" }).click();
  const compose = app.locator(".screen").last();
  await compose.getByLabel("Subreddit").fill("native");
  await compose.getByRole("button", { name: "Flair", exact: true }).click();
  await app.getByText("Topic", { exact: true }).click();
  await compose.getByLabel("Flair text").fill("Custom");
  await compose.getByLabel("Title").fill("Media");
  await compose.getByLabel("Text (optional)").fill("Body");
  await compose.getByRole("button", { name: "Post", exact: true }).click();
  await app.locator(".toast", { hasText: "Posted" }).waitFor();
  assert.equal(await page.evaluate(() => window.sent[0][1]), "Custom");
  app = await open();
  const link = { viewer: "dom_user", kind: "link", sr: "test", title: "Native post", url: "https://example.org/article" };
  const before = paths.filter(p => p === "/r/test/submit/").length;
  assert.match((await action("submit", { ...link, viewer: "previous_user" })).error, /draft/);
  assert.match((await action("comment", { viewer: "dom_user", parent: "t4_msg", text: "Private" })).error, /draft/);
  assert.match((await action("comment", { viewer: "dom_user", parent: "t3_abc", text: "![img](asset)" })).error, /Reattach/);
  assert.equal(paths.filter(p => p === "/r/test/submit/").length, before);
  formMode = "wrong";
  assert.match((await action("submit", link)).error, /draft/);
  formMode = "switched";
  assert.match((await action("submit", link)).error, /draft/);
  formMode = "normal";
  assert.equal((await action("submit", link)).value?.id, "t3_linked");
  formMode = "unconfirmed";
  assert.match((await action("submit", link)).error, /Check Reddit before trying again/);
  assert.deepEqual(await page.evaluate(() => window.sent), Array(2).fill({
    sr: "test", title: link.title, url: link.url,
  }));
  assert.equal(await page.locator("html > iframe").count(), 0);
  assert.deepEqual(writes, []);
  app = await open("/comments/abc/");
  const visits = paths.filter(path => path === "/comments/abc/").length;
  const direct = { viewer: "dom_user", parent: "t3_abc", text: "Already on this thread" };
  assert.equal((await action("comment", direct)).value?.comment?.body, direct.text);
  assert.deepEqual(await page.evaluate(() => window.sent), [{ parent: direct.parent, body: direct.text }]);
  assert.equal(paths.filter(path => path === "/comments/abc/").length, visits);
  // A failed API write must not open the native editor even if it's available.
  blocked = false;
  const forms = paths.filter(path => path === "/r/test/submit/").length;
  assert.match((await action("submit", link)).error, /500/);
  assert.deepEqual(writes, ["/api/submit"]);
  assert.equal(paths.filter(path => path === "/r/test/submit/").length, forms);
  blocked = true;
  app = await open();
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
  console.log("PASS: blocked JSON, native join/save, top-level and nested replies, text/link posts, draft and duplicate safeguards, sidebar, Home, profile, search, account recovery.");
} finally {
  await context.close();
}

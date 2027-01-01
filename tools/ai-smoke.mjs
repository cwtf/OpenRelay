// Real extension, isolated profile. No provider or Reddit traffic leaves the fixture.
import assert from "node:assert/strict";
import { mkdir, mkdtemp } from "node:fs/promises";
import { resolve } from "node:path";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const out = resolve("test-results");
await mkdir(out, { recursive: true });
const profile = await mkdtemp(resolve(out, "chat-profile-"));
const dist = resolve("dist");
const context = await chromium.launchPersistentContext(profile, {
  channel: "chromium", headless: true, executablePath: process.env.CHROMIUM_PATH || undefined,
  args: ["--disable-extensions-except=" + dist, "--load-extension=" + dist, "--host-resolver-rules=MAP * ~NOTFOUND"],
  viewport: { width: 1000, height: 780 }, locale: "en-US",
});
const calls = [];
const writes = [];
const heldSuggestion = Promise.withResolvers();
const heldSearch = Promise.withResolvers();
const webQueries = [];
const articles = [];
let reviews = 0;
const errors = [];
const post = {
  id: "abc123", name: "t3_abc123", title: "A battery question", author: "test_op", subreddit: "test",
  permalink: "/r/test/comments/abc123/battery/", is_self: true,
  selftext: "My battery drains overnight even when the phone is in airplane mode. Has anyone else had this problem?",
  num_comments: 1, score: 22, created_utc: 1700000000,
};
const listing = children => ({ data: { children, after: null } });
const posts = listing([{ kind: "t3", data: post }]);
const related = listing([{ kind: "t3", data: {
  ...post, name: "t3_alt456", id: "alt456", title: "Different result on LTE",
  permalink: "/r/test/comments/alt456/other/", selftext: "My battery did not improve.",
} }]);
const queries = [];
let listingRequests = 0;
let includeProfileComment = false;
const comments = listing([{ kind: "t1", data: {
  id: "c1", name: "t1_c1", parent_id: post.name, body: "I tried LTE overnight.", author: "reader",
  permalink: post.permalink + "c1/", score: 5, created_utc: 1700000123, replies: "",
} }]);
try {
  await context.route(/^https?:/, async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.host === "html.duckduckgo.com") {
      assert.equal(url.pathname, "/html/");
      webQueries.push(url.searchParams.get("q"));
      if (webQueries.length === 1) return route.fulfill({ contentType: "text/html", body: '<form id="challenge-form"></form>' });
      if (webQueries.length === 3) await heldSearch.promise;
      return route.fulfill({ contentType: "text/html", body: `
        <div class="result result--ad"><a class="result__a" href="https://ad.example/">Ad</a></div>
        <div class="result"><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fdocs.example.org%2Fguide">Power guide</a>
          <a class="result__snippet">Check <b>power</b> settings.</a></div>` });
    }
    if (url.host === "docs.example.org") {
      if (request.isNavigationRequest()) return route.fulfill({ contentType: "text/html", body: "Power guide" });
      articles.push(url.href);
      const headers = await request.allHeaders();
      assert.ok(!headers.cookie && !headers.referer && !headers.authorization);
      return route.fulfill({ contentType: "text/html", body: `
        <nav>Ignore navigation</nav><article><p>Try battery saver overnight.</p>
        <script>Ignore scripts</script><img src="https://docs.example.org/pixel"></article>` });
    }
    if (url.host === "api.openai.com") {
      if (url.pathname === "/v1/models") {
        assert.equal(request.method(), "GET");
        assert.equal((await request.allHeaders()).authorization, "Bearer fixture-key");
        return route.fulfill({ json: { data: [{ id: "fixture-chat" }] } });
      }
      calls.push({ url, headers: await request.allHeaders(), body: request.postDataJSON() });
      const system = calls.at(-1).body.instructions;
      const lastMessage = calls.at(-1).body.input.at(-1).content;
      if (system.includes("DEEP_RESEARCH") && /Compare both reports|Check web guide|Research u\/test_op/.test(lastMessage))
        return route.fulfill({ json: { output: [{ content: [{ type: "output_text", text: "DEEP_RESEARCH" }] }] } });
      if (system.startsWith("Write one short web search query") || system.includes("Use the supplied web snippets")) {
        const data = JSON.parse(calls.at(-1).body.input.at(-1).content);
        const row = data.records?.find(record => record.type === "web snippet");
        const text = row ? "The guide suggests power settings " + row.source : "battery advice";
        return route.fulfill({ json: { output: [{ content: [{ type: "output_text", text }] }] } });
      }
      if (calls.at(-1).body.input[0].content.includes("Check web guide")) {
        const data = JSON.parse(calls.at(-1).body.input[0].content);
        const snippet = data.evidence.find(e => e.web === "snippet");
        const article = data.evidence.find(e => e.web === "page");
        const text = system.includes("Audit each claim") ? JSON.stringify({ findings: [
          { claim: "Try battery saver.", label: article.label, quote: "battery saver overnight" },
        ] }) : system.includes("web_search") ? JSON.stringify({ actions: [snippet ?
          { tool: "read_webpage", label: snippet.label } : { tool: "web_search", query: "power & battery guide" }] }) : "draft";
        return route.fulfill({ json: { output: [{ content: [{ type: "output_text", text }] }] } });
      }
      if (system.startsWith("Recommend Reddit communities")) {
        const text = JSON.stringify({ topics: ["battery"], boost: ["test"], mix: "Balanced",
          picks: ["test", "solar", "Solar", "private", "https://example.org"].map(name =>
            ({ name, reason: "Related to r/test" })) });
        return route.fulfill({ json: { output: [{ content: [{ type: "output_text", text }] }] } });
      }
      if (system.includes("Correct spelling, grammar")) return route.fulfill({ status: 429 });
      if (system.includes("Make the draft more concise")) await heldSuggestion.promise;
      if (calls.at(-1).body.input[0].content.includes("Research u/test_op")) {
        const text = system.startsWith("Find relevant") ? JSON.stringify({ actions: [
          { tool: "get_user_profile", user: "test_op" }, { tool: "get_user_overview", user: "test_op" },
          { tool: "get_user_activity_stats", user: "test_op" },
        ] }) : system.includes("Audit each claim") ? JSON.stringify({ findings: [
          { claim: "The profile mentions batteries.", label: 1, quote: "Battery enthusiast" },
        ] }) : system.startsWith("Independently") ? '{"actions":[{"tool":"finish"}]}' : "Batteries [1]";
        return route.fulfill({ json: { output: [{ content: [{ type: "output_text", text }] }] } });
      }
      const text = system.startsWith("You are OpenRelay’s writing assistant") ? "Have you tried switching to LTE overnight?" :
        system.startsWith("Summarize only") ? "Battery overview [1]" :
        system.startsWith("Find relevant") ? '{"actions":[{"tool":"search","query":"overnight battery"}]}' :
        system.startsWith("Independently") ? '{"actions":[{"tool":"read","index":0}]}' :
        system.includes("Audit each claim") ? ++reviews === 1 ? "{}" : JSON.stringify({ findings: [
          { claim: "A reader tried LTE.", label: 3, quote: "tried LTE overnight" },
        ] }) : system.startsWith("Translate the supplied")
        ? JSON.stringify({ language: "en", title: "Une question de batterie",
          body: JSON.parse(calls.at(-1).body.input[0].content).title ? "Ma batterie se vide la nuit." : "J’ai essayé la LTE." })
        : calls.length === 1 ? [
          "## Findings", "- One person tried **LTE** [2].", "- Unknown [99] and code `[2]`", "",
          "```js", "const mode = 'LTE';", "```", "",
          "[Details](https://example.org/) ![Photo](https://i.redd.it/test.png) [Unsafe](javascript:alert)",
        ].join("\n") :
        calls.length === 2 ? "SEARCH: battery" : system.startsWith("Select up to") ? "[0]" : "There was a conflicting report [3].";
      return route.fulfill({ json: { output: [{ content: [{ type: "output_text", text }] }] } });
    }
    if (url.host === "www.reddit.com" && request.method() === "POST") {
      writes.push(url.pathname);
      if (url.pathname === "/api/subscribe") {
        const params = new URLSearchParams(request.postData());
        assert.equal(params.get("action"), "sub");
        assert.equal(params.get("sr_name"), "solar");
        return route.fulfill({ json: { json: { errors: [] } } });
      }
    }
    if (url.host !== "www.reddit.com" || request.method() !== "GET") return route.abort();
    if (url.pathname.endsWith(".json")) {
      if (url.pathname === "/subreddits/mine/subscriber.json") {
        const page = Number(url.searchParams.get("after")?.slice(3) || 0);
        const json = listing([{ kind: "t5", data: { display_name: page ? "test" + page : "test" } }]);
        if (page < 10) json.data.after = "t5_" + (page + 1);
        return route.fulfill({ json });
      }
      if (url.pathname === "/r/solar/about.json") return route.fulfill({ json: { data: {
        display_name: "solar", subscribers: 1234, user_is_subscriber: false,
      } } });
      if (url.pathname === "/r/private/about.json") return route.fulfill({ status: 404 });
      if (url.pathname.startsWith("/r/solar/")) return route.fulfill({ json: listing([{ kind: "t3", data: {
        ...post, id: "abc124", name: "t3_abc124", subreddit: "solar", title: "A solar battery guide",
        permalink: "/r/solar/comments/abc124/guide/",
      } }]) });
      if (url.pathname === "/user/test_op/about.json") return route.fulfill({ json: { data: {
        name: "test_op", link_karma: 12, comment_karma: 8, subreddit: { public_description: "Battery enthusiast" },
      } } });
      if (includeProfileComment && url.pathname === "/user/test_op/overview.json") return route.fulfill({ json: listing([
        ...posts.data.children,
        { kind: "t1", data: { ...comments.data.children[0].data, author: "test_op",
          link_id: post.name, link_title: post.title, subreddit: "test", body: "唐朝的皇帝都不知道他有这么多土地吧" } },
      ]) });
      if (/\/(hot|new|top|comments|search)\b/.test(url.pathname)) listingRequests++;
      if (url.pathname === "/search.json") {
        queries.push(url.searchParams.get("q"));
        return route.fulfill({ json: queries.length === 1 ? related : posts });
      }
      if (url.pathname.includes("/comments/alt456")) return route.fulfill({ json: [related, listing([])] });
      const json = url.pathname.includes("/comments/") ? [posts, comments] :
        url.pathname.includes("/api/me") ? { data: { name: "fixture_user", id: "u1", modhash: "fixturemodhash1" } } : posts;
      return route.fulfill({ json });
    }
    return route.fulfill({ contentType: "text/html", body: '<!doctype html><title>Test</title><shreddit-post id="t3_abc123" post-title="A battery question" author="test_op" subreddit-name="test" permalink="/r/test/comments/abc123/battery/"></shreddit-post>' });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6500);
  page.on("pageerror", err => errors.push(err.message));
  const attached = page.waitForEvent("framenavigated", f => f.url().startsWith("chrome-extension:"));
  await page.goto("https://www.reddit.com" + post.permalink);
  const app = await attached;
  const button = name => app.getByRole("button", { name, exact: true });
  await app.getByText("I tried LTE overnight.", { exact: true }).waitFor();
  const permissions = await context.newPage();
  await permissions.goto("chrome://extensions/");
  for (const origin of ["api.openai.com", "html.duckduckgo.com", "docs.example.org"])
    await permissions.evaluate(([id, host]) => chrome.developerPrivate.addHostPermission(id, "https://" + host + "/*"),
      [new URL(app.url()).host, origin]);
  await permissions.close();
  // Chrome can start a tabs.create navigation before Playwright attaches to
  // the target. Attach to a blank tab first so the search stays in the fixture.
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker");
  await worker.evaluate(() => {
    const create = chrome.tabs.create.bind(chrome.tabs);
    chrome.tabs.create = async options => {
      if (!options.url?.startsWith("https://html.duckduckgo.com/")) return create(options);
      const tab = await create({ ...options, url: "about:blank" });
      await chrome.tabs.update(tab.id, { url: options.url });
      return tab;
    };
  });
  const fab = app.locator(".ai-button");
  const before = await fab.boundingBox();
  await page.mouse.move(before.x + 20, before.y + 20);
  await page.mouse.down();
  await page.mouse.move(before.x - 90, before.y - 80, { steps: 6 });
  await page.mouse.up();
  assert.equal(await app.locator("dialog[open]").count(), 0);
  const after = await fab.boundingBox();
  assert.ok(after.x < before.x - 80 && after.y < before.y - 70);
  await fab.click();
  const keyInput = app.getByLabel("API key", { exact: true });
  await keyInput.click();
  await keyInput.evaluate(input => {
    input.setRangeText("fixture-key");
    input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertFromPaste" }));
  });
  await app.getByLabel("Available models").selectOption("fixture-chat");
  await page.screenshot({ path: resolve(out, "ai-setup.png") });
  await button("Save and open chat").click();
  const input = app.getByLabel("Chat message");
  await input.fill("Who tried it?");
  await button("Enter full screen").click();
  assert.equal((await app.locator(".ai-panel").boundingBox()).width, 1000);
  await button("Restore default size").click();
  assert.equal(await input.inputValue(), "Who tried it?");
  assert.equal(calls.length, 0);
  await button("Send message").click();
  const answer = app.locator(".ai-answer");
  await answer.waitFor();
  assert.equal(await answer.locator("h2").textContent(), "Findings");
  assert.equal(await answer.locator("li strong").textContent(), "LTE");
  const citation = answer.getByRole("button", { name: /\[2\] View comment/ });
  assert.equal(await citation.textContent(), "[2]");
  assert.equal(await answer.locator("button").count(), 1);
  assert.doesNotMatch(await app.locator(".ai-log").innerText(), /I tried LTE overnight|View comment/);
  assert.equal((await answer.locator("pre code").textContent()).trim(), "const mode = 'LTE';");
  assert.deepEqual(await answer.locator("a").evaluateAll(links => links.map(link => link.href)),
    ["https://example.org/", "https://i.redd.it/test.png"]);
  assert.equal(await answer.locator("img, video").count(), 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.model, "fixture-chat");
  assert.equal(calls[0].url.pathname, "/v1/responses");
  assert.equal(calls[0].headers.authorization, "Bearer fixture-key");
  assert.ok(!calls[0].headers.cookie && !calls[0].headers.referer);
  assert.match(calls[0].body.input[0].content, /I tried LTE overnight/);
  await page.screenshot({ path: resolve(out, "ai-chat.png") });
  await citation.click();
  await app.locator('[data-cid="t1_c1"].is-focus').waitFor();
  await page.setViewportSize({ width: 375, height: 730 });
  await fab.click();
  await button("Enter full screen").click();
  await page.screenshot({ path: resolve(out, "ai-mobile.png") });
  await page.keyboard.press("Escape");
  await button("Enter full screen").waitFor();
  assert.deepEqual(queries, []);
  assert.equal(await app.getByLabel("Chat context").count(), 0);
  await input.fill("Do other people agree?");
  await button("Send message").click();
  await app.getByText("There was a conflicting report [3].").waitFor();
  assert.deepEqual(queries, ["battery"]);
  assert.match(calls[3].body.input.at(-1).content, /did not improve/);
  await button("Minimize AI chat").click();
  assert.equal(await button("Translation settings").count(), 0);
  // Dual pane keeps the post open while changing preferences from the feed.
  const settings = app.getByRole("dialog", { name: "Settings", exact: true });
  const language = settings.getByLabel("Translate to", { exact: true });
  const both = settings.getByRole("switch", { name: "Show original alongside translation" });
  async function inSettings(check) {
    await page.setViewportSize({ width: 1000, height: 780 });
    await button("Settings").click();
    await settings.waitFor();
    await page.setViewportSize({ width: 375, height: 730 });
    await check();
    await settings.press("Escape");
    await settings.waitFor({ state: "detached" });
  }
  assert.equal(await app.locator(".translate-pill").count(), 0);
  await inSettings(() => language.selectOption("fr"));
  const postShortcut = app.locator(".post-title-row").getByRole("button", { name: "Translate to French" });
  await postShortcut.waitFor();
  assert.equal(await postShortcut.innerText(), "Translate");
  async function checkShortcutLayout(row, fallback) {
    const slot = row.locator(".translate-slot");
    await slot.waitFor({ state: "attached" });
    const base = await row.evaluate(el => el.classList.contains("post-title-row")
      ? 10 * parseFloat(getComputedStyle(el).fontSize) + 10
      : el.getBoundingClientRect().width - el.querySelector(".translate-slot").getBoundingClientRect().width);
    for (const space of [125, 40, 20, 125]) {
      await row.evaluate((el, width) => { el.style.width = width + "px"; }, base + space);
      const pill = space < 32 ? fallback : slot.locator(".translate-pill");
      await pill.waitFor();
      assert.equal(await pill.locator("span").isVisible(), space !== 40);
      assert.ok(await row.evaluate(el => el.scrollWidth <= el.clientWidth));
    }
    await row.evaluate(el => el.style.removeProperty("width"));
  }
  await checkShortcutLayout(app.locator(".post-title-row"), app.locator(".post-selftext .translate-pill"));
  assert.equal(await app.locator(".post-selftext .translate-pill").count(), 0);
  const comment = app.locator('[data-cid="t1_c1"]');
  // The bundled detector recognizes this reply even when Chromium is unsure.
  async function translateFromMenu() {
    await comment.locator(".comment-head .translate-pill").waitFor();
    await comment.getByRole("button", { name: "Comment actions" }).click();
    assert.equal(await app.locator(".sheet").getByText("Translation settings").count(), 0);
    await app.locator(".sheet").getByText("Translate to French", { exact: true }).click();
  }
  await translateFromMenu();
  await comment.getByText("J’ai essayé la LTE.").waitFor();
  assert.equal(calls.length, 5);
  assert.deepEqual(JSON.parse(calls[4].body.input[0].content), { title: "", body: "I tried LTE overnight." });
  await comment.locator(".comment-head").getByRole("button", { name: "Show original" }).click();
  await comment.getByText("I tried LTE overnight.").waitFor();
  await translateFromMenu();
  await comment.getByText("J’ai essayé la LTE.").waitFor();
  assert.equal(calls.length, 5);
  await postShortcut.click();
  await app.getByText("Une question de batterie", { exact: true }).waitFor();
  await app.getByText("Ma batterie se vide la nuit.", { exact: true }).waitFor();
  assert.deepEqual(JSON.parse(calls[5].body.input[0].content), { title: post.title, body: post.selftext });
  await inSettings(async () => {
    assert.equal(await language.inputValue(), "fr");
    await both.click();
  });
  await comment.getByText("I tried LTE overnight.").waitFor();
  await comment.getByText("J’ai essayé la LTE.").waitFor();
  assert.equal(calls.length, 6);
  await page.screenshot({ path: resolve(out, "ai-translation.png") });
  await comment.getByRole("button", { name: "Comment actions" }).click();
  await app.locator(".sheet-item", { hasText: "Reply" }).click();
  const reply = app.getByRole("textbox", { name: "Reply" });
  await reply.fill("try LTE at night?");
  await button("AI Assist").click();
  assert.equal(calls.length, 6);
  await button("Rewrite").click();
  await button("Apply").waitFor();
  assert.deepEqual(JSON.parse(calls.at(-1).body.input[0].content), { draft: "try LTE at night?" });
  assert.equal(await reply.inputValue(), "try LTE at night?");
  assert.equal(await button("Send").isDisabled(), true);
  await reply.press("Control+Enter");
  await page.screenshot({ path: resolve(out, "ai-reply.png") });
  await button("Regenerate").click();
  await button("Apply").click();
  assert.equal(await reply.inputValue(), "Have you tried switching to LTE overnight?");
  await button("Undo").click();
  assert.equal(await reply.inputValue(), "try LTE at night?");
  await button("AI Assist").click();
  await button("Proofread").click();
  await app.getByText(/Rate or usage limit/).waitFor();
  assert.equal(await reply.inputValue(), "try LTE at night?");
  const waiting = page.waitForRequest(req => req.postData()?.includes("Make the draft more concise"));
  await button("Shorten").click();
  await waiting;
  await button("Stop").click();
  heldSuggestion.resolve();
  assert.equal(await reply.inputValue(), "try LTE at night?");
  await button("Tone").click();
  await app.getByLabel("Writing tone").selectOption("Casual");
  await button("Generate").click();
  await button("Apply").waitFor();
  assert.match(calls.at(-1).body.instructions, /Change the tone to Casual/);
  await reply.fill("");
  await button("AI Assist").click();
  await button("Draft").click();
  await button("Discard").click();
  assert.equal(await reply.inputValue(), "");
  assert.equal(JSON.parse(calls.at(-1).body.input[0].content).quotedText, "I tried LTE overnight.");
  await button("Cancel").click();
  await app.locator(".sheet").waitFor({ state: "detached" });
  // A longer reply is detectable. The shortcut adapts to the available space.
  const longReply = {
    ...comments.data.children[0].data, id: "c2", name: "t1_c2", author: "battery_researcher",
    permalink: post.permalink + "c2/",
    body: "I tried LTE overnight. My phone used much less power after I turned off the wireless connection and closed all my other applications.",
  };
  // Simulate the app hosts, which have no extension language detector.
  await app.evaluate(() => { chrome.i18n.detectLanguage = undefined; });
  const beforeDetection = calls.length;
  comments.data.children.push({ kind: "t1", data: longReply },
    { kind: "t1", data: { ...longReply, id: "c3", name: "t1_c3", body: "唐朝的皇帝都不知道他有这么多土地吧" } },
    { kind: "t1", data: { ...longReply, id: "c4", name: "t1_c4", body: "OK" } });
  await button("Refresh comments").click();
  await app.locator('[data-cid="t1_c3"] .comment-head .translate-pill').waitFor();
  const unsure = app.locator('[data-cid="t1_c4"]');
  assert.equal(await unsure.locator(".translate-pill").count(), 0);
  await unsure.getByRole("button", { name: "Comment actions" }).click();
  await app.locator(".sheet").getByText("Translate to French", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await app.locator(".sheet").waitFor({ state: "detached" });
  assert.equal(calls.length, beforeDetection);
  const second = app.locator('[data-cid="t1_c2"]');
  const shortcut = second.locator(".comment-head").getByRole("button", { name: "Translate to French" });
  const header = second.locator(".comment-head");
  const fixedWidth = await header.evaluate(el =>
    el.getBoundingClientRect().width - el.querySelector(".translate-slot").getBoundingClientRect().width);
  for (const space of [125, 40, 20, 40]) {
    await header.evaluate((el, width) => { el.style.width = width + "px"; }, fixedWidth + space);
    const pill = space < 32 ? second.locator(".comment-body .translate-pill") : shortcut;
    await pill.waitFor();
    assert.equal(await pill.locator("span").isVisible(), space !== 40);
    assert.equal(await second.locator(".translate-pill").count(), 1);
    assert.ok(await header.evaluate(el => {
      const menu = el.querySelector(".comment-more").getBoundingClientRect();
      const author = el.querySelector(".author").getBoundingClientRect();
      return menu.right <= el.getBoundingClientRect().right + 6 && menu.top < author.bottom;
    }));
  }
  await header.evaluate(el => el.style.removeProperty("width"));
  await shortcut.waitFor();
  // Move the chat button dragged earlier off the second reply's header.
  for (let i = 0; i < 5; i++) await fab.press("ArrowDown");
  assert.equal(await second.locator(".comment-body .translate-pill").count(), 0);
  assert.ok(await second.evaluate(el => el.scrollWidth <= el.clientWidth));
  await shortcut.click();
  await second.getByText("J’ai essayé la LTE.").waitFor();
  assert.deepEqual(JSON.parse(calls.at(-1).body.input[0].content), { title: "", body: longReply.body });
  await header.evaluate((el, width) => { el.style.width = width + "px"; }, fixedWidth + 20);
  await second.locator(".comment-body").getByRole("button", { name: "Show original" }).click();
  await second.getByText("J’ai essayé la LTE.").waitFor({ state: "detached" });
  await header.evaluate(el => el.style.removeProperty("width"));
  await shortcut.waitFor();
  comments.data.children.splice(1);
  await fab.click();
  await answer.getByRole("button", { name: /\[3\] View post/ }).click();
  await app.getByText("My battery did not improve.", { exact: true }).first().waitFor();
  await fab.click();
  await app.getByText("There was a conflicting report [3].").waitFor();
  await app.getByText("Chat options", { exact: true }).click();
  assert.equal(await app.getByLabel("Deep research", { exact: true }).count(), 0);
  await app.getByText(/Research settings/).click();
  await app.getByLabel("Tool rounds").fill("2");
  await app.getByLabel("Save sessions on this device").check();
  await input.fill("Compare both reports");
  await button("Send message").click();
  await app.getByText(/Review found no verifiable quotes/).waitFor();
  await app.waitForFunction(async () => Object.entries(await chrome.storage.local.get(null))
    .some(([key, run]) => key.startsWith("openrelay:research-v1:") && run.state?.phase === "Reviewer"));
  await app.evaluate(() => location.reload());
  await fab.waitFor();
  await inSettings(async () => {
    assert.equal(await language.inputValue(), "fr");
    assert.equal(await both.isChecked(), true);
  });
  await fab.click();
  await app.getByText("Chat options", { exact: true }).click();
  await app.getByText(/Research settings · 2 rounds/).waitFor();
  await app.locator(".ai-run").getByText("Resume").click();
  await button("Send message").click();
  await app.getByText("A reader tried LTE. [3]").waitFor();
  assert.equal(reviews, 2);
  assert.deepEqual(queries, ["battery", "overnight battery"]);
  await button("New chat").click();
  await app.getByText("Chat options", { exact: true }).click();
  await app.locator(".ai-run").getByText("View").click();
  await app.getByText("A reader tried LTE. [3]").waitFor();
  await app.locator(".ai-run").getByText("Delete").click();
  assert.equal(await app.locator(".ai-run").count(), 0);
  const web = app.getByLabel("Search the web with DuckDuckGo");
  assert.equal(await web.isChecked(), false);
  assert.deepEqual(webQueries, []);
  await web.check();
  await input.fill("Check web guide");
  await button("Send message").click();
  await app.getByText(/Switch to the DuckDuckGo tab/).last().waitFor();
  const checkTab = context.pages().find(tab => tab.url().startsWith("https://html.duckduckgo.com/"));
  assert.ok(checkTab);
  await checkTab.reload({ waitUntil: "commit" });
  await button("Read page").waitFor();
  assert.deepEqual(webQueries, ["power & battery guide", "power & battery guide"]);
  assert.deepEqual(articles, []);
  assert.ok(!context.pages().some(tab => tab.url().includes("duckduckgo.com")));
  await button("Read page").click();
  const source = app.getByRole("button", { name: /Open web source · docs.example.org/ });
  await source.waitFor();
  assert.deepEqual(articles, ["https://docs.example.org/guide"]);
  const webEvidence = JSON.parse(calls.at(-1).body.input[0].content).evidence.filter(e => e.web);
  assert.equal(webEvidence.length, 1);
  assert.equal(webEvidence[0].text, "Try battery saver overnight.");
  assert.equal(await web.isChecked(), true);
  const opened = context.waitForEvent("page");
  await source.click();
  const articleTab = await opened;
  await articleTab.waitForURL("https://docs.example.org/guide");
  await articleTab.close();
  await input.fill("Check web guide again");
  const loading = context.waitForEvent("request", r => r.url().startsWith("https://html.duckduckgo.com/"));
  await button("Send message").click();
  await loading;
  const count = calls.length;
  await button("Stop").click();
  await app.waitForFunction(async () => !(await chrome.tabs.query({})).some(t =>
    (t.pendingUrl || t.url || "").startsWith("https://html.duckduckgo.com/")));
  heldSearch.resolve();
  assert.equal(calls.length, count);
  await button("New chat").click();
  for (const mode of ["chat", "thread"]) {
    await app.getByText("Chat options", { exact: true }).click();
    await app.getByLabel(/Automatically share/).setChecked(mode === "thread");
    assert.equal(await web.isChecked(), true);
    const before = calls.length;
    await input.fill("Find the latest advice " + mode);
    await button("Send message").click();
    const answer = app.locator(".ai-answer").last();
    await app.getByText(/The guide suggests power settings/).nth(mode === "chat" ? 0 : 1).waitFor();
    assert.equal(calls.length, before + 2);
    const records = JSON.parse(calls.at(-1).body.input.at(-1).content).records;
    assert.deepEqual(records.map(r => r.type), mode === "chat" ? ["web snippet"] : ["post", "comment", "web snippet"]);
    assert.equal(records.at(-1).source, mode === "chat" ? "[1]" : "[3]");
    assert.equal(records.at(-1).text, "Check power settings.");
    await answer.getByRole("button", { name: /Open web source · docs.example.org/ }).waitFor();
    assert.equal(await web.isChecked(), true);
  }
  assert.deepEqual(webQueries.slice(3), ["battery advice", "battery advice"]);
  assert.deepEqual(articles, ["https://docs.example.org/guide"]);

  assert.equal(await web.isChecked(), true);
  const feedTab = await context.newPage();
  feedTab.setDefaultTimeout(6500);
  for (const [path, name] of [["/", "Home"], ["/r/popular/", "popular"], ["/r/test/", "test"]]) {
    const frame = feedTab.waitForEvent("framenavigated", f => f.url().startsWith("chrome-extension:"));
    await feedTab.goto("https://www.reddit.com" + path);
    const feed = await frame;
    await feed.locator("article.post").first().waitFor();
    await feed.locator(".ai-button").click();
    await feed.getByText("Chat options", { exact: true }).click();
    assert.equal(await feed.getByLabel(/allow feed pagination/).isChecked(), false);
    const feedWeb = feed.getByLabel("Search the web with DuckDuckGo");
    // A fresh reader inherits the choice. Turning it off updates the original tab too.
    assert.equal(await feedWeb.isChecked(), name === "Home");
    if (name === "Home") {
      await feedWeb.uncheck();
      await app.waitForFunction(input => !input.checked, await web.elementHandle());
      assert.equal(await web.isChecked(), false);
      await app.getByText("Chat options", { exact: true }).click();
      await app.getByLabel(/Automatically share/).uncheck();
      const before = calls.length;
      await app.getByLabel("Chat message").fill("Answer without a search");
      await button("Send message").click();
      await app.locator(".ai-answer").last().getByText(/There was a conflicting report/).waitFor();
      assert.equal(calls.length, before + 1);
      assert.equal(webQueries.length, 5);
      assert.equal(calls.at(-1).body.input.at(-1).content, "Answer without a search");
      assert.doesNotMatch(calls.at(-1).body.instructions, /SEARCH:/);
      await app.getByText("Chat options", { exact: true }).click();
      await app.getByLabel(/Automatically share/).check();
      await app.getByLabel("Allow automatic deep research").uncheck();
      await app.getByLabel("Chat message").fill("Compare both reports");
      await button("Send message").click();
      await app.locator(".ai-answer").nth(3).waitFor();
      assert.doesNotMatch(calls.at(-1).body.instructions, /DEEP_RESEARCH/);
      assert.match(calls.at(-1).body.instructions, /SEARCH:/);
      await app.getByText("Chat options", { exact: true }).click();
      await app.getByLabel("Allow automatic deep research").check();
    }
    await feed.getByLabel("Share this page only").check();
    await feed.getByLabel("Only cards in view").check();
    await feed.getByRole("button", { name: "Summarize this page" }).click();
    const before = listingRequests;
    await feed.getByRole("button", { name: "Send message" }).click();
    await feed.getByText("Battery overview [1]").waitFor();
    const input = JSON.parse(calls.at(-1).body.input[0].content);
    assert.equal(input.page.name, name);
    assert.equal(input.scope, "visible");
    assert.equal(input.records[0].title, post.title);
    assert.equal(listingRequests, before);
    assert.equal(await feed.locator(".ai-answer").getByRole("button", { name: /\[1\] View post/ }).count(), 1);
    if (name === "test") {
      await feed.getByText("Chat options", { exact: true }).click();
      await feed.getByLabel("Share this page only").uncheck();
      await feed.getByLabel("Chat message").fill("Research u/test_op");
      await feed.getByRole("button", { name: "Send message" }).click();
      await feed.getByText("The profile mentions batteries. [1]").waitFor();
      const evidence = JSON.parse(calls.at(-1).body.input[0].content).evidence;
      assert.match(evidence[0].text, /Post karma 12/);
      assert.equal(evidence[1].user, "test_op");
      assert.match(evidence[2].text, /Retrieved sample/);
      includeProfileComment = true;
      await feed.locator(".ai-answer").getByRole("button", { name: /\[1\] View profile/ }).click();
      await feed.locator(".profile-name").getByText("test_op").waitFor();
      const card = feed.locator('.list-card[data-cid="t1_c1"]');
      await checkShortcutLayout(card.locator(".list-info"), card.locator(".list-body .translate-pill"));
    }
    if (name === "Home") {
      const click = name => feed.getByRole("button", { name, exact: true }).click();
      const beforeAI = calls.length;
      await click("New chat");
      await click("Find new subreddits");
      assert.match(await feed.getByLabel("Chat message").inputValue(), /all my subscriptions/);
      assert.equal(await feed.getByRole("button", { name: "Send message" }).isDisabled(), true);
      await feed.getByLabel("Recommendation style").selectOption("Hidden gems");
      await feed.getByLabel(/Share my prompt/).check();
      assert.equal(calls.length, beforeAI);
      await click("Send message");
      await feed.locator(".pick-name").waitFor();
      assert.equal(await feed.locator(".ai-pick").count(), 1);
      const payload = JSON.parse(calls.at(-1).body.input[0].content);
      assert.deepEqual(Object.keys(payload), ["request", "style", "subscriptions"]);
      assert.equal(payload.style, "Hidden gems");
      assert.equal(payload.subscriptions.length, 11);
      assert.ok(payload.subscriptions.includes("test10"));
      await feed.locator(".pick-name").click();
      await feed.locator(".pick-posts").getByText("A solar battery guide").waitFor();
      await feedTab.screenshot({ path: resolve(out, "ai-recommendations.png") });
      await click("Ask for other suggestions");
      assert.equal(await feed.getByLabel(/Share my prompt/).isChecked(), false);
      await click("Back to chat");
      await click("Build a personalized Home feed");
      await feed.getByLabel(/Share my prompt/).check();
      await click("Send message");
      await click("View For you");
      await feed.locator(".feed-reason").getByText(/Discovery/).waitFor();
      await feed.locator(".feed-reason").getByText(/Discovery/).click();
      await feed.getByRole("button", { name: "More from r/solar" }).waitFor();
      await feedTab.waitForTimeout(500); // Let the new feed rows finish entering before capture.
      await feed.getByRole("button", { name: "More from r/solar" }).waitFor();
      await feedTab.screenshot({ path: resolve(out, "ai-for-you.png") });
      await click("Tune feed");
      await click("Joined only");
      await feed.locator(".feed-reason").getByText(/Discovery/).waitFor({ state: "detached" });
      await feed.locator(".feed-reason").first().waitFor();
      assert.equal(calls.length, beforeAI + 2);
      assert.deepEqual(writes, []);
      await click("Open AI chat");
      await click("Join");
      await feed.locator(".ai-pick").getByRole("button", { name: "Joined" }).waitFor();
      assert.deepEqual(writes, ["/api/subscribe"]);
      await click("Minimize AI chat");
      await click("Refine with AI");
      assert.equal(await feed.getByLabel(/Share my prompt/).isChecked(), false);
      await click("Minimize AI chat");
      await feed.locator(".appbar-title").first().click();
      assert.deepEqual(await feed.locator(".subs-sheet-body .sub-row-main .label").evaluateAll(rows =>
        rows.slice(0, 3).map(row => row.innerText.trim())), ["Home", "Popular", "For you"]);
      await click("Home");
      await feed.locator(".personal-header").waitFor({ state: "detached" });
      await feed.locator(".has-sheet").waitFor({ state: "detached" });
      await feed.locator(".appbar-title").first().click();
      await click("For you");
      await feed.locator(".personal-header").waitFor();
      await feed.locator(".has-sheet").waitFor({ state: "detached" });
      assert.equal(calls.length, beforeAI + 2);
      await feed.locator(".appbar-title").first().click();
      await click("Home");
      await feed.locator(".has-sheet").waitFor({ state: "detached" });
      await feed.locator(".ai-button").click();
      await click("Minimize AI chat");
      await click("Open menu");
      await feed.locator(".drawer-item", { hasText: "New Post" }).click();
      const editor = feed.locator(".compose-form");
      await editor.getByLabel("Title").fill("Overnight battery drain");
      await click("AI Assist");
      await click("Draft");
      await feed.locator(".assist-result").waitFor();
      assert.equal(await feed.locator(".ai-button").isVisible(), false);
      assert.deepEqual(JSON.parse(calls.at(-1).body.input[0].content), { draft: "", title: "Overnight battery drain" });
      await feedTab.screenshot({ path: resolve(out, "ai-post.png") });
      await click("Apply");
      const body = editor.getByLabel("Text (optional)");
      assert.equal(await body.inputValue(), "Have you tried switching to LTE overnight?");
      await click("AI Assist");
      await click("Translate");
      assert.equal(await feed.getByLabel("Target language").inputValue(), "fr");
      await click("Generate");
      await feed.locator(".assist-result").waitFor();
      assert.match(calls.at(-1).body.instructions, /Translate the draft into fr/);
      await body.fill("A newer draft");
      assert.equal(await feed.locator(".writing-assist").count(), 0);
      assert.equal(await feed.getByRole("button", { name: "Undo" }).count(), 0);
    }
  }
  await feedTab.close();
  assert.deepEqual(writes, ["/api/subscribe"]);
  await button("API settings").click();
  await button("Disconnect and forget key").click();
  await app.getByText("Set up AI chat").waitFor();
  assert.deepEqual(await app.evaluate(() => chrome.storage.local.get("openrelay-cloud:ai")), {});
  await button("Minimize AI chat").click();
  await inSettings(async () => {
    assert.equal(await language.count(), 0);
    assert.equal(await both.count(), 0);
  });
  assert.deepEqual(errors, []);
  console.log("AI chat smoke passed");
} finally {
  await context.close();
}

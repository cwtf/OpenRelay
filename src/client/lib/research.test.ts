import assert from "node:assert/strict";
import test from "node:test";
import { completion, TransientAIError, providers } from "./ai.ts";
import { defaults, runResearch, startResearch } from "./research.ts";
import { snapshot, summarizePage } from "./chatPage.ts";
import { searchResults, resultUrl, webKeywords } from "../../shared/webSearch.ts";

const signal = new AbortController().signal;

test("web results unwrap DuckDuckGo links, filter destinations, deduplicate and bound snippets", () => {
  assert.equal(webKeywords("!g example"), null);
  for (const url of ["javascript:alert(1)", "https://user@public.org", "https://127.1", "https://[::1]",
    "https://a.local/", "https://test.localhost", "https://example.org:8080", "http://example.org",
    "https://duckduckgo.com/y.js", "https://www.reddit.com/r/test"]) assert.equal(resultUrl(url), null);
  const row = { title: " Guide ", text: "x".repeat(1000) };
  const results = searchResults([
    { ...row, url: "//duckduckgo.com/l/?uddg=https%3A%2F%2Fdocs.example.org%2Fguide%3Fa%3D1" },
    { ...row, url: "https://docs.example.org/guide?a=1#duplicate" },
    { ...row, url: "//duckduckgo.com/l/?uddg=http%3A%2F%2Flocalhost" },
    ...Array.from({ length: 10 }, (_, i) => ({ ...row, url: "https://example.org/" + i })),
  ]);
  assert.equal(results.length, 5);
  assert.deepEqual(results[0], { url: "https://docs.example.org/guide?a=1", title: "Guide", text: "x".repeat(500) });
  assert.equal(results[1].url, "https://example.org/0");
});
const page = id => ({ post: { id, title: "Results " + id, body: "Battery improved on LTE", author: "person" }, comments: [] });
const action = (...actions) => JSON.stringify({ actions });
const finish = action({ tool: "finish" });
const search = action({ tool: "search", query: "phone battery" });
const review = JSON.stringify({ findings: [
  { claim: "One reported improvement", label: 1, quote: "improved on LTE" },
  { claim: "Fake quote", label: 1, quote: "never improved" },
  { claim: "Bad index", label: 77, quote: "improved on LTE" },
] });
function fixture(...answers) {
  return {
    model: () => async () => {
      const answer = answers.shift();
      assert.ok(answer, "Unexpected model call");
      if (answer instanceof Error) throw answer;
      return answer;
    },
    search: async () => ["a", "b"].map(id => page(id).post),
    read: async id => page(id),
    checkpoint() {},
  };
}

test("role routing, parallel reads, compact memory and source verification", async () => {
  const state = startResearch("battery", null);
  const tools = fixture(search, action({ tool: "read", index: 0 }, { tool: "read", index: 1 }),
    finish, finish, "draft", review);
  const models = [];
  const complete = tools.model();
  tools.model = id => {
    models.push(id);
    return async (instruction, messages) => {
      const input = JSON.parse(messages[0].content);
      assert.doesNotMatch(messages[0].content, /"author"|person/);
      if (models.length === 2) assert.equal(input.candidates.length, 2);
      if (models.length === 3) assert.equal(input.evidence.length, 2);
      return complete();
    };
  };
  let active = 0, peak = 0;
  tools.read = async id => {
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
    return page(id);
  };
  const turn = await runResearch(state, { ...defaults, scout: "small", reviewer: "large" }, tools, signal);
  assert.equal(peak, 2);
  assert.deepEqual(models, ["small", "small", "small", "large", "", "large"]);
  assert.equal(turn.answer, "One reported improvement [1]");
  assert.equal(turn.sources[0].post, "a");
  assert.ok(turn.trace.some(line => line.startsWith("Read complete")));
});

test("web actions require opt-in and a retrieved label, even when resuming", async () => {
  const state = startResearch("why", null);
  const raw = action({ tool: "web_search", query: "public docs" }, { tool: "read_webpage", label: 1 });
  const disabled = fixture(raw, raw);
  await assert.rejects(runResearch(state, { ...defaults, rounds: 2 }, disabled, signal), /No evidence/);
  assert.equal(state.searchAttempts + state.readAttempts, 0);
  const tools = fixture(action({ tool: "web_search", query: "https://example.org" },
    { tool: "read_webpage", url: "https://example.org" }, { tool: "read_webpage", label: 9 }));
  let requests = 0;
  tools.web = { search: () => requests++, read: () => requests++ };
  await assert.rejects(runResearch(state, { ...defaults, rounds: 3 }, tools, signal), /No evidence/);
  assert.equal(requests, 0);
});

test("page reads use stored URLs, replace snippets, share budgets and keep only matched quotes", async () => {
  const state = startResearch("why", null);
  const tools = fixture(action({ tool: "web_search", query: "public docs" }),
    action({ tool: "read_webpage", label: 1, url: "https://untrusted.example" },
      { tool: "web_search", query: "PUBLIC   DOCS" }), "draft", review);
  const url = "https://docs.example.org/guide";
  tools.web = {
    search: async () => [{ url, title: "Guide", text: "never improved" }],
    read: async target => { assert.equal(target, url); return "Battery improved on LTE"; },
  };
  const result = await runResearch(state, { ...defaults, rounds: 2 }, tools, signal);
  assert.equal(state.searchAttempts, 1);
  assert.equal(state.readAttempts, 1);
  assert.equal(result.answer, "One reported improvement [1]");
  assert.equal(result.sources[0].web, url);
  assert.equal(result.sources[0].snippet, false);
  assert.equal(result.sources[0].author, "docs.example.org");
});

test("skipping a page retains the snippet and prevents repeated prompts", async () => {
  const state = startResearch("why", null);
  const read = action({ tool: "read_webpage", label: 1 });
  const tools = fixture(action({ tool: "web_search", query: "battery" }), read, read, "draft", review);
  tools.web = {
    search: async () => [{ url: "https://example.org/", title: "Guide", text: "Battery improved on LTE" }],
    read: async () => "",
  };
  const result = await runResearch(state, { ...defaults, rounds: 3 }, tools, signal);
  assert.equal(state.readAttempts, 1);
  assert.equal(result.sources[0].quote, "improved on LTE");
  assert.equal(result.sources[0].snippet, true);
  assert.ok(result.trace.some(line => line.includes("Skipped page")));
});

test("invalid JSON, unknown tools, URLs and invalid indices never reach site APIs", async () => {
  const state = startResearch("why", null);
  const tools = fixture("oops", action({ tool: "constructor" }, { tool: "read", index: -1 },
    { tool: "search", query: "https://other.example" }));
  let requests = 0;
  tools.read = tools.search = () => { requests++; };
  await assert.rejects(runResearch(state, { ...defaults, rounds: 2 }, tools, signal), /No evidence/);
  assert.equal(requests, 0);
  assert.equal(state.rounds, 2);
});

test("token and cost limits gate calls and persist across resume", async () => {
  for (const limits of [{ tokens: 50 }, { rate: 20, usd: 0.001 }]) {
    const state = startResearch("why", null);
    await assert.rejects(runResearch(state, { ...defaults, ...limits }, fixture(), signal), /budget/);
    assert.equal(state.tokens, 0);
  }
  const state = startResearch("why", page("a"));
  await assert.rejects(runResearch(state, { ...defaults, rate: 10, tokens: 2000 }, fixture(finish), signal), /budget/);
  const prior = state.tokens;
  assert.ok(prior > 0 && state.cost > 0);
  await runResearch(state, defaults, fixture(finish, "draft", review), signal);
  assert.ok(state.tokens > prior);
});

test("a rejected review can resume from a serialized draft without repeating tools", async () => {
  const state = startResearch("why", page("a"));
  await assert.rejects(runResearch(state, defaults, fixture(finish, finish, "draft", "{}"), signal), /no verifiable/);
  const restored = JSON.parse(JSON.stringify(state));
  assert.equal(restored.phase, "Reviewer");
  const turn = await runResearch(restored, defaults, fixture(review), signal);
  assert.equal(turn.sources.length, 1);
});

test("abort does not wait for the site bridge or accept a late response", async () => {
  const controller = new AbortController();
  const state = startResearch("why", null);
  const tools = fixture(search);
  const delayed = Promise.withResolvers();
  tools.search = () => { controller.abort(); return delayed.promise; };
  await assert.rejects(runResearch(state, defaults, tools, controller.signal), { name: "AbortError" });
  delayed.resolve([page("late").post]);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(state.candidates, []);
});

test("one transient retry charges the budget, failed reads can be replaced", async () => {
  const state = startResearch("why", null);
  const tools = fixture(new TransientAIError(), search, action({ tool: "read", index: 0 }),
    action({ tool: "read", index: 1 }), finish, "draft", review);
  tools.read = async id => {
    if (id === "a") throw new Error();
    return page(id);
  };
  const turn = await runResearch(state, defaults, tools, signal);
  assert.equal(turn.sources[0].post, "b");
  assert.ok(turn.trace.some(s => s.includes("retrying")));
  assert.ok(turn.trace.some(s => s.includes("Failed")));
});

test("research output allowances reach every adapter", async () => {
  for (const name of ["OpenAI", "Claude", "Ollama", "Custom API"]) {
    const provider = providers.find(p => p.name === name);
    let request;
    const call = completion({ postAI: async (_, __, body) => {
      request = JSON.parse(body);
      return { status: 200, body: "{}" };
    } }, { provider: name, base: provider.base || "https://example.org/v1", model: "model", key: "key" }, signal, 1234);
    await assert.rejects(call("rules", []), /No text/);
    assert.equal(request.max_tokens ?? request.max_output_tokens ?? request.options.num_predict, 1234);
  }
});

test("page tools use the captured cards, protect cursors and paginate the selected feed", async () => {
  const rows = ["a", "b"].map((post, i) => ({
    post, title: "Card " + post, text: "Battery improved on LTE", visible: i === 1, author: "private",
  }));
  const state = startResearch("summarize", null, {
    info: { kind: "feed", name: "Home", sort: "hot" }, rows, total: 2,
    feed: { sub: "Home", sort: "hot", timeframe: "day", after: "private-cursor" },
  });
  const tools = fixture(action({ tool: "get_current_page" }, { tool: "get_visible_posts" }),
    action({ tool: "get_loaded_posts" }, { tool: "browse_feed", sub: "technology", sort: "top", timeframe: "week" }),
    action({ tool: "load_more_posts", index: 0, after: "forged" }, { tool: "load_more_posts", index: 1 }),
    finish, "draft", review);
  const calls = [];
  tools.feed = async feed => {
    calls.push({ ...feed });
    return { posts: [page(feed.sub + calls.length).post], after: feed.after ? null : "next" };
  };
  const complete = tools.model();
  const prompts = [];
  tools.model = () => async (_, messages) => {
    assert.doesNotMatch(messages[0].content, /private|forged/);
    prompts.push(JSON.parse(messages[0].content));
    return complete();
  };
  const turn = await runResearch(state, defaults, tools, signal);
  assert.deepEqual(prompts[1].evidence.map(e => e.title), ["Card b"]);
  assert.equal(prompts[1].page.name, "Home");
  assert.equal(turn.sources[0].post, "b");
  assert.deepEqual(calls.map(f => f.after), [null, "private-cursor", "next"]);
  assert.equal(calls[2].timeframe, "week");
  assert.equal(state.excerpts.length, 5);
});

test("thread, replies and parent context are resolved only from known candidates and labels", async () => {
  const state = startResearch("why", null);
  const tools = fixture(action({ tool: "browse_feed", sub: "Popular" }),
    action({ tool: "read_thread", index: 0 }),
    action({ tool: "expand_comments", label: 2 }, { tool: "get_comment_context", label: 2 }),
    finish, "draft", review);
  const node = id => ({ id, body: "Comment " + id, author: "reader", replies: [] });
  tools.feed = async feed => {
    assert.equal(feed.sub, "popular");
    return { posts: [page("a").post], after: null };
  };
  tools.read = async id => ({ ...page(id), comments: [node("target")] });
  tools.replies = async (id, comment) => {
    assert.deepEqual([id, comment], ["a", "target"]);
    return [{ ...node("child"), parentId: comment }];
  };
  tools.context = async (id, comment) => {
    assert.deepEqual([id, comment], ["a", "target"]);
    return { ...page(id), comments: [{ ...node("parent"), replies: [node("target")] }] };
  };
  await runResearch(state, defaults, tools, signal);
  assert.deepEqual(state.excerpts.map(e => e.comment), [undefined, "target", "child", "parent"]);
  assert.equal(state.readAttempts, 3);
});

test("unshared Home, arbitrary feeds, cursors, IDs and post labels cannot initiate requests", async () => {
  const state = startResearch("why", null);
  const tools = fixture(action({ tool: "browse_feed", sub: "HoMe" }, { tool: "browse_feed", sub: "https://bad" },
    { tool: "load_more_posts", index: 0 }), action({ tool: "read_thread", index: "abc" },
    { tool: "get_comment_context", label: 1 }, { tool: "expand_comments", label: -1 }));
  await assert.rejects(runResearch(state, { ...defaults, rounds: 2 }, tools, signal), /No evidence/);
  assert.equal(state.searchAttempts + state.readAttempts, 0);
});

test("page summaries restrict rows to the viewport even below the loaded sample and omit private fields", async () => {
  const rect = top => ({ top, bottom: top + 100, left: 0, right: 100, width: 100, height: 100 });
  const root = {
    getBoundingClientRect: () => rect(0),
    querySelectorAll: () => [
      { dataset: { animKey: "0" }, getBoundingClientRect: () => rect(-100) },
      { dataset: { animKey: "109" }, getBoundingClientRect: () => rect(99) },
    ],
  };
  const cards = Array.from({ length: 110 }, (_, i) => ({
    ...page(String(i)).post, author: "do-not-share", vote: 1, saved: true, scoreHidden: true, score: 888,
  }));
  const listing = snapshot(root, { kind: "feed", name: "Home", sort: "hot" }, cards);
  const inputs = [];
  const complete = async (_, messages) => {
    assert.doesNotMatch(messages[0].content, /do-not-share|vote|saved|888/);
    inputs.push(JSON.parse(messages[0].content));
    return "Found [1] [200]";
  };
  const result = await summarizePage(complete, "what's here?", listing, true);
  assert.deepEqual(result.sources.map(s => s.post), ["109"]);
  assert.equal(inputs[0].records.length, 1);
  await summarizePage(complete, "what's here?", listing, false);
  assert.equal(inputs[1].records.length, 100);
  assert.equal(inputs[1].loaded, 110);
});

test("public Reddit tools preserve authorship, search scope, cursors and deduplicated activity", async () => {
  const user = "alice_1";
  const state = startResearch("Compare u/alice_1 and u/bob", null);
  const tools = fixture(
    action({ tool: "get_user_profile", user: "u/alice_1" }, { tool: "get_user_posts", user, sort: "top", timeframe: "year" },
      { tool: "get_user_comments", user }),
    action({ tool: "search_user_history", user, query: "battery life", scope: "comment" },
      { tool: "get_user_overview", user: "bob" }, { tool: "get_user_activity_stats", user }),
    action({ tool: "load_more_user_history", index: 2, user: "mallory", after: "forged" }), finish, "draft",
    JSON.stringify({ findings: [{ claim: "Alice has 15 post karma", label: 1, quote: "Post karma 15" }] }),
  );
  const requests = [];
  const post = { ...page("post").post, author: "Alice_1", subreddit: "test", score: 10, comments: 2,
    createdAt: 1700000000000, vote: 1, saved: true };
  const comment = { id: "reply", author: user, postTitle: "Another post", postId: "other",
    subreddit: "test", createdAt: 1700000000000, body: "battery life", score: 888, scoreHidden: true };
  tools.profiles = {
    about: async name => ({ name, bio: "A public biography", linkKarma: 15, commentKarma: 2, isFriend: true, icon: "private-icon" }),
    history: async request => {
      requests.push({ ...request });
      if (request.section === "submitted") return { items: [
        { type: "post", post }, { type: "post", post: { ...post, id: "secret", privateCommunity: true } },
        { type: "post", post: { ...post, id: "not-hers", author: "bob" } },
      ], after: null };
      if (request.section === "overview") return { items: [{ type: "post", post: { ...post, id: "bob-post", author: "bob" } }], after: null };
      return { items: [{ type: "comment", comment: request.after ? { ...comment, id: "new-reply" } : comment }],
        after: request.section === "search" && !request.after ? "secret-cursor" : null };
    },
  };
  const prompts = [];
  const complete = tools.model();
  tools.model = () => async (_, messages) => {
    prompts.push(JSON.parse(messages[0].content));
    assert.doesNotMatch(messages[0].content, /secret-cursor|forged|private-icon|isFriend|vote|saved|888/);
    return complete();
  };
  const result = await runResearch(state, defaults, tools, signal);
  assert.equal(result.sources[0].profile, user);
  assert.equal(requests[0].timeframe, "year");
  assert.deepEqual(requests.at(-1), { user, section: "search", query: "battery life", sort: "relevance",
    scope: "comment", after: "secret-cursor" });
  assert.equal(prompts[2].histories[2].more, true);
  const evidence = prompts.at(-1).evidence;
  assert.match(evidence[0].text, /A public biography/);
  assert.equal(evidence.filter(e => e.user === "bob").length, 1);
  const stats = evidence.find(e => e.title === "u/alice_1 stats").text;
  assert.match(stats, /Posts 1, comments 2/);
  assert.match(stats, /Mean visible score 10.0 \(n=1\)/);
  assert.match(stats, /r\/test \(3\)/);
});

test("profile tools reject arbitrary destinations, private sections and invalid search arguments", async () => {
  const state = startResearch("why", null);
  const tools = fixture(
    action({ tool: "get_user_profile", user: "../bad" }, { tool: "get_user_saved", user: "alice" },
      { tool: "get_user_comments", user: "alice@elsewhere" }),
    action({ tool: "search_user_history", user: "alice", query: "author:bob" },
      { tool: "search_user_history", user: "alice", query: "words", scope: "hidden" },
      { tool: "load_more_user_history", index: 0, after: "/evil" }));
  let calls = 0;
  tools.profiles = { about: () => calls++, history: () => calls++ };
  await assert.rejects(runResearch(state, { ...defaults, rounds: 2 }, tools, signal), /No evidence/);
  assert.equal(calls, 0);
});

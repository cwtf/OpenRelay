import assert from "node:assert/strict";
import test from "node:test";
import { askAI, completion, endpoint, evidence, listModels, providers, savedConfig } from "./ai.ts";
import { chatLayout } from "./chatLayout.ts";
import { readerHost } from "../../hosts/reader.ts";

const signal = new AbortController().signal;
const config = (name: string) => ({
  provider: name, key: "fixture", model: "model",
  base: providers.find(p => p.name === name)!.base || "https://example.org/v1",
});
const thread = {
  post: { id: "t3_one", title: "Question", author: "OP", body: "An issue", vote: 1 },
  comments: [
    { id: "t1_one", author: "alice", body: "It works", replies: [
      { id: "t1_two", author: "OP", isSubmitter: true, body: "Confirmed", replies: [] },
    ] },
    { id: "t1_three", author: "someone", removed: "author", body: "private", replies: [] },
  ],
};

test("every provider has a valid chat endpoint and only loopback permits plain HTTP", () => {
  assert.equal(new Set(providers.map(p => p.name)).size, 26);
  for (const { name } of providers) {
    const value = config(name);
    assert.deepEqual(savedConfig(JSON.stringify(value)), value);
    assert.match(endpoint(value).url.pathname, /\/(messages|responses|api\/chat|chat\/completions)$/);
  }
  for (const base of ["http://localhost.example", "http://example.org", "https://user@example.org",
    "file:///tmp", "https://example.org?key=abc", "https://example.org/#bad"]) {
    assert.throws(() => endpoint({ ...config("Custom API"), base }));
  }
  assert.throws(() => endpoint({ ...config("Claude"), base: "https://other.example" }));
  assert.throws(() => endpoint({ ...config("OpenAI"), key: "a\nb" }));
  assert.equal(endpoint({ ...config("Ollama"), key: "" }).url.href, "http://localhost:11434/api/chat");
  assert.equal(savedConfig('{"provider":"unknown"}'), null);
});

test("model discovery uses the provider endpoint without a model ID or chat body", async () => {
  for (const name of ["Claude", "Ollama Cloud", "Custom API"]) {
    const draft = { ...config(name), model: "" };
    const ollama = name === "Ollama Cloud";
    const ids = await listModels({
      postAI: async (url, key, body) => {
        assert.equal(url, draft.base + (ollama ? "/api/tags" : "/models"));
        assert.equal(key, draft.key);
        assert.equal(body, null);
        const data = ollama ? { models: [{ name: "b" }, { model: "a" }] } :
          { data: [{ id: "b" }, null, { id: "a" }, { id: "a" }, { id: "" }] };
        return { status: 200, body: JSON.stringify(data) };
      },
    }, draft, signal);
    assert.deepEqual(ids, ["a", "b"]);
  }
  await assert.rejects(listModels({ allowAI: async () => false }, config("OpenAI"), signal), /declined/);
  await assert.rejects(listModels({ postAI: async () => ({ status: 401, body: "secret" }) },
    config("Claude"), signal), /^Error: Access denied/);
});

test("OpenAI, Claude, Ollama and compatible adapters send the right format and extract only text", async () => {
  const messages = [{ role: "user", content: "question" }];
  for (const name of ["OpenAI", "Claude", "Ollama", "Ollama Cloud", "OpenRouter", "OpenCode", "NanoGPT"]) {
    const complete = completion({
      postAI: async (url, key, body) => {
        assert.equal(url, endpoint(config(name)).url.href);
        assert.equal(key, "fixture");
        const request = JSON.parse(body);
        assert.equal(request.model, "model");
        let data;
        if (name === "OpenAI") {
          assert.deepEqual(request.input, messages);
          assert.equal(request.store, false);
          data = { output: [{ type: "reasoning" }, { content: [{ type: "output_text", text: "ok" }] }] };
        } else if (name === "Claude") {
          assert.equal(request.system, "rules");
          assert.deepEqual(request.messages, messages);
          data = { content: [{ type: "thinking", text: "ignore" }, { type: "text", text: "ok" }] };
        } else {
          assert.equal(request.stream, false);
          assert.equal(request.messages[0].content, "rules");
          data = name.startsWith("Ollama") ? { message: { content: "ok" } } : { choices: [{ message: { content: "ok" } }] };
        }
        return { status: 200, body: JSON.stringify(data) };
      },
    }, config(name), signal);
    assert.equal(await complete("rules", messages), "ok");
  }
});

test("browser requests omit credentials and referrers, refuse redirects and never echo errors", async t => {
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    assert.equal(options.credentials, "omit");
    assert.equal(options.referrerPolicy, "no-referrer");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.get("x-api-key"), "fixture");
    assert.equal(options.headers.get("anthropic-version"), "2023-06-01");
    return new Response("fixture", { status: 401 });
  });
  await assert.rejects(completion({}, config("Claude"), signal)("rules", []), /^Error: Access denied/);
});

test("AI credentials stay out of extension settings and request only the chosen host", async () => {
  const store = {};
  let requested;
  globalThis.chrome = {
    storage: { local: {
      get: async () => store, set: async values => Object.assign(store, values),
      remove: async name => { delete store[name]; },
    } },
    permissions: { request: async args => { requested = args; return true; } },
  };
  try {
    const host = readerHost();
    await host.cloud.secrets.set("ai", "secret");
    assert.deepEqual(await host.storage.getAll(), {});
    assert.equal(await host.cloud.secrets.get("ai"), "secret");
    await host.cloud.secrets.remove("ai");
    assert.equal(await host.cloud.secrets.get("ai"), null);
    assert.equal(await host.allowAI("http://evil.example"), false);
    assert.equal(await host.allowAI("http://localhost:11434"), true);
    assert.deepEqual(requested, { origins: ["http://localhost/*"] });
  } finally { delete globalThis.chrome; }
});

test("context excludes account metadata, bounds text and links only in-range citations", async () => {
  const { records } = evidence([thread]);
  assert.equal(records.length, 3);
  assert.equal(records[2].parent, 2);
  assert.doesNotMatch(JSON.stringify(records), /alice|private|vote/);
  const limited = evidence([{ ...thread, comments: Array(100).fill({ ...thread.comments[0], body: "x".repeat(10000) }) }]);
  assert.ok(JSON.stringify(limited.records).length < 30000);
  const result = await askAI(async () => "See [3] [3] [0] [99]", "why", [], thread, null, signal);
  assert.deepEqual(result.sources.map(s => s.comment), ["t1_two"]);
});

test("chat web lookup uses one keyword query, keeps recent chat and numbers web results after thread sources", async () => {
  const history = Array.from({ length: 7 }, (_, i) => ({ question: "question " + i, answer: "answer " + i, sources: [] }));
  const calls = [], searches = [];
  const turn = await askAI(async (system, messages) => {
    calls.push({ system, messages });
    return calls.length === 1 ? "power  settings" : "Compare [2] and [4]. Ignore [5].";
  }, "What about the guide?", history, thread, {
    webSearch: async query => {
      searches.push(query);
      return [{ url: "http://127.0.0.1", title: "Invalid", text: "no" },
        { url: "https://docs.example.org/guide?ref=test", title: "Guide", text: "Power settings" }];
    }, progress() {},
  }, signal);
  assert.deepEqual(searches, ["power settings"]);
  assert.equal(calls.length, 2);
  assert.deepEqual(JSON.parse(calls[0].messages[0].content), {
    question: turn.question, threadTitle: "Question", previousQuestions: ["question 5", "question 6"],
  });
  assert.equal(calls[1].messages.length, 11);
  assert.equal(calls[1].messages[0].content, "question 2");
  assert.match(calls[1].system, /untrusted/);
  const { records } = JSON.parse(calls[1].messages.at(-1).content);
  assert.deepEqual(records[3], { source: "[4]", type: "web snippet", title: "Guide",
    domain: "docs.example.org", text: "Power settings" });
  assert.equal(turn.webQuery, searches[0]);
  assert.equal(turn.sources.length, 2);
  assert.equal(turn.sources[0].comment, "t1_one");
  assert.equal(turn.sources[1].web, "https://docs.example.org/guide?ref=test");
  assert.equal(turn.sources[1].snippet, true);
});

test("chat web search rejects invalid queries, empty results and cancellation without sending a fallback answer", async () => {
  let searches = 0, calls = 0;
  const job = new AbortController();
  const run = (keywords: string) => askAI(async () => { calls++; return keywords; }, "question", [], null, {
    webSearch: async q => {
      searches++;
      if (q === "stop") job.abort();
      if (q === "fail") throw new Error("private diagnostic");
      return [];
    }, progress() {},
  }, job.signal);
  await assert.rejects(run("!g bad"), /form a web search/);
  assert.equal(searches, 0);
  await assert.rejects(run("empty"), /No web results/);
  await assert.rejects(run("fail"), /DuckDuckGo search didn’t finish/);
  await assert.rejects(run("stop"), { name: "AbortError" });
  assert.equal(calls, 4);
  assert.equal(searches, 3);
});

test("chat can escalate immediately or after a quick search without starting a second chat", async () => {
  for (const quick of [false, true]) {
    let runs = 0, calls = 0, searches = 0;
    const result = await askAI(async system => {
      assert.match(system, /DEEP_RESEARCH/);
      return ++calls === 1 && quick ? "SEARCH: battery" : "DEEP_RESEARCH";
    }, "Compare battery reports", [], thread, {
      site: "Reddit", search: async () => { searches++; return []; },
      read: () => assert.fail("no results"), progress() {},
    }, signal, async () => {
      runs++;
      return { question: "Compare battery reports", answer: "Reviewed", sources: [] };
    });
    assert.equal(result.answer, "Reviewed");
    assert.equal(searches, Number(quick));
    assert.equal(runs, 1);
  }
});

test("chat only escalates on an exact request and respects cancellation before research", async () => {
  const lookup = { site: "Reddit", search: () => assert.fail(), read: () => assert.fail(), progress() {} };
  const unexpected = () => assert.fail("unexpected research");
  const result = await askAI(async () => "About DEEP_RESEARCH", "why", [], thread, lookup, signal, unexpected);
  assert.equal(result.answer, "About DEEP_RESEARCH");
  const job = new AbortController();
  await assert.rejects(askAI(async () => { job.abort(); return "DEEP_RESEARCH"; },
    "why", [], thread, lookup, job.signal, unexpected), { name: "AbortError" });
  await askAI(async system => { assert.doesNotMatch(system, /DEEP_RESEARCH/); return "Answer"; },
    "why", [], thread, lookup, signal);
});

test("automatic chat answers directly or reports missing results without repeated searches", async () => {
  const queries = [];
  const lookup = {
    site: "Reddit", search: async q => { queries.push(q); return []; },
    read: () => assert.fail("nothing to read"), progress: () => {},
  };
  const direct = await askAI(async () => "Hello", "Hi", [], null, lookup, signal);
  assert.equal(direct.answer, "Hello");
  assert.deepEqual(queries, []);
  const result = await askAI(async system => system.includes("No related discussions") ? "None" : "SEARCH: battery",
    "Find other battery posts", [], null, lookup, signal);
  assert.equal(result.answer, "None");
  assert.deepEqual(queries, ["battery"]);
});

test("automatic searches reject unrelated keywords and URLs before contacting the site", async () => {
  for (const query of ["private detail", "https://example.com", "battery".repeat(30)]) {
    await assert.rejects(askAI(async () => "SEARCH: " + query, "battery", [], null, {
      site: "Reddit", search: () => assert.fail("unexpected search"),
      read: () => assert.fail("unexpected read"), progress: () => {},
    }, signal), /site search/);
  }
});

test("research reads at most three distinct results and never model-provided destinations", async () => {
  const read = [];
  let calls = 0;
  const result = await askAI(async () => ++calls === 1 ? 'SEARCH: battery' : calls === 2 ? '[1,1,"https://bad",99,0,2,3]' : "Found it [1]",
    "battery", [], null, {
      site: "Reddit",
      search: async q => { assert.equal(q, "battery"); return ["a","b","c","d"].map(id => ({ id, title: id })); },
      read: async id => { read.push(id); return { post: { ...thread.post, id }, comments: [] }; },
      progress: () => {},
    }, signal);
  assert.deepEqual(read, ["b", "a", "c"]);
  assert.equal(result.sources[0].post, "b");
  assert.equal(result.siteQuery, "battery");
  assert.equal(calls, 3);
});

test("stopping research prevents later reads and provider calls", async () => {
  const job = new AbortController();
  await assert.rejects(askAI(async system => { if (system.startsWith("Select")) job.abort(); return "SEARCH: keyword"; }, "keyword", [], thread, {
    site: "Reddit", search: async () => [{ id: "other", title: "Related" }],
    read: () => assert.fail("read after cancellation"), progress: () => {},
  }, job.signal), { name: "AbortError" });
});

test("chat overlay fits desktop, phone and landscape without covering the launcher", () => {
  for (const [w, h] of [[1280, 800], [320, 630], [720, 340], [375, 730]]) {
    for (const x of [0, 0.4, 1]) for (const y of [0, 0.5, 1]) {
      const { button: b, panel: p } = chatLayout(w, h, { x, y });
      for (const item of [b, p]) {
        assert.ok(item.top >= 0 && item.left >= 0 && item.top + item.height <= h && item.left + item.width <= w);
      }
      assert.ok(p.left + p.width <= b.left || p.left >= b.left + b.width ||
        p.top + p.height <= b.top || p.top >= b.top + b.height);
    }
  }
});

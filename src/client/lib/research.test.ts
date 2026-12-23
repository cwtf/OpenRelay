import assert from "node:assert/strict";
import test from "node:test";
import { completion, TransientAIError, providers } from "./ai.ts";
import { defaults, runResearch, startResearch } from "./research.ts";

const signal = new AbortController().signal;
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

import assert from "node:assert/strict";
import test from "node:test";
import { apiMute, parseMutedState } from "./mutes.ts";

const origin = "https://www.reddit.com";
const CSRF = "0123456789abcdef0123456789abcdef";
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// Trimmed from a real settings page's `initialState`.
const STATE = {
  identity: {
    mutedSubreddits: {
      edges: [
        { node: { __typename: "Subreddit", id: "t5_2sebi", prefixedName: "r/witcher" } },
        { node: { __typename: "Subreddit", id: "t5_2qio8", prefixedName: "r/wow" } },
        { node: { id: "t5_x", prefixedName: "r/<script>" } },
      ],
      pageInfo: { endCursor: "dDVfanJ3MjZo", hasNextPage: false },
    },
  },
};

test("reads Reddit's muted communities from its settings page", () => {
  assert.deepEqual(parseMutedState(JSON.stringify(STATE)), {
    names: ["witcher", "wow"],
    partial: false,
  });
  const more = structuredClone(STATE);
  more.identity.mutedSubreddits.pageInfo.hasNextPage = true;
  assert.equal(parseMutedState(JSON.stringify(more)).partial, true);
});

test("a settings page without a signed-in identity or list is refused", () => {
  assert.throws(() => parseMutedState(null), /Sign in/);
  assert.throws(() => parseMutedState(JSON.stringify({ identity: null })), /Sign in/);
  assert.throws(() => parseMutedState(JSON.stringify({ identity: {} })), /changed/);
  assert.throws(() => parseMutedState("{"), /changed/);
});

const fakeReddit = (graphql: unknown) => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetchFn = (async (input: URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return input.pathname.endsWith("/about.json") ? json({ data: { name: "t5_2qio8" } }) : json(graphql);
  }) as typeof fetch;
  return { calls, fetchFn };
};

test("mutes and unmutes by the community's ID with the CSRF token", async () => {
  for (const [mute, operation] of [
    [true, "UpdateSubredditMuteSettings"],
    [false, "DeleteSubredditMuteSettings"],
  ] as const) {
    const field = operation[0]!.toLowerCase() + operation.slice(1);
    const { calls, fetchFn } = fakeReddit({ data: { [field]: { ok: true, errors: null } } });
    await apiMute(fetchFn, origin, "wow", mute, CSRF);
    assert.equal(calls[0]!.url, "https://www.reddit.com/r/wow/about.json");
    assert.equal(calls[1]!.url, "https://www.reddit.com/svc/shreddit/graphql");
    assert.equal(calls[1]!.init?.credentials, "same-origin");
    assert.deepEqual(JSON.parse(String(calls[1]!.init?.body)), {
      operation,
      variables: { input: { subredditId: "t5_2qio8" } },
      csrf_token: CSRF,
    });
  }
});

test("a bad name, no CSRF token or a refusal never passes as muted", async () => {
  const { calls, fetchFn } = fakeReddit({ data: { updateSubredditMuteSettings: { ok: false } } });
  await assert.rejects(apiMute(fetchFn, origin, "../api", true, CSRF), /Invalid request/);
  await assert.rejects(apiMute(fetchFn, origin, "wow", true, null), /Sign in/);
  assert.equal(calls.length, 0);
  await assert.rejects(apiMute(fetchFn, origin, "wow", true, CSRF), /didn't mute r\/wow/);
});

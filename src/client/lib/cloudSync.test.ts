import assert from "node:assert/strict";
import test from "node:test";
import type { CloudAuth } from "../../hosts/types.ts";
import {
  authUrl,
  availableProviders,
  clientFor,
  expired,
  githubDevicePoll,
  parseRedirect,
  parseTokenResponse,
  pkce,
  signInOAuth,
} from "./cloudAuth.ts";
import {
  SyncError,
  dropboxBackend,
  githubBackend,
  oneDriveBackend,
  type Fetch,
} from "./syncBackends.ts";

type Call = { url: string; init: RequestInit };

const fake = (answer: (call: Call) => Response) => {
  const calls: Call[] = [];
  const fetcher: Fetch = async (url, init = {}) => {
    const call = { url, init };
    calls.push(call);
    return answer(call);
  };
  return { calls, fetcher };
};
const json = (value: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json", ...headers } });
const header = (call: Call, name: string) => new Headers(call.init.headers).get(name);

test("only services the build has a client for are offered; GitHub always is", () => {
  assert.deepEqual(availableProviders("extension", {}), ["github"]);
  const clients = { google: { web: "w", desktop: "d", desktopSecret: "s" }, dropbox: { id: "x" } };
  assert.deepEqual(availableProviders("extension", clients), ["google", "dropbox", "github"]);
  assert.deepEqual(availableProviders("app", clients), ["dropbox", "github"]);
  assert.deepEqual(clientFor("google", "loopback", clients), { id: "d", secret: "s" });
});

test("sign-in addresses ask for the app folder only, with PKCE", async () => {
  const { challenge, verifier } = await pkce();
  assert.notEqual(challenge, verifier);
  assert.match(challenge, /^[A-Za-z0-9_-]{43}$/);
  const url = new URL(authUrl("dropbox", { clientId: "id", redirectUri: "https://r/", state: "s", challenge }));
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("token_access_type"), "offline");
  const google = new URL(authUrl("google", { clientId: "id", redirectUri: "https://r/", state: "s", tokenResponse: true }));
  assert.equal(google.searchParams.get("scope"), "https://www.googleapis.com/auth/drive.appdata");
  assert.equal(google.searchParams.get("response_type"), "token");
});

test("a redirect must carry the same state", () => {
  assert.deepEqual(parseRedirect("https://r/?code=abc&state=s", "s"), { kind: "code", code: "abc" });
  assert.equal(parseRedirect("https://r/?code=abc&state=other", "s").kind, "error");
  assert.deepEqual(parseRedirect("https://r/#access_token=t&expires_in=60&state=s", "s"), {
    kind: "token",
    access: "t",
    expiresIn: 60,
  });
});

test("token answers keep the refresh token across refreshes", () => {
  const first = parseTokenResponse(JSON.stringify({ access_token: "a", refresh_token: "r", expires_in: 3600 }), 0);
  assert.deepEqual(first, { access: "a", refresh: "r", expiresAt: 3_600_000 });
  const next = parseTokenResponse(JSON.stringify({ access_token: "b", expires_in: 3600 }), 10, first as never);
  assert.equal((next as { refresh?: string }).refresh, "r");
  assert.deepEqual(parseTokenResponse("error=authorization_pending", 0), { error: "authorization_pending" });
  assert.equal(expired({ access: "a", expiresAt: 0 }, 1e12), false);
  assert.equal(expired({ access: "a", expiresAt: 100_000 }, 50_000), true);
});

const host = (answers: { back: string | null; token: string }): CloudAuth & { posts: [string, Record<string, string>][] } => {
  const posts: [string, Record<string, string>][] = [];
  return {
    kind: "loopback",
    posts,
    allow: async () => "granted",
    redirectUri: async () => "http://127.0.0.1:53682/",
    signIn: async (url) => {
      const state = new URL(url).searchParams.get("state");
      return answers.back === null ? null : `${answers.back}&state=${state}`;
    },
    post: async (url, form) => {
      posts.push([url, form]);
      return { status: 200, body: answers.token };
    },
    secrets: { get: async () => null, set: async () => {}, remove: async () => {} },
  };
};

test("signing in redeems the code with the verifier and the desktop secret", async () => {
  const auth = host({ back: "http://127.0.0.1:53682/?code=c1", token: JSON.stringify({ access_token: "a", refresh_token: "r", expires_in: 60 }) });
  const tokens = await signInOAuth(auth, "google", { id: "id", secret: "sec" }, () => 0);
  assert.deepEqual(tokens, { access: "a", refresh: "r", expiresAt: 60_000 });
  const [[url, form]] = auth.posts as [[string, Record<string, string>]];
  assert.equal(url, "https://oauth2.googleapis.com/token");
  assert.equal(form.code, "c1");
  assert.equal(form.client_secret, "sec");
  assert.ok(form.code_verifier);
  await assert.rejects(signInOAuth(host({ back: null, token: "" }), "dropbox", { id: "x" }), /closed/);
});

test("GitHub's device sign-in waits until the code is entered", async () => {
  const device = { deviceCode: "d", userCode: "U", verifyUrl: "https://github.com/login/device", interval: 5, expiresAt: 0 };
  assert.equal(await githubDevicePoll(host({ back: null, token: "error=authorization_pending" }), "id", device), "pending");
  const done = await githubDevicePoll(host({ back: null, token: "access_token=gho_x&token_type=bearer" }), "id", device);
  assert.equal((done as { access: string }).access, "gho_x");
});

test("Dropbox writes only over the version it read", async () => {
  const { calls, fetcher } = fake((call) =>
    call.url.endsWith("/download")
      ? new Response("{}", { status: 200, headers: { "Dropbox-API-Result": JSON.stringify({ rev: "r1" }) } })
      : new Response('{"error_summary":"path/conflict/file/"}', { status: 409 }),
  );
  const backend = dropboxBackend("tok", fetcher);
  assert.deepEqual(await backend.read(), { text: "{}", version: "r1" });
  assert.equal(await backend.write("{}", "r1"), "conflict");
  const arg = JSON.parse(header(calls[1]!, "Dropbox-API-Arg")!);
  assert.deepEqual(arg.mode, { ".tag": "update", update: "r1" });
  assert.equal(calls[1]!.init.credentials, "omit");
});

test("Dropbox reads a missing file as none", async () => {
  const { fetcher } = fake(() => new Response('{"error_summary":"path/not_found/"}', { status: 409 }));
  assert.equal(await dropboxBackend("tok", fetcher).read(), null);
});

test("OneDrive writes with If-Match, or If-None-Match for a new file", async () => {
  const { calls, fetcher } = fake(() => new Response("", { status: 412 }));
  const backend = oneDriveBackend("tok", fetcher);
  assert.equal(await backend.write("{}", '"etag"'), "conflict");
  assert.equal(header(calls[0]!, "If-Match"), '"etag"');
  await backend.write("{}", null);
  assert.equal(header(calls[1]!, "If-None-Match"), "*");
});

test("GitHub refuses a public repository and sends the sha it read", async () => {
  const pub = fake(() => json({ private: false }));
  await assert.rejects(githubBackend("tok", "me/sync", "Chrome", pub.fetcher).read(), (error: unknown) =>
    error instanceof SyncError && error.kind === "public-repo",
  );
  const text = "{\"ü\":1}";
  const content = Buffer.from(text).toString("base64");
  const ok = fake((call) =>
    call.url.endsWith("/repos/me/sync")
      ? json({ private: true })
      : call.init.method === "PUT"
        ? json({}, 201)
        : json({ content, sha: "s1" }),
  );
  const backend = githubBackend("tok", "me/sync", "Chrome", ok.fetcher);
  assert.deepEqual(await backend.read(), { text, version: "s1" });
  assert.equal(await backend.write(text, "s1"), "ok");
  const put = ok.calls.find((call) => call.init.method === "PUT")!;
  const body = JSON.parse(String(put.init.body));
  assert.equal(body.sha, "s1");
  assert.equal(Buffer.from(body.content, "base64").toString(), text);
  assert.equal(body.message, "Sync from Chrome");
});

/**
 * Signing in to the storage services cloud sync uses: OAuth with PKCE for
 * Google, Microsoft and Dropbox, and GitHub's device flow (or a pasted
 * token). The host (`CloudAuth`) opens the sign-in page, sends the token
 * requests and keeps the tokens; everything else is here.
 */
import type { CloudAuth, CloudProvider } from "../../hosts/types.ts";

/** Client IDs per service, from the build (`__OPENRELAY_CLOUD__`). A service without one is left out. */
export type CloudClients = {
  google?: { web?: string; desktop?: string; desktopSecret?: string; android?: string };
  microsoft?: { id?: string };
  dropbox?: { id?: string };
  github?: { id?: string };
};

export type CloudTokens = {
  access: string;
  refresh?: string;
  /** Milliseconds since the epoch; 0 for a token that doesn't expire. */
  expiresAt: number;
  /** GitHub: the repository, `owner/name`. */
  repo?: string;
  /** GitHub: a personal access token the viewer pasted. */
  pasted?: boolean;
};

export type Client = { id: string; secret?: string };

/** The client this host signs in with, or null when the build has none. */
export function clientFor(
  provider: CloudProvider,
  kind: CloudAuth["kind"],
  clients: CloudClients,
): Client | null {
  const id = (value: string | undefined) => (value ? { id: value } : null);
  switch (provider) {
    case "google": {
      const google = clients.google ?? {};
      if (kind === "extension") return id(google.web);
      if (kind === "app") return id(google.android);
      return google.desktop
        ? { id: google.desktop, ...(google.desktopSecret ? { secret: google.desktopSecret } : {}) }
        : null;
    }
    case "microsoft":
      return id(clients.microsoft?.id);
    case "dropbox":
      return id(clients.dropbox?.id);
    case "github":
      return id(clients.github?.id);
  }
}

/** The services this host and build can sign in to. GitHub always takes a pasted token. */
export const availableProviders = (
  kind: CloudAuth["kind"],
  clients: CloudClients,
): CloudProvider[] =>
  (["google", "microsoft", "dropbox", "github"] as const).filter(
    (provider) => provider === "github" || clientFor(provider, kind, clients) !== null,
  );

const SCOPES: Record<Exclude<CloudProvider, "github">, string> = {
  google: "https://www.googleapis.com/auth/drive.appdata",
  microsoft: "Files.ReadWrite.AppFolder offline_access",
  dropbox: "files.content.read files.content.write",
};

const AUTHORIZE: Record<Exclude<CloudProvider, "github">, string> = {
  google: "https://accounts.google.com/o/oauth2/v2/auth",
  microsoft: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
  dropbox: "https://www.dropbox.com/oauth2/authorize",
};

export const TOKEN_URL: Record<CloudProvider, string> = {
  google: "https://oauth2.googleapis.com/token",
  microsoft: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
  dropbox: "https://api.dropboxapi.com/oauth2/token",
  github: "https://github.com/login/oauth/access_token",
};

export const GITHUB_DEVICE_URL = "https://github.com/login/device/code";

const base64url = (bytes: Uint8Array): string => {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

export const randomToken = (bytes = 32): string =>
  base64url(crypto.getRandomValues(new Uint8Array(bytes)));

/** A PKCE verifier and its S256 challenge. */
export async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = randomToken(48);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: base64url(new Uint8Array(digest)) };
}

/**
 * Google in the extension uses the token response: a Web client can't
 * redeem a code without a secret. It gets no refresh token, and asks again
 * silently (`prompt=none`) when the token runs out.
 */
export const usesTokenResponse = (provider: CloudProvider, kind: CloudAuth["kind"]): boolean =>
  provider === "google" && kind === "extension";

export function authUrl(
  provider: Exclude<CloudProvider, "github">,
  options: {
    clientId: string;
    redirectUri: string;
    state: string;
    challenge?: string;
    tokenResponse?: boolean;
    silent?: boolean;
  },
): string {
  const params = new URLSearchParams({
    client_id: options.clientId,
    redirect_uri: options.redirectUri,
    state: options.state,
    scope: SCOPES[provider],
    response_type: options.tokenResponse ? "token" : "code",
  });
  if (options.challenge) {
    params.set("code_challenge", options.challenge);
    params.set("code_challenge_method", "S256");
  }
  if (provider === "google" && !options.tokenResponse) {
    params.set("access_type", "offline");
    params.set("prompt", "consent");
  }
  if (options.silent) params.set("prompt", "none");
  if (provider === "microsoft") params.set("response_mode", "query");
  if (provider === "dropbox") params.set("token_access_type", "offline");
  return `${AUTHORIZE[provider]}?${params}`;
}

export type Redirect =
  | { kind: "code"; code: string }
  | { kind: "token"; access: string; expiresIn: number }
  | { kind: "error"; error: string };

/** The address a service sent the viewer back to; its `state` must match. */
export function parseRedirect(url: string, state: string): Redirect {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { kind: "error", error: "bad_redirect" };
  }
  const params = new URLSearchParams(parsed.search);
  for (const [key, value] of new URLSearchParams(parsed.hash.replace(/^#/, "")))
    params.set(key, value);
  if (params.get("state") !== state) return { kind: "error", error: "state_mismatch" };
  const error = params.get("error");
  if (error) return { kind: "error", error };
  const code = params.get("code");
  if (code) return { kind: "code", code };
  const access = params.get("access_token");
  if (access)
    return { kind: "token", access, expiresIn: Number(params.get("expires_in")) || 3600 };
  return { kind: "error", error: "no_code" };
}

/** A token endpoint's answer, as `CloudTokens`. */
export function parseTokenResponse(
  body: string,
  now: number,
  previous?: CloudTokens,
): CloudTokens | { error: string } {
  let value: Record<string, unknown>;
  try {
    value = JSON.parse(body) as Record<string, unknown>;
  } catch {
    // GitHub answers forms with forms unless asked for JSON.
    value = Object.fromEntries(new URLSearchParams(body));
  }
  if (typeof value.error === "string") return { error: value.error };
  const access = value.access_token;
  if (typeof access !== "string" || !access) return { error: "no_token" };
  const expiresIn = Number(value.expires_in);
  const refresh = typeof value.refresh_token === "string" ? value.refresh_token : previous?.refresh;
  return {
    ...(previous ?? {}),
    access,
    ...(refresh ? { refresh } : {}),
    expiresAt: Number.isFinite(expiresIn) && expiresIn > 0 ? now + expiresIn * 1000 : 0,
  };
}

/** Whether a token needs replacing before use (a minute's margin). */
export const expired = (tokens: CloudTokens, now: number): boolean =>
  tokens.expiresAt > 0 && tokens.expiresAt - 60_000 <= now;

const form = (entries: Record<string, string | undefined>): Record<string, string> =>
  Object.fromEntries(Object.entries(entries).filter((entry): entry is [string, string] => !!entry[1]));

export class CloudAuthError extends Error {
  /** `declined`: the viewer closed the sign-in or refused access. */
  reason: "declined" | "failed";
  constructor(reason: "declined" | "failed", message: string) {
    super(message);
    this.reason = reason;
  }
}

/**
 * Signs in to Google, Microsoft or Dropbox. Call it from the click handler
 * after `auth.allow()`.
 */
export async function signInOAuth(
  auth: CloudAuth,
  provider: Exclude<CloudProvider, "github">,
  client: Client,
  now: () => number = Date.now,
): Promise<CloudTokens> {
  const redirectUri = await auth.redirectUri();
  const state = randomToken(16);
  const tokenResponse = usesTokenResponse(provider, auth.kind);
  const code = tokenResponse ? null : await pkce();
  const back = await auth.signIn(
    authUrl(provider, {
      clientId: client.id,
      redirectUri,
      state,
      tokenResponse,
      ...(code ? { challenge: code.challenge } : {}),
    }),
    true,
  );
  if (!back) throw new CloudAuthError("declined", "Sign-in was closed");
  const answer = parseRedirect(back, state);
  if (answer.kind === "error")
    throw new CloudAuthError(answer.error === "access_denied" ? "declined" : "failed", answer.error);
  if (answer.kind === "token") return { access: answer.access, expiresAt: now() + answer.expiresIn * 1000 };
  const response = await auth.post(
    TOKEN_URL[provider],
    form({
      grant_type: "authorization_code",
      code: answer.code,
      client_id: client.id,
      client_secret: client.secret,
      redirect_uri: redirectUri,
      code_verifier: code!.verifier,
    }),
  );
  const tokens = parseTokenResponse(response.body, now());
  if ("error" in tokens) throw new CloudAuthError("failed", tokens.error);
  return tokens;
}

/**
 * A fresh access token from `tokens`, or null when the viewer has to sign in
 * again. Google in the extension asks silently; the others use the refresh
 * token.
 */
export async function refreshTokens(
  auth: CloudAuth,
  provider: CloudProvider,
  client: Client | null,
  tokens: CloudTokens,
  now: () => number = Date.now,
): Promise<CloudTokens | null> {
  if (!client) return null;
  if (provider === "google" && usesTokenResponse(provider, auth.kind)) {
    const redirectUri = await auth.redirectUri();
    const state = randomToken(16);
    const back = await auth
      .signIn(
        authUrl("google", { clientId: client.id, redirectUri, state, tokenResponse: true, silent: true }),
        false,
      )
      .catch(() => null);
    const answer = back ? parseRedirect(back, state) : null;
    return answer?.kind === "token"
      ? { ...tokens, access: answer.access, expiresAt: now() + answer.expiresIn * 1000 }
      : null;
  }
  if (!tokens.refresh) return null;
  const response = await auth.post(
    TOKEN_URL[provider],
    form({
      grant_type: "refresh_token",
      refresh_token: tokens.refresh,
      client_id: client.id,
      client_secret: client.secret,
      ...(provider === "microsoft" ? { scope: SCOPES.microsoft } : {}),
    }),
  );
  const next = parseTokenResponse(response.body, now(), tokens);
  return "error" in next ? null : next;
}

export type DeviceCode = {
  deviceCode: string;
  userCode: string;
  verifyUrl: string;
  /** Seconds between polls. */
  interval: number;
  expiresAt: number;
};

/** Starts GitHub's device sign-in: the code the viewer enters at `verifyUrl`. */
export async function githubDeviceCode(
  auth: CloudAuth,
  clientId: string,
  now: () => number = Date.now,
): Promise<DeviceCode> {
  const response = await auth.post(GITHUB_DEVICE_URL, { client_id: clientId });
  const value = Object.fromEntries(new URLSearchParams(response.body));
  let json: Record<string, unknown> = value;
  try {
    json = JSON.parse(response.body) as Record<string, unknown>;
  } catch {
    // A form answer.
  }
  const deviceCode = json.device_code;
  const userCode = json.user_code;
  const verifyUrl = json.verification_uri;
  if (typeof deviceCode !== "string" || typeof userCode !== "string" || typeof verifyUrl !== "string")
    throw new CloudAuthError("failed", typeof json.error === "string" ? json.error : "no_device_code");
  if (!/^https:\/\/github\.com\//.test(verifyUrl)) throw new CloudAuthError("failed", "bad_verify_url");
  return {
    deviceCode,
    userCode,
    verifyUrl,
    interval: Math.max(5, Number(json.interval) || 5),
    expiresAt: now() + (Number(json.expires_in) || 900) * 1000,
  };
}

/** One poll: tokens once the viewer has entered the code, "pending" before. */
export async function githubDevicePoll(
  auth: CloudAuth,
  clientId: string,
  device: DeviceCode,
  now: () => number = Date.now,
): Promise<CloudTokens | "pending" | "slow_down"> {
  const response = await auth.post(TOKEN_URL.github, {
    client_id: clientId,
    device_code: device.deviceCode,
    grant_type: "urn:ietf:params:oauth:grant-type:device_code",
  });
  const tokens = parseTokenResponse(response.body, now());
  if (!("error" in tokens)) return tokens;
  if (tokens.error === "authorization_pending") return "pending";
  if (tokens.error === "slow_down") return "slow_down";
  throw new CloudAuthError(tokens.error === "access_denied" ? "declined" : "failed", tokens.error);
}

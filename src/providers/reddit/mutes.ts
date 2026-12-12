/**
 * Reddit's own muted communities (Settings › Preferences › Muted
 * communities), read and changed the way new Reddit's settings page does:
 * the list is in the `initialState` of its `<settings-preferences>`, and
 * each change is a GraphQL call with the session's CSRF token. These are
 * Reddit's internal operations, not a documented API. Content script only.
 */
type Fetch = typeof fetch;

export type MutedList = {
  names: string[];
  /** Reddit has more than the page held; the rest aren't listed. */
  partial: boolean;
};

const NAME = /^[A-Za-z0-9][A-Za-z0-9_]{1,20}$/;
const SUBREDDIT_ID = /^t5_[a-z0-9]{1,16}$/i;
const CHANGED = "Reddit's settings page has changed, so its muted communities can't be read.";

/** The names in a settings page's `initialState`, as Reddit wrote it. */
export function parseMutedState(json: string | null | undefined): MutedList {
  if (!json) throw new Error("Sign in to Reddit first.");
  let state: any;
  try {
    state = JSON.parse(json);
  } catch {
    throw new Error(CHANGED);
  }
  if (!state?.identity) throw new Error("Sign in to Reddit first.");
  const muted = state.identity.mutedSubreddits;
  if (!Array.isArray(muted?.edges)) throw new Error(CHANGED);
  const names = muted.edges
    .map((edge: any) => String(edge?.node?.prefixedName ?? "").replace(/^r\//, ""))
    .filter((name: string) => NAME.test(name));
  return { names, partial: muted.pageInfo?.hasNextPage === true };
}

/**
 * Mutes or unmutes one community on Reddit. Reddit names it by its `t5_` ID,
 * read here from its `about.json`.
 */
export async function apiMute(
  fetchFn: Fetch,
  origin: string,
  name: unknown,
  mute: boolean,
  csrf: string | null,
): Promise<void> {
  if (typeof name !== "string" || !NAME.test(name)) throw new Error("Invalid request");
  if (!csrf) throw new Error("Sign in to Reddit first.");
  const about = await fetchFn(new URL(`/r/${name}/about.json`, origin), {
    credentials: "same-origin",
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(15000),
  });
  const id = about.ok ? (await about.json().catch(() => null))?.data?.name : null;
  if (typeof id !== "string" || !SUBREDDIT_ID.test(id))
    throw new Error(`Reddit couldn't find r/${name}.`);
  const operation = mute ? "UpdateSubredditMuteSettings" : "DeleteSubredditMuteSettings";
  const response = await fetchFn(new URL("/svc/shreddit/graphql", origin), {
    method: "POST",
    credentials: "same-origin",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      operation,
      variables: { input: { subredditId: id } },
      csrf_token: csrf,
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (response.status === 429)
    throw new Error("Reddit is rate limiting requests. Try again shortly.");
  if (!response.ok) throw new Error(`Reddit could not complete the request (${response.status}).`);
  const body = await response.json().catch(() => null);
  const result = body?.data?.[operation[0]!.toLowerCase() + operation.slice(1)];
  if (result?.ok !== true) {
    const reason = result?.errors?.[0]?.message ?? body?.errors?.[0]?.message;
    throw new Error(
      `Reddit didn't ${mute ? "mute" : "unmute"} r/${name}` +
        (typeof reason === "string" && reason ? `: ${reason.slice(0, 200)}` : "."),
    );
  }
}

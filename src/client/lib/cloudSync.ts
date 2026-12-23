/**
 * Cloud sync of saved GIFs and images, through the
 * storage service the viewer connected (see docs/cloud-sync-plan.md). Only
 * names and settings are kept in reader storage, under `cloud-sync`; the
 * host keeps the tokens.
 */
import { useSyncExternalStore } from "react";
import { readerHost } from "../../hosts/reader";
import type { CloudAuth, CloudProvider, SyncFolder } from "../../hosts/types";
import {
  CloudAuthError,
  availableProviders,
  clientFor,
  expired,
  githubDeviceCode,
  githubDevicePoll,
  signInOAuth,
  refreshTokens,
  type CloudClients,
  type CloudTokens,
  type DeviceCode,
} from "./cloudAuth";
import { age, plural } from "./format";
import { deleteSyncedCopies, syncCopies, type MediaBackend } from "./syncCopies";
import { isSaved, replaceSaved, savedMedia } from "./savedMediaStore";
import { readJson, writeJson } from "./storage";
import {
  SyncError,
  backendFor,
  checkPrivateRepo,
  githubRepos,
  type SyncBackend,
} from "./syncBackends";
import {
  buildFile,
  changeCount,
  describeChanges,
  isEmpty,
  listChanges,
  listCounts,
  parseFile,
  parseLists,
  planSync,
  type FirstSync,
  type SyncLists,
} from "./syncState";

export type { CloudProvider, DeviceCode, FirstSync };

const KEY = "cloud-sync";

const CLIENTS: CloudClients = __OPENRELAY_CLOUD__;

/** A storage service, or a folder the viewer's own sync app keeps in sync. */
export type SyncService = CloudProvider | "folder";

export const SERVICE: Record<SyncService, { name: string; where: string }> = {
  folder: {
    name: "A synced folder",
    where: "Your Dropbox, OneDrive, Google Drive or Syncthing folder. No sign-in",
  },
  google: { name: "Google Drive", where: "A hidden app folder only OpenRelay can open" },
  microsoft: { name: "Microsoft OneDrive", where: "Apps › OpenRelay, in your OneDrive" },
  dropbox: { name: "Dropbox", where: "Apps › OpenRelay, in your Dropbox" },
  github: { name: "GitHub", where: "One private repository you pick. Every sync is a commit" },
};

export type SyncState = {
  provider: SyncService | null;
  /** GitHub: `owner/name`. */
  repo: string | null;
  /** A synced folder: its name, as the host shows it. */
  folder: string | null;
  onOpen: boolean;
  mediaFiles: boolean;
  /** What the service held after this device's last sync; null before the first. */
  base: SyncLists | null;
  lastSyncedAt: number;
  lastResult: string;
  lastError: string;
};

const DEFAULTS: SyncState = {
  provider: null,
  repo: null,
  folder: null,
  onOpen: false,
  mediaFiles: false,
  base: null,
  lastSyncedAt: 0,
  lastResult: "",
  lastError: "",
};

const PROVIDERS: readonly string[] = ["folder", "google", "microsoft", "dropbox", "github"];

const parseState = (value: unknown): SyncState => {
  const entry = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  return {
    provider: PROVIDERS.includes(entry.provider as string) ? (entry.provider as SyncService) : null,
    repo: typeof entry.repo === "string" ? entry.repo : null,
    folder: typeof entry.folder === "string" ? entry.folder : null,
    onOpen: entry.onOpen === true,
    mediaFiles: entry.mediaFiles === true,
    base: entry.base && typeof entry.base === "object" ? parseLists(entry.base) : null,
    lastSyncedAt: typeof entry.lastSyncedAt === "number" ? entry.lastSyncedAt : 0,
    lastResult: typeof entry.lastResult === "string" ? entry.lastResult : "",
    lastError: typeof entry.lastError === "string" ? entry.lastError : "",
  };
};

let state: SyncState | null = null;
let busy = false;
let version = 0;
const listeners = new Set<() => void>();

export const syncState = (): SyncState => (state ??= parseState(readJson<unknown>(KEY, null)));

const update = (patch: Partial<SyncState>) => {
  state = { ...syncState(), ...patch };
  writeJson(KEY, state);
  version++;
  listeners.forEach((listener) => listener());
};

const setBusy = (value: boolean) => {
  busy = value;
  version++;
  listeners.forEach((listener) => listener());
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The sync settings and whether a sync is running, re-rendering on change. */
export const useCloudSync = (): SyncState & { busy: boolean } => {
  useSyncExternalStore(subscribe, () => version);
  return { ...syncState(), busy };
};

const host = (): CloudAuth | null => readerHost().cloud ?? null;
const folderHost = (): SyncFolder | null => readerHost().syncFolder ?? null;

/** The services this app can sync through; empty hides Sync from Settings. */
export const cloudServices = (): SyncService[] => {
  const auth = host();
  return [
    ...(folderHost() ? (["folder"] as const) : []),
    ...(auth ? availableProviders(auth.kind, CLIENTS) : []),
  ];
};

/** "Synced 5m ago", for Settings and the Sync screen. */
export const lastSynced = (at: number): string =>
  at ? (age(at) === "now" ? "Synced just now" : `Synced ${age(at)} ago`) : "Not synced yet";

export const setSyncMedia = (mediaFiles: boolean): void => update({ mediaFiles });
export const setSyncOnOpen = (onOpen: boolean): void => update({ onOpen });

/** How this device is named in the file and in GitHub's commits. */
export function deviceName(): string {
  const name = readerHost().name;
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
  const os = /Windows/.test(ua)
    ? "Windows"
    : /Android/.test(ua)
      ? "Android"
      : /Mac OS X/.test(ua)
        ? "macOS"
        : /Linux/.test(ua)
          ? "Linux"
          : "";
  const app =
    name === "android"
      ? "Android app"
      : name === "electron"
        ? "Desktop app"
        : /Firefox\//.test(ua)
          ? "Firefox"
          : "Chrome";
  return os && name !== "android" ? `${app} on ${os}` : app;
}

const readTokens = async (auth: CloudAuth, provider: CloudProvider): Promise<CloudTokens | null> => {
  try {
    const text = await auth.secrets.get(provider);
    const value = text ? (JSON.parse(text) as CloudTokens) : null;
    return value && typeof value.access === "string" ? value : null;
  } catch {
    return null;
  }
};

const saveTokens = (auth: CloudAuth, provider: CloudProvider, tokens: CloudTokens) =>
  auth.secrets.set(provider, JSON.stringify(tokens));

/** A usable access token, refreshed if needed; null when the viewer must sign in again. */
async function accessToken(auth: CloudAuth, provider: CloudProvider): Promise<string | null> {
  const tokens = await readTokens(auth, provider);
  if (!tokens) return null;
  if (!expired(tokens, Date.now())) return tokens.access;
  const next = await refreshTokens(auth, provider, clientFor(provider, auth.kind, CLIENTS), tokens).catch(
    () => null,
  );
  if (!next) return null;
  await saveTokens(auth, provider, next);
  return next.access;
}

export type ConnectResult = "connected" | "declined" | "failed" | "unavailable";

const connected = (provider: SyncService, repo: string | null = null, folder: string | null = null) =>
  update({ provider, repo, folder, mediaFiles: false, base: null, lastSyncedAt: 0, lastResult: "", lastError: "" });

/**
 * Picks the synced folder with the system's picker. Call it straight from
 * the click handler.
 */
export async function connectFolder(): Promise<ConnectResult> {
  const folder = folderHost();
  if (!folder) return "unavailable";
  try {
    const picked = await folder.pick();
    if (!picked) return "declined";
    connected("folder", null, picked.name);
    return "connected";
  } catch {
    return "failed";
  }
}

/**
 * Signs in to Google, Microsoft or Dropbox. Call it straight from the click
 * handler: the extension asks for the `identity` permission first.
 */
export async function connectOAuth(provider: Exclude<CloudProvider, "github">): Promise<ConnectResult> {
  const auth = host();
  const client = auth && clientFor(provider, auth.kind, CLIENTS);
  if (!auth || !client) return "unavailable";
  if ((await auth.allow(provider)) !== "granted") return "declined";
  try {
    const tokens = await signInOAuth(auth, provider, client);
    await saveTokens(auth, provider, tokens);
    connected(provider);
    return "connected";
  } catch (error) {
    return error instanceof CloudAuthError && error.reason === "declined" ? "declined" : "failed";
  }
}

/** Whether GitHub can be signed in to with the device flow (else only a pasted token). */
export const githubDeviceFlow = (): boolean => {
  const auth = host();
  return !!auth && !!clientFor("github", auth.kind, CLIENTS);
};

/** Starts GitHub's device sign-in. Call it from the click handler. */
export async function startGitHub(): Promise<DeviceCode | ConnectResult> {
  const auth = host();
  const client = auth && clientFor("github", auth.kind, CLIENTS);
  if (!auth || !client) return "unavailable";
  if ((await auth.allow("github")) !== "granted") return "declined";
  try {
    return await githubDeviceCode(auth, client.id);
  } catch {
    return "failed";
  }
}

/**
 * Waits until the viewer has entered the code on GitHub (or it runs out, or
 * `signal` aborts), then keeps the token. Resolves "connected" before a
 * repository is picked.
 */
export async function finishGitHub(device: DeviceCode, signal: AbortSignal): Promise<ConnectResult> {
  const auth = host();
  const client = auth && clientFor("github", auth.kind, CLIENTS);
  if (!auth || !client) return "unavailable";
  let interval = device.interval;
  while (!signal.aborted && Date.now() < device.expiresAt) {
    await new Promise((resolve) => setTimeout(resolve, interval * 1000));
    if (signal.aborted) break;
    try {
      const answer = await githubDevicePoll(auth, client.id, device);
      if (answer === "slow_down") interval += 5;
      else if (answer !== "pending") {
        await saveTokens(auth, "github", answer);
        return "connected";
      }
    } catch (error) {
      return error instanceof CloudAuthError && error.reason === "declined" ? "declined" : "failed";
    }
  }
  return "declined";
}

/** Keeps a fine-grained personal access token the viewer pasted. */
export async function pasteGitHubToken(token: string): Promise<ConnectResult> {
  const auth = host();
  const value = token.trim();
  if (!auth || !/^(?:github_pat_|ghp_)[A-Za-z0-9_]{20,255}$/.test(value)) return "failed";
  await saveTokens(auth, "github", { access: value, expiresAt: 0, pasted: true });
  return "connected";
}

/** The repositories GitHub's sign-in can reach (none for a pasted token). */
export async function listGitHubRepos(): Promise<{ name: string; private: boolean }[]> {
  const auth = host();
  const token = auth && (await accessToken(auth, "github"));
  return token ? githubRepos(token) : [];
}

export type RepoResult = "ok" | "public" | "not-found" | "signed-out" | "failed";

/** Picks the repository after GitHub's sign-in, refusing a public one. */
export async function pickGitHubRepo(repo: string): Promise<RepoResult> {
  const auth = host();
  const token = auth && (await accessToken(auth, "github"));
  if (!token) return "signed-out";
  try {
    await checkPrivateRepo(token, repo.trim());
  } catch (error) {
    if (error instanceof SyncError)
      return error.kind === "public-repo" ? "public" : error.kind === "no-repo" ? "not-found" : "failed";
    return "failed";
  }
  connected("github", repo.trim());
  return "ok";
}

/** Signs out of the service on this device. The lists stay. */
export async function disconnect(): Promise<void> {
  const { provider } = syncState();
  if (provider === "folder") await folderHost()?.forget().catch(() => undefined);
  else if (provider) await host()?.secrets.remove(provider).catch(() => undefined);
  update({ provider: null, repo: null, folder: null, mediaFiles: false, base: null, lastSyncedAt: 0, lastResult: "", lastError: "" });
}

/** This device's lists. */
export const localLists = (): SyncLists => ({ savedMedia: savedMedia() });

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Puts the merged lists on this device, through the stores the screens watch. */
function applyLocal(before: SyncLists, after: SyncLists): void {
  if (!same(after.savedMedia, before.savedMedia)) replaceSaved(after.savedMedia);
}

export type SyncOutcome =
  | { kind: "done"; changes: number; summary: string }
  /** A first sync with lists on both sides: ask how to treat them. */
  | {
      kind: "choose";
      device: string;
      updatedAt: number;
      remote: ReturnType<typeof listCounts>;
      local: ReturnType<typeof listCounts>;
      combined: ReturnType<typeof listCounts>;
      onlyHere: ReturnType<typeof listCounts>;
    }
  | { kind: "error"; reason: "signed-out" | "network" | "newer" | "public-repo" | "no-repo" | "no-folder" | "failed" | "busy" };

const errorText: Record<Exclude<SyncOutcome, { kind: "done" | "choose" }>["reason"], string> = {
  "signed-out": "Signed out. Connect again to sync",
  network: "Couldn't reach the service. Nothing was changed",
  newer: "The synced lists come from a newer OpenRelay. Update OpenRelay to sync",
  "public-repo": "The repository is public. Make it private to sync",
  "no-repo": "The repository can't be found",
  "no-folder": "The synced folder can't be reached. Pick it again",
  failed: "Sync failed. Nothing was changed",
  busy: "A sync is already running",
};

export const syncErrorText = (reason: keyof typeof errorText): string => errorText[reason];

async function backend(state: SyncState): Promise<(SyncBackend & { media: MediaBackend }) | null> {
  const provider = state.provider;
  if (!provider) return null;
  if (provider === "folder") {
    const folder = folderHost();
    return folder && {
      ...folder,
      media: (key) => ({
        read: () => folder.read(key),
        write: (text, version) => folder.write(text, version, key),
        remove: () => folder.remove(key),
      }),
    };
  }
  const auth = host();
  const token = auth && await accessToken(auth, provider);
  if (!token) return null;
  const options = { ...(state.repo ? { repo: state.repo } : {}), device: deviceName() };
  return {
    ...backendFor(provider, token, options),
    media: (media) => backendFor(provider, token, { ...options, media }),
  };
}

/**
 * Syncs once: reads the service's file, merges, writes both sides. A first
 * sync with lists on both sides stops at "choose" unless `first` says how.
 */
export async function syncNow(first?: FirstSync): Promise<SyncOutcome> {
  const current = syncState();
  if (!current.provider) return { kind: "error", reason: "signed-out" };
  if (busy) return { kind: "error", reason: "busy" };
  setBusy(true);
  try {
    const service = await backend(current);
    if (!service) return fail(current.provider === "folder" ? "no-folder" : "signed-out");
    for (let attempt = 0; attempt < 2; attempt++) {
      const file = await service.read();
      const parsed = file ? parseFile(file.text) : null;
      if (parsed?.kind === "newer") return fail("newer");
      if (parsed?.kind === "invalid") return fail("failed");
      const remote = parsed?.kind === "ok" ? parsed.lists : null;
      const local = localLists();
      if (!current.base && remote && !isEmpty(remote) && !isEmpty(local) && !first) {
        const combined = planSync(null, local, remote, "combine").local;
        const remoteOnly = planSync(null, local, remote, "remote").local;
        const lost = listChanges(local, remoteOnly);
        return {
          kind: "choose",
          device: parsed?.kind === "ok" ? parsed.device : "",
          updatedAt: parsed?.kind === "ok" ? parsed.updatedAt : 0,
          remote: listCounts(remote),
          local: listCounts(local),
          combined: listCounts(combined),
          onlyHere: { saved: lost.savedRemoved },
        };
      }
      const plan = planSync(current.base, local, remote, first);
      if (!remote || !same(plan.remote, remote)) {
        const written = await service.write(
          JSON.stringify(
            buildFile(plan.remote, deviceName(), Date.now(), parsed?.kind === "ok" ? parsed.muted : {}),
            null,
            1,
          ),
          file?.version ?? null,
        );
        if (written === "conflict") continue;
      }
      applyLocal(local, plan.local);
      const changes = listChanges(local, plan.local);
      let summary = describeChanges(changes);
      update({ base: plan.remote, lastSyncedAt: Date.now(), lastResult: summary, lastError: "" });
      // A failed file transfer must not roll back a completed list merge.
      if (current.mediaFiles) {
        try {
          const { failed, total } = await syncCopies(service.media, plan.local.savedMedia, isSaved, async () => {
            const latest = await service.read();
            const parsed = latest && parseFile(latest.text);
            return parsed?.kind === "ok" && same(parsed.lists, plan.remote);
          });
          summary += failed
            ? `. ${plural(failed, "media transfer")} failed. Sync again to retry`
            : `. ${plural(total, "media file")} synced`;
        } catch {
          summary += ". Media sync incomplete. Sync again to retry";
        }
        update({ lastResult: summary });
      }
      return { kind: "done", changes: changeCount(changes), summary };
    }
    return fail("failed");
  } catch (error) {
    if (error instanceof SyncError)
      return fail(
        error.kind === "auth"
          ? "signed-out"
          : error.kind === "network"
            ? "network"
            : error.kind === "public-repo"
              ? "public-repo"
              : error.kind === "no-repo"
                ? "no-repo"
                : "failed",
      );
    if (error instanceof Error && /folder-missing/.test(error.message)) return fail("no-folder");
    return fail("failed");
  } finally {
    setBusy(false);
  }
}

function fail(reason: Exclude<SyncOutcome, { kind: "done" | "choose" }>["reason"]): SyncOutcome {
  update({ lastError: errorText[reason] });
  return { kind: "error", reason };
}

/** Deletes the file from the service, for every device. This device keeps its lists. */
export async function deleteRemote(): Promise<"ok" | "failed"> {
  const current = syncState();
  if (!current.provider || busy) return "failed";
  setBusy(true);
  try {
    const service = await backend(current);
    if (!service) return "failed";
    await deleteSyncedCopies(service.media);
    await service.remove();
    update({ base: null, lastSyncedAt: 0, lastResult: "", lastError: "" });
    return "ok";
  } catch {
    return "failed";
  } finally {
    setBusy(false);
  }
}

let openedOnce = false;

/** "Sync when OpenRelay opens": once per reader, quietly, after the first sync. */
export async function syncOnOpen(): Promise<SyncOutcome | null> {
  const current = syncState();
  if (openedOnce || !current.onOpen || !current.provider || !current.base) return null;
  openedOnce = true;
  return syncNow();
}

/**
 * Where each storage service keeps the sync file, and how a write is refused
 * when another device wrote first. Only the app's own folder (or, on GitHub,
 * the one repository the viewer picked) is ever read or written.
 */
import type { CloudProvider } from "../../hosts/types.ts";
import { SYNC_FILE } from "./syncState.ts";

/** Dedicated, bounded JSON files. Media names never come from a URL or filename. */
export function syncFilename(media?: string) {
  if (media === undefined) return SYNC_FILE;
  if (!/^(?:index|[a-f0-9]{64}-[0-9]{1,2})$/.test(media)) throw new Error("Invalid media key");
  return "openrelay-media-" + media + ".json";
}

export type RemoteFile = { text: string; version: string } | null;

export type SyncBackend = {
  read(): Promise<RemoteFile>;
  /** `ifVersion` null: only if there's no file yet. */
  write(text: string, ifVersion: string | null): Promise<"ok" | "conflict">;
  remove(): Promise<void>;
};

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** Why a sync stopped: `auth` asks for signing in again. */
export class SyncError extends Error {
  kind: "auth" | "network" | "service" | "public-repo" | "no-repo";
  constructor(kind: SyncError["kind"], message: string) {
    super(message);
    this.kind = kind;
  }
}

const call = async (fetcher: Fetch, url: string, init: RequestInit = {}): Promise<Response> => {
  let response: Response;
  try {
    response = await fetcher(url, { ...init, credentials: "omit", referrerPolicy: "no-referrer" });
  } catch {
    throw new SyncError("network", "The service couldn't be reached");
  }
  if (response.status === 401) throw new SyncError("auth", "Signed out");
  return response;
};

const failed = async (response: Response): Promise<never> => {
  const detail = await response.text().catch(() => "");
  throw new SyncError("service", `${response.status} ${detail.slice(0, 200)}`);
};

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

/** Google Drive's hidden app folder (`drive.appdata`). */
export function driveBackend(token: string, fetcher: Fetch = fetch, media?: string): SyncBackend {
  const filename = syncFilename(media);
  const API = "https://www.googleapis.com/drive/v3/files";
  const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";
  const find = async (): Promise<{ id: string; version: string } | null> => {
    const query = new URLSearchParams({
      spaces: "appDataFolder",
      q: `name = '${filename}' and trashed = false`,
      fields: "files(id,version)",
      pageSize: "10",
    });
    const response = await call(fetcher, `${API}?${query}`, { headers: bearer(token) });
    if (!response.ok) return failed(response);
    const { files } = (await response.json()) as { files?: { id?: string; version?: string }[] };
    const file = files?.find((item) => item.id);
    return file?.id ? { id: file.id, version: String(file.version ?? "") } : null;
  };
  return {
    async read() {
      const file = await find();
      if (!file) return null;
      const response = await call(fetcher, `${API}/${encodeURIComponent(file.id)}?alt=media`, {
        headers: bearer(token),
      });
      if (response.status === 404) return null;
      if (!response.ok) return failed(response);
      return { text: await response.text(), version: file.version };
    },
    async write(text, ifVersion) {
      // Drive has no reliable conditional write: check the version just before.
      const file = await find();
      if ((file?.version ?? null) !== ifVersion) return "conflict";
      if (file) {
        const response = await call(
          fetcher,
          `${UPLOAD}/${encodeURIComponent(file.id)}?uploadType=media`,
          { method: "PATCH", headers: { ...bearer(token), "Content-Type": "application/json" }, body: text },
        );
        return response.ok ? "ok" : failed(response);
      }
      const boundary = `openrelay${Math.random().toString(36).slice(2)}`;
      const body =
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
        JSON.stringify({ name: filename, parents: ["appDataFolder"] }) +
        `\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${text}\r\n--${boundary}--`;
      const response = await call(fetcher, `${UPLOAD}?uploadType=multipart`, {
        method: "POST",
        headers: { ...bearer(token), "Content-Type": `multipart/related; boundary=${boundary}` },
        body,
      });
      return response.ok ? "ok" : failed(response);
    },
    async remove() {
      const file = await find();
      if (!file) return;
      const response = await call(fetcher, `${API}/${encodeURIComponent(file.id)}`, {
        method: "DELETE",
        headers: bearer(token),
      });
      if (!response.ok && response.status !== 404) await failed(response);
    },
  };
}

/** OneDrive's app folder, Apps/OpenRelay (`Files.ReadWrite.AppFolder`). */
export function oneDriveBackend(token: string, fetcher: Fetch = fetch, media?: string): SyncBackend {
  const filename = syncFilename(media);
  const item = `https://graph.microsoft.com/v1.0/me/drive/special/approot:/${filename}`;
  return {
    async read() {
      const meta = await call(fetcher, `${item}?select=eTag`, { headers: bearer(token) });
      if (meta.status === 404) return null;
      if (!meta.ok) return failed(meta);
      const { eTag } = (await meta.json()) as { eTag?: string };
      const response = await call(fetcher, `${item}:/content`, { headers: bearer(token) });
      if (response.status === 404) return null;
      if (!response.ok) return failed(response);
      return { text: await response.text(), version: eTag ?? "" };
    },
    async write(text, ifVersion) {
      const response = await call(fetcher, `${item}:/content`, {
        method: "PUT",
        headers: {
          ...bearer(token),
          "Content-Type": "application/json",
          ...(ifVersion ? { "If-Match": ifVersion } : { "If-None-Match": "*" }),
        },
        body: text,
      });
      if (response.status === 412 || response.status === 409) return "conflict";
      return response.ok ? "ok" : failed(response);
    },
    async remove() {
      const response = await call(fetcher, item, { method: "DELETE", headers: bearer(token) });
      if (!response.ok && response.status !== 404) await failed(response);
    },
  };
}

/** Dropbox's app folder, Apps/OpenRelay (an App folder app). */
export function dropboxBackend(token: string, fetcher: Fetch = fetch, media?: string): SyncBackend {
  const filename = syncFilename(media);
  const path = `/${filename}`;
  const notFound = async (response: Response) =>
    response.status === 409 && /not_found/.test(await response.clone().text().catch(() => ""));
  return {
    async read() {
      const response = await call(fetcher, "https://content.dropboxapi.com/2/files/download", {
        method: "POST",
        headers: { ...bearer(token), "Dropbox-API-Arg": JSON.stringify({ path }) },
      });
      if (await notFound(response)) return null;
      if (!response.ok) return failed(response);
      const meta = JSON.parse(response.headers.get("Dropbox-API-Result") ?? "{}") as { rev?: string };
      return { text: await response.text(), version: meta.rev ?? "" };
    },
    async write(text, ifVersion) {
      const response = await call(fetcher, "https://content.dropboxapi.com/2/files/upload", {
        method: "POST",
        headers: {
          ...bearer(token),
          "Content-Type": "application/octet-stream",
          "Dropbox-API-Arg": JSON.stringify({
            path,
            mode: ifVersion ? { ".tag": "update", update: ifVersion } : { ".tag": "add" },
            autorename: false,
            mute: true,
            strict_conflict: true,
          }),
        },
        body: text,
      });
      if (response.status === 409) return "conflict";
      return response.ok ? "ok" : failed(response);
    },
    async remove() {
      const response = await call(fetcher, "https://api.dropboxapi.com/2/files/delete_v2", {
        method: "POST",
        headers: { ...bearer(token), "Content-Type": "application/json" },
        body: JSON.stringify({ path }),
      });
      if (!response.ok && !(await notFound(response))) await failed(response);
    },
  };
}

/** `owner/name`, as GitHub allows them. */
export const GITHUB_REPO = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;

const utf8ToBase64 = (text: string): string => {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
};

const base64ToUtf8 = (value: string): string => {
  const binary = atob(value.replace(/\s/g, ""));
  return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
};

const githubHeaders = (token: string) => ({
  ...bearer(token),
  Accept: "application/vnd.github+json",
  "X-GitHub-Api-Version": "2022-11-28",
});

/** Refuses a repository anyone can read: the lists would be public. */
export async function checkPrivateRepo(token: string, repo: string, fetcher: Fetch = fetch): Promise<void> {
  if (!GITHUB_REPO.test(repo)) throw new SyncError("no-repo", "Not a repository name");
  const response = await call(fetcher, `https://api.github.com/repos/${repo}`, {
    headers: githubHeaders(token),
  });
  if (response.status === 404) throw new SyncError("no-repo", "Repository not found");
  if (!response.ok) return failed(response);
  const { private: isPrivate } = (await response.json()) as { private?: boolean };
  if (isPrivate !== true) throw new SyncError("public-repo", "The repository is public");
}

/** The repositories a GitHub App sign-in can reach (where the viewer installed it). */
export async function githubRepos(token: string, fetcher: Fetch = fetch): Promise<{ name: string; private: boolean }[]> {
  const installs = await call(fetcher, "https://api.github.com/user/installations?per_page=100", {
    headers: githubHeaders(token),
  });
  if (!installs.ok) return [];
  const { installations = [] } = (await installs.json()) as { installations?: { id: number }[] };
  const repos: { name: string; private: boolean }[] = [];
  for (const { id } of installations.slice(0, 10)) {
    const response = await call(
      fetcher,
      `https://api.github.com/user/installations/${id}/repositories?per_page=100`,
      { headers: githubHeaders(token) },
    );
    if (!response.ok) continue;
    const { repositories = [] } = (await response.json()) as {
      repositories?: { full_name: string; private: boolean }[];
    };
    for (const repo of repositories) repos.push({ name: repo.full_name, private: repo.private });
  }
  return repos;
}

/** One file in one private repository; every sync is a commit. */
export function githubBackend(
  token: string,
  repo: string,
  device: string,
  fetcher: Fetch = fetch,
  media?: string,
): SyncBackend {
  const filename = syncFilename(media);
  const url = `https://api.github.com/repos/${repo}/contents/${filename}`;
  const current = async (): Promise<{ content: string; sha: string } | null> => {
    const response = await call(fetcher, url, { headers: githubHeaders(token) });
    if (response.status === 404) return null;
    if (!response.ok) return failed(response);
    const { content = "", sha = "" } = (await response.json()) as { content?: string; sha?: string };
    return { content, sha };
  };
  return {
    async read() {
      await checkPrivateRepo(token, repo, fetcher);
      const file = await current();
      return file ? { text: base64ToUtf8(file.content), version: file.sha } : null;
    },
    async write(text, ifVersion) {
      await checkPrivateRepo(token, repo, fetcher);
      const response = await call(fetcher, url, {
        method: "PUT",
        headers: { ...githubHeaders(token), "Content-Type": "application/json" },
        body: JSON.stringify({
          message: `Sync from ${device}`,
          content: utf8ToBase64(text),
          ...(ifVersion ? { sha: ifVersion } : {}),
        }),
      });
      if (response.status === 409 || response.status === 422) return "conflict";
      return response.ok ? "ok" : failed(response);
    },
    async remove() {
      await checkPrivateRepo(token, repo, fetcher);
      const file = await current();
      if (!file) return;
      const response = await call(fetcher, url, {
        method: "DELETE",
        headers: { ...githubHeaders(token), "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Delete OpenRelay's synced lists", sha: file.sha }),
      });
      if (!response.ok && response.status !== 404) await failed(response);
    },
  };
}

export function backendFor(
  provider: CloudProvider,
  token: string,
  options: { repo?: string; device: string; media?: string },
  fetcher: Fetch = fetch,
): SyncBackend {
  switch (provider) {
    case "google":
      return driveBackend(token, fetcher, options.media);
    case "microsoft":
      return oneDriveBackend(token, fetcher, options.media);
    case "dropbox":
      return dropboxBackend(token, fetcher, options.media);
    case "github":
      if (!options.repo) throw new SyncError("no-repo", "No repository picked");
      return githubBackend(token, options.repo, options.device, fetcher, options.media);
  }
}

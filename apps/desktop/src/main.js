// OpenRelay's desktop app: a Reddit window, like a browser tab with the
// extension installed. See docs/handover-android-electron.md.
import {
  BrowserWindow,
  Menu,
  app,
  dialog,
  ipcMain,
  net,
  protocol,
  safeStorage,
  session,
  shell,
  WebContentsView,
  webContents,
} from "electron";
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { basename, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { installWebSearch, isSearchView } from "./web-search.js";

const READER_ORIGIN = "openrelay://reader";
/** The reader without Reddit, showing the posts saved for offline reading. */
const OFFLINE_URL = READER_ORIGIN + "/reader.html#offline";
const PARTITION = "persist:openrelay";
/** Other sites' pages opened in the app: their own session, without Reddit's cookies. */
const LINKS_PARTITION = "persist:openrelay-links";
const REDDIT_ORIGINS = new Set([
  "https://www.reddit.com",
  "https://old.reddit.com",
  "https://reddit.com",
]);
/** The shared build, copied in by `npm run build` (tools/copy-dist.mjs). */
const files = resolve(import.meta.dirname, "../openrelay");
if (process.platform === "win32") app.setAppUserModelId("io.github.cwtf.openrelay");

// Reddit's CSP must not stop its page from framing the reader, just as it
// can't stop the extension's frame.
protocol.registerSchemesAsPrivileged([
  {
    scheme: "openrelay",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      bypassCSP: true,
    },
  },
]);

// Electron's user agent names Electron and the app, and Reddit's bot filter
// can refuse JSON to that (403). Every frame and request sends the Chrome
// user agent it's built on instead.
app.userAgentFallback = app.userAgentFallback.replace(
  / (?:Electron|OpenRelay|openrelay-desktop)\/\S+/g,
  "",
);

const isReddit = (value) => {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      (url.hostname === "reddit.com" || url.hostname.endsWith(".reddit.com"))
    );
  } catch {
    return false;
  }
};

/**
 * The Lemmy instances added in the reader (its `lemmy-instances` setting),
 * which the app treats as it treats Reddit: OpenRelay runs there, and their
 * links stay in the app. Adding one in the app is the consent; there's no
 * browser permission to ask for.
 */
const INSTANCES_KEY = "openrelay:lemmy-instances";
/** Listed until the list is changed, as DEFAULT_INSTANCES in src/extension/sources.ts. */
const DEFAULT_INSTANCES = ["lemmy.world"];
const HOST = /^(?!-)[a-z0-9-]{1,63}(?:\.(?!-)[a-z0-9-]{1,63})+$/;
let instances = new Set();
const setInstances = (list = DEFAULT_INSTANCES) => {
  instances = new Set(
    (Array.isArray(list) ? list : []).filter(
      (host) =>
        typeof host === "string" &&
        HOST.test(host) &&
        !/^\d+$/.test(host.split(".").at(-1)) &&
        !isReddit("https://" + host),
    ),
  );
};
const isInstance = (value) => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.port && instances.has(url.hostname);
  } catch {
    return false;
  }
};
/** A site OpenRelay reads: Reddit, or an added Lemmy instance. */
const isSite = (value) => isReddit(value) || isInstance(value);

/**
 * The reader's prefs (`prefs` in its storage), for the two the app acts on:
 * whether other sites' links open in the app (`linksInApp`, on unless turned
 * off) and the theme for the link viewer's bar.
 */
const PREFS_KEY = "openrelay:prefs";
let linkPrefs = { inApp: true, theme: "system" };
const setPrefs = (prefs) => {
  const value = prefs && typeof prefs === "object" ? prefs : {};
  linkPrefs = {
    inApp: value.linksInApp !== false,
    theme: ["light", "dark", "black"].includes(value.theme) ? value.theme : "system",
  };
};
const isWeb = (value) => {
  try {
    return ["https:", "http:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
};

const openExternal = (value) => {
  try {
    if (["https:", "http:"].includes(new URL(value).protocol))
      void shell.openExternal(value);
  } catch {
    // Not a URL: ignore it.
  }
};

/** The reader's native channels answer only frames from the reader's origin. */
function readerFrame(event) {
  const frame = event.senderFrame;
  if (frame?.origin !== READER_ORIGIN) throw new Error("Not allowed");
  return frame;
}

// Storage: one JSON file, mirrored in memory, written atomically.
const storePath = () => join(app.getPath("userData"), "openrelay-storage.json");
let store = null;
let saving = Promise.resolve();
const loadStore = () =>
  (store ??= readFile(storePath(), "utf8")
    .then((text) => JSON.parse(text))
    .catch(() => ({}))
    .then((data) => {
      setInstances(data[INSTANCES_KEY]);
      setPrefs(data[PREFS_KEY]);
      return data;
    }));
const saveStore = (data) =>
  (saving = saving.then(async () => {
    const temp = storePath() + ".tmp";
    await writeFile(temp, JSON.stringify(data));
    await rename(temp, storePath());
  }));

const isEntryKey = (key) => typeof key === "string" && key.startsWith("openrelay:");

/** Tells every other reader frame, in any window, what changed. */
function broadcast(sender, changes) {
  for (const contents of webContents.getAllWebContents())
    for (const frame of contents.mainFrame?.framesInSubtree ?? [])
      if (
        frame.origin === READER_ORIGIN &&
        !(frame.processId === sender.processId && frame.routingId === sender.routingId)
      )
        frame.send("openrelay:storage-changed", changes);
}

ipcMain.handle("openrelay:storage-get-all", async (event) => {
  readerFrame(event);
  return { ...(await loadStore()) };
});
ipcMain.handle("openrelay:storage-set", async (event, items) => {
  const frame = readerFrame(event);
  if (!items || typeof items !== "object") throw new Error("Invalid items");
  const data = await loadStore();
  const changes = {};
  for (const [key, value] of Object.entries(items)) {
    if (!isEntryKey(key)) continue;
    data[key] = value;
    changes[key] = { newValue: value };
  }
  setInstances(data[INSTANCES_KEY]);
  setPrefs(data[PREFS_KEY]);
  await saveStore(data);
  broadcast(frame, changes);
});
ipcMain.handle("openrelay:storage-remove", async (event, keys) => {
  const frame = readerFrame(event);
  if (!Array.isArray(keys)) throw new Error("Invalid keys");
  const data = await loadStore();
  const changes = {};
  for (const key of keys.filter(isEntryKey)) {
    delete data[key];
    changes[key] = {};
  }
  setInstances(data[INSTANCES_KEY]);
  setPrefs(data[PREFS_KEY]);
  await saveStore(data);
  broadcast(frame, changes);
});

// Posts saved for offline reading: one JSON file per key, written atomically.
// Keys get the same check as OFFLINE_KEY in src/hosts/types.ts.
const OFFLINE_KEY = /^[a-z]+(?::[A-Za-z0-9_]{1,40})?$/;
const offlinePath = (key) => {
  if (typeof key !== "string" || !OFFLINE_KEY.test(key)) throw new Error("Invalid key");
  return join(app.getPath("userData"), "offline", key.replace(":", "-") + ".json");
};
ipcMain.handle("openrelay:offline-get", async (event, key) => {
  readerFrame(event);
  const path = offlinePath(key);
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return undefined;
    throw error;
  }
});
ipcMain.handle("openrelay:offline-set", async (event, key, value) => {
  readerFrame(event);
  const path = offlinePath(key);
  await mkdir(join(app.getPath("userData"), "offline"), { recursive: true });
  await writeFile(path + ".tmp", JSON.stringify(value));
  await rename(path + ".tmp", path);
});
ipcMain.handle("openrelay:offline-remove", async (event, keys) => {
  readerFrame(event);
  if (!Array.isArray(keys)) throw new Error("Invalid keys");
  await Promise.all(keys.map((key) => rm(offlinePath(key), { force: true })));
});

// Saved sign-ins for switching accounts (ReaderHost.accounts): each account's
// copy of a site's cookies, in their own file, never in openrelay-storage.json,
// so the reader's getAll can't return them. The reader sends only names; the
// cookie values stay in this process. Same rules as src/hosts/cookies.ts.
const ACCOUNT_NAME = /^[\w-]{1,64}$/;
const REDDIT_HOSTS = new Set(["www.reddit.com", "old.reddit.com", "reddit.com"]);
/** The cookie domain for a site: all of reddit.com, or a listed instance. */
async function accountDomain(site) {
  if (typeof site !== "string") throw new Error("Invalid site");
  if (REDDIT_HOSTS.has(site)) return "reddit.com";
  await loadStore(); // Knows the instance list.
  if (instances.has(site)) return site;
  throw new Error("Invalid site");
}
const accountName = (name) => {
  if (typeof name !== "string" || !ACCOUNT_NAME.test(name)) throw new Error("Invalid name");
  return name;
};
/** Whether a cookie's domain is `domain` or one of its subdomains. */
const inDomain = (cookieDomain, domain) => {
  const bare = String(cookieDomain).replace(/^\./, "").toLowerCase();
  return bare === domain || bare.endsWith("." + domain);
};
const cookieUrl = (cookie) =>
  `${cookie.secure ? "https" : "http"}://${cookie.domain.replace(/^\./, "")}${cookie.path || "/"}`;
// Every cookie, filtered here: Electron's `get({ domain })` leaves out
// host-only cookies of subdomains (www.reddit.com's).
const siteCookies = async (domain) =>
  (await session.fromPartition(PARTITION).cookies.get({})).filter((cookie) =>
    inDomain(cookie.domain, domain),
  );

// Keyed "<domain>:<name>" (a flat object, so no name can reach a prototype).
const accountsPath = () => join(app.getPath("userData"), "openrelay-accounts.json");
let accounts = null;
let accountsSaving = Promise.resolve();
const loadAccounts = () =>
  (accounts ??= readFile(accountsPath(), "utf8")
    .then((text) => JSON.parse(text))
    .catch(() => ({})));
const saveAccounts = (data) =>
  (accountsSaving = accountsSaving.then(async () => {
    const temp = accountsPath() + ".tmp";
    await writeFile(temp, JSON.stringify(data));
    await rename(temp, accountsPath());
  }));

async function clearSite(domain) {
  const cookies = session.fromPartition(PARTITION).cookies;
  for (const cookie of await siteCookies(domain))
    await cookies.remove(cookieUrl(cookie), cookie.name);
}

ipcMain.handle("openrelay:accounts-save", async (event, site, name) => {
  readerFrame(event);
  const domain = await accountDomain(site);
  const key = `${domain}:${accountName(name)}`;
  const saved = (await siteCookies(domain)).map((cookie) => ({
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain,
    hostOnly: cookie.hostOnly,
    path: cookie.path,
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
    ...(cookie.sameSite ? { sameSite: cookie.sameSite } : {}),
    ...(!cookie.session && cookie.expirationDate !== undefined
      ? { expirationDate: cookie.expirationDate }
      : {}),
  }));
  const data = await loadAccounts();
  data[key] = saved;
  await saveAccounts(data);
});
ipcMain.handle("openrelay:accounts-restore", async (event, site, name) => {
  readerFrame(event);
  const domain = await accountDomain(site);
  const saved = (await loadAccounts())[`${domain}:${accountName(name)}`];
  if (!Array.isArray(saved)) return false;
  await clearSite(domain);
  const cookies = session.fromPartition(PARTITION).cookies;
  const now = Date.now() / 1000;
  for (const cookie of saved) {
    if (!inDomain(cookie.domain, domain)) continue;
    if (cookie.expirationDate !== undefined && cookie.expirationDate <= now) continue;
    try {
      await cookies.set({
        url: cookieUrl(cookie),
        name: cookie.name,
        value: cookie.value,
        // A host-only cookie gets no domain: giving one widens it to subdomains.
        ...(cookie.hostOnly ? {} : { domain: cookie.domain }),
        path: cookie.path || "/",
        secure: cookie.secure,
        httpOnly: cookie.httpOnly,
        ...(cookie.sameSite ? { sameSite: cookie.sameSite } : {}),
        ...(cookie.expirationDate !== undefined
          ? { expirationDate: cookie.expirationDate }
          : {}),
      });
    } catch (error) {
      console.warn(`Couldn't restore cookie ${cookie.name}:`, error?.message);
    }
  }
  await cookies.flushStore();
  return true;
});
ipcMain.handle("openrelay:accounts-clear", async (event, site) => {
  readerFrame(event);
  await clearSite(await accountDomain(site));
  await session.fromPartition(PARTITION).cookies.flushStore();
});
ipcMain.handle("openrelay:accounts-forget", async (event, site, name) => {
  readerFrame(event);
  const key = `${await accountDomain(site)}:${accountName(name)}`;
  const data = await loadAccounts();
  if (!Object.hasOwn(data, key)) return;
  delete data[key];
  await saveAccounts(data);
});
ipcMain.handle("openrelay:accounts-revoke", async (event, site) => {
  readerFrame(event);
  const prefix = (await accountDomain(site)) + ":";
  const data = await loadAccounts();
  for (const key of Object.keys(data)) if (key.startsWith(prefix)) delete data[key];
  await saveAccounts(data);
});

// Images for offline posts, from Reddit's image hosts only (MEDIA_HOSTS in
// src/hosts/types.ts), without cookies, as base64.
const MEDIA_HOSTS = new Set([
  "i.redd.it",
  "preview.redd.it",
  "external-preview.redd.it",
  "a.thumbs.redditmedia.com",
  "b.thumbs.redditmedia.com",
]);
const MEDIA_MAX_BYTES = 10 * 1024 * 1024;
// Cloud sync's sign-in (CloudAuth in src/hosts/types.ts). The reader runs
// the OAuth flows; this opens the sign-in page in the system browser, takes
// the answer on a local port, sends the token requests (without the reader's
// origin, which the services would refuse), and keeps the tokens encrypted.
const CLOUD_PORT = 53682;
const CLOUD_REDIRECT = `http://127.0.0.1:${CLOUD_PORT}/`;
const CLOUD_PROVIDERS = new Set(["google", "microsoft", "dropbox", "github"]);
// The same list as CLOUD_POST_URLS in src/hosts/types.ts.
const CLOUD_POST_URLS = new Set([
  "https://oauth2.googleapis.com/token",
  "https://login.microsoftonline.com/common/oauth2/v2.0/token",
  "https://api.dropboxapi.com/oauth2/token",
  "https://github.com/login/device/code",
  "https://github.com/login/oauth/access_token",
]);
const CLOUD_SIGN_IN_HOSTS = new Set([
  "accounts.google.com",
  "login.microsoftonline.com",
  "www.dropbox.com",
]);
const cloudPath = () => join(app.getPath("userData"), "openrelay-cloud.json");
let cloudSignIn = null;

const cloudProvider = (provider) => {
  if (provider !== "ai" && !CLOUD_PROVIDERS.has(provider)) throw new Error("Not a storage service");
  return provider;
};
const loadCloud = () =>
  readFile(cloudPath(), "utf8")
    .then((text) => JSON.parse(text))
    .catch(() => ({}));
const saveCloud = async (data) => {
  const temp = cloudPath() + ".tmp";
  await writeFile(temp, JSON.stringify(data));
  await rename(temp, cloudPath());
};

ipcMain.handle("openrelay:cloud-redirect", (event) => {
  readerFrame(event);
  return CLOUD_REDIRECT;
});

// Waits for the service to send the browser back to the local port, for up to
// five minutes. Only one sign-in at a time; a new one ends the last.
ipcMain.handle("openrelay:cloud-sign-in", async (event, value, interactive) => {
  readerFrame(event);
  if (!interactive) return null;
  const url = new URL(value);
  if (url.protocol !== "https:" || !CLOUD_SIGN_IN_HOSTS.has(url.hostname))
    throw new Error("Not a sign-in page");
  cloudSignIn?.();
  return new Promise((resolveSignIn, reject) => {
    let done = false;
    const server = createServer((request, response) => {
      const back = new URL(request.url ?? "/", CLOUD_REDIRECT);
      if (back.pathname !== "/" || (!back.searchParams.has("code") && !back.searchParams.has("error"))) {
        response.writeHead(404).end();
        return;
      }
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(
        "<!doctype html><meta charset=utf-8><title>OpenRelay</title>" +
          "<p style=\"font:16px system-ui;margin:40px\">Signed in. You can close this tab and go back to OpenRelay.</p>",
      );
      finish(back.href);
    });
    const timer = setTimeout(() => finish(null), 5 * 60_000);
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      server.close();
      cloudSignIn = null;
      resolveSignIn(result);
    };
    cloudSignIn = () => finish(null);
    server.once("error", (error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      cloudSignIn = null;
      reject(error);
    });
    server.listen(CLOUD_PORT, "127.0.0.1", () => void shell.openExternal(url.href));
  });
});

ipcMain.handle("openrelay:cloud-post", async (event, url, form) => {
  readerFrame(event);
  if (!CLOUD_POST_URLS.has(url)) throw new Error("Not a sign-in address");
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(form ?? {}))
    if (typeof value === "string") body.set(key, value);
  const response = await net.fetch(url, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
    credentials: "omit",
  });
  return { status: response.status, body: await response.text() };
});

// Only a dated Reddit thread replay, without Electron cookies or redirects.
ipcMain.handle("openrelay:wayback", async (event, value) => {
  readerFrame(event);
  if (typeof value !== "string" ||
      !/^https:\/\/web\.archive\.org\/web\/\d{14}\/https?:\/\/(?:(?:www|old)\.)?reddit\.com\/(?:r\/\w+\/)?comments\/[a-z0-9]+(?:\/[\w-]+)?\/?$/i.test(value))
    throw new Error("Invalid Wayback replay");
  const response = await fetch(value, { redirect: "error", signal: AbortSignal.timeout(20000) });
  if (!response.ok || !response.headers.get("content-type")?.startsWith("text/html"))
    throw new Error("Wayback replay unavailable");
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 8 * 1024 * 1024) throw new Error("Replay too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
});

// Only JSON model requests from the reader. Node fetch has no Electron session cookies.
ipcMain.handle("openrelay:ai-post", async (event, value, key, body) => {
  readerFrame(event);
  const url = new URL(value);
  const local = url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
  const valid = body === null ? /\/(models|api\/tags)$/.test(url.pathname) :
    typeof body === "string" && body.length <= 512_000 &&
    /\/(chat\/completions|api\/chat|v1\/messages|v1\/responses)$/.test(url.pathname);
  if ((!local && url.protocol !== "https:") || url.username || url.password ||
      url.search || url.hash || typeof key !== "string" || !valid)
    throw new Error("Invalid AI request");
  const headers = { "Content-Type": "application/json" };
  if (url.href === "https://api.anthropic.com/v1/messages" || url.href === "https://api.anthropic.com/v1/models") {
    headers["x-api-key"] = key;
    headers["anthropic-version"] = "2023-06-01";
  } else if (key) headers.Authorization = "Bearer " + key;
  const response = await fetch(url, {
    method: body === null ? "GET" : "POST", headers, body, redirect: "error",
    signal: AbortSignal.timeout(body === null ? 15_000 : 120_000),
  });
  return { status: response.status, body: response.ok ? await response.text() : "" };
});

// Encrypted with the system's keychain when it has one.
ipcMain.handle("openrelay:cloud-secret-get", async (event, provider) => {
  readerFrame(event);
  const saved = (await loadCloud())[cloudProvider(provider)];
  if (typeof saved !== "string") return null;
  try {
    return saved.startsWith("enc:")
      ? safeStorage.decryptString(Buffer.from(saved.slice(4), "base64"))
      : saved.slice(saved.indexOf(":") + 1);
  } catch {
    return null;
  }
});
ipcMain.handle("openrelay:cloud-secret-set", async (event, provider, value) => {
  readerFrame(event);
  if (typeof value !== "string" || value.length > 64 * 1024) throw new Error("Invalid value");
  const data = await loadCloud();
  data[cloudProvider(provider)] = safeStorage.isEncryptionAvailable()
    ? "enc:" + safeStorage.encryptString(value).toString("base64")
    : "raw:" + value;
  await saveCloud(data);
});
ipcMain.handle("openrelay:cloud-secret-remove", async (event, provider) => {
  readerFrame(event);
  const data = await loadCloud();
  delete data[cloudProvider(provider)];
  await saveCloud(data);
});

// Cloud sync through a synced folder (SyncFolder in src/hosts/types.ts): the
// viewer picks a folder their own sync app keeps in sync, and only
// OpenRelay list and media files are accessible. Its path is kept beside the tokens.
const SYNC_FILE = "openrelay-sync.json";
const SYNC_FILE_MAX = 1024 * 1024;
const syncHash = (text) => createHash("sha256").update(text).digest("hex");

async function syncFolder() {
  const folder = (await loadCloud())["folder:path"];
  if (typeof folder !== "string") throw new Error("folder-missing");
  const info = await stat(folder).catch(() => null);
  if (!info?.isDirectory()) throw new Error("folder-missing");
  return folder;
}
function syncFilename(media) {
  if (media === undefined) return SYNC_FILE;
  if (typeof media !== "string" || !/^(?:index|[a-f0-9]{64}-[0-9]{1,2})$/.test(media))
    throw new Error("Invalid media key");
  return "openrelay-media-" + media + ".json";
}
async function readSyncFile(folder, filename) {
  try {
    const text = await readFile(join(folder, filename), "utf8");
    if (text.length > SYNC_FILE_MAX) throw new Error("The sync file is too large");
    return { text, version: syncHash(text) };
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

ipcMain.handle("openrelay:folder-pick", async (event) => {
  readerFrame(event);
  const window = BrowserWindow.fromWebContents(event.sender);
  const options = {
    title: "Choose a folder your sync app keeps in sync",
    properties: ["openDirectory", "createDirectory"],
  };
  const { canceled, filePaths } = window
    ? await dialog.showOpenDialog(window, options)
    : await dialog.showOpenDialog(options);
  if (canceled || !filePaths[0]) return null;
  const data = await loadCloud();
  data["folder:path"] = filePaths[0];
  await saveCloud(data);
  return { name: basename(filePaths[0]) || filePaths[0] };
});
ipcMain.handle("openrelay:folder-read", async (event, media) => {
  readerFrame(event);
  return readSyncFile(await syncFolder(), syncFilename(media));
});
ipcMain.handle("openrelay:folder-write", async (event, text, ifVersion, media) => {
  readerFrame(event);
  if (typeof text !== "string" || text.length > SYNC_FILE_MAX) throw new Error("Invalid file");
  const folder = await syncFolder();
  const filename = syncFilename(media);
  const current = await readSyncFile(folder, filename);
  if ((current?.version ?? null) !== (ifVersion ?? null)) return "conflict";
  const temp = join(folder, `.${filename}.tmp`);
  await writeFile(temp, text);
  await rename(temp, join(folder, filename));
  return "ok";
});
ipcMain.handle("openrelay:folder-remove", async (event, media) => {
  readerFrame(event);
  await rm(join(await syncFolder(), syncFilename(media)), { force: true });
});
ipcMain.handle("openrelay:folder-forget", async (event) => {
  readerFrame(event);
  const data = await loadCloud();
  delete data["folder:path"];
  await saveCloud(data);
});

ipcMain.handle("openrelay:media-fetch", async (event, value) => {
  readerFrame(event);
  const url = new URL(String(value));
  if (url.protocol !== "https:" || !MEDIA_HOSTS.has(url.hostname))
    throw new Error("Not a Reddit image");
  const response = await session
    .fromPartition(PARTITION)
    .fetch(url.href, { credentials: "omit", redirect: "error" });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  if (Number(response.headers.get("content-length")) > MEDIA_MAX_BYTES)
    throw new Error("Too large");
  const data = Buffer.from(await response.arrayBuffer());
  if (data.length > MEDIA_MAX_BYTES) throw new Error("Too large");
  const type = response.headers.get("content-type")?.split(";")[0]?.trim() ?? "";
  return { type, data: data.toString("base64") };
});

// Downloads: remote files through Chromium's download manager, bytes the
// reader built (a video with sound) through a save dialog.
const downloadNames = new Map();
ipcMain.handle("openrelay:save-url", (event, file) => {
  readerFrame(event);
  const url = new URL(String(file?.url));
  if (url.protocol !== "https:") throw new Error("Invalid download");
  if (typeof file.filename === "string")
    downloadNames.set(url.href, basename(file.filename));
  event.sender.downloadURL(url.href);
});
ipcMain.handle("openrelay:save-data", async (event, file) => {
  readerFrame(event);
  if (!(file?.data instanceof Uint8Array) || typeof file.filename !== "string")
    throw new Error("Invalid download");
  const window = BrowserWindow.fromWebContents(event.sender);
  const options = {
    defaultPath: join(app.getPath("downloads"), basename(file.filename)),
  };
  const { canceled, filePath } = window
    ? await dialog.showSaveDialog(window, options)
    : await dialog.showSaveDialog(options);
  if (!canceled && filePath) await writeFile(filePath, file.data);
});

// The content script, for the preload to run in the top frame of Reddit or
// an added Lemmy instance; `null` for any other page.
let pageScript = null;
ipcMain.handle("openrelay:page-script", async (event) => {
  const frame = event.senderFrame;
  if (!frame || frame.parent) throw new Error("Not allowed");
  await loadStore();
  if (!REDDIT_ORIGINS.has(frame.origin) && !isInstance(frame.origin + "/")) return null;
  return (pageScript ??= readFile(join(files, "content.js"), "utf8"));
});

function setUpSession() {
  const ses = session.fromPartition(PARTITION);
  ses.protocol.handle("openrelay", async (request) => {
    const url = new URL(request.url);
    const path = resolve(files, "." + decodeURIComponent(url.pathname));
    if (url.host !== "reader" || !path.startsWith(files + sep))
      return new Response("Not found", { status: 404 });
    const response = await net.fetch(pathToFileURL(path).href);
    // The extension's default CSP for its own pages.
    const headers = new Headers(response.headers);
    headers.set("Content-Security-Policy", "script-src 'self'; object-src 'self'");
    return new Response(response.body, { status: response.status, headers });
  });
  // The reader's iframe asks for clipboard-write and fullscreen; nothing else.
  const allowed = new Set(["clipboard-sanitized-write", "fullscreen"]);
  ses.setPermissionRequestHandler((_contents, permission, callback) =>
    callback(allowed.has(permission)),
  );
  ses.setPermissionCheckHandler((_contents, permission) => allowed.has(permission));
  ses.on("will-download", (_event, item) => {
    const name = downloadNames.get(item.getURL());
    downloadNames.delete(item.getURL());
    item.setSaveDialogOptions({
      defaultPath: join(app.getPath("downloads"), name || item.getFilename()),
    });
  });
}

function setUpLinksSession() {
  const ses = session.fromPartition(LINKS_PARTITION);
  // Other sites get fullscreen (videos) and copying, and nothing else.
  const allowed = new Set(["clipboard-sanitized-write", "fullscreen"]);
  ses.setPermissionRequestHandler((_contents, permission, callback) =>
    callback(allowed.has(permission)),
  );
  ses.setPermissionCheckHandler((_contents, permission) => allowed.has(permission));
}

function createWindow(url = "https://www.reddit.com/") {
  const window = new BrowserWindow({
    width: 1280,
    height: 900,
    title: "OpenRelay",
    icon: join(import.meta.dirname, "../resources/icon.png"),
    webPreferences: {
      partition: PARTITION,
      preload: join(import.meta.dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // The preload also runs in the reader's iframe, to expose its host.
      nodeIntegrationInSubFrames: true,
    },
  });
  // Reddit didn't load (offline): show the posts saved for offline reading.
  // ERR_ABORTED is a navigation another one replaced.
  window.webContents.on("did-fail-load", (_event, code, _text, failed, isMainFrame) => {
    if (isMainFrame && code !== -3 && isSite(failed)) void window.loadURL(OFFLINE_URL);
  });
  window.once("closed", () => closeLink(window));
  void window.loadURL(url);
  return window;
}

// The link viewer: another site's page over the window's reader, as Relay
// opens links in a Custom Tab, with a bar (link-bar.html) to go back, open
// the page in the system browser or close it. The page gets its own session,
// no preload and no app IPC; the bar talks to this process only through
// `openrelay:link-bar`.
const BAR_HEIGHT = 44;
/** The open viewer of each window. */
const linkViewers = new WeakMap();
/** Every link viewer's web contents (page and bar), which the app's own rules skip. */
const linkContents = new WeakSet();

function closeLink(window) {
  const viewer = linkViewers.get(window);
  if (!viewer) return;
  linkViewers.delete(window);
  if (!window.isDestroyed()) {
    window.off("resize", viewer.layout);
    window.off("app-command", viewer.onCommand);
    window.contentView.removeChildView(viewer.page);
    window.contentView.removeChildView(viewer.bar);
    window.webContents.focus();
  }
  viewer.page.webContents.close();
  viewer.bar.webContents.close();
}

function openLink(window, url) {
  if (!window || window.isDestroyed()) return openExternal(url);
  const open = linkViewers.get(window);
  if (open) {
    void open.page.webContents.loadURL(url);
    return;
  }
  const isolated = { sandbox: true, contextIsolation: true, nodeIntegration: false };
  const bar = new WebContentsView({
    webPreferences: { ...isolated, preload: join(import.meta.dirname, "link-bar.cjs") },
  });
  const page = new WebContentsView({
    webPreferences: { ...isolated, partition: LINKS_PARTITION },
  });
  linkContents.add(bar.webContents);
  linkContents.add(page.webContents);
  const pageContents = page.webContents;
  let fullScreen = false;
  const layout = () => {
    const { width, height } = window.getContentBounds();
    const top = fullScreen ? 0 : BAR_HEIGHT;
    bar.setVisible(!fullScreen);
    bar.setBounds({ x: 0, y: 0, width, height: BAR_HEIGHT });
    page.setBounds({ x: 0, y: top, width, height: Math.max(0, height - top) });
  };
  const back = () => {
    if (pageContents.navigationHistory.canGoBack()) pageContents.navigationHistory.goBack();
    else closeLink(window);
  };
  // The mouse's back button (Windows).
  const onCommand = (event, command) => {
    if (command !== "browser-backward") return;
    event.preventDefault();
    back();
  };
  linkViewers.set(window, { bar, page, layout, onCommand, back });

  const sendState = () => {
    if (bar.webContents.isDestroyed() || pageContents.isDestroyed()) return;
    bar.webContents.send("openrelay:link-state", {
      title: pageContents.getTitle(),
      url: pageContents.getURL(),
      canGoForward: pageContents.navigationHistory.canGoForward(),
      loading: pageContents.isLoading(),
    });
  };
  for (const name of [
    "did-start-loading",
    "did-stop-loading",
    "did-navigate",
    "did-navigate-in-page",
    "page-title-updated",
  ])
    pageContents.on(name, sendState);
  bar.webContents.on("did-finish-load", sendState);
  pageContents.on("enter-html-full-screen", () => {
    fullScreen = true;
    layout();
  });
  pageContents.on("leave-html-full-screen", () => {
    fullScreen = false;
    layout();
  });
  // Its links stay in it; Reddit's and the instances' go to an app window.
  pageContents.setWindowOpenHandler(({ url }) => {
    if (isSite(url)) createWindow(url);
    else if (isWeb(url)) void pageContents.loadURL(url);
    return { action: "deny" };
  });
  pageContents.on("will-navigate", (event) => {
    if (isWeb(event.url) && !isSite(event.url)) return;
    event.preventDefault();
    if (isSite(event.url)) createWindow(event.url);
  });
  pageContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") return;
    const escape = input.key === "Escape" && !fullScreen;
    const altBack = input.alt && input.key === "ArrowLeft";
    if (!escape && !altBack) return;
    event.preventDefault();
    if (escape) closeLink(window);
    else back();
  });

  window.contentView.addChildView(bar);
  window.contentView.addChildView(page);
  layout();
  window.on("resize", layout);
  window.on("app-command", onCommand);
  void bar.webContents.loadFile(join(import.meta.dirname, "link-bar.html"), {
    query: { theme: linkPrefs.theme },
  });
  void pageContents.loadURL(url);
  pageContents.focus();
}

ipcMain.on("openrelay:link-bar", (event, action) => {
  const window = BrowserWindow.fromWebContents(event.sender);
  const viewer = window && linkViewers.get(window);
  if (!viewer || viewer.bar.webContents !== event.sender) return;
  const page = viewer.page.webContents;
  if (action === "back") viewer.back();
  else if (action === "forward") page.navigationHistory.goForward();
  else if (action === "reload") page.reload();
  else if (action === "stop") page.stop();
  else if (action === "close") closeLink(window);
  else if (action === "external") {
    openExternal(page.getURL());
    closeLink(window);
  }
});

/** Another site's link from the app: in the link viewer, or the system browser. */
function openOther(contents, url) {
  if (linkPrefs.inApp && isWeb(url))
    openLink(BrowserWindow.fromWebContents(contents) ?? BrowserWindow.getFocusedWindow(), url);
  else openExternal(url);
}

app.on("web-contents-created", (_event, contents) => {
  if (isSearchView(contents)) return;
  // Reddit and instance links (sign-in included) open in another app window,
  // which shares the session; anything else opens in the link viewer, or the
  // system browser when the reader's setting says so. The link viewer sets
  // its own rules.
  contents.setWindowOpenHandler(({ url }) => {
    if (isSite(url)) createWindow(url);
    else openOther(contents, url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (event) => {
    if (linkContents.has(contents) || isSite(event.url)) return;
    event.preventDefault();
    openOther(contents, event.url);
  });
  contents.on("will-attach-webview", (event) => event.preventDefault());
});

function toggleReader(window) {
  const target =
    window ?? BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  target?.webContents.mainFrame.send("openrelay:toggle");
}

function setUpMenu() {
  const mac = process.platform === "darwin";
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(mac ? [{ role: "appMenu" }] : []),
      { label: "File", submenu: [mac ? { role: "close" } : { role: "quit" }] },
      { role: "editMenu" },
      {
        label: "View",
        submenu: [
          {
            id: "toggle-reader",
            label: "Toggle OpenRelay / Original Site",
            accelerator: "CmdOrCtrl+Shift+R",
            click: (_item, window) => toggleReader(window),
          },
          {
            id: "offline-posts",
            label: "Saved for Offline",
            click: (_item, window) =>
              void (window ?? BrowserWindow.getAllWindows()[0] ?? createWindow())
                .loadURL(OFFLINE_URL),
          },
          { type: "separator" },
          { role: "reload" },
          { role: "toggleDevTools" },
          { type: "separator" },
          { role: "resetZoom" },
          { role: "zoomIn" },
          { role: "zoomOut" },
          { type: "separator" },
          { role: "togglefullscreen" },
        ],
      },
      { role: "windowMenu" },
    ]),
  );
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => {
    const window = BrowserWindow.getAllWindows()[0];
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.whenReady().then(async () => {
    installWebSearch(readerFrame, files);
    // Know the added instances before the first page loads.
    await loadStore();
    setUpSession();
    setUpLinksSession();
    setUpMenu();
    createWindow();
    app.on("activate", () => {
      if (!BrowserWindow.getAllWindows().length) createWindow();
    });
  });
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}

import { BrowserWindow, ipcMain, session } from "electron";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const origin = "https://html.duckduckgo.com";
let searchSession;
export const isSearchView = contents => contents.session === searchSession;

async function search(parent, query, signal, files) {
  if (typeof query !== "string" || !query.trim() || query.length > 180 || /[:/\\@!！\p{Cc}]/u.test(query))
    throw new Error("Invalid web search");
  const script = await readFile(join(files, "assets/search.js"), "utf8");
  signal.throwIfAborted();
  const url = new URL("/html/", origin);
  url.searchParams.set("q", query);
  const window = new BrowserWindow({
    parent, show: false, width: 640, height: 720, autoHideMenuBar: true,
    title: "DuckDuckGo verification · Close to skip",
    webPreferences: { session: searchSession, contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  const page = window.webContents;
  page.setWindowOpenHandler(() => ({ action: "deny" }));
  window.on("page-title-updated", event => event.preventDefault());
  const restrict = event => {
    if (new URL(event.url).origin !== origin) event.preventDefault();
  };
  page.on("will-navigate", restrict);
  page.on("will-redirect", restrict);
  const { promise, resolve, reject } = Promise.withResolvers();
  const fail = () => reject(new Error("Web search unavailable"));
  let timer = setTimeout(fail, 15000);
  window.once("closed", fail);
  signal.addEventListener("abort", fail, { once: true });
  page.on("did-finish-load", async () => {
    try {
      if (page.getURL() !== url.href) return fail();
      const rows = await page.executeJavaScriptInIsolatedWorld(1002, [
        { code: script + "\nOpenRelaySearch(" + JSON.stringify(query) + ")" },
      ]);
      if (rows === "challenge" && !window.isVisible()) {
        clearTimeout(timer);
        timer = setTimeout(fail, 90000);
        window.show();
      } else if (Array.isArray(rows)) resolve(rows);
      else fail();
    } catch { fail(); }
  });
  try {
    void page.loadURL(url.href).catch(fail);
    return await promise;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", fail);
    if (!window.isDestroyed()) window.destroy();
  }
}

async function article(value, signal) {
  const response = await fetch(value, {
    credentials: "omit", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
  });
  if (!response.ok || !/^text\/html\b/i.test(response.headers.get("content-type") ?? "")) {
    await response.body?.cancel();
    throw new Error("Expected HTML");
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    chunks.push(chunk.subarray(0, 1_000_000 - size));
    size += chunk.length;
    if (size >= 1_000_000) break;
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function installWebSearch(readerFrame, files) {
  // Nonpersistent partition with no Reddit session, link viewer or reader preload.
  searchSession = session.fromPartition("openrelay-search");
  searchSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  searchSession.setPermissionCheckHandler(() => false);
  searchSession.on("will-download", event => event.preventDefault());
  const states = new WeakMap();
  ipcMain.handle("openrelay:web", async (event, method, id, value) => {
    readerFrame(event);
    const owner = event.sender;
    if (!states.has(owner)) {
      const pending = new Map();
      const urls = new Set();
      const clear = () => {
        for (const controller of pending.values()) controller.abort();
        urls.clear();
      };
      owner.once("destroyed", clear);
      owner.on("did-start-navigation", (_event, details) => {
        if (details.isMainFrame && !details.isSameDocument) clear();
      });
      states.set(owner, { pending, urls });
    }
    const { pending, urls } = states.get(owner);
    if (method === "cancel") return pending.get(id)?.abort();
    if (typeof id !== "string" || pending.has(id)) throw new Error("Invalid request");
    const controller = new AbortController();
    pending.set(id, controller);
    try {
      if (method === "search") {
        const rows = await search(BrowserWindow.fromWebContents(owner), value, controller.signal, files);
        controller.signal.throwIfAborted();
        for (const row of rows) {
          urls.add(row.url);
          if (urls.size > 100) urls.delete(urls.values().next().value);
        }
        return rows;
      }
      if (method !== "read" || !urls.has(value)) throw new Error("Unknown search result");
      return await article(value, controller.signal);
    } finally { pending.delete(id); }
  });
}

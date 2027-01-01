// Runs in every frame of an app window (sandboxed, context-isolated). The top
// frame of Reddit or an added Lemmy instance gets the content script in its
// own isolated world, as an extension's content script does; the reader
// frame gets its host. No other frame gets anything.
const { contextBridge, ipcRenderer, webFrame } = require("electron");

const READER_ORIGIN = "openrelay://reader";
// Electron's preload world is 999; this one holds only content.js.
const CONTENT_WORLD = 1001;

if (location.origin === READER_ORIGIN) {
  const requests = new Set();
  const web = async (method, id, value) => {
    requests.add(id);
    try { return await ipcRenderer.invoke("openrelay:web", method, id, value); }
    finally { requests.delete(id); }
  };
  const cancel = id => ipcRenderer.invoke("openrelay:web", "cancel", id);
  window.addEventListener("pagehide", () => { for (const id of requests) void cancel(id); });
  contextBridge.exposeInMainWorld("openRelayReaderHost", {
    name: "electron",
    nativeWeb: {
      search: (id, query) => web("search", id, query),
      read: (id, url) => web("read", id, url),
      cancel,
    },
    fetchWayback: (url) => ipcRenderer.invoke("openrelay:wayback", url),
    postAI: (url, key, body) => ipcRenderer.invoke("openrelay:ai-post", url, key, body),
    // Other sites' links open in the main process's link viewer, unless the
    // reader's `linksInApp` pref is off.
    inAppLinks: true,
    storage: {
      getAll: () => ipcRenderer.invoke("openrelay:storage-get-all"),
      set: (items) => ipcRenderer.invoke("openrelay:storage-set", items),
      remove: (keys) => ipcRenderer.invoke("openrelay:storage-remove", keys),
      onChanged: (listener) => {
        ipcRenderer.on("openrelay:storage-changed", (_event, changes) =>
          listener(changes),
        );
      },
    },
    offline: {
      get: (key) => ipcRenderer.invoke("openrelay:offline-get", key),
      set: (key, value) => ipcRenderer.invoke("openrelay:offline-set", key, value),
      remove: (keys) => ipcRenderer.invoke("openrelay:offline-remove", keys),
    },
    media: async () => ({
      fetch: (url) => ipcRenderer.invoke("openrelay:media-fetch", url),
    }),
    // Lemmy instances: the main process reads the reader's list of them,
    // and adding one in the app is the consent.
    instances: {
      allow: async () => "granted",
      forget: async () => {},
      sync: async () => {},
    },
    // Switching accounts: the main process keeps each account's cookies and
    // swaps them in the app's session. The app owns its cookies, so there's
    // no permission to ask for.
    accounts: {
      allow: async () => "granted",
      save: (site, name) => ipcRenderer.invoke("openrelay:accounts-save", site, name),
      restore: (site, name) =>
        ipcRenderer.invoke("openrelay:accounts-restore", site, name),
      clear: (site) => ipcRenderer.invoke("openrelay:accounts-clear", site),
      forget: (site, name) => ipcRenderer.invoke("openrelay:accounts-forget", site, name),
      revoke: (site) => ipcRenderer.invoke("openrelay:accounts-revoke", site),
    },
    // Cloud sync through a folder the viewer's own sync app keeps in sync.
    syncFolder: {
      pick: () => ipcRenderer.invoke("openrelay:folder-pick"),
      read: (media) => ipcRenderer.invoke("openrelay:folder-read", media),
      write: (text, ifVersion, media) => ipcRenderer.invoke("openrelay:folder-write", text, ifVersion, media),
      remove: (media) => ipcRenderer.invoke("openrelay:folder-remove", media),
      forget: () => ipcRenderer.invoke("openrelay:folder-forget"),
    },
    // Cloud sync's sign-in: the system browser and a local port (main.js).
    cloud: {
      kind: "loopback",
      allow: async () => "granted",
      redirectUri: () => ipcRenderer.invoke("openrelay:cloud-redirect"),
      signIn: (url, interactive) => ipcRenderer.invoke("openrelay:cloud-sign-in", url, interactive),
      post: (url, form) => ipcRenderer.invoke("openrelay:cloud-post", url, form),
      secrets: {
        get: (provider) => ipcRenderer.invoke("openrelay:cloud-secret-get", provider),
        set: (provider, value) => ipcRenderer.invoke("openrelay:cloud-secret-set", provider, value),
        remove: (provider) => ipcRenderer.invoke("openrelay:cloud-secret-remove", provider),
      },
    },
    downloads: async () => ({
      save: (file) =>
        "url" in file
          ? ipcRenderer.invoke("openrelay:save-url", {
              url: file.url,
              filename: file.filename,
            })
          : ipcRenderer.invoke("openrelay:save-data", {
              data: file.data,
              filename: file.filename,
              type: file.type,
            }),
    }),
  });
} else if (location.protocol === "https:" && window === window.top) {
  const pageHost = `globalThis.openRelayPageHost = {
    readerUrl: (hash) => ${JSON.stringify(READER_ORIGIN + "/reader.html#")} + hash,
    onToggle: (listener) => { globalThis.openRelayToggle = listener; },
  };`;
  // With a CSP of its own, the world is exempt from Reddit's, as Chrome
  // exempts extensions: the reader's frame and its styles aren't blocked.
  // Its origin stays the page's, so its requests are same-origin with Reddit.
  webFrame.setIsolatedWorldInfo(CONTENT_WORLD, {
    name: "OpenRelay",
    securityOrigin: location.origin,
    csp: "script-src 'self'; object-src 'none'",
  });
  // The main process hands the script only to Reddit and added instances.
  const run = async () => {
    const script = await ipcRenderer.invoke("openrelay:page-script");
    if (!script) return;
    await webFrame.executeJavaScriptInIsolatedWorld(CONTENT_WORLD, [
      { code: pageHost + "\n" + script },
    ]);
  };
  // The extension runs content.js at document_idle.
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", () => void run(), { once: true });
  else void run();
  ipcRenderer.on("openrelay:toggle", () => {
    void webFrame.executeJavaScriptInIsolatedWorld(CONTENT_WORLD, [
      { code: "globalThis.openRelayToggle?.()" },
    ]);
  });
}

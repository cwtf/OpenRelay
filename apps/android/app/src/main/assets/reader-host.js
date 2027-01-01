// openRelayReaderHost for the reader's WebView: storage and downloads as a
// promise-based RPC, and the channel to the Reddit page, both over
// `openRelayNative`, which the app gives only to this origin.
(() => {
  if (
    location.origin !== "https://appassets.androidplatform.net" ||
    window.top !== window
  )
    return;
  const port = globalThis.openRelayNative;
  if (!port) return;
  const send = (message) => port.postMessage(JSON.stringify(message));
  let nextId = 0;
  const pending = new Map();
  const pageListeners = [];
  let backListener = null;
  port.addEventListener("message", (event) => {
    const data = JSON.parse(event.data);
    // The app forwards the page's messages by this prefix alone, so the kind
    // comes from the prefix too, not from a key the page could repeat.
    if (event.data.startsWith('{"kind":"post",')) {
      for (const listener of pageListeners) listener(data.message);
      return;
    }
    if (data.kind === "back") {
      let handled = false;
      try {
        handled = Boolean(backListener?.());
      } catch {
        // The app goes back itself.
      }
      send({ kind: "back", handled });
      return;
    }
    const task = data.kind === "rpc" && pending.get(data.id);
    if (!task) return;
    pending.delete(data.id);
    if (data.error) task.reject(new Error(data.error));
    else task.resolve(data.value);
  });
  const call = (method, args) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      send({ kind: "rpc", id, method, args });
    });
  // A video the reader built goes over in base64 pieces of this many bytes,
  // each answered before the next, not as one message of tens of MB.
  const CHUNK = 1024 * 1024;
  const base64 = (bytes) => {
    let text = "";
    for (let i = 0; i < bytes.length; i += 0x8000)
      text += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(text);
  };
  const save = async (file) => {
    if (!file.data) {
      await call("downloads.url", { url: file.url, filename: file.filename });
      return;
    }
    const id = await call("downloads.begin", { filename: file.filename, type: file.type });
    try {
      for (let i = 0; i < file.data.length; i += CHUNK)
        await call("downloads.chunk", { id, data: base64(file.data.subarray(i, i + CHUNK)) });
    } catch (error) {
      await call("downloads.abort", { id }).catch(() => {});
      throw error;
    }
    await call("downloads.end", { id });
  };
  globalThis.openRelayReaderHost = Object.freeze({
    name: "android",
    nativeWeb: Object.freeze({
      search: (id, query) => call("web.search", { id, query }),
      read: (id, url) => call("web.read", { id, url }),
      cancel: id => call("web.cancel", { id }),
    }),
    fetchWayback: (url) => call("wayback.fetch", url),
    postAI: (url, key, body) => call("cloud.ai", { url, key, body }),
    // Other sites' links open in a Custom Tab unless the reader's
    // `linksInApp` pref is off; the app reads it from storage.
    inAppLinks: true,
    storage: Object.freeze({
      getAll: () => call("storage.getAll"),
      set: (items) => call("storage.set", items).then(() => undefined),
      remove: (keys) => call("storage.remove", keys).then(() => undefined),
    }),
    offline: Object.freeze({
      get: (key) => call("offline.get", { key }).then((value) => value ?? undefined),
      set: (key, value) => call("offline.set", { key, value }).then(() => undefined),
      remove: (keys) => call("offline.remove", keys).then(() => undefined),
    }),
    media: async () =>
      Object.freeze({ fetch: (url) => call("media.fetch", url) }),
    downloads: async () => Object.freeze({ save }),
    // Lemmy instances: the app reads the reader's list of them, and adding
    // one in the app is the consent.
    instances: Object.freeze({
      allow: async () => "granted",
      forget: async () => {},
      sync: async () => {},
    }),
    // Accounts: the app saves and restores the site's cookies itself, and
    // owns them, so there's nothing to ask for. Only names cross over.
    accounts: Object.freeze({
      allow: async () => "granted",
      save: (site, name) => call("accounts.save", { site, name }).then(() => undefined),
      restore: (site, name) => call("accounts.restore", { site, name }).then(Boolean),
      clear: (site) => call("accounts.clear", { site }).then(() => undefined),
      forget: (site, name) => call("accounts.forget", { site, name }).then(() => undefined),
      revoke: (site) => call("accounts.revoke", { site }).then(() => undefined),
    }),
    // Inbox notifications: the app checks the inboxes itself in the background.
    notifications: Object.freeze({
      enabled: () => call("notifications.enabled").then(Boolean),
      enable: () => call("notifications.enable"),
      disable: () => call("notifications.disable").then(() => undefined),
    }),
    // Cloud sync through a folder picked with Android's picker, which the
    // viewer's own sync app (Dropbox, OneDrive, Syncthing…) keeps in sync.
    syncFolder: Object.freeze({
      pick: () => call("folder.pick"),
      read: (media) => call("folder.read", { media }),
      write: (text, ifVersion, media) => call("folder.write", { text, ifVersion, media }),
      remove: (media) => call("folder.remove", { media }).then(() => undefined),
      forget: () => call("folder.forget").then(() => undefined),
    }),
    // Cloud sync's sign-in: a Custom Tab, back at the app's own address. The
    // app sends the token requests and keeps the tokens.
    cloud: Object.freeze({
      kind: "app",
      allow: async () => "granted",
      redirectUri: () => call("cloud.redirect"),
      signIn: (url, interactive) => call("cloud.signIn", { url, interactive }),
      post: (url, form) => call("cloud.post", { url, form }),
      secrets: Object.freeze({
        get: (provider) => call("cloud.secret.get", { provider }),
        set: (provider, value) =>
          call("cloud.secret.set", { provider, value }).then(() => undefined),
        remove: (provider) => call("cloud.secret.remove", { provider }).then(() => undefined),
      }),
    }),
    onBack: (listener) => {
      backListener = listener;
    },
    // The offline reader can't load Reddit in its own WebView: the app does.
    leaveOffline: () => send({ kind: "online" }),
    channel: Object.freeze({
      post: (message) => send({ kind: "post", message }),
      onMessage: (listener) => void pageListeners.push(listener),
    }),
  });
  send({ kind: "hello" });
})();

import { extract, webKeywords, SEARCH_ORIGIN, searchResults, type WebResult } from "../shared/webSearch.ts";

function loaded(tabId: number, signal: AbortSignal, nextNavigation = false) {
  return new Promise<void>((resolve, reject) => {
    const updated = (id: number, change: { status?: string }) => {
      if (id === tabId && change.status === "complete") finish(true);
    };
    const removed = (id: number) => { if (id === tabId) finish(false); };
    const abort = () => finish(false);
    function finish(ok: boolean) {
      chrome.tabs.onUpdated.removeListener(updated);
      chrome.tabs.onRemoved.removeListener(removed);
      signal.removeEventListener("abort", abort);
      if (ok) resolve();
      else reject(new Error("Search tab unavailable"));
    }
    chrome.tabs.onUpdated.addListener(updated);
    chrome.tabs.onRemoved.addListener(removed);
    signal.addEventListener("abort", abort, { once: true });
    // A cached result may have finished loading before the listeners were installed.
    if (!nextNavigation) void chrome.tabs.get(tabId).then(tab => {
      if (tab.url && !tab.pendingUrl) updated(tabId, tab);
    }, abort);
  });
}

// One port per search. Closing the reader, Stop and the research deadline all
// disconnect it, so cleanup does not depend on the reader frame staying alive.
export function connectSearch(port: SearchPort) {
  if (port.name !== "openrelay:web-search") return;
  const sender = port.sender;
  if (sender?.id !== chrome.runtime.id || sender.tab?.id === undefined ||
      sender.url?.split(/[?#]/)[0] !== chrome.runtime.getURL("reader.html")) return port.disconnect();
  const cancel = new AbortController();
  port.onDisconnect.addListener(() => cancel.abort());
  let started = false;
  port.onMessage.addListener(async input => {
    if (started) return;
    started = true;
    const query = webKeywords(input);
    const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(15000)]);
    let tabId: number | undefined;
    let results: WebResult[] | null = null;
    const url = new URL("/html/", SEARCH_ORIGIN);
    try {
      if (!query || !(await chrome.permissions.contains({ origins: [SEARCH_ORIGIN + "/*"] }))) return;
      signal.throwIfAborted();
      url.searchParams.set("q", query);
      tabId = (await chrome.tabs.create({ url: url.href, active: false, windowId: sender.tab?.windowId })).id;
      if (tabId === undefined) return;
      signal.throwIfAborted();
      await loaded(tabId, signal);
      signal.throwIfAborted();
      const options = { target: { tabId }, func: extract, args: [query] as [string] };
      let [page] = await chrome.scripting.executeScript(options);
      if (page?.result === "challenge") {
        // Only the user can complete the check. Wait for a new results document.
        cancel.signal.throwIfAborted();
        port.postMessage("challenge");
        // An idle MV3 worker can otherwise stop after 30s and orphan the tab.
        const heartbeat = setInterval(() => port.postMessage("waiting"), 20000);
        try {
          await loaded(tabId, AbortSignal.any([cancel.signal, AbortSignal.timeout(90000)]), true);
        } finally { clearInterval(heartbeat); }
        cancel.signal.throwIfAborted();
        [page] = await chrome.scripting.executeScript(options);
      }
      if (Array.isArray(page?.result)) results = searchResults(page.result);
    } catch { /* Blocked pages, revoked access and tab closures are recoverable. */ }
    finally {
      if (tabId !== undefined) {
        try {
          const tab = await chrome.tabs.get(tabId);
          if ((tab.pendingUrl ?? tab.url) === url.href) await chrome.tabs.remove(tabId);
        } catch { /* Already closed. */ }
      }
      if (!cancel.signal.aborted) port.postMessage(results);
    }
  });
}

import { resultUrl, SEARCH_ORIGIN, searchResults, webKeywords, type WebResult } from "../shared/webSearch.ts";
import type { ReaderHost } from "./types.ts";

function search(query: string, signal: AbortSignal, onChallenge: () => void): Promise<WebResult[]> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const port = chrome.runtime.connect({ name: "openrelay:web-search" });
    const stop = () => {
      signal.removeEventListener("abort", stop);
      port.disconnect();
      reject(signal.reason ?? new Error("Web search unavailable"));
    };
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      stop();
    });
    port.onMessage.addListener(rows => {
      if (rows === "waiting") return;
      if (rows === "challenge") {
        if (!signal.aborted) onChallenge();
        return;
      }
      signal.removeEventListener("abort", stop);
      port.disconnect();
      if (Array.isArray(rows)) resolve(rows);
      else reject(new Error("Web search unavailable"));
    });
    signal.addEventListener("abort", stop, { once: true });
    port.postMessage(query);
  });
}

// Only after a click on the displayed result. Never load a live page, execute
// article scripts, follow redirects or attach a site's login cookies.
async function read(input: string, signal: AbortSignal): Promise<string> {
  const url = resultUrl(input);
  if (!url || !(await chrome.permissions.request({ origins: [url.origin + "/*"] }))) return "";
  signal.throwIfAborted();
  const response = await fetch(url, { credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
    cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]) });
  if (!response.ok || !response.body || !/^text\/html\b/i.test(response.headers.get("content-type") ?? ""))
    throw new Error("Expected an HTML result");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let html = "";
  try {
    while (html.length < 1_000_000) {
      const chunk = await reader.read();
      if (chunk.done) break;
      html += decoder.decode(chunk.value, { stream: true });
    }
  } finally { await reader.cancel(); }
  return pageText(html);
}

function pageText(html: string) {
  const template = document.createElement("template");
  template.innerHTML = html;
  const doc = template.content;
  doc.querySelectorAll("script,style,noscript,iframe,svg,nav,footer,aside,form,template,[hidden]").forEach(e => e.remove());
  const root = doc.querySelector("article") ?? doc.querySelector("main") ?? doc;
  const text = [...root.querySelectorAll("h1,h2,h3,p,li,blockquote,pre")]
    .map(e => e.textContent).join(" ").replace(/\s+/g, " ").trim();
  if (!text) throw new Error("No readable text");
  return text.slice(0, 4000);
}

export const browserSearch = {
  allow: () => chrome.permissions.request({ origins: [SEARCH_ORIGIN + "/*"] }),
  search, read,
};

export function nativeSearch(native: NonNullable<ReaderHost["nativeWeb"]>): NonNullable<ReaderHost["web"]> {
  async function run<T>(signal: AbortSignal, request: (id: string) => Promise<T>) {
    signal.throwIfAborted();
    const id = crypto.randomUUID();
    const cancel = () => { void native.cancel(id).catch(() => {}); };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const result = await request(id);
      signal.throwIfAborted();
      return result;
    } finally { signal.removeEventListener("abort", cancel); }
  }
  return {
    allow: async () => true,
    async search(input, signal) {
      const query = webKeywords(input);
      if (!query) throw new Error("Invalid web search");
      return searchResults(await run(signal, id => native.search(id, query)));
    },
    async read(input, signal) {
      const url = resultUrl(input);
      if (!url) throw new Error("Invalid web result");
      return pageText(await run(signal, id => native.read(id, url.href)));
    },
  };
}

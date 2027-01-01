import { instanceHost } from "../extension/sources.ts";

export const SEARCH_ORIGIN = "https://html.duckduckgo.com";
export type WebResult = { url: string; title: string; text: string };

export function keywords(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const query = input.trim().replace(/\s+/g, " ");
  return !query || query.length > 180 || /[:/\\@\p{Cc}]/u.test(query) ? null : query;
}

// DuckDuckGo bangs can navigate directly to a different site.
export function webKeywords(input: unknown): string | null {
  const query = keywords(input);
  return query && !/[!！]/.test(query) ? query : null;
}

// Reuse the reader's public-host rules (including keeping Reddit on its own bridge).
export function resultUrl(input: string): URL | null {
  if (!input || input.length > 2048) return null;
  try {
    const url = new URL(input);
    if (url.protocol !== "https:" || url.username || url.password || url.port ||
        instanceHost(url.hostname) !== url.hostname ||
        /(^|\.)(localhost|local|internal|lan|home|arpa|duckduckgo\.com)$/.test(url.hostname)) return null;
    url.hash = "";
    return url;
  } catch { return null; }
}

export function searchResults(rows: WebResult[]): WebResult[] {
  const unique = new Map<string, WebResult>();
  for (const row of rows) {
    let link: URL;
    try { link = new URL(row.url, SEARCH_ORIGIN); } catch { continue; }
    const target = link.pathname === "/l/" && ["duckduckgo.com", "html.duckduckgo.com"].includes(link.hostname)
      ? link.searchParams.get("uddg") : link.href;
    const url = target && resultUrl(target);
    if (!url || unique.has(url.href) || !row.title.trim()) continue;
    unique.set(url.href, { url: url.href, title: row.title.trim().slice(0, 200), text: row.text.trim().slice(0, 500) });
    if (unique.size === 5) break;
  }
  return [...unique.values()];
}

// Injected in the isolated world. Keep this function self-contained.
export function extract(query: string): WebResult[] | "challenge" | null {
  if (location.origin !== "https://html.duckduckgo.com" || location.pathname !== "/html/" ||
      new URL(location.href).searchParams.get("q") !== query) return null;
  if (document.querySelector("#challenge-form, .anomaly-modal")) return "challenge";
  const rows: WebResult[] = [];
  for (const item of document.querySelectorAll(".result:not(.result--ad)")) {
    const link = item.querySelector<HTMLAnchorElement>("a.result__a[href]");
    if (!link) continue;
    rows.push({ url: link.href.slice(0, 8192), title: (link.textContent ?? "").slice(0, 300),
      text: (item.querySelector(".result__snippet")?.textContent ?? "").slice(0, 600) });
    if (rows.length === 20) break;
  }
  return rows.length || document.querySelector(".no-results, .result--no-result") ? rows : null;
}

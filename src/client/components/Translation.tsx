import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { readerHost } from "../../hosts/reader";
import { completion, savedConfig, type AIConfig } from "../lib/ai";
import { needsTranslation, translate, type Translation } from "../lib/translate";
import { readJson, writeJson } from "../lib/storage";
import { decodeEntities } from "../lib/markdownParser";
import { Icon } from "./Icon";
import { SheetItem } from "./Sheet";
import "../styles/translation.css";

const host = readerHost();
const names = new Intl.DisplayNames(["en"], { type: "language", fallback: "none" });
const languages = "ar bg bn ca cs da de el en es et fa fi fil fr gu he hi hr hu id it ja kn ko lt lv ml mr ms nl no pl pt-BR pt-PT ro ru sk sl sr sv ta te th tr uk ur vi zh-Hans zh-Hant".split(" ");
const system = navigator.language || "en";
function name(code: string) {
  try { return names.of(code) ?? code; } catch { return code; }
}
languages.sort((a,b) => name(a).localeCompare(name(b)));
const languageOptions = [
  { value: "", label: "System default · " + name(system) },
  ...languages.map(value => ({ value, label: name(value) })),
];
const defaults = { language: "", both: false };
const preferences = () => readJson("translation", defaults);
const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
const notify = () => listeners.forEach(fn => fn());
const cache = new Map<string, Translation>();
let connection = "";
let providerName = "";
function identity(config: AIConfig | null) {
  return config ? JSON.stringify([config.provider, config.base, config.model]) : "";
}
export function setAIConnection(config: AIConfig | null) {
  connection = identity(config);
  providerName = config?.provider ?? "";
  cache.clear();
  notify();
}

// Recheck the saved destination before sharing any text. Another tab may have changed it.
export async function connectedCompletion(provider: string, signal: AbortSignal) {
  const config = savedConfig(await host.cloud!.secrets!.get("ai"));
  signal.throwIfAborted();
  if (!config || identity(config) !== provider || provider !== connection)
    throw new Error("AI settings changed. Reopen AI chat.");
  return completion(host, config, signal);
}

export function useTranslationSettings() {
  const prefs = useSyncExternalStore(subscribe, preferences);
  const provider = useSyncExternalStore(subscribe, () => connection);
  function update(changes: Partial<typeof defaults>) {
    writeJson("translation", { ...prefs, ...changes });
    notify();
  }
  return provider ? { prefs, update, languageOptions, provider, providerName } : null;
}

export function useTranslation(body: string, title = "") {
  const prefs = useSyncExternalStore(subscribe, preferences);
  const provider = useSyncExternalStore(subscribe, () => connection);
  const target = languages.includes(prefs.language) ? prefs.language : system;
  const key = useMemo(() => provider && (title.trim() || body.trim())
    ? JSON.stringify([provider, target, title, body]) : "", [provider, target, title, body]);
  const [detected, setDetected] = useState("");
  const [state, setState] = useState<{key: string; result?: Translation; error?: string; busy?: boolean}>();
  const job = useRef<AbortController | null>(null);
  useEffect(() => {
    setState(undefined);
    setDetected("");
    if (!key) return;
    let ignore = false;
    void needsTranslation(title + "\n" + body, target, host.detectLanguage).then(show => {
      if (!ignore && show) setDetected(key);
    }).catch(() => {}); // Manual translation remains available if detection fails.
    return () => { ignore = true; job.current?.abort(); job.current = null; };
  }, [key, title, body, target]);

  const current = state?.key === key ? state : undefined;
  const result = current?.result;
  const label = result ? "Show original" : current?.busy ? "Cancel translation" : "Translate to " + name(target);
  async function toggle() {
    if (result || job.current) {
      job.current?.abort();
      job.current = null;
      setState(undefined);
      return;
    }
    const cached = cache.get(key);
    if (cached) return setState({ key, result: cached });
    const controller = new AbortController();
    job.current = controller;
    setState({ key, busy: true });
    try {
      const complete = await connectedCompletion(provider, controller.signal);
      const value = await translate(complete, target, title, decodeEntities(body));
      if (controller.signal.aborted || provider !== connection) return;
      if (cache.size >= 100) cache.delete(cache.keys().next().value!);
      cache.set(key, value);
      setState({ key, result: value });
    } catch (e) {
      if (!controller.signal.aborted) setState({ key, error: e instanceof Error ? e.message : "Translation failed." });
    } finally {
      if (job.current === controller) job.current = null;
    }
  }
  const menu = (close: () => void) => key ?
    <SheetItem icon="translate" label={label} onClick={() => { close(); void toggle(); }} />
    : null;
  // The slot keeps measuring the available space even when the pill is below the text.
  const [below, setBelow] = useState(false);
  const measureShortcut = useCallback((slot: HTMLSpanElement | null) => {
    if (!slot) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setBelow(entry.contentRect.width < 32);
    });
    observer.observe(slot);
    return () => observer.disconnect();
  }, []);
  const pill = key && (detected === key || result || current?.busy) ? (
    <button type="button" className="translate-pill" aria-label={label} title={label} onClick={toggle}>
      <Icon name="translate" size={16} />
      <span>{result ? "Original" : current?.busy ? "Cancel" : "Translate"}</span>
    </button>
  ) : null;
  const shortcut = pill && (
    <span className="translate-slot" ref={measureShortcut}>{!below && pill}</span>
  );
  const belowShortcut = below ? pill : null;
  const status = current ? <div className="translation-controls" aria-live="polite">
    {result ? <span><Icon name="translate" size={16} /> AI translated{result.language && result.language !== "und" ? " from " + name(result.language) : ""}</span>
      : current?.busy ? <span>Translating…</span> : current?.error ? <span role="alert">{current.error}</span> : null}
  </div> : null;
  // Provider output is inert text. Only original Markdown may create links or load media.
  const text = result?.body ? <div className="md translation-text" lang={target} dir="auto">{result.body}</div> : null;
  // A model can drop spoiler delimiters or move the reveal to a different sentence.
  const translated = text && />!|:::\s*spoiler\b/i.test(decodeEntities(body))
    ? <div className="md"><details className="md-details" onClick={e => e.stopPropagation()}>
        <summary>Show translation with spoilers</summary>{text}
      </details></div> : text;
  return { result, original: !result || prefs.both, menu, shortcut, belowShortcut, status, translated };
}
export type TranslationMenu = ReturnType<typeof useTranslation>["menu"];

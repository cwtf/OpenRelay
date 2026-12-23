import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { readerHost } from "../../hosts/reader";
import { useNav } from "../app/nav";
import { completion, savedConfig, type AIConfig } from "../lib/ai";
import { foreignLanguage, translate, type Translation } from "../lib/translate";
import { readJson, writeJson } from "../lib/storage";
import { decodeEntities } from "../lib/markdownParser";
import { Icon } from "./Icon";
import { Sheet, SheetItem } from "./Sheet";
import "../styles/translation.css";

const host = readerHost();
const names = new Intl.DisplayNames(["en"], { type: "language", fallback: "none" });
const languages = "ar bg bn ca cs da de el en es et fa fi fil fr gu he hi hr hu id it ja kn ko lt lv ml mr ms nl no pl pt-BR pt-PT ro ru sk sl sr sv ta te th tr uk ur vi zh-Hans zh-Hant".split(" ");
const system = navigator.language || "en";
function name(code: string) {
  try { return names.of(code) ?? code; } catch { return code; }
}
languages.sort((a,b) => name(a).localeCompare(name(b)));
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
function identity(config: AIConfig | null) {
  return config ? JSON.stringify([config.provider, config.base, config.model]) : "";
}
export function translationConnection(config: AIConfig | null) {
  connection = identity(config);
  cache.clear();
  notify();
}

function Settings({ onClosed }: { onClosed: () => void }) {
  const prefs = useSyncExternalStore(subscribe, preferences);
  function update(value: typeof defaults) {
    writeJson("translation", value);
    notify();
  }
  return <Sheet title="Translation settings" onClosed={onClosed}>{close => <>
    <label className="translation-setting">Translate to
      <select aria-label="Translate to" value={prefs.language} onChange={e => update({ ...prefs, language: e.target.value })}>
        <option value="">System default · {name(system)}</option>
        {languages.map(code => <option key={code} value={code}>{name(code)}</option>)}
      </select>
    </label>
    <label className="translation-setting">Show original alongside translation
      <input type="checkbox" checked={prefs.both} onChange={e => update({ ...prefs, both: e.target.checked })} />
    </label>
    <p className="translation-note">Translate sends only the selected post or comment to your AI chat provider. Long posts may use several requests. Provider charges may apply.</p>
    <SheetItem icon="check" label="Done" onClick={close} />
  </>}</Sheet>;
}

export function TranslationSettings() {
  const nav = useNav();
  const prefs = useSyncExternalStore(subscribe, preferences);
  const enabled = useSyncExternalStore(subscribe, () => !!connection);
  return enabled ? <button type="button" className="translate-pill" aria-label="Translation settings"
    onClick={() => nav.openSheet(onClosed => <Settings onClosed={onClosed} />)}>
    <Icon name="translate" size={18} /><span>{name(prefs.language || system)}</span><Icon name="chevronDown" size={16} />
  </button> : null;
}

export function useTranslation(body: string, title = "") {
  const nav = useNav();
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
    // Extension detection runs locally. The menu remains available for uncertain or unsupported languages.
    const api = typeof chrome !== "undefined" && chrome.i18n;
    if (api && api.detectLanguage) {
      void api.detectLanguage((title + "\n" + body).slice(0, 1000)).then(info => {
        const first = info.languages[0];
        if (!ignore && first && (info.isReliable || first.percentage >= 80) && foreignLanguage(first.language, target))
          setDetected(key);
      }).catch(() => {});
    }
    return () => { ignore = true; job.current?.abort(); job.current = null; };
  }, [key, title, body, target]);

  const current = state?.key === key ? state : undefined;
  const result = current?.result;
  const label = result ? "Show original" : current?.busy ? "Cancel translation" : "Translate to " + name(target);
  async function toggle() {
    if (result || job.current) {
      job.current?.abort();
      job.current = null;
      setState({ key });
      return;
    }
    const cached = cache.get(key);
    if (cached) return setState({ key, result: cached });
    const controller = new AbortController();
    job.current = controller;
    setState({ key, busy: true });
    try {
      const config = savedConfig(await host.cloud!.secrets!.get("ai"));
      controller.signal.throwIfAborted();
      if (!config || identity(config) !== provider) throw new Error("AI settings changed. Reopen AI chat.");
      const value = await translate(completion(host, config, controller.signal), target, title, decodeEntities(body));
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
  const menu = (close: () => void) => key ? <>
    <SheetItem icon="translate" label={label} onClick={() => { close(); void toggle(); }} />
    <SheetItem icon="globe" label="Translation settings" onClick={() => {
      close();
      nav.openSheet(onClosed => <Settings onClosed={onClosed} />);
    }} />
  </> : null;
  const controls = key && (detected === key || current) ? <div className="translation-controls" aria-live="polite">
    {result ? <span><Icon name="translate" size={16} /> AI translated{result.language && result.language !== "und" ? " from " + name(result.language) : ""}</span>
      : current?.busy ? <span>Translating…</span> : current?.error ? <span role="alert">{current.error}</span> : null}
    <button type="button" className={result || current?.busy ? "translation-link" : "translate-pill"} onClick={toggle}>
      {!result && !current?.busy && <Icon name="translate" size={16} />}{label}
    </button>
  </div> : null;
  // Provider output is inert text. Only original Markdown may create links or load media.
  const text = result?.body ? <div className="md translation-text" lang={target} dir="auto">{result.body}</div> : null;
  // A model can drop spoiler delimiters or move the reveal to a different sentence.
  const translated = text && />!|:::\s*spoiler\b/i.test(decodeEntities(body))
    ? <div className="md"><details className="md-details" onClick={e => e.stopPropagation()}>
        <summary>Show translation with spoilers</summary>{text}
      </details></div> : text;
  return { result, original: !result || prefs.both, menu, controls, translated };
}
export type TranslationMenu = ReturnType<typeof useTranslation>["menu"];

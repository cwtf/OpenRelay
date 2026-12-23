import {
  useEffect, useLayoutEffect, useRef, useState,
  type RefObject, type PointerEvent as ReactPointerEvent,
} from "react";
import { readerHost } from "../../hosts/reader";
import { offlineMode } from "../../extension/bridge";
import { useNav } from "../app/nav";
import {
  askAI, completion, endpoint, listModels, providers, savedConfig,
  type ActiveThread, type AIConfig, type Source, type Turn,
} from "../lib/ai";
import { fetchPostToSave, fetchSearch, site } from "../lib/api";
import { chatLayout, clamp, type ChatPosition } from "../lib/chatLayout";
import { useWindowSize } from "../lib/panes";
import { readJson, writeJson } from "../lib/storage";
import { Icon } from "./Icon";
import "../styles/ai.css";
import { translationConnection } from "./Translation";

const host = readerHost();
const secrets = host.cloud?.secrets;
const POSITION = "ai-button";
const FULL = "ai-full";
const defaultConfig = (index: number): AIConfig => {
  const p = providers[index]!;
  return { provider: p.name, base: p.base, key: "", model: p.models[0] ?? "" };
};

function Setup({ config, finish }: {
  config: AIConfig | null;
  finish: (value: AIConfig | null) => void;
}) {
  const [draft, setDraft] = useState(() => config ? { ...config, key: "" } : defaultConfig(0));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const provider = providers.find(p => p.name === draft.provider)!;
  const local = provider.name === "Ollama";
  const custom = !provider.base;
  const savedKey = config?.provider === draft.provider && config.base === draft.base ? config.key : "";
  const [filter, setFilter] = useState<string | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [modelStatus, setModelStatus] = useState<"idle" | "loading" | "failed">("idle");
  const lookup = useRef<AbortController | null>(null);
  useEffect(() => () => lookup.current?.abort(), []);

  const resetModels = () => {
    lookup.current?.abort();
    setModels([]);
    setModelStatus("idle");
  };
  const loadModels = async (key: string) => {
    resetModels();
    const controller = new AbortController();
    lookup.current = controller;
    const { signal } = controller;
    setModelStatus("loading");
    try {
      const ids = await listModels(host, { ...draft, base: draft.base.trim(), key: key.trim() }, signal);
      if (signal.aborted) return;
      setModels(ids);
      setModelStatus("idle");
      if (!savedKey && !ids.includes(draft.model) && draft.model === provider.models[0]) {
        setDraft(current => current.model === draft.model ? { ...current, model: "" } : current);
      }
    } catch {
      if (!signal.aborted) setModelStatus("failed");
    }
  };
  const choose = (index: number) => {
    resetModels();
    const next = defaultConfig(index);
    setDraft(config?.provider === next.provider ? { ...config, key: "" } : next);
    setError("");
    setFilter(null);
  };

  const save = async (remove: boolean) => {
    if (!secrets || busy) return;
    const next = { ...draft, base: draft.base.trim(), model: draft.model.trim(), key: draft.key.trim() || savedKey };
    setBusy(true);
    setError("");
    try {
      if (remove) await secrets.remove("ai");
      else {
        let origin;
        try { origin = endpoint(next).url.origin; }
        catch (err) { setError((err as Error).message); return; }
        if (host.allowAI && !(await host.allowAI(origin))) {
          setError("Access to " + origin + " was declined.");
          return;
        }
        await secrets.set("ai", JSON.stringify(next));
      }
      finish(remove ? null : next);
    } catch { setError("Couldn’t save API settings on this device."); }
    finally { setBusy(false); }
  };

  if (filter !== null) return <div className="ai-setup">
    <button className="ai-link" onClick={() => setFilter(null)}><Icon name="back" size={17} /> Providers</button>
    <input type="search" autoFocus value={filter} aria-label="Search providers" placeholder="Search providers"
      onChange={e => setFilter(e.target.value)} />
    <div className="ai-providers">
      {providers.map((p, i) => (p.name + (i === 0 ? " ChatGPT" : i === 1 ? " Anthropic" : "") + " " + p.base)
        .toLowerCase().includes(filter.trim().toLowerCase()) &&
        <button key={p.name} aria-pressed={p === provider} onClick={() => choose(i)}>{p.name}</button>)}
    </div>
  </div>;

  const selected = providers.indexOf(provider);
  return <form className="ai-setup" onSubmit={e => { e.preventDefault(); void save(false); }}>
    <div className="ai-line"><b>Provider</b>
      <button type="button" className="ai-link" onClick={() => setFilter("")}>
        All {providers.length} providers <Icon name="chevronRight" size={15} />
      </button>
    </div>
    <div className="ai-providers">
      {(selected < 4 ? [0, 1, 2, 3] : [selected, 0, 1, 3]).map(i =>
        <button type="button" key={i} aria-pressed={selected === i} onClick={() => choose(i)}>
          {providers[i]!.name}{selected === i && <Icon name="check" size={16} />}
        </button>)}
    </div>
    {local || custom ? <label>{local ? "Ollama server URL" : "OpenAI-compatible base URL"}
      <input type="url" required autoComplete="off" value={draft.base} placeholder="https://example.com/v1"
        onChange={e => { resetModels(); setDraft({ ...draft, base: e.target.value, key: "" }); }} />
    </label> : <small>{provider.base}</small>}
    {local && host.name === "extension" && <small>Allow this extension in Ollama, then restart Ollama.
      <code>OLLAMA_ORIGINS={location.origin}</code></small>}
    {local && <button type="button" className="ai-link" onClick={() => choose(4)}>Use Ollama Cloud API</button>}
    <label>API key{local || custom ? " (optional on localhost)" : ""}
      <input type="password" autoComplete="off" spellCheck={false} maxLength={8192} placeholder={savedKey ? "Saved · type to replace" : undefined}
        value={draft.key} onChange={e => {
          const key = e.target.value;
          setDraft({ ...draft, key });
          // Request host access within the paste gesture, before any timer or await.
          if (key.trim() && (e.nativeEvent as InputEvent).inputType === "insertFromPaste") void loadModels(key);
          else resetModels();
        }} />
    </label>
    {selected === 0 && <small>OpenAI API usage is billed separately from ChatGPT Plus.</small>}
    <small>Pasting a key requests the provider’s model list.</small>
    {modelStatus === "loading" && <small role="status">Loading models…</small>}
    {modelStatus === "failed" && <small role="status">Couldn’t load models. Check access and your key, or enter a model ID manually.</small>}
    {models.length > 0 ? <label>Available models
      <select value={models.includes(draft.model) ? draft.model : ""}
        onChange={e => setDraft({ ...draft, model: e.target.value })}>
        <option value="">Select a model or enter an ID below</option>
        {models.map(id => <option key={id} value={id}>{id}</option>)}
      </select>
    </label> : <button type="button" className="ai-link" disabled={modelStatus === "loading" || (!draft.key.trim() && !savedKey && !local && !custom)}
      onClick={() => void loadModels(draft.key.trim() || savedKey)}>Load models</button>}
    <label>Model ID
      <input list="ai-models" required autoComplete="off" spellCheck={false} placeholder="Model or deployment ID"
        maxLength={200} value={draft.model} onChange={e => setDraft({ ...draft, model: e.target.value })} />
      <datalist id="ai-models">{(models.length ? models : provider.models).map(m => <option key={m} value={m} />)}</datalist>
    </label>
    <small>Saved on this device only. Sending shares your message, recent chat and selected text with the provider. Charges may apply.</small>
    {error && <div className="ai-error" role="alert">{error}</div>}
    <button className="btn is-primary" disabled={busy}>{busy ? "Saving…" : "Save and open chat"}</button>
    {config && <button type="button" className="ai-link" disabled={busy} onClick={() => void save(true)}>Disconnect and forget key</button>}
  </form>;
}

type Props = {
  open: boolean;
  setOpen: (open: boolean) => void;
  hidden: boolean;
  thread: RefObject<ActiveThread | null>;
  postId?: string;
};

export function AIChat({ open, setOpen, hidden, thread, postId }: Props) {
  const nav = useNav();
  const { width, height } = useWindowSize();
  const [position, setPosition] = useState(() => readJson<ChatPosition | null>(POSITION, null));
  const [full, setFull] = useState(() => readJson(FULL, false));
  const [config, setConfig] = useState<AIConfig | null>();
  const [settings, setSettings] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [question, setQuestion] = useState("");
  const [pending, setPending] = useState("");
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [scope, setScope] = useState<"thread" | "chat" | "search">("thread");
  const [search, setSearch] = useState("");
  const job = useRef<AbortController | null>(null);
  const panel = useRef<HTMLDialogElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const fab = useRef<HTMLButtonElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; left: number; top: number } | null>(null);
  const moved = useRef(false);
  const layout = chatLayout(width, height, position);
  const visible = open && !hidden;
  const setup = !config || settings;
  const mode = scope === "thread" && !postId ? "chat" : scope;

  const toggleFull = () => {
    writeJson(FULL, !full);
    setFull(!full);
  };
  const minimize = () => {
    setOpen(false);
    requestAnimationFrame(() => fab.current?.focus({ preventScroll: true }));
  };
  const stop = () => {
    job.current?.abort();
    job.current = null;
    setPending("");
    setProgress("");
  };
  const reset = () => {
    stop();
    setTurns([]);
    setSearch("");
    setQuestion("");
    setError("");
    setScope("thread");
  };

  useEffect(() => {
    if (!secrets) return;
    let ignore = false;
    void secrets.get("ai").then(raw => {
      if (ignore) return;
      const value = savedConfig(raw);
      setConfig(previous => JSON.stringify(previous) === JSON.stringify(value) ? previous : value);
    }).catch(() => { if (!ignore) setConfig(null); });
    return () => { ignore = true; };
  }, [open]);
  useEffect(() => () => job.current?.abort(), []);
  useEffect(() => { reset(); translationConnection(config ?? null); }, [config]);
  useEffect(() => {
    setScope("thread");
    setSearch("");
    setError("");
  }, [postId]);
  useLayoutEffect(() => {
    const dialog = panel.current;
    if (!dialog) return;
    if (visible) {
      if (full) dialog.showModal();
      else dialog.show();
    }
    return () => dialog.close();
  }, [visible, full]);
  useLayoutEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [turns, pending, progress, error, visible, setup]);
  useEffect(() => {
    if (!visible) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      if (full) toggleFull();
      else if (settings) setSettings(false);
      else minimize();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [visible, full, settings]);

  function move(e: ReactPointerEvent<HTMLButtonElement>) {
    const start = drag.current;
    if (!start || start.id !== e.pointerId) return;
    const x = e.clientX - start.x, y = e.clientY - start.y;
    if (!moved.current && Math.hypot(x, y) < 5) return;
    moved.current = true;
    setPosition({ x: clamp((start.left + x - 10) / layout.dx), y: clamp((start.top + y - 10) / layout.dy) });
  }

  async function send(text: string) {
    const value = text.trim();
    if (!config || job.current || !value) return;
    const current = mode === "chat" ? null : thread.current;
    if (postId && mode !== "chat" && !current) {
      setError("Wait for the discussion to load, or select Chat only.");
      return;
    }
    if (mode === "search" && !search.trim()) {
      setError("Enter the terms to search on " + site.name + ".");
      return;
    }
    const controller = new AbortController();
    job.current = controller;
    setError("");
    setPending(value);
    setQuestion("");
    setProgress("Waiting for " + config.provider + "…");
    try {
      // A different tab may have disconnected or replaced the provider.
      const saved = savedConfig(await secrets!.get("ai"));
      if (controller.signal.aborted) return;
      if (JSON.stringify(saved) !== JSON.stringify(config)) {
        setConfig(saved);
        return;
      }
      const turn = await askAI(completion(host, config, controller.signal), value, turns, current,
        mode === "search" ? {
          query: search.trim(),
          search: async q => (await fetchSearch("Home", q, "relevance")).posts,
          read: id => fetchPostToSave(id, "top", 30),
          progress: setProgress,
        } : null, controller.signal);
      if (!controller.signal.aborted) setTurns(old => [...old.slice(-49), turn]);
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : "The request failed.");
        setQuestion(draft => draft || value);
      }
    } finally {
      if (job.current === controller) stop();
    }
  }

  function cite(source: Source) {
    minimize();
    if (thread.current?.post.id === source.post) {
      if (source.comment) thread.current.reveal(source.comment);
    } else nav.openPost(source.post, source.comment);
  }

  if (!secrets) return null;
  return <>
    {!hidden && !(full && open) && <button ref={fab} className="ai-button" style={layout.button}
      aria-label={open ? "Minimize AI chat" : "Open AI chat"} aria-expanded={open}
      aria-description="Drag or use the arrow keys to move"
      onPointerDown={e => {
        if (!e.isPrimary || e.button !== 0) return;
        moved.current = false;
        drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, left: layout.button.left, top: layout.button.top };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={move}
      onLostPointerCapture={() => {
        if (moved.current) writeJson(POSITION, position);
        drag.current = null;
      }}
      onKeyDown={e => {
        const delta = ({ ArrowLeft: [-16, 0], ArrowRight: [16, 0], ArrowUp: [0, -16], ArrowDown: [0, 16] } as const);
        if (!Object.hasOwn(delta, e.key)) return;
        e.preventDefault();
        const [x, y] = delta[e.key as keyof typeof delta];
        const next = { x: clamp((layout.button.left - 10 + x) / layout.dx), y: clamp((layout.button.top - 10 + y) / layout.dy) };
        setPosition(next);
        writeJson(POSITION, next);
      }}
      onClick={e => { if (!moved.current || !e.detail) setOpen(!open); moved.current = false; }}>
      <Icon name="ai" size={26} />
    </button>}
    <dialog ref={panel} className={"ai-panel" + (full ? " is-full" : "")}
      style={full ? undefined : layout.panel} aria-label="AI chat" onCancel={e => { e.preventDefault(); if (full) toggleFull(); else minimize(); }}>
      {visible && <>
        <header>
          {settings && config ? <button className="icon-btn" aria-label="Back to chat" onClick={() => setSettings(false)}><Icon name="back" /></button> : <Icon name="ai" />}
          <strong>{setup ? config ? "API settings" : "Set up AI chat" : "AI chat"}</strong>
          {!setup && <>
            <button className="icon-btn" aria-label="New chat" onClick={reset}><Icon name="plus" /></button>
            <button className="icon-btn" aria-label="API settings" onClick={() => { stop(); setSettings(true); }}><Icon name="tune" /></button>
          </>}
          <button className="icon-btn" aria-label={full ? "Restore default size" : "Enter full screen"} onClick={toggleFull}>
            <Icon name={full ? "restoreSize" : "maximize"} />
          </button>
          <button className="icon-btn" aria-label="Minimize chat" onClick={minimize}><Icon name="minimize" /></button>
        </header>
        {config === undefined ? <div className="spinner" /> : setup ?
          <Setup config={config} finish={value => { setConfig(value); setSettings(false); }} /> : <>
          <div className="ai-log" ref={log} role="log">
            <button className="ai-link" onClick={() => { stop(); setSettings(true); }}>{config.provider} · {config.model} <Icon name="chevronDown" size={16} /></button>
            {!turns.length && !pending && !error && <div className="ai-intro">
              <strong>{mode === "thread" ? "Ask about this thread" : mode === "search" ? "Investigate related posts" : "Ask a question"}</strong>
              {mode === "thread" && ["What did the original poster say later?", "Where do people disagree?", "Which replies give first-hand evidence?"].map(q =>
                <button key={q} onClick={() => setQuestion(q)}>{q}<Icon name="chevronRight" size={16} /></button>)}
            </div>}
            {turns.map((turn, i) => <div key={i}>
              <p className="ai-question">{turn.question}</p>
              <p className="ai-answer">{turn.answer}</p>
              {turn.sources.map(source => <button key={source.number} className="ai-source" onClick={() => cite(source)}>
                <Icon name="link" size={16} />
                <span>[{source.number}] {source.author} · {source.comment ? "View comment" : "View post"}
                  <small>{source.quote || source.title}</small>
                </span>
              </button>)}
            </div>)}
            {pending && <><p className="ai-question">{pending}</p><div className="ai-line"><span className="spinner" />{progress}
              <button className="ai-link" onClick={() => { setQuestion(old => old || pending); stop(); }}>Stop</button></div></>}
            {error && <div className="ai-error" role="alert">{error}</div>}
          </div>
          <form className="ai-compose" onSubmit={e => { e.preventDefault(); void send(question); }}>
            {mode === "search" && <input type="search" aria-label="Search terms" maxLength={180} placeholder={"Search " + site.name + " for…"}
              value={search} onChange={e => setSearch(e.target.value)} />}
            <textarea aria-label="Chat message" placeholder={mode === "thread" ? "Ask about this thread…" : "Ask a question…"}
              rows={2} maxLength={4000} value={question} onChange={e => setQuestion(e.target.value)}
              onKeyDown={e => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault(); void send(question);
                }
              }} />
            <div className="ai-line">
              <select aria-label="Chat context" value={mode} disabled={!!pending}
                onChange={e => { setScope(e.target.value as typeof scope); setError(""); }}>
                {postId && <option value="thread">This thread</option>}
                <option value="chat">Chat only</option>
                {!offlineMode && <option value="search">Investigate</option>}
              </select>
              <button className="ai-send" disabled={!question.trim() || !!pending} aria-label="Send message"><Icon name="up" size={20} /></button>
            </div>
            <small>{mode === "search" ? "Searches " + site.name + ". Shares result titles and up to 3 related threads" + (postId ? " plus this thread" : "") + " with " + config.provider + "." :
              mode === "thread" ? "Shares post and loaded replies with " + config.provider + "." : "Sends recent chat to " + config.provider + "."}</small>
          </form>
        </>}
      </>}
    </dialog>
  </>;
}

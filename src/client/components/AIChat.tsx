import {
  useEffect, useLayoutEffect, useRef, useState,
  type RefObject, type PointerEvent as ReactPointerEvent,
} from "react";
import { readerHost } from "../../hosts/reader";
import { offlineMode } from "../../extension/bridge";
import { resultUrl } from "../../shared/webSearch";
import { useNav } from "../app/nav";
import {
  askAI, completion, endpoint, listModels, providers, savedConfig,
  type ActiveThread, type AIConfig, type Source, type Turn,
} from "../lib/ai";
import { fetchContext, fetchFeed, fetchPostToSave, fetchReplies, fetchSearch, fetchUserAbout, fetchUserListing, site } from "../lib/api";
import { searchProfile } from "../lib/profileSearch";
import { Markdown, MarkdownContext } from "../lib/markdown";
import { emptyQuery } from "../../providers/commentQuery";
import { summarizePage, type ChatPageRef } from "../lib/chatPage";
import { mutedCommunities } from "../lib/muted";
import { mutedSet, hidesPost } from "../lib/muteState";
import { isDeleted } from "../lib/deleted";
import { chatLayout, clamp, type ChatPosition } from "../lib/chatLayout";
import { useWindowSize } from "../lib/panes";
import { hiddenPosts, readJson, removeKey, storedKeys, watchKey, writeJson } from "../lib/storage";
import { defaults, runResearch, startResearch } from "../lib/research";
import { ResearchControls, Trace, type Run } from "./ResearchControls";
import { Icon } from "./Icon";
import "../styles/ai.css";
import { setAIConnection } from "./Translation";
import { Recommendations } from "./Recommendations";
import { useAccount } from "../lib/account";

const host = readerHost();
const secrets = host.cloud?.secrets;
const POSITION = "ai-button";
const FULL = "ai-full";
const AUTO_RESEARCH = "ai-auto-research";
const AUTO_CONTEXT = "ai-auto-context";
const WEB_SEARCH = "ai-web-search";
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
  personalizeRequest: number;
  open: boolean;
  setOpen: (open: boolean) => void;
  hidden: boolean;
  thread: RefObject<ActiveThread | null>;
  postId?: string;
  page: ChatPageRef;
  pageKey: string;
  listing: boolean;
};

export function AIChat({ open, setOpen, hidden, thread, postId, page, pageKey, listing, personalizeRequest }: Props) {
  const nav = useNav();
  const account = useAccount();
  const [recommendations, showRecommendations] = useState<"suggest" | "personalize">();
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
  const [allowResearch, setAllowResearch] = useState(() => readJson<boolean>(AUTO_RESEARCH, true) !== false);
  const [researchPage, setResearchPage] = useState(false);
  const options = useRef<HTMLDetailsElement>(null);
  const [auto, setAuto] = useState(() => readJson<boolean>(AUTO_CONTEXT, true) !== false);
  const [onlyVisible, setOnlyVisible] = useState(false);
  const [sharePage, setSharePage] = useState(false);
  const [web, setWeb] = useState(() => readJson<boolean>(WEB_SEARCH, false) === true);
  const [pageRequest, setPageRequest] = useState<{ url: string; decide(allow: boolean): void }>();
  const [limits, setLimits] = useState(defaults);
  const [active, setActive] = useState<Run>();
  const [resume, setResume] = useState<Run>();
  const archive = "research-v1:" + JSON.stringify([site.baseUrl, nav.session.username, config?.provider, config?.base]) + ":";
  const savedRuns = () => storedKeys().filter(key => key.startsWith(archive))
    .map(key => readJson<Run | null>(key, null)).filter((run): run is Run => !!run?.state)
    .sort((a, b) => b.updated - a.updated);
  const job = useRef<AbortController | null>(null);
  const panel = useRef<HTMLDialogElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const fab = useRef<HTMLButtonElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; left: number; top: number } | null>(null);
  const moved = useRef(false);
  const layout = chatLayout(width, height, position);
  const visible = open && !hidden;
  const setup = !config || settings;
  const mode = listing && sharePage ? "page" : auto && postId ? "thread" : "chat";
  const canResearch = auto && allowResearch && !offlineMode && mode !== "page";
  const webAvailable = !offlineMode && host.web && mode !== "page";

  const toggleFull = () => {
    writeJson(FULL, !full);
    setFull(!full);
  };
  const changeWeb = (enabled: boolean) => {
    writeJson(WEB_SEARCH, enabled);
    setWeb(enabled);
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
    setPageRequest(undefined);
  };
  const reset = () => {
    stop();
    setTurns([]);
    setSharePage(false);
    setActive(undefined);
    setResume(undefined);
    setQuestion("");
    setError("");
    setResearchPage(false);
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
  useEffect(() => watchKey(AUTO_CONTEXT, value => {
    if (value === false) stop();
    setAuto(value !== false);
  }), []);
  useEffect(() => watchKey(AUTO_RESEARCH, value => {
    if (value === false) stop();
    setAllowResearch(value !== false);
  }), []);
  useEffect(() => watchKey(WEB_SEARCH, value => setWeb(value === true)), []);
  const budgetKey = "ai-limits:" + archive;
  useEffect(() => {
    reset();
    const loadLimits = () => setLimits(readJson(budgetKey, defaults));
    loadLimits();
    setAIConnection(config ?? null);
    return watchKey(budgetKey, loadLimits);
  }, [config, budgetKey]);
  useEffect(() => {
    if (!personalizeRequest) return;
    stop();
    setSettings(false);
    showRecommendations("personalize");
  }, [personalizeRequest]);
  useEffect(() => {
    setResume(undefined);
    setSharePage(false);
    setOnlyVisible(false);
    setResearchPage(false);
    setError("");
  }, [postId, pageKey]);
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
  }, [turns, pending, progress, error, visible, setup, pageRequest]);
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

  function requestPage(url: string, signal: AbortSignal): Promise<string> {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      setPageRequest({ url, decide(allow) {
        signal.removeEventListener("abort", abort);
        setPageRequest(undefined);
        if (!allow || signal.aborted) return resolve("");
        resolve(host.web!.read(url, signal));
      } });
    });
  }

  async function send(text: string, previous?: Run) {
    const value = text.trim();
    if (!config || job.current || !value) return;
    const current = previous || !auto || !postId ? null : thread.current;
    const needsPage = !previous && (mode === "page" || (canResearch && researchPage && listing));
    const captured = needsPage && listing ? page.current?.() : undefined;
    if (needsPage && !captured) {
      setError("Open a loaded feed, search results or a public profile section to share this page.");
      return;
    }
    if (!previous && auto && postId && !current) {
      setError("Wait for the discussion to load, or turn off automatic sharing in Chat options.");
      return;
    }
    const controller = new AbortController();
    if (options.current) options.current.open = false;
    job.current = controller;
    setActive(undefined);
    setResume(undefined);
    setError("");
    setPending(value);
    setQuestion("");
    setProgress("Waiting for " + config.provider + "…");
    try {
      const browser = webAvailable && web ? host.web : undefined;
      if (browser) {
        if (!await browser.allow().catch(() => false))
          throw new Error("DuckDuckGo access was declined. Allow access or turn off web search and send again.");
        controller.signal.throwIfAborted();
      }
      // A different tab may have disconnected or replaced the provider.
      const saved = savedConfig(await secrets!.get("ai"));
      if (controller.signal.aborted) return;
      if (JSON.stringify(saved) !== JSON.stringify(config)) {
        setConfig(saved);
        return;
      }
      const lookup = async (q: string) => (await fetchSearch("Home", q, "relevance")).posts;
      const investigate = () => {
        controller.signal.throwIfAborted();
        const run = { id: previous?.id ?? crypto.randomUUID(), limits: previous?.limits ?? limits, updated: Date.now(),
          state: previous ? structuredClone(previous.state) : startResearch(value, current, captured ?? undefined) };
        if (!previous && turns.length) run.state.previousQuestions = turns.slice(-2).map(t => t.question.slice(0, 400));
        const checkpoint = () => {
          if (controller.signal.aborted) return;
          setActive({ ...run, state: structuredClone(run.state) });
          setProgress(run.state.trace.at(-1) ?? "Starting research…");
          if (run.limits.save) writeJson(archive + run.id, run);
        };
        checkpoint();
        return runResearch(run.state, run.limits, {
          web: browser && { search: browser.search, read: requestPage },
          model: (model, signal, output) => completion(host, { ...config, model: model || config.model }, signal, output),
          search: lookup, read: id => fetchPostToSave(id, "top", 80), checkpoint,
          profiles: site.name === "Reddit" ? {
            about: fetchUserAbout,
            history: request => request.section === "search"
              ? searchProfile(request.user, { ...emptyQuery(), all: request.query.split(" ") },
                  request.scope, request.sort, request.after)
              : fetchUserListing(request.user, request.section, request.sort, request.timeframe, request.after),
          } : undefined,
          feed: async ({ sub, sort, timeframe, after }) => {
            const name = site.name === "Lemmy" && sub === "all" ? "All" : sub;
            if (site.isCommunity(name) && !site.validCommunityName(name) && name !== run.state.page?.feed?.sub)
              throw new Error("Invalid community");
            const result = await fetchFeed(name, sort, timeframe, after);
            const muted = mutedSet(mutedCommunities());
            return { ...result, posts: result.posts.filter(p => !hiddenPosts.has(p.id) && !isDeleted(p.id) &&
              !hidesPost(muted, p.subreddit, name)) };
          },
          replies: async (post, comment, op) => (await fetchReplies(post, comment, "top", op)).replies,
          context: (post, comment) => fetchContext(post, comment, "top", 5),
        }, controller.signal);
      };
      const turn = mode === "page" ? await summarizePage(completion(host, config, controller.signal), value, captured!, onlyVisible) :
        previous ? await investigate() : await askAI(completion(host, config, controller.signal), value, turns, current,
        browser ? { webSearch: browser.search, progress: setProgress } : auto && !offlineMode ? {
          site: site.name,
          search: lookup,
          read: id => fetchPostToSave(id, "top", 30),
          progress: setProgress,
        } : null, controller.signal, canResearch ? investigate : undefined);
      if (!controller.signal.aborted) {
        setActive(undefined);
        setTurns(old => [...old.slice(-49), turn]);
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(err instanceof Error && err.name === "TimeoutError" ? "Research timed out. Resume to continue." :
          err instanceof Error ? err.message : "The request failed.");
        setQuestion(draft => draft || value);
      }
    } finally {
      if (job.current === controller) stop();
    }
  }

  function cite(source: Source) {
    if (source.web) {
      const url = resultUrl(source.web);
      if (url) nav.openLink(url.href);
      return;
    }
    minimize();
    if (source.profile) return nav.openProfile(source.profile);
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
            <button className="icon-btn" aria-label="New chat" onClick={() => { showRecommendations(undefined); reset(); }}><Icon name="plus" /></button>
            <button className="icon-btn" aria-label="API settings" onClick={() => { stop(); setSettings(true); }}><Icon name="tune" /></button>
          </>}
          <button className="icon-btn" aria-label={full ? "Restore default size" : "Enter full screen"} onClick={toggleFull}>
            <Icon name={full ? "restoreSize" : "maximize"} />
          </button>
          <button className="icon-btn" aria-label="Minimize chat" onClick={minimize}><Icon name="minimize" /></button>
        </header>
        {config === undefined ? <div className="spinner" /> : setup ?
          <Setup config={config} finish={value => { setConfig(value); setSettings(false); }} /> : recommendations ? null : <>
          <div className="ai-log" ref={log} role="log">
            <button className="ai-link" onClick={() => { stop(); setSettings(true); }}>{config.provider} · {config.model} <Icon name="chevronDown" size={16} /></button>
            {!turns.length && !pending && !error && <div className="ai-intro">
              <strong>{mode === "thread" ? "Ask about this thread" :
                mode === "page" ? "Ask about this page" : "Ask a question"}</strong>
              {site.name === "Reddit" && !offlineMode && (mode === "chat" || mode === "thread") && <>
                <button onClick={() => showRecommendations("suggest")}>Find new subreddits<Icon name="chevronRight" size={16} /></button>
                <button onClick={() => showRecommendations("personalize")}>Build a personalized Home feed<Icon name="chevronRight" size={16} /></button>
              </>}
              {listing && <button onClick={() => { setSharePage(true); setQuestion("Summarize the main stories and recurring themes on this page."); }}>
                Summarize this page<Icon name="chevronRight" size={16} /></button>}
              {mode === "thread" && ["What did the original poster say later?", "Where do people disagree?", "Which replies give first-hand evidence?"].map(q =>
                <button key={q} onClick={() => setQuestion(q)}>{q}<Icon name="chevronRight" size={16} /></button>)}
            </div>}
            {turns.map((turn, i) => <div key={i}>
              <p className="ai-question">{turn.question}</p>
              {turn.siteQuery && <small>{site.name} · {turn.siteQuery}</small>}
              {turn.webQuery && <small>DuckDuckGo · {turn.webQuery}</small>}
              <MarkdownContext.Provider value={{
                onLink: href => { minimize(); nav.openLink(href); },
                highlight: null, autoplayGifs: false, giphyGifs: false,
                renderText: text => text.split(/(\[\d+\])/).map((part, index) => {
                  if (index % 2 === 0) return part;
                  const source = turn.sources.find(s => s.number === Number(part.slice(1, -1)));
                  if (!source) return part;
                  const action = source.web ? "Open web source" : source.profile ? "View profile" : source.comment ? "View comment" : "View post";
                  return <button key={index} className="md-link" onClick={() => cite(source)}
                    aria-label={part + " " + action + " · " + source.author}>{part}</button>;
                }),
              }}>
                <Markdown className="ai-answer" source={turn.answer} />
              </MarkdownContext.Provider>
              {turn.sources.filter(s => s.web).map(s => <button className="ai-link ai-web-source" key={s.number}
                onClick={() => cite(s)} title={s.quote}>[{s.number}] {s.author} · {s.snippet ? "Search result" : "Page"} · {s.title}</button>)}
              {turn.trace && <Trace entries={turn.trace} />}
            </div>)}
            {active && <>
              <small>~{active.state.tokens} tokens reserved
                {active.state.cost > 0 && " · ~$" + active.state.cost.toFixed(4)}</small>
              <Trace entries={active.state.trace} />
            </>}
            {pending && <><p className="ai-question">{pending}</p><div className="ai-line"><span className="spinner" />{progress}
              <button className="ai-link" onClick={() => { setQuestion(old => old || pending); stop(); }}>Stop</button></div></>}
            {pageRequest && <section className="ai-research" role="group" aria-label="Read web result">
              <strong>Share page text with {config.provider}?</strong>
              <small>{pageRequest.url}</small>
              <small>Reads this page without cookies.{!host.nativeWeb && " Browser access to the site can remain granted."}</small>
              <div className="ai-line">
                <button className="ai-link" onClick={() => pageRequest.decide(false)}>Skip page</button>
                <button className="ai-link" onClick={() => pageRequest.decide(true)}>Read page</button>
              </div>
            </section>}
            {error && <div className="ai-error" role="alert">{error}</div>}
          </div>
          <div className="ai-compose">
            <form className="ai-line" onSubmit={e => { e.preventDefault(); void send(question, resume); }}>
              <textarea aria-label="Chat message" placeholder="Ask anything…"
                rows={2} maxLength={4000} value={question} onChange={e => { setResume(undefined); setQuestion(e.target.value); }}
                onKeyDown={e => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault(); void send(question, resume);
                  }
                }} />
              <button className="ai-send" disabled={!question.trim() || !!pending} aria-label="Send message"><Icon name="up" size={20} /></button>
            </form>
            {resume && <small>Resuming saved evidence. Adjust limits in Chat options and send to continue.</small>}
            <details ref={options}>
              <summary>Chat options</summary>
              <label className="ai-sharing"><input type="checkbox" checked={auto} disabled={!!pending}
                onChange={e => { setAuto(e.target.checked); writeJson(AUTO_CONTEXT, e.target.checked); }} />
                {offlineMode ? "Automatically share the open thread" : "Automatically share the open thread and search " + site.name}</label>
              <small>Recent chat can include earlier discussion details. Start a new chat to clear them.</small>
              {!offlineMode && <>
                <label className="ai-sharing"><input type="checkbox" checked={auto && allowResearch} disabled={!auto || !!pending}
                  onChange={e => { setAllowResearch(e.target.checked); writeJson(AUTO_RESEARCH, e.target.checked); }} />
                  Allow automatic deep research</label>
                <small>Requires automatic sharing. Research can browse public feeds, discussions{site.name === "Reddit" && " and profiles"} over multiple paid calls.</small>
              </>}
              {webAvailable && <>
                <label className="ai-sharing"><input type="checkbox" checked={web} disabled={!!pending}
                  onChange={e => changeWeb(e.target.checked)} /> Search the web with DuckDuckGo</label>
                {web && !pending && <small>Stays on until you turn it off. Page reads ask first. Searches may use recent questions and shared context. Snippets go to {config.provider}.{!host.nativeWeb && " Searches may appear in browser history."}</small>}
              </>}
              {mode === "page" && <label className="ai-sharing"><input type="checkbox" checked={onlyVisible}
                onChange={e => setOnlyVisible(e.target.checked)} /> Only cards in view</label>}
              {listing && !resume && <label className="ai-sharing"><input type="checkbox" checked={sharePage}
                onChange={e => setSharePage(e.target.checked)} /> Share this page only</label>}
              {listing && canResearch && !resume && <label className="ai-sharing"><input type="checkbox" checked={researchPage}
                disabled={!!pending} onChange={e => setResearchPage(e.target.checked)} /> Share this page and allow feed pagination during research</label>}
              {!offlineMode && !pending && <ResearchControls limits={resume?.limits ?? limits} change={value => {
                  if (resume) setResume({ ...resume, limits: value });
                  else { setLimits(value); writeJson(budgetKey, value); }
                }}
                runs={active && !active.limits.save ? [active, ...savedRuns().filter(r => r.id !== active.id)] : savedRuns()}
                open={run => {
                  if (run.state.result) setTurns(old => [...old.slice(-49), run.state.result!]);
                  else { setSharePage(false); setResume(run); setQuestion(run.state.question); setError(""); }
                }}
                forget={run => {
                  removeKey(archive + run.id);
                  if (active?.id === run.id) setActive(undefined);
                  if (resume?.id === run.id) setResume(undefined);
                  setLimits({ ...limits });
                }} />}
            </details>
            <small>{mode === "page" ? "Shares page details and " + (onlyVisible ? "visible" : "up to 100 loaded") +
              " titles and excerpts with " + config.provider + ". No extra browsing." :
              resume ? "Resumes research on " + site.name + " with " + config.provider + " using saved evidence." :
              "Sends " + (mode === "thread" ? "this post, loaded replies and " : "") + "recent chat to " + config.provider + "." +
              (webAvailable && web ? " Searches DuckDuckGo." : "") +
              (canResearch ? " May research " + site.name + " across multiple paid calls." :
                auto && !offlineMode && !web ? " May search " + site.name + " and share up to 3 related threads." : "")}</small>
          </div>
        </>}
      </>}
      {config && !settings && recommendations && <Recommendations
        key={JSON.stringify([account?.name, config.provider, config.base, config.model, personalizeRequest])}
        config={config} kind={recommendations} minimize={minimize} back={() => showRecommendations(undefined)} />}
    </dialog>
  </>;
}

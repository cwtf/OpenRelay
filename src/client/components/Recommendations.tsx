import { useEffect, useRef, useState } from "react";
import type { PostSummary } from "../../shared/api";
import { readerHost } from "../../hosts/reader";
import { useNav } from "../app/nav";
import { currentAccount } from "../lib/account";
import { completion, savedConfig, type AIConfig } from "../lib/ai";
import { fetchAbout, fetchAccount, fetchFeed, runAction } from "../lib/api";
import { compact } from "../lib/format";
import { mutedSet } from "../lib/muteState";
import { useMutedCommunities } from "../lib/muted";
import { usePersonalFeed } from "../lib/personalFeed";
import { FOR_YOU, prompts, recommend, styles, type Pick, type Plan } from "../lib/recommendations";
import { confirmedSubscriptions, refreshSubscriptions, useSubscriptions } from "../lib/subscriptions";
import { hiddenPosts } from "../lib/storage";
import { Avatar, updateAbout } from "../screens/FeedScreen";
import { Icon } from "./Icon";

function Suggestion({ pick, dismiss, minimize }: { pick: Pick; dismiss: () => void; minimize: () => void }) {
  const nav = useNav();
  const [open, setOpen] = useState(false);
  const [posts, setPosts] = useState<PostSummary[]>();
  const [busy, setBusy] = useState(false);
  const [joined, setJoined] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open || posts) return;
    let live = true;
    fetchFeed(pick.name, "hot", "day").then(page => {
      if (live) setPosts(page.posts.filter(p => !p.removed && !p.nsfw && !hiddenPosts.has(p.id)).slice(0, 3));
    }).catch(() => { if (live) setPosts([]); });
    return () => { live = false; };
  }, [open, posts, pick.name]);
  async function join() {
    setBusy(true);
    setError("");
    try {
      await runAction("subscribe", { action: "sub", sr: pick.name });
      setJoined(true);
      updateAbout(pick.name, { subscribed: true });
      void refreshSubscriptions();
    } catch (e) { setError(e instanceof Error ? e.message : "Could not join this subreddit."); }
    finally { setBusy(false); }
  }
  return <div className="ai-pick">
    <div className="ai-line">
      <button className="pick-name" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Avatar name={pick.name} src={pick.icon} />
        <span>r/{pick.name}{pick.members !== undefined && <small>{compact(pick.members)} members</small>}</span>
      </button>
      <button className="btn is-tonal" disabled={busy || joined} onClick={join}>
        <Icon name={joined ? "check" : "plus"} size={16} />{joined ? "Joined" : "Join"}</button>
    </div>
    <p>{pick.reason}</p>
    {error && <div className="ai-error" role="alert">{error}</div>}
    {open && <div className="pick-posts">
      {!posts ? <small>Loading posts…</small> : posts.length ? posts.map(post =>
        <button key={post.id} onClick={() => { minimize(); nav.openPost(post); }}>{post.title}</button>)
        : <small>No preview available.</small>}
    </div>}
    <div className="ai-line">
      <button className="ai-link" onClick={() => { minimize(); nav.openCommunity(pick.name); }}>Open community</button>
      {!joined && <button className="ai-link" onClick={dismiss}>Not interested</button>}
    </div>
  </div>;
}

type Result = { plan: Plan; count: number; question: string };
export function Recommendations({ kind, config, back, minimize }: {
  kind: keyof typeof prompts; config: AIConfig; back: () => void; minimize: () => void;
}) {
  const nav = useNav();
  const { account, prefs, update } = usePersonalFeed();
  const { items } = useSubscriptions();
  const muted = mutedSet(useMutedCommunities());
  const [question, setQuestion] = useState<string>(prompts[kind]);
  const [style, setStyle] = useState<string>(FOR_YOU);
  const [consent, setConsent] = useState(false);
  const [result, setResult] = useState<Result>();
  const [editing, setEditing] = useState(true);
  const [count, setCount] = useState(3);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const job = useRef<AbortController | null>(null);
  const log = useRef<HTMLDivElement>(null);
  const personal = kind === "personalize";
  const picks = result?.plan.picks.filter(p => !prefs.dismissed.includes(p.name.toLowerCase()) &&
    !muted.has(p.name.toLowerCase())) ?? [];
  useEffect(() => () => job.current?.abort(), []);
  async function send() {
    if (!consent || job.current || !question.trim() || !account) return;
    const controller = new AbortController();
    job.current = controller;
    const { signal } = controller;
    setConsent(false);
    setError("");
    setProgress("Checking your subscriptions…");
    try {
      const names = await confirmedSubscriptions();
      signal.throwIfAborted();
      const host = readerHost();
      const saved = savedConfig(await host.cloud!.secrets!.get("ai"));
      if (JSON.stringify(saved) !== JSON.stringify(config)) throw new Error("AI settings changed. Reopen chat.");
      const viewer = await fetchAccount();
      if (viewer?.fromPage || viewer?.name !== account || currentAccount()?.name !== account)
        throw new Error("Reddit account changed. Reload before sharing subscriptions.");
      const plan = await recommend(names, question.trim(), style, personal ? prefs : undefined,
        new Set([...muted, ...prefs.dismissed]), completion(host, config, signal),
        async name => (await fetchAbout(name)).about, signal, setProgress);
      signal.throwIfAborted();
      if (!plan.picks.length && (!personal || !(plan.topics.length || plan.boost.length || plan.less.length)))
        throw new Error("No new subreddits could be verified. Try another request or check your Reddit connection.");
      if (personal) update({ ...plan, focus: "" });
      setResult({ plan, count: names.length, question });
      setEditing(false);
      setCount(3);
      setQuestion("");
      log.current?.scrollTo({ top: 0 });
    } catch (e) {
      if (!signal.aborted) setError(e instanceof Error ? e.message : "Could not get recommendations.");
    } finally {
      job.current = null;
      setProgress("");
    }
  }
  return <>
    <div className="ai-log ai-recommend" ref={log}>
      <button className="ai-link" onClick={back}><Icon name="back" size={17} />Back to chat</button>
      {result && <p className="ai-question">{result.question}</p>}
      <strong>{personal ? result ? "Your feed is ready" : "Build your feed" : "Subreddits you might like"}</strong>
      {result ? <>
        <details><summary>Based on {result.count} subscriptions</summary>
          {result.plan.topics.join(" · ") || "Matched by community"}</details>
        {personal && <button className="btn is-primary" onClick={() => { minimize(); nav.switchCommunity(FOR_YOU); }}>
          View For you</button>}
        {!picks.length && <p>No new communities to show.</p>}
        {picks.slice(0, count).map(pick => <Suggestion key={pick.name} pick={pick} minimize={minimize}
          dismiss={() => update({ dismissed: [...prefs.dismissed, pick.name.toLowerCase()] })} />)}
        {picks.length > count && <button className="ai-link" onClick={() => setCount(count + 3)}>
          Show {Math.min(3, picks.length - count)} more<Icon name="chevronRight" size={16} /></button>}
      </> : <p>{personal ? "Describe what you want more or less of. Your choices apply to For you only." :
        "Choose a style and edit the request below. Joined, muted and dismissed communities are excluded."}</p>}
      {!account && <p>Sign in to Reddit to use subscriptions.</p>}
    </div>
    {!editing ? <button className="ai-link pick-again" onClick={() => setEditing(true)}>
      <Icon name="ai" size={17} />{personal ? "Refine this feed" : "Ask for other suggestions"}
    </button> : <form className="ai-compose" onSubmit={e => { e.preventDefault(); void send(); }}>
      {error && <div className="ai-error" role="alert">{error}</div>}
      {progress ? <div className="ai-line" role="status">{progress}
        <button className="ai-link" type="button" onClick={() => job.current?.abort()}>Stop</button></div> : <>
        <textarea aria-label="Chat message" rows={3} maxLength={2000} value={question}
          placeholder={personal ? "What should change in your feed?" : "What else would you like to explore?"}
          onChange={e => setQuestion(e.target.value)} />
        <label className="ai-sharing"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />
          Share my prompt and all current subreddit names{items.length ? " (" + items.length + " cached)" : ""}
          {personal ? ", plus feed topics and mix," : ""} with {config.provider} for this request.</label>
        <div className="ai-line">
          <select aria-label="Recommendation style" value={style} onChange={e => setStyle(e.target.value)}>
            {styles.map(option => <option key={option}>{option}</option>)}</select>
          <button className="ai-send" disabled={!account || !consent || !question.trim()} aria-label="Send message">
            <Icon name="up" size={20} /></button>
        </div>
        <small>Large lists use multiple AI calls. No posts or chat history are sent. Suggestions are checked on Reddit.</small>
      </>}
    </form>}
  </>;
}

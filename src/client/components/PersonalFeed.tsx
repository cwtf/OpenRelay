import { useState } from "react";
import { useNav } from "../app/nav";
import { usePersonalFeed, type PersonalPost } from "../lib/personalFeed";
import { mixes } from "../lib/recommendations";
import { useSubscriptions, refreshSubscriptions } from "../lib/subscriptions";
import { Icon } from "./Icon";

export function PersonalHeader() {
  const nav = useNav();
  const { account, prefs, update } = usePersonalFeed();
  const subs = useSubscriptions();
  const [open, setOpen] = useState(false);
  if (!account || subs.status === "signed-out") return <div className="feed-banner">Sign in to Reddit to use For you.</div>;
  if (subs.status === "error") return <div className="feed-banner">{subs.error}
    <button className="btn" onClick={() => void refreshSubscriptions()}>Retry</button></div>;
  if (!subs.items.length) return <div className="feed-banner">
    {subs.status === "ready" ? "Join a subreddit to start your feed." : "Loading subscriptions…"}</div>;
  return <div className="feed-banner personal-header">
    <div className="ai-line">
      <span>{prefs.picks.length ? prefs.mix : "Joined only"} · {subs.items.length} subscriptions</span>
      <button className="ai-link" aria-expanded={open} onClick={() => setOpen(!open)}><Icon name="tune" size={18} />Tune feed</button>
    </div>
    {!prefs.picks.length && !open && <button className="ai-link" onClick={nav.personalize}>
      <Icon name="ai" size={18} />Build my feed with AI</button>}
    {open && <>
      <strong>Community mix</strong>
      <div className="personal-choices">{mixes.map(mix =>
        <button key={mix} className="btn is-tonal" aria-pressed={(prefs.picks.length ? prefs.mix : "Joined only") === mix}
          disabled={!prefs.picks.length && mix !== "Joined only"} onClick={() => update({ mix })}>{mix}</button>)}</div>
      {!!prefs.topics.length && <><strong>Show more of</strong>
        <div className="personal-choices">{["", ...prefs.topics].map(focus =>
          <button className="btn is-tonal" aria-pressed={focus === prefs.focus} key={focus}
            onClick={() => update({ focus })}>{focus || "All topics"}</button>)}</div></>}
      <label className="ai-sharing"><input type="checkbox" checked={prefs.startup}
        onChange={e => update({ startup: e.target.checked })} />Open For you when Reddit Home starts</label>
      <button className="ai-link" onClick={nav.personalize}><Icon name="ai" size={18} />
        {prefs.picks.length ? "Refine with AI" : "Build my feed with AI"}</button>
      <button className="ai-link" onClick={() => { update(null); setOpen(false); }}>Reset personalization</button>
    </>}
  </div>;
}

export function FeedReason({ post }: { post: PersonalPost }) {
  const [open, setOpen] = useState(false);
  const { prefs, update } = usePersonalFeed();
  const name = post.subreddit.toLowerCase();
  if (!post.recommendation) return null;
  const { discovery, reason } = post.recommendation;
  return <div className="feed-reason">
    <button aria-expanded={open} onClick={() => setOpen(!open)}>
      <Icon name="ai" size={16} />{discovery ? "Discovery · " : ""}{reason}
    </button>
    {open && <div className="personal-choices">
      <button onClick={() => update({ promoted: [...new Set([...prefs.promoted, name])],
        reduced: prefs.reduced.filter(n => n !== name) })}>More from r/{post.subreddit}</button>
      <button onClick={() => update({ reduced: [...new Set([...prefs.reduced, name])],
        promoted: prefs.promoted.filter(n => n !== name) })}>Less from r/{post.subreddit}</button>
      {discovery && <button onClick={() => update({ dismissed: [...prefs.dismissed, name] })}>Don’t recommend again</button>}
    </div>}
  </div>;
}

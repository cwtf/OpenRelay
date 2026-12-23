import { defaults, type Limits, type Session } from "../lib/research";

export type Run = { id: string; state: Session; limits: Limits; updated: number };

export function Trace({ entries }: { entries: string[] }) {
  return <details className="ai-research">
    <summary>Research activity · {entries.length}</summary>
    <ol>{entries.map((entry, i) => <li key={i}>{entry}</li>)}</ol>
  </details>;
}

export function ResearchControls({ limits, change, runs, open, forget }: {
  limits: Limits; change(value: Limits): void; runs: Run[];
  open(run: Run): void; forget(run: Run): void;
}) {
  const number = (key: keyof Pick<Limits, "rounds" | "seconds" | "tokens" | "rate" | "usd">,
    label: string, min: number, max?: number) =>
    <label>{label}<input type="number" min={min} max={max} step={key === "usd" || key === "rate" ? "any" : 1}
      value={limits[key]} onChange={e => change({ ...limits, [key]: Number(e.target.value) })} /></label>;
  return <section className="ai-research">
    <details>
      <summary>Research settings · {limits.rounds} rounds · {limits.seconds}s</summary>
      <div className="ai-fields">
        {number("rounds", "Tool rounds", 2, 12)}
        {number("seconds", "Seconds per run", 1, 900)}
        {number("tokens", "Estimated tokens", 1, 500000)}
        {number("usd", "Estimated USD cap", 0)}
        {number("rate", "USD per 1M tokens", 0)}
      </div>
      <small>Use the highest input or output rate across your models. Zero disables the dollar cap.
        Estimates include reserved output and retries. Actual charges may differ.</small>
      <div className="ai-fields">
        {(["scout", "reviewer"] as const).map(key => <label key={key}>
          {key === "scout" ? "Scout model" : "Skeptic & reviewer"}
          <input maxLength={200} placeholder="Chat model" value={limits[key]}
            onChange={e => change({ ...limits, [key]: e.target.value })} />
        </label>)}
      </div>
      <small>Model IDs use your current provider. The chat model writes the draft.</small>
      <label><input type="checkbox" checked={limits.save}
        onChange={e => change({ ...limits, save: e.target.checked })} /> Save sessions on this device</label>
      <small>Includes questions, excerpts and activity. Saved sessions remain until deleted.</small>
      <button className="ai-link" onClick={() => change(defaults)}>Restore defaults</button>
    </details>
    <div className="ai-runs">{runs.map(run => <div className="ai-run" key={run.id}>
      <span>{run.state.question}<small>{run.state.rounds} rounds · ~{run.state.tokens} tokens</small></span>
      <button className="ai-link" onClick={() => open(run)}>{run.state.result ? "View" : "Resume"}</button>
      <button className="ai-link" onClick={() => forget(run)}>Delete</button>
    </div>)}</div>
  </section>;
}

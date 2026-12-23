import { useEffect, useId, useRef, useState } from "react";
import { composeMessage, writingActions, type WritingAction } from "../lib/composeMessage";
import { connectedCompletion, useTranslationSettings } from "./Translation";
import { Icon } from "./Icon";

type Options = {
  kind: "post" | "reply";
  context: string;
  text: string;
  setText: (value: string) => void;
  maxLength: number;
  enabled: boolean;
  disabled: boolean;
};

/** The toggle stays beside the scrollable formatting tools. Only the editor can publish. */
export function useWritingAssist({ kind, context, text, setText, maxLength, enabled, disabled }: Options) {
  const settings = useTranslationSettings();
  const provider = enabled ? settings?.provider : undefined;
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const job = useRef<AbortController | null>(null);
  const [open, setOpen] = useState(false);
  const [action, setAction] = useState<WritingAction>();
  const [tone, setTone] = useState("Friendly");
  const [language, setLanguage] = useState<string>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [suggestion, setSuggestion] = useState("");
  const [undo, setUndo] = useState<{ before: string; after: string }>();

  function clear() {
    job.current?.abort();
    job.current = null;
    setPending(false);
    setSuggestion("");
    setError("");
  }
  function close() {
    clear();
    setAction(undefined);
    setOpen(false);
  }
  // Typing, formatting, uploads and changing the title all invalidate earlier suggestions.
  useEffect(() => {
    close();
    return () => job.current?.abort();
  }, [text, kind, context, provider]);
  useEffect(() => {
    setUndo(previous => previous?.after === text ? previous : undefined);
  }, [text]);
  useEffect(() => {
    if (open) panel.current?.scrollIntoView({ block: "nearest" });
  }, [open, action, suggestion, error]);

  if (!provider || !settings) return { active: false, toggle: null, panel: null };
  const target = language ?? settings.prefs.language;
  const needsOption = action === "Translate" || action === "Tone";
  async function generate(next: WritingAction) {
    if (!provider || disabled || job.current) return;
    const controller = new AbortController();
    job.current = controller;
    setPending(true);
    setError("");
    try {
      const complete = await connectedCompletion(provider, controller.signal);
      const value = await composeMessage(complete, {
        action: next, draft: text, kind, context, tone, language: target || navigator.language, maxLength,
      });
      if (!controller.signal.aborted) setSuggestion(value);
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "Couldn’t generate a suggestion.");
    } finally {
      if (job.current === controller) {
        job.current = null;
        setPending(false);
      }
    }
  }
  const toggle = <button type="button" className="btn is-tonal assist-toggle" disabled={disabled && !open}
    aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => open ? close() : setOpen(true)}>
    <Icon name="sparkle" />AI Assist
  </button>;
  const controls = open ? <div id={id} className="writing-assist" ref={panel}>
    <div className="assist-choices" role="group" aria-label="Writing actions">
      {writingActions.map(next => <button type="button" key={next} aria-pressed={next === action}
        disabled={disabled || pending || (!text.trim() && !(next === "Draft" && context.trim()))}
        onClick={() => {
          clear();
          setAction(next);
          if (next !== "Tone" && next !== "Translate") void generate(next);
        }}>{next}</button>)}
    </div>
    {needsOption && <div className="assist-row">
      {action === "Tone" ? <select aria-label="Writing tone" value={tone} disabled={pending}
        onChange={event => { clear(); setTone(event.target.value); }}>
        {["Friendly", "Professional", "Casual"].map(value => <option key={value}>{value}</option>)}
      </select> : <select aria-label="Target language" value={target} disabled={pending}
        onChange={event => { clear(); setLanguage(event.target.value); }}>
        {settings.languageOptions.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
      </select>}
      {!suggestion && !pending && <button type="button" className="btn is-tonal" disabled={disabled}
        onClick={() => void generate(action)}>Generate</button>}
    </div>}
    {!pending && !suggestion && <div className="assist-hint">
      {!text.trim() && "Type a few notes in the editor. "}
      Actions send your draft to {settings.providerName}.
      {context.trim() && (kind === "post" ? " Draft also shares the title." : " Draft also shares the quoted text.")}
    </div>}
    {pending && <div className="assist-row" role="status">
      Writing…<button type="button" className="btn is-text" onClick={clear}>Stop</button>
    </div>}
    {error && <div role="alert">{error}</div>}
    {suggestion && !pending && action && <>
      <div className="assist-label"><Icon name="sparkle" size={16} />Suggestion</div>
      <div className="assist-result" dir="auto" aria-live="polite">{suggestion}</div>
      <div className="assist-row">
        <button type="button" className="btn is-text" onClick={close}>Discard</button>
        <button type="button" className="btn is-text" disabled={disabled} onClick={() => void generate(action)}>
          <Icon name="refresh" />Regenerate
        </button>
        <button type="button" className="btn" disabled={disabled} onClick={() => {
          setUndo({ before: text, after: suggestion });
          setText(suggestion);
          close();
        }}><Icon name="check" />Apply</button>
      </div>
    </>}
  </div> : undo && undo.after === text ? <div className="assist-row assist-hint" role="status">
    Suggestion applied
    <button type="button" className="btn is-text" disabled={disabled}
      onClick={() => { setText(undo.before); setUndo(undefined); }}>Undo</button>
  </div> : null;
  return { active: open, toggle, panel: controls };
}

import { useEffect, useState } from "react";
import { useNav } from "../app/nav";
import { Icon, type IconName } from "../components/Icon";
import { BottomBar, ScreenHeader } from "../components/Relay";
import { Sheet } from "../components/Sheet";
import { Segmented } from "../components/SettingsSheet";
import { site } from "../lib/api";
import { hueOf, plural } from "../lib/format";
import { copyText, toast } from "../lib/platform";
import {
  applyMuteSync,
  canUseSiteMutes,
  isMuted,
  loadSiteMutes,
  muteCommunity,
  mutedCommunities,
  planMuteSync,
  replaceMuted,
  setMuteMode,
  unmuteCommunity,
  useMuteMode,
  useMutedCommunities,
  validMuteName,
  type MuteMode,
} from "../lib/muted";
import {
  cleanMuteName,
  muteKey,
  mutedChanges,
  mutedText,
  parseMuted,
  parseMutedText,
  withMuted,
  withoutMuted,
} from "../lib/muteState";
import type { SiteMutePlan } from "../lib/syncState";

type SiteList = { names: string[]; partial: boolean };

const modeHint = (mode: MuteMode): string =>
  mode === "site"
    ? `${site.name}'s own list for your account. ${site.name} hides these only from Popular, All and recommendations; OpenRelay hides them from every feed but their own.`
    : mode === "sync"
      ? `This device's list and ${site.name}'s, kept in step: Sync now copies changes made on either side to the other.`
      : "Their posts are left out of every feed but their own. Kept only on this device.";

/** Settings → Muted communities: the list, a field to add one, and Edit as text. */
export const MutedScreen = () => {
  const nav = useNav();
  const local = useMutedCommunities();
  const mode = useMuteMode();
  const [remote, setRemote] = useState<SiteList | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");

  const load = () => {
    setBusy(true);
    return loadSiteMutes()
      .then((list) => {
        setRemote(list);
        return list;
      })
      .catch((failure: unknown) => {
        setError(failure instanceof Error ? failure.message : String(failure));
        return null;
      })
      .finally(() => setBusy(false));
  };
  useEffect(() => {
    setRemote(null);
    setError("");
    if (mode !== "local") void load();
  }, [mode]);

  // Synced, the list shows what only the site has too, until the next sync.
  const muted =
    mode === "sync" && remote ? parseMuted([...local, ...remote.names]) : local;
  const where = (name: string): string => {
    if (mode !== "sync" || !remote) return "";
    const there = remote.names.some((item) => muteKey(item) === muteKey(name));
    const here = local.some((item) => muteKey(item) === muteKey(name));
    return here && there ? "" : here ? "This device" : `${site.name} only`;
  };
  // Mutes made here reach the site in the background; the tags follow at once.
  const changedThere = (name: string, on: boolean) =>
    setRemote((list) =>
      list && mode !== "local" && !name.includes("@")
        ? { ...list, names: on ? withMuted(list.names, name) : withoutMuted(list.names, name) }
        : list,
    );

  const syncNow = async () => {
    const list = await load();
    if (!list) return;
    const plan = planMuteSync(list);
    if (!plan.muteThere.length && !plan.unmuteThere.length && !plan.addedHere.length && !plan.removedHere.length) {
      await applyMuteSync(plan, list.names);
      return toast(`In step with ${site.name}`);
    }
    nav.openSheet((onClosed) => (
      <SyncMutedSheet
        plan={plan}
        onSync={async () => {
          setBusy(true);
          const failed = await applyMuteSync(plan, list.names);
          toast(
            failed.length
              ? `${site.name} refused ${failed.map(site.communityLabel).join(", ")}`
              : `Synced with ${site.name}`,
          );
          await load();
        }}
        onClosed={onClosed}
      />
    ));
  };

  const add = () => {
    const name = cleanMuteName(draft);
    if (!name) return;
    if (!validMuteName(name))
      return setError(`${site.communityLabel(name)} isn't a community name.`);
    if (isMuted(name)) return setError(`${site.communityLabel(name)} is already muted.`);
    muteCommunity(name);
    changedThere(name, true);
    setDraft("");
    toast(`Muted ${site.communityLabel(name)}`);
  };

  return (
    <>
      <ScreenHeader
        title="Muted communities"
        subtitle={
          (muted.length ? `${muted.length} on ${site.name}` : `None on ${site.name}`) +
          (busy ? ` · Loading ${site.name}'s list…` : "")
        }
      />
      <div className="scroller">
        {canUseSiteMutes() ? (
          <div className="muted-mode">
            <Segmented
              label="Which list"
              value={mode}
              onChange={setMuteMode}
              options={[
                { value: "local", label: "This device" },
                { value: "site", label: site.name },
                { value: "sync", label: "Both, synced" },
              ]}
            />
          </div>
        ) : null}
        <form
          className="drawer-search user-go muted-add"
          onSubmit={(event) => {
            event.preventDefault();
            add();
          }}
        >
          <Icon name="block" size={20} />
          <input
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
              setError("");
            }}
            placeholder={site.communityLabel("community")}
            aria-label="Community to mute"
            aria-invalid={error ? true : undefined}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="done"
          />
          <button type="submit" className="btn is-tonal" disabled={!cleanMuteName(draft)}>
            Mute
          </button>
        </form>
        <p className="sub-hint source-hint" role={error ? "alert" : undefined}>
          {error ||
            modeHint(mode) +
              (remote?.partial
                ? ` ${site.name} listed only part of its list, so syncing adds but never removes.`
                : "")}
        </p>
        {muted.length ? (
          <div className="friends-list">
            {muted.map((name) => (
              <div className="friend-row" key={name}>
                <button
                  type="button"
                  className="friend-main"
                  data-ripple
                  onClick={() => nav.openCommunity(name)}
                >
                  <span
                    className="avatar"
                    style={{ ["--hue" as string]: hueOf(name.toLowerCase()) }}
                    aria-hidden
                  >
                    {name.slice(0, 1)}
                  </span>
                  <span className="label">{site.communityLabel(name)}</span>
                </button>
                {where(name) ? <span className="muted-where">{where(name)}</span> : null}
                <button
                  type="button"
                  className="icon-btn friend-remove"
                  data-ripple
                  aria-label={`Unmute ${site.communityLabel(name)}`}
                  title="Unmute"
                  onClick={() => {
                    unmuteCommunity(name);
                    changedThere(name, false);
                    toast(`Unmuted ${site.communityLabel(name)}`);
                  }}
                >
                  <Icon name="removeCircle" />
                </button>
              </div>
            ))}
          </div>
        ) : (
          <div className="feed-state">
            <div className="glyph">
              <Icon name="block" size={30} />
            </div>
            <strong>Nothing muted</strong>
            <span>
              Add a community above, or choose Mute in a post's or community's menu.
            </span>
          </div>
        )}
      </div>
      <BottomBar
        actions={[
          ...(mode === "local"
            ? []
            : [
                {
                  icon: "refresh" as const,
                  label: mode === "sync" ? "Sync now" : "Refresh",
                  disabled: busy,
                  onClick: () => void (mode === "sync" ? syncNow() : load()),
                },
              ]),
          // Showing the site's list, it's changed one community at a time.
          ...(mode === "site"
            ? []
            : [{ icon: "edit" as const, label: "Edit as text", onClick: nav.openMutedText }]),
        ]}
      />
    </>
  );
};

/** What Sync now will change on each side, asked before it's done. */
const SyncMutedSheet = ({
  plan,
  onSync,
  onClosed,
}: {
  plan: SiteMutePlan;
  onSync: () => Promise<void>;
  onClosed: () => void;
}) => {
  const names = (list: string[]) => list.map(site.communityLabel).join(", ");
  const rows: [IconName, string, string][] = [];
  if (plan.muteThere.length)
    rows.push(["plus", `Mute on ${site.name}: ${names(plan.muteThere)}`, "is-added"]);
  if (plan.unmuteThere.length)
    rows.push(["removeCircle", `Unmute on ${site.name}: ${names(plan.unmuteThere)}`, "is-removed"]);
  if (plan.addedHere.length)
    rows.push(["plus", `Mute here: ${names(plan.addedHere)}`, "is-added"]);
  if (plan.removedHere.length)
    rows.push(["removeCircle", `Unmute here: ${names(plan.removedHere)}`, "is-removed"]);
  return (
    <Sheet title={`Sync with ${site.name}?`} onClosed={onClosed}>
      {(close) => (
        <div className="composer">
          <ul className="saved-text-changes">
            {rows.map(([icon, label, tone]) => (
              <li key={label} className={tone}>
                <span className="glyph" aria-hidden>
                  <Icon name={icon} size={16} />
                </span>
                {label}
              </li>
            ))}
          </ul>
          <div className="row-actions">
            <span className="grow" />
            <button type="button" className="btn is-text" onClick={close}>
              Cancel
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                close();
                void onSync();
              }}
            >
              Sync
            </button>
          </div>
        </div>
      )}
    </Sheet>
  );
};

type Changes = ReturnType<typeof mutedChanges>;

/** What saving the text changes, asked before the list is replaced. */
const SaveMutedSheet = ({
  changes,
  onSave,
  onClosed,
}: {
  changes: Changes;
  onSave: () => void;
  onClosed: () => void;
}) => {
  const rows: [IconName, string, string][] = [];
  if (changes.added) rows.push(["plus", `${changes.added} muted`, "is-added"]);
  if (changes.removed) rows.push(["removeCircle", `${changes.removed} unmuted`, "is-removed"]);
  return (
    <Sheet title="Save these changes?" onClosed={onClosed}>
      {(close) => (
        <div className="composer">
          <ul className="saved-text-changes">
            {rows.map(([icon, label, tone]) => (
              <li key={label} className={tone}>
                <span className="glyph" aria-hidden>
                  <Icon name={icon} size={16} />
                </span>
                {label}
              </li>
            ))}
          </ul>
          <div className="row-actions">
            <span className="grow" />
            <button type="button" className="btn is-text" onClick={close}>
              Keep editing
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                onSave();
                close();
              }}
            >
              Save
            </button>
          </div>
        </div>
      )}
    </Sheet>
  );
};

/** The muted list as plain text, one community per line: to paste in or copy out many at once. */
export const MutedTextScreen = () => {
  const nav = useNav();
  const muted = useMutedCommunities();
  const [text, setText] = useState(() => mutedText(mutedCommunities()));
  const result = parseMutedText(text, validMuteName);
  const changes = mutedChanges(muted, result.names);
  const changed = changes.added || changes.removed;
  const summary = [
    plural(result.names.length, "community", "communities"),
    result.errors.length
      ? `${plural(result.errors.length, "line")} to fix`
      : [changes.added ? `${changes.added} added` : "", changes.removed ? `${changes.removed} removed` : ""]
          .filter(Boolean)
          .join(", "),
  ]
    .filter(Boolean)
    .join(" · ");

  const save = () =>
    nav.openSheet((onClosed) => (
      <SaveMutedSheet
        changes={changes}
        onSave={() => {
          replaceMuted(result.names);
          toast("Muted communities updated");
          nav.back();
        }}
        onClosed={onClosed}
      />
    ));

  return (
    <>
      <header className="appbar is-static is-raised">
        <button
          type="button"
          className="icon-btn"
          data-ripple
          aria-label="Close without saving"
          onClick={nav.back}
        >
          <Icon name="close" />
        </button>
        <div className="appbar-title">
          <span className="name">Edit as text</span>
          <span className="sub">{summary}</span>
        </div>
        <button
          type="button"
          className="btn"
          disabled={!!result.errors.length || !changed}
          onClick={save}
        >
          Save
        </button>
      </header>
      <div className="scroller saved-text">
        <p className="saved-sheet-note">
          <Icon name="info" size={20} />
          <span>
            One community per line, with or without <code>{site.communityLabel("")}</code> in
            front. Blank lines are skipped. Muted on {site.name} only.
          </span>
        </p>
        <textarea
          className="saved-text-field"
          aria-label="Muted communities, one per line"
          value={text}
          onChange={(event) => setText(event.target.value)}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          wrap="off"
        />
        {result.errors.length || result.repeats.length ? (
          <ul className="saved-text-problems" role="status">
            {result.errors.map((line) => (
              <li key={`e${line}`} className="is-error">
                <Icon name="spam" size={18} />
                Line {line} isn't a community name. Fix or delete it to save.
              </li>
            ))}
            {result.repeats.map(([line, first]) => (
              <li key={`r${line}`}>
                <Icon name="copy" size={18} />
                Line {line} repeats line {first}; it's kept once.
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      <BottomBar
        actions={[
          { icon: "copy", label: "Copy all", onClick: () => void copyText(text, "List copied") },
          {
            icon: "refresh",
            label: "Undo changes",
            disabled: text === mutedText(muted),
            onClick: () => setText(mutedText(muted)),
          },
        ]}
      />
    </>
  );
};

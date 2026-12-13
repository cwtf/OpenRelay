import { useEffect, useState } from "react";
import { useNav } from "../app/nav";
import { Icon, type IconName } from "../components/Icon";
import { BottomBar, ScreenHeader } from "../components/Relay";
import { Sheet, SheetItem } from "../components/Sheet";
import { site } from "../lib/api";
import { useAccount } from "../lib/account";
import { lastSynced } from "../lib/cloudSync";
import { hueOf, plural } from "../lib/format";
import { copyText, toast } from "../lib/platform";
import {
  importMuted,
  isMuted,
  muteCommunity,
  mutedCommunities,
  otherMuteLists,
  replaceMuted,
  syncMutes,
  syncsWithSite,
  unmuteCommunity,
  useMuteSync,
  useMutedCommunities,
  validMuteName,
  type MuteList,
} from "../lib/muted";
import {
  cleanMuteName,
  muteKey,
  mutedChanges,
  mutedText,
  parseMutedText,
} from "../lib/muteState";

/** Settings → Muted communities: the account's list, a field to add one, import and Edit as text. */
export const MutedScreen = () => {
  const nav = useNav();
  const muted = useMutedCommunities();
  const sync = useMuteSync();
  const account = useAccount();
  const synced = syncsWithSite();
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");

  // Opening the screen reads Reddit's list again, so changes made there show.
  useEffect(() => {
    void syncMutes();
  }, [account?.name]);

  const waiting = new Set(sync.waiting.mute.map(muteKey));
  const waitingCount = synced ? sync.waiting.mute.length + sync.waiting.unmute.length : 0;
  const tag = (name: string): string =>
    !synced ? "" : name.includes("@") ? "OpenRelay only" : waiting.has(muteKey(name)) ? "Waiting" : "";

  const hint = !synced
    ? account
      ? `Their posts are left out of every feed but their own. Kept on this device for ${site.userLabel(account.name)}.`
      : "Their posts are left out of every feed but their own. Kept on this device while signed out; each account you sign in with has its own list."
    : sync.error
      ? `${site.name} couldn't be reached: ${sync.error} Mutes work here now and are sent on the next sync.`
      : `Kept in step with ${site.name} for ${site.userLabel(account!.name)}. ${site.name} hides these only from Popular, All and recommendations; OpenRelay hides them from every feed but their own.` +
        (sync.partial ? ` ${site.name} listed only part of its list, so syncing adds but never removes.` : "");

  const add = () => {
    const name = cleanMuteName(draft);
    if (!name) return;
    if (!validMuteName(name))
      return setError(`${site.communityLabel(name)} isn't a community name.`);
    if (isMuted(name)) return setError(`${site.communityLabel(name)} is already muted.`);
    muteCommunity(name);
    setDraft("");
    toast(`Muted ${site.communityLabel(name)}`);
  };

  const others = otherMuteLists();

  return (
    <>
      <ScreenHeader
        title="Muted communities"
        subtitle={
          (muted.length ? plural(muted.length, "community", "communities") : "None") +
          (sync.busy
            ? ` · Syncing with ${site.name}…`
            : waitingCount
              ? ` · ${waitingCount} waiting for ${site.name}`
              : synced && sync.at
                ? ` · ${lastSynced(sync.at)}`
                : "")
        }
      />
      <div className="scroller">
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
        <p className="sub-hint source-hint" role={error || sync.error ? "alert" : undefined}>
          {error || hint}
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
                {tag(name) ? <span className="muted-where">{tag(name)}</span> : null}
                <button
                  type="button"
                  className="icon-btn friend-remove"
                  data-ripple
                  aria-label={`Unmute ${site.communityLabel(name)}`}
                  title="Unmute"
                  onClick={() => {
                    unmuteCommunity(name);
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
          ...(synced
            ? [
                {
                  icon: "refresh" as const,
                  label: "Sync now",
                  disabled: sync.busy,
                  onClick: () => void syncMutes(),
                },
              ]
            : []),
          ...(others.length
            ? [
                {
                  icon: "download" as const,
                  label: "Import",
                  onClick: () =>
                    nav.openSheet((onClosed) => (
                      <ImportMutedSheet lists={others} synced={synced} onClosed={onClosed} />
                    )),
                },
              ]
            : []),
          { icon: "edit" as const, label: "Edit as text", onClick: nav.openMutedText },
        ]}
      />
    </>
  );
};

/** Another account's list (or the signed-out one), added to this one only when picked. */
const ImportMutedSheet = ({
  lists,
  synced,
  onClosed,
}: {
  lists: MuteList[];
  synced: boolean;
  onClosed: () => void;
}) => (
  <Sheet title="Import muted communities" onClosed={onClosed}>
    {(close) => (
      <>
        <p className="sheet-text">
          Adds another list's communities to this one
          {synced ? ` and mutes them on ${site.name} too` : ""}. The other list stays as it is.
        </p>
        {lists.map((list) => (
          <SheetItem
            key={list.account}
            icon={list.account ? "accountCircle" : "user"}
            label={list.account ? site.userLabel(list.account) : "Signed out"}
            hint={plural(list.names.length, "community", "communities")}
            onClick={() => {
              const added = importMuted(list.names);
              toast(added ? `Imported ${plural(added, "community", "communities")}` : "Nothing new to import");
              close();
            }}
          />
        ))}
      </>
    )}
  </Sheet>
);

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

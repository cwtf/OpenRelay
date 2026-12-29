import { useEffect, useState, useSyncExternalStore } from "react";
import { readerHost } from "../../hosts/reader";
import type { InboxNotifications } from "../../hosts/types";
import { COMMENT_SORTS, type Prefs } from "../../shared/api";
import { usePrefs } from "../app/prefs";
import { useNav } from "../app/nav";
import { canSwitchAccounts } from "../lib/accounts";
import { AccountsSheet } from "./AccountSheets";
import { sortLabel } from "../lib/format";
import { openUrl, toast } from "../lib/platform";
import {
  checkForUpdates,
  type UpdateCheck,
  type UpdatePlatform,
} from "../lib/updates";
import { useCopySummary } from "../lib/savedMediaStore";
import { readPosts } from "../lib/storage";
import { site } from "../lib/api";
import { useMutedCommunities } from "../lib/muted";
import { SERVICE, cloudServices, lastSynced, useCloudSync } from "../lib/cloudSync";
import { Icon, type IconName } from "./Icon";
import { Sheet, SheetItem } from "./Sheet";
import { useTranslationSettings } from "./Translation";

type Option<T extends string> = { value: T; label: string; icon?: IconName };

export const Segmented = <T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: Option<T>[];
  onChange: (value: T) => void;
  label: string;
}) => (
  <div className="segmented" role="radiogroup" aria-label={label}>
    {options.map((option) => (
      <button
        key={option.value}
        type="button"
        role="radio"
        aria-checked={value === option.value}
        className={value === option.value ? "is-selected" : ""}
        onClick={() => onChange(option.value)}
      >
        {option.icon ? (
          <Icon name={value === option.value ? "check" : option.icon} />
        ) : null}
        {option.label}
      </button>
    ))}
  </div>
);

export const Toggle = ({
  icon,
  label,
  hint,
  value,
  onChange,
}: {
  icon?: IconName;
  label: string;
  hint?: string;
  value: boolean;
  onChange: (value: boolean) => void;
}) => (
  <button
    type="button"
    className="setting"
    role="switch"
    aria-checked={value}
    data-ripple
    onClick={() => onChange(!value)}
    style={{ width: "100%" }}
  >
    {icon ? <Icon name={icon} /> : null}
    <span className="label">
      {label}
      {hint ? <small>{hint}</small> : null}
    </span>
    <span className={`switch${value ? " is-on" : ""}`} aria-hidden />
  </button>
);

const selectStyle = {
  background: "var(--surface-2)",
  border: "1px solid var(--outline)",
  borderRadius: 10,
  padding: "8px 10px",
} as const;

/**
 * Inbox notifications, kept by the host (the Android app), not in prefs: it
 * checks the inboxes itself in the background and asks for the permission.
 */
const InboxNotificationsToggle = ({
  notifications,
}: {
  notifications: InboxNotifications;
}) => {
  const [enabled, setEnabled] = useState(false);
  const [declined, setDeclined] = useState(false);
  useEffect(() => {
    let live = true;
    notifications
      .enabled()
      .then((value) => live && setEnabled(value))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [notifications]);
  const change = async (value: boolean) => {
    try {
      if (!value) {
        await notifications.disable();
        setEnabled(false);
        return;
      }
      const answer = await notifications.enable();
      setEnabled(answer === "granted");
      setDeclined(answer === "declined");
    } catch {
      setEnabled(await notifications.enabled().catch(() => false));
    }
  };
  return (
    <Toggle
      label="Inbox notifications"
      hint={
        declined
          ? "Allow notifications for OpenRelay in Android's settings first"
          : "Replies, mentions and messages on Reddit and your Lemmy instances. Checked about every 15 minutes, or less often to save battery. Nothing is marked read"
      }
      value={enabled}
      onChange={(value) => void change(value)}
    />
  );
};

const VERSION = __OPENRELAY_VERSION__;

const updatePlatform = (): UpdatePlatform => {
  const host = readerHost().name;
  if (host === "android") return "android";
  if (host === "electron") return "desktop";
  return /Firefox\//.test(navigator.userAgent) ? "firefox" : "chrome";
};

type UpdateState =
  | { status: "idle" | "checking" | "failed" }
  | UpdateCheck;

/**
 * Asks GitHub for the latest release, only when pressed. A newer one turns
 * the row into a link to this platform's package.
 */
const CheckForUpdates = () => {
  const [state, setState] = useState<UpdateState>({ status: "idle" });
  const check = async () => {
    setState({ status: "checking" });
    try {
      setState(
        await checkForUpdates(
          VERSION,
          updatePlatform(),
          /Windows/.test(navigator.userAgent),
        ),
      );
    } catch {
      setState({ status: "failed" });
    }
  };
  const hint =
    state.status === "checking"
      ? "Checking GitHub…"
      : state.status === "failed"
        ? "Couldn't reach GitHub. Try again later"
        : state.status === "current"
          ? `Version ${VERSION} is the latest`
          : state.status === "available"
            ? `Version ${state.latest} is out (you have ${VERSION}). Tap to download it`
            : `Version ${VERSION}. Asks GitHub for the latest release`;
  return (
    <button
      type="button"
      className="sheet-item"
      data-ripple
      disabled={state.status === "checking"}
      onClick={() =>
        state.status === "available" ? openUrl(state.url) : void check()
      }
    >
      <Icon name={state.status === "available" ? "download" : "refresh"} />
      <span className="label">
        {state.status === "available" ? "Update available" : "Check for updates"}
        <span className="hint" aria-live="polite">
          {hint}
        </span>
      </span>
    </button>
  );
};

type PaneMode = Prefs["paneModePortrait"];

/** Relay's tabletModes list: Auto, Single Pane, Dual Pane. */
const PaneSelect = ({
  label,
  value,
  onChange,
}: {
  label: string;
  value: PaneMode;
  onChange: (value: PaneMode) => void;
}) => (
  <select
    aria-label={label}
    value={value}
    onChange={(event) => onChange(event.target.value as PaneMode)}
    style={selectStyle}
  >
    <option value="auto">Auto</option>
    <option value="single">Single Pane</option>
    <option value="dual">Dual Pane</option>
  </select>
);

const ClearReadSheet = ({ onClosed }: { onClosed: () => void }) => (
  <Sheet title="Clear read history?" onClosed={onClosed}>
    {(close) => (
      <>
        <SheetItem
          icon="trash"
          label="Clear read history"
          hint="Every post shows as unread again"
          onClick={() => {
            close();
            readPosts.clear();
            toast("Read history cleared");
          }}
        />
        <SheetItem icon="close" label="Cancel" onClick={close} />
      </>
    )}
  </Sheet>
);

export const SettingsSheet = ({ onClosed }: { onClosed: () => void }) => {
  const { prefs, update } = usePrefs();
  const muted = useMutedCommunities();
  const sync = useCloudSync();
  const copies = useCopySummary();
  const translation = useTranslationSettings();
  useSyncExternalStore(readPosts.subscribe, readPosts.getVersion);
  const readCount = readPosts.size;
  const set =
    <K extends keyof Prefs>(key: K) =>
    (value: Prefs[K]) =>
      update({ [key]: value } as Partial<Prefs>);
  const notifications = readerHost().notifications;
  const nav = useNav();

  return (
    <Sheet title="Settings" onClosed={onClosed}>
      {(close) => (
        <>
          <div className="sheet-section">Theme</div>
          <Segmented
            label="Theme"
            value={prefs.theme}
            onChange={set("theme")}
            options={[
              { value: "system", label: "Auto" },
              { value: "light", label: "Light" },
              { value: "dark", label: "Dark" },
              { value: "black", label: "Black" },
            ]}
          />

          <div className="sheet-section">Feed layout</div>
          <div
            className="sheet-grid"
            role="radiogroup"
            aria-label="Feed layout"
          >
            {(
              [
                { value: "cards", label: "Cards", icon: "cards" },
                { value: "compact", label: "Compact", icon: "compact" },
                { value: "list", label: "List", icon: "list" },
              ] as const
            ).map((option) => (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={prefs.layout === option.value}
                className={`tile${prefs.layout === option.value ? " is-selected" : ""}`}
                data-ripple
                onClick={() => update({ layout: option.value })}
              >
                <Icon name={option.icon} size={28} />
                {option.label}
              </button>
            ))}
          </div>
          <Toggle
            label="Thumbnails"
            hint="Show previews in compact and list layouts"
            value={prefs.showThumbnails}
            onChange={set("showThumbnails")}
          />
          <Toggle
            label="Compact crossposts"
            hint="Link to the original post instead of showing its card"
            value={prefs.compactCrossposts}
            onChange={set("compactCrossposts")}
          />

          <div className="sheet-section">Read posts</div>
          <Toggle
            label="Hide read posts"
            hint="In every feed. A feed's Hide read button changes it for that feed"
            value={prefs.hideRead}
            onChange={set("hideRead")}
          />
          <Toggle
            label="Mark read when opening media"
            hint="Mark a post as read when you open its image, gallery, video or GIF"
            value={prefs.markReadOnMediaOpen}
            onChange={set("markReadOnMediaOpen")}
          />
          <Toggle
            label="Mark read on scroll"
            hint="Also mark posts read once you scroll past them"
            value={prefs.markReadOnScroll}
            onChange={set("markReadOnScroll")}
          />
          <button
            type="button"
            className="sheet-item"
            data-ripple
            disabled={!readCount}
            onClick={() => {
              close();
              nav.openSheet((onClearClosed) => (
                <ClearReadSheet onClosed={onClearClosed} />
              ));
            }}
          >
            <Icon name="trash" />
            <span className="label">
              Clear read history
              <span className="hint">
                {readCount
                  ? `${readCount.toLocaleString()} ${readCount === 1 ? "post" : "posts"} on this device`
                  : "No read posts on this device"}
              </span>
            </span>
          </button>

          <div className="sheet-section">Muted communities</div>
          <button
            type="button"
            className="sheet-item"
            data-ripple
            onClick={() => {
              close();
              nav.openMuted();
            }}
          >
            <Icon name="block" />
            <span className="label">
              Muted communities
              <span className="hint">
                {muted.length
                  ? `${muted.length} on ${site.name}, left out of feeds other than their own`
                  : `None on ${site.name}. Add some here, or mute one from a post's or community's menu`}
              </span>
            </span>
          </button>

          <div className="sheet-section">Saved GIFs and images</div>
          <Toggle
            label="Keep local copies"
            hint="Download new stars up to 10 MB each. Turning this off keeps existing copies."
            value={prefs.keepSavedCopies}
            onChange={set("keepSavedCopies")}
          />
          <button type="button" className="sheet-item" data-ripple
            disabled={!copies.missing || !!copies.progress} onClick={copies.download}>
            <Icon name="download" />
            <span className="label">
              {copies.progress || copies.action}
              <span className="hint">{copies.summary}</span>
            </span>
          </button>

          {cloudServices().length ? (
            <>
              <div className="sheet-section">Sync</div>
              <button
                type="button"
                className="sheet-item"
                data-ripple
                onClick={() => {
                  close();
                  nav.openSync();
                }}
              >
                <Icon name="cloudSync" />
                <span className="label">
                  Sync across devices
                  <span className="hint">
                    {sync.provider
                      ? `${SERVICE[sync.provider].name} · ${lastSynced(sync.lastSyncedAt)}`
                      : "Not connected. Keep saved GIFs and images the same everywhere"}
                  </span>
                </span>
                <Icon name="chevronRight" size={20} />
              </button>
            </>
          ) : null}

          <div className="sheet-section">Single or dual pane</div>
          <label className="setting">
            <span className="label">
              Portrait
              <small>Auto shows posts beside the feed from 840px wide</small>
            </span>
            <PaneSelect
              label="Portrait"
              value={prefs.paneModePortrait}
              onChange={set("paneModePortrait")}
            />
          </label>
          <label className="setting">
            <span className="label">
              Landscape
              <small>Auto shows posts beside the feed from 600px wide</small>
            </span>
            <PaneSelect
              label="Landscape"
              value={prefs.paneModeLandscape}
              onChange={set("paneModeLandscape")}
            />
          </label>

          <div className="sheet-section">Text size</div>
          <div className="range">
            <Icon name="text" size={18} />
            <input
              type="range"
              min={0.85}
              max={1.3}
              step={0.05}
              value={prefs.textScale}
              aria-label="Text size"
              onChange={(event) =>
                update({ textScale: Number(event.target.value) })
              }
            />
            <span
              style={{
                width: 42,
                textAlign: "right",
                fontVariantNumeric: "tabular-nums",
              }}
            >
              {Math.round(prefs.textScale * 100)}%
            </span>
          </div>
          <div className="text-preview">
            Comments and posts use this size. Pick whatever is most comfortable
            for long threads.
          </div>

          {translation ? (
            <>
              <div className="sheet-section">Translation</div>
              <label className="setting">
                <span className="label">Translate to</span>
                <select
                  aria-label="Translate to"
                  value={translation.prefs.language}
                  onChange={(event) => translation.update({ language: event.target.value })}
                  style={{ ...selectStyle, maxWidth: "65%" }}
                >
                  {translation.languageOptions.map(({ value, label }) => (
                    <option key={value} value={value}>{label}</option>
                  ))}
                </select>
              </label>
              <Toggle
                label="Show original alongside translation"
                value={translation.prefs.both}
                onChange={(both) => translation.update({ both })}
              />
              <p className="text-preview">
                Translate sends only the selected post or comment to your AI chat
                provider. Long posts may use several requests. Provider charges may apply.
              </p>
            </>
          ) : null}

          <div className="sheet-section">Comments</div>
          <Segmented
            label="Depth colours"
            value={prefs.commentColors}
            onChange={set("commentColors")}
            options={[
              { value: "muted", label: "Muted" },
              { value: "vivid", label: "Vivid" },
              { value: "mono", label: "Mono" },
            ]}
          />
          <div
            style={{ display: "flex", gap: 4, padding: "0 20px 10px" }}
            aria-hidden
          >
            {[1, 2, 3, 4, 5, 6, 7].map((level) => (
              <span
                key={level}
                style={{
                  flex: 1,
                  height: 6,
                  borderRadius: 3,
                  background: `var(--d${level})`,
                }}
              />
            ))}
          </div>
          <label className="setting">
            <span className="label">Default comment sort</span>
            <select
              value={prefs.commentSort}
              onChange={(event) =>
                update({
                  commentSort: event.target.value as Prefs["commentSort"],
                })
              }
              style={selectStyle}
            >
              {COMMENT_SORTS.map((option) => (
                <option key={option} value={option}>
                  {sortLabel[option]}
                </option>
              ))}
            </select>
          </label>

          <div className="sheet-section">Media</div>
          <Toggle
            label="Blur NSFW previews"
            value={prefs.blurNsfw}
            onChange={set("blurNsfw")}
          />
          <Toggle
            label="Blur spoiler previews"
            value={prefs.blurSpoilers}
            onChange={set("blurSpoilers")}
          />
          <Toggle
            label="Autoplay GIFs"
            hint="Muted loops play only while on screen"
            value={prefs.autoplayGifs}
            onChange={set("autoplayGifs")}
          />
          <Toggle
            label="Load GIFs from Giphy"
            hint="For comment GIFs Reddit has no copy of. Giphy sees your IP address"
            value={prefs.giphyGifs}
            onChange={set("giphyGifs")}
          />
          <Toggle
            label="Load more comments automatically"
            hint="Top-level comments load as you scroll to the end"
            value={prefs.autoLoadComments}
            onChange={set("autoLoadComments")}
          />
          <Toggle
            label="Collapse comments by default"
            hint="Threads open collapsed, except a comment opened from the inbox or a profile"
            value={prefs.collapseComments}
            onChange={set("collapseComments")}
          />

          {readerHost().inAppLinks ? (
            <>
              <div className="sheet-section">Links</div>
              <Toggle
                label="Open links in the app"
                hint="Off opens them in your browser"
                value={prefs.linksInApp}
                onChange={set("linksInApp")}
              />
            </>
          ) : null}

          {canSwitchAccounts() ? (
            <>
              <div className="sheet-section">Accounts</div>
              <button
                type="button"
                className="sheet-item"
                data-ripple
                onClick={() => {
                  close();
                  nav.openSheet((onAccountsClosed) => (
                    <AccountsSheet onClosed={onAccountsClosed} openSheet={nav.openSheet} />
                  ));
                }}
              >
                <Icon name="people" />
                <span className="label">
                  Accounts
                  <span className="hint">Switch, reorder or remove the accounts kept on this device</span>
                </span>
                <Icon name="chevronRight" />
              </button>
            </>
          ) : null}

          {notifications ? (
            <>
              <div className="sheet-section">Notifications</div>
              <InboxNotificationsToggle notifications={notifications} />
            </>
          ) : null}

          <div className="sheet-section">Accessibility</div>
          <Toggle
            label="Reduce motion"
            hint="Minimise transitions and animations"
            value={prefs.reduceMotion}
            onChange={set("reduceMotion")}
          />

          <div className="sheet-section">About</div>
          <CheckForUpdates />
          <p
            style={{
              padding: "8px 20px 0",
              margin: 0,
              fontSize: 12.5,
              color: "var(--text-3)",
            }}
          >
            Changes are saved automatically in this browser.
          </p>
        </>
      )}
    </Sheet>
  );
};

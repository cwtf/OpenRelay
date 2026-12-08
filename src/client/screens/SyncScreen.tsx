import { useEffect, useState } from "react";
import { useNav, type Nav } from "../app/nav";
import { Icon, type IconName } from "../components/Icon";
import { ScreenHeader } from "../components/Relay";
import { Toggle } from "../components/SettingsSheet";
import { Sheet, SheetItem } from "../components/Sheet";
import {
  SERVICE,
  cloudServices,
  connectFolder,
  connectOAuth,
  deleteRemote,
  lastSynced,
  disconnect,
  finishGitHub,
  githubDeviceFlow,
  listGitHubRepos,
  pasteGitHubToken,
  pickGitHubRepo,
  setParts,
  setSyncOnOpen,
  startGitHub,
  syncErrorText,
  syncNow,
  syncState,
  useCloudSync,
  type DeviceCode,
  type SyncService,
  type FirstSync,
  type SyncOutcome,
} from "../lib/cloudSync";
import { age, plural } from "../lib/format";
import { copyText, openUrl, toast } from "../lib/platform";

const GLYPH: Record<SyncService, { icon: IconName; hue: number }> = {
  folder: { icon: "folder", hue: 36 },
  google: { icon: "cloud", hue: 140 },
  microsoft: { icon: "cloud", hue: 212 },
  dropbox: { icon: "archive", hue: 228 },
  github: { icon: "formatCode", hue: 220 },
};

const ServiceGlyph = ({ provider }: { provider: SyncService }) => (
  <span
    className={`sync-glyph is-${provider}`}
    style={{ ["--hue" as string]: GLYPH[provider].hue }}
    aria-hidden
  >
    <Icon name={GLYPH[provider].icon} size={22} />
  </span>
);

/** Syncs once and says how it went; a first sync with lists on both sides asks first. */
export async function runSync(nav: Nav, first?: FirstSync): Promise<void> {
  const outcome = await syncNow(first);
  showOutcome(nav, outcome);
}

function showOutcome(nav: Nav, outcome: SyncOutcome): void {
  const connected = syncState().provider;
  const provider =
    connected === "folder" ? "your synced folder" : connected ? SERVICE[connected].name : "the service";
  if (outcome.kind === "choose")
    nav.openSheet((onClosed) => <FirstSyncSheet outcome={outcome} onClosed={onClosed} />);
  else if (outcome.kind === "done")
    toast(outcome.changes ? `Synced with ${provider} · ${outcome.summary}` : `Synced with ${provider}`);
  else toast(syncErrorText(outcome.reason));
}

/** Settings → Sync across devices: choosing a service, or the connected one. */
export const SyncScreen = () => {
  const sync = useCloudSync();
  return sync.provider ? <ConnectedView /> : <ChooseView />;
};

const ChooseView = () => {
  const nav = useNav();
  const services = cloudServices();
  const [working, setWorking] = useState<SyncService | null>(null);

  const choose = (provider: SyncService) => {
    if (provider === "github") return nav.openSyncGitHub();
    if (provider === "folder") {
      // Straight from the click: the system's picker needs it.
      setWorking(provider);
      void connectFolder().then(async (result) => {
        setWorking(null);
        if (result === "connected") await runSync(nav);
        else if (result === "failed") toast("Couldn't use that folder");
      });
      return;
    }
    // No awaiting before this: the extension's permission prompt needs the click.
    setWorking(provider);
    void connectOAuth(provider).then(async (result) => {
      setWorking(null);
      if (result === "connected") {
        await runSync(nav);
      } else if (result === "failed") toast(`Couldn't sign in to ${SERVICE[provider].name}`);
      else if (result === "unavailable") toast(`${SERVICE[provider].name} isn't available here`);
    });
  };

  return (
    <>
      <ScreenHeader title="Sync across devices" />
      <div className="scroller sync-screen">
        <p className="sheet-text">
          Keep these the same on every device where you use OpenRelay. Sync runs when you press Sync
          now, or when OpenRelay opens if you turn that on.
        </p>
        <div className="sync-what">
          <div>
            <Icon name="block" size={20} />
            <span className="label">
              Muted communities
              <small>Reddit's and each Lemmy instance's</small>
            </span>
          </div>
          <div>
            <Icon name="star" size={20} />
            <span className="label">
              Saved GIFs and images
              <small>The links only, up to 200</small>
            </span>
          </div>
        </div>
        <div className="sheet-section">Choose a service</div>
        <div className="sync-services">
          {services.map((provider) => (
            <button
              key={provider}
              type="button"
              className="sync-service"
              data-ripple
              disabled={working !== null}
              onClick={() => choose(provider)}
            >
              <ServiceGlyph provider={provider} />
              <span className="label">
                {SERVICE[provider].name}
                <small>
                  {working === provider
                    ? provider === "folder"
                      ? "Choosing a folder…"
                      : "Signing in…"
                    : SERVICE[provider].where}
                </small>
              </span>
              <Icon name="chevronRight" size={20} />
            </button>
          ))}
        </div>
        <div className="account-note">
          <Icon name="lock" size={20} />
          <span>
            A synced folder needs no sign-in: OpenRelay writes one file there, and your own sync
            app carries it to your other devices. A service is contacted only when OpenRelay syncs,
            and only its own folder or repository; the sign-in stays on this device and your
            password is never seen.
          </span>
        </div>
      </div>
    </>
  );
};

const ConnectedView = () => {
  const nav = useNav();
  const sync = useCloudSync();
  const provider = sync.provider!;
  const service = SERVICE[provider];
  const isFolder = provider === "folder";
  // In sentences: "your synced folder", or the service's name.
  const where = isFolder ? "your synced folder" : service.name;
  // Re-render "5m ago" now and then.
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(timer);
  }, []);

  return (
    <>
      <ScreenHeader title="Sync across devices" subtitle={service.name} />
      <div className="scroller sync-screen">
        <div className="sync-card">
          <div className="sync-card-head">
            <ServiceGlyph provider={provider} />
            <span className="label">
              {service.name}
              <small>
                {provider === "github"
                  ? sync.repo
                  : provider === "folder"
                    ? `${sync.folder ?? "Folder"} · openrelay-sync.json`
                    : service.where}
              </small>
            </span>
          </div>
          <button
            type="button"
            className="btn"
            disabled={sync.busy}
            onClick={() => void runSync(nav)}
          >
            <Icon name="refresh" />
            {sync.busy ? "Syncing…" : "Sync now"}
          </button>
          <p className={`sync-result${sync.lastError ? " is-error" : ""}`} aria-live="polite">
            <Icon name={sync.lastError ? "info" : sync.lastSyncedAt ? "check" : "clock"} size={18} />
            <span>
              {sync.lastError ? (
                sync.lastError
              ) : (
                <>
                  <b>{lastSynced(sync.lastSyncedAt)}</b>
                  {sync.lastResult ? `. ${sync.lastResult}` : ""}
                </>
              )}
            </span>
          </p>
        </div>
        <div className="sheet-section">What to sync</div>
        <Toggle
          label="Muted communities"
          hint="Every site's list"
          value={sync.parts.muted}
          onChange={(muted) => setParts({ ...sync.parts, muted })}
        />
        <Toggle
          label="Saved GIFs and images"
          hint="Up to 200"
          value={sync.parts.savedMedia}
          onChange={(savedMedia) => setParts({ ...sync.parts, savedMedia })}
        />
        <div className="sheet-section">When</div>
        <Toggle
          label="Sync when OpenRelay opens"
          hint="Otherwise only when you press Sync now"
          value={sync.onOpen}
          onChange={setSyncOnOpen}
        />
        <div className="sheet-section">Service</div>
        <button
          type="button"
          className="sheet-item"
          data-ripple
          onClick={() => void disconnect()}
        >
          <Icon name="refresh" />
          <span className="label">
            Use another service
            <span className="hint">
              {isFolder ? "Forgets the folder here first" : `Signs out of ${service.name} here first`}
            </span>
          </span>
        </button>
        <button
          type="button"
          className="sheet-item"
          data-ripple
          onClick={() =>
            void disconnect().then(() =>
              toast(isFolder ? "Stopped syncing with the folder" : `Signed out of ${service.name}`),
            )
          }
        >
          <Icon name="close" />
          <span className="label">
            Disconnect
            <span className="hint">Your lists stay on this device</span>
          </span>
        </button>
        <button
          type="button"
          className="sheet-item is-danger"
          data-ripple
          onClick={() =>
            nav.openSheet((onClosed) => (
              <DeleteSyncSheet name={where} onClosed={onClosed} />
            ))
          }
        >
          <Icon name="trash" />
          <span className="label">
            Delete synced data
            <span className="hint">Removes the file from {where} for every device</span>
          </span>
        </button>
      </div>
    </>
  );
};

const DeleteSyncSheet = ({ name, onClosed }: { name: string; onClosed: () => void }) => (
  <Sheet title={`Delete the lists in ${name}?`} onClosed={onClosed}>
    {(close) => (
      <>
        <p className="sheet-text">
          Other devices keep their own lists, and put them back the next time they sync. This device
          keeps its lists too.
        </p>
        <SheetItem
          icon="trash"
          label="Delete synced data"
          onClick={() => {
            close();
            void deleteRemote().then((result) =>
              toast(result === "ok" ? `Deleted from ${name}` : `Couldn't delete it from ${name}`),
            );
          }}
        />
        <SheetItem icon="close" label="Cancel" onClick={close} />
      </>
    )}
  </Sheet>
);

const counts = (value: { muted: number; sites: number; saved: number }) =>
  `${plural(value.muted, "muted community", "muted communities")}${
    value.sites > 1 ? ` on ${value.sites} sites` : ""
  }, ${plural(value.saved, "GIF or image", "GIFs and images")}`;

/** A first sync with lists on both sides: combine them, or keep one side's. */
const FirstSyncSheet = ({
  outcome,
  onClosed,
}: {
  outcome: Extract<SyncOutcome, { kind: "choose" }>;
  onClosed: () => void;
}) => {
  const nav = useNav();
  const sync = useCloudSync();
  const name =
    sync.provider === "folder" ? "The folder" : sync.provider ? SERVICE[sync.provider].name : "The service";
  const [choice, setChoice] = useState<FirstSync>("combine");
  const lost = outcome.onlyHere;
  return (
    <Sheet title={`${name} already has synced lists`} onClosed={onClosed}>
      {(close) => (
        <>
          <p className="sheet-text">
            {outcome.device ? `Last synced from ${outcome.device}` : "Synced from another device"}
            {outcome.updatedAt ? `, ${age(outcome.updatedAt)} ago` : ""}.
          </p>
          <div className="sync-counts">
            <div>
              <b>In {sync.provider === "folder" ? "the folder" : name}</b>
              {counts(outcome.remote)}
            </div>
            <div>
              <b>On this device</b>
              {counts(outcome.local)}
            </div>
          </div>
          <SheetItem
            icon="doneAll"
            label="Combine"
            hint={`Keep everything from both. Afterwards: ${counts(outcome.combined)}`}
            selected={choice === "combine"}
            onClick={() => setChoice("combine")}
          />
          <SheetItem
            icon="download"
            label={sync.provider === "folder" ? "Use the folder's lists" : `Use ${name}'s lists`}
            hint={
              lost.muted || lost.saved
                ? `Replaces this device's. Removed here: ${counts({ ...lost, sites: 0 })}`
                : "Replaces this device's. Nothing here is removed"
            }
            selected={choice === "remote"}
            onClick={() => setChoice("remote")}
          />
          <SheetItem
            icon="send"
            label="Use this device's lists"
            hint="Replaces what's synced. Other devices get these lists on their next sync"
            selected={choice === "local"}
            onClick={() => setChoice("local")}
          />
          <div className="sheet-actions">
            <button type="button" className="btn is-text" onClick={close}>
              Cancel
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                close();
                void runSync(nav, choice);
              }}
            >
              Sync
            </button>
          </div>
        </>
      )}
    </Sheet>
  );
};

type GitHubStep =
  | { kind: "start" }
  | { kind: "code"; device: DeviceCode }
  | { kind: "repo" };

/** Connecting GitHub: the device code (or a pasted token), then the private repository. */
export const SyncGitHubScreen = () => {
  const nav = useNav();
  const [step, setStep] = useState<GitHubStep>({ kind: "start" });
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  const [repos, setRepos] = useState<{ name: string; private: boolean }[] | null>(null);
  const [repo, setRepo] = useState("");
  const [working, setWorking] = useState(false);
  const deviceFlow = githubDeviceFlow();

  // Wait for the code to be entered, until the screen closes.
  useEffect(() => {
    if (step.kind !== "code") return;
    const controller = new AbortController();
    void finishGitHub(step.device, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (result === "connected") setStep({ kind: "repo" });
      else {
        setError(result === "declined" ? "The code wasn't entered in time, or was refused." : "Couldn't sign in to GitHub.");
        setStep({ kind: "start" });
      }
    });
    return () => controller.abort();
  }, [step]);

  const loadRepos = () => {
    setRepos(null);
    void listGitHubRepos().then((list) => {
      setRepos(list);
      const first = list.find((item) => item.private);
      if (first && !repo) setRepo(first.name);
    });
  };
  useEffect(() => {
    if (step.kind === "repo") loadRepos();
  }, [step.kind]);

  const begin = () => {
    setError("");
    setWorking(true);
    void startGitHub().then((result) => {
      setWorking(false);
      if (typeof result === "object") setStep({ kind: "code", device: result });
      else setError(result === "declined" ? "OpenRelay needs access to github.com to sign in." : "Couldn't reach GitHub.");
    });
  };

  const paste = () => {
    setError("");
    void pasteGitHubToken(token).then((result) => {
      if (result === "connected") setStep({ kind: "repo" });
      else setError("That doesn't look like a GitHub token.");
    });
  };

  const pick = () => {
    setError("");
    setWorking(true);
    void pickGitHubRepo(repo).then(async (result) => {
      setWorking(false);
      if (result === "ok") {
        nav.back();
        await runSync(nav);
      } else
        setError(
          result === "public"
            ? "That repository is public: your lists would be visible to anyone. Pick a private one."
            : result === "not-found"
              ? "That repository can't be found, or OpenRelay has no access to it."
              : result === "signed-out"
                ? "Signed out. Start again."
                : "Couldn't reach GitHub.",
        );
    });
  };

  return (
    <>
      <ScreenHeader title="Connect GitHub" />
      <div className="scroller sync-screen">
        {step.kind === "start" ? (
          <>
            {deviceFlow ? (
              <>
                <div className="sync-step">
                  <span className="num">1</span>Sign in to GitHub
                </div>
                <p className="sheet-text">
                  OpenRelay shows a code to enter on GitHub. It never sees your password.
                </p>
                <div className="sync-row-actions">
                  <button type="button" className="btn" disabled={working} onClick={begin}>
                    Sign in with GitHub
                  </button>
                </div>
              </>
            ) : null}
            <div className="sync-step">
              <span className="num">{deviceFlow ? "or" : "1"}</span>Paste a personal access token
            </div>
            <p className="sheet-text">
              A fine-grained token for one private repository, with Contents read and write. It's
              kept on this device only.
            </p>
            <form
              className="drawer-search sync-field"
              onSubmit={(event) => {
                event.preventDefault();
                paste();
              }}
            >
              <Icon name="lock" size={20} />
              <input
                type="password"
                value={token}
                onChange={(event) => setToken(event.target.value)}
                placeholder="github_pat_…"
                aria-label="Personal access token"
                autoComplete="off"
                spellCheck={false}
              />
              <button type="submit" className="btn is-tonal" disabled={!token.trim()}>
                Use
              </button>
            </form>
          </>
        ) : step.kind === "code" ? (
          <>
            <div className="sync-step">
              <span className="num">1</span>Enter this code on GitHub
            </div>
            <div className="sync-code">
              <span className="code">{step.device.userCode}</span>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  void copyText(step.device.userCode, "Code copied");
                  openUrl(step.device.verifyUrl);
                }}
              >
                <Icon name="external" />
                Copy code and open GitHub
              </button>
              <small>Waiting for GitHub…</small>
            </div>
          </>
        ) : (
          <>
            <div className="sync-step">
              <span className="num is-done">
                <Icon name="check" size={14} />
              </span>
              Signed in to GitHub
            </div>
            <div className="sync-step">
              <span className="num">2</span>Pick a private repository
            </div>
            <p className="sheet-text">
              Create one (for example <code>openrelay-sync</code>)
              {deviceFlow ? " and install OpenRelay's GitHub app on that repository only" : ""}.
              OpenRelay reads and writes one file there.
            </p>
            {repos?.length ? (
              <div className="sync-repos" role="radiogroup" aria-label="Repository">
                {repos.map((item) => (
                  <label key={item.name} className={`sync-repo${repo === item.name ? " is-selected" : ""}`}>
                    <input
                      type="radio"
                      name="repo"
                      checked={repo === item.name}
                      disabled={!item.private}
                      onChange={() => setRepo(item.name)}
                    />
                    <span className="label">
                      {item.name}
                      {!item.private ? <small>Public: your lists would be visible to anyone</small> : null}
                    </span>
                    <span className={`sync-pill${item.private ? "" : " is-public"}`}>
                      {item.private ? "Private" : "Public"}
                    </span>
                  </label>
                ))}
              </div>
            ) : null}
            <form
              className="drawer-search sync-field"
              onSubmit={(event) => {
                event.preventDefault();
                pick();
              }}
            >
              <Icon name="formatCode" size={20} />
              <input
                value={repo}
                onChange={(event) => setRepo(event.target.value)}
                placeholder="owner/repository"
                aria-label="Repository"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
              />
              <button type="submit" className="btn" disabled={!repo.trim() || working}>
                Use
              </button>
            </form>
            {deviceFlow ? (
              <p className="sub-hint source-hint">
                Not listed?{" "}
                <button type="button" className="link-btn" onClick={loadRepos}>
                  Refresh
                </button>{" "}
                after installing the app.
              </p>
            ) : null}
          </>
        )}
        {error ? (
          <p className="account-note is-warning" role="alert">
            <Icon name="info" size={20} />
            <span>{error}</span>
          </p>
        ) : null}
      </div>
    </>
  );
};

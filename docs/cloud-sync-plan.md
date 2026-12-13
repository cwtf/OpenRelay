# Cloud sync plan: Google Drive, OneDrive, Dropbox and GitHub

Muted communities were taken out of cloud sync after 0.5.3: they sync with the Reddit account instead (`lib/muted.ts`). The file still carries the `muted` older versions write, untouched.

Status: built (December 2026), with unit tests against fake services. Not yet tried against the real services: that needs the registrations below.

## As built (differs from the proposal below)

- **Synced folder** (added after the four services; desktop and Android only): `ReaderHost.syncFolder` lets the viewer pick a folder their own Dropbox, OneDrive, Google Drive, Syncthing or Nextcloud app keeps in sync. It needs no registration and contacts nothing. The host reads and writes only `openrelay-sync.json`, versioned by its SHA-256, and refuses a write if the file changed since it was read; the same merge then runs again. A sync app may still keep a conflicted copy when two devices write before it catches up; the merge makes that harmless. The extension has no way to keep a folder (Chrome's File System Access picker is refused in the cross-origin reader frame, and Firefox has none).

- **The host does less.** `ReaderHost.cloud` is `CloudAuth` (`src/hosts/types.ts`): open a sign-in page and return where it came back to, POST to a fixed list of token URLs (`CLOUD_POST_URLS`), and keep each service's tokens. PKCE, token exchange, refresh and GitHub's device flow are shared TypeScript in `src/client/lib/cloudAuth.ts`, so each wrapper app adds about 100 lines.
- **Redirects:** extension `identity.getRedirectURL()` (`https://hgeofllbbcejfkcojkpkdkpkkdijgbaj.chromiumapp.org/`, plus Firefox's own); desktop `http://127.0.0.1:53682/` (a fixed port, since Dropbox wants exact redirects); Android `io.github.cwtf.openrelay:/oauth`. Register each with every service. Google's Android client needs custom URI schemes turned on in its advanced settings.
- **Token requests** from the desktop and Android apps go through the host, without the reader's origin: Microsoft refuses cross-origin token requests unless the redirect is registered as a single-page app.
- **GitHub App:** turn off "Expire user authorization tokens" in its settings. Refreshing an expiring token needs the client secret, which the app can't keep.
- **Sync on open** syncs once per reader, only after a first sync.
- **First sync** offers Combine, the service's lists, or this device's.
- The build reads client IDs from `cloud.config.json` (git-ignored) or `OPENRELAY_GOOGLE_WEB_CLIENT`, `OPENRELAY_GOOGLE_DESKTOP_CLIENT`, `OPENRELAY_GOOGLE_DESKTOP_SECRET`, `OPENRELAY_GOOGLE_ANDROID_CLIENT`, `OPENRELAY_MICROSOFT_CLIENT`, `OPENRELAY_DROPBOX_CLIENT`, `OPENRELAY_GITHUB_CLIENT`:

  ```json
  {
    "google": { "web": "…apps.googleusercontent.com", "desktop": "…", "desktopSecret": "…", "android": "…" },
    "microsoft": { "id": "…" },
    "dropbox": { "id": "…" },
    "github": { "id": "Iv1.…" }
  }
  ```

## Goal

Keep **muted communities** (every site's list) and **saved GIFs and images** the same on every device, through a storage service the viewer already has: Google Drive, Microsoft OneDrive, Dropbox or GitHub. One service at a time per device. Sync runs only when the viewer presses **Sync now** (and, if they turn it on, when the reader opens). The file format leaves room for prefs, favourites and subscriptions later; they're out of scope for the first version.

## Principles

1. **Merge against the last sync.** Each device keeps what both lists looked like at its last sync (the *base*). A sync is a three-way merge of base, local and remote. Removals and additions on any side survive, so mute/unmute, the star, Forget all and Edit as text need no changes and no tombstones. A first sync (no base) is a union.
2. **One shared engine, four small backends.** The merge, the file format and the sync flow are TypeScript in the reader. Each provider is a `SyncBackend` of about 100 lines.
3. **Narrowest access each service offers.** An app-only folder, or one repository. Never the viewer's other files.
4. **Long-lived secrets stay with the host.** Refresh tokens, app passwords and personal access tokens are kept by the host (extension storage under their own prefix, desktop main process, Android private storage), like account cookies. The reader only ever gets a short-lived access token.
5. **Opt-in, and honest in the README.** Nothing is contacted until the viewer connects a service. Each service gets a paragraph in "Data and permissions".
6. **Optional per build.** A provider with no client ID configured at build time is left out of the UI, so forks build without registering anything.

## Providers

| | Google Drive | OneDrive | Dropbox | GitHub |
|---|---|---|---|---|
| Where the file lives | Hidden app folder (`appDataFolder`) | `/Apps/OpenRelay/` (`special/approot`) | `/Apps/OpenRelay/` (App folder) | `openrelay-sync.json` in one private repo |
| Scope | `drive.appdata` | `Files.ReadWrite.AppFolder` + `offline_access` | App folder access type, `files.content.read/write` | GitHub App with **Contents: read and write** on one repo |
| Conditional write | No reliable `If-Match`: re-check `version` just before upload | `If-Match: <eTag>` (412 on conflict) | `mode: {".tag":"update","update":"<rev>"}` (409 on conflict) | `PUT` with the file's `sha` (409 on conflict) |
| Version token | `version` | `eTag` | `rev` | blob `sha` |
| Extension sign-in | `launchWebAuthFlow`, token response, Web client; no refresh token, silent re-auth with `prompt=none` | `launchWebAuthFlow`, auth code + PKCE, SPA redirect; refresh token lasts 24 h | `launchWebAuthFlow`, auth code + PKCE, `token_access_type=offline`; long-lived refresh token | Device flow (code shown in OpenRelay, entered at github.com/login/device); token exchange from the service worker |
| Desktop sign-in | Loopback + PKCE, Desktop client | Loopback + PKCE, "Mobile and desktop" platform | Loopback + PKCE | Device flow |
| Android sign-in | Play services `AuthorizationClient` | Custom Tab + PKCE, app-link redirect (or MSAL) | Custom Tab + PKCE, app-link redirect | Device flow |
| Registration | Google Cloud project, consent screen; unverified apps capped at 100 users | Microsoft Entra app registration (free) | Dropbox App Console; 500 users before production review | GitHub App (free); plus a private repo the viewer creates |
| Extra setup for the viewer | None | None | None | Create a private repo and install the app on that repo only |
| CORS from the reader | Yes (`googleapis.com`) | Yes (`graph.microsoft.com`) | Yes (`api.dropboxapi.com`, `content.dropboxapi.com`) | API yes (`api.github.com`); sign-in endpoints no (done in the host) |

GitHub also accepts a pasted **fine-grained personal access token** limited to that one repo, as a fallback that needs no app registration (useful for forks).

## The file

`openrelay-sync.json`:

```json
{
  "format": "openrelay-sync",
  "version": 1,
  "updatedAt": "2026-12-05T10:00:00Z",
  "device": "Chrome on Windows",
  "muted": { "reddit": ["funny"], "lemmy.world": ["memes"] },
  "savedMedia": [
    { "giphy": "abc", "url": "https://i.giphy.com/media/abc/giphy.gif", "width": 0, "height": 0, "savedAt": 1764928800000 }
  ]
}
```

- `muted` is keyed by site: `reddit`, or a Lemmy instance's bare host.
- Everything read from a service goes through `parseMuted` and `parseSavedMedia` (and `validMuteName` per site), so a damaged or hand-edited file can only produce what the app could have saved itself.
- An unknown higher `version` is refused with "Update OpenRelay to sync with this file", never overwritten.
- GitHub keeps every sync as a commit; the commit message is `Sync from <device>`.

## Code layout

### Shared (reader)

- `src/client/lib/syncState.ts` (pure, erasable TS, `.ts` imports) with `syncState.test.ts`:
  - `mergeSets(base, local, remote, key)` for muted names (`muteKey`).
  - `mergeSaved(base, local, remote)`: by `savedKey`; keeps the fuller entry (`asset`, `mp4`, size); local order first, remote-only items placed by `savedAt`; cut to `SAVED_MEDIA_MAX`.
  - `buildFile(snapshot)` / `parseFile(json)`.
  - `syncSummary(before, after)` for the result line ("2 mutes added, 5 images added, 1 removed").
- `src/client/lib/syncBackends/` (one file each, `fetch` and the token passed in so they're testable):
  ```ts
  export type SyncBackend = {
    read(): Promise<{ data: unknown; version: string } | null>;
    write(data: unknown, ifVersion: string | null): Promise<"ok" | "conflict">;
    remove(): Promise<void>;
    /** Shown under the service name: an email, a username, a repo. */
    describe(): Promise<string | null>;
  };
  ```
  `drive.ts`, `onedrive.ts`, `dropbox.ts`, `github.ts`.
- `src/client/lib/cloudSync.ts`: `syncNow()`:
  1. Get a token from the host; null → "Sign in again".
  2. `read()`; parse.
  3. Merge with the base and the local lists.
  4. Write local results: current site through `replaceMuted` / `replaceSaved` (their caches don't watch storage), other sites' muted lists with `writeJson`.
  5. `write(file, version)`; on `"conflict"`, go back to 2 once.
  6. Store the new base, `lastSyncedAt` and the summary under `cloud-sync`.
  Also `disconnect()` (forget the base, ask the host to sign out) and `deleteRemote()`.
- `src/client/lib/storage.ts`: `keysMatching(prefix)`, to find every `muted-communities@host`.
- `src/hosts/types.ts`:
  ```ts
  export type CloudProvider = "google" | "microsoft" | "dropbox" | "github";
  export type CloudSync = {
    /** The services this host and build can use. */
    providers(): CloudProvider[];
    /** Call from the click handler: may open a sign-in window or ask for a permission. */
    connect(provider: CloudProvider): Promise<"connected" | "declined" | DeviceCode>;
    /** A short-lived access token, refreshed by the host; null when signed out. */
    token(provider: CloudProvider): Promise<string | null>;
    disconnect(provider: CloudProvider): Promise<void>;
  };
  export type DeviceCode = { userCode: string; verifyUrl: string; done: Promise<"connected" | "declined"> };
  ```
  `ReaderHost.cloud?: CloudSync`.

### UI

- **Settings → Sync** section (only when `readerHost().cloud` exists): one row, "Sync across devices", with the connected service's name and "Last synced …", opening the Sync screen.
- **Sync screen** (`screens/SyncScreen.tsx`):
  - Not connected: what is synced, then a choice of service (one row each, with what it needs), then a short privacy note.
  - Connected: the service, account and location; **Sync now**; the last result; toggles for *Muted communities*, *Saved GIFs and images* and *Sync when OpenRelay opens*; **Disconnect** and **Delete synced data**.
- **GitHub connect sheet**: the device code, a **Copy code and open GitHub** button, and a waiting state; then the repo picker (the repos the app is installed on) or a link to install it. Refuses a public repo.
- **First sync sheet**, shown once when both this device and the service have lists: counts on each side, then "Combine" (default), "Use <service>'s lists" or "Use this device's lists", each saying what it would remove.
- Mock-ups of these screens: https://claude.ai/artifact/1GZLL1erfJzXd8WsE2ic6Z
- Toasts: "Synced with Google Drive · 3 changes", "Sign in to Dropbox again", "Couldn't reach OneDrive. Nothing was changed".

### Extension host (`src/hosts/reader.ts`, `background.ts`)

- `identity` in `optional_permissions` (Firefox: check it's accepted as optional; else required in its manifest only).
- Redirect: `identity.getRedirectURL()` — `https://hgeofllbbcejfkcojkpkdkpkkdijgbaj.chromiumapp.org/` and Firefox's address, both registered with Google, Microsoft and Dropbox.
- Tokens under `openrelay-cloud:` keys in `chrome.storage.local`, filtered out of `getAll`/`onChanged` like `openrelay-accounts:`.
- GitHub device flow: `github.com/login/device/code` and `/login/oauth/access_token` don't allow CORS, so the service worker calls them, with the optional host permission for `https://github.com/*`.

### Desktop (`apps/desktop/`)

- `src/cloud.js` in the main process: loopback sign-in with PKCE for Google, Microsoft and Dropbox (system browser via `shell.openExternal`), device flow for GitHub.
- Tokens in `userData/openrelay-cloud.json`, encrypted with `safeStorage`.
- IPC `openrelay:cloud-*`, accepted only from `openrelay://reader`; exposed by `preload.cjs` as `cloud` on `openRelayReaderHost`.

### Android (`apps/android/`)

- Google: `play-services-auth` `AuthorizationClient` (left out on devices without Play services).
- Microsoft, Dropbox: Custom Tab sign-in with PKCE and an app-link redirect, tokens in `EncryptedSharedPreferences`.
- GitHub: device flow.
- Exposed through the same page channel as `accounts`.

### Build

- `tools/build.mjs` injects `__OPENRELAY_CLOUD__` (client IDs per provider from environment variables or an untracked `cloud.config.json`). A missing ID leaves the provider out.
- The Google and Microsoft desktop "secrets" are public by design for installed apps, but still kept out of the repo and injected at build.

## Phases

1. **Engine.** `syncState.ts` + tests, `keysMatching`, file format. No network.
2. **UI with a fake backend.** Settings row, Sync screen, first-sync sheet, toasts; a `memory` backend behind `?sync=fake` in development builds, and a `sync-smoke` browser suite that injects a fake `cloud` host and fake service routes.
3. **Dropbox in the extension.** Simplest sign-in, real conflict detection, long-lived tokens; proves `SyncBackend` and `CloudSync`.
4. **GitHub** (pasted token first, then the GitHub App with device flow).
5. **Google Drive.**
6. **OneDrive.**
7. **Desktop host** for all four.
8. **Android host** for all four.
9. **Docs**: README "Data and permissions" (one paragraph per service; update the "only on this device" lines for muted communities and saved media; unit-test count), CLAUDE.md (a Cloud sync section, the new hosts), `docs/handover-android-electron.md`.

Phases 3–6 are independent once 1–2 land, and 7–8 can follow any of them.

## Registrations needed (owner's side)

| Service | What to create | Redirects / settings |
|---|---|---|
| Google | Cloud project, Drive API on, consent screen (scope `drive.appdata`), Web client, Desktop client, Android client (release + debug SHA-1) | Web client: both extension redirect URLs |
| Microsoft | Entra app registration, "Personal Microsoft accounts" (and work/school if wanted) | SPA: both extension redirect URLs; Mobile and desktop: `http://localhost`, Android app link |
| Dropbox | App Console app, App folder access, `files.content.read`/`write` | Both extension redirect URLs, `http://127.0.0.1`, Android app link; PKCE on |
| GitHub | GitHub App, Contents read/write only, device flow on, no webhook | Install target: user accounts; "Only select repositories" |

## Risks and open questions

- **Firefox `identity` as an optional permission**: verify on a real build.
- **Microsoft's 24-hour refresh tokens for SPA redirects** mean the extension asks to sign in again daily if unused; acceptable, or use a "Mobile and desktop" redirect from the service worker (needs testing with Entra).
- **Google verification**: staying under 100 users, or applying (no security assessment for `drive.appdata`).
- **Size**: 200 saved items plus muted lists is well under 100 KB; no paging needed.
- **Clock skew**: the merge doesn't use clocks to decide removals (the base does); `savedAt` only orders remote-only items.
- **Two accounts on one device** share one sync, since muted and saved lists aren't per account today.

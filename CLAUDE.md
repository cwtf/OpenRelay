# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

OpenRelay for Reddit/Lemmy replaces Reddit's (and Lemmy's) UI with a React reader modelled on the Android app Relay for Reddit. It ships as a Manifest V3 browser extension (Chrome and Firefox), an Electron desktop app (`apps/desktop/`) and an Android WebView app (`apps/android/`), all built from the same `dist/`. Many behaviours (pane rules, swipe actions, comment collapsing) intentionally copy Relay, and code comments often cite Relay's own logic.

## Commands

Requires Node 24+.

```sh
npm ci
npm run check          # type-check + unit tests + production build (the main gate)
npm run type-check     # tsc --noEmit
npm test               # unit tests (node:test, run on the .ts sources directly)
npm run build          # vite build into dist/ (Chrome) and dist-firefox/
npm run test:browser   # Playwright smoke tests against the built dist/ (build first)
npm run build:apps     # desktop exes, signed Android APK, Chrome .zip/.crx and unsigned Firefox .xpi into releases/<desktop|android|chrome|firefox>/ (name targets: `-- exe apk chrome firefox`; `-- --debug` for a debug APK; `-- --publish` uploads them to a draft GitHub Release v<version> with gh)
```

Run one unit test file, or one test by name:

```sh
node --experimental-strip-types --test src/client/lib/panes.test.ts
node --experimental-strip-types --test --test-name-pattern="modhash" src/providers/reddit/writes.test.ts
```

Run one browser suite with `node tools/vote-smoke.mjs` (or `browser-smoke`, `account-smoke`, `accounts-smoke`, `media-smoke`, `offline-smoke`, `archive-smoke`, `lemmy-smoke`). They need Playwright with Chromium. `PLAYWRIGHT_MODULE` and `CHROMIUM_PATH` override where those come from. They load the real `dist/` into a throwaway profile under `test-results/` with third-party cookies blocked, serve fixture Reddit HTML/JSON, and assert on the exact write requests sent. They never contact real Reddit.

The desktop app has its own `package.json` (Electron and Playwright) in `apps/desktop/`:

```sh
cd apps/desktop
npm ci
npm run build          # root build, then copies reader.html, assets/, content.js into apps/desktop/openrelay/
npm start              # run the app
npm test               # test/smoke.mjs: browser-smoke ported to Playwright's Electron launcher
npm run dist           # build, then package with electron-builder into release/ (Windows: NSIS setup + portable exe)
npm run test:packaged  # Windows, after dist: the real OpenRelay.exe offline over CDP, then smoke.mjs on its app.asar
```

Packaged builds set Electron fuses (`build.electronFuses` in `apps/desktop/package.json`), so the exe ignores `-r`, `--inspect` and `NODE_OPTIONS`. That's why `test/packaged-smoke.mjs` drives it over `--remote-debugging-port` with `--proxy-server` pointed at a dead port and `--user-data-dir` set to a throwaway profile, instead of using the test hook.

After rebuilding, reload the unpacked extension in `chrome://extensions` and refresh the Reddit tab. Until the extension is reloaded, the old content script keeps running and rejects new bridge actions with "Unsupported request". The reader shows that as a "reload the extension" message.

## Unit-test constraints

Unit tests run the TypeScript sources directly through Node's type stripping, with no bundler. So any module a test imports (and everything it imports) must use only erasable TS syntax: no enums, namespaces or constructor parameter properties. Its relative imports also need the explicit `.ts` extension (see `writes.ts` → `./votes.ts`). `tsconfig.json` excludes `*.test.ts` from type-checking. Tests that touch storage stub `globalThis.chrome` (see `storage.test.ts`).

## Architecture

The code runs in three contexts. `tools/build.mjs` builds them separately: the reader as a Vite app from `src/client/reader.html`, and `content.ts` and `background.ts` as standalone IIFE bundles. It then copies `public/manifest.json` into `dist/`, and copies `dist/` to `dist-firefox/` with a Firefox manifest (`background.scripts` in place of the service worker, plus `browser_specific_settings` with the add-on ID). Only the manifest differs between the two. The browser tests cover Chrome only.

1. **Content script** (`src/extension/content.ts`, Reddit page origin): mounts a full-screen closed-shadow-DOM host holding an iframe of `reader.html`, passing the page URL in the hash (`#source=…`). It marks the page `inert`, hides the reader again when the reader sends `openrelay:exit` (the "Original" button that leads every `BottomBar` in `components/Relay.tsx`; there's no button of its own on the page), and skips humanity/captcha gate pages. It polls `location.href` to remount on SPA navigation. It is also the **only** code that talks to Reddit: requests run same-origin with the user's session. Everything site-specific (routes, gate pages, the bridge actions) is the page provider's (see Providers).
2. **Reader** (`src/client/`, extension origin, inside the iframe): the React app. It can't reach Reddit directly. Every request goes through `bridge()` in `src/extension/bridge.ts`, a postMessage RPC to the parent page. Despite its folder, `bridge.ts` is imported by the reader.
3. **Service worker** (`src/extension/background.ts`): forwards toolbar-icon clicks as `openrelay:toggle`, and answers the reader's `openrelay:cookie-store` (the cookie store of the reader's tab, for switching accounts) for the extension's own `reader.html` only.

### Providers

`src/providers/` holds everything specific to a site OpenRelay reads: Reddit (`reddit/`) and Lemmy (`lemmy/`, read-only, Lemmy 0.19's v3 API). `hosts.ts` says which provider a page URL belongs to (`providerOf`: Reddit's hosts, else any public https host is Lemmy); the bridge, the content script and the reader all choose by it. `types.ts` defines the two halves, one on each side of the bridge:

- `PageProvider` (content script): `parseRoute`, `isGatePage`, and `handle()`, which answers every bridge action except `navigate`. Reddit's is `reddit/page.ts` and Lemmy's `lemmy/page.ts`, picked by `providers/page.ts`.
- `ReaderProvider` (reader): the fetch functions (`fetchFeed`, `fetchPost`, `runAction`, …), which build bridge requests and normalize the answers into `shared/api.ts` models. Reddit's is `reddit/reader.ts` and Lemmy's `lemmy/reader.ts`, picked by `providers/reader.ts`. It also tells the UI about the site: `name`, `features` (writes, inbox, friends, moderation, wiki, archive; the UI hides the rest), `communityLabel` (`r/`, `c/`), `isCommunity`, `validCommunityName`, `communityUrl` and `loginUrl`, which `api.ts` exports as `site`.

`src/client/lib/api.ts` re-exports the reader provider's functions to the screens, and adds what doesn't depend on the site: the offline fallback in `fetchPost` and `openSource`. Some UI still assumes Reddit directly (`platform.ts`, `archive.ts`, the "open on Reddit" links, `client/lib/votes.ts`'s thing IDs).

### Lemmy

- IDs: Lemmy's numbers are only unique per instance, so posts and comments get `t3_<id>_<tag>` / `t1_<id>_<tag>` (`hostTag()` of the host). They pass the UI's `t3_`/`t1_` checks and are valid offline keys, and can't collide with Reddit's. Comments arrive flat with a `path`; `normalizeComments` builds the tree and sets `moreReplies` from `child_count`.
- Default: `DEFAULT_INSTANCES` (`["lemmy.world"]`, in `src/extension/sources.ts`, mirrored in `main.js` and `MainActivity.kt`) is the list until the `lemmy-instances` key is written; removing writes the list, so a removed default stays removed. In the extension it gets no access until first opened (`switchSource` asks).
- Running there: the manifest's content script is Reddit-only. Adding an instance (`addInstance` in `client/lib/sources.ts`) asks for that origin through `ReaderHost.instances` (optional host permission), then `sync()` registers `content.js` with `chrome.scripting` on the granted instances (id `openrelay-lemmy`). `web_accessible_resources` therefore matches `https://*/*`, and `reader.tsx` renders nothing unless `trustedSource()` (Reddit, offline, or a host in the list).
- Auth: lemmy-ui and the API share an origin, so the page provider's same-origin requests carry lemmy-ui's `jwt` cookie; `writes.ts` also reads it (`sessionToken`) and sends it as a bearer token, in the content script only. New read endpoints go in `READ_ROUTES` in `lemmy/lemmy.ts`; new writes in `lemmyAction` in `lemmy/writes.ts`, validating that IDs carry this instance's tag. The inbox's read state changes only through `read_message`/`unread_message`/`read_all_messages`.
- Per-site storage: the account, subscriptions, favourites, recent communities and search history use `siteKey()` (`client/lib/site.ts`): Reddit's keys are unchanged, an instance's get `@host`.
- The wrapper apps read the list from their own storage file (`INSTANCES_KEY` in `apps/desktop/src/main.js` and `MainActivity.kt`) and treat those hosts like Reddit; their `instances` access just answers "granted". Android re-registers its document-start script and page channel when the list changes.
- `isGatePage` for Lemmy is "not lemmy-ui": no `#root` or no `isoData` script, which covers Cloudflare/Anubis bot checks.

### Hybrid feed

`HYBRID_ENABLED` in `client/lib/sources.ts` turns it on or off; off, the drawer doesn't offer it and `hybridMode()` is always false, even with `hybrid-feed` stored.

The drawer's **Hybrid** source (shown once an instance is listed) is the Reddit tab with the `hybrid-feed` storage key set (`hybridMode()` in `client/lib/sources.ts`). Its Home feed is Reddit's plus each listed instance's Local feed:

- `api.ts`'s `fetchFeed` hands Home to `fetchHybridFeed` (`client/lib/hybrid.ts`). Reddit goes through the bridge as usual. Each instance is read straight from the reader with `fetch` (`credentials: "omit"`, `allowedApiPath` only) through `lemmyFeed()` in `lemmy/reader.ts`. This is the one place the reader talks to a site itself; Lemmy's API sends CORS headers for any origin, so the wrapper apps need nothing extra.
- Hybrid posts, communities and profiles open over the feed like Reddit's, without leaving the tab: `api.ts` sends the reads for a Lemmy item or name (`fetchPost`, `fetchContext`, `fetchReplies`, `fetchFeed`/`fetchSearch`/`fetchAbout`/`fetchModerators` of a `name@host` community, `fetchUserAbout`/`fetchUserListing`/`searchUser`) to `hybridReads`, which reads the instance the same signed-out way through `lemmyReads(origin, get)` (`lemmy/reader.ts`: the Lemmy reader's reads for any instance; the Lemmy tab's own use the bridge). `itemHost()` finds the instance from an ID's tag; `actorInstance` (`providers/hybrid.ts`) reads `name@host` from that host by its bare name if listed, else from the first listed one by the full name. Answers are rewritten with `hybridPost`/`hybridComments`/`hybridListing`, so every name keeps its `@host`. `resolveInstanceLink` opens links to a listed instance's posts and communities the same way.
- The pure parts are in `providers/hybrid.ts`: `mergeFeeds` (New by time, other sorts spread by each source's own rank, since scores aren't comparable), the `hybrid:` JSON cursor holding each source's own `after`, and `hybridPost`, which writes local names as `name@host`.
- In the Reddit tab, `isLemmyItem(id)` (a `t3_<n>_<tag>` ID) and `isLemmyName(name)` (contains `@`) mark hybrid items. Reddit must never get them: `runAction` and `castVote` refuse them, vote-status skips them, cards drop their vote/save buttons, and `site.communityLabel`/`userLabel` use Lemmy's labels for them.
- Read there, they're signed out: the post's Reply button, comment vote/reply/edit swipes (`writable` in `CommentRow.tsx`), community subscribe/post/wiki and profile friend/message are hidden for them. Writing happens on the instance's own tab: the post sheet's **Vote and reply on Lemmy** loads its page there (`lemmyItemUrl`, then `openOnInstance`), which is why `sourceUrl()` also allows an instance's `/post/<n>`, `/comment/<n>`, `/c/<name>` and `/u/<name>`. `App.tsx` only refuses (`unlisted`) an item whose instance is no longer listed.

### Host adapter

Code outside `src/hosts/` must not call `chrome.*` directly (the toolbar worker excepted). `src/hosts/types.ts` defines what OpenRelay needs from the app running it: `ReaderHost` for the reader frame (storage, the offline store, image fetching for offline posts, file downloads, and the optional `accounts`) and `PageHost` for the content script (reader URL, toggle). `hosts/reader.ts` and `hosts/page.ts` return the browser-extension implementation, unless a wrapper app (Android WebView, Electron) has defined `globalThis.openRelayReaderHost` / `openRelayPageHost` first. The reader origin the bridge trusts comes from `PageHost.readerUrl()`. `docs/handover-android-electron.md` covers the wrapper apps.

### Accounts

More than one account per site, switched from the drawer's header (Relay's account header; `AccountHeader`/`AccountSwitcher` in `Drawer.tsx`, sheets in `AccountSheets.tsx`). A site's sign-in is its cookies, so switching swaps them:

- The host does the swapping, behind the optional `ReaderHost.accounts` (`AccountSessions` in `hosts/types.ts`): `save`/`restore`/`clear`/`forget`/`revoke` a site's cookies under an account name. Cookie values never reach the reader or its `HostStorage`. The extension keeps them under `openrelay-accounts:` in `chrome.storage.local` (`extensionStorage` filters them out of `getAll` and `onChanged`), in the reader tab's own cookie store; the pure parts are `hosts/cookies.ts`. The desktop app keeps them in `openrelay-accounts.json`, Android in its private storage (`CookieManager` gives only `name=value`, so restored cookies lose their expiry and HttpOnly).
- The reader keeps only names, per site, under `siteKey("accounts")` (`lib/accounts.ts`; the pure state changes are `lib/accountState.ts`). A single account isn't listed until a second is added. `ensureAccount` calls `followSignedIn`, which finishes an add and follows sign-ins made on the site itself.
- Every switch, add or sign-out reloads the tab (adding loads the sign-in page, which `sourceUrl()` allows), so the page, the content script and its modhash start over as the new account.

### Cloud sync

Settings › Sync across devices (`screens/SyncScreen.tsx`) syncs saved media (muted communities sync with Reddit instead; the file keeps the `muted` older versions wrote, untouched) through a synced folder (desktop and Android) or Google Drive, OneDrive, Dropbox or GitHub. Plan and registrations: `docs/cloud-sync-plan.md`.

- `lib/syncState.ts` (pure, tested): the file (`openrelay-sync.json`) and the three-way merge of the base (what the service held after this device's last sync, kept in `cloud-sync`), local and remote. Removals need no tombstones, so code that changes the lists doesn't know about sync. Anything read from a service goes through `parseSavedMedia` (`parseMutedSites` for the passed-through `muted`).
- `lib/syncBackends.ts`: one `SyncBackend` per service, each limited to its app folder (GitHub: one private repo, checked before every read and write) with a conditional write (`conflict` makes `syncNow` read and merge again once).
- `lib/cloudAuth.ts`: OAuth with PKCE (Google in the extension uses the token response and silent re-auth, having no secret), GitHub's device flow, and pasted tokens. Client IDs come from `__OPENRELAY_CLOUD__` (`tools/build.mjs`, from `cloud.config.json` or `OPENRELAY_*` variables); a service without one isn't offered.
- `lib/cloudSync.ts`: the flow, `useCloudSync`, and writing results back through `replaceSaved` (its cache don't watch storage).
- Saved originals live outside the link list in the host offline store (`reply:<uuid>`, indexed by `saved-copy:<savedKey>`). `lib/savedCopies.ts` handles downloads and recovery from offline posts. The reader requests Reddit media access on a click, respects the Giphy setting and uses credential-free CORS for other saved images. Optional file sync (`lib/syncCopies.ts`) uses a separate versioned media index and checksummed parts so link-only clients keep their current format.
- A synced folder is the optional `ReaderHost.syncFolder` (`SyncFolder`): the host picks a folder the viewer's own sync app keeps in sync and reads/writes only `openrelay-sync.json` and validated `openrelay-media-*.json` files there, versioned by content hash; it is itself the `SyncBackend`. The desktop app keeps the path in `openrelay-cloud.json` (`folder:path`); Android uses the Storage Access Framework with a persisted grant (`folder:uri` in `cloud.json`). The extension has none.
- The host's `ReaderHost.cloud` (`CloudAuth`) opens sign-in pages, sends token requests only to `CLOUD_POST_URLS` (mirrored in `main.js` and `MainActivity.kt`) and keeps tokens out of `HostStorage`: `openrelay-cloud:` keys in the extension (via the optional `identity` permission, required in Firefox's manifest), `openrelay-cloud.json` with `safeStorage` on desktop (sign-in back on `127.0.0.1:53682`), `cloud.json` on Android (back at `io.github.cwtf.openrelay:/oauth`).

### Android inbox notifications

`apps/android/.../InboxNotifications.kt` is the one Reddit/Lemmy client outside the content script: a WorkManager job (every 15 minutes, WorkManager's minimum; keep it there) reads the unread inbox with the WebView's cookies and user agent, never marks anything read, and posts notifications. The reader turns it on through the optional `ReaderHost.notifications` (Settings shows the toggle only on Android). The host keeps that state in its own preferences, not in reader storage. Its parsing is unit-tested in Kotlin (`cd apps/android && ./gradlew testDebugUnitTest`), not by `npm test`.

### Desktop app (`apps/desktop/`)

Plain JavaScript, no bundler; it uses the built `dist/` files, never `src/` directly.

- `src/main.js` (main process): a `BrowserWindow` on `https://www.reddit.com/` in the `persist:openrelay` session. It serves the copied build from the privileged `openrelay://reader` scheme (`bypassCSP`, so Reddit's CSP can't block the frame), with the extension's page CSP. Its IPC handlers (storage in `userData/openrelay-storage.json`, downloads) reject any sender frame whose origin isn't `openrelay://reader`. It hands `content.js` only to Reddit top frames. Before anything loads, it removes `Electron/…` and `OpenRelay/…` from `app.userAgentFallback`, because Reddit answers its JSON endpoints with 403 to a user agent that names them (confirmed on real Reddit). Keep it app-wide: a session-only `setUserAgent` misses the reader iframe's requests. It also sets the new-window rules (Reddit URLs in a new window on the same session, others in the link viewer, or via `shell.openExternal` when the reader's `linksInApp` pref is off), the permission allowlist, and the View menu's `toggle-reader` item.
- `src/preload.cjs` (sandboxed, so CommonJS and a single file): runs in every frame. On a Reddit top frame it defines `openRelayPageHost` and runs `content.js` in isolated world 1001 on `DOMContentLoaded`. That world has its own CSP and the page's security origin, so its fetches are same-origin with Reddit and it is exempt from Reddit's CSP. On the `openrelay://reader` frame it exposes `openRelayReaderHost` through `contextBridge`. Every other frame gets nothing.
- The link viewer (`openLink` in `main.js`): another site's page in a `WebContentsView` over the window, in its own `persist:openrelay-links` partition (no Reddit cookies, no preload, fullscreen and clipboard-write only), under a bar (`link-bar.html` + its sandboxed preload `link-bar.cjs`, which talks only through `openrelay:link-bar`). Android opens the same links in a Custom Tab (`openInApp` in `MainActivity.kt`), or in the app that handles them. Both hosts set `ReaderHost.inAppLinks` and read `linksInApp` from the reader's saved `openrelay:prefs`.
- `test/hook.cjs` is loaded with `electron -r` by the smoke test only. It sets a throwaway `userData`, keeps windows rendering when occluded, and cancels every request until the fixture routes are in place. In the test, resize the real window (`setContentSize`), not Playwright's viewport: an emulated viewport larger than the window puts clicks outside it.

### The bridge is a security boundary

`content.ts` accepts messages only from its own iframe with the extension origin, and handles a fixed set of actions (Reddit's provider, `src/providers/reddit/page.ts`, handles all but `navigate`):

- `json`: GET, only if `allowedJsonPath()` matches `READ_ROUTES` in `src/providers/reddit/reddit.ts`. **A new read endpoint must be added to that allowlist.**
- `snapshot`: scrapes the already-loaded page DOM (`snapshot.ts`, handling both `shreddit-*` new Reddit and `.thing` old Reddit). It is the fallback when JSON is blocked or rate-limited.
- `search-page`: GETs Reddit's HTML search (`allowedSearchPagePath()` in `src/providers/reddit/search.ts`) and returns only the post IDs and next-page path. The reader then loads the posts from `/api/info.json`, or from each post's `/comments/<id>.json` when that is refused too. This is the fallback when `/search.json` is refused (403). With `{ kind: "comments" }` it reads new Reddit's comment search instead (`parseCommentSearchPage`: each result's tracking blob gives the comment, its post and the post's title) for the comment half of the profile search (`ProfileSearchScreen`, opened from the profile header's search icon; `searchUser(…, "comment", …)`; `/search.json` returns no comments, so posts use the post search). Its All scope runs both and merges them (`client/lib/profileSearch.ts`, with the pure merge and two-search cursor in `providers/profileSearch.ts`). The search is a `CommentQuery` (`src/providers/commentQuery.ts`), which the Advanced sheet (`components/ProfileSearch.tsx`) builds and each site writes in its own form; `archivedUserPosts`/`archivedUserComments` in `lib/archive.ts` send it to Arctic Shift only when "Search more on Arctic Shift" is pressed.
- `html`: new Reddit's server-rendered pieces, for when Reddit refuses JSON (signed out, every `.json` read gets a 403 block page; `read()` in `reddit/page.ts` tells that apart from a 403 that gives a `reason`, such as a private community). Only paths `allowedHtmlPath()` in `src/providers/reddit/shreddit.ts` allows: a community's or the popular feed's next page, a post's own page, its comments, and with a `cursor` the "more comments" piece, which is a POST like on Reddit. The content script parses them with `readHtmlPage` (`snapshot.ts`, which also unpacks the comments Reddit defers into `<template>`s) and returns only posts, comments and the next cursors. In the reader, `orHtml` in `reddit/reader.ts` switches the session to HTML after the first refusal (never on old Reddit, which sends signed-out visitors to login).
- `vote` / `vote-status`: `votes.ts` first clicks the native Reddit vote control for that thing ID. If none is on the page, `apiVote` posts to `/api/vote`.
- `action`: a write, which must be an entry in the `ACTIONS` table in `src/providers/reddit/writes.ts`, with validated params. **New writes go there.**
- `upload`: an image or GIF for a reply. `decodeImage()` in `src/providers/upload.ts` checks its type (PNG, JPEG, GIF, WebP), first bytes and size (20 MB), and names it `image.<ext>`. Reddit's `apiUpload` gets a lease the way new Reddit's composer does (`CreateMediaUploadLease` POSTed as JSON to `/svc/shreddit/graphql` with the `csrf_token` cookie's value in the body; `/api/media/asset.json` takes only OAuth tokens and answers a browser session with 403) and posts the file, without credentials, only to the S3 host `UPLOAD_HOST` allows; a `comment` or `edit` whose text refers to uploaded media (`![img](<asset id>)`) is sent as `richtext_json`, converted by Reddit's `/api/convert_rte_body_format`. Lemmy's `lemmyUpload` posts to `/pictrs/image`. The bridge carries the bytes as base64, because the Android app's bridge carries only strings.
- `muted`: Reddit's own muted communities (`reddit/mutes.ts`, www.reddit.com only). `list` reads the names from `/settings/preferences`'s `<settings-preferences initialState>`; `mute`/`unmute` look up the `t5_` ID in `about.json` and send new Reddit's `UpdateSubredditMuteSettings`/`DeleteSubredditMuteSettings` GraphQL calls with the CSRF token. The reader reaches it through `ReaderProvider.siteMutes`. In `lib/muted.ts`, each account has its own list (`mutedListKey`: `muted-communities:<account>`, signed out the old `muted-communities`; **Import** copies another in only when asked). Signed in, it's kept in step with Reddit's: `planSiteMutes`' three-way merge against `siteKey("muted-synced:<account>")` (none the first time, so Reddit's list is taken as is), then what `waitingChanges` finds is sent one at a time, paced like saving a feed for offline; when Reddit fails, changes wait for the next sync.
- `me`: account name and avatar only.
- `navigate`: the drawer's source switcher (handled by `content.ts` itself, for every site). Loads Reddit's front page, or a Lemmy instance's front page or a hybrid feed item's page on it, in the tab, and only those (`sourceUrl()` in `src/extension/sources.ts`). Added instances are kept under the `lemmy-instances` storage key (`src/client/lib/sources.ts`).

The session modhash (CSRF token) is fetched and kept only in the content script and never sent to the reader. The README's "Data and permissions" section is the user-facing promise: only the `storage` and `unlimitedStorage` permissions (plus optional ones asked for when used: `downloads`, `cookies` for keeping more than one account, and host access to Reddit's image hosts for offline images, for keeping starred images and for uploading a saved Reddit image again in a reply: `reuploads` in `lib/savedMedia.ts`, fetched through `mediaAccess()` in `lib/offline.ts`), no third-party hosts apart from images the user saves, the optional Giphy GIFs and archive lookups (`lib/archive.ts`, Arctic Shift on explicit restore or profile search, automatic PullPush fallback for missing thread items, then Wayback for remaining gaps with optional access requested on the restore tap. Wayback in `lib/wayback.ts` uses `archive.org` for capture times and optional host access or native fetch for dated Reddit replays on `web.archive.org`, parsed as inert text, with a separate calendar link), and the storage service connected for cloud sync (`lib/syncBackends.ts`, only on Sync now or, if turned on, when the reader opens), GitHub's latest-release API (`lib/updates.ts`, only when you press Settings' Check for updates; the version it compares is the manifest's, injected as `__OPENRELAY_VERSION__` by `tools/build.mjs`; `build:apps -- --publish` makes a draft, which the check ignores until it's published), and the inbox read with `mark=false`. Keep changes consistent with it.

### Data flow

- `src/providers/reddit/reddit.ts` holds the shared normalizers (raw Reddit JSON → presentation models), plus `parseRoute` and `safeUrl`. Both the reader provider (`reddit/reader.ts`) and the DOM snapshot use them, so live and fallback data have the same shape.
- `src/shared/api.ts` defines those presentation models (`PostSummary`, `PostDetail`, `CommentNode`, `Community`, …), plus `PageRoute`, the listing section types and `ApiFailure`.
- `src/client/lib/api.ts` is the reader's data layer as the screens see it (`fetchFeed`, `fetchPost`, `runAction`, …), backed by the page's reader provider. Reddit's seeds the first feed/search from the page snapshot and falls back to it when a fetch fails.

### Reader app

- `app/App.tsx` is the shell: screen stack, drawer, sheets, media viewer, and Relay's dual-pane layout (listing left, post right). Screens navigate through `useNav()` (`NavContext` in `app/nav.ts`) and learn which pane they're in from `usePane()`. Dual-pane rules are in `lib/panes.ts`. Each pushed screen adds a browser history entry, so the in-app back arrow, browser back and Android's back gesture all pop it. `openCommunity` (from a post, a card or a link) pushes a `community` screen, so back returns to where you were; only the title sheet's `switchCommunity` changes the feed on top in place. `nav.current` is the top-most community shown.
- The inbox search (`InboxSearchScreen`, from the Inbox header's search icon) uses no search endpoint, since neither site has one: `useInboxSearch` (`client/lib/inboxSearch.ts`) reads the inbox listing through `fetchInbox(section, after, 100)` (`mark=false` as always), three pages a run, and keeps what `matchesInbox` (`providers/inboxSearch.ts`) accepts. Matches are marked with the CSS Custom Highlight API (`lib/highlight.ts`), not by changing the Markdown. Entries share the Inbox's actions through `useInboxActions`.
- Preferences are in `app/prefs.tsx` and are applied to `document` before first render (`reader.tsx`).
- Persistence: always use `lib/storage.ts` (`readJson`/`writeJson`/`RecentSet`), never `localStorage`. It is a synchronous in-memory cache over the host's storage (`chrome.storage.local` in the extension), loaded by `initStorage()` before the app renders. Posts saved for offline reading don't go there: `lib/offlineStore.ts` keeps them in the host's `OfflineStore`, read one entry at a time (`openrelay-offline:` keys in `chrome.storage.local`, an `offline/` folder of JSON files in the wrapper apps). `reader.html#offline` is the reader opened without Reddit: `bridge()` fails at once, `fetchPost` reads saved copies, and `OfflineScreen` replaces the feed. Images saved with a post are `media:` entries; so is a post's v.redd.it video, joined with its sound by `redditVideo` in `lib/platform.ts` (v.redd.it allows CORS, so the reader fetches it itself). Saved pages keep Reddit's URLs; `withOfflineMedia` swaps them for `blob:` URLs when shown and drops a saved video's `hls`, so players use the file. Chrome denies `localStorage` to the extension frame when third-party cookies are blocked, which the browser tests exercise.
- Styling: `styles/theme.css` holds the design tokens/themes, `reader.css` the components, and `markdown.css` the custom Reddit Markdown renderer (`lib/markdownParser.ts` + `lib/markdown.tsx`).

## Repo notes

- `dist/`, `dist-firefox/`, `*.xpi`, `dist.crx`, `dist.pem` (the extension signing key) and `test-results/` are git-ignored. Never commit `dist.pem`, `apps/android/keystore.properties` or the `.jks` keystore.
- `releases/` holds the official packages that `build:apps` puts there, one subfolder per platform. `android/`, `chrome/` and `firefox/` are committed (`.gitignore` re-includes their `.zip` and `.xpi` files); `desktop/` is git-ignored, because the exes are about 98 MiB, too close to GitHub's 100 MiB file limit, and they're published only as GitHub Release assets (`--publish`). The script refuses to copy a committed package over 100 MiB. The `.crx` is signed with `dist.pem` by `tools/extension-packages.mjs` (CRX3 and zip in plain Node), so the extension ID stays `hgeofllbbcejfkcojkpkdkpkkdijgbaj`. The desktop build's `compression: "maximum"`, English-only `electronLanguages` and the installer's `differentialPackage: false` (solid compression; there's no electron-updater) keep the downloads small.
- The README lists the unit-test count ("180 unit tests"). Update it if you add or remove tests.

# If Reddit blocks signed-in .json requests

Plan based on v0.5.12 (`503134b`). OpenRelay now falls back automatically for supported page reads and native controls. See [current limits](../README.md#limits) and the [signed-in outage drill](../tools/dom-smoke.mjs). The broader safeguards below remain a roadmap, including full cross-tab session isolation and recovery on each packaged host.

**Ship the safety fixes before a block.** A user should be able to open a thread, keep what they wrote, and return to Original Reddit without losing their saved account or mistaking Popular for Home. If Reddit withdraws access entirely, keep offline reading and local tools usable. Full account functionality depends on an authorized way to read and write for the current user.

## If it happens today

1. **Establish scope.** Record the build, host, whether the site itself works, and the failing route family, HTTP status and response type. Separate a single private community, rate limiting, and a login challenge from widespread refusal. Use existing failures and sanitized fixtures. Keep cookies, tokens, usernames, private URLs and response bodies out of reports.
2. **Give users a safe path.** On the current build, a sign-in prompt can mean verification failed. Advise users to copy unsent text, check Original Reddit before resubmitting, and avoid clearing storage, refreshing subscriptions or switching accounts to fix it. Already downloaded posts remain available offline.
3. **Reproduce locally.** Start with the signed-in test scenario below. After the safety release, let the affected operation pause automatically. On older builds, prioritize a patch for account and subscription handling over adding new data sources. If Reddit explicitly withdraws access, suspend the affected requests.
4. **Release and verify.** Run the gates below, publish the affected features and safe alternatives in release notes, and test recovery with an existing profile. A rollback to a build that clears caches on 403 is unsafe. Disable a failing fallback and keep the data protections.

## First release — protect state and bound failures

### 1. Preserve the reason a request failed

The [page provider](../src/providers/reddit/page.ts) currently returns `null` for a failed account read. The [content script](../src/extension/content.ts) and [reader bridge](../src/extension/bridge.ts) pass errors as text. [Reader fallback](../src/providers/reddit/reader.ts) matches that text and can switch several unrelated reads to HTML for the entire session.

Carry a small, optional error code and HTTP status alongside the existing message. Keep the bridge compatible with an old content script. Treat an ambiguous legacy `null` as unverified until the tab reloads. Keep these decisions in the Reddit provider so Lemmy keeps its current behavior.

| Observed response | Decision |
| --- | --- |
| Valid account or positive evidence of logout | Confirm that state. Explicit user sign-out still works. |
| 401, generic 403, or unexpected login HTML | Mark the affected operation unavailable. If identity failed, mark it unverified. Offer Original Reddit. |
| Community-specific denial, quarantine, or challenge | Respect the restriction. Stop that request and leave unrelated communities alone. |
| 429 | Honor the retry window. Pause background work and avoid parallel retries through other routes. |
| Timeout, 5xx, malformed JSON, or unexpected response shape | Keep the last good data. Treat the result as unknown, including for archive comparisons. |

Track failures in memory by site, session and operation. Start with identity, feeds, threads, search, subscriptions and writes. Coalesce concurrent requests. For a single ambiguous refusal, stop the failed request and leave other operations available. Once a route family is known to be unavailable, skip dependent requests, including background prefetch and bulk offline jobs. Allow one normal read on manual retry or after a bounded cooldown, respecting any longer server delay. Never probe with a write.

### 2. Separate remembered identity from verified identity

Replace the current assumption that a cached account is active with three explicit states. Only a positive identity check for this session enables account actions.

| State | What the reader may do |
| --- | --- |
| Verified | Show this account's data and enable its available actions. |
| Unverified | Preserve stored data, hide private views, pause account actions, and offer a retry. |
| Signed out | Clear the active selection and show the signed-out view. Keep intentionally saved switcher entries. |

On sign-out or account switch, invalidate the old session immediately. Tag pending work with the session it started in. Recheck before committing results, saving cookies or sending a queued action. An old tab must not repopulate the shared cache after a switch in another tab.

- In [account](../src/client/lib/account.ts) and [accounts](../src/client/lib/accounts.ts), keep the last known account and switcher entries on an inconclusive read. Show “Couldn’t verify your Reddit account” with **Retry** and **Original Reddit**. A saved name alone cannot authorize writes, cookie saves, mute sync, or personalization. Guard account switching against saving unknown cookies over a known account.
- In [subscriptions](../src/client/lib/subscriptions.ts), replace the list only after a complete, validated refresh for the same verified account. Associate new caches with their owner. Preserve legacy unowned lists without exposing them to another account. Show stale data only to its verified owner with a last-updated time. An empty successful listing can clear the list. A failed second page cannot.
- Gate [For You](../src/client/lib/personalFeed.ts), [recommendations](../src/client/components/Recommendations.tsx) and [mute sync](../src/client/lib/muted.ts) on their actual prerequisites. Never send stale subscriptions to a model. Keep pending mute changes with their owner until identity and remote state are confirmed.

### 3. Make submission outcomes explicit

[Writes](../src/providers/reddit/writes.ts) obtain a modhash from `/api/me.json` separately from account display. A cached token can outlive an identity failure. Apply the guard to both the UI and page handler, including [voting](../src/providers/reddit/page.ts), uploads and queued work. Keep credentials inside the page or host boundary.

- **Before sending**, require verified identity and an available write path. Disable dependent actions, including media uploads when publishing is unavailable. Keep drafts accessible for copying. Offer the relevant Reddit page without automatically transferring private text.
- **After sending**, distinguish confirmed success, explicit refusal, and unknown outcome. An HTML block page with status 200 must never become a successful empty JSON response. A failed follow-up lookup does not prove a submission failed. Preserve text, show “Check Reddit before sending again”, and never replay an uncertain action. Keep existing retries only for definitive refusals where duplication is impossible.

## Second release — preserve reading quality

Use already permitted sources only while available. Keep the current bridge allowlists and origin checks. Make the fallback visible wherever it changes what the reader sees.

| Surface | Intended behavior during a block |
| --- | --- |
| Home and For You | Keep the loaded page where safe. Stop pagination if the personalized source is unavailable. Offer **Open Popular** explicitly. Fix the shared Home/Popular mapping in [shreddit.ts](../src/providers/reddit/shreddit.ts). |
| Communities, posts and replies | Keep the existing page snapshot and permitted HTML support. Validate parsed content and cursors. Stop on repeats or missing data. Label partial threads. For unavailable context, offer the full thread. |
| Search and profiles | Stop the [per-result JSON lookups](../src/providers/reddit/reader.ts) once the required routes are known to fail. Show supported results already present on the page or offer Reddit search. Never report “no results” for a failed lookup. |
| Archive | In [ProfileSearch](../src/client/components/ProfileSearch.tsx) and [archive](../src/client/lib/archive.ts), distinguish “live status unknown” from “removed”. Keep archive access opt-in. |
| Old Reddit, combined communities and Hybrid | Offer the original page when pagination is unavailable. In [Hybrid](../src/client/lib/hybrid.ts), offer a clearly labeled Lemmy-only view if Reddit fails. Keep standalone Lemmy independent. |
| Offline copies | Preserve the last good copy if a refresh fails or produces an incomplete thread. Keep local settings, read markers, filters and saved media usable without account verification. |

## Longer term — decide which features can return

Inventory approved access for identity, personalized feeds, subscriptions, inbox, moderation and writes separately. Check [Reddit’s Responsible Builder Policy](https://support.reddithelp.com/hc/en-us/articles/42728983564564-Responsible-Builder-Policy) and [developer access guidance](https://support.reddithelp.com/hc/en-us/articles/14945211791892-Developer-Platform-Accessing-Reddit-Data) before committing to a replacement. Confirm that the intended reader and each host are supported. A login cookie or an available endpoint alone does not establish approval.

Restore one capability at a time behind the existing provider interface. Start with identity and a read-only listing. Require account-switch, revocation and recovery tests before enabling writes. If no supported integration is available, retain Original Reddit handoffs and local features. No proxy, new credential store or remote switch is needed for the first release.

## Release gates and recovery drill

Extend the existing fixture suites. Keep the simulated Reddit session signed in throughout the block. Assert the visible result, stored values **and** outbound request counts.

For the main drill, first load a known account, two pages of subscriptions, a personalized Home post and a saved offline thread. Send one successful fixture vote to prime the token cache. Then make the fixture return a generic 403 for every Reddit path ending in `.json`, leaving cookies and ordinary pages intact. Force account and subscription refreshes so a fresh cache cannot hide the failure. Repeat after a reload and with no saved data. Use distinct Home and Popular post IDs so a mislabeled feed fails the test.

| Fixture | Required result |
| --- | --- |
| [Account](../tools/account-smoke.mjs) — block only `/api/me.json`, then only subscription page two | No false logout, lost list, stale recommendation export or sign-in loop. Unaffected routes still work. |
| [Accounts](../tools/accounts-smoke.mjs) — switch A to B during an outstanding read, then restore access | No cookie overwrite, cross-account data, or delayed A response applied to B. Revalidate B before re-enabling actions. |
| [Browser](../tools/browser-smoke.mjs) — block all authenticated `.json` requests, then also deny HTML | No silent Home substitution or repeated lookup burst. Verify a readable fixture thread first, then an honest unavailable state. Include Old Reddit and a cold start with no cache. |
| [Votes](../tools/vote-smoke.mjs) and [account](../tools/account-smoke.mjs) — warm token, cold token, 200 HTML, timeout after POST | Zero writes while unverified. No false success or duplicate submission. Draft text remains recoverable. |
| [Archive](../tools/archive-smoke.mjs), [offline](../tools/offline-smoke.mjs) and [Lemmy](../tools/lemmy-smoke.mjs) | Unknown live status stays unknown. Good offline copies survive. Lemmy continues to work. |

Add unit cases for reasoned 403, 401, 429, malformed bodies, real logout, valid empty listings and recovery after cooldown. Run `npm run check`, then `npm run test:browser` against that fresh build. Exercise Firefox, Electron and Android with their packaged bridge before releasing to each host.

**Run the recovery drill in stages.** Restore thread reads while identity still fails. Reading should recover independently. Restore identity as B, then release a delayed response for A. Verify B remains active, A's private data stays hidden, and no saved session is overwritten. Restore subscriptions last and verify a complete refresh for B. Require a new user gesture for any submission. Clear notices per recovered feature and keep the fixtures permanently.

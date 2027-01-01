# OpenRelay for Reddit/Lemmy

A **Relay-style reader for Reddit and Lemmy**, available as a browser extension, desktop app and Android app. Inspired by **Relay for Reddit**, the Android app by DBrandy, OpenRelay brings gestures, threaded comments, rich media and dual-pane browsing to the sites you already use.

## Key features

- **The same reader across browser, desktop and Android.** Use OpenRelay in Chrome or Firefox (including the Chrome extension in Edge Canary on Android), as a desktop app for Windows, macOS and Linux, or as an Android app. All share the same reader and core code.
- **Your existing site session, with no API key or OpenRelay server.** OpenRelay shows the site's own pages with its reader on top and uses the account signed in there. Vote, reply, post and use account features from the reader without setting up API credentials or hosting a service.
- **Reddit and Lemmy in one familiar interface.** Switch between Reddit and your [Lemmy instances](#lemmy), with consistent cards, comment threads, media viewing and offline reading. Each source uses its own signed-in account.
- **Favourite memes and GIFs for your next reply.** Star images and GIFs as you browse, then [reuse them from the reply composer](#saved-gifs-and-images). Your personal collection is stored locally and shared between Reddit and your Lemmy instances within the same OpenRelay installation.
- **Offline reading with comments and media.** [Save individual posts or batches from a feed](#offline-reading), including comments, supported images and Reddit-hosted videos with sound. Repeating a feed save continues with posts you haven't saved yet, and saved copies remain available when the site won't load.
- **Archive restoration inside the thread.** [Restore removed posts and comments](#removed-threads) from Arctic Shift on demand, shown in place with archive badges. Unavailable Reddit threads can be rebuilt as read-only copies; content deleted by its author is left alone.
- **A Relay-style reading experience on screens of every size.** Choose cards, compact or list layouts, customize themes, navigate comments with rails and gestures, open images and videos in the media viewer, and browse the feed beside a thread in the dual-pane layout.

<img width="1645" height="990" alt="image" src="https://github.com/user-attachments/assets/86a7fe14-74a2-4cf4-9aed-b81fe559c4f6" />

## Downloads

Release packages are on the [Releases page](https://github.com/cwtf/OpenRelay/releases): the Windows installer and portable exe, the Android APK, the Chrome extension (`.zip` and signed `.crx`) and the Firefox add-on. `npm run build:apps` rebuilds all of them into **releases/**, which is git-ignored (`-- chrome`, `-- firefox`, `-- exe` or `-- apk` for some), and `-- --publish` uploads them to the release for the current version.

## Install in Chrome

The built extension is in **dist/**, or unzip **OpenRelay-*-chrome.zip** from the [Releases page](https://github.com/cwtf/OpenRelay/releases) and use that folder.

1. Open **chrome://extensions** in Chrome.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and select this project's **dist** folder.
4. Open or refresh a Reddit page. Existing tabs need a refresh after installation.
5. Pin **OpenRelay for Reddit/Lemmy** if you want a toolbar toggle.

Press **Original**, the first button in the bar at the bottom of every reader screen, to restore the loaded page. Click the extension toolbar icon to reopen the reader. Native mode persists during navigation in that document; Reddit links opened through voting/reply actions include `openrelay=off` to keep their controls visible.

## Install in Firefox

`npm run build` also writes a Firefox copy of the extension to **dist-firefox/** (Firefox 140 or later).

1. Open **about:debugging#/runtime/this-firefox** in Firefox.
2. Click **Load Temporary Add-on…** and select **dist-firefox/manifest.json**.
3. Open or refresh a Reddit page.

**OpenRelay-*-unsigned.xpi** on the [Releases page](https://github.com/cwtf/OpenRelay/releases) is the same add-on packed for signing or for **Load Temporary Add-on…**. Firefox removes temporary add-ons when it restarts. To keep it installed, have Mozilla sign it, for example with `web-ext sign` as an unlisted add-on on addons.mozilla.org. Firefox for Android (142 or later) also installs only signed add-ons. The add-on ID, `openrelay-reddit@cwtf`, is set in `tools/build.mjs`; keep it unchanged once the add-on is published, or updates won't reach existing installs.

## Install in Edge Canary on Android

Microsoft Edge Canary for Android can sideload extensions from a `.crx` file, so the extension also runs on Android, as an alternative to the [Android app](#android-app).

1. Download **OpenRelay-*.crx** from the [Releases page](https://github.com/cwtf/OpenRelay/releases). To pack it yourself, `npm run build:apps -- chrome` signs it with **dist.pem** in the repo root. Without that key, pack **dist** in **chrome://extensions** with **Developer mode** on (**Pack extension**); Chrome writes **dist.crx** and a new private key, **dist.pem**, next to the folder. Keep the key to sign later updates, and don't share it.
2. Copy the `.crx` to your phone.
3. Install **Microsoft Edge Canary** from Google Play.
4. In Edge Canary, open **Settings → About Microsoft Edge** and tap the build number repeatedly until developer options are enabled.
5. Go back to **Settings**, open **Developer options** and tap **Extension install by crx**. Pick the `.crx` and confirm the install.
6. Open or refresh a Reddit page. The extension appears in Edge's **Extensions** menu, where you can toggle the reader.

To update, install the new `.crx` the same way. It must be signed with the same **dist.pem** (`build:apps` does that; Chrome's **Pack extension** dialog has a **Private key file** field).

## Desktop app (Windows, macOS, Linux)

**apps/desktop/** wraps OpenRelay in Electron: a Reddit window with the reader on top, as in a browser tab with the extension.

On Windows, download **OpenRelay-*-setup.exe** or the single-file **OpenRelay-*-portable.exe** from the [Releases page](https://github.com/cwtf/OpenRelay/releases). Builds for macOS and Linux aren't published, so build those yourself, as described below.

To run it from source:

```sh
npm ci
cd apps/desktop
npm ci
npm run build
npm start
```

`npm run build` builds the shared code at the repository root and copies `reader.html`, `assets/` and `content.js` into **apps/desktop/openrelay/**.

To package it, run `npm run dist` in **apps/desktop/**. It uses electron-builder to build for the platform you run it on. On Windows that is an installer, **release/OpenRelay-1.2.0-setup.exe** (per user, no administrator rights needed), and a single-file **release/OpenRelay-1.2.0-portable.exe**. On macOS it is a `.dmg`, and on Linux an AppImage. The builds aren't code-signed, so Windows SmartScreen warns on first run (**More info → Run anyway**), and macOS needs right-click → **Open**. The app uses OpenRelay's blue Reply R icon. Packaged builds turn on Electron's security fuses. They can't be run as Node or debugged through Node's inspector, they load the app only from its integrity-checked `app.asar`, and they encrypt the cookie store with the operating system's key store. [docs/packaging-desktop.md](docs/packaging-desktop.md) walks through packaging step by step, including `.deb` packages, building for macOS and Linux, signing, icons and troubleshooting.

Sign in to Reddit inside the app, with your Reddit username and password. Google and Apple sign-in refuse to run in embedded browsers such as Electron. **View → Toggle OpenRelay / Original Site** (Ctrl+Shift+R, or Cmd+Shift+R on macOS) replaces the extension's toolbar button. Reddit links, including the login page, open in another app window with the same session. Other links open over the reader in the same window, with a bar to go back, open the page in your default browser or close it (Esc); they get a session of their own, without your Reddit sign-in. Turn off **Settings › Links › Open links in the app** to send them to your default browser instead.

## Android app

**apps/android/** wraps OpenRelay in an Android app (Android 10 or later): Reddit in one WebView, with the reader in a second WebView over it. Reddit's CSP doesn't allow the reader's origin as an iframe, so the app shows the reader itself and relays the bridge's messages between the two views.

To install it, copy **OpenRelay-*.apk** from the [Releases page](https://github.com/cwtf/OpenRelay/releases) to your phone and open it. Android asks you to allow installs from the app you opened it with (your file manager or browser). The app isn't on Google Play.

**Original**, the first button in the bar at the bottom of every reader screen, shows Reddit's own page; an **OpenRelay** button at the bottom left of that page brings the reader back. Offline, the same spot in the bar is **Try Reddit**. Sign in to Reddit inside the app, with your Reddit username and password; Google and Apple sign-in refuse to run in WebViews. Reddit links load in the app, with the same session. Other links open in a Custom Tab over the app, coloured like the reader's theme, or in the app that handles them (YouTube's, say); turn off **Settings › Links › Open links in the app** to open them in your default browser instead.

**Settings → Inbox notifications** (Android app only) notifies you of new replies, mentions and messages on Reddit and on your Lemmy instances. Android asks for the notification permission when you turn it on. The app checks about every 15 minutes, when there's a connection; Android may check less often to save battery, especially if you rarely open the app. Turning it on doesn't notify you of what's already unread. Opening a notification opens the comment in the reader (a Reddit message opens in Reddit's own inbox), and nothing is marked read. A notification goes away by itself once that item is read.

The Android app is newer than the others, and not everything works yet:

- The back button goes back in Reddit's history, not the reader's own back stack.
- Videos can't go fullscreen.
- It has been checked against real Reddit signed out only.
- Inbox notifications haven't been tried on a device yet. Reddit may refuse the background check's requests, since they come from outside the WebView.

To build it from source you need the Android SDK and a JDK. Build the shared code first; the Gradle build copies `reader.html`, `assets/` and `content.js` from **dist/** into the app:

```sh
npm ci
npm run build
cd apps/android
./gradlew assembleDebug
```

The debug APK is **apps/android/app/build/outputs/apk/debug/app-debug.apk**. `npm run build:apps -- apk` builds the signed release APK into **releases/android/** instead. It needs **apps/android/keystore.properties** (copy **keystore.properties.example**; neither it nor the `.jks` keystore goes in git), or add `-- --debug` for a debug APK.

## AI chat

Tap the floating speech bubble to set up chat. Drag it or use the arrow keys to move it. The square corners in the header switch between the floating window and full screen. Minimize to keep reading. The sliders open API settings, including **Disconnect and forget key**.

Choose a provider, enter its API key and select or type a model ID your account can use. Pasting a key requests the provider's model list. You can also use **Load models** with a typed or saved key. The extension asks for access to the provider's host when loading models or saving. If listing is unavailable, enter the model ID manually. A listed model may still require separate chat permissions. [OpenAI API usage is billed separately from ChatGPT Plus](https://help.openai.com/en/articles/6950777-what-is-chatgpt-plus). **All providers** includes Claude, OpenRouter, OpenCode, NanoGPT, Ollama Cloud, DeepSeek, Qwen, Kimi, GLM, MiniMax and other services. For other OpenAI-compatible services or regional endpoints, select **Custom API** and enter the base URL up to, but excluding, `/chat/completions`.

For **Ollama** on this device, start the server, enter the exact installed model name and leave the key blank. In a browser, [allow the extension origin in Ollama](https://docs.ollama.com/faq#how-can-i-allow-additional-web-origins-to-access-ollama) using the `OLLAMA_ORIGINS` value shown in setup, then restart Ollama. Use HTTPS for remote servers. Only `localhost` and `127.0.0.1` can use HTTP.

AI replies support Markdown, including headings, lists, tables, code blocks and links. Images and videos appear as links so opening a reply doesn’t load remote media.

Ask a question directly. Chat sends your message and up to five recent exchanges to your provider. With automatic sharing on (the default), it includes the open post and a sample of loaded replies, including collapsed replies. It does not fetch more comments from that thread.

When a question needs other discussions, the AI can request one search on the current site. OpenRelay checks the keywords against your question, the previous two questions and the post title. Your provider can select up to three discussions from 12 result titles and compare their excerpts. This can cost extra provider calls. The search appears above the answer.

Open **Chat options** to turn off automatic thread sharing and site searches together. This choice persists across chats. Start a new chat to clear earlier discussion details. Page sharing and DuckDuckGo are separate opt-ins. Automatic deep research is on by default when automatic sharing is enabled. Turn off **Allow automatic deep research** to keep ordinary chat and single searches.

- **Share this page only** summarizes up to the first 100 loaded cards on Home, Popular, a community, search results or a public profile section. Check **Only cards in view** to use the cards intersecting the reader viewport instead. This sends your question, page details (including the search query or profile name when applicable), titles, excerpts and public statistics. It does not send chat history or fetch more posts. Private profile sections and inboxes are excluded.
- **Deep research** lets the model generate follow-up searches on the current site and optionally on the web. Search terms can reflect your question or discussion text. Your provider receives the question, result titles, excerpts from the open and selected discussions, and intermediate research notes. Research may use up to two recent questions to understand follow-ups. Avoid sensitive details. Multiple provider calls may incur charges.

**Search the web with DuckDuckGo** starts off. Turn it on once and it stays on until you uncheck it, including across new chats and restarts. Chat and **Deep research** share this setting in the same browser profile or app installation, including across accounts and open tabs. Each device keeps its own choice. Page summaries ignore the setting. In regular chat, web search replaces automatic site search.

In regular chat, each message with web search enabled runs one search. Your AI provider makes one extra call to generate keywords from your question, up to two previous questions and, when automatic sharing is enabled, the post title. DuckDuckGo receives those keywords. They may reflect sensitive details and may appear in browser history. The answer uses up to five search snippets alongside the usual chat context. OpenRelay shows the query above the answer. Use [Deep research](#deep-research) for follow-up searches and optional page reads.

Tap a citation to check the original post, reply or web result. The model can miss evidence or cite the wrong source. **Stop** discards the result and prevents further steps. A request already sent may still incur charges.

Chat is optional. Reading works without it. Apart from research sessions you choose to save, messages stay in memory until you clear the chat, change connection or reload the reader. The provider may keep its own records. Keys, chat and research sessions are excluded from OpenRelay sync. The extension keeps credentials in local extension storage, Android in private app storage, and desktop uses the operating system's encryption when available. Disconnecting removes the saved credentials. Browser host grants can be managed separately in the browser.

### Subreddit recommendations and For you

On Reddit, tap the feed title and choose **For you** below **Home** and **Popular**. Sign in and join at least one subreddit. The feed starts with posts from your subscriptions and gives favourites extra weight. Opening or refreshing it makes no AI requests. Reddit Home stays available.

In a new AI chat, choose **Find new subreddits** or **Build a personalized Home feed**. Edit the suggested prompt, choose **For you**, **Hidden gems** or **Surprise me**, and review the sharing checkbox before sending. OpenRelay refreshes the subscription list and sends your prompt and all current subreddit names to your configured provider in batches of up to 250. Feed requests also share prior topic keywords and the community mix. These requests exclude chat history, votes and post text. Subscription names can reveal personal interests. Each batch can incur charges.

OpenRelay checks suggestions against Reddit and excludes joined, muted, dismissed and adult communities. Tap a name to preview posts, **Open community** to browse, or **Join** to subscribe. The explanations come from the model and can be wrong. Building a feed also saves the verified suggestions, reasons, topics and ranking preferences locally for that account. No community is joined automatically.

Use **Tune feed** to choose **Joined only**, **Balanced** (about one discovery in five posts) or **More discovery** (up to half when enough joined posts are available). Tap a post’s explanation to give feedback. You can boost a topic, refine the feed in chat, make it your startup feed or reset personalization. OpenRelay ranks loaded Reddit posts locally and rotates through suggested communities as you scroll. The mix depends on available posts. For you refreshes every 15 minutes while idle, visible and at the top. Resetting clears the saved feed preferences and dismissals without changing Reddit subscriptions.

### AI Assist

After setting up AI chat, tap **AI Assist** beside the formatting tools in a comment or below the body of a new text post. Use **Rewrite**, **Shorten** or **Proofread** on your text. For **Tone** or **Translate**, choose a tone or language and tap **Generate**. **Draft** can start from a few notes in the editor, the post title or the excerpt you’re replying to.

Opening the panel sends nothing. Generating a suggestion sends your draft, including any Markdown links and image references, to the configured AI provider. **Draft** also sends the quoted excerpt or post title. Chat history, other comments and attachment files are excluded. AI Assist is unavailable in private messages.

Review the suggestion, then **Apply**, **Regenerate** or **Discard** it. You can **Undo** an applied suggestion until you edit the text again. **Stop** cancels a pending suggestion, though your provider may still charge for the request. Only **Send** or **Post** publishes your text.

### Deep research

Ask in chat for a thorough investigation or a broad comparison. The model can start deep research immediately or after a single site search. Watch progress in chat and press **Stop** to cancel. The scout looks for relevant evidence. The skeptic can run additional searches and read other discussions to check for conflicting reports. The chat model drafts the answer. The reviewer checks it against the excerpts. OpenRelay keeps findings with a matching source number and exact quote. Check the source yourself to see whether the quote supports the interpretation.

In **Chat options**, check **Share this page and allow feed pagination during research** to let Deep research inspect the listing captured when you send. It can read visible or loaded cards and continue a feed from the reader's cursor. Sharing Home can reveal your personalized recommendations. The agent can browse Home only when you share that feed. It can browse public feeds and communities even with the box unchecked. Saved sessions retain the shared snapshot and resume from it.

On Reddit, try “Summarize u/example’s recent activity and find their posts and comments about battery life.” You can name multiple accounts for comparison without opening their profiles first. Deep research can look up the public bio, join date and karma, read posts, comments or the combined overview, search by keyword and request more pages. The provider receives the usernames and retrieved excerpts. Profile citations open the account, while individual activity citations open the post or comment. The tools exclude private account sections and items Reddit marks as belonging to a private community.

Activity statistics cover the unique items retrieved for each account in the session. They include the sample dates, active UTC days, posts, comments, most frequent communities, average visible score and comments on sampled posts. If no activity has been collected yet, the statistics tool requests a recent overview. Filters, unavailable content and research limits can all affect the sample. Profile listings and searches use the shared five listing attempts. Profile details use the discussion read budget.

**Research activity** shows the model roles, searches, reads, failures and estimated token reservations. Each round can run up to three actions in parallel. Site and web searches, feed browsing and pagination share five attempts. Thread and web page reads, reply expansion and comment context share nine attempts. Each site search contributes up to 12 candidates. OpenRelay samples up to 100 listing cards and up to eight replies per discussion read, favoring words from the question and replies from the original poster. The model selects feed cursors, posts, comments and web results by reference. It cannot supply arbitrary URLs or change your account.

**Search the web with DuckDuckGo** is available in Chrome, Firefox, the desktop app and Android. It uses the same saved setting as [AI chat](#ai-chat). No search API key is needed. In Deep research, the model decides when to search. For example, try “Compare the advice in this discussion with the manufacturer's latest guidance. Search the web for the official instructions.”

DuckDuckGo receives the generated keywords, which may reflect shared content. OpenRelay collects up to five distinct HTTPS results per search and shares the titles, domains and snippets with your AI provider. The research timer continues during verification and page approval.

- The extensions ask for access to `html.duckduckgo.com` and extract results from a temporary background tab using your browser session. Queries may appear in browser history. If verification is needed, switch to that tab to complete it or close the tab to skip the search.
- The desktop app uses a temporary window with a separate in-memory browser session. Android uses a temporary WebView with third-party cookies disabled. Neither search view has access to the reader's native controls. If verification is needed, the app shows the search window or dialog. Close it to skip that search.

When the agent requests a result, review its URL and choose **Read page** or **Skip page**. OpenRelay retrieves HTML without cookies, referrers or redirects. The extensions also request site access, which can persist until revoked. Some pages require scripts or sign-in and cannot be read. Skipping keeps the search snippet. Web citations distinguish **Search result** from **Page** and open the original URL. Saved research includes web queries, URLs and collected evidence. Resuming can reuse that evidence even with new web searches turned off. Desktop and Android can fetch page text only for the last 100 result URLs collected in the current reader session. After restarting the app, search again to read a new page.

Under **Chat options**, **Research settings** defaults to five tool rounds, 180 seconds per run and 60,000 estimated tokens across the session. The limits apply once deep research starts. Earlier chat and quick search calls are separate. Drafting and review are included in the research budgets. Settings persist locally for the site, account and provider endpoint. You can enter model IDs on the same provider for scouting and for skepticism and review. Empty fields use the chat model. Models must follow JSON instructions. Transient provider failures get one retry.

To set an estimated dollar cap, enter the highest price per million tokens across your chosen models and a cap in USD. Zero disables the cap. OpenRelay estimates input at three UTF-8 bytes per token plus overhead and reserves the full requested output before each attempt. This is an estimate, not a billing guarantee. Requests already sent may still finish after you press **Stop**.

**Save sessions on this device** is off by default. Turn it on before sending to keep checkpoints, including questions, searches, excerpts, notes, drafts and results, in local reader storage. They remain after clearing chat or disconnecting. Use the same site, account and provider endpoint to **View**, **Resume** or **Delete** a session. Resume restores its settings and evidence. Adjust limits if needed and send to continue. Editing the question starts a new investigation. Unsaved interrupted work is available to resume until you start another request, clear chat, change connection or reload.

### Translate posts and comments

After setting up AI chat, open **Settings → Translation** and choose a language under **Translate to**. The default follows the browser or app language. Turn on **Show original alongside translation** to keep both versions visible.

A **Translate** shortcut appears beside the post title or in the comment header when OpenRelay detects a language different from your **Translate to** setting. Detection happens on your device. Android and desktop use a bundled language detector, and the browser extensions use it when the browser has no reliable answer. For short replies, mixed-language text, or anything without a shortcut, choose **Translate** from the actions menu. Tap **Original** in the header or **Show original** in the menu to switch back. Translated text is plain text. Use the original for clickable links, formatting and media.

Only tapping Translate sends the selected post title and text or the individual comment to your configured provider. Translation excludes chat history and other replies. Long items may take several requests, and cancelling cannot undo charges for requests already sent. The reader caches up to 100 translations in memory and clears them when you disconnect or reload.

## Removed threads

Use **Restore from archive** beside a removed post or comment to look up that item in [Arctic Shift](https://github.com/ArthurHeitmann/arctic_shift). Each button works independently. The archived text appears in place, with Reddit's votes, scores and replies. **Show removed** switches just that item back to Reddit's version. **Show archive copy** brings it back without another lookup. Posts and comments deleted by their authors are left as they are. When Reddit won't show a thread at all (removed by Reddit, or a private or banned community), the post screen offers the same button and rebuilds the whole thread from the archive as a read-only copy, sorted by Top, New or Old, with scores as they were when archived. If Arctic Shift is unavailable or a copy is missing, OpenRelay automatically checks PullPush for the missing post or comments. It keeps any copies already found. For a thread Reddit won't show, PullPush can supply a read-only post and up to 100 comments. The reader skips known author deletions, but older snapshots may predate a deletion.

If gaps remain, OpenRelay automatically checks the **Wayback Machine** for saved Reddit pages. The extension may ask for Wayback access when you press **Restore from archive**. Declining still lets Arctic Shift and PullPush run. It checks the latest snapshot and can try a second one near the time of posting for missing text. It fills gaps by Reddit ID, keeps previous restorations and marks recovered text **WAYBACK** with the capture date. If Reddit won't show the thread, the snapshot opens as a read-only discussion. Snapshots can omit comments and media. **Open Wayback calendar** lets you check other dates in a new tab.

## Searching a profile

The search icon at the top right of a profile opens a search of that person's posts and comments: type keywords, and Reddit's own post and comment searches run together, their results merged (by date for New; otherwise taking turns, each in its own order). **All · Posts · Comments** under the box narrows it to one. Go back to return to the profile. The **Advanced** button next to the box builds the search for you (all of these words, an exact phrase, any of these words, none of these words, a community, and the sort) and shows the search text it makes, so you don't need to remember Reddit's `subreddit:`, `OR` and `NOT`; typing them in the box works too. Reddit's search doesn't find everything, so under its results **Search more on Arctic Shift** asks the archive for more, with optional dates. Nothing is sent to Arctic Shift until you press it. Its finds are shown as Reddit has them now, and when a comment was edited or deleted since, with the text the search matched. On Lemmy, the box searches the instance's posts and comments by that person.

## Searching your inbox

The search icon at the top right of the Inbox searches your messages, replies and mentions. Neither Reddit nor Lemmy can search an inbox, so OpenRelay reads it the way the Inbox does (100 at a time, without marking anything read) and shows what matches as each page arrives: words in the subject or text, as in the profile search. After a few pages it stops and offers **Search older**. **All · Messages · Replies · Mentions · Sent** under the box picks where to look, and **Advanced** adds an exact phrase, words to leave out, a sender, a community, unread only, and a date. Reddit lists only about your newest 1,000 items in each section, so older ones can't be searched, and its newer chat messages aren't in the inbox.

## Saved GIFs and images

Open a GIF or image and press the star to save it for replies. **Saved GIFs & images** holds up to 200 items across Reddit and Lemmy. On Reddit you can star Giphy GIFs and images from Reddit’s image hosts. On Lemmy you can also star images from other sites. Videos have no star.

**Keep local copies** is on by default in Settings. When you star an item, OpenRelay tries to save the file on this device (PNG, JPEG, GIF or WebP up to 10 MB each). The extension may ask for access to Reddit’s image hosts. Other sites must allow the reader to fetch the image. These requests send no cookies or referrer. Turning off **Load GIFs from Giphy** prevents downloads for saved Giphy IDs. Turning off **Keep local copies** stops automatic downloads and leaves existing copies in place.

Open **Saved GIFs & images** to see the file count and size. Use **Download missing copies** for older saves, pasted links and links added by sync. Keep the reader open while it checks posts saved for offline reading for matching Reddit images, then tries the original links. Tap an item to see **On this device** or **Link only**. If the original is gone and no copy exists, use **Edit as text** to replace the link or remove the item. Removing an item, including when it drops off the 200-item list, removes its local copy. Clearing offline posts leaves starred copies alone. Without a connection, use **Saved media** in the offline reader and choose **Recover from offline posts** to look for missing copies.

The reply composer’s star opens your saved list. OpenRelay uploads saved Reddit images from the local copy when available. A Giphy GIF normally uses its ID. If a community takes animated uploads but no Giphy IDs, OpenRelay uploads the saved GIF when available. Where both work, choose **Upload copy** if the original disappeared. Lemmy normally embeds the original URL and also offers **Upload copy**. A community that disallows the media can still receive a link, which needs a working original. Copy link always copies the original URL.

## Offline reading

Posts can be saved to read later without a connection. Choose **Save for offline** in a post's menu (⋮, or a long press on its card), or **Save feed for offline** in the main menu to save posts from the feed you're looking at. It saves the next posts you haven't saved yet, up to 500: pick how many with the slider, or type an exact number in the box beside it (your choice is remembered; over 100, the sheet says roughly how long the save takes and how much space it needs, and the reader has to stay open until it's done), skipping hidden ones and reading further down the feed when the posts already loaded run out, so saving again continues where the last save stopped. Switch **Images** and **Videos** on or off under **Include**, then choose **All posts**, or **Text posts only** (only the feed's text posts, as text). Each post is saved with its first 200 comments, one post a second to stay within Reddit's rate limit, and with the images it shows from Reddit's image hosts (i.redd.it, preview.redd.it, external-preview.redd.it and Reddit's thumbnail hosts): the post's own pictures and gallery, link previews, and images in comments, up to 40 images, 10 MB each and 40 MB a post. The extension asks for access to those hosts the first time you save; without it, posts are saved without images. A Reddit-hosted video is saved too, joined with its sound as the download button does it, up to 40 MB when you save a single post or 15 MB per video when you save a feed; larger videos are left out. Offline, the saved video plays without streaming. The **Images** and **Videos** switches are remembered and apply to every save, a single post's too; with images off, the extension never asks for the image hosts. **Saved for offline** in the main menu lists them. A saved post's menu can update (save again) or remove its copy, and the list's trash button removes them all.

Without a connection, OpenRelay opens the saved list on its own:

- **Extension:** click the toolbar icon on a tab where Reddit didn't load, or on any other site. The list opens in a new tab.
- **Desktop app:** when Reddit doesn't load, the window shows the list. **View → Saved for Offline** opens it at any time.
- **Android app:** when Reddit doesn't load, the app shows the list. **Try Reddit** reloads Reddit.

The list's globe button opens Reddit again. When Reddit is reachable but refuses a post you saved, the post screen shows the saved copy. Videos and images hosted elsewhere (YouTube, Imgur, Giphy), "more comments" and voting or replying still need Reddit.

## Syncing across devices

**Settings › Sync across devices** keeps your saved GIFs and images the same on every device where you use OpenRelay, through a folder your own sync app already keeps in sync, or a storage service: Google Drive, Microsoft OneDrive, Dropbox or GitHub. Pick one, sign in if it asks, and press **Sync now**; turn on **Sync when OpenRelay opens** to sync once each time it opens. A removal on any device is kept on the others, and so is an addition. The first time a device syncs with lists already in the service, it asks whether to combine them or keep one side's. **Disconnect** signs out on that device and leaves its lists; **Delete synced data** removes the list and its media backups from the service.

Sync starts with links only. To back up files, turn on **Sync media files across devices** on each device after connecting, then press **Sync now**. OpenRelay uploads local copies and restores missing ones. It keeps a separate index and splits large files into parts. This uses extra bandwidth and space. Retry an interrupted transfer by syncing again. Removing an item also removes its backup the next time a device with file sync enabled syncs the updated list. Turning off file sync leaves backups in place. A provider’s version history, including GitHub commits, may retain deleted data.

**A synced folder** (desktop and Android apps) needs no sign-in or setup: pick a folder that Dropbox, OneDrive, Google Drive, iCloud Drive, Nextcloud or Syncthing keeps in sync, on each device, and your sync app carries `openrelay-sync.json` and any optional `openrelay-media-*.json` files to your other devices. OpenRelay itself contacts nothing. If two devices sync before the sync app has caught up, it may keep a conflicted copy of the file beside it; the next sync merges again, and the copy can be deleted. The browser extension can't keep a folder, so it offers only the services.

With a service, OpenRelay reaches only its own folder there: Google Drive's hidden app folder, `Apps/OpenRelay` in OneDrive or Dropbox, or, on GitHub, one private repository you create and pick, where every sync is a commit (a public one is refused). For GitHub you either sign in with a code from OpenRelay, then install its GitHub app on that repository only, or paste a fine-grained personal access token limited to it. Which services are offered depends on the build: each needs OpenRelay's client ID for that service (see [docs/cloud-sync-plan.md](docs/cloud-sync-plan.md)); a pasted GitHub token always works.

## Lemmy

OpenRelay can also read [Lemmy](https://join-lemmy.org/) instances (Lemmy 0.19's API), with the same cards, comment threads, media viewer and dual-pane layout. The top of the main menu shows the site you're reading; tap it for your other sources: Reddit, lemmy.world (listed from the start; remove it if you don't use it), and any other Lemmy instances you add with **Add Lemmy instance** (an address like `lemmy.ml`, a link to one of its pages, or a `!community@instance` handle). The extension asks for access to an instance the first time you open it (the desktop and Android apps don't need to ask), then opens on its front page, its communities (`/c/name`, `/c/name@instance`), its posts and its search, as it does on Reddit; **Original Lemmy** and the toolbar icon switch back to the instance's own pages. Choosing a source loads its front page in the same tab; the × next to an instance removes it and gives up the access.

On Lemmy you use the account you're signed in with on the instance's own site: its Home feed, All and Local, your followed communities, community sidebars and moderators, profiles, and post and community search. You can vote, reply (with images and GIFs), edit and delete your comments, save, follow communities and post. The inbox shows replies to your posts and comments, mentions and private messages; opening it marks nothing read, and you can answer, send and delete messages. Communities are shown as `c/name` and people as `@name` (with `@instance` when they're from another one); Lemmy's `::: spoiler` sections are folded, and `!community@instance` and `@user@instance` are links. Links to the instance's own posts and communities open in the reader; other links open as usual. Posts can be saved for offline reading. Moderation isn't supported yet, and the menu leaves out what isn't. **Restore from archive** is Reddit-only.

**Hybrid**, offered in the source list once an instance is listed, is Reddit's front page with each listed instance's Local feed mixed in. Its Lemmy posts, their communities and their people open over the feed like Reddit's, without leaving Reddit or reloading the feed, read from the instance signed out. To vote or reply on one, use **Vote and reply on Lemmy** in its menu, which opens it on the instance.

## Data and permissions

### Browser extension

A Manifest V3 content script runs only on www.reddit.com, reddit.com and old.reddit.com, and on the Lemmy instances you add. It embeds the bundled reader in an extension-origin iframe, keeping the reader's styles separate from Reddit's. The page bridge accepts messages only from that reader frame and permits only a narrow list of read-only JSON routes, read-only vote-state queries, and a validated vote for a specific post/comment ID and direction (a forwarded click, or `/api/vote` when no control is on the page). The source switcher can send the tab only to Reddit's front page, or to the front page of an https host name or one of its `/post/<n>`, `/comment/<n>`, `/c/<name>` or `/u/<name>` pages (where the hybrid feed's Lemmy posts, communities and people open), never to another page. Page-origin messages cannot invoke these operations.

No API key, server, browsing-history permission, or third-party analytics are needed. The permissions are `storage`, `unlimitedStorage` so that posts saved for offline reading aren't limited to Chrome's 10 MB (Chrome shows no prompt for it; Firefox lists it when installing), and `scripting`, to run OpenRelay on the Lemmy instances you add and extract search results when you enable [web search](#deep-research). Opening or adding an instance asks for the optional host permission for that one instance (lemmy.world is listed by default but gets no access until you open it) (the manifest lists `https://*/*` as optional so any instance can be asked for); removing it gives the permission up. On an instance, requests go only to that instance's own API, same-origin with its pages and its sign-in, and the bridge permits only a narrow list of read-only API routes (`allowedApiPath()` in `src/providers/lemmy/lemmy.ts`) and a fixed set of validated writes (`src/providers/lemmy/writes.ts`), for posts and comments on that instance only. lemmy-ui's sign-in token is read from its cookie in the content script and sent only to the instance; it never reaches the reader. The hybrid feed is the one exception to going through the tab: in the Reddit tab, the reader reads each listed instance's Local feed, and the Lemmy posts, communities and profiles you open from it, straight from its API (only the routes on the same allowlist), without cookies or a sign-in. Lemmy's API allows that from any origin. Because a Lemmy instance can be any https site, the reader page (`reader.html`) can be loaded by any https page, which lets a page detect that OpenRelay is installed; the reader refuses to show or request anything for a site that isn't Reddit or one of your instances. Saving Reddit images locally or saving posts for offline reading asks for the optional host permission for Reddit's image hosts (i.redd.it, preview.redd.it, external-preview.redd.it, a.thumbs.redditmedia.com and b.thumbs.redditmedia.com), so the reader can fetch the images to keep; those requests carry no cookies or referrer. Declining it saves posts without images. The media viewer's download button asks for the optional `downloads` permission the first time you use it, because Reddit's image hosts don't let the reader fetch images itself. Declining it leaves the button unused; right-click → **Save image as…** still works for images without it. Reddit keeps a video's sound in a separate file, so a video download fetches both from v.redd.it and joins them into one MP4 in the reader, without re-encoding. Requests use the Reddit tab's normal same-origin session; the subscription list, profiles, inbox, moderation queues, friends and community rules come from Reddit's read-only JSON listings and need you to be signed in to Reddit. The inbox is read with `mark=false`, so opening it does not mark messages read. If Reddit refuses its JSON search, the reader loads Reddit's own search page with the tab's session, keeps only the post IDs, and loads those posts from `/api/info.json`, or from each post's own page if that is refused too. Searching a profile's comments always uses Reddit's own search page (its JSON search has no comments), keeping only the comment IDs and their posts' titles. On the usual API path, an image or GIF you attach to a reply or a new post (PNG, JPEG, GIF or WebP, up to 20 MB) is uploaded by the Reddit tab as new Reddit's own composer does: Reddit leases the upload (its `CreateMediaUploadLease` call to `/svc/shreddit/graphql`, sent with the session's CSRF token, which like the modhash stays in the Reddit tab), and the file goes, with no cookies or referrer, to Reddit's storage bucket at `reddit-uploaded-media.s3-accelerate.amazonaws.com` (Amazon S3), the only host a lease is allowed to name; the reply (or a text post or gallery) then refers to it by Reddit's asset ID, and an image post by its place in that bucket. On Lemmy it goes to the instance's own image server (`/pictrs/image`), and an image post links it there. Either way the file is sent as `image.png` (or `.jpg`, `.gif`, `.webp`), so its own name stays on your device. Each account has its own muted communities, and so does signed out; another account's list is added only when you choose **Import** in Settings › Muted communities. Signed in to Reddit, the list is kept in step with your account's own muted list on Reddit (on www.reddit.com; elsewhere, and when Reddit can't be reached, mutes stay on this device and are sent on the next sync). The first sync takes Reddit's list as it is. The Reddit tab reads Reddit's own muted list from its settings page (`/settings/preferences`), passing only the names to the reader, and sends each mute or unmute to Reddit as that page does (`UpdateSubredditMuteSettings` or `DeleteSubredditMuteSettings` to `/svc/shreddit/graphql`, with the session's CSRF token, after looking up the community's ID in its `about.json`). Changes are sent one at a time, about two seconds apart, to stay clear of Reddit's rate limit. These are Reddit's internal calls, not a documented API, so Reddit may change them. Hybrid Lemmy communities are never sent. Saved media can be uploaded from local copies. For link-only saves, Reddit images are fetched without cookies or referrer behind the same optional host permission as offline images. Giphy IDs and Lemmy links can be reused directly. Apart from the services you choose for Lemmy, [AI chat](#ai-chat) and sync, three other features can contact external services. Reddit often has no copy of a Giphy GIF posted in a comment, so the reader loads that GIF from `i.giphy.com`, which sees your IP address but no referrer or Reddit data. Turn off **Load GIFs from Giphy** in Settings to show those GIFs as links instead. **Restore from archive** sends only the selected post or comment ID to Arctic Shift (`arctic-shift.photon-reddit.com`), only when you press it; those requests carry no cookies or referrer. OpenRelay automatically sends missing IDs to PullPush (`api.pullpush.io`) with the same protections. The extension asks for optional access to `web.archive.org` on the restore tap. If access is granted and gaps remain, OpenRelay checks Wayback. It sends the Reddit thread URL without query parameters or fragments to `archive.org` to locate captures, then reads the saved pages from `web.archive.org` without cookies or a referrer. OpenRelay extracts text without running the archived page. **Open Wayback calendar** opens that thread’s snapshot history in a separate tab. **Search more on Arctic Shift**, under a profile's search, sends that username and the search's words, community and dates to Arctic Shift the same way, only when you press it, and then the IDs of the posts its comments are on, for their titles. **Check for updates** in Settings asks GitHub (`api.github.com`) for OpenRelay's latest release, only when you press it, without cookies, referrer or Reddit data; OpenRelay never checks by itself, and a newer release opens its download page on GitHub. Preferences, favourites, the cached subscription list, read/hidden markers and muted communities are kept in `chrome.storage.local`, because Chrome denies `localStorage` to the reader frame when third-party cookies are blocked. Values saved in `localStorage` by earlier versions are imported on first run. Offline posts and local media copies use separate `openrelay-offline:` keys. Offline posts stay on this device.

[Syncing across devices](#syncing-across-devices) is off until you connect a service, and then contacts it only when it syncs. Signing in to Google Drive, OneDrive or Dropbox asks for the optional `identity` permission (Firefox asks for it when installing, without a warning), which opens the service's own sign-in window; OpenRelay never sees your password. GitHub's sign-in instead asks for access to `github.com`, whose sign-in endpoints allow no requests from other sites. A sync sends the links of your saved GIFs and images and, if you enable file sync, the saved files (a file written by an older version also keeps the muted communities it synced), to `www.googleapis.com`, `graph.microsoft.com`, `api.dropboxapi.com` and `content.dropboxapi.com`, or `api.github.com`, without cookies or referrer; signing in also talks to that service's sign-in server (`accounts.google.com` and `oauth2.googleapis.com`, `login.microsoftonline.com`, `www.dropbox.com` and `api.dropboxapi.com`, or `github.com`). Each service's sign-in tokens are kept in `chrome.storage.local` under their own `openrelay-cloud:` keys, apart from the settings. **Disconnect** deletes them.

Adding a second account (tap your name at the top of the drawer) asks for the optional `cookies` permission, with access to reddit.com (or to the Lemmy instance). To switch accounts, OpenRelay saves the site's cookies for the account you're leaving in `chrome.storage.local`, under their own `openrelay-accounts:` keys, and puts back the ones saved for the account you pick, then reloads the tab. The browser keeps one sign-in per site, so this changes the account in every tab of that site in the window; a Firefox container or a private window keeps its own. The saved cookies stay on this device, unencrypted in the browser profile, and are never sent anywhere or read into the reader page, which sees only account names. Your password is never seen or stored. Removing an account deletes its saved cookies; **Revoke** under Settings › Accounts deletes all of them and gives the `cookies` permission back.

Chrome's content-script model is documented at:
[Content scripts — Chrome for Developers](https://developer.chrome.com/docs/extensions/develop/concepts/content-scripts).

### Desktop app

The desktop app runs the same reader and content script, with the same bridge, allowlists, Giphy exception, archive button, Check for updates button and optional [AI chat](#ai-chat). There are no analytics or automatic update checks. Reddit's cookies live in the app's own session, separate from your browsers, in the app's user-data folder (`%APPDATA%\OpenRelay` on Windows, `~/Library/Application Support/OpenRelay` on macOS, `~/.config/OpenRelay` on Linux). Preferences, favourites, the cached subscription list, read/hidden markers and muted communities are kept in `openrelay-storage.json` in the same folder, and posts saved for offline reading in its `offline` folder. The app fetches their images itself, from Reddit's image hosts only, without cookies. With more than one account, each account's saved Reddit (or Lemmy) cookies are kept in `openrelay-accounts.json` in the same folder and put back into the app's session when you switch; the reader sees only account names. [Syncing across devices](#syncing-across-devices) sends the same lists to the same services as the extension; signing in opens the service's page in your default browser, which sends you back to the app on `http://127.0.0.1:53682/`, and the tokens are kept in `openrelay-cloud.json` in the same folder, encrypted with the system's keychain where there is one. A synced folder's path is kept there too; the app reads and writes only `openrelay-sync.json` and optional `openrelay-media-*.json` files in it.

The content script runs in its own isolated JavaScript world in the Reddit window, as an extension's does, so Reddit's scripts can't reach it, and the session modhash stays inside it. The reader is served from the app's own `openrelay://reader` origin. Only that origin gets the app's storage and download channels; the main process checks the sender's origin for each request. Reddit pages get only the content script. Pages in the app may write to the clipboard (the reader's Copy) and go fullscreen (videos); every other permission request is refused. Downloads open a save dialog and go where you choose.

### Android app

The Android app runs the same reader and content script, with the same bridge, allowlists, Giphy exception, archive button, Check for updates button and optional [AI chat](#ai-chat). Its permissions are `INTERNET`, and `POST_NOTIFICATIONS`, asked for only when you turn on inbox notifications. Android's WorkManager, which runs the inbox check, adds `RECEIVE_BOOT_COMPLETED`, `WAKE_LOCK` and `ACCESS_NETWORK_STATE`, so the check survives restarts and waits for a connection; none of them asks you anything. Reddit's cookies live in the app's own WebView cookie store, separate from your browsers. With inbox notifications on, the app reads your unread inbox in the background about every 15 minutes, with those same cookies and the WebView's user agent: on Reddit only `/message/unread.json?mark=false`, on each of your Lemmy instances only its unread count, unread replies, mentions and messages, and your user ID; it marks nothing read and sends nothing else. What it has already notified you of is kept in the app's private storage. Notifications on the lock screen don't show their text. Preferences, favourites, the cached subscription list, read/hidden markers and muted communities are kept in `openrelay-storage.json` in the app's private storage, and posts saved for offline reading in its `offline` folder, both excluded from Android backups. With more than one account, each account's saved cookies are kept in the app's private storage, also excluded from backups, and put back into the WebView's cookie store when you switch; the reader sees only account names. [Syncing across devices](#syncing-across-devices) sends the same lists to the same services as the extension; signing in opens the service's page in a Custom Tab, which sends you back to the app at `io.github.cwtf.openrelay:/oauth`, and the tokens are kept in the app's private storage, excluded from backups. A synced folder is picked with Android's own folder picker, which gives the app access to that folder alone; it reads and writes only `openrelay-sync.json` and optional `openrelay-media-*.json` files there, and **Disconnect** gives the access back. The app fetches their images itself, from Reddit's image hosts only, without cookies. The media viewer's download button saves into your Downloads folder: images through Android's download manager, which fetches them without cookies and shows its own notification, and Reddit videos, joined with their sound in the reader, written there by the app. Neither needs a storage permission.

The reader is served from the app's own `https://appassets.androidplatform.net` origin, answered from the APK and never from the network, and its WebView doesn't send Reddit's cookies. The app gives each WebView one message channel: Reddit's channel only to Reddit's top frame, and the reader's only to the reader's origin. Only the reader's channel reaches storage. Android's WebView has no isolated worlds, so unlike the browsers and desktop app, the content script runs in Reddit's own JavaScript world. It starts before Reddit's scripts, takes its channel off the global object and locks its host in place, and the session modhash stays inside the content script. Reddit's scripts already hold your session, so this exposes nothing new to them.

## Limits

If Reddit blocks a JSON read, OpenRelay automatically tries the matching Reddit page where supported. This can keep Home, community and combined feeds, posts, comments, search results and profile listings available. The reader retries JSON on a later request after a minute. Private communities and rate limits still apply. Pages may contain fewer results, details or replies. Home stops when Reddit stops supplying posts.

If Reddit's account endpoint is blocked, the drawer can show the account in the page header and the communities visible in the sidebar. These are temporary and never replace a saved sign-in or a complete subscription list. Voting uses native controls when available. Save, Unsave, Join and Leave can use a matching control on the underlying page if the API can't start the write. This won't work for items that are only in the reader or controls hidden inside a menu.

If Reddit blocks the session lookup before a write, OpenRelay can use Reddit's own editor for public replies, text and link posts, images, galleries, edits and community mod mail. It uses the current thread when possible. Otherwise it loads the editor in a temporary frame on the same Reddit site. OpenRelay checks the account and destination, leaves existing drafts alone and waits for confirmation. It never repeats an API submission through the editor. If confirmation is missing, **check Reddit before sending again**.

- To edit your own text post, open its thread and choose **More → Edit post**. Comment and post edits require the native editor to match the text you started with. Formatting needs a Markdown field.
- When the flair list is blocked, OpenRelay looks for selectable templates on the community's submission form. It checks the chosen template ID and any custom text before submitting.
- The Reddit tab can retain the last 20 picked files in memory for up to 30 minutes. During a detected outage, files are staged locally for Reddit's file input. A native upload can start when you press **Send** or **Post**, even if publication later fails. If a file expires or you reload, attach it again. The fallback supports one group of attachments and checks the position of images placed between paragraphs. A saved GIF needs a local file or an exact match in Reddit's picker.
- For mod mail, address **New Message** to `/r/community`. The fallback checks the community in Reddit's form. It never redirects a private message into a public reply or a chat.

This depends on Reddit allowing the page to load and exposing recognizable controls. If Reddit needs an additional confirmation, the editor can't preserve your draft or a control is unavailable, use **Original**. Legacy user-to-user messages and Reddit Chat have no automatic posting fallback.

Reddit-hosted videos use HLS streaming to play their separate audio and video tracks together. If streaming fails, the viewer falls back to the MP4 and shows **Audio unavailable**; that fallback may have no sound. Videos without a playlist use their MP4 directly. The reader opens on feed, post and search pages. It has its own profile, inbox, moderator and friends screens, but Reddit's own pages for those, and settings, stay native when you open them directly. The address bar keeps the original Reddit URL while navigating inside the reader; use Share/Copy link for the selected post. **Original** returns to the original page.

The reader has its own in-frame back stack; complete browser forward-history restoration across reader screens is not implemented.

## Development

Requires Node 24+.

```sh
npm ci
npm run check
```

This runs TypeScript, 346 unit tests, and the production build (**dist/** for Chrome, **dist-firefox/** for Firefox). Reload the extension in Chrome after rebuilding.

An additional Chromium test loads the **real built extension** into an isolated browser profile and uses deterministic Reddit HTML/JSON fixtures. With Playwright and its Chromium installed:

```sh
npm run test:browser
```

Set `PLAYWRIGHT_MODULE` to a Playwright module URL or `CHROMIUM_PATH` to an installed Chromium executable when using shared tooling. Test profiles/screenshots are written under ignored `test-results/`.

The DOM fallback test (`tools/dom-smoke.mjs`) keeps the fixture page signed in while refusing Reddit `.json` requests. It checks native Save and Join clicks, top-level and nested replies, text and link posts, account and community mismatches, draft preservation and unconfirmed submissions. The editor fixtures cover comment and post edits, stale text, editable flair, images, galleries, GIFs, failed uploads and mod mail recipient checks. The test also covers Home, profiles, search, partial sidebar data, preservation of saved account and subscription data, and recovery in the same tab. No test publishes to Reddit.

The AI test (`tools/ai-smoke.mjs`) uses fixtures for the provider, Reddit, DuckDuckGo and a web article. It checks setup, dragging, both window sizes, web search in chat and thread mode, research, verification prompts, page approval, tab cleanup, source navigation and disconnect. It needs no API key.

Vote tests additionally cover initial selection, undo/switch, rapid-click suppression, exact nested-comment ownership, API votes for reader-fetched comments (request body, modhash, reported vote, counts), signed-out handling, disabled controls, unconfirmed changes, delayed rollbacks, and rejection of page-origin spoofed messages, and check that `/api/vote` is the only write. All vote tests use instrumented fixtures; they cast no votes on Reddit.

The account test (`tools/account-smoke.mjs`) walks Profile, User, Compose, Inbox, Moderator, Friends and New Post (text, an image in the body, an image post, a gallery) against fixtures, checks each write's exact request body, and checks that only `/api/*` endpoints are written to and no tabs open.

The browser test profile blocks third-party cookies, to check that settings and favourites survive a reload.

The archive test (`tools/archive-smoke.mjs`) restores a removed post and its removed comments independently, and rebuilds a thread Reddit refuses, against fixture archive answers. It checks that nothing reaches the archive until **Restore from archive** is pressed, that Arctic Shift and PullPush get only IDs and Wayback gets the thread URL (no cookies or referrer), that authors' deletions stay deleted, and the not-in-archive and unreachable messages. It also checks automatic fallback to PullPush for a missing item, a read-only PullPush thread and in-reader Wayback restoration on both old and modern Reddit pages, including a second capture, blocked external resources and the calendar fallback.

The Lemmy test (`tools/lemmy-smoke.mjs`) adds a Lemmy instance from the source switcher, checks that the content script is registered there, reads a feed, a post with its comment tree, a spoiler and a `!community` link from fixture Lemmy API answers, votes and replies (checking each request body and the sign-in token), opens the inbox without marking it and marks a message read, leaves a bot check alone, switches back to Reddit (no Lemmy posts or reads until Hybrid is picked), switches to Hybrid and checks its mixed feed read signed out, opens a Lemmy post over it without leaving Reddit or reading the feed again, and that nothing can be written there, checks that a site that wasn't added can't use the reader, and removes the instance.

The media test (`tools/media-smoke.mjs`) opens tall, wide and tiny images in the media viewer and checks that each is scaled to fit the screen.

The video test (`tools/video-smoke.mjs`) uses a generated HLS clip with a separate audio playlist and verifies a decoded, non-silent audio signal, seeking, cleanup and reopening, silent video, GIF playback, and MP4 fallback after playlist/audio errors. The streaming library is bundled with the reader and loaded only for streamed videos. The desktop tests run the same video checks with `--desktop`.

The desktop app has its own port of the browser test, `apps/desktop/test/smoke.mjs`, which drives the real app through Playwright's Electron launcher against the same fixtures. A test-only hook gives it a throwaway profile under `test-results/` and cancels every request until the fixtures are in place. The port also checks that the content script's requests carry the page's session and origin, that bridge messages come from `openrelay://reader`, that neither host leaks into Reddit's page, that the reader can't read Reddit itself, the new-window rules, and that settings survive a restart. Build first, then:

```sh
cd apps/desktop
npm test
```

After `npm run dist` on Windows, `npm run test:packaged` checks the packaged build. It first starts the real **OpenRelay.exe** with a throwaway profile and its network sent to a dead proxy, connects over CDP, and checks against fixtures that the reader loads from `app.asar` and a vote is posted with the modhash. It then runs the full desktop test on the packaged `app.asar`.

Validated: injection, loaded-page feeds, settings persistence, the subscriptions drawer, nested comments, direct posts, layouts, themes, toolbar restore/reopen, excluded pages, JSON-denied fallback. A live public Reddit check reached Reddit's humanity challenge, so live signed-in behavior has not been verified.

## Source layout

- `src/client/` — the reader UI.
- `src/shared/api.ts` — the reader's presentation models.
- `src/providers/` — what's specific to each site OpenRelay reads: for Reddit (`reddit/`), its normalization, DOM extraction, search fallback, votes and writes; for Lemmy (`lemmy/`), its API normalization and routes; each site's halves of the page bridge; and the hybrid feed's merge (`hybrid.ts`).
- `src/extension/` — message bridge, content script, source switcher checks and toolbar worker.
- `src/hosts/` — what the reader and content script need from the app running them (storage, downloads, reader URL, toggle), with the browser-extension implementation.
- `public/manifest.json` — extension manifest.
- `tools/build.mjs` — extension build, for Chrome and Firefox.
- `tools/build-apps.mjs` and `tools/extension-packages.mjs` — release packages for every platform, and the Chrome zip and signed `.crx`.
- `tools/*-smoke.mjs` — browser integration checks (browser, vote, account, media, video, offline and archive), with fixtures in `tools/fixtures/`.
- `apps/desktop/` — the Electron desktop app (`src/main.js`, `src/preload.cjs`) and its smoke tests.
- `apps/android/` — the Android app (`MainActivity.kt`, and the `page-host.js` and `reader-host.js` shims in its assets).
- `assets/branding/` — the [Reply R icon](assets/branding/reply-r.svg); `tools/build-icons.py` generates every platform's icons from it.
- `releases/` — the packages `npm run build:apps` builds, one folder per platform (git-ignored).
- `docs/` — guides to packaging the desktop app and to the wrapper apps' design.

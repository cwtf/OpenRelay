import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright"
);
const out = resolve("test-results");
await mkdir(out, { recursive: true });
const profile = await mkdtemp(resolve(out, "browser-profile-"));
// Block third-party cookies: Chrome then denies localStorage to the reader's
// extension frame, so settings must persist through chrome.storage.
await mkdir(resolve(profile, "Default"));
await writeFile(
  resolve(profile, "Default/Preferences"),
  JSON.stringify({
    profile: { cookie_controls_mode: 1, block_third_party_cookies: true },
  }),
);
const context = await chromium.launchPersistentContext(
  profile,
  {
    channel: "chromium",
    headless: true,
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: [
      `--disable-extensions-except=${resolve("dist")}`,
      `--load-extension=${resolve("dist")}`,
    ],
    viewport: { width: 1280, height: 900 },
  },
);
// New Reddit's CSRF cookie, which its image upload lease sends back.
await context.addCookies([
  { name: "csrf_token", value: "fixturecsrf1234", domain: "www.reddit.com", path: "/", secure: true, sameSite: "Strict" },
]);
const errors = [];
const post = {
  id: "abc123",
  name: "t3_abc123",
  title: "A loaded Reddit post in OpenRelay",
  author: "example_user",
  subreddit: "test",
  permalink: "/r/test/comments/abc123/example/",
  url: "https://www.reddit.com/r/test/comments/abc123/example/",
  is_self: true,
  selftext: "This is **Markdown** from Reddit.",
  score: 123,
  num_comments: 2,
  created_utc: 1700000000,
};
const comment = {
  kind: "t1",
  data: {
    id: "c1",
    name: "t1_c1",
    parent_id: post.name,
    author: "reader",
    body: "An actual nested comment fixture",
    score: 7,
    created_utc: 1700000100,
    permalink: post.permalink + "c1/",
    replies: {
      data: {
        children: [
          {
            kind: "t1",
            data: {
              id: "c2",
              parent_id: "t1_c1",
              author: "example_user",
              body: "A nested reply",
              score: 3,
              created_utc: 1700000200,
              is_submitter: true,
            },
          },
        ],
      },
    },
  },
};
const fixture = `<!doctype html><html><head><title>Reddit fixture</title></head><body><h1>Original Reddit fixture</h1><dynamic-badge id="header-action-item-chat-button-badge" initial-count="13" appearance="ALERT"></dynamic-badge><shreddit-post id="t3_abc123" post-title="${post.title}" author="example_user" subreddit-prefixed-name="r/test" permalink="${post.permalink}" content-href="${post.url}" post-type="text" score="123" comment-count="2" created-timestamp="2023-11-14T22:13:20Z"><div slot="text-body">Loaded page text.</div></shreddit-post></body></html>`;
/**
 * A thread whose new comment's score Reddit hides (sent as 1 with
 * `score_hidden`), beside an older one it shows.
 */
const hiddenThread = (subreddit) => {
  const id = subreddit === "test" ? "hid123" : "hid456";
  const at = Math.floor(Date.now() / 1000);
  return [
    { data: { children: [{ kind: "t3", data: { ...post, id, name: "t3_" + id, subreddit, permalink: `/r/${subreddit}/comments/${id}/hidden/` } }] } },
    {
      data: {
        children: [
          { kind: "t1", data: { id: "n1", name: "t1_n1", parent_id: "t3_" + id, author: "quiet_owl", body: "A comment whose score is hidden", score: 1, score_hidden: true, created_utc: at - 300 } },
          { kind: "t1", data: { id: "n2", name: "t1_n2", parent_id: "t3_" + id, author: "old_timer", body: "A comment whose score shows", score: 128, created_utc: at - 7200 } },
        ],
      },
    },
  ];
};
let deny = false;
/** Also refuse new Reddit's HTML pieces and the post's own page. */
let denyHtml = false;
/** New Reddit's HTML, as it serves it signed out: the pieces its pages load. */
const replyCursor = "Y29tbWVudHRyZWU6Zml4dHVyZQ==";
const htmlComments = `<!doctype html><html><body><shreddit-comment-tree><shreddit-comment thingId="t1_h1" postId="t3_abc123" author="html_reader" score="5" depth="0" created="2023-11-14T22:20:00Z" permalink="/r/test/comments/abc123/comment/h1/"><div class="min-w-0"><div class="md" slot="comment"><div id="t1_h1-post-rtjson-content"><p>A comment from new Reddit's <strong>HTML</strong></p></div></div></div><faceplate-partial loading="action" src="/svc/shreddit/more-comments/test/t3_abc123?sort=CONFIDENCE&amp;startingDepth=1&amp;commentParentPositions=0" method="post" slot="children"><input type="hidden" name="cursor" value="${replyCursor}"><button type="button">1 more reply</button></faceplate-partial></shreddit-comment></shreddit-comment-tree><template id="deferred-comments"><shreddit-comment thingId="t1_h2" postId="t3_abc123" author="later_reader" score="2" depth="0" created="2023-11-14T22:21:00Z"><div class="md" slot="comment"><p>A deferred comment</p></div></shreddit-comment></template></body></html>`;
const htmlReplies = `<!doctype html><html><body><shreddit-comment thingId="t1_h3" parentId="t1_h1" postId="t3_abc123" author="replier" score="1" depth="1" created="2023-11-14T22:30:00Z"><div class="md" slot="comment"><p>A reply loaded with its cursor</p></div></shreddit-comment></body></html>`;
const htmlFeed = `<!doctype html><html><body><shreddit-post id="t3_def456" post-title="A post from the next page" author="html_poster" subreddit-name="test" permalink="/r/test/comments/def456/next/" content-href="https://i.redd.it/next.png" post-type="image" score="9" comment-count="0" created-timestamp="2023-11-14T22:40:00Z"><img data-post-media-primary alt="r/test - A post from the next page" src="https://preview.redd.it/next.png?width=640" width="640" height="480"></shreddit-post><shreddit-ad-post id="t3_ad"></shreddit-ad-post></body></html>`;
const htmlRequests = [];
const writes = [];
/** The comment created by the last /api/comment, served by /api/info. */
let postedReply = null;
let imageReads = 0;
let replies = 0;
/** What reached Reddit's S3 bucket (a fixture here). */
const uploads = [];
const searches = [];
const htmlSearches = [];
const infoLookups = [];
// 1x1 PNG served for profile and community pictures.
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
await context.route(/^https:\/\/reddit-uploaded-media\.s3-accelerate\.amazonaws\.com\//, async (route) => {
  const request = route.request();
  const headers = await request.allHeaders();
  uploads.push({ method: request.method(), headers, body: request.postDataBuffer()?.toString("latin1") ?? "" });
  return route.fulfill({
    status: 201,
    headers: { "access-control-allow-origin": headers.origin ?? "*" },
    body: "",
  });
});
const gif = Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64");
let deleted = false;
await context.route("https://i.giphy.com/media/fixturegif/giphy.gif", (route) =>
  route.fulfill({ contentType: "image/gif", headers: { "access-control-allow-origin": "*" }, body: gif }),
);
/** Reddit's image hosts, fetched by the extension for a saved image. */
await context.route(/^https:\/\/(i|preview)\.redd\.it\//, (route) =>
  deleted && route.request().url().endsWith("/newasset1.png")
    ? route.fulfill({ status: 404 }) : route.fulfill({ contentType: "image/png", body: png }),
);
await context.route(/^https:\/\/(www|old)\.reddit\.com\//, async (route) => {
  const url = new URL(route.request().url());
  // New Reddit's image upload lease, as its own composer asks for it.
  if (url.pathname === "/svc/shreddit/graphql") {
    writes.push({ path: url.pathname, body: JSON.parse(route.request().postData() ?? "null") });
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        data: {
          createMediaUploadLease: {
            mediaId: "fixtureasset1",
            uploadLease: {
              uploadLeaseUrl: "https://reddit-uploaded-media.s3-accelerate.amazonaws.com/",
              uploadLeaseHeaders: [{ header: "key", value: "fixtureasset1" }],
            },
            ok: true,
            errors: null,
          },
        },
        errors: [],
      }),
    });
  }
  if (url.pathname.startsWith("/svc/shreddit/") || url.pathname === "/comments/abc123/") {
    const method = route.request().method();
    htmlRequests.push({
      method,
      path: url.pathname + url.search,
      ...(method === "POST" ? { body: Object.fromEntries(new URLSearchParams(route.request().postData())) } : {}),
    });
    if (denyHtml)
      return route.fulfill({ status: 403, contentType: "text/html", body: "<p>blocked</p>" });
    const body = url.pathname === "/comments/abc123/"
      ? fixture.replace('post-type="text"', 'post-type="crosspost"').replace("</shreddit-post>", `
          <div slot="post-media-container">
            <a href="/r/photos/comments/orig1/landscape/"><h3>Original landscape</h3></a>
            <a href="/user/artist/">u/artist</a>
          </div></shreddit-post>`)
      : url.pathname.startsWith("/svc/shreddit/comments/")
        ? htmlComments
        : url.pathname.startsWith("/svc/shreddit/more-comments/") && method === "POST"
          ? htmlReplies
          : url.pathname.startsWith("/svc/shreddit/community-more-posts/")
            ? htmlFeed.replace("</shreddit-post>", `
                <shreddit-post id="t3_orig2" post-title="Original photo" author="camera"
                  subreddit-name="photos" permalink="/r/photos/comments/orig2/photo/"
                  score="30" comment-count="7" post-type="image"></shreddit-post>
              </shreddit-post>`)
            : "<!doctype html><p>Unknown piece</p>";
    return route.fulfill({ contentType: "text/html; charset=utf-8", body });
  }
  if (route.request().method() !== "GET") {
    writes.push({
      path: url.pathname,
      body: Object.fromEntries(new URLSearchParams(route.request().postData())),
    });
    const sent = writes.at(-1).body;
    if (url.pathname === "/api/comment") {
      const id = `mine${++replies}`;
      postedReply = {
        id, name: `t1_${id}`, parent_id: sent.thing_id,
        author: "fixture_user", score: 1,
        created_utc: Math.floor(Date.now() / 1000), likes: true,
        permalink: post.permalink + `${id}/`,
        // As Reddit lists a reply with a picture, a Giphy GIF and image links.
        ...(sent.richtext_json
          ? {
              body: "Look\n\n![img](fixtureasset1) ![gif](giphy|fixturegif)\n\nhttps://i.redd.it/not-an-upload.png\n\nhttps://preview.redd.it/linkedasset1.png?width=216&format=png",
              media_metadata: {
                fixtureasset1: { status: "valid", e: "Image", m: "image/png", s: { u: "https://i.redd.it/upload.png", x: 1, y: 1 } },
                "giphy|fixturegif": { status: "valid", e: "AnimatedImage", s: { gif: "https://www.reddit.com/img/gif.png", x: 1, y: 1 } },
              },
            }
          : { body: sent.text }),
      };
    }
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(
        url.pathname === "/api/comment"
          ? // Reddit's short answer: no author, body or time; `id` is the
            // full name. The reader completes it from /api/info.
            {
              json: {
                errors: [],
                data: {
                  things: [
                    {
                      kind: "t1",
                      data: {
                        id: postedReply.name, parent: sent.thing_id, link: post.name,
                        contentText: sent.text ?? "", contentHTML: "", replies: "",
                      },
                    },
                  ],
                },
              },
            }
          : {},
      ),
    });
  }
  // Like Reddit for some sessions: posts by ID are refused, but post pages load.
  if (url.pathname === "/api/info.json" && url.searchParams.get("id") === post.name) {
    infoLookups.push(url.searchParams.get("id"));
    return route.fulfill({ status: 403, contentType: "application/json", body: "{}" });
  }
  // An image-only reply can have an ID before its body and image are ready.
  if (url.pathname === "/api/info.json" && url.searchParams.get("id") === "t1_mine3") {
    imageReads++;
    const data = { ...postedReply, body: imageReads === 1 ? "" : "![img](fixtureasset1)" };
    if (imageReads < 3) delete data.media_metadata;
    return route.fulfill({ json: { data: { children: [{ kind: "t1", data }] } } });
  }
  if (url.pathname === "/api/info.json")
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        kind: "Listing",
        data: {
          children:
            postedReply && url.searchParams.get("id") === postedReply.name
              ? [{ kind: "t1", data: postedReply }]
              : [],
        },
      }),
    });
  // Reddit refuses JSON search to some sessions; its HTML search still works.
  if (/^\/(r\/test\/)?search\.json$/.test(url.pathname))
    return route.fulfill({ status: 403, contentType: "application/json", body: "{}" });
  if (url.pathname === "/r/test/search/") {
    htmlSearches.push(url.search);
    return route.fulfill({
      contentType: "text/html",
      body: `<title>Search</title><search-telemetry-tracker data-thingid="${post.name}"><a href="${post.permalink}">${post.title}</a></search-telemetry-tracker>`,
    });
  }
  if (url.pathname === "/r/test/about/moderators.json")
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        data: { children: [{ name: "modone", date: 1500000000, mod_permissions: ["all"] }] },
      }),
    });
  if (url.pathname === "/api/subreddit_autocomplete_v2.json") {
    searches.push(url.searchParams.get("query"));
    const all = [
      { display_name: "pics", subscribers: 30000000, user_is_subscriber: false },
      { display_name: "picture", subscribers: 1200, over18: true },
    ];
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        kind: "Listing",
        data: {
          children: all
            .filter((s) => s.display_name.startsWith(url.searchParams.get("query")))
            .map((data) => ({ kind: "t5", data })),
        },
      }),
    });
  }
  if (url.pathname === "/r/test/wiki/index.json")
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ data: { content_md: "# Wiki home\n\nWelcome to the wiki." } }),
    });
  if (url.pathname.startsWith("/img/"))
    return url.pathname === "/img/broken.png"
      ? route.fulfill({ status: 404, body: "" })
      : route.fulfill({ contentType: "image/png", body: png });
  if (url.pathname === "/api/me.json")
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        data: {
          name: "fixture_user",
          modhash: "fixturemodhash1",
          is_mod: true,
          inbox_count: 3,
          icon_img: "https://www.reddit.com/img/me.png",
        },
      }),
    });
  if (url.pathname === "/r/challenge/")
    return route.fulfill({
      contentType: "text/html",
      body: "<title>Reddit - Prove your humanity</title><h1>Complete the challenge</h1>",
    });
  if (url.hostname === "old.reddit.com" && !url.pathname.endsWith(".json"))
    return route.fulfill({
      contentType: "text/html",
      body:
        '<title>Old Reddit fixture</title><div class="thing link self" data-fullname="t3_abc123" data-author="old_user" data-subreddit="test" data-score="123" data-comments-count="2" data-permalink="' +
        post.permalink +
        '"><a class="title">' +
        post.title +
        '</a><time datetime="2023-11-14T22:13:20Z"></time>' +
        '<div class="crosspost-preview"><a class="title" href="/r/photos/comments/orig3/old/">Old original</a></div></div>',
    });
  if (url.pathname.endsWith(".json")) {
    // Signed out, Reddit answers JSON with its network-security block page.
    if (deny)
      return route.fulfill({
        status: 403,
        contentType: "text/html",
        body: "<p>You've been blocked by network security.</p>",
      });
    const body = url.pathname === "/subreddits/mine/subscriber.json"
      ? {
          data: {
            after: null,
            children: [
              { kind: "t5", data: { display_name: "zebra", over18: false } },
              {
                kind: "t5",
                data: { display_name: "Apple", primary_color: "#336699" },
              },
              {
                kind: "t5",
                data: { display_name: "u_someone", subreddit_type: "user" },
              },
            ],
          },
        }
      : url.pathname.includes("/comments/hid")
      ? hiddenThread(url.pathname.includes("/comments/hid123") ? "test" : "broken")
      : url.pathname.includes("/comments/")
      ? [
          { data: { children: [{ kind: "t3", data: post }] } },
          { data: { children: [comment] } },
        ]
      : url.pathname.endsWith("about.json")
        ? {
            data: {
              display_name: url.pathname.startsWith("/r/broken/")
                ? "broken"
                : "test",
              community_icon: url.pathname.startsWith("/r/broken/")
                ? "https://www.reddit.com/img/broken.png"
                : "https://www.reddit.com/img/test.png",
              title: "Test community",
              subscribers: 1000,
              accounts_active: 42,
              user_is_subscriber: false,
              banner_background_image: "https://www.reddit.com/img/banner.png",
              public_description: "A community for testing OpenRelay.",
              description: "## Sidebar heading\n\nThe full **sidebar** text.",
              // Comments here take images, not Giphy GIFs.
              allowed_media_in_comments: ["static", "animated"],
              // r/test hides new comments' scores for an hour; r/broken doesn't say.
              ...(url.pathname.startsWith("/r/broken/") ? {} : { comment_score_hide_mins: 60 }),
            },
          }
        : { data: { children: [{ kind: "t3", data: post }], after: null } };
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(body),
    });
  }
  return route.fulfill({
    contentType: "text/html",
    body: fixture,
    headers: {
      "Content-Security-Policy":
        "default-src 'self'; frame-src 'self'; script-src 'self'",
    },
  });
});
const page = await context.newPage();
page.on("pageerror", (err) => errors.push(err.message));
async function reader() {
  await page.waitForFunction(() =>
    document.getElementById("openrelay-extension"),
  );
  for (let i = 0; i < 60; i++) {
    const frame = page
      .frames()
      .find((f) => f.url().startsWith("chrome-extension://"));
    if (frame) {
      await frame.locator(".post-title").first().waitFor();
      return frame;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("Reader iframe did not load");
}
try {
  await page.goto("https://www.reddit.com/r/test/");
  let app = await reader();
  assert.equal(await page.locator("body").evaluate((el) => el.inert), true);
  await app.getByRole("button", { name: post.title, exact: true }).click();
  await app
    .getByText("An actual nested comment fixture", { exact: true })
    .click(); // Top-level threads start collapsed.
  await app.getByText("A nested reply", { exact: true }).waitFor();
  await app.locator(".screen.is-entering").waitFor({ state: "detached" });
  // A 1280px window is Relay's dual pane: the post opens beside the feed
  // (42:58 from 900px) and its card is marked as the one being read.
  await app.locator(".app.is-dual.is-wide .screen.is-detail .post-head").waitFor();
  assert.equal(await app.locator(".screen.is-feed.is-covered").count(), 0);
  assert.equal(await app.locator(".post.is-selected").count(), 1);
  await app
    .locator(".screen.is-detail")
    .evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  await page.screenshot({ path: resolve(out, "dual-pane.png") });
  // Collapsing hides only the replies; the comment itself stays, like Relay.
  await app.getByText("A nested reply", { exact: true }).click(); // Leaf: no-op.
  await app.getByText("A nested reply", { exact: true }).waitFor();
  await app.getByText("An actual nested comment fixture", { exact: true }).click();
  await app
    .getByText("A nested reply", { exact: true })
    .waitFor({ state: "detached" });
  await app.getByText("An actual nested comment fixture", { exact: true }).waitFor();
  assert.equal(
    await app.locator('[data-cid="t1_c1"] .collapsed-count').textContent(),
    "+1",
  );
  assert.equal(
    await app.locator('[data-cid="t1_c1"] .vote[data-thing-id="t1_c1"]').count(),
    1,
  );
  await page.screenshot({ path: resolve(out, "collapsed.png") });
  await app.getByText("An actual nested comment fixture", { exact: true }).click();
  await app.getByText("A nested reply", { exact: true }).waitFor();
  await page.screenshot({ path: resolve(out, "comments.png") });

  // Reply to a comment in place, as in Relay: format bar, preview, send.
  const openReply = async () => {
    await app.locator('[data-cid="t1_c1"] .comment-more').click();
    await app.locator(".sheet-item", { hasText: "Reply" }).click();
    const box = app.getByRole("textbox", { name: "Reply" });
    await box.waitFor();
    return box;
  };
  let box = await openReply();
  await app.getByText("Replying to u/reader").waitFor();
  await box.fill("Totally agree");
  // A draft survives closing the composer.
  await app.getByRole("button", { name: "Cancel" }).click();
  await app.locator(".has-sheet").waitFor({ state: "detached" });
  box = await openReply();
  assert.equal(await box.inputValue(), "Totally agree");
  await box.evaluate((el) => el.setSelectionRange(8, 13)); // "agree"
  await app.getByRole("button", { name: "Bold", exact: true }).click();
  assert.equal(await box.inputValue(), "Totally **agree**");
  await app.getByRole("button", { name: "Preview" }).click();
  await app.locator(".reply-preview strong", { hasText: "agree" }).waitFor();
  await page.screenshot({ path: resolve(out, "reply.png") });
  await app.getByRole("button", { name: "Edit" }).click();
  await app.getByRole("button", { name: "Send", exact: true }).click();
  await app.locator(".toast", { hasText: "Reply sent" }).waitFor();
  assert.deepEqual(writes.at(-1), {
    path: "/api/comment",
    body: {
      thing_id: "t1_c1",
      text: "Totally **agree**",
      uh: "fixturemodhash1",
      api_type: "json",
    },
  });
  // The new reply appears nested under the comment, with its Markdown.
  const mine = app.locator('[data-cid="t1_mine1"]');
  await mine.locator("strong", { hasText: "agree" }).waitFor();
  assert.equal(await mine.getAttribute("data-level"), "1");
  // Completed from /api/info: the author, not "[deleted]".
  assert.equal((await mine.locator(".comment-head .author").first().textContent())?.trim(), "fixture_user");
  // The sent draft is gone.
  box = await openReply();
  assert.equal(await box.inputValue(), "");
  await app.getByRole("button", { name: "Cancel" }).click();
  await app.locator(".sheet").waitFor({ state: "detached" }); // Fully closed.
  // Your own name has its own colour; others' don't.
  assert.ok(await mine.locator(".comment-head .author.is-self").count());
  assert.equal(await app.locator('[data-cid="t1_c1"] .comment-head .author.is-self').count(), 0);
  // The navigation pill cycles Threads → OP → You; You jumps to your comments.
  const navMode = app.locator(".comment-nav .mode");
  assert.equal((await navMode.textContent())?.trim(), "Threads");
  await navMode.click();
  assert.equal((await navMode.textContent())?.trim(), "OP");
  await navMode.click();
  assert.equal((await navMode.textContent())?.trim(), "You");
  await app.locator(".toast", { hasText: "Jumping between your comments" }).waitFor();
  await app.locator(".comment-nav.is-self").waitFor();
  await app.getByRole("toolbar", { name: "Comment navigation" }).getByRole("button", { name: "Next" }).click();
  await app.locator('.comment.is-focus[data-cid="t1_mine1"]').waitFor();
  await navMode.click();
  assert.equal((await navMode.textContent())?.trim(), "Threads");
  assert.equal(await app.locator(".comment-nav.is-self").count(), 0);
  // An attached image is uploaded at once, as new Reddit's composer does it:
  // a lease from its GraphQL endpoint with the CSRF cookie's token, then the
  // file to Reddit's S3 bucket, with no cookies and under a generic name.
  box = await openReply();
  await box.fill("Look");
  await app.locator('input[type="file"]').setInputFiles({ name: "holiday photo.png", mimeType: "image/png", buffer: png });
  await app.waitForFunction(() => document.querySelector("textarea")?.value.includes("![img]("));
  assert.equal(await box.inputValue(), "Look\n\n![img](fixtureasset1)\n\n");
  assert.deepEqual(writes.at(-1), {
    path: "/svc/shreddit/graphql",
    body: {
      operation: "CreateMediaUploadLease",
      variables: { input: { mimetype: "PNG" } },
      csrf_token: "fixturecsrf1234",
    },
  });
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].method, "POST");
  assert.equal(uploads[0].headers.cookie, undefined);
  assert.equal(uploads[0].headers.referer, undefined);
  assert.ok(uploads[0].body.includes("fixtureasset1"));
  assert.ok(uploads[0].body.includes('filename="image.png"'));
  assert.ok(!uploads[0].body.includes("holiday"));
  // The preview shows the picked file; the reply goes as richtext.
  await app.getByRole("button", { name: "Preview" }).click();
  await app.locator('.reply-preview img[src^="blob:"]').waitFor();
  await app.getByRole("button", { name: "Edit" }).click();
  await app.getByRole("button", { name: "Send", exact: true }).click();
  // The first reply's toast may still be up: wait for this reply instead.
  await app.locator('[data-cid="t1_mine2"]').waitFor();
  // Built by the extension: Reddit's converter answers a browser session with 404.
  assert.ok(!writes.some((write) => write.path === "/api/convert_rte_body_format"));
  assert.deepEqual(writes.at(-1), {
    path: "/api/comment",
    body: {
      thing_id: "t1_c1",
      richtext_json: JSON.stringify({ document: [{ e: "par", c: [{ e: "text", t: "Look" }] }, { e: "img", id: "fixtureasset1" }] }),
      uh: "fixturemodhash1",
      api_type: "json",
    },
  });
  // The posted reply shows the image Reddit lists for it.
  const posted = app.locator('[data-cid="t1_mine2"]');
  await posted.locator('img[src="https://i.redd.it/upload.png"]').waitFor();
  await app.locator(".sheet").waitFor({ state: "detached" });
  // On Reddit its Giphy GIF and the images on Reddit's own hosts can be
  // saved from the viewer, to reuse in replies.
  const linkedUpload = "https://preview.redd.it/linkedasset1.png?width=216&format=png";
  const linkedOther = "https://i.redd.it/not-an-upload.png";
  for (const src of [linkedOther, linkedUpload, "https://i.redd.it/upload.png"]) {
    await posted.locator(`img[src="${src}"]`).click();
    await app.locator(".viewer").waitFor();
    assert.equal(await app.getByRole("button", { name: "Save for replies" }).count(), 1, src);
    await page.keyboard.press("Escape");
    await app.locator(".viewer").waitFor({ state: "detached" });
  }
  await posted.locator('img[src="https://www.reddit.com/img/gif.png"]').click();
  await app.getByRole("button", { name: "Save for replies" }).click();
  await app.locator(".toast", { hasText: "Saved for replies" }).last().waitFor();
  await page.keyboard.press("Escape");
  await app.locator(".viewer").waitFor({ state: "detached" });
  await app.waitForFunction(async () => {
    const key = "openrelay:saved-copy:giphy:fixturegif";
    return !!(await chrome.storage.local.get(key))[key];
  });
  // Keep the picked file visible after the composer closes, then switch to Reddit's copy.
  box = await openReply();
  await app.locator('input[type="file"]').setInputFiles({ name: "only.png", mimeType: "image/png", buffer: png });
  await app.waitForFunction(() => document.querySelector("textarea")?.value.includes("![img]("));
  await app.getByRole("button", { name: "Send", exact: true }).click();
  const imageOnly = app.locator('[data-cid="t1_mine3"] .comment-body');
  await imageOnly.waitFor({ state: "attached" });
  await app.locator(".sheet").waitFor({ state: "detached" });
  assert.equal(await imageOnly.locator('img[src^="blob:"]').count(), 1);
  await imageOnly.locator("img").evaluate((img) => img.decode());
  await imageOnly.locator('img[src="https://i.redd.it/upload.png"]').waitFor({ timeout: 8000 });
  assert.equal(writes.filter((write) => write.path === "/api/comment").length, 3);
  // Images saved on Lemmy share the list (written here as if saved there).
  await app.evaluate(async (images) => {
    const key = "openrelay:saved-media";
    const list = (await chrome.storage.local.get(key))[key];
    await chrome.storage.local.set({ [key]: [...list, ...images] });
  }, [
    { asset: "fixtureasset1", url: "https://i.redd.it/upload.png", width: 1, height: 1, savedAt: 3 },
    { asset: "linkedasset1", url: linkedUpload, width: 0, height: 0, savedAt: 2 },
    { url: linkedOther, width: 0, height: 0, savedAt: 1 },
  ]);
  // Reddit replies offer the Giphy GIF and the Reddit-hosted images.
  box = await openReply();
  await page.setViewportSize({ width: 375, height: 812 });
  const toolbar = app.getByRole("toolbar", { name: "Formatting" });
  await toolbar.getByRole("button", { name: "Saved GIFs and images" }).waitFor();
  assert.deepEqual(await toolbar.evaluate((bar) => {
    const buttons = [...bar.querySelectorAll("button")];
    return {
      count: buttons.length,
      rows: new Set(buttons.map((button) => button.offsetTop)).size,
      overflow: bar.scrollWidth > bar.clientWidth,
    };
  }), { count: 14, rows: 2, overflow: false });
  await page.setViewportSize({ width: 1280, height: 900 });
  await app.getByRole("button", { name: "Saved GIFs and images" }).click();
  await app.locator(".reply-saved-pick").first().waitFor();
  assert.equal(await app.locator(".reply-saved-pick").count(), 4);
  await app.getByRole("button", { name: "Saved GIFs and images" }).click();
  // A saved Reddit image is fetched from Reddit's image host and uploaded
  // again as the viewer's own, like a picked file. Chrome's prompt for the
  // image hosts can't be answered here; grant them as chrome://extensions does.
  const extensions = await context.newPage();
  await extensions.goto("chrome://extensions/");
  await extensions.evaluate(async (id) => {
    for (const host of ["i.redd.it", "preview.redd.it", "external-preview.redd.it", "a.thumbs.redditmedia.com", "b.thumbs.redditmedia.com"])
      await chrome.developerPrivate.addHostPermission(id, `https://${host}/*`);
  }, new URL(app.url()).host);
  await extensions.close();
  await box.fill("");
  const uploadsBefore = uploads.length;
  await app.getByRole("button", { name: "Saved GIFs and images" }).click();
  await app.locator(".reply-saved-pick").last().click(); // The oldest: linkedOther.
  await app.waitForFunction(() => document.querySelector("textarea")?.value.includes("![img]("));
  assert.equal(await box.inputValue(), "![img](fixtureasset1)\n\n");
  assert.equal(writes.at(-1).path, "/svc/shreddit/graphql");
  assert.equal(uploads.length, uploadsBefore + 1);
  assert.ok(uploads.at(-1).body.includes('filename="image.png"'));
  // r/test allows animated uploads but not Giphy IDs. Use the preserved GIF.
  await box.fill("First\n\nLast");
  await box.evaluate((el) => el.setSelectionRange(5, 5));
  await app.getByRole("button", { name: "Saved GIFs and images" }).click();
  const expand = app.locator(".reply-saved-head").getByRole("button", { name: "Expand" });
  await page.setViewportSize({ width: 375, height: 812 });
  await expand.click();
  assert.ok(await box.isHidden());
  assert.ok(await app.locator(".reply-saved").evaluate((grid) =>
    grid.clientHeight > 200 && grid.scrollWidth <= grid.clientWidth));
  await app.locator(".reply-saved-head").getByRole("button", { name: "Restore" }).click();
  assert.ok(await box.isVisible());
  await page.setViewportSize({ width: 1280, height: 900 });
  await expand.click();
  const picker = app.locator(".app.is-dual .sheet.reply-expanded");
  assert.ok(await picker.evaluate((sheet) => {
    const { left, right, width } = sheet.getBoundingClientRect();
    return width > window.innerWidth / 2 && Math.abs(left + right - window.innerWidth) < 1;
  }), "Expanded saved media should be centered across both panes");
  await page.keyboard.press("Escape");
  await expand.waitFor();
  await expand.click();
  await app.getByRole("button", { name: "Add this GIF" }).click();
  await app.waitForFunction(() => document.querySelector("textarea")?.value.includes("![gif]("));
  assert.ok(uploads.at(-1).body.includes('filename="image.gif"'));
  const draft = await box.inputValue();
  assert.match(draft, /^First\n\n!\[gif\]\([^)]+\)\n\nLast$/);
  const move = app.getByRole("button", { name: "Move GIF" });
  await move.click();
  await app.getByRole("button", { name: "Cancel", exact: true }).click();
  assert.equal(await box.inputValue(), draft);
  await move.click();
  await box.press("Control+End");
  await app.getByRole("button", { name: "Move here" }).click();
  assert.equal(await box.inputValue(), `First\n\nLast\n\n${draft.split("\n")[2]}\n\n`);
  // The thumbnail targets a character in the real, scrolled textarea.
  const handle = app.locator(".reply-drag-handle");
  const startDrag = async () => {
    await handle.hover();
    await page.mouse.down();
    const bounds = await box.boundingBox();
    await page.mouse.move(bounds.x + 15, bounds.y + 19, { steps: 5 });
    await app.locator(".reply-drop-marker").waitFor({ timeout: 3000 });
  };
  const beforeDrag = await box.inputValue();
  await startDrag();
  await page.keyboard.press("Escape");
  await page.mouse.up();
  assert.equal(await box.inputValue(), beforeDrag);
  await startDrag();
  await page.mouse.up();
  const token = draft.split("\n")[2];
  assert.equal(await box.inputValue(), `${token}\n\nFirst\n\nLast\n\n`);
  const longText = "A long paragraph of reply text. ".repeat(100);
  await box.fill(`${token}\n\n${longText}`);
  await box.evaluate((el) => { el.scrollTop = 0; });
  const touch = await context.newCDPSession(page);
  const thumb = await handle.boundingBox();
  const editor = await box.boundingBox();
  await touch.send("Input.dispatchTouchEvent", { type: "touchStart",
    touchPoints: [{ x: thumb.x + 20, y: thumb.y + 20 }] });
  await app.locator(".reply-drag-ghost").waitFor({ timeout: 3000 });
  await touch.send("Input.dispatchTouchEvent", { type: "touchMove",
    touchPoints: [{ x: editor.x + 80, y: editor.y + editor.height - 12 }] });
  await app.waitForFunction(() => document.querySelector("textarea").scrollTop > 80, null, { timeout: 3000 });
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await touch.detach();
  const dropped = await box.inputValue();
  assert.ok(dropped.indexOf(token) > 0);
  assert.equal(dropped.replace(`\n\n${token}\n\n`, ""), longText);
  await box.fill(beforeDrag);
  await app.locator(".reply-media-row").getByRole("button", { name: "Remove" }).click();
  assert.equal((await box.inputValue()).trim(), "First\n\nLast");
  await box.fill("");
  // Manage, in the composer's Saved panel, opens the saved list in the
  // composer's order (newest first): filter, reorder, remove.
  await app.getByRole("button", { name: "Saved GIFs and images" }).click();
  await app.getByRole("button", { name: "Manage" }).click();
  await app.locator(".sheet").waitFor({ state: "detached" });
  const tiles = app.locator(".saved-tile");
  const tileImages = () => tiles.evaluateAll((els) => els.map((el) => el.querySelector("img")?.src ?? "GIF"));
  await tiles.first().waitFor();
  const giphy = "https://i.giphy.com/media/fixturegif/giphy.gif";
  await tiles.first().locator('img[src^="blob:"]').waitFor();
  const localGif = (await tileImages())[0];
  assert.deepEqual(await tileImages(), [localGif, "https://i.redd.it/upload.png", linkedUpload, linkedOther]);
  await app.getByRole("button", { name: "GIFs · 1" }).click();
  assert.equal(await tiles.count(), 1);
  await app.getByRole("button", { name: "All · 4" }).click();
  await tiles.last().click();
  await app.locator(".sheet-title", { hasText: "Image from Reddit" }).waitFor();
  await app.getByRole("button", { name: "Move to front" }).click();
  await app.locator(".sheet").waitFor({ state: "detached" });
  await tiles.nth(1).locator('img[src^="blob:"]').waitFor();
  assert.deepEqual((await tileImages()).map((url) => url.startsWith("blob:") ? "local" : url),
    [linkedOther, "local", "https://i.redd.it/upload.png", linkedUpload]);
  await app.getByRole("button", { name: "Select", exact: true }).click();
  await tiles.nth(1).click();
  await tiles.nth(3).click();
  await app.getByText("2 selected").waitFor();
  await app.getByRole("button", { name: "Remove selected from saved" }).click();
  await app.getByRole("button", { name: "Remove", exact: true }).click();
  await app.locator(".sheet").waitFor({ state: "detached" });
  await app.getByText("2 saved").waitFor();
  assert.deepEqual(await tileImages(), [linkedOther, "https://i.redd.it/upload.png"]);
  assert.deepEqual(
    (await app.evaluate(async () => (await chrome.storage.local.get("openrelay:saved-media"))["openrelay:saved-media"])).map(
      (item) => item.url,
    ),
    [linkedOther, "https://i.redd.it/upload.png"],
  );
  // Edit as text: one item per line, checked as it's typed, saved after
  // a summary of what changes.
  await app.getByRole("button", { name: "Edit as text" }).click();
  const listText = app.getByRole("textbox", { name: "Saved GIFs and images, one per line" });
  assert.equal(await listText.inputValue(), `${linkedOther}\nhttps://i.redd.it/upload.png`);
  const newUpload = "https://i.redd.it/newasset1.png";
  await listText.fill(`giphy:fixturegif\nimgur.com/x.gif\nhttps://i.redd.it/upload.png\n${newUpload}`);
  await app.getByText("Line 2 isn't an https link or giphy:ID").waitFor();
  assert.ok(await app.getByRole("button", { name: "Save", exact: true }).isDisabled());
  await page.waitForTimeout(700); // Let the screen finish sliding in.
  await page.screenshot({ path: resolve(out, "saved-media-text.png") });
  await listText.fill(`giphy:fixturegif\nhttps://i.redd.it/upload.png\n${newUpload}`);
  await app.getByRole("button", { name: "Save", exact: true }).click();
  const saveSheet = app.locator(".sheet");
  assert.deepEqual(await saveSheet.locator(".saved-text-changes li").allTextContents(), ["2 added", "1 removed"]);
  await saveSheet.getByRole("button", { name: "Save", exact: true }).click();
  await app.locator(".toast", { hasText: "Saved list updated" }).waitFor();
  await listText.waitFor({ state: "detached" });
  assert.deepEqual(await tileImages(), [giphy, "https://i.redd.it/upload.png", newUpload]);
  const stored = await app.evaluate(
    async () => (await chrome.storage.local.get("openrelay:saved-media"))["openrelay:saved-media"],
  );
  assert.deepEqual(
    stored.map((item) => [item.giphy ?? item.asset, item.url]),
    [
      ["fixturegif", giphy],
      ["fixtureasset1", "https://i.redd.it/upload.png"],
      ["newasset1", newUpload],
    ],
  );
  await app.getByRole("button", { name: "Download missing copies" }).click();
  await app.getByText("3 of 3 on this device", { exact: false }).waitFor();
  deleted = true;
  await tiles.last().click();
  await app.getByRole("button", { name: "View full size" }).click();
  await app.locator('.viewer img[src^="blob:"]').evaluate((img) => img.decode());
  await page.keyboard.press("Escape");
  await app.locator(".viewer").waitFor({ state: "detached" });
  await page.screenshot({ path: resolve(out, "saved-media.png") });
  await app.locator(".screen").last().getByRole("button", { name: "Back" }).click();
  await app.locator(".saved-grid").waitFor({ state: "detached" });
  box = await openReply();
  await app.getByRole("button", { name: "Saved GIFs and images" }).click();
  await app.locator(".reply-saved-pick").last().click();
  await app.waitForFunction(() => document.querySelector("textarea")?.value.includes("![img]("));
  assert.ok(uploads.at(-1).body.includes(png.toString("latin1")));
  await box.fill("");
  await app.getByRole("button", { name: "Cancel" }).click();
  await app.locator(".has-sheet").waitFor({ state: "detached" });
  await app.locator(".sheet").waitFor({ state: "detached" });
  await app.locator('[data-cid="t1_c1"]').evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
  // Relay's swipe actions: drag a comment left to reveal its actions.
  const swipeLeft = async (locator, stepDelay = 0) => {
    const box = await locator.boundingBox();
    const y = box.y + Math.min(box.height / 2, 40);
    await page.mouse.move(box.x + box.width - 30, y);
    await page.mouse.down();
    for (let step = 1; step <= 8; step++) {
      await page.mouse.move(box.x + box.width - 30 - step * 60, y + step);
      if (stepDelay) await page.waitForTimeout(stepDelay);
    }
    await page.mouse.up();
  };
  const actionLabels = () =>
    app.locator(".swipe.is-open .swipe-btn span").allTextContents();
  // The card has fully slid away, uncovering the actions beneath it.
  const revealed = () =>
    app.waitForFunction(() => {
      const open = document.querySelector(".swipe.is-open");
      const card = open?.querySelector(".swipe-content")?.getBoundingClientRect();
      const row = open?.getBoundingClientRect();
      return card && row && card.right <= row.left + 1;
    });
  await swipeLeft(app.locator('[data-cid="t1_c1"]'));
  await app.locator(".swipe.is-open").waitFor();
  assert.deepEqual(await actionLabels(), ["Up", "Down", "User", "Reply", "Mod", "More"]);
  await revealed();
  await page.screenshot({ path: resolve(out, "swipe-comment.png") });
  // Swiping right on the open row restores the card, triggering nothing.
  const writesBefore = writes.length;
  const openRow = await app.locator(".swipe.is-open").boundingBox();
  const midY = openRow.y + openRow.height / 2;
  await page.mouse.move(openRow.x + 40, midY);
  await page.mouse.down();
  for (let step = 1; step <= 8; step++)
    await page.mouse.move(openRow.x + 40 + step * 60, midY + step);
  await page.mouse.up();
  await app.locator(".swipe.is-open").waitFor({ state: "detached" });
  await app.waitForFunction(() => {
    const card = document.querySelector('[data-cid="t1_c1"]')?.closest(".swipe-content");
    const row = card?.parentElement?.getBoundingClientRect();
    const box = card?.getBoundingClientRect();
    return box && row && Math.abs(box.left - row.left) < 1; // Back in place.
  });
  assert.equal(writes.length, writesBefore);
  await app.getByText("A nested reply", { exact: true }).waitFor(); // Not collapsed.
  // And it opens again as before.
  await swipeLeft(app.locator('[data-cid="t1_c1"]'));
  await app.locator(".swipe.is-open").waitFor();
  await app.locator(".swipe.is-open .swipe-btn", { hasText: "Up" }).click();
  await app.locator(".swipe.is-open").waitFor({ state: "detached" });
  assert.deepEqual(writes.at(-1), {
    path: "/api/vote",
    body: { id: "t1_c1", dir: "1", uh: "fixturemodhash1", api_type: "json" },
  });
  await app.locator('.vote[data-thing-id="t1_c1"] .is-up[aria-pressed="true"]').waitFor();
  // The swipe did not collapse the comment it was dragged on.
  await app.getByText("A nested reply", { exact: true }).waitFor();
  // A nested reply offers Parent, which scrolls to and flashes its parent.
  // Slowly (~0.7s): the long-press menu must not open during a swipe.
  await swipeLeft(app.locator('[data-cid="t1_c2"]'), 90);
  assert.ok((await actionLabels()).includes("Parent"));
  assert.equal(await app.locator(".sheet").count(), 0);
  await app.locator(".swipe.is-open .swipe-btn", { hasText: "Parent" }).click();
  await app.locator('.comment.is-focus[data-cid="t1_c1"]').waitFor();

  // The divider's tab widens the post over the feed; back narrows it again
  // before it closes the post.
  const detailLeft = (left) =>
    app.waitForFunction(
      (x) => Math.abs(document.querySelector(".screen.is-detail").getBoundingClientRect().left - x) < 1,
      left,
    );
  const expandListing = app.getByRole("button", { name: "Expand listing" });
  await expandListing.click();
  await app.locator('.screen.is-detail.is-covered[aria-hidden="true"]').waitFor({ state: "hidden" });
  assert.equal((await app.locator(".screen.is-feed").boundingBox()).width, 1280);
  await app.getByRole("button", { name: "Exit full screen" }).click();
  await app.locator(".screen.is-detail .post-head").waitFor();
  await expandListing.click();
  await app.evaluate(() => history.back());
  await expandListing.waitFor();
  await app.locator(".screen.is-detail .post-head").waitFor();
  await expandListing.click();
  await app.getByRole("button", { name: post.title, exact: true }).click();
  await app.locator(".screen.is-detail .post-head").waitFor();

  await app.getByRole("button", { name: "Expand post", exact: true }).click();
  await app.locator(".app.is-expanded").waitFor();
  await detailLeft(0);
  assert.equal(await app.locator('.screen.is-feed.is-covered[aria-hidden="true"]').count(), 1);
  await page.screenshot({ path: resolve(out, "full-screen.png") });
  await app.evaluate(() => history.back());
  await app.locator(".app.is-dual:not(.is-expanded) .screen.is-detail").waitFor();
  assert.equal(await app.locator(".screen.is-feed.is-covered").count(), 0);
  await app.getByRole("button", { name: "Expand post", exact: true }).click();
  await app.getByRole("button", { name: "Exit full screen", exact: true }).click();
  await app.locator(".app.is-expanded").waitFor({ state: "detached" });
  await detailLeft(1280 * 0.42 + 4);

  await app.getByRole("button", { name: "Close post", exact: true }).click();
  await app.locator(".pane-empty").waitFor();
  assert.equal(await app.locator(".post.is-selected").count(), 0);

  // A phone-sized window is single pane: the post opens full screen.
  await page.setViewportSize({ width: 420, height: 860 });
  await app.locator(".app:not(.is-dual)").waitFor();
  await app.getByRole("button", { name: post.title, exact: true }).click();
  await app.locator(".screen.screen-shadow .post-head").waitFor();
  await app.locator(".screen.is-entering").waitFor({ state: "detached" });
  assert.equal(await app.locator(".screen.is-feed.is-covered").count(), 1);
  await page.screenshot({ path: resolve(out, "single-pane.png") });
  // Widening the window moves the open post into the right-hand pane.
  await page.setViewportSize({ width: 1280, height: 900 });
  await app.locator(".screen.is-detail .post-head").waitFor();
  assert.equal(await app.locator(".screen.screen-shadow").count(), 0);
  await app.getByRole("button", { name: "Close post", exact: true }).click();
  await app.locator(".pane-empty").waitFor();
  await page.screenshot({ path: resolve(out, "feed.png") });

  // Posts: the drag reveals Relay's post actions instead of opening the post.
  const card = app.locator(".post", { hasText: post.title }).first();
  await swipeLeft(card);
  await app.locator(".swipe.is-open").waitFor();
  assert.equal(await app.locator(".screen").count(), 1); // Still on the feed.
  assert.deepEqual(await actionLabels(), ["Up", "Down", "Save", "Share", "Cmts", "Mod", "More"]);
  await revealed();
  await page.screenshot({ path: resolve(out, "swipe-post.png") });
  await app.locator(".swipe.is-open .swipe-btn", { hasText: "Save" }).click();
  await app.locator(".toast", { hasText: "Saved" }).waitFor();
  assert.deepEqual(writes.at(-1), {
    path: "/api/save",
    body: { id: "t3_abc123", uh: "fixturemodhash1", api_type: "json" },
  });
  // A sideways trackpad scroll opens it too; Save now shows as active.
  // Measure the row's fixed outer box: the card itself may still be sliding back.
  await app.locator(".swipe.is-open").waitFor({ state: "detached" });
  const cardBox = await app.locator(".swipe").filter({ has: card }).boundingBox();
  await page.mouse.move(cardBox.x + cardBox.width / 2, cardBox.y + 30);
  await page.mouse.wheel(150, 0);
  await app.locator('.swipe.is-open .swipe-btn.is-saved.is-active', { hasText: "Saved" }).waitFor();
  await app.locator("body").press("Escape"); // Escape closes the row.
  await app.locator(".swipe.is-open").waitFor({ state: "detached" });
  await app.getByRole("button", { name: /Layout:/ }).click();
  await app.locator('.feed[data-layout="compact"]').waitFor();
  await app.getByRole("button", { name: "Settings", exact: true }).click();
  await app.getByRole("radio", { name: "Dark", exact: true }).click();
  assert.equal(await app.locator("html").getAttribute("data-theme"), "dark");
  await page.screenshot({ path: resolve(out, "settings.png") });
  await app.locator("body").press("Escape");
  await app.locator(".has-sheet").waitFor({ state: "detached" });
  // The drawer is Relay's navigation drawer: account destinations, offline
  // reading and Settings.
  await app.getByRole("button", { name: "Open menu" }).click();
  await app.getByText("Signed in as u/fixture_user").waitFor();
  assert.deepEqual(
    await app
      .locator(".drawer-body > .drawer-item .label")
      .evaluateAll((els) => els.map((el) => el.textContent)),
    [
      "Profile",
      "Inbox",
      "Chats",
      "Moderator",
      "New Post",
      "Friends",
      "User",
      "Save feed for offline",
      "Saved for offline",
      "Saved GIFs & images",
      "Settings",
    ],
  );
  assert.equal(await app.locator(".drawer .sub-row, .drawer .drawer-search").count(), 0);
  // The inbox count from /api/me.json, the chat count from the page's badge.
  assert.deepEqual(await app.locator(".drawer-count").allTextContents(), ["3", "13"]);
  assert.equal(await app.locator(".drawer-num").textContent(), "3");
  // Relay's account header: the signed-in account's picture and name, and
  // the site, which opens the account switcher in place of the menu.
  assert.equal(
    await app.locator(".drawer-head img.avatar").getAttribute("src"),
    "https://www.reddit.com/img/me.png",
  );
  assert.equal(await app.locator(".drawer-account-name .title").textContent(), "u/fixture_user");
  await app.locator(".drawer-account-name").click();
  assert.deepEqual(
    await app.locator("#drawer-accounts .drawer-item .label").allTextContents(),
    // A single account has nothing saved to sign out of yet.
    ["u/fixture_user", "Add Reddit account", "Hybrid", "lemmy.world", "Add Lemmy instance", "Manage accounts"],
  );
  await app.locator(".drawer-account-name").click();
  await page.waitForTimeout(400); // Let the drawer finish sliding in.
  await page.screenshot({ path: resolve(out, "drawer-top.png") });
  await app.locator("body").press("Escape");
  await app.locator(".has-drawer").waitFor({ state: "detached" });

  // Relay's community header: banner, icon, description, Subscribe and the menu.
  assert.equal(
    await app.locator(".feed-banner img.avatar").getAttribute("src"),
    "https://www.reddit.com/img/test.png",
  );
  assert.match(
    await app.locator(".community-banner").evaluate((el) => el.style.backgroundImage),
    /img\/banner\.png/,
  );
  await app.getByText("A community for testing OpenRelay.").waitFor();
  await app.getByRole("button", { name: "Subscribe to r/test" }).click();
  await app.getByRole("button", { name: "Unsubscribe from r/test" }).waitFor();
  await app.locator(".toast", { hasText: "Joined r/test" }).waitFor();
  assert.deepEqual(writes.at(-1), {
    path: "/api/subscribe",
    body: {
      action: "sub",
      sr_name: "test",
      skip_initial_defaults: "true",
      uh: "fixturemodhash1",
      api_type: "json",
    },
  });
  await page.screenshot({ path: resolve(out, "community-header.png") });
  const menu = async (item) => {
    await app.getByRole("button", { name: "r/test menu" }).click();
    await app.getByRole("button", { name: item }).click();
  };
  await app.getByRole("button", { name: "r/test menu" }).click();
  assert.deepEqual(
    await app.locator(".sheet .sheet-item .label").allTextContents(),
    [
      "View Sidebar", "View Wiki", "View Rules", "View Mods", "Message Mods",
      "Create Post: Text", "Create Post: Image/Link", "Share",
      "MuteLeave its posts out of other feeds, and mute it on Reddit",
    ],
  );
  await app.locator("body").press("Escape");
  await app.locator(".has-sheet").waitFor({ state: "detached" });
  // View Sidebar: Relay's right-hand panel with the sidebar Markdown.
  await menu("View Sidebar");
  const sidebar = app.getByRole("dialog", { name: "r/test sidebar" });
  await sidebar.getByText("Sidebar Info").waitFor();
  await sidebar.getByRole("heading", { name: "Sidebar heading" }).waitFor();
  assert.equal(await sidebar.getByRole("button", { name: "Subscribed" }).count(), 1);
  await page.waitForTimeout(400);
  await page.screenshot({ path: resolve(out, "sidebar.png") });
  await app.locator("body").press("Escape");
  await sidebar.waitFor({ state: "detached" });
  await menu("View Mods");
  await app.getByText("modone").waitFor();
  await app.getByText(/Permissions: All/).waitFor();
  await app.locator("body").press("Escape");
  await app.locator(".has-sheet").waitFor({ state: "detached" });
  await menu("View Wiki");
  await app.getByText("Welcome to the wiki.").waitFor();
  await app.locator("body").press("Escape");
  await app.locator(".has-sheet").waitFor({ state: "detached" });

  // Subscriptions load automatically, alphabetically, without user profiles,
  // in the sheet that opens from the feed title.
  const titleSheet = async () => {
    await app.getByRole("button", { name: /Subreddit search$/ }).click();
    const found = app.getByRole("dialog", { name: "Subreddit search" });
    await found.waitFor();
    return found;
  };
  let sheet = await titleSheet();
  await sheet.locator(".sub-row-main", { hasText: "zebra" }).waitFor();
  assert.deepEqual(
    await sheet.locator(".sub-row-main .label").allTextContents(),
    ["Home", "Popular", "For you", "Apple", "zebra"],
  );
  await sheet.getByRole("button", { name: "Add r/zebra to Favourites" }).click();
  await sheet.getByRole("button", { name: "Collapse Favourites" }).waitFor();
  await sheet.getByLabel("Search or go to a community").fill("zeb");
  assert.deepEqual(
    await sheet.locator(".sub-row-main .label").allTextContents(),
    ["Go to r/zeb", "zebra"],
  );
  await page.screenshot({ path: resolve(out, "subreddit-search.png") });
  await sheet.getByLabel("Search or go to a community").press("Escape"); // Clears.
  await sheet.getByLabel("Search or go to a community").press("Escape"); // Closes.
  await sheet.waitFor({ state: "detached" });
  // Settings and favourites survive a reload with third-party storage blocked.
  await page.reload();
  app = await reader();
  assert.equal(await app.locator("html").getAttribute("data-theme"), "dark");
  assert.ok(await app.locator('.feed[data-layout="compact"]').count());
  sheet = await titleSheet();
  await sheet.getByRole("button", { name: "Remove r/zebra from Favourites" }).first().waitFor();
  assert.equal(
    await app.evaluate(() => document.activeElement?.getAttribute("aria-label")),
    "Search or go to a community",
  );
  assert.deepEqual(
    await sheet.locator(".sub-header-label").evaluateAll((els) =>
      els.map((el) => el.childNodes[0].textContent),
    ),
    ["Feeds", "Favourites", "Subscriptions"],
  );
  await page.waitForTimeout(400);
  await page.screenshot({ path: resolve(out, "subreddit-sheet.png") });
  await sheet.locator(".sub-row-main", { hasText: "Apple" }).click();
  await sheet.waitFor({ state: "detached" });
  await app.locator(".appbar-title .name", { hasText: "r/Apple" }).waitFor();
  // As in Relay, typing searches Reddit live; results can be joined directly.
  sheet = await titleSheet();
  await sheet.getByLabel("Search or go to a community").fill("pic");
  await sheet.locator(".search-results .sub-row-main", { hasText: "picture" }).waitFor();
  assert.deepEqual(
    await sheet.locator(".search-results .sub-row-main .label").allTextContents(),
    ["pics", "picture"],
  );
  assert.match(
    await sheet.locator(".search-results .sub-row.is-double").first().locator(".detail").textContent(),
    /r\/pics · 30M members/,
  );
  assert.equal(await sheet.locator(".search-results .sub-nsfw").count(), 1);
  assert.equal(searches.at(-1), "pic");
  await page.screenshot({ path: resolve(out, "subreddit-live-search.png") });
  await sheet.getByRole("button", { name: "Subscribe to r/pics" }).click();
  await sheet.getByRole("button", { name: "Unsubscribe from r/pics" }).waitFor();
  assert.deepEqual(writes.at(-1).body, {
    action: "sub",
    sr_name: "pics",
    skip_initial_defaults: "true",
    uh: "fixturemodhash1",
    api_type: "json",
  });
  await sheet.locator(".search-results .sub-row-main", { hasText: "pics" }).first().click();
  await sheet.waitFor({ state: "detached" });
  await app.locator(".appbar-title .name", { hasText: "r/pics" }).waitFor();
  // Typing a name and pressing Enter opens it.
  sheet = await titleSheet();
  await sheet.getByLabel("Search or go to a community").fill("test");
  await sheet.getByLabel("Search or go to a community").press("Enter");
  await app.locator(".appbar-title .name", { hasText: "r/test" }).waitFor();
  await sheet.waitFor({ state: "detached" });
  // Toggle through the real service worker, as a toolbar click does.
  const worker =
    context.serviceWorkers()[0] ||
    (await context.waitForEvent("serviceworker"));
  await worker.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find((t) => t.active);
    await chrome.tabs.sendMessage(tab.id, { type: "openrelay:toggle" });
  });
  assert.equal(await page.locator("body").evaluate((el) => el.inert), false);
  assert.equal(await page.locator("#openrelay-extension").isVisible(), false);
  await worker.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find((t) => t.active);
    await chrome.tabs.sendMessage(tab.id, { type: "openrelay:toggle" });
  });
  assert.equal(await page.locator("body").evaluate((el) => el.inert), true);
  // The tray's Original button leaves the reader too; there's no pill on the page.
  const feedBar = app.locator(".screen.is-feed .bottom-bar");
  assert.deepEqual(await feedBar.locator(".bar-btn span").allTextContents(), ["Original", "Hot", "Hide read"]);
  // The sort menu opens upward from the tray, inside the window.
  await feedBar.getByRole("button", { name: "Sort: Hot" }).click();
  const sortMenu = feedBar.locator(".sort-menu");
  await sortMenu.waitFor();
  const menuBox = await sortMenu.boundingBox();
  const barBox = await feedBar.boundingBox();
  assert.ok(menuBox.y + menuBox.height <= barBox.y && menuBox.x >= 0, "sort menu sits above the tray");
  await page.waitForTimeout(300);
  await page.screenshot({ path: resolve(out, "feed-sort-menu.png") });
  await sortMenu.press("Escape");
  await sortMenu.waitFor({ state: "detached" });
  // Hide read is a toggle; while on, a badge counts the read posts it hides.
  // The post opened earlier is read, so turning it on hides and counts it.
  const hideRead = feedBar.getByRole("button", { name: "Hide read" });
  assert.equal(await hideRead.getAttribute("aria-pressed"), "false");
  await hideRead.click();
  const hideReadOn = feedBar.getByRole("button", { name: "Hide read: 1 read post hidden" });
  assert.equal(await hideReadOn.getAttribute("aria-pressed"), "true");
  assert.equal(await feedBar.locator(".bar-badge").textContent(), "1");
  await page.screenshot({ path: resolve(out, "feed-hide-read.png") });
  await hideReadOn.click();
  await feedBar.getByRole("button", { name: "Hide read", exact: true, pressed: false }).waitFor();
  assert.equal(await feedBar.locator(".bar-badge").count(), 0);
  await feedBar.getByRole("button", { name: "Original Reddit" }).click();
  await page.waitForFunction(() => !document.body.inert);
  assert.equal(await page.locator("#openrelay-extension").isVisible(), false);
  await worker.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find((t) => t.active);
    await chrome.tabs.sendMessage(tab.id, { type: "openrelay:toggle" });
  });
  assert.equal(await page.locator("body").evaluate((el) => el.inert), true);
  // The drawer shows the account's picture on Home too.
  sheet = await titleSheet();
  await sheet.locator(".sub-row-main", { hasText: "Home" }).click();
  await sheet.waitFor({ state: "detached" });
  await app.getByRole("button", { name: "Open menu" }).click();
  await app.locator('.drawer-head img.avatar[src="https://www.reddit.com/img/me.png"]').waitFor();
  await app.waitForFunction(
    () => document.querySelector(".drawer-head img.avatar")?.naturalWidth === 1,
  ); // The picture actually loads.
  await page.screenshot({ path: resolve(out, "drawer-home.png") });
  await app.locator("body").press("Escape");
  await app.locator(".has-drawer").waitFor({ state: "detached" });
  // A community opened from a post opens over it, and back returns to the
  // post, then to Home, in the app and in the browser's history alike.
  await page.setViewportSize({ width: 420, height: 860 });
  await app.locator(".app:not(.is-dual)").waitFor();
  await app.getByRole("button", { name: post.title, exact: true }).first().click();
  const postScreen = app.locator(".screen.screen-shadow", { has: app.locator(".post-head") });
  await postScreen.waitFor();
  await app.locator(".screen.is-entering").waitFor({ state: "detached" });
  await postScreen.getByRole("button", { name: "Post actions" }).click();
  await app.locator(".sheet-item", { hasText: "Go to r/test" }).click();
  const communityScreen = app.locator(".screen.screen-shadow", {
    has: app.locator(".feed-banner", { hasText: "Test community" }),
  });
  await communityScreen.waitFor();
  await app.locator(".screen.is-entering").waitFor({ state: "detached" });
  assert.equal(await postScreen.getAttribute("aria-hidden"), "true");
  await communityScreen.getByRole("button", { name: "Back" }).click();
  await communityScreen.waitFor({ state: "detached" });
  assert.equal(await postScreen.getAttribute("aria-hidden"), null);
  await postScreen.getByRole("button", { name: "Post actions" }).click();
  await app.locator(".sheet-item", { hasText: "Go to r/test" }).click();
  await communityScreen.waitFor();
  await app.locator(".screen.is-entering").waitFor({ state: "detached" });
  await app.evaluate(() => history.back());
  await communityScreen.waitFor({ state: "detached" });
  await app.evaluate(() => history.back());
  await postScreen.waitFor({ state: "detached" });
  assert.equal(await app.locator(".screen.is-feed.is-covered").count(), 0);
  assert.equal(await app.locator(".screen.is-feed .appbar-title .name").textContent(), "Home");
  await page.setViewportSize({ width: 1280, height: 900 });
  await app.locator(".app.is-dual").waitFor();
  // A picture that fails to load falls back to the initial.
  await page.goto("https://www.reddit.com/r/broken/");
  app = await reader();
  await app.locator(".feed-banner span.avatar", { hasText: "b" }).waitFor();
  await page.goto("https://www.reddit.com/r/test/comments/abc123/example/");
  app = await reader();
  await app
    .getByText("An actual nested comment fixture", { exact: true })
    .waitFor();
  // A hidden score: a clock and a countdown when the community says how long
  // for, else a dashed ring; never Reddit's placeholder 1.
  await page.goto("https://www.reddit.com/r/test/comments/hid123/hidden/");
  app = await reader();
  const hiddenRow = app.locator(".comment", { hasText: "A comment whose score is hidden" });
  await hiddenRow.locator(".score-chip", { hasText: /^score in 5[45]m$/ }).waitFor();
  assert.equal(await hiddenRow.locator(".vote-score.is-hidden:not(.is-unknown)").count(), 1);
  assert.equal((await hiddenRow.locator(".vote-score").textContent()).trim(), "");
  assert.equal(
    (await app.locator(".comment", { hasText: "A comment whose score shows" }).locator(".vote-score").textContent()).trim(),
    "128",
  );
  await app.locator(".screen.is-entering").waitFor({ state: "detached" });
  await page.screenshot({ path: resolve(out, "hidden-score-countdown.png") });
  await page.goto("https://www.reddit.com/r/broken/comments/hid456/hidden/");
  app = await reader();
  const unknownRow = app.locator(".comment", { hasText: "A comment whose score is hidden" });
  await unknownRow.locator(".vote-score.is-hidden.is-unknown").waitFor();
  assert.equal(await unknownRow.locator(".score-chip").count(), 0);
  await app.locator(".screen.is-entering").waitFor({ state: "detached" });
  await page.screenshot({ path: resolve(out, "hidden-score-unknown.png") });
  await page.goto("https://www.reddit.com/settings/");
  await page.waitForTimeout(1000);
  assert.equal(await page.locator("#openrelay-extension").count(), 0);
  await page.goto("https://www.reddit.com/r/test/?openrelay=off");
  await page.waitForTimeout(1000);
  assert.equal(await page.locator("#openrelay-extension").count(), 0);
  // Post search falls back to Reddit's HTML search when JSON search is refused.
  await page.goto("https://www.reddit.com/r/test/");
  app = await reader();
  await app.getByRole("button", { name: "Search", exact: true }).click();
  await app.getByLabel("Search r/test").fill("loaded");
  await app.getByLabel("Search r/test").press("Enter");
  await app
    .locator(".screen", { has: app.getByLabel("Search r/test") })
    .getByRole("button", { name: post.title, exact: true })
    .waitFor();
  assert.deepEqual(htmlSearches, [
    "?q=loaded&sort=relevance&restrict_sr=1&type=posts",
  ]);
  // /api/info was tried once, then the post came from its own page.
  assert.deepEqual(infoLookups, [post.name]);
  await app.locator(".screen.is-entering").waitFor({ state: "detached" });
  await page.screenshot({ path: resolve(out, "search-fallback.png") });
  // Signed out, Reddit refuses JSON: posts and comments come from the HTML
  // pieces new Reddit's own pages load.
  deny = true;
  await page.goto("https://www.reddit.com/r/test/comments/abc123/example/");
  app = await reader();
  await app.getByText(/A comment from new Reddit/).waitFor();
  const original = app.locator(".post-head ~ .crosspost .crosspost-card");
  await original.getByText("Original landscape").waitFor();
  assert.match(await original.innerText(), /u\/artist/);
  assert.equal(await original.locator("time").count(), 0);
  assert.equal(await original.locator(".crosspost-stats > span").count(), 1);
  assert.equal(
    await app.locator(".comment strong", { hasText: "HTML" }).count(),
    1,
  );
  await app.getByText("A deferred comment", { exact: true }).waitFor();
  // Expanding the collapsed parent loads its missing replies.
  await app.getByText(/A comment from new Reddit/).click();
  await app.getByText("A reply loaded with its cursor", { exact: true }).waitFor();
  // Dual pane also loads the community's feed beside the post.
  assert.ok(
    htmlRequests.some((r) => r.path === "/svc/shreddit/community-more-posts/hot/?name=test"),
  );
  assert.deepEqual(htmlRequests.filter((r) => !r.path.includes("community-more-posts")), [
    { method: "GET", path: "/comments/abc123/" },
    { method: "GET", path: "/svc/shreddit/comments/r/test/t3_abc123?sort=CONFIDENCE" },
    {
      method: "POST",
      path: "/svc/shreddit/more-comments/test/t3_abc123?sort=CONFIDENCE&startingDepth=1&commentParentPositions=0",
      body: { cursor: replyCursor, csrf_token: "fixturecsrf1234" },
    },
  ]);
  await page.screenshot({ path: resolve(out, "html-fallback.png") });
  // The feed's next page too, after the posts the page had loaded.
  htmlRequests.length = 0;
  await page.goto("https://www.reddit.com/r/test/");
  app = await reader();
  await app
    .getByRole("button", { name: "A post from the next page", exact: true })
    .waitFor();
  await app.locator(".feed .crosspost-card").getByText("Original photo").waitFor();
  assert.equal(await app.locator('.post[data-anim-key="t3_orig2"]').count(), 0);
  assert.deepEqual(htmlRequests[0], {
    method: "GET",
    path: "/svc/shreddit/community-more-posts/hot/?name=test&after=dDNfYWJjMTIz",
  });
  // With that refused as well, the post shows what the page had loaded.
  denyHtml = true;
  await page.goto("https://www.reddit.com/r/test/comments/abc123/example/");
  app = await reader();
  await app.getByText(/Showing content already loaded/).waitFor();
  await page.goto("https://old.reddit.com/r/test/");
  app = await reader();
  assert.ok(await app.getByText("u/old_user", { exact: true }).count());
  await app.locator(".crosspost-card").getByText("Old original").waitFor();
  await page.goto("https://www.reddit.com/r/challenge/");
  await page.waitForTimeout(1000);
  assert.equal(await page.locator("#openrelay-extension").count(), 0);
  assert.equal(await page.locator("body").evaluate((el) => el.inert), false);
  assert.deepEqual(errors, []);
  console.log(
    "PASS: real extension injection, loaded-page feed, comments, dual-pane full screen, Relay-style collapse, replying (format bar, preview, drafts, an attached image uploaded via new Reddit's GraphQL lease to S3 and sent as richtext, a comment's GIF and Reddit-hosted images saveable from the viewer on Reddit, a saved Reddit image fetched and uploaded again, a saved GIF uploaded where the community allows animated files, local viewing and re-upload after the source is deleted), the saved list from the composer's Manage (filter, move to front, remove several, edit as text), Relay swipe actions on posts and comments (drag, swipe back, trackpad, vote, save, parent), settings persistence with third-party storage blocked, navigation drawer, Relay community header (subscribe, sidebar, mods, wiki), subreddit search sheet with subscriptions and live Reddit search, profile and community pictures, post search via Reddit's HTML search when JSON search is refused, direct links, native toggle, excluded routes, signed-out reading from new Reddit's HTML pieces when JSON is blocked (post, comments, deferred comments, replies by cursor, the feed's next page), blocked-JSON fallback; no page errors.",
  );
} finally {
  await context.close();
}

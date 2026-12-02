import test from "node:test";
import assert from "node:assert/strict";
import {
  RELEASES_API,
  checkForUpdates,
  compareVersions,
  parseVersion,
  readRelease,
} from "./updates.ts";

const page = "https://github.com/cwtf/OpenRelay/releases/tag/v0.5.0";
const download = (name: string) => ({
  name,
  browser_download_url: `https://github.com/cwtf/OpenRelay/releases/download/v0.5.0/${name}`,
});
const release = {
  tag_name: "v0.5.0",
  html_url: page,
  assets: [
    download("OpenRelay-0.5.0.apk"),
    download("OpenRelay-0.5.0-chrome.zip"),
    download("OpenRelay-0.5.0.crx"),
    download("OpenRelay-0.5.0-unsigned.xpi"),
    download("OpenRelay-0.5.0-portable.exe"),
    download("OpenRelay-0.5.0-setup.exe"),
  ],
};

test("reads and compares release versions", () => {
  assert.deepEqual(parseVersion("v0.4.10"), [0, 4, 10]);
  assert.deepEqual(parseVersion("1.2.3"), [1, 2, 3]);
  assert.equal(parseVersion("v1.2"), null);
  assert.equal(parseVersion("v1.2.3-beta"), null);
  assert.ok(compareVersions([0, 4, 10], [0, 4, 9]) > 0);
  assert.ok(compareVersions([0, 4, 7], [0, 5, 0]) < 0);
  assert.equal(compareVersions([1, 0, 0], [1, 0, 0]), 0);
});

test("links each platform to its own package in a newer release", () => {
  const url = (platform: "chrome" | "firefox" | "desktop" | "android") => {
    const check = readRelease(release, "0.4.7", platform);
    assert.equal(check.status, "available");
    assert.equal(check.latest, "0.5.0");
    return check.status === "available" ? check.url.split("/").pop() : "";
  };
  assert.equal(url("android"), "OpenRelay-0.5.0.apk");
  assert.equal(url("chrome"), "OpenRelay-0.5.0-chrome.zip");
  assert.equal(url("firefox"), "OpenRelay-0.5.0-unsigned.xpi");
  assert.equal(url("desktop"), "OpenRelay-0.5.0-setup.exe");
});

test("falls back to the release page without a matching package", () => {
  assert.deepEqual(readRelease({ ...release, assets: [] }, "0.4.7", "android"), {
    status: "available",
    latest: "0.5.0",
    url: page,
  });
  // The desktop app is packaged for Windows only.
  assert.equal(
    (readRelease(release, "0.4.7", "desktop", false) as { url: string }).url,
    page,
  );
});

test("says when the running version is the latest or newer", () => {
  assert.deepEqual(readRelease(release, "0.5.0", "chrome"), {
    status: "current",
    latest: "0.5.0",
  });
  assert.equal(readRelease(release, "0.6.0", "chrome").status, "current");
});

test("refuses answers that aren't this repository's releases", () => {
  assert.throws(() => readRelease(null, "0.4.7", "chrome"));
  assert.throws(() => readRelease({ ...release, tag_name: "latest" }, "0.4.7", "chrome"));
  assert.throws(() =>
    readRelease({ ...release, html_url: "https://evil.example/x" }, "0.4.7", "chrome"),
  );
  const foreign = {
    ...release,
    assets: [{ name: "OpenRelay-0.5.0.apk", browser_download_url: "https://evil.example/a.apk" }],
  };
  assert.equal(
    (readRelease(foreign, "0.4.7", "android") as { url: string }).url,
    page,
  );
});

test("asks GitHub's latest release without cookies or a referrer", async () => {
  const g = globalThis as any;
  const original = g.fetch;
  let seen: { url: string; init: RequestInit } | null = null;
  g.fetch = async (url: string, init: RequestInit) => {
    seen = { url, init };
    return new Response(JSON.stringify(release), { status: 200 });
  };
  try {
    const check = await checkForUpdates("0.4.7", "android");
    assert.equal(check.status, "available");
    assert.equal(seen!.url, RELEASES_API);
    assert.equal(seen!.init.credentials, "omit");
    assert.equal(seen!.init.referrerPolicy, "no-referrer");
    g.fetch = async () => new Response("", { status: 403 });
    await assert.rejects(checkForUpdates("0.4.7", "android"));
  } finally {
    g.fetch = original;
  }
});

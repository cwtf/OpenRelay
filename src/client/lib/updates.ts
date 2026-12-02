/**
 * "Check for updates" in Settings: asks GitHub for the latest published
 * release, only when the button is pressed. Nothing else is sent, and it
 * never checks by itself. `build:apps -- --publish` makes a draft release,
 * which GitHub's `/releases/latest` ignores until it's published.
 */

export const RELEASES_API =
  "https://api.github.com/repos/cwtf/OpenRelay/releases/latest";
/** Release pages and assets must be under here. */
const RELEASES_PAGE = "https://github.com/cwtf/OpenRelay/releases/";

/** Which package fits the app that's running. */
export type UpdatePlatform = "chrome" | "firefox" | "desktop" | "android";

export type UpdateCheck =
  | { status: "current"; latest: string }
  | { status: "available"; latest: string; url: string };

/** `v1.2.3`, `1.2.3` → [1, 2, 3]; null for anything else. */
export function parseVersion(value: unknown): number[] | null {
  if (typeof value !== "string") return null;
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(value.trim());
  return match ? match.slice(1).map(Number) : null;
}

/** Negative if `a` is older than `b`, 0 if the same, positive if newer. */
export function compareVersions(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff) return diff;
  }
  return 0;
}

const isReleaseUrl = (value: unknown): value is string =>
  typeof value === "string" && value.startsWith(RELEASES_PAGE);

/** The asset names `build:apps` gives each platform's package. */
const ASSET: Record<UpdatePlatform, RegExp> = {
  chrome: /^OpenRelay-[\d.]+-chrome\.zip$/,
  firefox: /^OpenRelay-[\d.]+(-unsigned)?\.xpi$/,
  desktop: /^OpenRelay-[\d.]+-setup\.exe$/,
  android: /^OpenRelay-[\d.]+\.apk$/,
};

/**
 * Compares GitHub's answer with the running version. Links to this
 * platform's package, or to the release page when it has none (or the
 * desktop app isn't on Windows, the only system it's packaged for).
 * Throws on anything that isn't a release of this repository.
 */
export function readRelease(
  body: unknown,
  current: string,
  platform: UpdatePlatform,
  windows = true,
): UpdateCheck {
  const release = body as {
    tag_name?: unknown;
    html_url?: unknown;
    assets?: unknown;
  } | null;
  const latest = parseVersion(release?.tag_name);
  const running = parseVersion(current);
  if (!release || !latest || !running || !isReleaseUrl(release.html_url))
    throw new Error("Not a release");
  const name = latest.join(".");
  if (compareVersions(latest, running) <= 0)
    return { status: "current", latest: name };
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const asset =
    platform === "desktop" && !windows
      ? undefined
      : assets.find(
          (item: { name?: unknown; browser_download_url?: unknown }) =>
            typeof item?.name === "string" &&
            ASSET[platform].test(item.name) &&
            isReleaseUrl(item.browser_download_url),
        );
  return {
    status: "available",
    latest: name,
    url: asset ? asset.browser_download_url : release.html_url,
  };
}

/** Asks GitHub, without cookies or a referrer. Throws when it can't. */
export async function checkForUpdates(
  current: string,
  platform: UpdatePlatform,
  windows = true,
): Promise<UpdateCheck> {
  const response = await fetch(RELEASES_API, {
    credentials: "omit",
    referrerPolicy: "no-referrer",
    headers: { Accept: "application/vnd.github+json" },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
  return readRelease(await response.json(), current, platform, windows);
}

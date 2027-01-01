import { build } from "vite";
import { copyFile, cp, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
const root = resolve(import.meta.dirname, "..");
const manifest = JSON.parse(
  await readFile(resolve(root, "public/manifest.json"), "utf8"),
);
// Cloud sync's client IDs (docs/cloud-sync-plan.md): from the untracked
// cloud.config.json, or OPENRELAY_<SERVICE>_* environment variables. A service
// without one isn't offered; GitHub always takes a pasted token.
const cloudFile = await readFile(resolve(root, "cloud.config.json"), "utf8").then(
  (text) => JSON.parse(text),
  () => ({}),
);
const env = (name) => process.env[`OPENRELAY_${name}`] || undefined;
const cloud = {
  google: {
    web: env("GOOGLE_WEB_CLIENT") ?? cloudFile.google?.web,
    desktop: env("GOOGLE_DESKTOP_CLIENT") ?? cloudFile.google?.desktop,
    desktopSecret: env("GOOGLE_DESKTOP_SECRET") ?? cloudFile.google?.desktopSecret,
    android: env("GOOGLE_ANDROID_CLIENT") ?? cloudFile.google?.android,
  },
  microsoft: { id: env("MICROSOFT_CLIENT") ?? cloudFile.microsoft?.id },
  dropbox: { id: env("DROPBOX_CLIENT") ?? cloudFile.dropbox?.id },
  github: { id: env("GITHUB_CLIENT") ?? cloudFile.github?.id },
};
await build({
  configFile: false,
  root: resolve(root, "src/client"),
  base: "./",
  // Settings' "Check for updates" compares this with GitHub's latest release.
  define: {
    __OPENRELAY_VERSION__: JSON.stringify(manifest.version),
    __OPENRELAY_CLOUD__: JSON.stringify(cloud),
  },
  build: {
    outDir: resolve(root, "dist"),
    emptyOutDir: true,
    rolldownOptions: { input: resolve(root, "src/client/reader.html") },
  },
});
for (const entry of ["content", "background"]) {
  await build({
    configFile: false,
    root,
    publicDir: false,
    build: {
      outDir: resolve(root, "dist"),
      emptyOutDir: false,
      lib: {
        entry: resolve(root, `src/extension/${entry}.ts`),
        name: "OpenRelay",
        formats: ["iife"],
        fileName: () => `${entry}.js`,
      },
    },
  });
}
await copyFile(
  resolve(root, "public/manifest.json"),
  resolve(root, "dist/manifest.json"),
);
await cp(resolve(root, "public/icons"), resolve(root, "dist/icons"), {
  recursive: true,
});
// The native apps also ship the reader's assets directory.
await copyFile(resolve(root, "node_modules/eld/LICENSE"), resolve(root, "dist/assets/eld-license.txt"));
const mediabunny = JSON.parse(
  await readFile(resolve(root, "node_modules/mediabunny/package.json"), "utf8"),
);
await writeFile(
  resolve(root, "dist/mediabunny-license.txt"),
  `Mediabunny ${mediabunny.version} (MPL 2.0)\n` +
    `Source: https://github.com/Vanilagy/mediabunny/tree/v${mediabunny.version}\n\n` +
    await readFile(resolve(root, "node_modules/mediabunny/LICENSE"), "utf8"),
);
// Firefox gets the same files in dist-firefox/. Its MV3 has no background
// service worker, only event-page scripts, and it needs a fixed add-on ID
// (keep it unchanged once published, or updates won't reach installs).
// AMO also requires a data-collection declaration, which needs Firefox 140 (142 on Android).
await rm(resolve(root, "dist-firefox"), { recursive: true, force: true });
await cp(resolve(root, "dist"), resolve(root, "dist-firefox"), {
  recursive: true,
});
// Firefox may not grant `identity` (cloud sync's sign-in) as an optional
// permission, so it's asked for at install, where it shows no warning.
const firefox = {
  ...manifest,
  permissions: [...manifest.permissions, "identity"],
  optional_permissions: manifest.optional_permissions.filter((name) => name !== "identity"),
  background: { scripts: ["background.js"] },
  browser_specific_settings: {
    gecko: {
      id: "openrelay-reddit@cwtf",
      strict_min_version: "140.0",
      data_collection_permissions: { required: ["none"] },
    },
    gecko_android: { strict_min_version: "142.0" },
  },
};
await writeFile(
  resolve(root, "dist-firefox/manifest.json"),
  JSON.stringify(firefox, null, 2) + "\n",
);

// Both native wrappers copy dist/assets/. Keep the search view independent
// of the reader bundle and its privileged preload.
await build({
  configFile: false, root, publicDir: false,
  build: {
    outDir: resolve(root, "dist/assets"), emptyOutDir: false,
    lib: { entry: resolve(root, "src/hosts/searchPage.ts"), name: "OpenRelaySearch",
      formats: ["iife"], fileName: () => "search.js" },
  },
});

/** The release version, from public/manifest.json (set by tools/build.mjs). */
declare const __OPENRELAY_VERSION__: string;
/** Cloud sync's client IDs per service (set by tools/build.mjs from cloud.config.json). */
declare const __OPENRELAY_CLOUD__: import("./lib/cloudAuth").CloudClients;

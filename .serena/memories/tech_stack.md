# Build structure

- Node.js 24+ and npm. The root package uses ES modules, strict TypeScript, React and Vite. Electron has its own package and lockfile under `apps/desktop`.
- `tools/build.mjs` builds the reader HTML and separate content and background scripts. Chrome uses `dist/`. Firefox gets a copy with a generated manifest in `dist-firefox/`. Edit `public/manifest.json` and the build script for manifest changes.
- Electron and the Android WebView reuse the shared build. Serena indexes TypeScript and JavaScript here. Use text search for Kotlin.

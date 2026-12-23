# OpenRelay for Reddit and Lemmy

- The extension, Electron and Android share a reader. Start in `src/client/reader.tsx` for startup, `src/client/app/App.tsx` for navigation and panes, or `src/client/lib/api.ts` for screen data.
- Trace a site request across the page boundary with `mem:providers/core`. For storage, permissions and wrapper differences use `mem:hosts/core`.
- Use `mem:tech_stack` for build entry points, `mem:conventions` for source and test constraints, `mem:suggested_commands` for local development and `mem:task_completion` for verification.
- `CLAUDE.md` covers individual features and fallback paths in detail. Check current implementations before relying on feature-specific notes.

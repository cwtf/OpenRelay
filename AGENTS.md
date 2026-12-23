# OpenRelay

- Use Serena when available to locate TypeScript symbols and check callers before cross-file changes. Verify that the active project is `OpenRelay-Chrome`. Use repository search for strings, CSS, and the Android wrapper.
- See `CLAUDE.md` for architecture, host and provider boundaries, and test commands. Check the current source and `package.json` when details differ.
- Run `npm run check` for application changes. Run the relevant browser smoke tests against a fresh build when changing extension behavior.

# Site requests

- `src/providers/hosts.ts` selects Reddit or Lemmy. The two halves of each provider implement `ReaderProvider` and `PageProvider` in `src/providers/types.ts`. Screens consume models from `src/shared/api.ts`.
- Reader calls go through `src/extension/bridge.ts`. The content script in `src/extension/content.ts` checks frame and origin, handles navigation and delegates site actions to the page provider. Keep session credentials on the page side. Validate actions and allowlist paths in each provider.
- Hybrid Home is an exception. `src/client/lib/hybrid.ts` fetches signed-out Lemmy data directly, while Reddit uses the bridge. Preserve instance-qualified identities and keep Lemmy items out of Reddit writes.

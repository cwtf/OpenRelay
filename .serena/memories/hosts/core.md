# Platform adapters

- `src/hosts/types.ts` defines the reader and page host contracts. `src/hosts/reader.ts` and `src/hosts/page.ts` select injected implementations or extension defaults. Keep browser-specific APIs in the adapters or the extension worker.
- Check `apps/desktop/src/preload.cjs`, `apps/desktop/src/main.js` and the Android `MainActivity.kt` when changing host capabilities. Account cookies and cloud credentials stay outside reader storage.
- Initialize the cache in `src/client/lib/storage.ts` before rendering. Use its helpers for reader settings because browsers may block iframe localStorage. Offline posts and media use the host's separate OfflineStore.

# Verification

- For application changes, run `npm run check` from the repository root. It runs `npm run type-check`, `npm test` and `npm run build`. Type-checking alone skips test files.
- For extension behavior, use a fresh build and run `npm run test:browser` or a relevant suite such as `node tools/vote-smoke.mjs`. The suites use Playwright and Chromium with fixtures.
- For desktop changes, rebuild in `apps/desktop` and run `npm test` there. Check the working tree for unintended packaged files or signing material before committing.

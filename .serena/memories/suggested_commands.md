# Local development

- Run `npm ci` in the root for a clean install. Use `npm run build` to refresh both extension outputs. Reload the unpacked extension, then refresh the site tab so it uses the new content script.
- Run one unit file with `node --experimental-strip-types --test src/client/lib/panes.test.ts`.
- In `apps/desktop`, install dependencies separately with `npm ci`, then run `npm run build` and `npm start`. The desktop build also refreshes its copy of the shared reader.
- Windows PowerShell can use `npm.cmd` if script execution blocks `npm.ps1`.

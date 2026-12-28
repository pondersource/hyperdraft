# Notes on Hyperdraft

What is specific to this app. The rules that all our forks share are in
[AGENTS.md](AGENTS.md).

- **Upstream:** [rosano/hyperdraft](https://github.com/rosano/hyperdraft)
- **Live site:** <https://hyperdraft.pondersource.com>, published on every push
  to `main` (`.github/workflows/static.yml`)

## Checks

Use Node.js 22 and `npm ci`.

- `npm run build` and `npm run static-export`
- `npm test` for the logic tests
- `node --test acceptance/atomic-view.test.cjs` for the Atomic version
- `npm --prefix acceptance test` for the browser tests, after `npm run build`,
  `npm ci --prefix acceptance` and
  `npx --prefix acceptance playwright install chromium`. Most of them replace
  rs.js with [acceptance/rs-stub](acceptance/rs-stub/README.md);
  `remotestorage.spec.cjs` uses the real one with a local storage server.
- For the interface tests, build with `OLSK_ROLLUP_SCAFFOLD_CI=1`; see
  [README.md](README.md)

## Notes shared with other apps

- Hyperdraft can use the folder that Litewrite and Notes Together use
  (`documents/notes`), through `@pondersource/notes-module` from
  [data-modules](https://github.com/pondersource/data-modules). The code is in
  `os-app/_shared/KVCShared`.
- Notes in Hyperdraft's own folder stay there until the person moves them, and a
  connection without permission for the shared folder keeps working without it.
- Archived and published state of a shared note is in `wikiavec/kvc_shared`.

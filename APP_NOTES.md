# Notes on Hyperdraft

What is specific to this app. The rules that all our forks share are in
[AGENTS.md](AGENTS.md).

- **Upstream:** [rosano/hyperdraft](https://github.com/rosano/hyperdraft)
- **Live site:** <https://hyperdraft.pondersource.com>, published on every push
  to `main` (`.github/workflows/static.yml`)

## Checks

Use Node.js 22 and `npm ci`.

- `npm run build` and `npm run static-export`
- `npm test -- --ci` for the logic tests; without `--ci` it keeps watching for
  changes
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

## Notes in the format of the storage

- Solid, LWS, NextGraph and Atomic have a format of their own for notes. On these
  storages new notes are saved in it, so that other apps for the storage can open
  them. The code is in `os-app/_shared/KVCNative` and uses `notesSession` from
  `@pondersource/notes-module/session`, which keeps a copy on the device and works
  without a connection. The README in `native/` of data-modules explains it.
- Notes in `wikiavec/kvc_notes` and `documents/notes` stay listed and are saved
  where they are. The launcher has an action that moves them. It deletes an
  original only after the copy was read back complete, and says how many stayed.
- Archived and published state is in `wikiavec/kvc_native`, under a hash of the
  address of the note, because every device knows that address. A note that was not
  sent yet has no address. Its state is under a hash of its id on this device and
  moves when the note is sent.
- On Atomic the creation date is in the row itself (`createdAt`), so other apps see
  it. There is no published property for the date of the last edit, so that is kept
  with that state. Notes that were saved there with notes module 0.2.1 or older have
  their creation date with that state too. It stays there and goes before the date
  of the row, which is when the row was made.
- If a note changed in two places, both versions stay. The page on the web and the
  home page setting stay with the version that was in the storage.
- If two devices changed the same note, the newest version wins. When that is the
  one from the other device, Hyperdraft shows it with a notice that can bring back
  the version made here. A note in the storage's own format keeps both versions.

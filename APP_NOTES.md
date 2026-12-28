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
- For the interface tests, build with `OLSK_ROLLUP_SCAFFOLD_CI=1`; see
  [README.md](README.md)

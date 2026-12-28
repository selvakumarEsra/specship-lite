---
id: BUNDLE-DASHBOARD-DOC
title: Bundle ships the current UI and code
owner: "@selvakumar"
priority: high
jira_issue_REQ-BUNDLE-WEB-001: SSHIP-122
jira_fingerprint_REQ-BUNDLE-WEB-001: 3841d67356987149
jira_issue_REQ-BUNDLE-WEB-002: SSHIP-128
jira_fingerprint_REQ-BUNDLE-WEB-002: 7dbd4f790c7822d5
properties: none — written before the property contract (PROP-DOC); properties are added when a requirement is next changed
---

<!-- id: BUNDLE-DASHBOARD-DOC -->
# Bundle ships the current UI and code

The self-contained release bundle (`scripts/build-bundle.sh`) must ship the
**current** SpecShip build — both the compiled library/CLI/server code and the
SpecShip Desktop dashboard — freshly built from source, with no stale artifacts
left over from previous builds.

The dashboard is a SPA in the top-level `ui/` module with its **own**
`package-lock.json`; the repo-root `npm ci` does not install its dependencies.
The bundle build runs `npm run build`, whose `build:server` step
(`scripts/build-server-bundle.mjs`) copies `ui/dist` into `dist/ui`, which the
bundle then serves. Historically that step only COPIED whatever was lying in
`ui/dist` — a direct `scripts/build-bundle.sh <target>` run (offline bundles,
local builds) shipped a stale UI, or none at all, and only the GitHub release
workflow's separate `cd ui && npm ci && npm run build` step saved releases.
The bundle build itself must be self-contained. (Updated 2026-07-12 from the
retired `packages/web-ng` / `build:web` layout — REQ ids preserved.)

<!-- id: REQ-BUNDLE-WEB-002 -->
## The bundle build MUST start from a clean `dist/` so no stale artifacts ship

`npm run build` overwrites compiled outputs but does not remove orphans: when a
source file is renamed or deleted, its previously compiled `.js` lingers in
`dist/` and would ride into the bundle. To guarantee the bundle contains only
the current build, `scripts/build-bundle.sh` MUST remove the previous `dist/`
before compiling — running the existing `npm run clean` immediately before
`npm run build`, so the bundle is assembled from a freshly and wholly rebuilt
`dist/`.

## Acceptance
<!-- id: REQ-BUNDLE-WEB-002.A1 -->
- `scripts/build-bundle.sh` runs `npm run clean` (which removes `dist/`) before it runs `npm run build`.
<!-- id: REQ-BUNDLE-WEB-002.A2 -->
- After a bundle build, `dist/` contains only outputs produced by that build — a `.js` whose source file was deleted before the build is not present in the staged bundle.

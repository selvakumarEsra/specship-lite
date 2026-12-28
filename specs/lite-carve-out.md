---
id: LITE-CARVE-DOC
title: SpecShip-lite — Phase 1 carve-out
owner: specship-lite
priority: high
version: 1
properties: none — written before the property contract (PROP-DOC); properties are added when a requirement is next changed
---

<!-- id: LITE-CARVE-DOC -->
# SpecShip-lite — Phase 1 carve-out

SpecShip-lite is the enterprise edition cut from SpecShip v0.31.0 (not a
rewrite). Phase 1 trims the build to what the enterprise stack needs: the code
graph, the spec layer, the gates, the workflow engine, Jira and the Gemini CLI
target. Everything here removes or narrows surface; nothing adds behaviour with
an input domain, so the requirements carry no property blocks yet (properties
arrive with the Phase 3 contract, `specs/lite-properties.md`).

Source: *SpecShip assessment and enterprise edition design*, 26 Dec 2026,
sections "SpecShip-lite scope and dependencies" and "Build plan → Phase 1".

Exit for the phase: `npm ci` succeeds against the allowlisted registry alone;
the bundle installs with no network; the remaining suite passes on Node 24.

**Non-goals:**

- No new behaviour. Phase 1 only removes or narrows surface. Stack runners, the property contract, telemetry, the `gate` node and the enterprise connectors come in later phases.
- No version bump and no publish. The package keeps upstream's version until a release is cut.
- Languages that are not vendored are not deleted from the extractor. Their tests are gated, and vendoring a grammar file turns them back on.
- A Claude Code mode. Re-adding the Claude target is an upstream concern, not a lite one.

<!-- id: REQ-LITE-001 -->
## Runtime dependencies MUST stay inside a reviewed allowlist

`package.json` may name only runtime packages listed in `nexus-allowlist.json`
at the repo root. The file doubles as the Nexus onboarding request list, so
each entry records the pinned version and why the package is needed.

implementations:
  - nexus-allowlist.json
  - package.json

verifies:
  - __tests__/lite-dependency-allowlist.test.ts:reqLite001A1
  - __tests__/lite-dependency-allowlist.test.ts:reqLite001A2
  - __tests__/lite-dependency-allowlist.test.ts:reqLite001A3
  - __tests__/lite-dependency-allowlist.test.ts:reqLite001A4

## Acceptance
<!-- id: REQ-LITE-001.A1 -->
- A test fails when `dependencies` or `optionalDependencies` names a package absent from `nexus-allowlist.json`.
<!-- id: REQ-LITE-001.A2 -->
- The same test fails when a runtime package's declared version differs from the allowlist's pinned version.
<!-- id: REQ-LITE-001.A3 -->
- `optionalDependencies` is empty: no package downloads a native binary at install time.
<!-- id: REQ-LITE-001.A4 -->
- The allowlist holds at most five direct runtime packages: `web-tree-sitter`, `commander`, `yaml`, `ignore`, `picomatch`.

<!-- id: REQ-LITE-002 -->
## SQLite MUST come from `node:sqlite` on Node 24 only

The optional `better-sqlite3` addon is removed. The store always opens through
Node's built-in `node:sqlite`, and `engines.node` is narrowed to Node 24, which
removes the Node 22 case where the built-in SQLite lacks FTS5.

implementations:
  - src/db/sqlite-adapter.ts
  - src/bin/node-version-check.ts

verifies:
  - __tests__/lite-carve-out.test.ts:reqLite002A1
  - __tests__/lite-carve-out.test.ts:reqLite002A2
  - __tests__/lite-carve-out.test.ts:reqLite002A4
  - __tests__/node-sqlite-transactions.test.ts

## Acceptance
<!-- id: REQ-LITE-002.A1 -->
- No file under `src/` imports or requires `better-sqlite3`.
<!-- id: REQ-LITE-002.A2 -->
- `engines.node` in `package.json` is `>=24.0.0 <25.0.0`.
<!-- id: REQ-LITE-002.A3 -->
- The CLI refuses to start on a Node major other than 24 and names the required version in its message.
<!-- id: REQ-LITE-002.A4 -->
- `specship status` reports `node:sqlite` as the storage backend.

<!-- id: REQ-LITE-003 -->
## The dashboard server and UI MUST be removed

Fleet views move to the metrics backend; approvals stay in the CLI. Removing
the dashboard removes Fastify and its dependency tree.

verifies:
  - __tests__/lite-carve-out.test.ts:reqLite003A1
  - __tests__/lite-carve-out.test.ts:reqLite003A2
  - __tests__/lite-carve-out.test.ts:reqLite003A3

## Acceptance
<!-- id: REQ-LITE-003.A1 -->
- The `server/` and `ui/` trees and the `build:server` script are gone.
<!-- id: REQ-LITE-003.A2 -->
- `fastify` and `@fastify/*` appear in no `package.json` and no source import.
<!-- id: REQ-LITE-003.A3 -->
- The `desktop` / dashboard CLI commands are not registered; `specship --help` does not list them.

<!-- id: REQ-LITE-004 -->
## Claude Design import and `design.md` upkeep MUST be removed

Both talk to claude.ai and are not part of the enterprise flow.

verifies:
  - __tests__/lite-carve-out.test.ts:reqLite004A1
  - __tests__/lite-carve-out.test.ts:reqLite004A2
  - __tests__/lite-carve-out.test.ts:reqLite004A3

## Acceptance
<!-- id: REQ-LITE-004.A1 -->
- `src/designer/`, `src/design-md/`, the designer MCP tools and the `claude-design-implement` workflow are gone.
<!-- id: REQ-LITE-004.A2 -->
- No MCP tool name containing `design` is registered.
<!-- id: REQ-LITE-004.A3 -->
- The `/specship:spec design` sub-verb is not offered by any installed command.

<!-- id: REQ-LITE-005 -->
## GitHub CLI paths MUST be removed

Every repo is on Bitbucket Data Center. Until the Bitbucket connector lands
(Phase 6), raising a pull request is reported as `skipped`, never faked.

implementations:
  - src/jira/pull-request.ts
  - src/pulse/pulse.ts

verifies:
  - __tests__/lite-carve-out.test.ts:reqLite005A1
  - __tests__/pulse.test.ts:releaseLaneSkipsWithoutGh

## Acceptance
<!-- id: REQ-LITE-005.A1 -->
- No file under `src/` spawns the `gh` executable.
<!-- id: REQ-LITE-005.A2 -->
- The pull-request step returns status `skipped` with a reason naming the missing git-host connector, and does not push.
<!-- id: REQ-LITE-005.A3 -->
- The `pulse` release and CI lanes that read GitHub report `skipped` with a reason.

<!-- id: REQ-LITE-006 -->
## The installer MUST target Gemini CLI only

The Claude Code installer target, its status line and its plugin manifest are
removed. Shared code stays agent-neutral, so the house rule against host
literals still holds.

implementations:
  - src/installer/targets/registry.ts
  - src/installer/index.ts

verifies:
  - __tests__/agent-agnostic-sweep.test.ts:reqLite006A1
  - __tests__/agent-agnostic-sweep.test.ts:reqLite006A2
  - __tests__/agent-agnostic-sweep.test.ts:reqLite006A3
  - __tests__/agent-agnostic-sweep.test.ts:reqLite006A4

## Acceptance
<!-- id: REQ-LITE-006.A1 -->
- The installer target registry lists exactly one target, `gemini`.
<!-- id: REQ-LITE-006.A2 -->
- `specship install --target claude` exits non-zero with a message naming `gemini` as the only target.
<!-- id: REQ-LITE-006.A3 -->
- `specship install` with no `--target` installs the Gemini target.
<!-- id: REQ-LITE-006.A4 -->
- `.claude-plugin/` and the Claude status line are not shipped in the package `files` list.

<!-- id: REQ-LITE-007 -->
## Single-use helper packages MUST be replaced by Node built-ins

`cross-spawn`, `fflate` and `@clack/prompts` each have one or two call sites;
`node:child_process`, `node:zlib` and `node:readline` cover them.

verifies:
  - __tests__/lite-carve-out.test.ts:reqLite007A1
  - __tests__/lite-gemini-first.test.ts:reqLite007A2
  - __tests__/lite-carve-out.test.ts:reqLite007A3

## Acceptance
<!-- id: REQ-LITE-007.A1 -->
- No file under `src/` imports `cross-spawn`, `fflate` or `@clack/prompts`.
<!-- id: REQ-LITE-007.A2 -->
- Workflow bash steps still run on Windows through `node:child_process` with `shell` resolution.
<!-- id: REQ-LITE-007.A3 -->
- The interactive installer asks its question through `node:readline` and falls back to the default when stdin is not a TTY.

<!-- id: REQ-LITE-008 -->
## Grammars MUST be vendored for the six enterprise languages

`tree-sitter-wasms` is replaced by grammar files vendored under
`src/extraction/wasm/` for Java, TypeScript, TSX, JavaScript, Python and Go.
Files in other languages are tracked at file level only, never a crash.

implementations:
  - src/extraction/grammars.ts:loadGrammarsForLanguages

verifies:
  - __tests__/lite-carve-out.test.ts:reqLite008A1
  - __tests__/lite-gemini-first.test.ts:reqLite008A2
  - __tests__/lite-carve-out.test.ts:reqLite008A3

## Acceptance
<!-- id: REQ-LITE-008.A1 -->
- `tree-sitter-wasms` appears in no `package.json` and no source path.
<!-- id: REQ-LITE-008.A2 -->
- Java, TypeScript, TSX, JavaScript (and JSX), Python and Go files index with symbols from the vendored grammars.
<!-- id: REQ-LITE-008.A3 -->
- Indexing a repo that also holds a Rust or C# file completes without error and extracts no symbols from those files; re-enabling a language means vendoring its grammar file.

<!-- id: REQ-LITE-009 -->
## CI MUST be able to build from the Nexus registry alone

One CI job runs `npm ci` with the registry set to Nexus and nothing else
reachable. A build that needs a package Nexus lacks fails there first. Where
no Nexus is configured, the same job still builds, against the agent's own
registry.

implementations:
  - scripts/ci/nexus-ci.sh
  - Jenkinsfile

verifies:
  - __tests__/lite-nexus-ci.test.ts:reqLite009A1
  - __tests__/lite-nexus-ci.test.ts:reqLite009A2
  - __tests__/lite-dependency-allowlist.test.ts:reqLite009A3

## Acceptance
<!-- id: REQ-LITE-009.A1 -->
- With `NEXUS_NPM_REGISTRY` set, `scripts/ci/nexus-ci.sh` writes a project-local `.npmrc` pointing only at it. Nexus is optional (user directive 2026-12-28): with it unset, the script warns, writes no `.npmrc`, removes an `.npmrc` it wrote on an earlier run (marked by its first line; a hand-written one is kept), and builds against the agent's own registry.
<!-- id: REQ-LITE-009.A2 -->
- The `Jenkinsfile` has a stage that runs that script, then the type check and the test suite on Node 24.
<!-- id: REQ-LITE-009.A3 -->
- `package-lock.json` resolves no package outside the allowlist's runtime set plus declared dev tooling.

<!-- id: REQ-LITE-010 -->
## Repo memory files MUST be Gemini-first

The coding agent for SpecShip-lite is Gemini 3.8 Flash on Gemini CLI (user
directive, 2026-12-28). Gemini CLI loads `GEMINI.md` hierarchically, so the
repo's own agent guidance lives there; `AGENTS.md` is a short pointer for
tools that read that name.

verifies:
  - __tests__/lite-gemini-first.test.ts:reqLite010A1
  - __tests__/lite-gemini-first.test.ts:reqLite010A2
  - __tests__/lite-gemini-first.test.ts:reqLite010A3
  - __tests__/lite-gemini-first.test.ts:reqLite010A4
  - __tests__/lite-gemini-first.test.ts:reqLite010A5

## Acceptance
<!-- id: REQ-LITE-010.A1 -->
- The repo root carries `GEMINI.md` as the router file, and each module note that was a nested `CLAUDE.md` is a `GEMINI.md` in the same directory.
<!-- id: REQ-LITE-010.A2 -->
- No `CLAUDE.md` file remains in the repo outside `specs/` fixtures and test fixtures.
<!-- id: REQ-LITE-010.A3 -->
- `AGENTS.md` at the root points to `GEMINI.md` and holds no rules of its own.
<!-- id: REQ-LITE-010.A4 -->
- The guidance names Gemini CLI as the only agent target and Gemini 3.8 Flash as the only model.
<!-- id: REQ-LITE-010.A5 -->
- With no host signal, SpecShip answers hooks in Gemini CLI's shape, and learning-loop memory rules and the memory-file governance audit target `GEMINI.md`, never `CLAUDE.md`.

<!-- id: REQ-LITE-011 -->
## Workflows MUST run on Gemini 3.8 Flash by default

Prompt nodes run through the Gemini headless adapter; the Claude adapter and
the mixed-model workflow are removed. Gemini 3.8 Flash is a capable model, so
it gets the `standard` tier, not the `lite` trim built for much weaker models.

implementations:
  - src/workflows/agents/index.ts
  - src/mcp/model-context.ts

verifies:
  - __tests__/lite-gemini-workflows.test.ts:reqLite011A1
  - __tests__/lite-gemini-workflows.test.ts:reqLite011A2
  - __tests__/lite-gemini-workflows.test.ts:reqLite011A3
  - __tests__/lite-gemini-workflows.test.ts:reqLite011A4

## Acceptance
<!-- id: REQ-LITE-011.A1 -->
- A workflow run with no `--agent`, no `SPECSHIP_WORKFLOW_AGENT` and no `workflow.agent` config runs its prompt nodes on `gemini`.
<!-- id: REQ-LITE-011.A2 -->
- `--agent claude` fails with an error naming `gemini` as the only workflow agent.
<!-- id: REQ-LITE-011.A3 -->
- `gemini-3.8-flash` (id or display name) resolves to the `standard` tier; other Gemini Flash and Flash-Lite ids keep their existing tier.
<!-- id: REQ-LITE-011.A4 -->
- The `spec-implement-mixed` workflow is not bundled.

<!-- id: REQ-LITE-012 -->
## The agent pack MUST ship for Gemini CLI only

Commands, skills, hooks and the explorer subagent are written for Gemini CLI.
The Claude Code plugin manifest, Claude hook manifest and status line go.

verifies:
  - __tests__/plugin-extension-parity.test.ts:reqLite012A1
  - __tests__/plugin-extension-parity.test.ts:reqLite012A2
  - __tests__/lite-gemini-first.test.ts:reqLite012A3
  - __tests__/plugin-extension-parity.test.ts:reqLite012A4

## Acceptance
<!-- id: REQ-LITE-012.A1 -->
- `.claude-plugin/`, `hooks/hooks.json` and the `statusline` CLI command are removed.
<!-- id: REQ-LITE-012.A2 -->
- The shipped skill set is exactly `spec-author`; the Gemini install writes no `design-md` skill.
<!-- id: REQ-LITE-012.A3 -->
- `npm run build` produces `gemini-extension/` with the MCP server entry, the `/specship:*` commands as TOML, the skill, the explorer subagent and the `GEMINI.md` context.
<!-- id: REQ-LITE-012.A4 -->
- No installed command or skill names a `mcp__specship__` tool, a Claude Code path (`~/.claude`, `.claude/`), or the `designer_*` tools.

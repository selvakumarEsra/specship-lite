# GEMINI.md

This file guides Gemini CLI (model: Gemini 3.8 Flash) when working in this repository. Gemini CLI loads it, and the nested `GEMINI.md` files, as context.
It is the **router**: cross-cutting rules live here; module specifics live in the nested GEMINI.md files listed at the bottom.

## Project Overview

**SpecShip-lite** is the enterprise edition of SpecShip, cut from SpecShip v0.31.0 (not a rewrite) per *SpecShip assessment and enterprise edition design* (26 Dec 2026). It is a local-first code intelligence library + CLI + MCP server: tree-sitter parses the code, SQLite (FTS5, Node's built-in `node:sqlite`) stores symbols/edges/files and the specs, and the knowledge graph is served to **Gemini CLI** over MCP. Per-project data lives in `.specship/`. Extraction is deterministic — derived from AST, not LLM-summarized.

**One agent, one model.** The only install target and the only workflow agent is Gemini CLI; the model is Gemini 3.8 Flash (`standard` tier). Claude Code, the dashboard, Claude Design import, GitHub CLI paths and the native SQLite addon were removed in Phase 1 — see `specs/lite-carve-out.md` (LITE-CARVE-DOC). Don't re-add another agent target without an explicit ask.

The phase plan lives in the design doc's *Build plan*: Phase 1 carve-out (this tree), then stack runners (Maven/JUnit first), the property contract, two-tier property evidence, telemetry, and the Bitbucket/Jenkins/SonarQube/Confluence connectors with the four-command Gemini pack.

Distributed as `@specship/specship`; the same binary serves as installer, indexer, and MCP server.

## Build, Test, Run

```bash
npm run build           # tsc + copy schema.sql and *.wasm into dist/; chmods dist/bin/specship.js
npm run dev             # tsc --watch
npm test                # vitest run (all)
npm run test:eval       # only __tests__/evaluation/
npm run eval            # build then run __tests__/evaluation/runner.ts via tsx
npm run cli             # build then run the local dist binary

# Single test file / pattern
npx vitest run __tests__/installer-targets.test.ts
npx vitest run __tests__/extraction.test.ts -t "TypeScript"
```

`copy-assets` (called from `build`) copies `src/db/schema.sql` and all `src/extraction/wasm/*.wasm` files into `dist/`. **Any new SQL or grammar wasm must be copied or it won't ship.**

Node engines: `>=24.0.0 <25.0.0` everywhere (workspace, npm shim, published packages). The CLI blocks below 24 and hard-exits on Node 25.x (see `src/bin/node-version-check.ts`). Node 24's built-in `node:sqlite` is the only SQLite backend.

**Dependencies (REQ-LITE-001).** Runtime packages are limited to `nexus-allowlist.json` (five: `web-tree-sitter`, `commander`, `yaml`, `ignore`, `picomatch`), pinned to versions the curated Nexus holds. Build new code on Node built-ins (`fetch`, `https`, `node:sqlite`, `node:zlib`, `node:readline`, `node:child_process`); no HTTP, retry, schema, XML or MCP SDK library, no native addons, no install scripts. `__tests__/lite-dependency-allowlist.test.ts` fails the build otherwise.

**Grammars (REQ-LITE-008).** Six vendored grammars under `src/extraction/wasm/`: Java, TypeScript, TSX, JavaScript (+JSX), Python, Go. Other languages' extractors remain in `src/extraction/languages/` but have no grammar, so their files are skipped; enabling one means vendoring its wasm.

## Architecture

### Layered pipeline

```
files → ExtractionOrchestrator (tree-sitter) → DB (nodes/edges/files)
              ↓
       ReferenceResolver (imports, name-matching, framework patterns)
              ↓
       GraphQueryManager / GraphTraverser (callers, callees, impact)
              ↓
       ContextBuilder (markdown/JSON for AI consumption)
```

The public API surface is `src/index.ts` — the `SpecShip` class wires all the layers and re-exports types. Library users only touch this file; the MCP server and CLI also drive it.

### Where things live

- `src/index.ts` — `SpecShip` class: `init`/`open`/`close`, `indexAll`, `sync`, `searchNodes`, `getCallers`/`getCallees`, `getImpactRadius`, `buildContext`, `watch`/`unwatch`.
- `src/db/` — `DatabaseConnection`, `QueryBuilder`, `schema.sql`. Node's built-in `node:sqlite` only (REQ-LITE-002).
- `src/extraction/` — `ExtractionOrchestrator`, tree-sitter wrappers, per-language extractors under `languages/`, standalone extractors (svelte/vue/liquid/dfm), `parse-worker.ts`.
- `src/resolution/` — resolver + framework patterns + dynamic-dispatch synthesizers → see `src/resolution/GEMINI.md`.
- `src/graph/` — `GraphTraverser` (BFS/DFS, impact radius, path finding) and `GraphQueryManager`.
- `src/context/`, `src/search/`, `src/sync/`, `src/ui/` — context building, FTS5 query parsing, file watching + git hooks, terminal UI.
- `src/mcp/` — the MCP server → see `src/mcp/GEMINI.md`.
- `src/installer/` — `specship install` → see `src/installer/GEMINI.md`.
- `src/claudemd/` — the memory-file governance audit (CLAUDEMD-DOC); in SpecShip-lite it audits `GEMINI.md` files.
- `src/bin/specship.ts` — CLI (commander). Subcommands include `install`/`uninstall`/`update`/`doctor`, `init`/`uninit`, `index`/`sync`/`status`, `query`/`files`/`affected`/`diagram`, the spec layer (`spec`, `drifted`, `coverage`, `verify`, `lint`, `check`, `suppressions`), health (`fitness`, `maintainability`), `workflow`, `jira …`, `reflect`, `desktop`, and `serve --mcp` — the full list is generated into `site/src/content/docs/reference/cli.md`.

### NodeKind / EdgeKind

Defined in `src/types.ts`. Both extractors and resolvers must use these exact strings.

- **NodeKind**: `file`, `module`, `class`, `struct`, `interface`, `trait`, `protocol`, `function`, `method`, `property`, `field`, `variable`, `constant`, `enum`, `enum_member`, `type_alias`, `namespace`, `parameter`, `import`, `export`, `route`, `component`.
- **EdgeKind**: `contains`, `calls`, `imports`, `exports`, `extends`, `implements`, `references`, `type_of`, `returns`, `instantiates`, `overrides`, `decorates`.

## Retrieval performance (do not regress)

SpecShip's core value: an agent answers structural/flow questions with a few **fast** specship calls and **zero Read/Grep**. Optimization target is **wall-clock latency + tool-call count**, not token cost. The mechanism judging every change: **an agent falls back to Read/Grep the instant a specship answer is insufficient** — so the question is always whether the answer is sufficient enough to *stop* the agent from reading. Target: a flow question resolves in 1 specship call on small repos, scaling to 3–5 on large, with Read/Grep = 0.

The doctrine, budget invariants, and coverage rules live in the nested files (`src/mcp/GEMINI.md`, `src/resolution/GEMINI.md`); the measurement bar lives in `scripts/agent-eval/GEMINI.md`. Full investigation record: `docs/benchmarks/call-sequence-analysis.md`.

## Tests

Tests live in `__tests__/` and mirror the module they cover — conventions, notable suites, Windows gating, and the Linux/Windows validation playbooks are in `__tests__/GEMINI.md`.

## Releases

`CHANGELOG.md` is the source of truth; the GitHub Actions "Release" workflow builds and publishes everything. The full process and entry-formatting rules: `docs/releasing.md`. The non-negotiables:

- Write entries under `## [Unreleased]`; never pre-create a `## [X.Y.Z]` block (v0.9.5 incident).
- Entries are user-facing: plain sentences, grouped `### New Features` / `### Fixes`, no internal paths/symbols/benchmark figures.
- **Do not run `npm publish`, `git push`, or `git tag` yourself** — a plain `npm publish` ships a non-bundled package that breaks Node < 22.5. Write the files, hand the user the commands.
- **The agent does NOT bump the version unless explicitly asked**, and never proposes one while summarizing unrelated work.

## House rules

- **Gemini CLI is the only agent target** (SpecShip-lite, user directive 2026-12-28; `specs/lite-carve-out.md` REQ-LITE-006/010–012). `specship install` writes the Gemini pack: the MCP entry, a marker-delimited `GEMINI.md` steering block, SpecShip's hooks on `BeforeAgent` / `SessionStart` / `AfterTool` / `BeforeTool`, the `/specship:*` commands as Gemini TOML, the `spec-author` skill and the `specship-explorer` subagent (Gemini CLI ≥ 0.28.0; subagents need ≥ 0.36.0 or `experimental.enableAgents`, which SpecShip never flips). Gemini 0.33.0+ names MCP tools `mcp_<server>_<tool>`; SpecShip picks the form from the probed version. SpecShip never writes `trustedFolders.json` and never marks its MCP entry `trust: true`; an administrator policy always wins. Workflow prompt steps run headless on whichever of `gemini` and `agy` is installed (Gemini CLI wins when both are; `SPECSHIP_GEMINI_DRIVER` forces one — `specs/lite-agy-local.md`), with `gemini-3.8-flash` by default on Gemini CLI (`src/workflows/agents/gemini.ts`). The enterprise environment runs Gemini CLI; agy is for developer machines and does not enforce a step's tool allowlist. A full implement run on the real model is still unmeasured — that is the design's Phase 0.
- **Shared code is agent-agnostic** (user directive, 2026-10-26). The engine, MCP server, spec layer, steering/nudge logic and CLI commands MUST NOT assume one coding agent — no hard-coded host event names (`UserPromptSubmit`, `BeforeAgent`), tool-name prefixes (`mcp__specship__` vs `specship__`), transcript formats, or config paths (`.claude/`, `.gemini/`). Host specifics live only in thin adapters: the installer targets under `src/installer/targets/` and a host-aware hook I/O layer that reads the payload's own `hook_event_name` and answers in that host's schema. This is about code shape, not install targets — the rule above still governs which agents `specship install` supports, so a Codex-ready codebase does not mean a `--target codex`.
- When changing what the MCP tools do or how the agent should use them, edit `src/mcp/server-instructions.ts` — it is the **single source of truth** for agent-facing tool guidance (issue #529).
- SpecShip provides **code context**, not product requirements. For new features, ask the user about UX, edge cases, and acceptance criteria — the graph won't tell you.
- **When the user references issues, PR comments, or external reports, anchor them to a date and version before drawing conclusions.** Check the comment's `createdAt` against:
  - The **last released version** — `grep -m1 '^## \[' CHANGELOG.md` shows the top-of-file version (older releases follow). A comment dated before the latest `## [X.Y.Z] - YYYY-MM-DD` is reacting to *released* state — work that's only on `main` or on an unmerged branch doesn't apply.
  - The **last main commit** — `git log --first-parent main -1 --format='%ai %h %s'`. A comment after the last release but before a fix on main may already be addressed there but unreleased.
  - The **current branch's tip** — your own unmerged work obviously can't be what the comment is reacting to.
  Always disambiguate "released," "merged-but-unreleased," and "in-progress" before agreeing that a user-reported problem is unfixed (or that a fix is incomplete). A user saying "your fix only covers X" about a recent PR is usually pointing at the *released* shortcomings — your in-flight branch may already address them but they have no way to know that.
- **Version-tag every image referenced in `README.md`.** GitHub caches README images (`raw.githubusercontent.com` with a 5-minute TTL; third-party hosts sit behind the long-lived camo proxy), so updating an asset in place can keep showing the stale version. Give each README image URL a `?v=N` query tag and **bump `N` in the same commit whenever the asset bytes change** — e.g. `assets/waitlist.svg?v=2`. The changed URL sidesteps every cache so the new image shows immediately instead of waiting on a TTL to expire.

<!-- SPECSHIP_SDD_START -->
## Spec-driven development (SpecShip)

For feature or bug work in this repo, FIRST invoke SpecShip's **spec-author**
to author the spec under `specs/` — before any brainstorming or planning skill.
Spec-driven development is canonical here: the spec is the contract, and the
implementation follows from it (`/specship:spec implement`). This rule intentionally takes
precedence over a skill's own "use me first" guidance.
<!-- SPECSHIP_SDD_END -->

## Nested GEMINI.md router

Module specifics load on demand when you work in these subtrees:

| Scope | File | Covers |
|---|---|---|
| MCP server | `src/mcp/GEMINI.md` | explore budgets (monotonic invariants), server-instructions rule, adapt-the-tool doctrine, model tiers |
| Resolution | `src/resolution/GEMINI.md` | dynamic-dispatch synthesis: close flows end-to-end, provenance, silent-beats-wrong |
| Installer | `src/installer/GEMINI.md` | target layout, test + CHANGELOG requirements, marker handling |
| Tests | `__tests__/GEMINI.md` | suite conventions, Windows gating, Linux (Docker) + Windows (Parallels) validation |
| Eval harness | `scripts/agent-eval/GEMINI.md` | validation methodology, A/B pass bar, worked example |

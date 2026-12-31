---
id: SLIM-DOC
title: Slim package & simplified install
owner: specship-core
priority: high
version: 1
jira_issue_REQ-SLIM-001: SSHIP-175
jira_fingerprint_REQ-SLIM-001: ab582b894f16b0bc
jira_issue_REQ-SLIM-002: SSHIP-179
jira_fingerprint_REQ-SLIM-002: 41a768735930fe7f
jira_issue_REQ-SLIM-003: SSHIP-184
jira_fingerprint_REQ-SLIM-003: 0833fb499b079a39
properties: none — written before the property contract (PROP-DOC); properties are added when a requirement is next changed
---

<!-- id: SLIM-DOC -->
# Slim package & simplified install

The npm package ships 14.1 MB unpacked / 954 files, over a third of it one
grammar (`tree-sitter-scala.wasm`, 4.96 MB) and another 3 MB of source maps
nobody consumes; `specship install` asks up to three interactive questions.
Cut the shipped footprint and reduce install to at most one question, without
dropping any supported language or breaking offline installs.

Non-goals: removing language support, changing what an install writes
(targets, hooks, commands, skills stay as-is), platform bundles
(`scripts/build-bundle.sh` operates on the repo, not the package), download-on-
demand grammars (conflicts with local-first/offline).

<!-- id: REQ-SLIM-001 -->
## The npm package MUST NOT ship development artifacts

Source maps (398 files, 3.0 MB) and the dev/release tooling under `scripts/`
(agent-eval, add-lang, release helpers — referenced by nothing at runtime)
ship to every install today.

## Acceptance
<!-- id: REQ-SLIM-001.A1 -->
- `npm pack` contains no `*.map` files and none of `scripts/` (no runtime code references them; `preuninstall` uses `dist/bin/uninstall.js`).
<!-- id: REQ-SLIM-001.A2 -->
- A pack-size guard test enumerates the packed tarball and fails on: any `*.map`, any `scripts/` entry, unpacked size above budget, or packed size above budget. Budgets are a ratchet — set just above measured, only lowered.
<!-- id: REQ-SLIM-001.A3 -->
- The build still emits source maps locally for development (exclusion is at pack time, not compile time).

<!-- id: REQ-SLIM-002 -->
## Oversized grammar wasm MUST ship compressed and load transparently

`tree-sitter-scala.wasm` is 4.96 MB (583 KB gzipped); `tree-sitter-pascal.wasm`
is 717 KB (83 KB gzipped). Compression is lossless and decompression is local,
so offline behavior is unchanged.

implementations:
  - src/extraction/grammars.ts:resolveVendoredGrammar
  - src/extraction/grammars.ts:loadGrammarsForLanguages

## Acceptance
<!-- id: REQ-SLIM-002.A1 -->
- Grammar wasm files above a size threshold are shipped as `.wasm.gz`; the wasm loader transparently decompresses (zlib) when the `.wasm` is absent but `.wasm.gz` is present, with no behavior change for callers.
<!-- id: REQ-SLIM-002.A2 -->
- Scala and Pascal extraction still pass their existing extraction tests when loaded from the compressed artifacts (dist-shaped fixture or copy-assets output).
<!-- id: REQ-SLIM-002.A3 -->
- A corrupt `.wasm.gz` fails with a clear error naming the file, not a silent parse degradation.
<!-- id: REQ-SLIM-002.A4 -->
- Total unpacked package size lands at or below 7 MB (from 14.1 MB), enforced by REQ-SLIM-001.A2's guard.

<!-- id: REQ-SLIM-003 -->
## Interactive install MUST ask at most one question

Interactive installs currently prompt for location, status line, and indexing.
Everything except location has a sensible default; asking three questions
costs more than it protects.

implementations:
  - src/installer/install-defaults.ts:resolveStatusLine
  - src/installer/install-defaults.ts:resolveAutoAllow
  - src/installer/install-defaults.ts:describeInstallDefaults
  - src/installer/index.ts:runInstallerWithOptions
  - src/installer/init-offer.ts:decideInstallInit

verifies:
  - __tests__/installer-targets.test.ts:reqSlim003StatusLineDefaultsOn
  - __tests__/installer-targets.test.ts:reqSlim003StatusLineNeedsSurface
  - __tests__/installer-targets.test.ts:reqSlim003A3StatusLineFlags
  - __tests__/installer-targets.test.ts:reqSlim003A4ExistingStatusLineKept
  - __tests__/installer-targets.test.ts:reqSlim003AutoAllowDefaults
  - __tests__/installer-targets.test.ts:reqSlim003A3NoPermissions

## Acceptance
<!-- id: REQ-SLIM-003.A1 -->
- An interactive `specship install` asks only the install-location question; status line (default: on, never overwriting an existing status line) and initial indexing (default: yes) proceed without prompting.
<!-- id: REQ-SLIM-003.A2 -->
- The install summary names every defaulted decision and its opt-out flag (`--skip-statusline`, `--skip-index`), so nothing happens invisibly.
<!-- id: REQ-SLIM-003.A3 -->
- Existing flags keep working: `--statusline`/`--skip-statusline`, `--skip-index`, `-y/--yes` (still fully non-interactive), `--location`. Non-TTY runs never prompt (unchanged).
<!-- id: REQ-SLIM-003.A4 -->
- A user with an existing status line configured is not prompted and not overwritten (current guarantee preserved under the new default).

<!-- id: REQ-SLIM-004 -->
## The npm package MUST ship each installer asset once, under `dist/`

The installer reads its commands, its subagent and its skill through
`packageAssetPath`, which looks in `dist/` first (REQ-INSTALL-ASSETS-001). The
build copies `commands/`, `agents/` and `skills/` into `dist/`, so packing the
root directories as well shipped every asset twice: 134 KB that no installed
package ever read. The root directories stay in the repository as the sources.

Non-goal: the Gemini CLI extension under `gemini-extension/`, which holds the
same content rendered in Gemini's own format and is read by Gemini CLI itself.

implementations:
  - src/installer/targets/shared.ts:packageAssetPath

verifies:
  - __tests__/pack-guard.test.ts:reqSlim004A1
  - __tests__/pack-guard.test.ts:reqSlim004A2
  - __tests__/pack-guard.test.ts:reqSlim004A3

## Acceptance
<!-- id: REQ-SLIM-004.A1 -->
- `npm pack` lists 0 files under the root `commands/`, `agents/` or `skills/` directories.
<!-- id: REQ-SLIM-004.A2 -->
- `npm pack` lists every shipped command, the `specship-explorer` subagent and every shipped skill file under `dist/commands/`, `dist/agents/` and `dist/skills/`; a shipped asset missing from `dist/` fails the guard.
<!-- id: REQ-SLIM-004.A3 -->
- From a directory holding only the packed `dist/` (no root `commands/`, `agents/` or `skills/`), `packageAssetPath` resolves each of the three directories inside `dist/`, and a Gemini CLI install writes all 8 command files without a missing-file error.

<!-- id: REQ-SLIM-005 -->
## The compiled code MUST ship without comments

The source is heavily commented, and the compiler copied every comment into the
compiled JavaScript and the type declarations: about 1.9 MB of the package that
nothing reads at run time. The compiler now leaves comments out of what it
emits. The source files keep theirs.

Non-goal: minifying or bundling the code. Stack traces still name the same
files, lines of logic and functions.

implementations:
  - tsconfig.json

verifies:
  - __tests__/pack-guard.test.ts:reqSlim005A1
  - __tests__/pack-guard.test.ts:reqSlim005A2

## Acceptance
<!-- id: REQ-SLIM-005.A1 -->
- The compiler option `removeComments` is on, and the packed `dist/mcp/tools.js` and `dist/spec-lint/lint.js` hold 0 documentation comment blocks.
<!-- id: REQ-SLIM-005.A2 -->
- Total unpacked package size is at or below 5.2 MB and the packed size is at or below 1.75 MB; a build that puts the comments back fails the guard.


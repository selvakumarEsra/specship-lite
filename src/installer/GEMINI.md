# Installer module

<!-- Inherits all rules from the root GEMINI.md. This file adds
     installer-specific guidance for src/installer/. -->

## What this module is

Entry point for `specship install`. SpecShip-lite has exactly one target,
Gemini CLI (`specs/lite-carve-out.md`, REQ-LITE-006 / REQ-LITE-012).
`targets/registry.ts` lists `geminiTarget` alone; the `AgentTarget` interface
in `targets/types.ts` is kept so the contract suite still iterates
`allTargets()`.

## Non-negotiable invariants

- **Gemini CLI only.** `resolveInstallTargets` maps absent / `auto` / `all` /
  `gemini` to Gemini and `none` to nothing; every other id — `claude`
  included — throws a message naming `gemini` (REQ-LITE-006.A2). Do not add
  another target without an explicit ask.
- **What the Gemini target writes** (`targets/gemini.ts`):
  1. the `mcpServers.specship` entry in `.gemini/settings.json` (no `type` —
     Gemini infers stdio from `command`; never `trust: true`);
  2. the GEMINI.md steering blocks — the retrieval-preference block and the
     default-on SDD rule (`getSddRuleBlock`), both marker-delimited;
  3. the settings `hooks` block: `BeforeAgent` / `SessionStart` / `AfterTool`
     plus `BeforeTool` matchers for the search interceptor
     (`SPECSHIP_GEMINI_STRICT=1` denies built-in search tools only, never
     `run_shell_command`);
  4. the `/specship:*` commands as TOML under `<commands dir>/specship/`,
     rendered by `gemini-commands.ts` from `commands/specship/*.md` and the
     tier lists in `targets/pack.ts`;
  5. the `spec-author` skill and the `specship-explorer` subagent, gated on
     `probeGeminiVersion()` ≥ 0.28.0 (`SPECSHIP_GEMINI_VERSION` overrides the
     probe; tests pin it) — an older or unknown version is skipped with a
     note and the install still exits 0;
  6. unless `--no-trust` (trust is the default, decided 2026-12-28),
     `~/.gemini/policies/specship.toml` auto-allowing the read-only and yolo
     tools and denying covered shell commands; `--no-trust` and uninstall
     remove it only when it carries our header.
- **The pack is Gemini-shaped.** `targets/pack.ts` is the single list of
  shipped commands, skills and agents. The command renderer rewrites the
  markdown sources (`$ARGUMENTS`, `mcp__specship__*`, built-in tool names)
  and EXCLUDES a command that still names a Claude-only construct — a
  `mcp__` prefix, a `~/.claude` / `.claude/` path, a `designer_*` tool, a
  subagent dispatch, an injection trigger. Never ship a command broken.
- **No status line, no permissions list, no Claude plugin.** Those surfaces
  were removed with the Claude target (REQ-LITE-012.A1). The only read-only
  auto-allow is the `--trust` policy (default on, `--no-trust` to skip).
- **Agent record.** `agent-record.ts` keeps
  `~/.specship/installed-agents.json` (agent + scope + choices `sdd` /
  `withJira` / `trust`); `install --replay-recorded` reinstalls each entry
  and exits 3 when nothing is recorded. A pre-lite `claude` entry is an
  unknown agent and is skipped.
- **Uninstall cleanup.** `removeGeminiContextFilesEntry` stays so an
  uninstall still strips a `CLAUDE.md` entry an older (pre-lite) install
  added to Gemini's `context.fileName`; new installs add none.
- The Gemini extension (`gemini-extension/`) is generated from a real
  install by `scripts/build-gemini-extension.mjs`; never hand-edit it.
- Any installer change needs matching coverage in
  `__tests__/installer-targets.test.ts` and a CHANGELOG entry — installer
  regressions break every new install silently.
- `instructions-template.ts` holds three marker pairs. The legacy
  `<!-- SPECSHIP_START -->` / `<!-- SPECSHIP_END -->` pair is strip-only. The
  SDD pair wraps `getSddRuleBlock`, and the Gemini retrieval pair wraps
  `getGeminiRetrievalBlock` — an ordering rule only, never a copy of the tool
  playbook in `src/mcp/server-instructions.ts`.

## Where things live

- `targets/gemini.ts` — settings file `~/.gemini/settings.json` (global) /
  `./.gemini/settings.json` (local), plus the surfaces above.
- `targets/gemini-commands.ts` — markdown → TOML command renderer.
- `targets/pack.ts` — shipped commands / skills / agents.
- `targets/shared.ts` — JSON helpers (`getMcpServerConfig`, `readJsonFile` /
  `writeJsonFile`, `jsonDeepEqual`, marked-section helpers, write journal).
- `install-defaults.ts` — the closing summary (only the index decision is
  defaulted now).
- `integration-setup.ts` — the post-install `specship jira configure` offer.

## How to verify work is done

- `npx vitest run __tests__/installer-targets.test.ts __tests__/installer.test.ts __tests__/agent-agnostic-sweep.test.ts __tests__/plugin-extension-parity.test.ts`
  — the contract suite (idempotency, sibling MCP-server preservation,
  uninstall reverses install) iterates `allTargets()`; the sweep holds the
  REQ-LITE-006 tests; the parity suite needs `npm run build` first and holds
  the REQ-LITE-012 checks on `gemini-extension/`.

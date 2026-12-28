---
title: Gemini CLI
description: Wiring SpecShip into Google's Gemini CLI — install it for you or print the snippet, global or per project, what Gemini sessions get, and running build steps on Gemini CLI or agy.
---

SpecShip supports two coding agents: **Claude Code** and **Gemini CLI**. A
plain `specship install` wires the agent it runs under — Gemini CLI when you
run it from a Gemini CLI shell (`GEMINI_CLI=1`), Claude Code otherwise. Pass
`--target` to choose explicitly.

What Gemini CLI gets is the SpecShip **MCP server** — the same server Claude
Code launches, with the same code-graph and spec tools — plus a `GEMINI.md`
steering block, hooks, and the `/specship:*` commands. With Gemini CLI
0.28.0 or newer it also gets the `spec-author` and `design-md` skills and the
`specship-explorer` subagent (Gemini subagents are experimental: set
`experimental.enableAgents` to use it); an older or undetected Gemini CLI gets
a note naming what was skipped. The status line has no Gemini equivalent and
is not installed. See
[the full comparison](#what-gemini-cli-gets--and-doesnt).

## Install

Let SpecShip write the entry for you:

```bash
specship install --target gemini            # Gemini CLI only
specship install --target claude,gemini     # both agents in one go
```

The installer asks where to put it — or pass `--location`:

| Location | File | Scope |
|---|---|---|
| `global` | `~/.gemini/settings.json` | Every project you open in Gemini CLI |
| `local` | `.gemini/settings.json` in the current directory | This project only |

The installer adds a single `mcpServers.specship` entry. Any other MCP servers
and settings already in that file are left untouched, re-running the install
changes nothing, and an optional integration you enabled earlier
(`--with-jira`, `--with-designer`) stays enabled. When it finishes, the
install prints a note for anything it skipped or that needs a step from you.
That covers the status line, which is Claude Code only. It also covers the
skills and the subagent on a Gemini CLI older than 0.28.0, and the
`experimental.enableAgents` setting the subagent needs (SpecShip never turns
it on for you).

The install also adds `CLAUDE.md` to Gemini CLI's `context.fileName` list, so
Gemini reads your existing `CLAUDE.md` in place alongside `GEMINI.md`. The file
is never copied or rewritten.

The install also writes `~/.gemini/policies/specship.toml`, a policy that
auto-approves SpecShip's read-only and yolo tools and denies the shell
commands a SpecShip tool covers (`git log`, `mvn test`, `java -version`, …),
telling the model which tool to call instead. Other shell commands still
prompt, and an administrator policy still wins. Pass `--no-trust` to skip the
policy, or to remove the one an earlier install wrote.

### Or install the Gemini CLI extension

The npm package ships a Gemini CLI extension in its `gemini-extension/`
folder. It provides the MCP server, the `/specship:*` commands and the
steering context:

```bash
gemini extensions install <path-to-package>/gemini-extension
gemini extensions link <path-to-package>/gemini-extension   # follow a local checkout
```

The tools answer from the project's SpecShip index. A `local` install
initializes and indexes the current project for you (skip with
`--skip-index`); after a `global` install, run `specship init` in each
project you open. See [Indexing a project](/guides/indexing/).

## Or paste the snippet yourself

To wire it by hand, print the snippet. Printing writes nothing to disk:

```bash
specship install --print-config --target gemini --location global
```

```json
{
  "mcpServers": {
    "specship": {
      "command": "specship",
      "args": ["serve", "--mcp"],
      "env": {
        "SPECSHIP_HOST": "gemini"
      }
    }
  }
}
```

Merge it into the `mcpServers` block of the settings file for the location you
want. Keep the `SPECSHIP_HOST` line — it is how the server knows it was
launched by Gemini CLI, which turns on
[model detection](#model-aware-output) for Gemini sessions.

## Model-aware output

Because Gemini CLI has no status line to report the model, the server
reads the session's model from Gemini CLI's own configuration — the
`GEMINI_MODEL` environment variable, or `model` in the project's
`.gemini/settings.json`, falling back to `~/.gemini/settings.json`. A Flash
session then gets the compact, one-call-friendly output a lightweight model
needs; Gemini Pro gets full output. Set `SPECSHIP_MODEL` to force a tier. See
[Low-end models](/claude-code/low-end-models/).

## What Gemini CLI gets — and doesn't

<!-- capability-matrix:start -->
| Surface | Gemini CLI |
|---|---|
| SpecShip MCP tools (explore, search, specs, links, …) | ✓ |
| Opt-in JIRA tools | ✓ with `--with-jira` |
| Model-tier adaptation | ✓ Gemini 3.8 Flash runs at the `standard` tier |
| Steering block (retrieval preference + spec-first rule) | ✓ `GEMINI.md` |
| Hooks: per-prompt reminder, session cheat-sheet, sync after edits, search pointer | ✓ (project hooks run only in trusted folders) |
| `/specship:*` slash commands | ✓ rendered as Gemini TOML commands |
| Workflow prompt steps (`specship workflow run`, `/specship:spec implement`) | ✓ on `gemini-3.8-flash` by default — a full implement run on the real model has not been measured yet |
| Auto-approved SpecShip tools | ✓ read-only and yolo tools, on by default (`--no-trust` to opt out); an administrator policy still wins |
| `spec-author` skill | ✓ with Gemini CLI 0.28.0 or newer; skipped with a note otherwise |
| `specship-explorer` subagent | ✓ with Gemini CLI 0.28.0 or newer — Gemini subagents are experimental and off until you set `experimental.enableAgents` |
<!-- capability-matrix:end -->

SpecShip-lite installs for Gemini CLI only. Upstream SpecShip's retrieval benchmarks (one-call answers, no file reads) were measured on Claude Code. A first Gemini CLI comparison (one question, two runs per arm) is in `docs/benchmarks/call-sequence-analysis.md`; it shows fewer file reads with SpecShip but does not yet meet that bar.

## Workflows on Gemini CLI

`specship workflow run` (and `/specship:spec implement`) runs each prompt step
on Gemini CLI's headless mode — the only workflow agent in SpecShip-lite. A run
keeps its agent through approvals and resumes. Gemini needs to be signed in
with an account that can make API calls (for example a `GEMINI_API_KEY`).

Every step runs on `gemini-3.8-flash` unless it names a Gemini model itself.
Change the default, or map the tier names some steps use (`haiku`, `sonnet`,
`opus`), in `specship.config.json`:

```json
{
  "workflow": {
    "agents": {
      "gemini": { "model": "gemini-3.8-flash", "models": { "opus": "<pro model>" } }
    }
  }
}
```

A step Gemini can't run faithfully — a tool with no Gemini equivalent, or a
tool deny-list — fails with the reason rather than running without it. An
administrator policy that requires confirmation for shell commands makes
those steps fail in headless mode; it is never bypassed.

### The build workflow

`specship build` runs the `specship-build` workflow in its own git worktree:

1. **Tests first.** The model writes the failing tests. If they cannot compile
   without the code, it may add only a signature stub that throws "not
   implemented" — never logic.
2. **Fail first.** The worktree is indexed once, then the tests must fail.
   Tests that do not compile count (`FAIL_FIRST=does-not-compile`); a run that
   found no tests (`no-tests`) or no recognised test stack (`unknown`) stops
   the build.
3. **Implement**, then the **static gate** (the index is synced, then
   `specship ready` and lint) and the **test gate**, each with one fix attempt.
4. **Review**, the report, and your final approval.
5. **Ship.** The worktree's index is removed, the work is committed, and a
   pull request is raised on Bitbucket. Without Bitbucket the build ships
   locally: committed on its branch, with the push command printed.

### Gemini CLI or agy

Steps run on whichever of Gemini CLI (`gemini`) and `agy` is installed, so
SpecShip-lite works the same on either. When both are on `PATH`, Gemini CLI
wins, because it is what the enterprise environment runs. To choose
explicitly, set `SPECSHIP_GEMINI_DRIVER=gemini` or `agy`; `SPECSHIP_GEMINI_BIN`
and `SPECSHIP_AGY_BIN` point at a binary outside `PATH`.

Under agy, these things differ:

- agy serves its own models (`agy models`), not `gemini-3.8-flash`. A step
  uses agy's default model unless you set `SPECSHIP_AGY_MODEL`.
- Headless agy denies any tool call without an allow rule and ends the step.
  SpecShip passes each step a session-only `--settings` allow list: every
  read-only SpecShip tool, plus the SpecShip writers the step's allowlist
  names (all SpecShip tools when the step names none), plus reading `.git`.
  The prompt also tells the model which SpecShip tools it may call. agy's
  own config file is never changed.
- agy has no flag that hides tools, so the limit on agy's built-in tools
  (shell, file edits) is not enforced; the step logs a warning naming them.
  Use Gemini CLI where that allowlist must hold.
- A step that agy reports as successful but that produced no reply fails,
  naming any denied tool calls, rather than passing silently.
- agy takes the prompt as one command-line argument, so a prompt over
  120,000 bytes (30,000 characters on Windows) is refused with an error
  that points at Gemini CLI.
- Steps run in agy's `auto` mode. Token counts, duration and tool calls are
  recorded the same way, so `specship baseline` reads agy runs too.

`specship install` also registers the SpecShip MCP server with agy when agy is
installed, by running `agy mcp add` with the same command and integrations as
the Gemini CLI entry (without its Gemini-only host marker), so steps on agy can
use the same SpecShip tools. Set `SPECSHIP_AGY_MCP=off` to skip that.
`specship uninstall --target gemini` removes it again with `agy mcp remove`.

agy is meant for local testing; enterprise environments run Gemini CLI.

## Uninstall

Remove just the Gemini wiring, keeping your indexes and the program:

```bash
specship uninstall --target gemini --global   # user-wide install
specship uninstall --target gemini --local    # this project only
```

`--local` and `--global` are short for `--keep-data --location local|global`.

Only the `specship` entry is removed — other servers and settings in the file
survive unchanged. A full `specship uninstall` (without `--keep-data`) removes
SpecShip completely, including any Gemini CLI entry.

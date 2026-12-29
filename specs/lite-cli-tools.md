---
id: CLITOOLS-DOC
title: SpecShip's own CLI commands as MCP tools, so the agent never shells out to `specship`
owner: specship
priority: high
---

<!-- id: CLITOOLS-DOC -->
# SpecShip CLI commands as MCP tools

The coding agent reaches git, builds and services through SpecShip's MCP tools
instead of the shell (SHELL-DOC). SpecShip's own CLI is the exception: the
shipped commands, skills and agents tell the agent to run `specship sync`,
`specship lint`, `specship workflow run`, `specship properties …`,
`specship work`, `specship ready`, `specship start`, `specship check` and
`specship build` in the shell. Each of those is a shell approval for the
developer, and its output is unstructured text.

This document gives every CLI command the agent may run an MCP equivalent,
and leaves the rest to the developer's terminal:

- **Typed tools** for the lifecycle commands the agent uses most
  (REQ-CLITOOLS-001).
- **One allowlisted runner**, `specship_cli_run`, for every other
  permitted command (REQ-CLITOOLS-002).
- **Never exposed:** commands only the developer may run (REQ-CLITOOLS-003).
- **Discovery** through `specship_help` (REQ-CLITOOLS-004).
- **Shell redirect:** a covered `specship …` command in the agent's shell
  is denied and pointed at its tool, as for git and builds (REQ-CLITOOLS-005).
- **Shipped prompts** call the tools (REQ-CLITOOLS-006).

Existing tools already cover `status` (`specship_status`), `spec`
(`specship_spec`), `drifted` (`specship_drifted`), `callers`, `callees`,
`impact`, `files` and `query` (`specship_search`). They are not duplicated.

Non-goals:

- **No new CLI behaviour.** A tool does what its command does; changing a
  command's output belongs to that command's spec.
- **No MCP route for developer-only commands** (REQ-CLITOOLS-003), not even
  behind a confirmation.
- **No tools for other hosts' CLIs.** Only `specship`'s own commands are
  covered here.

Invariants this document keeps:

- G8 and G9 (REQ-GUARD-003): the agent cannot approve, reject, bypass or
  ship, by any route.
- `specship tools add/remove` stays refused for the agent (CMD-DOC).
- No tool starts a shell. Only `cmd.exe` is used, for a `.cmd` launcher
  after its arguments are checked.

Test plan: one named test function per acceptance criterion, in
`__tests__/cli-tools.test.ts`. The tests call each tool through the MCP
server's tool handler on a temporary project, and compare the result with
the CLI's own `--json` output for the same arguments. The guard tests run
the shell hook with real command lines.

<!-- id: REQ-CLITOOLS-001 -->
## The lifecycle commands MUST have typed MCP tools that return what the CLI returns

Each tool takes the command's arguments as typed inputs, plus an optional
`projectPath`. It returns the same content as the CLI command run with
those arguments and `--json`: the parsed JSON, or the text where the
command has no JSON form. It also returns the command's exit code.

| Tool | CLI command | Inputs |
|---|---|---|
| `specship_help` | `help [command]` | `command?` (REQ-CLITOOLS-004) |
| `specship_work` | `work [status \| stage <name> \| report \| reset]` | `action?` (`status` default, `stage`, `report`, `reset`), `stage?`, `run?` |
| `specship_start` | `start <ticket…>` | `ticket` (a Jira key or a description) |
| `specship_sync` | `sync [path]` | `path?` |
| `specship_lint` | `lint [paths…]` | `paths?` |
| `specship_ready` | `ready <specId>` | `specId` |
| `specship_postcheck` | `postcheck <specId>` | `specId` |
| `specship_check` | `check [path]` | `path?` |
| `specship_coverage` | `coverage [spec]` | `spec?` |
| `specship_verify` | `verify` | `report` (a test report file), `format?` |

A command that fails returns its exit code and error text as a tool error,
not as a successful result.

properties: none — each tool forwards typed inputs to one existing command; the parity examples pin each

implementations:
  - src/mcp/cli-tools.ts:CLI_TOOL_DEFINITIONS
  - src/mcp/cli-tools.ts:handleCliTool
  - src/mcp/tools.ts:ToolHandler.execute

verifies:
  - __tests__/cli-tools.test.ts:reqCliTools001A1
  - __tests__/cli-tools.test.ts:reqCliTools001A2
  - __tests__/cli-tools.test.ts:reqCliTools001A3
  - __tests__/cli-tools.test.ts:reqCliTools001A4
  - __tests__/cli-tools.test.ts:reqCliTools001A5
  - __tests__/cli-tools.test.ts:reqCliTools001A6

## Acceptance
<!-- id: REQ-CLITOOLS-001.A1 -->
- For a project with one spec file holding a missing id marker, `specship_lint {}` returns the same findings as `specship lint --json`, and an error exit code.
<!-- id: REQ-CLITOOLS-001.A2 -->
- After a source file changes, `specship_sync {}` returns the counts `specship sync` prints (`Synced 1 changed files`, `Modified: 1`), with no terminal colour codes, and a following `specship_search` finds a symbol added by the change.
<!-- id: REQ-CLITOOLS-001.A3 -->
- `specship_start {ticket: "Add refund limits"}` moves the work state from `idle` to `speccing`, as `specship start "Add refund limits"` does. `specship_work {}` then reports state `speccing` and the ticket text.
<!-- id: REQ-CLITOOLS-001.A4 -->
- `specship_ready {specId: "REQ-NOPE-001"}` for an unknown id returns a tool error with the CLI's message, not an empty success.
<!-- id: REQ-CLITOOLS-001.A5 -->
- `specship_verify {report: "target/surefire-reports/TEST-CalcTest.xml"}` ingests the report as `specship verify` does. A report path outside the project is refused.
<!-- id: REQ-CLITOOLS-001.A6 -->
- `specship_work {action: "reset"}` returns the work state to `idle` as `specship work reset` does. Its record keeps the reset in `history` (owner decision, 2026-12-29: the agent may reset).

<!-- id: REQ-CLITOOLS-002 -->
## Every other permitted command MUST be reachable through one allowlisted runner

`specship_cli_run {command, args?, input?, projectPath?}` runs one CLI
command from an allowlist, with `args` as a list of strings and `input` as
the command's stdin (for `reflect --capture` and `memory capture`). It never
uses a shell. The
command runs with a time limit of 10 minutes, and output beyond 200 KB is cut
with a note.

Allowlist. Subcommands not listed are refused:

| Command | Allowed subcommands or notes |
|---|---|
| `index`, `maintainability`, `fitness`, `affected`, `suppressions`, `diagram`, `domain-gaps`, `pulse`, `unlock`, `cheatsheet`, `starter-prompt`, `ingest`, `doctor` | all arguments |
| `reflect` | all arguments except `apply`, `undo` and `dismiss` (REQ-CLITOOLS-003) |
| `memory` | `capture`, `list` (not `remove`) |
| `properties` | `harvest`, `prompt`, `ledger`, `check` |
| `knowledge` | `stale`, `check`, `proposals`, `apply`, `reject` |
| `plan-scope`, `evidence`, `stack` | all arguments |
| `workflow` | `list`, `runs`, `run`, `run-batch`, `resume`, `cancel`, `merge-queue`, `gc`, `purge` (not `approve` or `reject`) |
| `build` | `<specId>` |
| `shell` | `report` |
| `tools` | `list` (not `add` or `remove`) |
| `services` | `check` |
| `telemetry` | `status`, `preview`, `schemas` |
| `baseline` | all arguments |
| `nexus` | `audit` (not `connect`) |
| `sonar`, `bitbucket` | read actions only (`gate`, `pr`) |
| `jira` | `test` |

`status`, `spec`, `drifted`, `callers`, `callees`, `impact`, `files` and
`query` are not in the runner: an existing MCP tool already covers each
(`specship_status`, `specship_spec`, … `specship_search`), and the runner
names it.

`workflow run`, `workflow resume` and `build` can take longer than an MCP
call should wait. They start in the background and return at once with the
run id and the commands to follow it: `specship_work`, and
`specship_cli_run {command: "workflow", args: ["runs"]}`. `merge-queue` also
starts in the background.

Owner decision (2026-12-29): `work reset`, `knowledge apply/reject` and
`workflow merge-queue/gc/purge` are open to the agent. The developer's gates
stay out of reach (REQ-CLITOOLS-003). `merge-queue` merges only completed
runs' branches into the local branch, re-runs the quality check after each
merge (REQ-THRU-002), and pushes nothing. Shipping stays stage 12, after
approval 2 (G9).

properties: none — a fixed allowlist; each row and the refusal classes are examples

implementations:
  - src/mcp/cli-tools.ts:CLI_RUN_ALLOWLIST
  - src/mcp/cli-tools.ts:decideCliRun
  - src/mcp/cli-tools.ts:runCli
  - src/mcp/cli-tools.ts:handleCliTool

verifies:
  - __tests__/cli-tools.test.ts:reqCliTools002A1
  - __tests__/cli-tools.test.ts:reqCliTools002A2
  - __tests__/cli-tools.test.ts:reqCliTools002A3
  - __tests__/cli-tools.test.ts:reqCliTools002A4
  - __tests__/cli-tools.test.ts:reqCliTools002A5
  - __tests__/cli-tools.test.ts:reqCliTools002A6

## Acceptance
<!-- id: REQ-CLITOOLS-002.A1 -->
- `specship_cli_run {command: "properties", args: ["ledger", "REQ-X-001", "--write"]}` writes the same ledger file as the CLI command.
<!-- id: REQ-CLITOOLS-002.A2 -->
- `specship_cli_run {command: "workflow", args: ["run", "spec-implement", "--input", "SPEC_ID=REQ-X-001"]}` returns within 5 s with a run id. `specship_cli_run {command: "workflow", args: ["runs"]}` then lists that run with its state.
<!-- id: REQ-CLITOOLS-002.A3 -->
- `{command: "workflow", args: ["approve", <id>]}`, `{command: "tools", args: ["add", "x", "--", "make"]}` and `{command: "nexus", args: ["connect"]}` are refused with the reason. Nothing runs, and no state changes.
<!-- id: REQ-CLITOOLS-002.A4 -->
- A command not in the allowlist, such as `{command: "install"}`, is refused, and the message names `specship_help`.
<!-- id: REQ-CLITOOLS-002.A5 -->
- An argument containing `;`, `|`, `&&` or a newline is passed to the command as one literal argument, and no second command runs.
<!-- id: REQ-CLITOOLS-002.A6 -->
- A command still running after the time limit is stopped, and the tool returns a timeout error with the output so far.

<!-- id: REQ-CLITOOLS-003 -->
## Commands only the developer may run MUST NOT be reachable through any MCP tool

These commands have no MCP equivalent, typed or through the runner:

- `approve`, `reject`, `bypass`, `ship`, `workflow approve` and
  `workflow reject`: the developer's gates (G8, G9);
- `tools add` and `tools remove` (CMD-DOC);
- `install`, `uninstall`, `uninit`, `update` and `init`, which change the
  developer's machine;
- `telemetry configure`, `telemetry emit`, `telemetry report`, `connect`,
  `nexus connect`, `jira configure`, `confluence` (publish) and `jenkins`:
  credentials and outward writes (G10, G12);
- `services save`, which writes the guard file `specship.config.json` (G7);
- `reflect apply`, `reflect undo`, `reflect dismiss` and `memory remove`: the
  developer's review of what `/specship:learn` captured (LEARN-DOC);
- internal hooks and the server itself: `guard`, `spec-nudge`,
  `steer-nudge`, `search-intercept`, `telemetry hook`, `serve`.

A refusal names the command, says why it is the developer's, and asks the
developer to run it in their own terminal. It never suggests another route;
it points at `specship_help` for what the agent may run.

properties: none — a fixed refusal list; each class has an example

implementations:
  - src/mcp/cli-tools.ts:CLI_DEVELOPER_ONLY
  - src/mcp/cli-tools.ts:decideCliRun

verifies:
  - __tests__/cli-tools.test.ts:reqCliTools003A1
  - __tests__/cli-tools.test.ts:reqCliTools003A2
  - __tests__/cli-tools.test.ts:reqCliTools003A3

## Acceptance
<!-- id: REQ-CLITOOLS-003.A1 -->
- For each command in the list, `specship_cli_run` refuses it, and so does any typed tool that could carry it. The refusal names the command, why it is the developer's, and "in their own terminal".
<!-- id: REQ-CLITOOLS-003.A2 -->
- `specship_help {}` lists every command in the list as CLI-only, with its reason, and names no tool for it.
<!-- id: REQ-CLITOOLS-003.A3 -->
- The G8 shell refusal of `specship approve` in the agent's shell is unchanged.

<!-- id: REQ-CLITOOLS-004 -->
## `specship_help` MUST tell the agent which tool runs each command and with which inputs

- `specship_help {}` returns, for every CLI command, its one-line
  description and one of:
  - the typed tool that runs it;
  - `specship_cli_run`, with its allowed subcommands;
  - an existing tool that already covers it (e.g. `status` →
    `specship_status`);
  - CLI-only, with the reason (REQ-CLITOOLS-003).
- `specship_help {command: "<name>"}` returns that command's full usage, as
  `specship help <name>` prints it, plus the exact tool call that runs it.
- The mapping is built from the registered CLI commands. A new command
  without an entry fails a test instead of going missing from help.

properties: none — one generated table; the completeness check runs over every registered command

implementations:
  - src/mcp/cli-tools.ts:cliHelp
  - src/mcp/cli-tools.ts:cliRoute

verifies:
  - __tests__/cli-tools.test.ts:reqCliTools004A1
  - __tests__/cli-tools.test.ts:reqCliTools004A2
  - __tests__/cli-tools.test.ts:reqCliTools004A3

## Acceptance
<!-- id: REQ-CLITOOLS-004.A1 -->
- Every top-level command registered on the CLI program appears in `specship_help {}` with exactly one of the four mappings. A test adding a dummy command without a mapping fails.
<!-- id: REQ-CLITOOLS-004.A2 -->
- `specship_help {command: "properties"}` returns the usage text of `specship help properties`. It also returns the call `specship_cli_run {command: "properties", args: [...]}` with the allowed subcommands.
<!-- id: REQ-CLITOOLS-004.A3 -->
- `specship_help {command: "nope"}` returns a tool error listing the closest command names.

<!-- id: REQ-CLITOOLS-005 -->
## A `specship` command with an MCP equivalent MUST be redirected from the agent's shell to its tool

The shell redirect table (SHELL-DOC) gains `specship`:

- **Typed tool or runner:** a `specship <command>` in the agent's shell
  whose command has a typed tool or is allowed by the runner is denied. The
  message names the tool and the inputs for that command line.
- **CLI-only commands:** their current behaviour stays: G8 and G9 denials,
  and the CMD-DOC refusal of `tools add/remove`.
- **Trust policy:** the policy written at install (REQ-GEMINI-009)
  auto-approves the read-only tools (`specship_help`, `specship_lint`,
  `specship_ready`, `specship_postcheck`, `specship_check`,
  `specship_coverage`). The policy approves a whole tool, and
  `specship_work` can reset the work state, so it is not auto-approved;
  nor are `specship_start`, `specship_sync`, `specship_verify` and
  `specship_cli_run`, which change project state. The client asks for those.

properties: none — table rows; each command class has an example

implementations:
  - src/mcp/cli-tools.ts:cliShellRedirect
  - src/guard/guardrails.ts:decideShell
  - src/mcp/readonly-tools.ts:ReadOnlySpecShipTools
  - src/installer/targets/gemini.ts:GeminiCliTarget.install

verifies:
  - __tests__/cli-tools.test.ts:reqCliTools005A1
  - __tests__/cli-tools.test.ts:reqCliTools005A2
  - __tests__/cli-tools.test.ts:reqCliTools005A3
  - __tests__/cli-tools.test.ts:reqCliTools005A4

## Acceptance
<!-- id: REQ-CLITOOLS-005.A1 -->
- In the agent's shell, `specship sync` is denied with a message naming `specship_sync {}`. `specship properties ledger REQ-X-001 --write` is denied with a message naming `specship_cli_run {command: "properties", args: ["ledger", "REQ-X-001", "--write"]}`.
<!-- id: REQ-CLITOOLS-005.A2 -->
- `specship approve` is still denied by G8 with its existing message, and `specship install` is not redirected to any tool.
<!-- id: REQ-CLITOOLS-005.A3 -->
- The same `specship sync` typed by the developer in their own terminal (no agent markers) runs normally.
<!-- id: REQ-CLITOOLS-005.A4 -->
- The installed Gemini trust policy auto-approves `specship_lint` and does not auto-approve `specship_cli_run`.

<!-- id: REQ-CLITOOLS-006 -->
## The shipped commands, skills and agents MUST call the tools, not the shell

Every `specship <command>` the shipped prompts tell the agent to run
(`commands/`, `skills/`, `agents/` and the Gemini extension built from them)
MUST name the MCP tool call instead, where one exists. Instructions telling
the *developer* to run a CLI-only command (e.g. "run `specship approve` in
your terminal") stay as they are.

properties: none — a scan of fixed files

implementations:
  - src/mcp/shell-redirects.ts:shellInstructionsSection

verifies:
  - __tests__/cli-tools.test.ts:reqCliTools006A1
  - __tests__/cli-tools.test.ts:reqCliTools006A2

## Acceptance
<!-- id: REQ-CLITOOLS-006.A1 -->
- A scan of `commands/`, `skills/`, `agents/` and `gemini-extension/` finds no instruction for the agent to run a `specship` command that has an MCP equivalent. The scan covers today's `sync`, `lint`, `workflow run`, `properties …`, `work`, `ready`, `start`, `check` and `build` calls.
<!-- id: REQ-CLITOOLS-006.A2 -->
- The scan still finds the developer-facing `specship approve` and `specship reject` instructions, unchanged.

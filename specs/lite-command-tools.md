---
id: CMD-DOC
title: Shell commands no tool covers are collected, and the developer can declare them as tools
owner: specship
priority: high
---

<!-- id: CMD-DOC -->
# Shell commands no tool covers are collected, and the developer can declare them as tools

SHELL-DOC sends the shell commands SpecShip's tools cover to those tools. A
project still has commands no built-in tool knows: `kubectl get pods`, a
company CLI, `mvn -pl staticdata dependency:tree` with fixed options, a
script in `tools/`. Each one asks the developer for approval every time.

This document closes the loop in four steps:

1. **Collect.** SpecShip's shell hook records each shell command the
   developer approved that no SpecShip tool covers (REQ-CMD-001), and
   `specship shell report` lists them by how often they ran (REQ-CMD-002).
2. **Declare.** The developer turns one into a command tool from their own
   terminal with `specship tools add`, which writes it to the `commands`
   section of `specship.config.json` (REQ-CMD-003, REQ-CMD-004). That file
   is a guard file (G7), and `specship tools add` refuses to run inside an
   agent's shell, so only the developer can declare a command.
3. **Serve.** One MCP tool, `specship_yolo_cmd_run`, runs a declared command
   by name (REQ-CMD-005). Its definition lists the project's declared
   commands and changes while the session runs, with a
   `notifications/tools/list_changed` so Gemini CLI fetches it again
   (REQ-CMD-006).
4. **Trust.** The trust policies allow `specship_yolo_cmd_run`, and the
   shell hook points the model at it when it runs a declared command in the
   shell (REQ-CMD-007).

One tool instead of a tool per command: Gemini CLI's policy wildcards match
only a whole server (`mcp_specship_*`), never a name prefix, so a tool per
command could not be allowed by the user-wide policy file without naming
every project's commands in it (checked against Gemini CLI 0.74.1,
`policy-engine.js` `matchesWildcard`). Gemini CLI 0.74.1 refreshes an MCP
server's tools on `notifications/tools/list_changed`, whether or not the
server declared `listChanged` (`mcp-client.js`).

Non-goals:

- **Nothing becomes a tool automatically.** A command the model once ran
  never turns into a command it may run without a prompt unless the
  developer declares it.
- **No shells.** A declared command cannot be a shell or run a script given
  as an argument (`bash -c`, `cmd /c`, `powershell -Command`), and its
  placeholders take single values, never a command line. Programs that run
  another program given as an argument (`env`, `sudo`, `xargs`, `nohup`) and
  interpreters given inline code (`node -e`, `python -c`) are refused too.
- **No pushing and no approvals.** `git push` (G9) and `specship approve`,
  `reject`, `bypass` (G8) cannot be declared.
- **No policy deny rules for declared commands.** The deny rules of
  REQ-SHELL-002 live in the user-wide policy file; a project's declared
  commands are pointed at by the hook hint instead (REQ-CMD-007).

The two new modules raise the package file budget of REQ-SLIM-001.A2 from
764 to 768.

<!-- id: REQ-CMD-001 -->
## The shell hook MUST record each approved shell command no SpecShip tool covers

When Gemini CLI runs SpecShip's `BeforeTool` hook for `run_shell_command`
(after the developer approved the command), the hook splits the command at
`&&`, `||`, `;` and `|` and records each part that matches no entry of the
redirect table (REQ-SHELL-001), is not `cd`, and is not a declared command
(REQ-CMD-007). Records go to `.specship/shell-commands.json` of the project
the hook runs in: the command, how often it ran, and when it first and last
ran. Values that look like secrets are replaced with `***` before anything
is written: the value after `Bearer ` or `Basic `, `--password`, `--token`, `--secret`
and `--api-key`, `-u user:`, the password in a `scheme://user:password@`
URL, `-p<value>` for the MySQL and MariaDB clients, and any `password=`,
`token=`, `secret=`, `apikey=` or `api_key=`.
A command is cut to 300 characters and the file keeps the 500 most recent
commands. Recording never blocks or changes the command, and fails silently.
`SPECSHIP_NO_SHELL_LOG=1` turns it off.

implementations:
  - src/activation/shell-log.ts:recordShellCommand
  - src/activation/shell-log.ts:redactCommand
  - src/mcp/shell-redirects.ts:redirectFor

properties: none — a log of literal strings; the examples cover splitting, redaction, covered commands and the cap

verifies:
  - __tests__/command-tools.test.ts:reqCmd001A1
  - __tests__/command-tools.test.ts:reqCmd001A2
  - __tests__/command-tools.test.ts:reqCmd001A3

## Acceptance
<!-- id: REQ-CMD-001.A1 -->
- Running the hook with `cd infra && kubectl get pods -n dev && git status` records `kubectl get pods -n dev` once, and neither `cd infra` nor the covered `git status`; a second run makes its count 2.
<!-- id: REQ-CMD-001.A2 -->
- `curl -H "Authorization: Bearer abc123" https://x.example` and `psql --password=hunter2 db` are recorded without `abc123` or `hunter2`.
<!-- id: REQ-CMD-001.A3 -->
- With `SPECSHIP_NO_SHELL_LOG=1`, or outside a SpecShip project, nothing is written, and the hook's output is unchanged; after 600 distinct commands the file holds 500.

<!-- id: REQ-CMD-002 -->
## `specship shell report` MUST list the recorded commands with how to declare them

`specship shell report` prints the recorded commands, most frequent first,
each with its count, the last time it ran, and a suggested `specship tools
add <name> -- <program> <args…>` line. `--json` prints the records as JSON;
`--clear` empties the record. With no records it says how they are
collected.

implementations:
  - src/activation/shell-log.ts:shellReport
  - src/bin/specship.ts:main

properties: none — formatting of a small record; the example runs the CLI

verifies:
  - __tests__/command-tools.test.ts:reqCmd002A1

## Acceptance
<!-- id: REQ-CMD-002.A1 -->
- With `kubectl get pods` recorded three times and `make lint` once, the report lists kubectl first with count 3 and a line `specship tools add kubectl-get-pods -- kubectl get pods`; `--json` parses; after `--clear` the report says nothing is recorded, never failing.

<!-- id: REQ-CMD-003 -->
## The `commands` section of `specship.config.json` MUST declare command tools that can run nothing else

Each key of `commands` is a command name (lowercase letters, digits and
`-`, 1 to 40 characters) and its value an object:

- `run`: the program and its arguments, a non-empty list of strings. An
  argument may hold placeholders `{param}`.
- `description`: optional, shown to the model.
- `params`: optional, per placeholder a `description` and a `pattern` (a
  regular expression the whole value must match). Without a pattern a value
  must match `^[A-Za-z0-9._:/@=+,-]{1,200}$` and not start with `-`.
- `folder`: optional, where it runs, relative to the project root and inside
  it (default the project root).
- `timeoutSeconds`: optional, 5 to 3600 (default 120).

An entry is refused, with a warning naming it, when its name or shape is
invalid, a placeholder has no matching `params` entry and no default
pattern applies, its program is a shell or command interpreter (`sh`,
`bash`, `zsh`, `fish`, `cmd`, `powershell`, `pwsh`, and their `.exe`
forms), it runs another program (`env`, `sudo`, `xargs`, `nohup`), it is an
interpreter given inline code (`-e`, `-c`, `--eval`), it is `git push`, or it starts with `specship approve`, `reject`,
`bypass` or `workflow approve`. The other entries still load. A
`specship.config.json` that is not valid JSON declares no commands.

implementations:
  - src/mcp/command-tools.ts:loadCommandTools
  - src/mcp/command-tools.ts:decideCommandEntry

properties: none — validation of a small fixed shape; the examples cover each refusal

verifies:
  - __tests__/command-tools.test.ts:reqCmd003A1
  - __tests__/command-tools.test.ts:reqCmd003A2

## Acceptance
<!-- id: REQ-CMD-003.A1 -->
- A config declaring `pods` (`["kubectl", "get", "pods", "-n", "{namespace}"]`) and `lint` loads both, with `namespace` as the parameter of `pods`.
<!-- id: REQ-CMD-003.A2 -->
- Entries named `Bad Name`, with `run: []`, `["bash", "-c", "x"]`, `["cmd.exe", "/c", "x"]`, `["git", "push"]`, `["specship", "approve", "X"]`, `folder: "../out"` and `timeoutSeconds: 1` are each refused with a warning naming the entry, while a valid entry beside them still loads; invalid JSON yields no commands and a warning.

<!-- id: REQ-CMD-004 -->
## `specship tools` MUST add, list and remove declared commands, from the developer's terminal only

`specship tools add <name> [--description <text>] [--folder <path>]
[--timeout <seconds>] -- <program> [args…]` adds the entry to
`specship.config.json` of the project, keeping every other key and entry,
and creating the file if needed. It refuses an entry REQ-CMD-003 would
refuse, an existing name without `--force`, and a command a built-in tool
covers (REQ-SHELL-001), naming that tool. `specship tools list` prints the
declared commands and any refused entries. `specship tools remove <name>`
removes one. `add` and `remove` are refused in an agent's shell
(SpecShip guard G8), since declaring a command lets the agent run it
without a prompt.

implementations:
  - src/mcp/command-tools.ts:addCommandTool
  - src/mcp/command-tools.ts:removeCommandTool
  - src/bin/specship.ts:main

properties: none — CLI behaviour over one JSON file; the examples run the CLI

verifies:
  - __tests__/command-tools.test.ts:reqCmd004A1
  - __tests__/command-tools.test.ts:reqCmd004A2

## Acceptance
<!-- id: REQ-CMD-004.A1 -->
- `specship tools add pods -- kubectl get pods -n {namespace}` in a project whose config has a `git` section writes the entry and keeps `git`; `tools list` shows `pods`; `tools remove pods` removes it and keeps `git`.
<!-- id: REQ-CMD-004.A2 -->
- `tools add` is refused for an existing name without `--force`, for `-- mvn test` naming `specship_yolo_mvn_run`, for `-- bash -c x`, and with `GEMINI_CLI=1` set; each leaves the config unchanged and exits non-zero.

<!-- id: REQ-CMD-005 -->
## `specship_yolo_cmd_run` MUST run a declared command, with only its placeholders filled

`specship_yolo_cmd_run {name, params?}` runs the command `name` declared in
the project's `specship.config.json`, read when it is called. Each
placeholder is replaced by the value given in `params`; a missing value, a
value that fails its pattern, an extra parameter, or an unknown name is
refused before anything runs, naming the declared commands. The program
runs without a shell, found on `PATH` or in its folder; on Windows a `.cmd`
or `.bat` runs through `cmd.exe` only when every argument passes the check
of REQ-BUILD-002. It runs in its folder with `SPECSHIP_AGENT_TOOL=1`
(REQ-BUILD-002), within its time limit, keeping the last 1 MB of output.
A non-zero exit, a timeout or a missing program is returned as an error
with the output.

implementations:
  - src/mcp/command-tools.ts:handleCommandRun
  - src/mcp/command-tools.ts:fillCommand

properties: none — substitution into a fixed argument list; the examples cover each refusal and real runs

verifies:
  - __tests__/command-tools.test.ts:reqCmd005A1
  - __tests__/command-tools.test.ts:reqCmd005A2

## Acceptance
<!-- id: REQ-CMD-005.A1 -->
- A declared `echo-ns` (`[node, print-args.js, "-n", "{namespace}"]`) called with `{namespace: "dev"}` returns `["-n","dev"]` from its folder; a declared command that exits 3 is returned as an error with its output.
<!-- id: REQ-CMD-005.A2 -->
- An unknown name, a missing `namespace`, `namespace: "dev; rm -rf /"`, `namespace: "--all"`, and an extra parameter are each refused before anything runs.

<!-- id: REQ-CMD-006 -->
## The tool's definition MUST list the declared commands and change while the session runs

The `specship_yolo_cmd_run` definition the server lists (`tools/list`, in
process and through the proxy) names each declared command in its
description, with its description and parameters, and its `name` argument
is an enum of them. With no declared commands the tool is not listed. When
`specship.config.json` changes the declared commands, the server sends
`notifications/tools/list_changed` within 5 seconds, and the next
`tools/list` holds the new commands. No trim hides the tool (REQ-SHELL-013).

implementations:
  - src/mcp/command-tools.ts:withCommandTools
  - src/mcp/command-tools.ts:watchCommandTools
  - src/mcp/tools.ts:getStaticTools
  - src/mcp/tools.ts:ToolHandler.getTools
  - src/mcp/proxy.ts:runLocalHandshakeProxy
  - src/mcp/session.ts:MCPSession.start

properties: none — a definition rendered from a small config; the examples cover listing and live change

verifies:
  - __tests__/command-tools.test.ts:reqCmd006A1
  - __tests__/command-tools.test.ts:reqCmd006A2

## Acceptance
<!-- id: REQ-CMD-006.A1 -->
- With `pods` and `lint` declared, the listed definition's `name` enum is `["lint", "pods"]` and its description names both and the `namespace` parameter; with none declared it is absent from the list.
<!-- id: REQ-CMD-006.A2 -->
- A watcher on a project's config calls back within 5 seconds after `pods` is added, and never calls back when the file is rewritten with the same commands.

<!-- id: REQ-CMD-007 -->
## The trust policies MUST allow the tool, and the hook MUST point at it

Both trust policies (REQ-GEMINI-009, REQ-GUARD-015) allow
`specship_yolo_cmd_run`; it is not a read-only tool. When the shell hook
sees an approved shell command whose program and fixed arguments match a
declared command, it adds context for the model naming
`specship_yolo_cmd_run` with that command's name and parameters, and does
not record it (REQ-CMD-001).

implementations:
  - src/mcp/readonly-tools.ts:YoloCommandTools
  - src/activation/shell-log.ts:declaredCommandHint

properties: none — fixed lists and one prefix match; the examples check both

verifies:
  - __tests__/command-tools.test.ts:reqCmd007A1

## Acceptance
<!-- id: REQ-CMD-007.A1 -->
- Both policies allow `specship_yolo_cmd_run` and it is not in `ReadOnlySpecShipTools`; with `pods` declared, the hook for `kubectl get pods -n dev` returns context naming `specship_yolo_cmd_run` and `pods`, records nothing, and for `kubectl get svc` returns no hint.

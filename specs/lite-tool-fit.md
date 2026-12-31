---
id: TOOLFIT-DOC
title: Tools that fit a small model — forgiving inputs, results that fit, no shell
owner: specship-lite
priority: high
version: 1
depth: full
---

<!-- id: TOOLFIT-DOC -->
# Tools that fit a small model

On 2026-12-31 twelve real `/specship:start` sessions ran on `gemini-3.8-flash`.
The model made 289 tool calls. 60 came back marked as failed, 20 were
`read_file` calls paging through one of SpecShip's own results 50 to 100 lines
at a time, and 3 were shell commands. In every session that reached for the
shell, the call before it was a SpecShip tool that had just failed.

The causes, each measured in those sessions or read from Gemini CLI 0.74.1:

- **Argument names.** `specship_explore` got `terms` 9 times and wants
  `query`. `specship_read` got `paths` 7 times and wants `files`.
  `specship_cli_run` got `options`, a command with a space in it, and no
  command at all.
- **Path form.** `specship_start` was refused 10 times because the model sent
  `/var/…` and the server held `/private/var/…`: the same folder.
- **Findings marked as failure.** `specship_lint` returned its report 25 times
  as a failed call, because the report held findings.
- **Results too large.** Gemini CLI saves an MCP result of one text part
  longer than 40,000 characters to a file and shows the model its first 8,000
  and last 32,000 characters. Its `read_file` description tells Gemini 3
  models to read "surgical" line ranges, so the model pages through that
  file. `specship_read` allowed 400 KB in one part.
- **Shell commands with no redirect.** `ls` and `npx specship …` had no
  deny rule naming a tool.
- **A policy that goes stale.** The deny rules are written by
  `specship install`. Upgrading the package does not rewrite them.
- **Tools that are not listed.** In a project of fewer than 500 files, the
  tool list kept the code-graph core and the god tools and dropped 12 others:
  `specship_read`, `specship_edit`, `specship_steps`, `specship_lint`,
  `specship_start`, `specship_ready`, `specship_postcheck`,
  `specship_cli_run`, `specship_help`, `specship_work`, `specship_sync` and
  `specship_files`. The commands tell the model to call them, and the deny
  messages name them. A model that is not shown a tool uses the shell.

Non-goals:

- **No fewer tools.** No tool is hidden here; REQ-TOOLFIT-007 restores tools that were hidden by mistake.
- **No change to Gemini CLI's own tools.** `read_file` keeps its behaviour;
  SpecShip's results are shaped so the model has no reason to page.
- **No new approvals or auto-approvals.**

Test plan: one named test per acceptance criterion in
`__tests__/tool-fit.test.ts`, calling the tools through their handlers in a
temporary project.

<!-- id: REQ-TOOLFIT-001 -->
## A tool MUST accept the argument names a model sends for the same input

## Intent
- actor: the model calling a SpecShip tool
- trigger: a call whose input is right and whose argument name is not the one in the schema
- outcome: the call runs as if the schema's name had been used, so the model does not retry or go to the shell
- out of scope: inputs of the wrong type; arguments the tool has no input for

## Rules
- R1: Before a tool runs, each argument name in the alias table is replaced by the schema's name, unless the schema's name is already present. The table holds: for `specship_explore` and `specship_search`, `terms`, `term`, `symbols`, `names`, `question` and `q` become `query`; for `specship_read`, `paths`, `path`, `file` and `file_path` become `files`; for `specship_lint`, `path`, `files`, `file` and `spec` become `paths`; for `specship_ready` and `specship_postcheck`, `spec_id`, `spec`, `id`, `requirement` and `req` become `specId`; for `specship_spec`, `specId` and `id` become `spec_id`; for `specship_cli_run`, `options`, `arguments`, `argv`, `subcommandArgs`, `subcommand_args`, `subArgs`, `params` and `parameters` become `args`; for every tool, `project_path` becomes `projectPath`.
- R2: A list given where `query` takes text is joined with 1 space. A string given where `files`, `paths` or `args` takes a list becomes a list of 1 entry.
- R3: `specship_cli_run` splits a `command` that holds spaces into the command and leading arguments, drops a leading `specship`, and takes the command from the first of `args` when `command` is absent.
- R4: `specship_cli_run` with the command `help` returns what `specship_help` returns for the first argument.
- R6: `specship_edit` takes 1 edit given at the top level as `{path, content}`, and in an edit takes `file`, `file_path`, `filePath` or `filename` for `path`, and `newContent`, `new_content`, `fileContent`, `file_content`, `Content` or `text` for `content`. An edit that gives new text and no text to replace, for a file that does not exist, creates the file with that text; for a file that exists it is refused.
- R5: A call that is still refused after R1 to R4 and R6 returns `isError: true` and a message that names the tool and shows 1 example call.

## Data
- arguments: object; 0..20 keys; the tool call's input as the model sent it
- toolName: string; 10..64 characters; a served SpecShip tool, `specship_x` at the shortest

## Examples
- E1 (R1, R2): given `specship_explore` called with `{terms: ["loyalty", "points"]}`; when it runs; then the query is "loyalty points" and `isError` is absent; with both `query: "a"` and `terms: ["b"]` the query is "a"
- E2 (R1, R2): given `specship_read` called with `{paths: ["a.txt"]}` and again with `{path: "a.txt"}`; when it runs; then both return the 2 lines of `a.txt`
- E3 (R1, R3): given `specship_cli_run` called with `{command: "properties ledger", options: ["REQ-T-001"]}`, with `{args: ["properties", "ledger", "REQ-T-001"]}` and with `{command: "specship properties", args: ["ledger", "REQ-T-001"]}`; when decided; then each runs `properties ledger REQ-T-001`
- E4 (R4): given `specship_cli_run` called with `{command: "help", args: []}`; when it runs; then the result equals the result of `specship_help {}` and `isError` is absent
- E6 (R6): given `specship_edit` called with `{path: "n.txt", fileContent: "x"}` and with `{edits: [{file: "m.txt", newContent: "y"}]}`; when it runs; then `n.txt` holds "x", `m.txt` holds "y", `{edits: [{file: "k.txt", newText: "z"}]}` creates `k.txt` holding "z" and the same call again is refused since `k.txt` exists, and an edit with no path is refused with a message holding `{path: "specs/x.md"`
- E5 (R5): given `specship_cli_run` called with `{}`; when it runs; then `isError` is true and the message holds `specship_cli_run {command: "properties"`; the call is refused. A `toolName` of 10 characters and one of 64 characters with an input of 20 unknown keys are passed through unchanged, and an input of 0 keys is returned as 0 keys

implementations:
  - src/mcp/tool-fit.ts:normalizeToolArgs
  - src/mcp/cli-tools.ts:handleCliTool

verifies:
  - __tests__/tool-fit.test.ts:reqToolfit001A1
  - __tests__/tool-fit.test.ts:reqToolfit001A2
  - __tests__/tool-fit.test.ts:reqToolfit001A3
  - __tests__/tool-fit.test.ts:reqToolfit001A4
  - __tests__/tool-fit.test.ts:reqToolfit001A5

## Properties
<!-- id: REQ-TOOLFIT-001.P1 -->
- For every tool in the alias table and every input, normalising twice gives what normalising once gives, an argument already under the schema's name keeps its value, a list for `query` is joined with 1 space and a string for `files`, `paths` or `args` becomes a list of 1 entry; a `specship_cli_run` command with spaces is split, `help` and a missing command are handled as the rules say, and a `specship_edit` given at the top level becomes 1 edit.
  kind: idempotence
  target: src/mcp/tool-fit.ts:normalizeToolArgs
  inputs: toolName from the 8 tools in the alias table; arguments as an object of 0..20 keys drawn from the alias names, the schema names and random names, with string or string-list values
  oracle: deepEqual(normalize(normalize(x)), normalize(x)), and for each schema name k present in x, normalize(x)[k] holds x[k]'s text
  covers: A1, A2, A3, A4, A5

## Acceptance
<!-- id: REQ-TOOLFIT-001.A1 -->
- `specship_explore {terms: ["loyalty", "points"]}` normalises to the query "loyalty points"; `{query: "a", terms: ["b"]}` keeps the query "a"; `{project_path: "x"}` becomes `projectPath: "x"` for any tool (rules: R1, R2)
<!-- id: REQ-TOOLFIT-001.A2 -->
- `specship_read` returns the 2 lines of `a.txt` for `{paths: ["a.txt"]}`, for `{path: "a.txt"}` and for `{files: ["a.txt"]}`; an input of 0 keys and an input of 20 unknown keys are returned unchanged for a `toolName` of 10 characters and of 64 characters (rules: R1, R2)
<!-- id: REQ-TOOLFIT-001.A3 -->
- `specship_cli_run` runs `properties ledger REQ-T-001` for each of the 3 call shapes in E3 and for `{command: "properties", subcommandArgs: ["ledger", "REQ-T-001"]}`, and `{command: "help", args: []}` returns the same text as `specship_help {}` with `isError` absent (rules: R3, R4)
<!-- id: REQ-TOOLFIT-001.A4 -->
- `specship_cli_run {}` is refused: it returns `isError: true` and a message holding `specship_cli_run {command: "properties"` (rules: R5)
<!-- id: REQ-TOOLFIT-001.A5 -->
- `specship_edit {path: "n.txt", fileContent: "x"}` writes "x" to `n.txt` and `{edits: [{file: "m.txt", newContent: "y"}]}` writes "y" to `m.txt`; `{edits: [{file: "k.txt", newText: "z"}]}` creates `k.txt` holding "z" and is refused with `isError: true` when `k.txt` exists; an edit with no path is refused with `isError: true` and a message holding `{path: "specs/x.md"` (rules: R6)

<!-- id: REQ-TOOLFIT-002 -->
## A project path MUST be compared by the folder it names, not by how it is written

## Intent
- actor: the model passing `projectPath` to a SpecShip tool
- trigger: a `projectPath` that names the served project through a symbolic link, a short name or a different spelling
- outcome: the call runs in the project; only a folder that is really outside it is refused
- out of scope: opening a second project; paths that do not exist

## Rules
- R1: `projectPath` and the served project are both resolved to their real paths before they are compared.
- R2: A `projectPath` whose real path is the project or a folder under it is accepted, and the call runs in that real folder.
- R3: A `projectPath` whose real path is outside the project is refused with `isError: true` and a message that holds "outside the project".

## Data
- projectPath: string; 1..4096 characters; absolute or relative to the served project

## Examples
- E1 (R1, R2): given a project at `<tmp>/real` and a symbolic link `<tmp>/link` to it; when `specship_work` is called with `projectPath: "<tmp>/link"`; then `isError` is absent; a relative `projectPath` of 1 character, ".", is accepted too
- E2 (R3): given the same project and a second folder `<tmp>/other`; when `specship_work` is called with `projectPath: "<tmp>/other"`; then `isError` is true and the message holds "outside the project"; a path of 4096 characters that does not exist is refused as well

implementations:
  - src/mcp/cli-tools.ts:projectFolder

verifies:
  - __tests__/tool-fit.test.ts:reqToolfit002A1
  - __tests__/tool-fit.test.ts:reqToolfit002A2

properties: none — two fixed folder layouts decide it; the examples pin the link, the relative path and the outside folder

## Acceptance
<!-- id: REQ-TOOLFIT-002.A1 -->
- With a symbolic link to the project, `specship_work {projectPath: "<the link>"}` returns with `isError` absent, and so does `projectPath: "."`, a path of 1 character (rules: R1, R2)
<!-- id: REQ-TOOLFIT-002.A2 -->
- `specship_work` with the `projectPath` of a folder beside the project returns `isError: true` and a message holding "outside the project"; a `projectPath` of 4096 characters that does not exist returns `isError: true` (rules: R3)

<!-- id: REQ-TOOLFIT-003 -->
## A report with findings MUST be a result, and results MUST be compact

## Intent
- actor: the model reading the result of `specship_lint`, `specship_ready`, `specship_postcheck`, `specship_check`, `specship_coverage`, `specship_verify` or `specship_help`
- trigger: a command that ran and printed its report, whatever its exit code
- outcome: the model reads the report in the result itself, in one piece, and is not told the tool failed
- out of scope: what the reports say; the CLI's own output and exit codes

## Rules
- R1: When one of the 6 report tools runs its command and the command prints a JSON report, the result has `isError` absent whatever the exit code, and the result holds the exit code.
- R2: A command that prints no JSON report and exits with a code other than 0 returns `isError: true`.
- R3: A JSON result is written with no indentation.
- R4: `specship_ready` returns the readiness plan as the text `specship ready` prints, with a first line `READY=yes` or `READY=no`.
- R5: `specship_help` with no command returns 1 line per command, and its result is at most 12000 characters.
- R6: `specship_edit` reports a file it created in 1 line with the file's line count, and does not return the file's content.

## Data
- exitCode: integer; 0..255; the command's exit code
- report: string; 0..36000 characters; what the command printed

## Examples
- E1 (R1, R3): given a spec with 1 lint error; when `specship_lint` is called on it; then `isError` is absent, the result holds `"exitCode":1` and holds 0 line breaks followed by 2 spaces; a command that exits with 0 holds `"exitCode":0`
- E2 (R1, R2): given `specship_lint` called on a path that does not exist; when it runs; then `isError` is absent and the report holds `lint_path_not_found`; a command that prints a report of 0 characters and exits with 255 is refused as failed, with `isError: true`
- E3 (R4): given a requirement that is not ready; when `specship_ready` is called; then the first line is `READY=no` and `isError` is absent
- E5 (R6): given `specship_edit` creating `new.txt` with 300 lines; when it runs; then the result is at most 400 characters and holds "created, 300 lines"
- E4 (R5): given the served CLI; when `specship_help {}` is called; then the result is at most 12000 characters, holds the line for `properties`, and each line holds 1 command; a report of 36000 characters from another tool is returned whole

implementations:
  - src/mcp/cli-tools.ts:cliResult
  - src/mcp/cli-tools.ts:cliHelp

verifies:
  - __tests__/tool-fit.test.ts:reqToolfit003A1
  - __tests__/tool-fit.test.ts:reqToolfit003A2
  - __tests__/tool-fit.test.ts:reqToolfit003A3
  - __tests__/tool-fit.test.ts:reqToolfit003A4

properties: none — three fixed report shapes and one list; the examples pin each exit code and the size

## Acceptance
<!-- id: REQ-TOOLFIT-003.A1 -->
- `specship_lint` on a spec with 1 error returns `isError` absent and a result that holds `"exitCode":1` and no indented line; on a clean spec it holds `"exitCode":0`; on a path that does not exist the report holds `lint_path_not_found` with `isError` absent; a report of 0 characters with exit code 255 is refused as failed, with `isError: true` (rules: R1, R2, R3)
<!-- id: REQ-TOOLFIT-003.A2 -->
- `specship_ready` for a requirement that is not ready returns `isError` absent and a first line `READY=no` (rules: R4)
<!-- id: REQ-TOOLFIT-003.A3 -->
- `specship_help {}` returns at most 12000 characters, 1 command per line, including the line for `properties`; a report of 36000 characters is returned whole (rules: R5)
<!-- id: REQ-TOOLFIT-003.A4 -->
- `specship_edit` creating a file of 300 lines returns at most 400 characters holding "created, 300 lines" (rules: R6)

<!-- id: REQ-TOOLFIT-004 -->
## A result MUST fit what the host shows the model in one piece

Gemini CLI 0.74.1 cuts an MCP result of one text part above 40,000 characters,
and caps a result of several parts at 65,536 bytes in all. A result under both
limits reaches the model whole.

## Intent
- actor: the model reading files with `specship_read`, or reading any SpecShip result
- trigger: a result larger than the host passes on whole
- outcome: every result reaches the model complete; a file too large for one result comes back in the fewest calls, each one full, with the exact call that continues it
- out of scope: the host's own tools; raising the host's limits

## Rules
- R1: `specship_read` returns 1 text part per file read, and the parts total at most 57344 bytes.
- R2: A file that does not fit in what is left of that total is returned up to the last whole line that fits, followed by the `specship_read` call that reads on from the next line. When 0 lines fit and the result already holds a file, the file is listed under "not read" with the call that reads it.
- R3: A result of 1 part that is longer than 36000 characters is split at a line break into 2 parts.
- R4: Every other tool's result of 1 part longer than 36000 characters keeps its first 6000 and its last 30000 characters, with 1 line between them that says how many characters were cut.
- R5: A `specship_read` call that reads 0 files returns `isError: true`.

## Data
- files: list of paths; 1..30 entries; each inside the project
- fileSize: integer; 0..20000000 bytes; one file's size

## Examples
- E1 (R1): given 3 files of 10000 bytes each; when read in 1 call; then the result has 3 parts, 1 per file, and totals at most 57344 bytes; a batch of 30 files of 100 bytes each returns 30 parts
- E2 (R2): given 1 file of 120000 bytes in lines of 100 bytes; when read; then the result totals at most 57344 bytes, ends with a call holding `start_line`, and reading on with that call 2 more times returns every line exactly once; a file of 20000000 bytes is cut the same way
- E3 (R2): given a file of 50000 bytes followed by a file of 30000 bytes; when read in 1 call; then the first is whole, and the second is cut with a call that reads on, or listed under "not read" with its call
- E4 (R3): given 1 file of 45000 characters; when read; then the result has 2 parts, each at most 36000 characters, and joining them gives every line once
- E5 (R4): given a command that prints 50000 characters; when its result is shaped; then the result is at most 36200 characters, starts with the first 6000 characters, ends with the last 30000 and holds a line with 14000; a result of exactly 36000 characters is unchanged
- E6 (R5): given 1 path that does not exist; when read; then the call is refused with `isError: true`; a file of 0 bytes is read as 1 part with `isError` absent

implementations:
  - src/mcp/batch-tools.ts:readBatch
  - src/mcp/tool-fit.ts:fitResult

verifies:
  - __tests__/tool-fit.test.ts:reqToolfit004A1
  - __tests__/tool-fit.test.ts:reqToolfit004A2
  - __tests__/tool-fit.test.ts:reqToolfit004A3
  - __tests__/tool-fit.test.ts:reqToolfit004A4

## Properties
<!-- id: REQ-TOOLFIT-004.P1 -->
- For every file, following each continuation call that `specship_read` returns yields every line exactly once and in order; each result has 1 part per file read, totals at most 57344 bytes, holds no single part above 36000 characters when it has 1 file, and a `specship_read` call that reads 0 files returns `isError: true`.
  kind: round-trip
  target: src/mcp/batch-tools.ts:readBatch
  inputs: files as 1 path; fileSize as a file of 0..300 lines, each line 0..2000 characters, generated at random
  oracle: the lines collected over the calls equal the file's lines, and every result's parts total <= 57344 bytes
  covers: A1, A2, A3, A4
<!-- id: REQ-TOOLFIT-004.P2 -->
- For every result of 1 part, the shaped result is at most 36200 characters, keeps the first 6000 and the last 30000 characters of a longer input around a line counting what was cut, and equals the input when the input is at most 36000 characters.
  kind: invariant
  target: src/mcp/tool-fit.ts:fitResult
  inputs: fileSize as the length of a 1-part result, 0..120000 characters, generated at random
  oracle: out.length <= 36200, and out === input when input.length <= 36000, else out.startsWith(input.slice(0, 6000)) && out.endsWith(input.slice(-30000))
  covers: A4

## Acceptance
<!-- id: REQ-TOOLFIT-004.A1 -->
- Reading 3 files of 10000 bytes returns 3 parts totalling at most 57344 bytes; reading 30 files of 100 bytes returns 30 parts; a file of 0 bytes is 1 part with `isError` absent (rules: R1)
<!-- id: REQ-TOOLFIT-004.A2 -->
- Reading 1 file of 120000 bytes returns at most 57344 bytes and a continuation call with `start_line`; following the calls returns each of its 1200 lines exactly once; a file of 50000 bytes followed by one of 30000 bytes returns the first whole and a call for the rest of the second (rules: R2)
<!-- id: REQ-TOOLFIT-004.A3 -->
- Reading 1 file of 45000 characters returns 2 parts of at most 36000 characters each (rules: R3)
<!-- id: REQ-TOOLFIT-004.A4 -->
- A result of 50000 characters is shaped to at most 36200 characters that start with its first 6000, end with its last 30000 and hold a line with 14000; a result of exactly 36000 characters is unchanged; reading 1 path that does not exist is refused with `isError: true` (rules: R4, R5)

<!-- id: REQ-TOOLFIT-005 -->
## Shell commands that read, list or search files MUST be answered with the tool to call

## Intent
- actor: the model about to run a shell command to look at the project
- trigger: a shell command that lists a folder, prints a file or searches text, or that runs `specship` through `npx`
- outcome: the command is denied before the developer is asked, with the tool call that does the same, so the developer is asked only about spec and code decisions
- out of scope: commands that build, test or run code, which SHELL-DOC covers; commands with no SpecShip tool

## Rules
- R1: The redirect table names `specship_files` for `ls`, `dir`, `tree`, `find`, `Get-ChildItem` and `gci`.
- R2: The redirect table names `specship_read` for `cat`, `type`, `head`, `tail`, `more`, `less`, `Get-Content` and `gc`.
- R3: The redirect table names `specship_god_git_raw` for `grep`, `rg`, `findstr`, `Select-String` and `sls`.
- R4: A shell line that starts with `npx`, an optional `--no-install`, `--yes` or `-y`, and then `specship` is decided as the same line starting at `specship`.
- R5: `specship_files` is listed for a small model, since a deny message names it.
- R6: Both instruction variants tell the model that after a tool refuses a call it corrects the call and calls the tool again, and does not use the shell.

## Data
- command: string; 1..8000 characters; the shell line as the model wrote it

## Examples
- E1 (R1, R2, R3): given the Gemini policy rendered from the table; when `ls -la`, `cat src/a.ts`, `Get-Content src\a.ts` and `grep -rn foo src` are matched; then each is denied and the messages name `specship_files`, `specship_read`, `specship_read` and `specship_god_git_raw`; `lsof -i` keeps its own message and `catalog` is not matched
- E2 (R4): given the guard deciding `npx specship properties ledger REQ-T-001 --write`; when decided; then it is denied with a message holding `specship_cli_run {command: "properties", args: ["ledger", "REQ-T-001", "--write"]}`; `npx --no-install specship lint specs` names `specship_lint`; a command of 1 character, `l`, and a command of 8000 characters starting with `echo` are not redirected
- E3 (R5, R6): given the tool list for a small model; when listed; then it holds `specship_files`; both instruction variants hold "call the tool again"

implementations:
  - src/mcp/shell-redirects.ts:SHELL_REDIRECTS
  - src/guard/guardrails.ts:decideShell
  - src/mcp/tools.ts:applyLiteTierTrim

verifies:
  - __tests__/tool-fit.test.ts:reqToolfit005A1
  - __tests__/tool-fit.test.ts:reqToolfit005A2
  - __tests__/tool-fit.test.ts:reqToolfit005A3

properties: none — a routing table; the examples pin each command family, the near-miss names and the npx forms

## Acceptance
<!-- id: REQ-TOOLFIT-005.A1 -->
- The rendered policy denies `ls -la`, `dir`, `cat src/a.ts`, `Get-Content src\a.ts`, `tail -n 5 a.log`, `grep -rn foo src` and `Select-String foo a.ts`, each with a message naming the tool in R1 to R3; `lsof -i` is answered with `specship_god_port_info` and `catalog` matches 0 rules (rules: R1, R2, R3)
<!-- id: REQ-TOOLFIT-005.A2 -->
- The guard denies `npx specship properties ledger REQ-T-001 --write` with a message holding `specship_cli_run {command: "properties", args: ["ledger", "REQ-T-001", "--write"]}`, and `npx --no-install specship lint specs` with a message holding `specship_lint`; `l` and a command of 8000 characters starting with `echo` get no redirect (rules: R4)
<!-- id: REQ-TOOLFIT-005.A3 -->
- The tool list for a small model holds `specship_files`, and both instruction variants hold "call the tool again" (rules: R5, R6)

<!-- id: REQ-TOOLFIT-006 -->
## The installed policy MUST follow the installed version

## Intent
- actor: a developer who upgraded the SpecShip package and did not run `specship install` again
- trigger: the MCP server starting while `~/.gemini/policies/specship.toml` holds rules from an earlier version
- outcome: the policy file holds the current rules, so new tools are allowed and new redirects apply without a reinstall
- out of scope: creating a policy that was never installed; a policy file the developer wrote; the administrator policy

## Rules
- R1: When the server starts and the policy file exists, starts with SpecShip's header line and differs from the current rules, the file is rewritten with the current rules.
- R2: When the file does not exist, nothing is written: `--no-trust` and a host with no policy stay as they are.
- R3: When the file does not start with SpecShip's header line, it is left unchanged.
- R4: A failure to read or write the file never stops the server from starting.

## Data
- none — the input is the policy file's text and the current rules

## Examples
- E1 (R1): given a home folder whose policy file holds the header line and 1 old rule; when the refresh runs; then the file equals the current rules and the result is "updated"; running it again gives "unchanged"
- E2 (R2, R3): given a home folder with no policy file; when the refresh runs; then no file exists and the result is "absent"; given a file with other content, it is unchanged and the result is "kept"
- E3 (R4): given a policy path that is a folder; when the refresh runs; then it returns "failed" and throws nothing

implementations:
  - src/installer/targets/gemini.ts:refreshGeminiPolicy
  - src/mcp/index.ts:MCPServer

verifies:
  - __tests__/tool-fit.test.ts:reqToolfit006A1
  - __tests__/tool-fit.test.ts:reqToolfit006A2

properties: none — four fixed file states; the examples pin each one

## Acceptance
<!-- id: REQ-TOOLFIT-006.A1 -->
- A policy file holding the header line and 1 old rule is rewritten to the current rules with the result "updated", and a second run returns "unchanged" (rules: R1)
<!-- id: REQ-TOOLFIT-006.A2 -->
- With no policy file the result is "absent" and 0 files are written; a file with other content is byte-for-byte unchanged with the result "kept"; a policy path that is a folder gives "failed" and no exception (rules: R2, R3, R4)

<!-- id: REQ-TOOLFIT-007 -->
## The tools the commands name MUST be listed in every project

## Intent
- actor: the model working in a small project, such as a new service or a single microservice
- trigger: the host lists SpecShip's tools after a project of fewer than 500 files is opened
- outcome: every tool that a SpecShip command or a deny message tells the model to call is in the list
- out of scope: the code-graph tools hidden in a small project (`specship_callers`, `specship_callees`, `specship_impact`, `specship_health`); the integration tools that need an opt-in

## Rules
- R1: The tool list of a project of fewer than 500 files holds every CLI tool, the 3 batch tools and `specship_files`.
- R2: The same tools are listed for a small model.
- R3: A project of fewer than 500 files still hides `specship_callers`, `specship_callees`, `specship_impact` and `specship_health`.

## Data
- none — the input is the list of served tools; the project's file count only selects which trim runs

## Examples
- E1 (R1, R3): given a project of 1 file; when the tools are listed; then the list holds `specship_read`, `specship_edit`, `specship_steps`, `specship_lint`, `specship_start`, `specship_ready`, `specship_postcheck`, `specship_cli_run`, `specship_help`, `specship_work`, `specship_sync` and `specship_files`, and does not hold `specship_callers`; a project of 499 files is trimmed by the same rule
- E2 (R2): given the same project and the model `gemini-2.5-flash`; when the tools are listed; then the list holds the same 12 tools

implementations:
  - src/mcp/tools.ts:ALWAYS_LISTED_TOOLS

verifies:
  - __tests__/tool-fit.test.ts:reqToolfit007A1

properties: none — a fixed set of names; the example pins all 12 and the tools that stay hidden

## Acceptance
<!-- id: REQ-TOOLFIT-007.A1 -->
- In a project of 1 file the tool list holds each of the 12 tools named in E1 and omits `specship_callers`, `specship_callees`, `specship_impact` and `specship_health`, with no model set and with the model `gemini-2.5-flash`; the set that is always listed does not depend on the file count, so 499 files give the same result (rules: R1, R2, R3)

<!-- id: REQ-TOOLFIT-008 -->
## Starting a session MUST NOT remove the project's index

On 2026-12-31 the real Gemini CLI reported the session-start hook
`specship sync --quiet --drift-summary` as failed in every run. The hook before
it, `specship cheatsheet`, had initialized the existing index to count open
proposals. Initializing an index that already holds a schema version fails with
"UNIQUE constraint failed: schema_versions.version", and the failure path
deleted the database file. Every Gemini session therefore started by deleting
`.specship/specship.db`: the code graph, the spec links and the recorded
telemetry.

## Intent
- actor: a developer opening a Gemini CLI session in a project SpecShip has indexed
- trigger: the session-start hooks run `specship cheatsheet` and then `specship sync --quiet --drift-summary`
- outcome: the index is the same file after the hooks as before them, and both hooks exit with 0
- out of scope: what the cheat-sheet prints; a project that has no index

## Rules
- R1: `specship cheatsheet` opens the project's index and never initializes it; after it runs, `.specship/specship.db` exists and holds the same indexed files as before.
- R2: Initializing a database at a path where a file already existed never deletes that file, whatever error the initialization meets.
- R3: Initializing a database at a path where no file existed still removes the partial file when the initialization fails, so a retry starts clean.

## Data
- none — the input is the project folder and the database file inside it

## Examples
- E1 (R1): given an indexed project of 1 source file; when `specship cheatsheet` runs with a session-start payload on its input, followed by `specship sync --quiet --drift-summary`; then both exit with 0 and the index still holds 1 file
- E2 (R2): given a file of 9 bytes that is not a database at `x.db`; when a database is initialized at `x.db`; then the call throws and `x.db` still holds its 9 bytes; given an index that already holds a schema version, the call throws and the index file is unchanged
- E3 (R3): given no file at `new.db` in a folder that cannot hold the schema; when initialization fails; then no `new.db` is left

implementations:
  - src/db/index.ts:DatabaseConnection

verifies:
  - __tests__/tool-fit.test.ts:reqToolfit008A1
  - __tests__/tool-fit.test.ts:reqToolfit008A2

properties: none — three fixed file states; the examples pin the indexed project, the foreign file and the existing index

## Acceptance
<!-- id: REQ-TOOLFIT-008.A1 -->
- In an indexed project, `specship cheatsheet` with a session-start payload exits with 0 and `specship sync --quiet --drift-summary` then exits with 0; `.specship/specship.db` exists afterwards and the project status still reports 1 or more indexed files (rules: R1)
<!-- id: REQ-TOOLFIT-008.A2 -->
- Initializing a database over a file of 9 bytes that is not a database throws and leaves the 9 bytes; initializing over an existing index throws and leaves the file byte-for-byte unchanged (rules: R2, R3)

<!-- id: REQ-TOOLFIT-009 -->
## Tool definitions MUST say a thing once, and every tool MUST stay listed

The host sends every tool definition with every request. On 2026-12-31 the 72
listed definitions were 64086 characters, of which 10063 were parameter
descriptions repeated word for word and 5000 were one sentence repeated in 45
descriptions. With the real Gemini CLI and `gemini-3.8-flash`, 10 requests in
plain words ("commit the README change", "run the tests", "which branch am I
on") used the SpecShip tool and 0 used the shell, before and after the text was
shortened; hiding tools was not needed and is not done.

## Intent
- actor: the developer paying for each request, and the model choosing a tool
- trigger: the host lists SpecShip's tools
- outcome: the same tools under the same names, in fewer characters, so a request in plain words still reaches the tool and not the shell
- out of scope: removing, renaming or merging tools; the server instructions

## Rules
- R1: The definitions of the tools listed with no project open total at most 57000 characters.
- R2: The definitions of the git, build and service tools total at most 35000 characters.
- R3: No tool is removed: at least 72 tools are listed with no project open, and every tool a shell redirect names is among them.
- R4: A parameter description of more than 120 characters appears in at most 1 tool.

## Data
- none — the input is the list of served tool definitions

## Examples
- E1 (R1, R2): given the served tools; when their definitions are serialized; then the total is at most 57000 characters and the tools whose names hold `_god_` total at most 35000
- E2 (R3, R4): given the served tools; when counted; then there are at least 72, each tool named by a shell redirect is listed, and no parameter description above 120 characters is used by 2 tools

implementations:
  - src/mcp/tools.ts:getStaticTools

verifies:
  - __tests__/tool-fit.test.ts:reqToolfit009A1

properties: none — fixed totals over a fixed list; the example pins each total

## Acceptance
<!-- id: REQ-TOOLFIT-009.A1 -->
- With no project open, at least 72 tools are listed, their definitions total at most 57000 characters, the `_god_` tools total at most 35000, every tool a shell redirect names is listed, and a parameter description above 120 characters is used by exactly 1 tool (rules: R1, R2, R3, R4)

<!-- id: REQ-TOOLFIT-010 -->
## A standard-tier session MUST receive the compact instructions

The server instructions are sent with every request. `gemini-3.8-flash` is a
standard-tier model and received the full text, 16379 characters, of which
4329 describe the JIRA tools whether or not JIRA is enabled. A Gemini CLI
session started with `-m`, or on the CLI's default model, names no model
anywhere SpecShip can read, and was treated as the largest tier.

## Intent
- actor: the developer paying for each request in a Gemini CLI session
- trigger: the MCP server answers `initialize` for a standard-tier session, or for a Gemini CLI session whose model is not named
- outcome: the session receives the compact rules, the graph tools its tier keeps and the one-call rules, in at most 7000 characters
- out of scope: which tools are listed; the text a full-tier or a lite-tier session receives

## Rules
- R1: A standard-tier session with JIRA not enabled receives the standard text: the compact text plus 1 line for `specship_callers`, `specship_callees` and `specship_impact` and the one-call rules of REQ-TOOLFIT-011.
- R2: The standard text is at most 7000 characters and names no JIRA tool.
- R3: A standard-tier session with JIRA enabled receives the full text, which holds the JIRA guidance.
- R4: A Gemini CLI session in an indexed project whose model is named by no setting, marker or environment variable receives the standard text; with `SPECSHIP_COMPACT=0` it receives the full text.
- R5: A lite-tier session receives the lite text and a full-tier session the full text, as before.

## Data
- tier: one of `lite`, `standard`, `full`; the session's model tier
- integrations: string; 0..200 characters; the comma-separated value of `SPECSHIP_INTEGRATIONS`

## Examples
- E1 (R1, R2, R5): given the tier `standard` and integrations of 0 characters; when the text is chosen; then it is the standard text, at most 7000 characters, holding `specship_impact` and `specship_god_git_smart_commit` and not "jira"; the tier `lite` gives the lite text and `full` the full text
- E2 (R3): given the tier `standard` and integrations "jira"; when the text is chosen; then it is the full text; a tier name outside the 3 values is refused by the type and the unknown value "nano" is treated as `full`; integrations of 200 characters that do not hold "jira" give the standard text
- E3 (R4): given an indexed project, `SPECSHIP_HOST=gemini` and no model named; when the text is resolved; then it is the standard text; with `GEMINI_MODEL=gemini-2.5-pro` it is the full text, and with `SPECSHIP_COMPACT=0` it is the full text

implementations:
  - src/mcp/server-instructions.ts:serverInstructionsFor
  - src/mcp/server-instructions.ts:resolveServerInstructions
  - src/mcp/model-context.ts:sessionModelKnown

verifies:
  - __tests__/tool-fit.test.ts:reqToolfit010A1
  - __tests__/tool-fit.test.ts:reqToolfit010A2

properties: none — a choice among three fixed texts; the examples pin each tier, the JIRA switch and the unnamed model

## Acceptance
<!-- id: REQ-TOOLFIT-010.A1 -->
- For the tier `standard` with integrations of 0 characters the text is the standard text: at most 7000 characters, holding `specship_impact` and `specship_god_git_smart_commit`, with 0 matches for "jira"; with integrations "jira" it is the full text; with 200 characters of other integrations it is the standard text; `lite` gives the lite text, and `full` and the unknown tier "nano", which is refused as a tier, give the full text (rules: R1, R2, R3, R5)
<!-- id: REQ-TOOLFIT-010.A2 -->
- In an indexed project with `SPECSHIP_HOST=gemini` and no model named, the resolved text is the standard text; with `GEMINI_MODEL=gemini-2.5-pro` it is the full text; with `SPECSHIP_COMPACT=0` it is the full text (rules: R4)

<!-- id: REQ-TOOLFIT-011 -->
## One request MUST be answerable with one call

On 2026-12-31 the real Gemini CLI with `gemini-3.8-flash` needed 6 calls to
find where a word is used, 2 to show two named files, 2 to list the files and
15 to commit one file, and each call resends about 32000 tokens.
`specship_explore` answered "No relevant code found" for a word that is in two
files and for two file names; `specship_files` listed only indexed code, so
`README.md` and `package.json` were missing; a commit refused on a protected
branch did not say what to call next.

## Intent
- actor: the model answering an everyday request in plain words
- trigger: a request to find a word, show named files, list the files, or commit
- outcome: the first SpecShip call returns the whole answer, so the request costs 1 call and not 2 to 15
- out of scope: ranking of symbol results; requests that need several steps by nature

## Rules
- R1: When `specship_explore` matches no symbol and the request names files of the project, by path or by a file name only 1 file has, the result holds those files whole, as `specship_read` returns them.
- R2: When `specship_explore` matches no symbol and names no file, the result holds the lines of the project's files that hold a word of the request, ignoring case, as `path:line: text`, at most 60 lines, with the count of all matching lines.
- R3: The text search reads files that git does not ignore, and skips binary files, files above 1048576 bytes and credential files.
- R4: When neither R1 nor R2 finds anything, the result is "No relevant code found".
- R5: `specship_files` lists the indexed files and then the project's other files that git does not ignore, at most 200 of them, under the same path and pattern filter.
- R6: A commit refused since the branch is protected returns `isError: true` and names the call that creates a branch.
- R7: The full and the standard instructions each hold the 4 one-call rules: named files, a word, the file list, and a commit.

## Data
- query: string; 1..2000 characters; the request as the model passed it
- words: list of strings; 0..8 entries; the words of the query of 3 or more characters that are not common words

## Examples
- E1 (R1): given a project with `notes/plan.txt` of 2 lines and `data.json`; when `specship_explore` is called with "notes/plan.txt data.json"; then the result holds both files' lines and `isError` is absent
- E2 (R2, R3): given the word "zebra" on line 3 of `README.md` and line 1 of `notes/plan.txt`, a file of 1048577 bytes holding it and a binary file holding it; when `specship_explore` is called with "where is zebra used"; then the result holds `README.md:3:` and `notes/plan.txt:1:`, reports 2 lines in 2 files, and holds neither of the 2 skipped files; a query of 9 words searches the first 8
- E3 (R2): given 100 lines holding "zebra" in 1 file; when searched; then 60 lines are returned and the result says 100
- E4 (R4): given a query of 1 character, "q", which holds 0 words to search, and a query of 2000 characters of "q"; when `specship_explore` is called; then each returns "No relevant code found" and is refused nothing
- E5 (R5): given a project with 1 indexed file, `README.md` and `package.json`; when `specship_files` is called; then the result holds all 3; with 250 text files it lists 200 and says 50 more
- E6 (R6, R7): given staged changes on `main`; when `specship_god_git_commit` is called; then it is refused with `isError: true` and the message holds `specship_god_git_branch {action: "create"`; both instruction texts hold "ONE `specship_read`"

implementations:
  - src/mcp/project-files.ts:listProjectFiles
  - src/mcp/project-files.ts:searchText
  - src/mcp/project-files.ts:namedFiles

verifies:
  - __tests__/tool-fit.test.ts:reqToolfit011A1
  - __tests__/tool-fit.test.ts:reqToolfit011A2
  - __tests__/tool-fit.test.ts:reqToolfit011A3
  - __tests__/tool-fit.test.ts:reqToolfit011A4

## Properties
<!-- id: REQ-TOOLFIT-011.P1 -->
- For every set of files and every word, the text search returns only lines that hold the word ignoring case, at most 60 of them, as `path:line: text` from files git does not ignore under 1048576 bytes, and its total equals the number of lines that hold the word; `specship_explore` uses it when no symbol and no named file matches and answers "No relevant code found" when it finds nothing; `specship_files` lists at most 200 other files; a protected branch is refused with `isError: true`; the instructions hold the 4 one-call rules.
  kind: invariant
  target: src/mcp/project-files.ts:searchText
  inputs: query as 1 word of 3..12 letters; words as that word; 0..6 files of 0..120 lines, each line holding the word with probability 1/3
  oracle: every returned line's text lower-cased holds the word, the count returned is min(60, total), and total equals the number of generated lines holding the word
  covers: A1, A2, A3, A4

## Acceptance
<!-- id: REQ-TOOLFIT-011.A1 -->
- `specship_explore` with "notes/plan.txt data.json" returns both files' lines with `isError` absent, and with "plan.txt" alone, a name only 1 file has, returns that file (rules: R1)
<!-- id: REQ-TOOLFIT-011.A2 -->
- `specship_explore` with "where is zebra used" returns `README.md:3:` and `notes/plan.txt:1:`, reports 2 lines in 2 files, and holds no line from a file of 1048577 bytes or from a binary file; with 100 matching lines it returns 60 and reports 100; a query of 9 words searches 8 (rules: R2, R3)
<!-- id: REQ-TOOLFIT-011.A3 -->
- `specship_explore` with "q", which holds 0 words to search, and with 2000 characters of "q" returns "No relevant code found"; `specship_files` in a project with 1 indexed file, `README.md` and `package.json` lists all 3, and with 250 more text files lists 200 of them and says how many more there are (rules: R4, R5)
<!-- id: REQ-TOOLFIT-011.A4 -->
- A commit on `main` is refused with `isError: true` and a message holding `specship_god_git_branch {action: "create"`; the full and the standard instructions each hold "ONE `specship_read`", "ONE `specship_explore`", "ONE `specship_files`" and "ONE `specship_god_git_smart_commit" (rules: R6, R7)


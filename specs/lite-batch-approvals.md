---
id: BATCH-DOC
title: Fewer approval prompts — batch reads, edits and steps under a no-auto-approve policy
owner: specship
priority: high
---

<!-- id: BATCH-DOC -->
# Fewer approval prompts

A client's company policy forbids any auto-approval in Gemini CLI. Every
tool call that Gemini confirms is a prompt for the developer, and in their
setup that covers:

- each file edit (`replace`, `write_file`);
- each shell command;
- each SpecShip tool call, because their policy overrides SpecShip's
  user-tier allow file;
- each file read (`read_file`). The agent reads about 200 lines at a time,
  so one file can cost several prompts.

The result is practically unusable. This document keeps a human approval
on every action and cuts the *number* of approvals. One confirmation covers
a whole batch that the developer can see, and the agent is steered to plan
first and then act in a few large steps.

Owner decisions (2026-12-29):

- **The policy is strict.** No tool may be auto-approved. A single
  confirmation MAY cover a batch, provided the batch's contents are shown in
  that confirmation.
- **Batch, plan first.** Batch tools plus plan-first instructions. There is
  no SpecShip-side plan approval that would skip Gemini's confirmation.
- **Redirect.** Gemini's single-file `read_file`, `read_many_files`,
  `replace` and `write_file` calls on files inside the project are denied
  before Gemini asks, with a message naming the batch tool. A denial costs
  no prompt.
- **Default limits.**
  - A read batch is up to 30 files and 56 KB in one result (REQ-TOOLFIT-004:
    what Gemini CLI passes to the model whole), with whole files
    up to 2,000 lines each.
  - An edit batch is up to 30 files.
  - A step batch is up to 15 steps.

Non-goals:

- **No auto-approval of any kind.** SpecShip writes no allow rule, no
  `trustedFolders.json` and no approval-mode setting for this feature.
- **No raw shell in a batch.** A step is a call to a SpecShip tool, never a
  shell command line. Shell commands that no SpecShip tool covers stay
  separate. The developer declares them as tools with `specship tools add`
  (CMD-DOC), and then they can be batched.
- **No deletes or renames.** The edit batch creates and changes files only.
- **Headless workflow stages are not changed.** Workflow runs are
  unaffected.

Test plan: one named test per acceptance criterion in
`__tests__/batch-approvals.test.ts`. The tests use a temporary project and
a real `work.json`, call the tools through `ToolHandler`, run the guard
hook decision on Gemini-shaped tool calls, and read the recorded Gemini
fixture transcript.

[needs review] The design assumes Gemini CLI shows an MCP tool's arguments
in its confirmation dialog, so the developer sees the whole batch. This
needs confirming on the client's Gemini CLI version. If it does not show
them, every batch tool needs a preview call first, which adds one prompt
per batch.

<!-- id: REQ-BATCH-001 -->
## A read batch MUST return many whole files in one tool call

`specship_read {files: [{path, start_line?, end_line?}]}` returns each file
with line numbers, in the order given.

- **Whole files.** A file without a range is returned whole, up to 2,000
  lines. A longer file returns its first 2,000 lines and says how to ask
  for the rest.
- **Limits.** A batch holds at most 30 files. One result is at most 56 KB
  (REQ-TOOLFIT-004). Once that is spent, the file being read is cut at a
  whole line, and the result ends with the one `specship_read` call that
  reads the rest of it and every file not yet read.
- **Paths.** A path MUST resolve inside the project root. A path outside
  it, and a credential file (guard G12), are refused for that entry only;
  the rest of the batch is still read.
- **Errors.** A missing file or a binary file is reported for that entry
  only.

properties: none — I/O over named files with fixed caps; examples pin each cap and each refusal

implementations:
  - src/mcp/batch-tools.ts:handleBatchTool
  - src/mcp/batch-tools.ts:readBatch

verifies:
  - __tests__/batch-approvals.test.ts:reqBatch001A1
  - __tests__/batch-approvals.test.ts:reqBatch001A2
  - __tests__/batch-approvals.test.ts:reqBatch001A3
  - __tests__/batch-approvals.test.ts:reqBatch001A4

## Acceptance
<!-- id: REQ-BATCH-001.A1 -->
- Three files of 50, 1,200 and 2,500 lines are read in one call. The first two come back whole with line numbers. The third comes back as lines 1–2,000, and the result ends with the call that reads on from `"start_line":2001`.
<!-- id: REQ-BATCH-001.A2 -->
- A batch of 31 files is refused as a whole, with a message giving the 30-file limit, and no file is read.
<!-- id: REQ-BATCH-001.A3 -->
- In a batch of 8 files of 64 KB each, the result stays at or under 56 KB, the first file is cut at a whole line, and the result ends with one `specship_read` call that names the next line of the first file and each of the 7 files not yet read.
<!-- id: REQ-BATCH-001.A4 -->
- In one batch, `../outside.txt`, `~/.specship/jira.json`, a missing file and a binary file are each reported as refused or unreadable with the reason, and the batch's readable files are still returned.

<!-- id: REQ-BATCH-002 -->
## An edit batch MUST apply many file changes, across files, in one tool call — all or none

`specship_edit {edits: [...]}` takes a list of edits. Each edit is one of:

- `{path, old_string, new_string, replace_all?}`: replace text. Without
  `replace_all`, `old_string` must occur exactly once.
- `{path, content}`: write the whole file, creating it if needed.

The batch is checked in full before anything is written:

- every path is inside the project;
- every `old_string` is found, and is unique when it must be;
- the guards that apply to Gemini's own edit tools pass for every path. G7
  covers guard files. G2 refuses a source edit without an approved spec.

If any check fails, nothing is written. The result names every failing edit
and its reason. When all checks pass, every file is written. If a write
fails partway, the files already written are restored. A source file
outside the build plan is recorded as scope expansion, exactly as after a
`replace` (G6).

The result is a unified diff for each changed file; a file the call created
is reported in one line with its line count (REQ-TOOLFIT-003). Edits to the same file
apply in the order given. A batch holds edits to at most 30 distinct files.

properties: none — validate-then-write over named files; the all-or-none rule is pinned by examples of each failure

implementations:
  - src/mcp/batch-tools.ts:editBatch
  - src/guard/guardrails.ts:decideWrite
  - src/guard/guardrails.ts:recordEdit

verifies:
  - __tests__/batch-approvals.test.ts:reqBatch002A1
  - __tests__/batch-approvals.test.ts:reqBatch002A2
  - __tests__/batch-approvals.test.ts:reqBatch002A3
  - __tests__/batch-approvals.test.ts:reqBatch002A4
  - __tests__/batch-approvals.test.ts:reqBatch002A5
  - __tests__/batch-approvals.test.ts:reqBatch002A6

## Acceptance
<!-- id: REQ-BATCH-002.A1 -->
- In `building`, one call with two replacements in `src/a.ts`, one in `src/b.ts`, and a new file `src/c.ts` writes all three files. It returns three diffs, and the second replacement in `src/a.ts` sees the first one's result.
<!-- id: REQ-BATCH-002.A2 -->
- A batch where the third of four edits has an `old_string` that is not found writes nothing. Every file is byte-identical afterwards, and the result names edit 3 and the reason.
<!-- id: REQ-BATCH-002.A3 -->
- An `old_string` that occurs twice without `replace_all` fails the batch, and the reason says that it occurs 2 times.
<!-- id: REQ-BATCH-002.A4 -->
- In `idle`, a batch touching `specs/x.md` and `src/a.ts` writes nothing, and the result carries the G2 reason for `src/a.ts`. A batch touching `specship.config.json` fails with G7. A path outside the project fails.
<!-- id: REQ-BATCH-002.A5 -->
- In `building` with plan files `[src/a.ts]`, a batch writing `src/a.ts` and `src/z.ts` records `src/z.ts`, and only it, in `work.json` scope expansion.
<!-- id: REQ-BATCH-002.A6 -->
- When the write of the second of three files fails (it is made read-only before the call), the first file is restored to its original bytes, and the result reports the failure.

<!-- id: REQ-BATCH-003 -->
## A step batch MUST run an ordered list of SpecShip tool calls in one tool call

`specship_steps {steps: [{tool, args}], continue_on_failure?}` runs each
step through the same handler as a direct call. Each step's own gates and
refusals therefore apply unchanged: G8, G9, the git gates, developer-only
commands and approval checks.

- **Which tools.** A step may call any SpecShip tool except
  `specship_steps` itself, the connector write tools (G10) and the designer
  tools. A batch naming any other tool is refused as a whole before any
  step runs.
- **Failure.** By default the batch stops at the first failed or refused
  step. Each step that did not run is reported as skipped.
  `continue_on_failure: true` runs every step regardless.
- **Result.** For each step, its tool, its outcome
  (`ok`, `failed`, `refused` or `skipped`), its duration and its output.
  The output is the tail of the step's text, so the whole result stays
  within the tool output limit.
- **Size.** A batch holds at most 15 steps.

properties: none — sequencing over existing handlers; examples pin order, stop and refusal

implementations:
  - src/mcp/batch-tools.ts:runSteps
  - src/mcp/tools.ts:ToolHandler.execute

verifies:
  - __tests__/batch-approvals.test.ts:reqBatch003A1
  - __tests__/batch-approvals.test.ts:reqBatch003A2
  - __tests__/batch-approvals.test.ts:reqBatch003A3
  - __tests__/batch-approvals.test.ts:reqBatch003A4

## Acceptance
<!-- id: REQ-BATCH-003.A1 -->
- In `building`, one call with the steps `specship_edit` (change `src/a.ts`), `specship_god_npm_run` (`test`) and `specship_god_git_status` runs them in that order. The result shows three `ok` outcomes, and the file change is visible to the test run.
<!-- id: REQ-BATCH-003.A2 -->
- When step 2 of 3 fails (a test script exits 1), step 3 is reported as `skipped`. With `continue_on_failure: true`, step 3 runs.
<!-- id: REQ-BATCH-003.A3 -->
- A step calling `specship_cli_run` with `{command: "approve"}` is reported as `refused`, with the developer-only reason. A step calling `specship_god_git_raw` with `push` is refused by G9. Neither changes anything.
<!-- id: REQ-BATCH-003.A4 -->
- A batch naming `specship_steps`, `specship_jira_publish` or an unknown tool is refused as a whole, and no step runs. A batch of 16 steps is refused as a whole.

<!-- id: REQ-BATCH-004 -->
## Single-file reads and edits inside the project MUST be redirected to the batch tools

The guard hook (GUARD-DOC) runs before Gemini asks for confirmation. When
it sees one of the following calls on a path inside the project, it
denies the call, at no prompt cost:

- `read_file` or `read_many_files`: redirected to `specship_read`;
- `replace` or `write_file`: redirected to `specship_edit`.

The denial's reason names the batch tool and shows the call to make,
carrying the same path and, for an edit, the same strings. It also tells
the agent to gather every file of the step into one call.

- **Paths outside the project.** A read or edit outside the project is
  not redirected; the existing guards decide it.
- **Guard order.** The existing guard decisions are made first. A guard
  denial (G2, G7, G12) keeps its own reason.
- **Turning it off.** The developer can turn the redirect off with
  `guard.batchRedirect: false` in `specship.config.json`, which is a guard
  file the agent cannot change. When the SpecShip MCP server is not
  registered for the host, the redirect is off.

properties: none — a per-tool routing table; examples pin each tool, the outside-project case and the switch

implementations:
  - src/guard/hook.ts:decideToolCall
  - src/guard/hook.ts:batchRedirectEnabled
  - src/guard/guardrails.ts:decideBatchRedirect
  - src/activation/hook-output.ts:GEMINI_CLI_TRAITS

verifies:
  - __tests__/batch-approvals.test.ts:reqBatch004A1
  - __tests__/batch-approvals.test.ts:reqBatch004A2
  - __tests__/batch-approvals.test.ts:reqBatch004A3
  - __tests__/batch-approvals.test.ts:reqBatch004A4

## Acceptance
<!-- id: REQ-BATCH-004.A1 -->
- A Gemini `read_file {file_path: "<project>/src/a.ts"}` is denied, and the reason contains `specship_read` and `src/a.ts`. `read_many_files` is denied the same way.
<!-- id: REQ-BATCH-004.A2 -->
- In `building`, a Gemini `replace` on `src/a.ts` is denied, with a reason containing `specship_edit` and the call's `old_string`. A `write_file` is denied the same way.
<!-- id: REQ-BATCH-004.A3 -->
- A `read_file` on a file outside the project is allowed. In `idle`, a `replace` on `src/a.ts` is denied with the G2 reason, not the redirect.
<!-- id: REQ-BATCH-004.A4 -->
- With `guard.batchRedirect: false` in `specship.config.json`, `read_file` and `replace` inside the project are allowed again, subject to the existing guards.

<!-- id: REQ-BATCH-005 -->
## The agent MUST be instructed to plan first and act in few, large batches

The agent instructions (the GEMINI.md block SpecShip installs, the MCP server
instructions) and the `/specship:*` commands that read or edit files in the
session MUST teach one way of working:

1. **Plan.** One `specship_explore` call to find the code, then one
   `specship_read` call for every file the change needs, then a written
   plan.
2. **Act.** One `specship_edit` call for all the edits.
3. **Verify.** One `specship_steps` call for build, tests and git status.
4. **Fix.** On a failure, one edit batch and one step batch per round.

The instructions also tell the agent:

- to batch related work instead of making one call per file or command;
- to keep working in the same session instead of starting a new one, so
  the context is not rebuilt with fresh reads.

properties: none — instruction text; examples pin the wording's presence in each surface

implementations:
  - src/installer/instructions-template.ts:getGeminiRetrievalBlock
  - src/mcp/server-instructions.ts:renderServerInstructions

verifies:
  - __tests__/batch-approvals.test.ts:reqBatch005A1
  - __tests__/batch-approvals.test.ts:reqBatch005A2

## Acceptance
<!-- id: REQ-BATCH-005.A1 -->
- The GEMINI.md block (`getGeminiRetrievalBlock`) and the Gemini server instructions, full and lite, each contain a "Fewer approvals" section. It names `specship_read`, `specship_edit` and `specship_steps` in the plan → act → verify order.
<!-- id: REQ-BATCH-005.A2 -->
- The `/specship:spec`, `/specship:start` and `/specship:check` commands, the ones that read or edit files in the session, list `specship_read` (and `specship_edit` where they edit) in `allowed-tools` and tell the agent to read and edit in one call per step. `/specship:build` runs headless stages and is unchanged (a non-goal).

<!-- id: REQ-BATCH-006 -->
## The developer MUST be able to see how many confirmations their sessions needed

`specship prompts [--sessions N] [--json]` reads the project's recent
Gemini session transcripts, by default the last 10. For each session it
reports:

- the turns, and the tool calls per turn;
- the calls that needed a confirmation, by tool. Under a no-auto-approve
  policy that is every call except those a guard denied;
- how many of those calls were batches, and the average items per batch.

The developer uses it to compare sessions before and after this feature.

properties: none — counting over a fixed transcript; examples pin the counts

implementations:
  - src/analytics/prompt-report.ts:promptReport
  - src/analytics/prompt-report.ts:sessionPrompts

verifies:
  - __tests__/batch-approvals.test.ts:reqBatch006A1
  - __tests__/batch-approvals.test.ts:reqBatch006A2

## Acceptance
<!-- id: REQ-BATCH-006.A1 -->
- On the recorded Gemini 0.74.1 fixture session, `specship prompts --json` reports the turn count, the per-tool call counts and the total confirmations. Each count equals a count made independently from the fixture's raw lines.
<!-- id: REQ-BATCH-006.A2 -->
- On a session with one `specship_edit` call of 4 edits, one `specship_read` call of 6 files and one denied `read_file`, the report shows 2 confirmations, 2 batches and an average of 5 items per batch.

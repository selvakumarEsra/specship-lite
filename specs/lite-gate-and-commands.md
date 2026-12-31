---
id: GATE-DOC
title: SpecShip-lite — Phase 6 gate node, work state and the four commands
owner: specship-lite
priority: high
version: 1
---

<!-- id: GATE-DOC -->
# SpecShip-lite — Phase 6 gate node, work state and the four commands

The enterprise workflow is four commands and twelve stages with two human
approvals. A developer types `/specship:start <JIRA-KEY>` and, after approving
the spec, `/specship:build <REQ>`; `/specship:check` and `/specship:status`
answer questions. The pack holds no logic of its own: every command calls the
`specship` CLI, which owns the work state, the approvals and the stages.

Source: *SpecShip assessment and enterprise edition design*, "Simplified
workflow", "Two surfaces", "Work state", "One ticket, end to end" and "Build
plan → Phase 6".

Exit for the phase: one ticket goes from a Jira key to a Bitbucket pull request
with two approvals, and Jenkins promotes its links to `verified` (REQ-GATE-009).

Notes on the reading of the design (each `[needs review]`):

- "Two approvals" is read as the pipeline's two human approvals (the spec at
  approval 1, the diff and report at approval 2), both recorded by the CLI. The
  exit also reads the reviewers' approvals back from Bitbucket. `[needs review]`
- Stages 1 to 4 run in the interactive session (the `spec-author` skill drafts
  the spec); stages 5 to 12 run as the bundled `specship-build` workflow in a
  worktree. Stage 12 commits what the stages left uncommitted, prefixed with the
  Jira key, before it pushes. `[needs review]`
- Change sizing uses the existing plan-scope check: a requirement with at most
  three criteria whose plan names only its linked files skips approval 1 when
  `specship build` is given that plan with `--plan-file`, and the work state
  records the approval as automatic with the reason. `[needs review]`
- The existing `spec-implement` workflow keeps its run/fix/re-run triples. Only
  the new `specship-build` workflow uses the `gate` kind; converting the older
  workflows is left for a change that can re-prove their tests. `[needs review]`

**Non-goals:**

- Removing the older commands (`day`, `spec`, `learn`). The four commands are
  added beside them; retiring the old doors is a later surface change.
- Running the real Gemini model in the suite. The exit runs the workflow with a
  stand-in `gemini` binary; a measured run on the real model is the design's
  Phase 0.
- Per-node thinking levels (design "Tuning for Gemini 3.8 Flash").

<!-- id: REQ-GATE-001 -->
## A `gate` node MUST run a check, prompt a fix on failure and re-run it up to a limit

A gate is one node instead of three: `run` is the shell command, `fix` the
prompt sent to the agent with the failing output, `max_attempts` (0..5,
default 2) the number of fix rounds, and `fix_tools` the tools the fix prompt
may use. The command's last run is authoritative: the node passes only when it
exits 0, and the agent's word is never taken for it.

properties: none — the gate's input is one exit code per attempt with a fixed limit; each path (first pass, pass after fixes, exhausted, fix failure) is an example

implementations:
  - src/workflows/schemas/workflow.ts:validateWorkflow
  - src/workflows/runners/gate.ts:GateRunner
  - src/workflows/executor.ts:WorkflowExecutor

verifies:
  - __tests__/gate-node.test.ts:reqGate001A1
  - __tests__/gate-node.test.ts:reqGate001A2
  - __tests__/gate-node.test.ts:reqGate001A3
  - __tests__/gate-node.test.ts:reqGate001A4

## Acceptance
<!-- id: REQ-GATE-001.A1 -->
- A workflow with a `gate` node validates; a gate without `run`, with `max_attempts` outside 0..5, or with a non-string `fix` is a validation error naming the field.
<!-- id: REQ-GATE-001.A2 -->
- A command that passes first time completes the node with no fix prompt sent, and its output ends `GATE_RESULT=pass attempts=1`.
<!-- id: REQ-GATE-001.A3 -->
- A failing command sends the fix prompt with the failure output in place of `$GATE_OUTPUT`, re-runs the command, and completes when a re-run passes; after `max_attempts` fix rounds that all fail, the node fails with the last output and `GATE_RESULT=fail`.
<!-- id: REQ-GATE-001.A4 -->
- `$INPUT.NAME` and `$node.output` references are substituted in `run` (node outputs shell-quoted, as in a `bash` node) and in `fix`, and the executor runs a gate inside a workflow like any other node.

<!-- id: REQ-GATE-002 -->
## The work state MUST live in one file and change only by the allowed transitions

`.specship/session/work.json` holds the state (`idle`, `speccing`,
`approved`, `building`, `awaiting-final`, `shipped`), the branch, the Jira
ticket, the active requirement, the run id, the stage, the recorded approvals,
the plan's files, the edits recorded outside the plan and any bypass. Every
guard reads this file instead of guessing from the prompt. A missing or
unreadable file is `idle`.

implementations:
  - src/guard/work-state.ts:applyTransition
  - src/guard/work-state.ts:readWorkState
  - src/guard/work-state.ts:writeWorkState
  - src/guard/work-state.ts:transitionWorkState

verifies:
  - __tests__/work-state.test.ts:reqGate002A1
  - __tests__/work-state.test.ts:reqGate002A2
  - __tests__/work-state.test.ts:reqGate002A3
  - __tests__/guard-properties.test.ts:reqGate002P1

## Acceptance
<!-- id: REQ-GATE-002.A1 -->
- A project with no work file, or a corrupt one, reads as `idle` with no requirement.
<!-- id: REQ-GATE-002.A2 -->
- The allowed transitions are idle→speccing, speccing→speccing and approved→speccing (a restarted ticket drops approval 1), speccing→approved, speccing→building (small change only), approved→building, building→awaiting-final, awaiting-final→building (approval 2 rejected), awaiting-final→shipped, shipped→speccing, and any state→idle by reset; any other transition is an error naming the current state and the refused command and leaves the file unchanged.
<!-- id: REQ-GATE-002.A3 -->
- The file is written atomically, and a transition appends the previous state and time to its history.

## Properties
<!-- id: REQ-GATE-002.P1 -->
- For every sequence of lifecycle commands, the stored state equals a simple table model and a refused command never changes the stored state.
  kind: stateful
  target: src/guard/work-state.ts:applyTransition
  inputs: sequence of 0..40 commands drawn from start, approve-spec, build, build-small, report, reject-final, ship, reset, with the initial state from the six states
  oracle: after each command, accepted == (nextState(model, cmd) != null) and stored.state == (accepted ? nextState(model, cmd) : model)
  model: a lookup table from (state, command) to the next state, null where the design allows no move
  commands: start, approve-spec, build, build-small, report, reject-final, ship, reset
  covers: A2
  tags: business

<!-- id: REQ-GATE-003 -->
## `specship start` MUST open a ticket into the `speccing` state

`specship start <JIRA-KEY or text>` fetches the Jira issue when the argument is
a key and Jira is configured, sizes the change from the issue text, records the
ticket in the work state and moves it to `speccing`, then prints the next steps:
draft the spec with the `spec-author` skill, run the spec gate (`specship
ready <REQ>`), and approve with `specship approve`. With free text, or with Jira
not reachable, it records the text and says the issue was not fetched.

properties: none — the command records one ticket and makes one optional read; each source (key, text, Jira down) is an example

implementations:
  - src/lifecycle/start.ts:runStart
  - src/lifecycle/cli.ts:registerPhase6Commands

verifies:
  - __tests__/four-commands.test.ts:reqGate003A1
  - __tests__/four-commands.test.ts:reqGate003A2
  - __tests__/four-commands.test.ts:reqGate003A3

## Acceptance
<!-- id: REQ-GATE-003.A1 -->
- `specship start PROJ-7` with Jira reachable records the key, summary and issue type, moves the state to `speccing`, and prints the spec-author, `ready` and `approve` steps.
<!-- id: REQ-GATE-003.A2 -->
- Free text, or a key while Jira is unconfigured or failing, records the text, moves to `speccing`, and states that no issue was fetched and why.
<!-- id: REQ-GATE-003.A3 -->
- `start` while a requirement is `building` or `awaiting-final` refuses and names the active requirement; from `shipped` it starts a new cycle.

<!-- id: REQ-GATE-004 -->
## Approvals MUST be recorded only by `specship approve` in the developer's terminal

`specship approve` records approval 1 when the state is `speccing` and the
requirement passes the spec gate (`ready`), and approval 2 when the state is
`awaiting-final`, which resumes the paused build run so stage 12 raises the
pull request. `specship reject --reason` at approval 2 sends the run back to
`building` with the reason. A small change skips approval 1 (see the notes).

properties: none — approval is a guarded state change already covered by REQ-GATE-002.P1; the refusals are examples

implementations:
  - src/lifecycle/approve.ts:recordApproval
  - src/lifecycle/approve.ts:refuseInsideAgent
  - src/lifecycle/cli.ts:registerPhase6Commands

verifies:
  - __tests__/four-commands.test.ts:reqGate004A1
  - __tests__/four-commands.test.ts:reqGate004A2
  - __tests__/four-commands.test.ts:reqGate004A3
  - __tests__/four-commands.test.ts:reqGate004A4

## Acceptance
<!-- id: REQ-GATE-004.A1 -->
- Approval 1 on a ready requirement records who approved and when, and moves `speccing` to `approved`; on a requirement that is not ready it refuses with the readiness findings and changes nothing.
<!-- id: REQ-GATE-004.A2 -->
- Approval 2 in `awaiting-final` approves the paused run and resumes it; in any other state `approve` refuses and names the state.
<!-- id: REQ-GATE-004.A3 -->
- `approve`, `reject` and `bypass` refuse when run from an agent's shell (the host marks its shell commands in the environment), naming the terminal as the only place approvals are recorded.
<!-- id: REQ-GATE-004.A4 -->
- `specship build <REQ> --plan-file <plan>` from `speccing`, on a plan that plan-scope judges small, records approval 1 as automatic with the reason and proceeds; a larger plan refuses and asks for approval 1.

<!-- id: REQ-GATE-005 -->
## `specship build` MUST run stages 5 to 12 as the `specship-build` workflow

`specship build <REQ>` requires approval 1, moves the state to `building`, and
starts the bundled `specship-build` workflow in a worktree with the
requirement and the Jira key as inputs. A first step indexes the worktree
(bash). Its stages are then: tests first (prompt),
the fail-first check (gate, REQ-GUARD-004), implement (prompt), the static gate
(gate: readiness, lint and the suppression scan), the test stage (gate: the
stack's test lane and the report ingest), review (read-only prompt), the report
(bash: builds the quality report summary and moves the state to
`awaiting-final`), approval 2, and the pull request (bash: `specship ship`).

properties: none — the workflow is a fixed node graph; its order and kinds are checked by an example over the bundled file

implementations:
  - src/workflows/defaults/specship-build.yaml
  - src/lifecycle/build.ts:runBuild
  - src/lifecycle/cli.ts:registerPhase6Commands

verifies:
  - __tests__/four-commands.test.ts:reqGate005A1
  - __tests__/four-commands.test.ts:reqGate005A2
  - __tests__/four-commands.test.ts:reqGate005A3
  - __tests__/four-commands.test.ts:reqGate005A4
  - __tests__/four-commands.test.ts:reqGate005A5
  - __tests__/four-commands.test.ts:reqGate005A6
  - __tests__/four-commands.test.ts:reqGate005A7

## Acceptance
<!-- id: REQ-GATE-005.A1 -->
- The bundled `specship-build` workflow validates, runs in a worktree, has the stages in the order above, uses `gate` nodes for the fail-first check, the static gate and the test stage, gives the review stage no write tool, and pauses at one approval node before the pull request node.
<!-- id: REQ-GATE-005.A2 -->
- `build` without approval 1 refuses and names `specship approve`; with it, the state becomes `building` with the run id and branch recorded.
<!-- id: REQ-GATE-005.A3 -->
- When the run pauses at approval 2 the state is `awaiting-final` and the report summary is saved for the pull request.
<!-- id: REQ-GATE-005.A4 -->
- The tests-first stage may add only a signature stub that throws "not implemented" when the target does not exist yet, so tests in a typed language (TypeScript, Java, Go) compile and then fail when run; and a fail-first check that sees `build-failed` says the tests do not compile against the target and names the stub. A test that names a missing symbol cannot compile, so without the stub fail-first never sees the tests fail (seen in the 2026-12-28 local pilot).
<!-- id: REQ-GATE-005.A5 -->
- The first step of the build, before the tests-first stage, indexes the worktree once; the fail-first stage and the static gate sync that index (or build it if it is missing) before they check anything. Every stage, the gates and review then see the code as built in the worktree, and the new code's property signals open ledger rows there, so the gate's fix attempt fills them before approval 2. Stage 12 removes the index with `git clean -fdxq -- .specship` before committing, which leaves tracked files under `.specship/` alone. Without an index the gate passed, and the merged requirement failed `specship lint` on the main checkout (seen in the 2026-12-28 local pilot).
<!-- id: REQ-GATE-005.A6 -->
- The tests-first stage depends on the indexing step, so no stage's agent starts in a worktree that has no index of its own. A worktree without one makes the stage's SpecShip tools use the main checkout (REQ-GATE-010): on Gemini CLI 0.74.1 with `gemini-3.8-flash` the tests-first stage wrote its tests and stub into the developer's main checkout through `specship_edit`, the worktree stayed empty and fail-first ended `no-tests` (seen on 2026-12-31).

<!-- id: REQ-GATE-005.A7 -->
- Every stage that reads files lists `specship_read`, and every stage or gate fix that writes files lists `specship_edit`, next to the agent's built-in file tools; the review stage lists `specship_read` and no tool that writes. In an indexed project the guard refuses the built-in read and write tools and names these two (BATCH-DOC), and a headless Gemini CLI session hides any tool the stage does not list. Without them the tests-first stage on Gemini CLI 0.74.1 had no way to write a file: it ended "completed" with the tests printed in its answer and nothing on disk, after 138 tool calls (seen on 2026-12-31).

<!-- id: REQ-GATE-006 -->
## Stage 12 MUST push the branch, raise the Bitbucket pull request and move the Jira issue

`specship ship` runs only after approval 2. It commits anything the stages left
uncommitted (message prefixed with the Jira key), pushes the branch, raises the
pull request through the Bitbucket connector with the report summary and the
Jira key, transitions the Jira issue to its in-review state, records the pull
request in the work state and moves it to `shipped`. A missing connector or a
failure leaves the branch intact and the state at `awaiting-final`.

properties: none — stage 12 is one sequence of side effects with an early exit at each; each exit is an example

implementations:
  - src/lifecycle/ship.ts:runShip
  - src/jira/pull-request.ts:raisePullRequest

verifies:
  - __tests__/four-commands.test.ts:reqGate006A1
  - __tests__/four-commands.test.ts:reqGate006A2
  - __tests__/four-commands.test.ts:reqGate006A3

## Acceptance
<!-- id: REQ-GATE-006.A1 -->
- Without approval 2 recorded, `ship` refuses and pushes nothing.
<!-- id: REQ-GATE-006.A2 -->
- With approval 2, `ship` pushes the branch, creates the pull request whose title starts with the Jira key, records its URL, transitions the issue to in review, and moves the state to `shipped`.
<!-- id: REQ-GATE-006.A3 -->
- With Bitbucket not configured, `ship` still finishes the ticket locally: it commits the stages' changes on the branch, pushes nothing, moves the state to `shipped` with no pull request recorded, exits zero, and names the branch with how to push it and open the pull request by hand (or `specship connect bitbucket` for next time). Bitbucket, Jira and Nexus are optional (user directive 2026-12-28).

<!-- id: REQ-GATE-007 -->
## `specship work` MUST show my tickets, their stage, drift and unsent metrics

`specship work` (behind `/specship:status`) prints the active ticket, its
state and stage, its approvals, the pull request and its review and build
status when one exists, the edits recorded outside the plan, the number of
drifted links and the number of telemetry events waiting to be sent.

properties: none — a read-only projection of the work file and two counts; examples pin each line

implementations:
  - src/lifecycle/work.ts:buildWorkStatus
  - src/lifecycle/cli.ts:registerPhase6Commands

verifies:
  - __tests__/four-commands.test.ts:reqGate007A1
  - __tests__/four-commands.test.ts:reqGate007A2

## Acceptance
<!-- id: REQ-GATE-007.A1 -->
- The status names the ticket, requirement, state, stage, approvals, scope-expansion edits and pull request, and `--json` returns the same fields.
<!-- id: REQ-GATE-007.A2 -->
- On an initialised project it counts drifted links and pending outbox events; on a project without a store those counts are shown as unavailable, not zero.

<!-- id: REQ-GATE-008 -->
## The Gemini pack MUST ship the four commands as TOML that only call the CLI

`/specship:start`, `/specship:build`, `/specship:check` and `/specship:status`
ship as Gemini TOML in the governance tier, rendered from
`commands/specship/*.md` like the existing doors. Each tells the agent which
`specship` command to run and holds no logic of its own; `build` tells the
agent that approvals happen in the developer's terminal.

properties: none — four fixed files rendered by the existing renderer; one example per file

implementations:
  - commands/specship/start.md
  - commands/specship/build.md
  - commands/specship/status.md
  - src/installer/targets/pack.ts:GOVERNANCE_TIER_COMMANDS

verifies:
  - __tests__/four-commands.test.ts:reqGate008A1
  - __tests__/four-commands.test.ts:reqGate008A2

## Acceptance
<!-- id: REQ-GATE-008.A1 -->
- The governance tier lists `start`, `build`, `check` and `status`, and each renders to Gemini TOML with `{{args}}` and no Claude-only construct.
<!-- id: REQ-GATE-008.A2 -->
- `start` runs `specship start`, `build` runs `specship build` and says approvals are given with `specship approve` in the terminal, and `status` runs `specship work`.

<!-- id: REQ-GATE-009 -->
## The phase exit MUST run one ticket from Jira key to an approved pull request with verified links

Run end to end against local stub servers for Jira, Bitbucket Data Center and
Jenkins, a local bare git remote, and a stand-in `gemini` binary that writes
the test and the code when the stages ask: `start` fetches the issue,
`approve` records approval 1, `build` runs the workflow to approval 2,
`approve` resumes it and stage 12 pushes and raises the pull request, the
stub's reviewers approve it twice, and `jenkins run` ingests the Jenkins test
report so the requirement's links are `verified`.

properties: none — the exit is one end-to-end scenario; its generated-input claims are the properties of REQ-CONN-001, REQ-GATE-002 and GUARD-DOC

implementations:
  - src/lifecycle/start.ts:runStart
  - src/lifecycle/build.ts:runBuild
  - src/lifecycle/ship.ts:runShip
  - src/connectors/jenkins.ts:runJenkinsVerification

verifies:
  - __tests__/phase6-exit.test.ts:reqGate009A1
  - __tests__/phase6-exit.test.ts:reqGate009A2

## Acceptance
<!-- id: REQ-GATE-009.A1 -->
- Against the stubs, the ticket passes through `speccing`, `approved`, `building`, `awaiting-final` and `shipped`; the bare remote holds the branch; Bitbucket received one pull request whose title starts with the Jira key and whose description carries the report summary; Jira received the in-review transition; and the status read shows two approvals.
<!-- id: REQ-GATE-009.A2 -->
- After `specship jenkins run`, the requirement's `tests` link is `verified` from the report Jenkins archived, and no request went to any host other than the local stubs.

<!-- id: REQ-GATE-010 -->
## A build stage MUST find the project from its worktree

The build runs each stage in a git worktree under `~/.specship/worktrees/`,
outside the project, and the project's `.specship/` index is not in the
worktree (it is gitignored). The MCP server the agent starts there walks up
from its working directory and found nothing, so every SpecShip tool call
failed (seen in the 2026-12-28 local pilot). When the walk up finds no index,
the lookup reads the worktree's `.git` file, follows it to the main checkout,
and uses that checkout's index. It reads files only and runs no git command.
The work state always belongs to the main checkout, so it uses the same lookup
first, before any `.specship/` in the worktree itself.

properties: none — the fallback maps one `.git` file layout to one directory; examples cover a linked worktree, a plain checkout and a malformed `.git` file

implementations:
  - src/directory.ts:findNearestSpecShipRoot
  - src/directory.ts:mainCheckoutOfWorktree
  - src/guard/work-state.ts:resolveWorkRoot
  - src/mcp/batch-tools.ts:editBatch

verifies:
  - __tests__/worktree-root.test.ts:reqGate010A1
  - __tests__/worktree-root.test.ts:reqGate010A2
  - __tests__/worktree-root.test.ts:reqGate010A3
  - __tests__/worktree-root.test.ts:reqGate010A4

## Acceptance
<!-- id: REQ-GATE-010.A1 -->
- From a directory inside a linked worktree whose main checkout is initialized, the lookup returns the main checkout; a `.specship/` index inside the worktree itself still wins.
<!-- id: REQ-GATE-010.A2 -->
- A `.git` file that is not a `gitdir:` pointer, points at a missing directory, or leads to an uninitialized checkout returns null, as before.
<!-- id: REQ-GATE-010.A3 -->
- The work state and the commit guard resolve to the main checkout from inside a linked worktree even when the worktree has a `.specship/` of its own (the build's index, or tracked team files), using the same worktree lookup as the index; outside a worktree they keep the nearest `.specship/`.
<!-- id: REQ-GATE-010.A4 -->
- `specship_edit` called from a worktree that has an index of its own decides with the main checkout's work state and writes the files in the worktree. Read from the worktree, the state is always `idle`, so every test and source edit of a build stage was refused with "no source edit without an approved spec (state: idle)" (seen on 2026-12-31 on Gemini CLI 0.74.1, once the worktree was indexed before the tests-first stage).

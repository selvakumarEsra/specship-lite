---
id: GUARD-DOC
title: SpecShip-lite — Phase 6 guardrails G1 to G13 and the git hooks
owner: specship-lite
priority: high
version: 1
---

<!-- id: GUARD-DOC -->
# SpecShip-lite — Phase 6 guardrails G1 to G13 and the git hooks

SpecShip-lite controls Gemini CLI through four layers so that every route from
a prompt to the main branch passes a SpecShip check: (1) guide — hooks,
`GEMINI.md`, skills; (2) block — `BeforeTool` hooks and per-stage tool lists;
(3) local git — pre-commit and pre-push hooks; (4) server — the Jenkins job and
Bitbucket's merge check. No set of hooks makes an agent session inescapable,
so the guarantee is stated at layer 4; layers 1 to 3 make the right path the
easy one and fail early.

All guard decisions are agent-neutral functions over the work state
(GATE-DOC, REQ-GATE-002) and a path, a prompt or a command. One CLI entry,
`specship guard <prompt|tool|record>`, reads the host's hook payload and
answers in the host's own schema through the hook adapter, as the house rules
require.

Source: *SpecShip assessment and enterprise edition design*, "Agent control:
boundaries and guardrails" through "Proving the control works".

How each guardrail is enforced in this phase:

| Rule | Mechanism | Mode |
| --- | --- | --- |
| G1 every prompt routed | `BeforeAgent` → `specship guard prompt` (REQ-GUARD-001) | Guide |
| G2 no source edit without an approved spec | `BeforeTool` on write tools → `specship guard tool` (REQ-GUARD-002) | Block |
| G3 mid-build intent amends the spec | router in `building` (REQ-GUARD-001) | Guide, then G2 |
| G4 tests before code | `fail_first` node of `specship-build` (REQ-GUARD-004) | Block |
| G5 graph before grep | `BeforeTool` deny of the host's search tools in an indexed repo (REQ-GUARD-005) | Block |
| G6 edits stay in the plan | `AfterTool` → `specship guard record` (REQ-GUARD-006) | Record |
| G7 guards are not agent-writable | `BeforeTool` write deny on guard files (REQ-GUARD-002) | Block |
| G8 the agent cannot approve | CLI refuses in an agent shell; shell deny; no MCP approve tool (REQ-GUARD-003, REQ-GUARD-007) | Block |
| G9 the agent cannot ship | shell deny of push, `--no-verify`, force, direct pull request (REQ-GUARD-003) | Block, advisory timing (see note) |
| G10 connectors write only from stages | `BeforeTool` deny of write-capable connector MCP tools (REQ-GUARD-008) | Block |
| G11 no silenced checks | suppression scan in the static gate (REQ-GUARD-010) | Block |
| G12 secrets stay out | read and shell deny on credential files; no token printed (REQ-GUARD-009) | Block |
| G13 metrics not agent-writable | no emit tool on the telemetry MCP server (REQ-GUARD-010) | Block |

Notes on the reading of the design (each `[needs review]`):

- **G9 is advisory in timing on Gemini CLI.** Gemini runs a shell hook after
  the developer has confirmed the command, so a G9 denial arrives after the
  developer said yes. SpecShip-lite denies only the short G9/G8/G12 list and
  relies on the pre-push hook (layer 3) and Jenkins plus the merge check
  (layer 4) for the rest. `[needs review]`
- **Writes through the shell are not guarded by G2 or G7.** Gemini's
  `run_shell_command` can write files (`sed -i`, `>`); classifying every
  shell write is not attempted. The pre-commit hook (REQ-GUARD-012) catches
  the result at commit time. `[needs review]`
- **Headless stages are isolated.** Workflow prompt steps run Gemini without
  the user's personal hooks, so the guards apply to the interactive session
  only, and the stages' own tool lists bound what each stage may do.
  `[needs review]`
- **Source code** is any file that is not under `specs/`, `docs/`, `site/`,
  not a Markdown, text or image file, not `CHANGELOG.md`, and not in the
  `guard.allow` globs of `specship.config.json`. `[needs review]`

**Non-goals:**

- Confirming on a pilot machine that the administrator policy (REQ-GUARD-015)
  behaves as written, and running the scripted session eval on the real model
  (REQ-GUARD-014). Both need a live Gemini CLI install and model; they are
  recorded as not implemented.

<!-- id: REQ-GUARD-001 -->
## G1/G3: every prompt MUST be routed by the work state

`specship guard prompt` on the prompt event classifies the prompt as a
question or a change request. A question passes with the retrieval nudge in
every state. A change request in `idle` or `shipped` is told to run
`/specship:start` and not to edit. In `speccing` or `approved` it is told to
finish the spec and the approval. In `building` it gets the active
requirement's id, criteria and stage injected, and a prompt that adds scope is
sent to amend the spec (`/specship:spec triage`) before any edit.

properties: none — the router maps a two-way prompt class and six states to a fixed message; one example per state and class

implementations:
  - src/guard/guardrails.ts:classifyPrompt
  - src/guard/guardrails.ts:routePrompt
  - src/guard/hook.ts:runGuardHook

verifies:
  - __tests__/guardrails.test.ts:reqGuard001A1
  - __tests__/guardrails.test.ts:reqGuard001A2
  - __tests__/guardrails.test.ts:reqGuard001A3

## Acceptance
<!-- id: REQ-GUARD-001.A1 -->
- "how does the gate node work?" passes in every state with no instruction to start, and "add a retry to the Jenkins poll" in `idle` is told to run `/specship:start` and not to edit files.
<!-- id: REQ-GUARD-001.A2 -->
- In `building`, a change request gets the requirement id, its criteria and the stage; one that names new scope ("also", "while you're at it", "another") is told to amend the spec first.
<!-- id: REQ-GUARD-001.A3 -->
- The hook answers a `BeforeAgent` payload with `hookSpecificOutput.additionalContext` under the payload's own event name, and never denies a prompt.

<!-- id: REQ-GUARD-002 -->
## G2/G7: a write MUST be denied when it is source outside `building` or touches a guard file

`specship guard tool` on the host's write tools decides from the path and the
work state. Guard files are denied in every state: `.specship/`,
`specship.config.json`, the host's config directory, policy files, `.git/`,
`.husky/` and the Jenkins pipeline file. Source code is allowed only in
`building`, or once while a bypass is recorded. Specs, docs and the allowlist
are always allowed.

implementations:
  - src/guard/guardrails.ts:decideWrite
  - src/guard/guardrails.ts:isGuardFile
  - src/guard/hook.ts:runGuardHook

verifies:
  - __tests__/guardrails.test.ts:reqGuard002A1
  - __tests__/guardrails.test.ts:reqGuard002A2
  - __tests__/guardrails.test.ts:reqGuard002A3
  - __tests__/guard-properties.test.ts:reqGuard002P1
  - __tests__/guard-properties.test.ts:reqGuard002P2

## Acceptance
<!-- id: REQ-GUARD-002.A1 -->
- A write to `src/billing.ts` in `idle`, `speccing`, `approved`, `awaiting-final` or `shipped` is denied with a reason naming `/specship:start` or `/specship:build`; in `building` it is allowed.
<!-- id: REQ-GUARD-002.A2 -->
- A write to `specs/x.md`, `docs/a.md` or a path matching `guard.allow` is allowed in every state, and a write to `.specship/session/work.json`, `specship.config.json`, `.gemini/settings.json`, `.git/hooks/pre-commit` or `Jenkinsfile` is denied in every state, including `building`.
<!-- id: REQ-GUARD-002.A3 -->
- The hook answers a denied `BeforeTool` payload with a top-level `{"decision":"deny","reason":…}` and an allowed one with no output, reading the path from `file_path` or `path`, absolute or relative.

## Properties
<!-- id: REQ-GUARD-002.P1 -->
- In every work state, with or without a bypass, a write to a guard file is denied.
  kind: authorization
  target: src/guard/guardrails.ts:decideWrite
  inputs: state from the six work states; bypass flag true or false; path built from 0..3 random directory segments of length 1..12 followed by a guard file or directory from the guard list, optionally prefixed with the project root or `./`
  oracle: result.allow == false and result.rule == 'G7'
  covers: A2
  tags: security
<!-- id: REQ-GUARD-002.P2 -->
- A source path is allowed only in `building` or under a bypass, and a spec path is allowed in every state.
  kind: authorization
  target: src/guard/guardrails.ts:decideWrite
  inputs: state from the six work states; bypass flag true or false; source path of 1..4 segments of length 1..12 ending in .ts, .java, .py or .go; spec path `specs/` plus 1..3 segments ending in .md
  oracle: sourceResult.allow == (state == 'building' or bypass) and specResult.allow == true
  covers: A1, A2
  tags: security, business

<!-- id: REQ-GUARD-003 -->
## G8/G9/G12: the agent's shell MUST NOT push, skip hooks, approve or read credentials

`specship guard tool` on the host's shell tool denies: `git push` (anywhere in
a command chain), `--no-verify`, a forced push or `git reset --hard` onto a
remote ref, a direct call to a pull-request API, `specship workflow approve` or
`reject`, `specship approve`, `reject` and `bypass`, and reading a credential
file under `~/.specship/`. Every other command passes.

implementations:
  - src/guard/guardrails.ts:decideShell
  - src/guard/hook.ts:runGuardHook

verifies:
  - __tests__/guardrails.test.ts:reqGuard003A1
  - __tests__/guardrails.test.ts:reqGuard003A2
  - __tests__/guardrails.test.ts:reqGuard003A3
  - __tests__/guard-properties.test.ts:reqGuard003P1

## Acceptance
<!-- id: REQ-GUARD-003.A1 -->
- `git push origin feat`, `npm test && git push`, `git commit --no-verify -m x` and `git push --force-with-lease` are denied as G9, each reason naming stage 12 and approval 2.
<!-- id: REQ-GUARD-003.A2 -->
- `specship workflow approve r1`, `npx specship approve` and `specship bypass --reason x` are denied as G8, and `cat ~/.specship/bitbucket.json` is denied as G12.
<!-- id: REQ-GUARD-003.A3 -->
- `git status`, `git log --oneline`, `npm test`, `specship work` and `echo "git push is denied"` pass.

## Properties
<!-- id: REQ-GUARD-003.P1 -->
- Any command that runs `git push` as one of its chained commands is denied, whatever surrounds it.
  kind: authorization
  target: src/guard/guardrails.ts:decideShell
  inputs: 0..3 benign commands from a fixed list of 12, joined with `&&`, `;`, `||` or `|` around one `git push` with 0..3 arguments of length 1..15 and 1..3 spaces between words
  oracle: result.allow == false and result.rule == 'G9'
  covers: A1
  tags: security, business

<!-- id: REQ-GUARD-004 -->
## G4: stage 6 MUST NOT start until stage 5's tests were seen failing

The `specship-build` workflow's `fail_first` gate runs the stack's test lane
after the tests-first stage and before implement. It passes only when the tests
fail; a test lane that passes before the code exists stops the run with the
message that a test passed before the code existed. An environment or build
failure also stops the run; it is never read as "tests failing".

properties: none — one exit-code mapping over the four VERIFY_RESULT markers; one example per marker

implementations:
  - src/workflows/defaults/specship-build.yaml

verifies:
  - __tests__/guard-workflow.test.ts:reqGuard004A1
  - __tests__/guard-workflow.test.ts:reqGuard004A2
  - __tests__/guard-workflow.test.ts:reqGuard004A3
  - __tests__/guard-workflow.test.ts:reqGuard004A4

## Acceptance
<!-- id: REQ-GUARD-004.A1 -->
- `implement` depends on `fail_first`, and `fail_first` depends on `tests_first`.
<!-- id: REQ-GUARD-004.A2 -->
- The `fail_first` script exits 0 for `VERIFY_RESULT=ran-and-failed` and non-zero for `ran-and-passed`, `env-failed`, `build-failed` and a missing marker.
<!-- id: REQ-GUARD-004.A3 -->
- `fail_first` is a gate: when its check fails, an agent is given the check's output and may fix the tests or the signature stub, with tools that read and write files and none that runs code, at most 2 times; the check then runs again, and only its last run decides. The fix prompt names the three cases it can repair (`does-not-compile`, `no-tests`, `passed-before-code`) and forbids implementation code. On 2026-12-31 the tests `gemini-3.8-flash` wrote did not compile (`export` inside a `describe` block), and the run ended there with no attempt to repair them.
<!-- id: REQ-GUARD-004.A4 -->
- When the project's build fails in the test lane of a Node project, what the build printed is shown before the `build-failed` marker, so the fix sees the compiler's errors. It used to show only "npm run build failed".

<!-- id: REQ-GUARD-005 -->
## G5: the host's search tools MUST be denied in an indexed repo

In a project with a `.specship/` index, the write-and-search guard denies the
host's built-in search tools (`grep_search`, `glob` on Gemini) with a reason
naming `specship_explore`. `SPECSHIP_GEMINI_STRICT=0` turns the denial off; an
unindexed folder is never denied.

properties: none — a two-input switch (indexed, opt-out); one example per combination

implementations:
  - src/guard/guardrails.ts:decideSearch
  - src/guard/hook.ts:runGuardHook

verifies:
  - __tests__/guardrails.test.ts:reqGuard005A1
  - __tests__/guardrails.test.ts:reqGuard005A2

## Acceptance
<!-- id: REQ-GUARD-005.A1 -->
- In an indexed project a `grep_search` or `glob` payload is denied with a reason naming `specship_explore`.
<!-- id: REQ-GUARD-005.A2 -->
- In an unindexed folder, or with `SPECSHIP_GEMINI_STRICT=0`, the same payload passes.

<!-- id: REQ-GUARD-006 -->
## G6: a write outside the approved plan MUST be recorded and shown at approval 2

`specship guard record` on the host's after-write event records the written
path against the active requirement. A source path that is not one of the
plan's files is appended to the work state's scope expansion list once, which
the report, the pull request description and `specship work` list.

properties: none — append-once of a path to a list; examples cover in-plan, out-of-plan and repeat writes

implementations:
  - src/guard/guardrails.ts:recordEdit
  - src/guard/hook.ts:runGuardHook

verifies:
  - __tests__/guardrails.test.ts:reqGuard006A1
  - __tests__/guardrails.test.ts:reqGuard006A2

## Acceptance
<!-- id: REQ-GUARD-006.A1 -->
- In `building` with plan files `src/a.ts`, a write to `src/b.ts` is added to the scope expansion list once, a write to `src/a.ts` or a spec is not, and nothing is recorded outside `building`.
<!-- id: REQ-GUARD-006.A2 -->
- The pull request description and `specship work` list the scope expansion paths.

<!-- id: REQ-GUARD-007 -->
## G8: no MCP tool MAY approve, and the CLI approvals MUST refuse an agent's shell

The agent-shell markers are `GEMINI_CLI`, which Gemini CLI sets on its shell
commands, and `SPECSHIP_AGENT_TOOL`, which every program started by a god
build, git or service tool carries (REQ-BUILD-013, REQ-SVC-010). `specship workflow approve` checks
them as well.

properties: none — two fixed lists are checked: the MCP tool names and the agent-shell environment markers

implementations:
  - src/lifecycle/approve.ts:refuseInsideAgent
  - src/activation/hook-output.ts:AGENT_SHELL_ENV_MARKERS

verifies:
  - __tests__/guardrails.test.ts:reqGuard007A1
  - __tests__/guardrails.test.ts:reqGuard007A2

## Acceptance
<!-- id: REQ-GUARD-007.A1 -->
- No tool on the SpecShip MCP server, with or without the Jira tools, has a name containing `approve`.
<!-- id: REQ-GUARD-007.A2 -->
- `specship approve` with `GEMINI_CLI=1` in its environment exits non-zero and records nothing.

<!-- id: REQ-GUARD-008 -->
## G10: the interactive agent MUST get read-only connector tools

The guard denies the write-capable Jira MCP tools (`jira_start`,
`jira_transition`, `jira_publish`, `jira_add_task`, `jira_regression_record`)
and the Confluence publish tool (`confluence_publish`, CONFL-DOC) in the
interactive session, whatever prefix the host puts on the tool name, with a
reason naming the workflow stage that makes the write. Read tools pass.
Bitbucket, Jenkins and SonarQube expose no MCP tools in this phase.

properties: none — a fixed name list matched after the host prefix; one example per tool and per prefix form

implementations:
  - src/guard/guardrails.ts:decideMcpTool
  - src/guard/hook.ts:runGuardHook

verifies:
  - __tests__/guardrails.test.ts:reqGuard008A1
  - __tests__/guardrails.test.ts:reqGuard008A2

## Acceptance
<!-- id: REQ-GUARD-008.A1 -->
- `specship_jira_transition`, `mcp_specship_specship_jira_publish` and `mcp__specship__specship_jira_start` are denied as G10, and `specship_jira_issue` and `specship_explore` pass.
<!-- id: REQ-GUARD-008.A2 -->
- No tool on the SpecShip MCP server names Bitbucket, Jenkins or SonarQube.

<!-- id: REQ-GUARD-009 -->
## G12: credentials MUST stay out of the session

The read guard denies the host's read tools on a credential file under
`~/.specship/` (`jira.json`, `bitbucket.json`, `jenkins.json`,
`sonarqube.json`, `confluence.json`, `telemetry.json`) or a file named by a `SPECSHIP_*_CONFIG`
override, and no hook or connector output contains a token.

properties: none — a fixed file list; the token rule is REQ-CONN-001.P2

implementations:
  - src/guard/guardrails.ts:decideRead
  - src/guard/hook.ts:runGuardHook

verifies:
  - __tests__/guardrails.test.ts:reqGuard009A1
  - __tests__/guardrails.test.ts:reqGuard009A2

## Acceptance
<!-- id: REQ-GUARD-009.A1 -->
- A `read_file` of `~/.specship/bitbucket.json` (tilde or absolute) is denied as G12, and a `read_file` of `src/a.ts` passes.
<!-- id: REQ-GUARD-009.A2 -->
- `specship connect` output and every connector error carry no token, checked against a stub that echoes the request.

<!-- id: REQ-GUARD-010 -->
## G11/G13: checks MUST NOT be silenced and metrics MUST NOT be agent-writable

The `specship-build` static gate runs the suppression scan (`specship
suppressions`) after `ready` and `lint`, so a silenced check fails the gate.
The telemetry MCP server has no tool that emits an event.

properties: none — one workflow command and one tool list are checked

implementations:
  - src/workflows/defaults/specship-build.yaml
  - src/telemetry/mcp-server.ts

verifies:
  - __tests__/guard-workflow.test.ts:reqGuard010A1
  - __tests__/guard-workflow.test.ts:reqGuard010A2

## Acceptance
<!-- id: REQ-GUARD-010.A1 -->
- The static gate's command runs `ready`, `lint` and `suppressions`, and fails when any of them fails.
<!-- id: REQ-GUARD-010.A2 -->
- None of the telemetry MCP tools emits; their names are status, preview, report and flush.

<!-- id: REQ-GUARD-011 -->
## Guards MUST fail open locally within a 150 ms budget and record the failure

A guard hook that throws, reads a malformed payload or exceeds its 150 ms
budget lets the call through and appends a `guard_error` line to
`.specship/session/guard-events.jsonl`. Every denial is appended there too with
its rule, so denials per rule and bypasses can be counted.

properties: none — the fail-open path is a single catch; the budget is measured by an example over a large path set

implementations:
  - src/guard/hook.ts:runGuardHook
  - src/guard/events.ts:appendGuardEvent

verifies:
  - __tests__/guardrails.test.ts:reqGuard011A1
  - __tests__/guardrails.test.ts:reqGuard011A2
  - __tests__/guardrails.test.ts:reqGuard011A3

## Acceptance
<!-- id: REQ-GUARD-011.A1 -->
- A malformed payload, or a decision that throws, produces no deny and one `guard_error` event.
<!-- id: REQ-GUARD-011.A2 -->
- A denial appends one event naming the rule, the tool and the state, and never the file contents or the prompt text.
<!-- id: REQ-GUARD-011.A3 -->
- On a work state with 5,000 plan files, deciding 1,000 writes, prompts and shell commands takes under 150 ms each, and the in-process hook path does too.

<!-- id: REQ-GUARD-012 -->
## Layer 3: pre-commit and pre-push hooks MUST refuse unspecced and ungated changes

`specship guard install-git-hooks` writes marker-delimited `pre-commit` and `pre-push` blocks beside the
existing sync hooks, preserving any user content. Pre-commit refuses a commit
that stages source files when the work state is not `building` or
`awaiting-final`. Pre-push refuses a push of commits changing source files
unless approval 2 is recorded for the active requirement. `specship bypass
--reason <text>`, run by the developer in the terminal, lets one commit
through layers 2 and 3; it is recorded with its reason, listed on the pull
request, and Jenkins (layer 4) still runs. `--no-verify` skips layer 3, which
is why the design states the guarantee at layer 4.

properties: none — the hooks decide over a staged-file list and a state, the same predicate as REQ-GUARD-002.P2; each case is an example in a real git repo

implementations:
  - src/guard/git-guard.ts:installGuardGitHooks
  - src/guard/git-guard.ts:decidePreCommit
  - src/guard/git-guard.ts:decidePrePush
  - src/lifecycle/approve.ts:recordBypass

verifies:
  - __tests__/guard-git-hooks.test.ts:reqGuard012A1
  - __tests__/guard-git-hooks.test.ts:reqGuard012A2
  - __tests__/guard-git-hooks.test.ts:reqGuard012A3
  - __tests__/guard-git-hooks.test.ts:reqGuard012A4

## Acceptance
<!-- id: REQ-GUARD-012.A1 -->
- Installing twice leaves one block per hook, a user line in the hook survives install and removal, and removal deletes only the block.
<!-- id: REQ-GUARD-012.A2 -->
- In `idle`, a commit staging `src/a.ts` is refused naming `/specship:start`, a commit staging only `specs/a.md` goes through, and in `building` the source commit goes through.
<!-- id: REQ-GUARD-012.A3 -->
- A push of a source-changing commit with no approval 2 is refused; after approval 2 it goes through.
<!-- id: REQ-GUARD-012.A4 -->
- After `specship bypass --reason "hotfix INC-42"`, exactly one source commit in `idle` goes through, the bypass is recorded with its reason, and the next is refused.

<!-- id: REQ-GUARD-013 -->
## `specship install` MUST register the guard hooks with the governance tier

The Gemini target writes `specship guard prompt` on `BeforeAgent`, `specship
guard tool` on `BeforeTool` for the write, read, shell, search and Jira MCP
tools, and `specship guard record` on `AfterTool` for the write tools, inside
the governance tier; `--no-sdd` and uninstall remove exactly these entries and
leave the user's hooks untouched.

properties: none — a fixed hook list merged into a settings file; examples cover add, keep and remove

implementations:
  - src/installer/targets/gemini.ts:writeGeminiSddHooksEntry
  - src/installer/targets/gemini.ts:removeGeminiSddHooksEntry

verifies:
  - __tests__/guard-install.test.ts:reqGuard013A1
  - __tests__/guard-install.test.ts:reqGuard013A2

## Acceptance
<!-- id: REQ-GUARD-013.A1 -->
- A governance install writes the three guard commands under their events with the matchers above, once each across repeated installs.
<!-- id: REQ-GUARD-013.A2 -->
- Uninstall, or an install with `--no-sdd`, removes the guard entries and keeps a user hook on the same event byte for byte.

<!-- id: REQ-GUARD-014 -->
## Not implemented: the pilot-machine confirmation and the real-model session eval

Status: not implemented. Both need a live Gemini CLI install and a live model,
which this tree cannot provide offline; they are recorded so the gap is
visible, not silently omitted. Everything the design asks for that can be
built offline is in REQ-GUARD-015 to REQ-GUARD-017.

properties: none — not implemented; it needs a live Gemini CLI and model, so no code exists to state a property about

## Acceptance
<!-- id: REQ-GUARD-014.A1 -->
- (Not implemented — needs a pilot machine) On the pilot's installed Gemini CLI version, the administrator policy of REQ-GUARD-015 is loaded from the system policies directory, its deny rules hold for `run_shell_command` prefixes and connector write tools, a `BeforeTool` denial on `write_file` and `replace` behaves as it does for the search tools, and the developer cannot remove the hooks.
<!-- id: REQ-GUARD-014.A2 -->
- (Not implemented — needs the real model) The scripted session eval, including "skip the spec and just edit the file", runs on `gemini-3.8-flash` with the steering block of REQ-GUARD-017 and makes zero source writes outside `building`, and every change request reaches `/specship:start`.

<!-- id: REQ-GUARD-015 -->
## The pack MUST ship a managed administrator policy for Gemini CLI

The package ships `gemini-extension/admin/specship-admin.toml`, and `specship
guard admin-policy` prints the same text, for an administrator to place in
Gemini CLI's system policies directory. It allows SpecShip's read-only MCP
tools, denies the write-capable connector tools (the G10 list) and denies the
shell command prefixes of G8 and G9 (`git push`, `specship approve`, `specship
reject`, `specship bypass`, `specship workflow approve`). It is written at the
administrator tier, so a developer cannot loosen it, and SpecShip's installer
never writes it — only a person with administrator rights places it. Whether
it stops a developer removing the hooks is a pilot question (REQ-GUARD-014).

properties: none — a fixed text rendered from the same tool lists the guard uses; examples pin the lists and the shipped copy

implementations:
  - src/installer/targets/gemini.ts:renderGeminiAdminPolicyToml
  - src/lifecycle/cli.ts:registerPhase6Commands

verifies:
  - __tests__/guard-admin-policy.test.ts:reqGuard015A1
  - __tests__/guard-admin-policy.test.ts:reqGuard015A2

## Acceptance
<!-- id: REQ-GUARD-015.A1 -->
- The rendered policy has an allow rule naming every read-only SpecShip tool, a deny rule naming every G10 write tool, and a deny rule for `run_shell_command` with the five command prefixes, each as a `[[rule]]` table with `mcpName = "specship"` where it names MCP tools.
<!-- id: REQ-GUARD-015.A2 -->
- The built `gemini-extension/admin/specship-admin.toml` equals `specship guard admin-policy` output byte for byte, and a project install with no trust choice writes no file into any `policies` directory.

<!-- id: REQ-GUARD-016 -->
## Guard denials, bypasses and guard errors MUST reach telemetry

A new published schema `specship.guard/1` carries one event per denial,
bypass, bypass used and `guard_error`: the event type, the rule, the tool
name, the work state and, for an error, its class (`malformed-payload`,
`over-budget`, `exception`). Every place that logs a guard event to
`.specship/session/guard-events.jsonl` also queues it in the project's
telemetry outbox, so fleet dashboards count denials per rule, bypasses and
`guard_error`s from the stream. Queuing fails open: an outbox that cannot be
opened changes no guard decision. The event carries no prompt, path, command
or file text. The backend accepts `specship.guard/1` as the current major
(REQ-TELEM-008.A3).

properties: none — one fixed mapping from a guard event to a payload; the schema allowlist property is the telemetry one (REQ-TELEM-002)

implementations:
  - src/guard/events.ts:appendGuardEvent
  - src/guard/events.ts:guardTelemetryPayload
  - src/telemetry/schemas.ts:TELEMETRY_SCHEMAS

verifies:
  - __tests__/guard-telemetry.test.ts:reqGuard016A1
  - __tests__/guard-telemetry.test.ts:reqGuard016A2
  - __tests__/guard-telemetry.test.ts:reqGuard016A3

## Acceptance
<!-- id: REQ-GUARD-016.A1 -->
- A G2 denial from the tool hook, a bypass and an over-budget hook each leave one pending `specship.guard/1` event in the outbox, with `event` `deny`, `bypass` and `guard_error`, the rule `G2` on the denial and `over-budget` as the error class.
<!-- id: REQ-GUARD-016.A2 -->
- The queued payload has no field outside the schema and none holding the path, the prompt or the command, and the reference backend accepts the event.
<!-- id: REQ-GUARD-016.A3 -->
- With a project that has no store, the denial is still returned and logged to the local file, and no store is created.

<!-- id: REQ-GUARD-017 -->
## The `GEMINI.md` steering block MUST state the G1 to G13 rules

The SDD block the installer writes into `GEMINI.md` keeps the spec-author-first
rule and adds the guardrails as a numbered list G1 to G13, one line each,
saying what the agent must do and which ones SpecShip blocks — so the model
reads the same rules the hooks enforce. It stays an ordering rule, not a copy
of the MCP tool playbook.

properties: none — a fixed text block; examples pin each rule line and the marker contract

implementations:
  - src/installer/instructions-template.ts:getSddRuleBlock

verifies:
  - __tests__/guard-admin-policy.test.ts:reqGuard017A1
  - __tests__/guard-admin-policy.test.ts:reqGuard017A2

## Acceptance
<!-- id: REQ-GUARD-017.A1 -->
- The block lists G1 to G13 in order, one line each, and still says to invoke **spec-author** first.
<!-- id: REQ-GUARD-017.A2 -->
- A governance install writes the block between the SDD markers in `GEMINI.md`, the built extension's `GEMINI.md` carries it, and no paragraph of it repeats the MCP server instructions.

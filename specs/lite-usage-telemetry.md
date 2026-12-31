---
id: USAGE-DOC
title: Usage telemetry — raw events for active usage, authored specs and tokens by spec and lifecycle phase
owner: specship
priority: high
---

<!-- id: USAGE-DOC -->
# Usage telemetry

This document extends DEVPORTAL-DOC (`specs/lite-devportal.md`). That
document captures sessions, tool calls, runs and spec lifecycle events. This
one makes the raw events detailed enough to answer three usage questions
before any judgement about value:

- **Active usage over time:** when developers work with the agent, by hour
  and day.
- **Authoring:** how many specs and requirements are authored, and by whom.
- **Tokens:** input and output token totals per model, broken down by
  requirement and by lifecycle phase.

Scope decisions (owner, 2026-12-29):

- **Raw events only.** SpecShip-lite sends raw events through the MCP
  server's background sender (REQ-DEVPORTAL-011). It computes no rollups,
  and this repository builds no backend or UI. The receiving backend is
  developed separately and stores the events as JSON. Every field below is
  published in the JSON Schema export (REQ-USAGE-006) so that team can build
  against it.
- **UTC only.** Timestamps are UTC. No local-time fields are sent.
- **Absent, not null.** The client's allowlist drops null values, so a
  field this document calls null (`requirement`, `wait_before_ms`,
  `author`, …) is simply absent from the payload.
- **Additive.** Every change adds fields to an existing schema or adds a new
  schema. No published field changes meaning, so receivers built for
  DEVPORTAL-DOC keep working (REQ-DEVPORTAL-001.A4). The one exception is
  REQ-USAGE-003, which corrects a field whose content never matched its
  published meaning.

Non-goals:

- **No token figures per tool call.** Gemini records tokens per model
  response, not per tool call. Tool calls keep their duration and response
  size (REQ-DEVPORTAL-007).
- **No estimated token counts.** Only counts the host recorded are sent.
- **No splitting.** A turn that touched several requirements is not divided
  among them. It names them all (REQ-USAGE-002) and the backend decides.

Test plan: one named test function per acceptance criterion, in
`__tests__/usage-telemetry.test.ts`. The tests use the recorded Gemini
0.74.1 session fixture, real `work.json` files, a git repository with
authored commits, and real `buildRunReport` output. Properties run with
fast-check. Every emitted event is validated against the exported schemas.

<!-- id: REQ-USAGE-001 -->
## Every turn event MUST carry every token count the host recorded, per model

The `turn` event of `specship.session/1` (REQ-DEVPORTAL-005) carries
`tokens`, a map from model to counts. Today it keeps three counts and folds
thinking into output. It MUST carry all six counts Gemini records per model
response, summed over the turn:

| Field | Meaning |
|---|---|
| `input_tokens` | input not served from cache (unchanged) |
| `cached_tokens` | input served from cache (unchanged) |
| `output_tokens` | output including thinking (unchanged, the billable output) |
| `thoughts_tokens` *(new)* | the thinking part of `output_tokens` |
| `tool_tokens` *(new)* | tokens Gemini attributes to tool use |
| `total_tokens` *(new)* | the host's own total, as recorded |

`session_end` carries the same six counts summed over the session, per
model, in `tokens`. A count the host did not record is absent, never zero.

## Properties
<!-- id: REQ-USAGE-001.P1 -->
- For any session, the session totals are the per-model sums of its turns, and thinking never exceeds output.
  kind: invariant
  target: src/telemetry/session-capture.ts:sumTokens
  inputs: 0..20 turns, each a map of 1..3 models from {gemini-3.8-flash, gemini-3.8-pro, gemini-3.8-lite} to counts with each of the six fields absent or an integer in 0..10^7, and thoughts_tokens ≤ output_tokens where both are present
  oracle: for each model m and field f, sumTokens(turns)[m][f] == Σ turns[i][m][f] over turns where present, absent when no turn has it; and thoughts_tokens ≤ output_tokens in the result
  covers: A2, A3

implementations:
  - src/analytics/ingest/transcripts/gemini.ts:readGeminiTurns
  - src/telemetry/session-capture.ts:captureTurns
  - src/telemetry/session-capture.ts:captureSessionEnd
  - src/telemetry/schemas.ts:TELEMETRY_SCHEMAS

verifies:
  - __tests__/usage-telemetry.test.ts:reqUsage001A1
  - __tests__/usage-telemetry.test.ts:reqUsage001A2
  - __tests__/usage-telemetry.test.ts:reqUsage001A3
  - __tests__/usage-telemetry.test.ts:reqUsage001A4
  - __tests__/usage-telemetry.test.ts:sumTokensIsPerModelSum

## Acceptance
<!-- id: REQ-USAGE-001.A1 -->
- For the recorded Gemini 0.74.1 session fixture, each `turn` event's `tokens` per model equals the sum of that turn's messages' `input − cached`, `cached`, `output + thoughts`, `thoughts`, `tool` and `total`.
<!-- id: REQ-USAGE-001.A2 -->
- `session_end` `tokens` equals the per-model sum of the session's `turn` events, for all six counts.
<!-- id: REQ-USAGE-001.A3 -->
- A transcript message with no `thoughts` or `tool` count yields a `turn` whose `tokens` omit those fields, and `output_tokens` stays the recorded `output`.
<!-- id: REQ-USAGE-001.A4 -->
- `computeFigures` (REQ-DEVPORTAL-012) gives the same results on the existing shared fixture before and after this change.

<!-- id: REQ-USAGE-002 -->
## Every turn event MUST name the requirement and lifecycle phase it was spent on, and how that was decided

Each `turn` event of `specship.session/1` MUST carry the work context at
the moment it was captured. Capture happens in the AfterAgent hook, right
after the turn. The context comes from the guard's work state
(`.specship/session/work.json`, GATE-DOC REQ-GATE-002), and the spec's
lifecycle state comes from the local spec index:

| Field | Meaning |
|---|---|
| `requirement` | the requirement the turn is attributed to, or null |
| `attribution` | `work_state`, `inferred` or `none` (rules below) |
| `work_state` | the work state: `idle`, `speccing`, `approved`, `building`, `awaiting-final` or `shipped` |
| `stage` | the workflow stage in the work state, if any |
| `run_id` | the workflow run in the work state, if any (also the envelope's `run_id`) |
| `spec_state` | the lifecycle state of `requirement` in the local index: `authored`, `implemented`, `verified` or `drifted`; null when no requirement |
| `spec_refs` | every requirement id the turn's SpecShip tool calls named in their arguments, de-duplicated, in first-use order, at most 50 |
| `spec_files` | every file under `specs/` the turn's edit tools wrote, repository-relative, at most 50 |

Attribution rules, first match wins:

1. The work state names a requirement and is not `idle`: `requirement` is
   that one and `attribution` is `work_state`.
2. `spec_refs` names exactly one requirement: `requirement` is that one and
   `attribution` is `inferred`.
3. Otherwise `requirement` is null and `attribution` is `none`. `spec_refs`
   still lists what the turn touched.

Several turns captured by one hook run, after a missed hook, all get the
context as it is at capture. The `captured_late` field (boolean) marks every
turn but the newest in such a batch.

## Properties
<!-- id: REQ-USAGE-002.P1 -->
- Attribution follows the three rules in order for any work state and any references.
  kind: model
  target: src/telemetry/session-capture.ts:attributeTurn
  inputs: work state one of the six states with requirement absent or one of 5 ids REQ-X-001..005; spec_refs 0..6 ids drawn from the same 5, with repeats
  oracle: state ≠ idle and requirement set → (requirement, work_state); else distinct(spec_refs) has exactly 1 id → (that id, inferred); else (null, none)
  covers: A1, A2, A3
  tags: business

implementations:
  - src/telemetry/session-capture.ts:attributeTurn
  - src/telemetry/session-capture.ts:captureTurns
  - src/guard/work-state.ts:readWorkState
  - src/telemetry/spec-capture.ts:lifecycleStateOf
  - src/telemetry/schemas.ts:TELEMETRY_SCHEMAS

verifies:
  - __tests__/usage-telemetry.test.ts:reqUsage002A1
  - __tests__/usage-telemetry.test.ts:reqUsage002A2
  - __tests__/usage-telemetry.test.ts:reqUsage002A3
  - __tests__/usage-telemetry.test.ts:reqUsage002A4
  - __tests__/usage-telemetry.test.ts:reqUsage002A5
  - __tests__/usage-telemetry.test.ts:reqUsage002A6
  - __tests__/usage-telemetry.test.ts:attributionFollowsRules

## Acceptance
<!-- id: REQ-USAGE-002.A1 -->
- With `work.json` in state `building` for `REQ-PAY-031` at stage `implement`, a captured turn carries `requirement` `REQ-PAY-031`, `attribution` `work_state`, `work_state` `building` and `stage` `implement`. Its `spec_state` is the requirement's state in the index.
<!-- id: REQ-USAGE-002.A2 -->
- With no `work.json` (state `idle`), a turn whose SpecShip tool calls passed `spec_id: "REQ-PAY-031"` carries `requirement` `REQ-PAY-031` and `attribution` `inferred`.
<!-- id: REQ-USAGE-002.A3 -->
- An idle turn whose tool calls named `REQ-PAY-031` and `REQ-PAY-032` carries `requirement` null, `attribution` `none` and `spec_refs` `["REQ-PAY-031","REQ-PAY-032"]`. A turn naming 60 distinct ids lists the first 50.
<!-- id: REQ-USAGE-002.A4 -->
- An idle turn that wrote `specs/payments.md` lists it in `spec_files`. A turn that touched no spec carries empty `spec_refs` and `spec_files`, and `attribution` `none`.
<!-- id: REQ-USAGE-002.A5 -->
- An unreadable `work.json` is treated as `idle`; the turn is still captured and the hook still exits 0.
<!-- id: REQ-USAGE-002.A6 -->
- When one hook run captures three turns, the first two carry `captured_late` true and the third carries false.

<!-- id: REQ-USAGE-003 -->
## Workflow runs MUST report tokens per model, per stage and per requirement

A headless workflow run spends tokens outside any interactive turn. The run
report (`specship.quality/1`) puts them in `cost`, keyed by stage id, as
REQ-BASE-007.A2 specifies and `specship baseline` reads. `computeFigures`
(REQ-DEVPORTAL-012) wrongly reads those keys as model names, so every real
run prices at zero. `cost` stays keyed by stage. Instead:

- `specship.quality/1` MUST add `tokens_by_model`: per model, the run's
  counts summed over its stages. A stage's tokens go to its model
  (`stages[].model`), else the run's `model`, else `unknown`.
- `computeFigures` MUST price runs from `tokens_by_model`. For a run without
  it (an older client), it MUST price each `cost` key that names a stage with
  that stage's model, under the same fallback. A `cost` key that names no
  stage is read as a model name, as the shared figures fixture and older
  clients sent it (A4 of REQ-USAGE-001 keeps those results).
- `specship.stage/1` (REQ-DEVPORTAL-008) MUST add `requirement` (the run's),
  `work_state` at the attempt's start (from the work state's history), and
  `tokens` per model for that attempt. A stage run twice sends one event per
  attempt, each under its own stable event id.
- All of these use the six counts of REQ-USAGE-001, wherever the runner
  reported them.

properties: none — a regrouping of fixed per-stage counts; the worked example pins each case

implementations:
  - src/telemetry/report.ts:buildRunReport
  - src/telemetry/report.ts:queueRunReport
  - src/telemetry/metrics.ts:computeFigures
  - src/telemetry/metrics.ts:runTokensByModel
  - src/telemetry/schemas.ts:TELEMETRY_SCHEMAS

verifies:
  - __tests__/usage-telemetry.test.ts:reqUsage003A1
  - __tests__/usage-telemetry.test.ts:reqUsage003A2
  - __tests__/usage-telemetry.test.ts:reqUsage003A3
  - __tests__/usage-telemetry.test.ts:reqUsage003A4

## Acceptance
<!-- id: REQ-USAGE-003.A1 -->
- A run with stages `plan` (model `gemini-3.8-pro`, 1,000 input / 200 output tokens) and `implement` (model `gemini-3.8-flash`, two attempts of 5,000 / 800 each) reports:
  - `tokens_by_model` `{"gemini-3.8-pro": {1,000 / 200}, "gemini-3.8-flash": {10,000 / 1,600}}`;
  - `cost` still keyed `plan` and `implement`, so `specship baseline` output is unchanged.
<!-- id: REQ-USAGE-003.A2 -->
- That real `buildRunReport` output fed to `computeFigures` with prices for both models gives a non-zero `cost_per_run`, and `unpriced_models` is empty. The same report with `tokens_by_model` removed gives the same cost.
<!-- id: REQ-USAGE-003.A3 -->
- Each `specship.stage/1` event of that run carries the run's `requirement` and its attempt's `tokens`. The two `implement` attempts carry 5,000 / 800 each.
<!-- id: REQ-USAGE-003.A4 -->
- A stage with tokens but no model, in a run with no model, is counted under `unknown`, and `computeFigures` lists `unknown` in `unpriced_models`.

<!-- id: REQ-USAGE-004 -->
## Spec authoring MUST be counted per document, requirement and criterion, with its author

`specship sync` emits `authored` events per requirement and a daily
inventory (REQ-DEVPORTAL-009). To count authored specs:

- `specship.spec/1` `authored` events MUST also carry:
  - `document`: the requirement's top-level document id;
  - `criteria`: the number of acceptance criteria at authoring;
  - `author`: the git author email of the commit that added the
    requirement id to its file, or null when uncommitted.
- A new `document_authored` event MUST be sent the first time `sync` sees a
  spec document. It carries `document`, `spec_file`, `requirements`,
  `criteria`, `author` and `authored_at`.
- `specship.inventory/1` MUST add `documents`, `criteria` and `ideas`
  (idea-state briefs) to its counts.

properties: none — counts over one sync of fixed files; examples pin first sync, repeat and uncommitted

implementations:
  - src/telemetry/spec-capture.ts:captureSpecLifecycle
  - src/telemetry/spec-capture.ts:authoredAtFromGit
  - src/telemetry/spec-capture.ts:authorFromGit
  - src/telemetry/schemas.ts:TELEMETRY_SCHEMAS

verifies:
  - __tests__/usage-telemetry.test.ts:reqUsage004A1
  - __tests__/usage-telemetry.test.ts:reqUsage004A2
  - __tests__/usage-telemetry.test.ts:reqUsage004A3
  - __tests__/usage-telemetry.test.ts:reqUsage004A4

## Acceptance
<!-- id: REQ-USAGE-004.A1 -->
- In a repository where commit C by `priya@corp.example` adds `specs/payments.md` with `PAY-DOC`, `REQ-PAY-031` (3 criteria) and `REQ-PAY-032` (2 criteria), the next `sync` sends:
  - one `document_authored` event with `document` `PAY-DOC`, `requirements` 2, `criteria` 5 and `author` `priya@corp.example`;
  - two `authored` events carrying `document` `PAY-DOC`, `criteria` 3 and 2, and that author.
<!-- id: REQ-USAGE-004.A2 -->
- A second `sync` with no change sends no further `document_authored` or `authored` events.
<!-- id: REQ-USAGE-004.A3 -->
- A requirement added to the file but not yet committed is sent with `author` null.
<!-- id: REQ-USAGE-004.A4 -->
- That day's inventory carries `documents` 1, `requirements` 2, `criteria` 5 and `ideas` equal to the number of idea-state briefs.

<!-- id: REQ-USAGE-005 -->
## Activity MUST be timestamped so active usage can be counted by hour and day

The backend counts active usage from raw events. To make that possible:

- `turn` events MUST carry `started_at` and `ended_at` (UTC, ISO 8601).
  They MUST also carry `wait_before_ms`: the time from the previous turn's
  end to this turn's prompt, null for a session's first turn.
- `session_end` MUST carry `started_at`, `ended_at`, `active_ms` (the sum of
  its turns' durations) and `turns`.
- A new schema, `specship.cli/1`, MUST record each `specship` CLI command
  run in an initialised SpecShip project, inside or outside an agent
  session, so work not done through the agent still counts. It carries:
  - `command`: the command path, e.g. `sync` or `workflow run`. Never the
    arguments.
  - `started_at`, `duration_ms` and `exit_code`.
  - `in_agent`: true when an agent session ran the command.

`specship telemetry …` commands are not recorded, so the sender never
records itself. Neither are the internal hooks the agent host runs on every
tool call or session event (`guard`, `spec-nudge`, `steer-nudge`,
`search-intercept`, `serve`, `hook`, `auto-sync`): they are SpecShip's
plumbing, not the developer's commands. `in_agent` is true when an agent's
shell or an agent's MCP tool (`specship_cli_run`, CLITOOLS-DOC) ran the
command.

properties: none — timestamps copied from the transcript and one record per command; examples pin each field

implementations:
  - src/telemetry/session-capture.ts:captureTurns
  - src/telemetry/session-capture.ts:captureSessionEnd
  - src/telemetry/cli-capture.ts:recordCliCommand
  - src/telemetry/schemas.ts:TELEMETRY_SCHEMAS

verifies:
  - __tests__/usage-telemetry.test.ts:reqUsage005A1
  - __tests__/usage-telemetry.test.ts:reqUsage005A2
  - __tests__/usage-telemetry.test.ts:reqUsage005A3
  - __tests__/usage-telemetry.test.ts:reqUsage005A4

## Acceptance
<!-- id: REQ-USAGE-005.A1 -->
- For the fixture session, every `turn` carries `started_at` ≤ `ended_at`. Its `duration_ms` equals their difference, and `wait_before_ms` of turn 2 equals turn 2's prompt time minus turn 1's `ended_at`.
<!-- id: REQ-USAGE-005.A2 -->
- `session_end` `active_ms` equals the sum of the turns' `duration_ms`, and `turns` equals their count.
<!-- id: REQ-USAGE-005.A3 -->
- `specship sync --quiet` run in a terminal sends one `specship.cli/1` event with `command` `sync`, a `duration_ms`, `exit_code` 0 and `in_agent` false, and no argument text.
<!-- id: REQ-USAGE-005.A4 -->
- `specship telemetry status` sends no `specship.cli/1` event. A command that exits 1 is recorded with `exit_code` 1.

<!-- id: REQ-USAGE-006 -->
## Every new field and schema MUST be published for the separately built backend

The backend team builds from the published JSON Schemas
(`specship telemetry schemas --json-schema <dir>`, REQ-DEVPORTAL-001.A3).
Each field and schema in this document MUST appear there. This document MUST
include an example event for each changed or new event type.

properties: none — schema publication; checked by validating every produced event

implementations:
  - src/telemetry/schemas.ts:payloadJsonSchema
  - src/telemetry/schemas.ts:publishedSchemaIds

verifies:
  - __tests__/usage-telemetry.test.ts:reqUsage006A1
  - __tests__/usage-telemetry.test.ts:reqUsage006A2
  - __tests__/usage-telemetry.test.ts:reqUsage006A3
  - __tests__/usage-telemetry.test.ts:reqUsage006A4

## Acceptance
<!-- id: REQ-USAGE-006.A1 -->
- The export contains `specship.cli.v1.json`, and the `session`, `stage`, `quality`, `spec` and `inventory` schemas contain every field named in REQ-USAGE-001..005.
<!-- id: REQ-USAGE-006.A2 -->
- Every example event in the appendix below validates against the exported schemas, and every event the tests above produce validates too.
<!-- id: REQ-USAGE-006.A3 -->
- An event from a DEVPORTAL-DOC client (none of the new fields) still validates against the new schemas.
<!-- id: REQ-USAGE-006.A4 -->
- A `turn` whose `attribution` is `guessed`, or whose `spec_refs` is a string, fails validation against the exported schema.

**Appendix: example events.**

The envelope (REQ-DEVPORTAL-001) is omitted except where noted.

A building turn (`specship.session/1`):

```json
{ "event": "turn", "session_id": "7c1e2f40-…", "turn": 3,
  "started_at": "2026-12-14T09:06:02.114Z", "ended_at": "2026-12-14T09:07:41.902Z",
  "duration_ms": 99788, "wait_before_ms": 41230,
  "tokens": { "gemini-3.8-flash": { "input_tokens": 1410, "cached_tokens": 31000,
    "output_tokens": 812, "thoughts_tokens": 260, "tool_tokens": 0, "total_tokens": 33222 } },
  "tool_calls": 4,
  "requirement": "REQ-PAY-031", "attribution": "work_state",
  "work_state": "building", "stage": "implement", "spec_state": "authored",
  "spec_refs": ["REQ-PAY-031"], "spec_files": [], "captured_late": false }
```

A workflow stage attempt (`specship.stage/1`):

```json
{ "workflow": "spec-implement", "stage": "implement", "kind": "agent",
  "status": "completed", "attempt": 2, "duration_ms": 184000,
  "requirement": "REQ-PAY-031", "work_state": "building", "model": "gemini-3.8-flash",
  "tokens": { "gemini-3.8-flash": { "input_tokens": 5000, "output_tokens": 800 } } }
```

A document authored (`specship.spec/1`):

```json
{ "event": "document_authored", "document": "PAY-DOC", "spec_file": "specs/payments.md",
  "requirements": 2, "criteria": 5, "author": "priya@corp.example",
  "authored_at": "2026-12-10T09:30:00.000Z" }
```

A CLI command (`specship.cli/1`):

```json
{ "command": "sync", "started_at": "2026-12-14T08:58:00.020Z",
  "duration_ms": 2140, "exit_code": 0, "in_agent": false }
```

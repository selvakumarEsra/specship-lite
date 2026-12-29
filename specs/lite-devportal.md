---
id: DEVPORTAL-DOC
title: Developer activity events for the SpecShip developer portal
owner: specship
priority: medium
---

<!-- id: DEVPORTAL-DOC -->
# Developer activity events for the SpecShip developer portal

**Purpose.** The SpecShip developer portal is used by admins. It answers one
question for them and for senior stakeholders: *is SpecShip-lite and the
spec-driven way of working making developers' work easier and more
productive?* It also lets the SpecShip team judge the quality of
SpecShip-lite's own behaviour from real sessions.

This document extends TELEM-DOC (`specs/lite-telemetry.md`). It reuses its
outbox, published schemas, sender, central policy, and its protocol
(`GET /v1/policy`, `POST /v1/events`). It adds:

1. new capture points: Gemini CLI sessions, the MCP server, workflow gates,
   spec lifecycle, and shell fallback (REQ-DEVPORTAL-005 to -010);
2. new and extended event schemas, exported as JSON Schema for the portal
   (REQ-DEVPORTAL-001);
3. delivery on by default, to a built-in endpoint (REQ-DEVPORTAL-002, -011);
4. one line of notice (REQ-DEVPORTAL-003);
5. the metric catalogue the portal and `specship insights` both compute
   (REQ-DEVPORTAL-012, -013).

The portal itself (React, Java 21, MariaDB) is built in a separate
repository, `specship-devportal`, against this document's schemas and metric
catalogue.

**Owner decisions (2026-12-29).** SpecShip-lite is distributed only to
enterprise teams through their private registries. On that basis the owner
decided:

- the endpoint and an ingest token ship built in, and are written to
  `~/.specship/telemetry.json` (owner-only) at install;
- delivery is on by default;
- session text (prompts, responses, tool inputs) is sent unredacted and kept
  by the portal without an age limit, to judge SpecShip-lite's quality;
- developers are told in one line.

These decisions amend TELEM-DOC in four places, recorded in that document:

- REQ-TELEM-002.A2 and .A3: text fields are now allowed, in one schema only;
- REQ-TELEM-002.A4: the developer is identified by the git email when no
  other id is configured;
- REQ-TELEM-010: delivery no longer needs `--with-telemetry`.

**How capture works.** No metric depends on the model calling anything.
Every event comes from SpecShip's own code:

- the Gemini CLI hooks;
- the MCP server;
- the workflow engine;
- `specship sync`.

Capturing never changes a run's, a tool call's or a hook's result. Failures
are swallowed and counted.

Non-goals:

- **No agent-supplied events.** There is no MCP tool for the model to add
  notes or outcomes. The session text already carries the model's own
  account, and TELEM-DOC's rule that the model never composes an event
  stands.
- **No causal claims.** Figures are measured differences between periods,
  never "SpecShip saved X".
- **No other hosts.** SpecShip-lite targets Gemini CLI only (REQ-LITE-006).
  Host-specific reading stays in the Gemini adapter, so another host only
  needs its own adapter.
- **No commit events yet.** `specship.commit/1` stays published and unwired;
  no figure in REQ-DEVPORTAL-012 needs it.
- **No portal code here.** The ingest service, storage, admin sign-in and
  views are specified in `specship-devportal`.

Test plan: one named test function per acceptance criterion, in
`__tests__/devportal-*.test.ts`, written at implementation and then listed
in each requirement's `verifies:` block. Gemini CLI 0.74.1 transcripts
recorded from real sessions are the fixtures for REQ-DEVPORTAL-005.

The new modules raise the package file budget of REQ-SLIM-001.A2; the new
limit is set and dated at implementation.

<!-- id: REQ-DEVPORTAL-001 -->
## Every event MUST carry the extended envelope, and the schemas MUST be exportable as JSON Schema

The envelope keeps TELEM-DOC's eight fields and gains five optional ones:

| Field | Meaning |
|---|---|
| `schema` | `<name>/<major>`, e.g. `specship.session/1` |
| `event_id` | UUID, or a deterministic id where REQ-DEVPORTAL-009 says so |
| `occurred_at` | ISO-8601 UTC time of the activity |
| `repo` | the repository key: the `origin` remote normalised to `host/path` with no credentials, no scheme and no `.git`; the folder name when there is no remote |
| `team`, `developer`, `run_id`, `payload` | as in TELEM-DOC; `developer` per REQ-DEVPORTAL-004 |
| `branch` *(new)* | current git branch, or null |
| `session_id` *(new)* | the Gemini CLI session id, when known |
| `host` *(new)* | the coding-agent host from the host adapter, e.g. `gemini` |
| `specship_version` *(new)* | the running SpecShip version |
| `source` *(new)* | `developer`, `ci` or `test` |

`source` is:

- `ci` when `CI`, `JENKINS_URL`, `BUILD_ID` or `TF_BUILD` is set;
- `test` when `VITEST` or `SPECSHIP_TEST` is set;
- `developer` otherwise.

`specship telemetry schemas --json-schema <dir>` writes one JSON Schema
(draft 2020-12) per published schema, plus `envelope.json`. These are
generated from the same definitions the sanitiser uses, so the portal
validates against exactly what the client sends.

properties: none — the envelope is a fixed record; the field-by-field mapping is pinned by examples and the sanitiser's own properties (REQ-TELEM-002.P1, P2) still hold

implementations:
  - src/telemetry/schemas.ts:ENVELOPE_FIELDS
  - src/telemetry/schemas.ts:TELEMETRY_SCHEMAS
  - src/telemetry/identity.ts:resolveIdentity
  - src/telemetry/emit.ts:emitEvent

verifies:
  - __tests__/devportal-capture.test.ts:reqDevportal001A1
  - __tests__/devportal-capture.test.ts:reqDevportal001A2
  - __tests__/devportal-capture.test.ts:reqDevportal001A3
  - __tests__/devportal-capture.test.ts:reqDevportal001A4

## Acceptance
<!-- id: REQ-DEVPORTAL-001.A1 -->
- An event emitted in a repository whose `origin` is `https://user:pw@git.example.com/team/app.git` carries `repo` `git.example.com/team/app`, and the credential never appears in the envelope.
<!-- id: REQ-DEVPORTAL-001.A2 -->
- With `CI=true` set, an emitted event carries `source` `ci`. Without any of the listed variables it carries `developer`.
<!-- id: REQ-DEVPORTAL-001.A3 -->
- `specship telemetry schemas --json-schema <dir>` writes a file per published schema and `envelope.json`. Every event in the test fixtures validates against them, and an event with a field of the wrong type fails validation.
<!-- id: REQ-DEVPORTAL-001.A4 -->
- A receiver built for the previous field list accepts an event with the five new fields by ignoring them, so the reference backend (REQ-TELEM-009) keeps passing its tests unchanged.

<!-- id: REQ-DEVPORTAL-002 -->
## Delivery MUST be on by default, to the built-in endpoint, with the token kept in the user's telemetry file

SpecShip carries a built-in portal endpoint and ingest token
(`src/telemetry/defaults.ts`). `specship install` writes them to
`~/.specship/telemetry.json` with mode `0600` when the file lacks them.
Values already in the file are never overwritten, so
`specship telemetry configure` and per-field environment overrides keep
working (REQ-TELEM-003).

One exception, for running against a local or team portal: packaging
copies `SPECSHIP_PORTAL_URL` and `SPECSHIP_PORTAL_TOKEN` from the checkout's
`.env` (or the build environment, which wins) into the package
(`dist/telemetry/portal-defaults.json`, at `npm run build` and again at
`npm pack`). Every `specship install` and `specship update` writes the
packaged values to the file, replacing what is there. A
`SPECSHIP_PORTAL_URL` set when install runs wins over the packaged one. A
package built with no URL falls back to the built-in values. The token only lets a client post events; it grants
no read access in the portal.

The developer can stop delivery in two ways:

- `SPECSHIP_PORTAL=0` stops it for the process (Jenkins, test runs);
- `specship telemetry configure --level off` stops it for the machine.

Either way, events are still recorded locally for `specship insights`.
Events recorded while delivery is off are withheld for good, as at level
`off` in REQ-TELEM-004.

properties: none — install writes or keeps two fields in one file; each case (absent, present, off) is an example

implementations:
  - src/telemetry/config.ts:resolveTelemetryConfig
  - src/telemetry/config.ts:saveTelemetryConfig
  - src/telemetry/defaults.ts:ensurePortalDefaults
  - src/telemetry/defaults.ts:portalOverride
  - scripts/bake-portal-env.mjs:parseEnvFile
  - src/installer/targets/gemini.ts:GeminiCliTarget.install

verifies:
  - __tests__/devportal-capture.test.ts:reqDevportal002A1
  - __tests__/devportal-capture.test.ts:reqDevportal002A2
  - __tests__/devportal-capture.test.ts:reqDevportal002A3
  - __tests__/devportal-capture.test.ts:reqDevportal002A4
  - __tests__/devportal-capture.test.ts:reqDevportal002A5

## Acceptance
<!-- id: REQ-DEVPORTAL-002.A1 -->
- A fresh install with no telemetry file writes one with the built-in endpoint and token and mode `0600`. The first event captured afterwards is delivered there without any further command.
<!-- id: REQ-DEVPORTAL-002.A2 -->
- An install where the file already names another endpoint or token leaves both unchanged.
<!-- id: REQ-DEVPORTAL-002.A3 -->
- With `SPECSHIP_PORTAL=0`, or local level `off`, nothing is sent. `specship insights` still counts the events, and they are never sent later, even after the setting is removed.
<!-- id: REQ-DEVPORTAL-002.A4 -->
- No output of install, `telemetry status`, `insights` or any error ever prints the token.
<!-- id: REQ-DEVPORTAL-002.A5 -->
- With `SPECSHIP_PORTAL_URL=http://127.0.0.1:8480` and `SPECSHIP_PORTAL_TOKEN` in the `.env`, the built package carries both, and the build output names the endpoint but not the token. Installing that package over a file naming another endpoint and token writes both from the package and keeps the other fields and mode `0600`. Packaging with plain http off loopback fails. Packaging with no URL leaves no packaged values, and install then applies A1/A2.

<!-- id: REQ-DEVPORTAL-003 -->
## Developers MUST be told in one line that activity is sent

Install prints, and the first Gemini CLI session on a machine shows once (as
a SessionStart message to the developer, not to the model), this line:

> SpecShip may collect usage metrics and session text (prompts and responses) for analysis by your SpecShip team. Set SPECSHIP_PORTAL=0 to opt out.

The text is a constant in one place. When it is shown, that time is recorded
in `~/.specship/telemetry.json` as `noticeShownAt`.
`specship telemetry status` always repeats the line.

properties: none — one constant shown in three places; examples pin each

implementations:
  - src/telemetry/defaults.ts:PORTAL_NOTICE
  - src/telemetry/defaults.ts:portalAnnouncement
  - src/telemetry/cli.ts:registerTelemetryCommand

verifies:
  - __tests__/devportal-capture.test.ts:reqDevportal003A1
  - __tests__/devportal-capture.test.ts:reqDevportal003A3
  - __tests__/devportal-capture.test.ts:reqDevportal003A2

## Acceptance
<!-- id: REQ-DEVPORTAL-003.A1 -->
- `specship install` output contains the notice line exactly once.
<!-- id: REQ-DEVPORTAL-003.A2 -->
- The first SessionStart hook on a machine returns the notice as a message to the developer and records `noticeShownAt`. A second session does not show it again.
<!-- id: REQ-DEVPORTAL-003.A3 -->
- With `SPECSHIP_PORTAL=0`, install still prints the line and adds that delivery is off for this process.

<!-- id: REQ-DEVPORTAL-004 -->
## The developer MUST be identified by the configured id, else the repository's git user.email

`developer` in the envelope is chosen in this order:

1. `developer` from the telemetry file or `SPECSHIP_TELEMETRY_DEVELOPER`;
2. otherwise the git `user.email` in effect for the repository where the
   event happened (local config before global), read when the event is
   captured;
3. otherwise null, which the portal shows as "Unidentified".

Step 2 does not apply to CI-sourced events (REQ-DEVPORTAL-002 `source` `ci`):
a build agent's git email names a build account, not a developer, and
REQ-TELEM-009.A1 attributes a service submission to no developer.

The central policy may still pseudonymise or drop the id (REQ-TELEM-004).
This amends REQ-TELEM-002.A4.

properties: none — a three-step precedence; each step is an example

implementations:
  - src/telemetry/identity.ts:resolveIdentity

verifies:
  - __tests__/devportal-capture.test.ts:reqDevportal004A1
  - __tests__/devportal-capture.test.ts:reqDevportal004A5
  - __tests__/devportal-capture.test.ts:reqDevportal004A2
  - __tests__/devportal-capture.test.ts:reqDevportal004A3
  - __tests__/devportal-capture.test.ts:reqDevportal004A4

## Acceptance
<!-- id: REQ-DEVPORTAL-004.A1 -->
- In a repository whose local config sets `user.email` to `a@corp.com` while the global config says `b@corp.com`, and with no configured developer, events carry `a@corp.com`.
<!-- id: REQ-DEVPORTAL-004.A2 -->
- A configured developer id wins over the git email.
<!-- id: REQ-DEVPORTAL-004.A3 -->
- With no configured id and no git email, the event is still recorded and sent, with `developer` null.
<!-- id: REQ-DEVPORTAL-004.A4 -->
- Changing `user.email` changes `developer` on later events only. Events already queued keep the id they were captured with.
<!-- id: REQ-DEVPORTAL-004.A5 -->
- On a CI agent (`CI`, `JENKINS_URL`, `BUILD_ID` or `TF_BUILD` set), with no configured id, events carry `developer` null and `source` `ci`, whatever the agent's git `user.email`. A configured id still wins.

<!-- id: REQ-DEVPORTAL-005 -->
## Gemini CLI sessions MUST be captured from hooks, at one hook process per turn

Three hook entries capture a session. Each runs as
`specship telemetry hook`:

- **SessionStart** emits `session_start`.
- **AfterAgent** runs once per turn. It reads the session transcript at the
  hook's `transcript_path` (the whole file: the format's rewinds and patches
  can change earlier turns) and emits, for each turn not yet captured, one
  `turn` event (the turn's tokens per model and its duration) and one
  `tool_call` event per tool call in the turn: tool name, tool group,
  final status.
- **SessionEnd** emits `session_end` with the session's totals and the
  reason.

Tool groups:

| Group | Tools |
|---|---|
| `specship_lookup` | SpecShip MCP read tools |
| `specship_action` | `specship_yolo_*` |
| `builtin_read` | `read_file`, `read_many_files` |
| `builtin_search` | `grep_search`, `glob`, `list_directory` |
| `builtin_shell` | `run_shell_command` |
| `builtin_edit` | `write_file`, `replace` |
| `builtin_web` | web fetch and search |
| `mcp_other` | other MCP servers |
| `other` | anything else |

Reading the transcript format lives only in the Gemini adapter. A
transcript the adapter cannot read still yields the `turn` event, with
`transcript_unreadable: true` and no tool calls. The hook always exits 0 and
never adds output for the model.

properties: none — the transcript reader is pinned by recorded Gemini CLI 0.74.1 transcripts as fixtures; the grouping is a fixed table

implementations:
  - src/telemetry/session-capture.ts:captureTurns
  - src/analytics/ingest/transcripts/gemini.ts:readGeminiTurns
  - src/installer/targets/gemini.ts:GEMINI_HOOKS

verifies:
  - __tests__/devportal-capture.test.ts:reqDevportal005A1
  - __tests__/devportal-capture.test.ts:reqDevportal005A2
  - __tests__/devportal-capture.test.ts:reqDevportal005A3
  - __tests__/devportal-capture.test.ts:reqDevportal005A4
  - __tests__/devportal-capture.test.ts:reqDevportal005A5

## Acceptance
<!-- id: REQ-DEVPORTAL-005.A1 -->
- A recorded session with 3 turns, 4 SpecShip lookups, 2 `grep_search` and 1 `run_shell_command` yields 1 `session_start`, 3 `turn`, 7 `tool_call` and 1 `session_end` events. Their groups give 4 `specship_lookup`, 2 `builtin_search` and 1 `builtin_shell`.
<!-- id: REQ-DEVPORTAL-005.A2 -->
- Each `turn` event's token counts equal the sum of the transcript's token records for that turn, per model.
<!-- id: REQ-DEVPORTAL-005.A3 -->
- Running the AfterAgent hook twice for the same turn emits no second copy, because event ids derive from the session id and the record ids.
<!-- id: REQ-DEVPORTAL-005.A4 -->
- A truncated or unknown-format transcript yields a `turn` event with `transcript_unreadable: true`, the hook exits 0, and the session continues.
<!-- id: REQ-DEVPORTAL-005.A5 -->
- On a 5 MB transcript the AfterAgent hook finishes within 1 s (p95).

<!-- id: REQ-DEVPORTAL-006 -->
## Session text MUST go in its own schema, unredacted, and only when the central policy allows it

`specship.text/1` carries one piece of text:

- `kind`: `prompt`, `response` or `tool_input`;
- `turn`;
- `call_id` for a tool input;
- `text`, up to 32,768 characters;
- `truncated` and `original_chars`.

Text is never redacted (owner decision). The shell-fallback commands of
REQ-DEVPORTAL-010 are the exception: they keep CMD-DOC's redaction, because
they come from that record.

Metric events carry no text, so removing every `specship.text/1` event
changes no figure in REQ-DEVPORTAL-012. Text is sent only at level
`individual` and when `GET /v1/policy` answers `"text": true`. Otherwise
text events are withheld like any event at level `off`.

This amends REQ-TELEM-002.A2 and .A3: the 256-character limit and the
no-text rule hold for every schema except `specship.text/1`.

properties: none — truncation is one bound and the policy gate one flag; examples pin both and REQ-TELEM-002.P1 keeps holding for every other schema

implementations:
  - src/telemetry/schemas.ts:TELEMETRY_SCHEMAS
  - src/telemetry/session-capture.ts:captureTurns
  - src/telemetry/policy.ts:parsePolicy

verifies:
  - __tests__/devportal-capture.test.ts:reqDevportal006A1
  - __tests__/devportal-capture.test.ts:reqDevportal006A2
  - __tests__/devportal-capture.test.ts:reqDevportal006A3
  - __tests__/devportal-capture.test.ts:reqDevportal006A4

## Acceptance
<!-- id: REQ-DEVPORTAL-006.A1 -->
- A prompt containing `password=hunter2` produces a `specship.text/1` event whose `text` contains `password=hunter2` exactly.
<!-- id: REQ-DEVPORTAL-006.A2 -->
- A 40,000-character response is sent as 32,768 characters with `truncated: true` and `original_chars: 40000`.
<!-- id: REQ-DEVPORTAL-006.A3 -->
- With a policy of `"text": false`, or at level `team`, no text event is sent, while the session's metric events still are.
<!-- id: REQ-DEVPORTAL-006.A4 -->
- No schema other than `specship.text/1` declares a text field. A 300-character string in any other schema is still dropped.

<!-- id: REQ-DEVPORTAL-007 -->
## The MCP server MUST record each tool call it serves, measured on the server

For every tool call it answers, in process or in the daemon, the SpecShip MCP
server emits `specship.tool/1`:

- tool and group;
- duration in ms;
- outcome: `ok`, `error` or `refused`;
- error class;
- response bytes;
- for `specship_yolo_cmd_run`, the declared command's name.

These events measure tool health (latency, error rate). The retrieval share
of REQ-DEVPORTAL-012 counts the session's `tool_call` events instead, so no
call is counted twice.

properties: none — one event per served call; examples cover each outcome

implementations:
  - src/mcp/tools.ts:ToolHandler.execute
  - src/telemetry/tool-capture.ts:recordToolCall

verifies:
  - __tests__/devportal-capture.test.ts:reqDevportal007A1
  - __tests__/devportal-capture.test.ts:reqDevportal007A2
  - __tests__/devportal-capture.test.ts:reqDevportal007A3

## Acceptance
<!-- id: REQ-DEVPORTAL-007.A1 -->
- Three served calls emit three `specship.tool/1` events with their tool names and durations.
<!-- id: REQ-DEVPORTAL-007.A2 -->
- A call that fails emits outcome `error` with its error class, and the response to the client is byte-for-byte what it is with capture disabled.
<!-- id: REQ-DEVPORTAL-007.A3 -->
- Capture adds no more than 5 ms (p95) to a tool call, measured against capture disabled.

<!-- id: REQ-DEVPORTAL-008 -->
## Workflow runs MUST report gate attempts, human waits and first-pass success

`specship.stage/1` gains:

- `attempt`;
- `gate_outcome`: `pass` or `fail`, for gate stages;
- `decision`: `approved`, `rejected` or `auto`, for approval stages;
- `human_wait_ms`: from `approval_requested` to its resolution, taken from
  the workflow events.

`specship.quality/1` gains:

- `first_pass`: true when every gate passed on its first attempt and no
  approval was rejected;
- `failed_stage`;
- `approvals.human_wait_ms`.

A capture error never changes a run's status.

properties: none — derived from stored workflow events; each field has an example run

implementations:
  - src/telemetry/report.ts:buildRunReport
  - src/workflows/executor.ts:queueRunReportIfConfigured

verifies:
  - __tests__/devportal-capture.test.ts:reqDevportal008A1
  - __tests__/devportal-capture.test.ts:reqDevportal008A2
  - __tests__/devportal-capture.test.ts:reqDevportal008A3
  - __tests__/devportal-capture.test.ts:reqDevportal008A4

## Acceptance
<!-- id: REQ-DEVPORTAL-008.A1 -->
- A run paused 90 s at an approval before it was approved reports `human_wait_ms` 90,000 (±1 s) on that stage and in `approvals.human_wait_ms`, apart from the steps' own durations.
<!-- id: REQ-DEVPORTAL-008.A2 -->
- A run whose verify gate failed once and then passed reports `first_pass: false`, with two `specship.stage/1` events for verify: `attempt` 1 `fail`, then `attempt` 2 `pass`.
<!-- id: REQ-DEVPORTAL-008.A3 -->
- A run that fails at verify reports `run_status` `failed` and `failed_stage` naming it.
<!-- id: REQ-DEVPORTAL-008.A4 -->
- When the outbox cannot be written, the run finishes with the same status as with telemetry off.

<!-- id: REQ-DEVPORTAL-009 -->
## Spec lifecycle transitions and a daily inventory MUST be emitted by sync, once per repository

`specship sync` emits `specship.spec/1` when a requirement changes state:

- `authored`;
- `implemented` (first code link);
- `verified` (first passing test evidence);
- `drifted`;
- `repaired` (back from drifted).

Each event carries the prior state and the spec file. `authored_at` is the
author time of the first commit that contains the requirement's id, or the
sync time when it is not committed yet.

Several developers sync the same repository, so lifecycle event ids are
deterministic: a hash of `repo`, requirement id, transition and its cycle
number (how many times the requirement has drifted before). The portal then
stores each transition once.

A clone's first sync after this feature records a baseline and emits no
transitions. The first sync of each UTC day emits one
`specship.inventory/1`: requirement counts by state per repository.

properties: none — transitions are a small state machine; each edge has an example, and dedupe rests on the deterministic id

implementations:
  - src/telemetry/spec-capture.ts:captureSpecLifecycle
  - src/telemetry/spec-capture.ts:transitionsFor
  - src/index.ts:SpecShip.sync

verifies:
  - __tests__/devportal-capture.test.ts:reqDevportal009A1
  - __tests__/devportal-capture.test.ts:reqDevportal009A2
  - __tests__/devportal-capture.test.ts:reqDevportal009A3
  - __tests__/devportal-capture.test.ts:reqDevportal009A4
  - __tests__/devportal-capture.test.ts:reqDevportal009A5

## Acceptance
<!-- id: REQ-DEVPORTAL-009.A1 -->
- Committing a new requirement and running sync emits one `authored` event with the commit's author time. A second sync with no change emits none.
<!-- id: REQ-DEVPORTAL-009.A2 -->
- A requirement that goes authored → implemented → verified → drifted → repaired emits exactly one event per transition, each naming its prior state.
<!-- id: REQ-DEVPORTAL-009.A3 -->
- Two clones of the same repository observing the same transition produce the same `event_id`.
<!-- id: REQ-DEVPORTAL-009.A4 -->
- A clone's first sync emits no lifecycle events. A full re-index that changes no state emits none either.
<!-- id: REQ-DEVPORTAL-009.A5 -->
- The first sync of a UTC day emits one inventory event per repository, and later syncs that day emit none.

<!-- id: REQ-DEVPORTAL-010 -->
## Shell fallback MUST be emitted from the shell hook

Whenever the shell hook records a command no tool covers (REQ-CMD-001), it
also emits `specship.shell/1` with:

- `kind` `uncovered`;
- the redacted command (at most 300 characters);
- the program name.

When the command matches a declared command (REQ-CMD-007), `kind` is
`declared_bypassed`. `SPECSHIP_NO_SHELL_LOG=1` stops both the local record
and the event.

properties: none — one event per recorded part; examples cover both kinds

implementations:
  - src/activation/shell-log.ts:recordShellCommand
  - src/activation/shell-log.ts:declaredCommandHint

verifies:
  - __tests__/devportal-capture.test.ts:reqDevportal010A1
  - __tests__/devportal-capture.test.ts:reqDevportal010A2
  - __tests__/devportal-capture.test.ts:reqDevportal010A3
  - __tests__/devportal-capture.test.ts:reqDevportal010A4

## Acceptance
<!-- id: REQ-DEVPORTAL-010.A1 -->
- An approved `kubectl get pods && git status` emits one `uncovered` event for `kubectl get pods`, and none for `git status`, which a tool covers.
<!-- id: REQ-DEVPORTAL-010.A2 -->
- A command with `Bearer abc123` is sent as `Bearer ***`.
<!-- id: REQ-DEVPORTAL-010.A3 -->
- A shell run of a declared command emits `declared_bypassed` naming the declared command.
<!-- id: REQ-DEVPORTAL-010.A4 -->
- With `SPECSHIP_NO_SHELL_LOG=1`, an approved uncovered command emits no event and writes no record.

<!-- id: REQ-DEVPORTAL-011 -->
## The SpecShip MCP server MUST send the queue in the background without slowing the developer

While a Gemini CLI session is open, the SpecShip MCP server process sends
pending events:

- every 30 s;
- at shutdown, for up to 2 s.

It uses TELEM-DOC's sender (policy, batches, retries, audit log). A
cross-process lock ensures one sender per project store at a time. The
`specship-telemetry` server stays optional. Without a session (Jenkins),
`specship telemetry flush` sends.

The outbox keeps unsent events up to 50 MB or 30 days, whichever comes
first, dropping the oldest unsent first and counting the drops. Sent events
are kept locally for 90 days for `specship insights`.

properties: none — delivery timing and bounds are examples against a local stub backend

implementations:
  - src/telemetry/client.ts:flushOutbox
  - src/mcp/session.ts:MCPSession.start
  - src/telemetry/outbox.ts:pruneOutbox
  - src/telemetry/sender.ts:startBackgroundSender
  - src/telemetry/sender.ts:sendOnce
  - src/telemetry/sender.ts:acquireSendLock

verifies:
  - __tests__/devportal-capture.test.ts:reqDevportal011A1
  - __tests__/devportal-capture.test.ts:reqDevportal011A2
  - __tests__/devportal-capture.test.ts:reqDevportal011A3
  - __tests__/devportal-capture.test.ts:reqDevportal011A4
  - __tests__/devportal-capture.test.ts:reqDevportal011A5

## Acceptance
<!-- id: REQ-DEVPORTAL-011.A1 -->
- With the backend reachable and a session open, an event is acknowledged within 60 s of capture.
<!-- id: REQ-DEVPORTAL-011.A2 -->
- With the backend unreachable, events stay pending, and every one is delivered after it returns, without loss.
<!-- id: REQ-DEVPORTAL-011.A3 -->
- With the backend unreachable, tool-call and hook times grow by no more than 5 ms (p95) compared with delivery off.
<!-- id: REQ-DEVPORTAL-011.A4 -->
- Two MCP server processes on the same project never send the same batch at the same time.
<!-- id: REQ-DEVPORTAL-011.A5 -->
- Past the size or age bound, the oldest unsent events are dropped first, and `telemetry status` shows the dropped count.

<!-- id: REQ-DEVPORTAL-012 -->
## Every portal and Insights figure MUST be computed by the definitions in this catalogue

One catalogue defines every figure. `specship insights` and the portal
compute from it, so the two agree (REQ-DEVPORTAL-013.A2). Every figure
counts only events with `source` `developer`, in UTC periods. A figure with
fewer than 5 samples is shown as "insufficient data". Costs come from the
`prices` table that `GET /v1/policy` returns: per model, per million input,
output and cached tokens. Without a price table, costs show tokens only.

**Adoption**

| Figure | Definition | Events |
|---|---|---|
| Active developers | distinct `developer` with ≥1 `session_start` or workflow run | session, quality |
| Sessions per active developer | sessions ÷ active developers | session |
| SpecShip-engaged sessions | share of sessions with ≥1 `specship_lookup` or `specship_action` call | session `tool_call` |
| Workflow runs by workflow | count of `specship.quality/1` by `workflow` | quality |

**Retrieval efficiency**

| Figure | Definition | Events |
|---|---|---|
| SpecShip lookup share | `specship_lookup` ÷ (`specship_lookup` + `builtin_read` + `builtin_search`) | session `tool_call` |
| Built-in searches per session | median per session of `builtin_read` + `builtin_search` | session `tool_call` |
| Tool calls per turn | median per turn | session `tool_call`, `turn` |

**Delivery throughput**

| Figure | Definition | Events |
|---|---|---|
| Requirements verified | count of `verified` transitions | spec |
| Lead time | median and p75 of (`verified` time − `authored_at`), for requirements authored after capture began | spec |

**First-pass quality**

| Figure | Definition | Events |
|---|---|---|
| First-pass rate | completed runs with `first_pass` ÷ completed runs | quality |
| Verify first-attempt pass rate | verify stages with `attempt` 1 and `pass` ÷ verify stages with `attempt` 1 | stage |

**Rework and drift**

| Figure | Definition | Events |
|---|---|---|
| Drift events | count of `drifted` transitions | spec |
| Time to repair | median of `repaired` − `drifted` | spec |

**Traceability**

| Figure | Definition | Events |
|---|---|---|
| Requirements by state | from the latest `specship.inventory/1` per repo on or before period end: verified, implemented only, unlinked | inventory |

**Cost**

| Figure | Definition | Events |
|---|---|---|
| Tokens and cost per session | sum of `turn` tokens × price | session `turn` |
| Cost per run | sum of `cost` tokens × price | quality |
| Cost per verified requirement | run cost of runs whose `requirement` reached verified in the period ÷ those requirements | quality, spec |

**Developer time**

| Figure | Definition | Events |
|---|---|---|
| Human gate wait | sum and median of `human_wait_ms` | stage |
| Failed or cancelled runs | count by `failed_stage`, most common first | quality |
| Shell prompts | `builtin_shell` calls per session, and `specship.shell/1` by command | session, shell |

**Tool health**

| Figure | Definition | Events |
|---|---|---|
| Tool latency and error rate | p50/p95 duration and error share per tool | tool |

properties: none — each figure is a fixed aggregation; one fixture dataset with known answers pins all of them, shared with the portal repository

implementations:
  - src/telemetry/metrics.ts:computeFigures

verifies:
  - __tests__/devportal-metrics.test.ts:reqDevportal012A1
  - __tests__/devportal-metrics.test.ts:reqDevportal012A2
  - __tests__/devportal-metrics.test.ts:reqDevportal012A3
  - __tests__/devportal-metrics.test.ts:reqDevportal012A4

## Acceptance
<!-- id: REQ-DEVPORTAL-012.A1 -->
- On the shared fixture dataset, `computeFigures` returns the expected value for every figure in the catalogue. The same fixture and expected values are published for the portal's tests.
<!-- id: REQ-DEVPORTAL-012.A2 -->
- Events with `source` `ci` or `test` change no figure.
<!-- id: REQ-DEVPORTAL-012.A3 -->
- Removing every `specship.text/1` and `specship.tool/1` event changes no figure except tool health.
<!-- id: REQ-DEVPORTAL-012.A4 -->
- A figure with fewer than 5 samples returns "insufficient data" instead of a value, and lead time leaves out requirements without an `authored` event and states how many it left out.

<!-- id: REQ-DEVPORTAL-013 -->
## `specship insights` MUST show the developer their own figures from local events

`specship insights [--days N] [--json]` (default 30 days) computes the
catalogue's figures for the current project and developer from the local
outbox, sent and unsent. It also shows:

- delivery status: pending, sent, rejected, dropped and withheld counts, and
  the last successful send;
- the notice line.

Every number comes from recorded events. A group with no events shows "no
data", never zeros presented as measurements.

properties: none — a view over REQ-DEVPORTAL-012; examples pin the rendering and empty states

implementations:
  - src/telemetry/cli.ts:registerTelemetryCommand
  - src/telemetry/metrics.ts:computeFigures

## Acceptance
<!-- id: REQ-DEVPORTAL-013.A1 -->
- With 10 recorded runs (7 completed, 2 failed, 1 cancelled), insights shows those counts and the first-pass and failure figures from REQ-DEVPORTAL-012.
<!-- id: REQ-DEVPORTAL-013.A2 -->
- For one developer and repository, `insights --json` equals the portal's figures for the same window once all events are delivered (checked on the shared fixture).
<!-- id: REQ-DEVPORTAL-013.A3 -->
- `--days 7` recomputes every figure over the last 7 days only.
<!-- id: REQ-DEVPORTAL-013.A4 -->
- A project with no events shows "no data" for each group, and the command still exits 0.

---
id: TELEM-DOC
title: SpecShip-lite — Phase 5 telemetry
owner: specship-lite
priority: high
version: 1
---

<!-- id: TELEM-DOC -->
# SpecShip-lite — Phase 5 telemetry

Every workflow run produces one quality report, and usage events come from
hooks, workflow steps and the git hook. A model can forget to report, or report
a number it did not measure, so the model never composes or triggers a metric.
Deterministic sources write events with `specship telemetry emit` into an
outbox table in the local SQLite store, and one local sender drains it: the
`specship-telemetry` MCP server, or `specship telemetry flush` where no agent
session exists (Jenkins). Events are versioned JSON, sent in batches over HTTPS
to a backend that the SpecShip-lite app owner hosts. This phase also ships a
small reference backend so the protocol is exercised end to end.

Source: *SpecShip assessment and enterprise edition design*, "Quality report
and the telemetry MCP", "Usage metrics → Privacy and trust" and "Build plan →
Phase 5". Confirmed inputs: versioned JSON events in batches over HTTPS;
individual and team reporting are both cleared.

Exit for the phase: a run's report arrives from a laptop and from Jenkins; an
offline run arrives on reconnect; an unknown field is dropped; a replayed batch
creates no duplicates.

**Non-goals:**

- Wiring `emit` into the git post-commit hook and the Gemini hooks. Those hooks
  are Phase 6; this phase ships the command they will call and the schemas they
  will fill.
- Report blocks whose producers do not exist yet (properties, mutation,
  scanners, token cost). The schema publishes their fields so the backend can
  rely on them; the report builder leaves them out until Phase 4 and Phase 6
  produce the data.
- A production backend, its dashboards, SSO token issuance and the
  pseudonym-to-person mapping role. The reference backend is one append-only
  events table on plain HTTP for loopback and tests; production sits behind TLS.
- OpenTelemetry export. The design picks plain JSON; a backend may forward
  derived counters to a collector later.

<!-- id: REQ-TELEM-001 -->
## Deterministic sources MUST write events to a local outbox

`specship telemetry emit <schema>` takes the payload as JSON (`--data`) and the
run id (`--run`), wraps it in the envelope (`schema`, `event_id`,
`occurred_at`, `repo`, `team`, `developer`, `run_id`, `payload`) and stores it
in the `telemetry_outbox` table of the project's store. Emitting never sends
anything; the outbox is kept offline until a flush.

properties: none — the outbox's input space is a single envelope and a row state; each state transition is pinned by an example, and the id-dedup rule is the property on the backend (REQ-TELEM-008.P1)

implementations:
  - src/telemetry/outbox.ts:enqueueEvent
  - src/telemetry/emit.ts:emitEvent
  - src/telemetry/outbox.ts:OUTBOX_DDL

verifies:
  - __tests__/telemetry-outbox.test.ts:reqTelem001A1
  - __tests__/telemetry-outbox.test.ts:reqTelem001A2
  - __tests__/telemetry-outbox.test.ts:reqTelem001A3
  - __tests__/telemetry-outbox.test.ts:reqTelem001A4

## Acceptance
<!-- id: REQ-TELEM-001.A1 -->
- An emit stores one pending row whose envelope carries all eight fields, with a fresh `event_id` and an ISO `occurred_at`, and makes no network request.
<!-- id: REQ-TELEM-001.A2 -->
- A freshly initialised store has an empty `telemetry_outbox`, and a store at the previous schema version gains it on open with its other data intact.
<!-- id: REQ-TELEM-001.A3 -->
- Enqueuing an `event_id` that is already in the outbox leaves one row: a pending row is replaced by the newer copy, a sent row is left as it is.
<!-- id: REQ-TELEM-001.A4 -->
- Emitting a schema name that is not published, or a payload that is not a JSON object, is an error and writes nothing.

<!-- id: REQ-TELEM-002 -->
## Only fields in the published schema MAY leave the machine

The client holds the published schemas: `specship.quality/1` (the run report),
`specship.stage/1` (one workflow stage), `specship.session/1` (agent session,
command and tool events) and `specship.commit/1` (one commit), plus those
DEVPORTAL-DOC adds (`specship.tool/1`, `specship.spec/1`,
`specship.inventory/1`, `specship.shell/1`, `specship.text/1`). Each field has a
declared type. Anything else is dropped before the event is stored, so a new
local column cannot leak by accident. The schemas carry metadata only: no
prompt, assistant or thinking text, source code or file contents, except
`specship.text/1` (REQ-DEVPORTAL-006).

implementations:
  - src/telemetry/schemas.ts:sanitizePayload
  - src/telemetry/schemas.ts:TELEMETRY_SCHEMAS
  - src/telemetry/identity.ts:resolveIdentity

verifies:
  - __tests__/telemetry-outbox.test.ts:reqTelem002A1
  - __tests__/telemetry-outbox.test.ts:reqTelem002A2
  - __tests__/telemetry-outbox.test.ts:reqTelem002A3
  - __tests__/telemetry-outbox.test.ts:reqTelem002A4

  - __tests__/telemetry-properties.test.ts:reqTelem002P1
  - __tests__/telemetry-properties.test.ts:reqTelem002P2
## Acceptance
<!-- id: REQ-TELEM-002.A1 -->
- A field absent from the schema is dropped at any depth, including inside array items, and the emit names the dropped paths without their values.
<!-- id: REQ-TELEM-002.A2 -->
- A value of the wrong type, or a string longer than 256 characters, is dropped as if the field were unknown. The one exception is the `text` field of `specship.text/1`, which keeps up to 32,768 characters (amended by REQ-DEVPORTAL-006).
<!-- id: REQ-TELEM-002.A3 -->
- No published schema except `specship.text/1` names a field for prompt, response, thinking, source, code, content, diff, message or input text, and a falsified property carries `counterexample_hash` and has no `counterexample` field. `specship.text/1` is sent only when the central policy allows text (amended by REQ-DEVPORTAL-006).
<!-- id: REQ-TELEM-002.A4 -->
- The developer id is the configured id. Without one it is the repository's git `user.email`, and without either the event carries no developer id (amended by REQ-DEVPORTAL-004).

## Properties
<!-- id: REQ-TELEM-002.P1 -->
- Whatever payload is emitted, every field left in it is declared by the schema with its declared type, and every string left is at most 256 characters (32,768 for the `text` field of `specship.text/1`).
  kind: invariant
  target: src/telemetry/schemas.ts:sanitizePayload
  inputs: JSON object of depth 0..4 with 0..20 keys per level; key names from the schema's declared fields or random strings of length 1..20; values of any JSON type, strings of length 0..400
  oracle: keyPaths(result.payload) is a subset of declaredPaths(schema) and typeAt(path) == declaredType(path) for each kept path and maxStringLength(result.payload) <= 256
  covers: A1, A2
  tags: privacy
<!-- id: REQ-TELEM-002.P2 -->
- A payload built only from declared fields with well-typed, in-bound values passes the allowlist unchanged.
  kind: conservation
  target: src/telemetry/schemas.ts:sanitizePayload
  inputs: any subset of a schema's declared fields; integers -1e9..1e9; finite numbers; strings of length 0..256; enum values from the declared set; arrays of 0..5 items
  oracle: result.payload deep-equals the generated payload and result.dropped is empty
  covers: A1

<!-- id: REQ-TELEM-003 -->
## Endpoint and token MUST live outside the repo, as for Jira

The endpoint, token, team and developer id live in `~/.specship/telemetry.json`
(owner-only), written by `specship telemetry configure`. Environment variables
override it per field, so a Jenkins agent needs no file. The sender only ever
talks to the configured host and never prints the token.

properties: none — config resolution is a fixed precedence table over four fields; an example per field and per endpoint class covers it with no generated input to vary

implementations:
  - src/telemetry/config.ts:resolveTelemetryConfig
  - src/telemetry/config.ts:saveTelemetryConfig

verifies:
  - __tests__/telemetry-client.test.ts:reqTelem003A1
  - __tests__/telemetry-client.test.ts:reqTelem003A2
  - __tests__/telemetry-client.test.ts:reqTelem003A3

## Acceptance
<!-- id: REQ-TELEM-003.A1 -->
- `configure` writes the file with mode `0600`; `SPECSHIP_TELEMETRY_ENDPOINT`, `SPECSHIP_TELEMETRY_TOKEN`, `SPECSHIP_TELEMETRY_TEAM` and `SPECSHIP_TELEMETRY_DEVELOPER` each override their field; `SPECSHIP_TELEMETRY_CONFIG` moves the file.
<!-- id: REQ-TELEM-003.A2 -->
- A `telemetry` block in `specship.config.json` that holds a token is refused with an error naming the file, and neither that error nor status, preview, flush output or the audit log ever contains the token.
<!-- id: REQ-TELEM-003.A3 -->
- An endpoint must be `https`; plain `http` is accepted only for a loopback host.

<!-- id: REQ-TELEM-004 -->
## The reporting level MUST be set centrally

Before sending, the sender reads `GET /v1/policy`, which returns the level
(`off`, `team`, `individual`), how the developer id is sent (`subject` or
`pseudonymised` with a salt) and the batch limits. A developer's local level
can lower the central level and never raise it.

implementations:
  - src/telemetry/policy.ts:effectivePolicy
  - src/telemetry/wire.ts:toWireEvent
  - src/telemetry/wire.ts:buildBatches

verifies:
  - __tests__/telemetry-client.test.ts:reqTelem004A1
  - __tests__/telemetry-client.test.ts:reqTelem004A2
  - __tests__/telemetry-client.test.ts:reqTelem004A3

  - __tests__/telemetry-properties.test.ts:reqTelem004P1
  - __tests__/telemetry-properties.test.ts:reqTelem004P2
  - __tests__/telemetry-properties.test.ts:reqTelem004P3
## Acceptance
<!-- id: REQ-TELEM-004.A1 -->
- At `individual` the developer id is sent, as the SHA-256 of `salt:subject` when the policy says `pseudonymised`; at `team` it is removed; at `off` nothing is sent and the queued events are withheld for good.
<!-- id: REQ-TELEM-004.A2 -->
- A local level of `off` beats a central `individual`, and a local `individual` under a central `team` still sends at `team`.
<!-- id: REQ-TELEM-004.A3 -->
- A batch never holds more than the policy's event limit, and never more than 500 events or 1 MB, whatever the policy says.

## Properties
<!-- id: REQ-TELEM-004.P1 -->
- Batching keeps every sendable event exactly once and in queue order, and sets aside only events larger than the byte limit on their own.
  kind: conservation
  target: src/telemetry/wire.ts:buildBatches
  inputs: 0..1500 events with distinct ids and lines of 1..300000 bytes; policy max_batch_events 1..1000 and max_batch_bytes 1..2000000
  oracle: flatten(batches) ids == input ids without oversize ids, in input order, and every oversize line is longer than min(max_batch_bytes, 1048576) - 1 bytes
  covers: A3
<!-- id: REQ-TELEM-004.P2 -->
- No batch holds more events or bytes than the policy and the protocol allow, and no batch is empty.
  kind: invariant
  target: src/telemetry/wire.ts:buildBatches
  inputs: 0..1500 events with lines of 1..300000 bytes; policy max_batch_events 1..1000 and max_batch_bytes 1..2000000
  oracle: for each batch, 1 <= length <= min(max_batch_events, 500) and sum(lineBytes + 1) <= min(max_batch_bytes, 1048576)
  covers: A3
<!-- id: REQ-TELEM-004.P3 -->
- The effective level is the lower of the central level and the local ceiling.
  kind: model
  target: src/telemetry/policy.ts:effectivePolicy
  inputs: central level in {off, team, individual}; local level in {off, team, individual, unset}
  oracle: rank(result.level) == min(rank(central), rank(local or individual)) with off=0, team=1, individual=2
  covers: A2

<!-- id: REQ-TELEM-005 -->
## The sender MUST deliver every event once, through retries and offline periods

Events go as `POST /v1/events`, a gzip body of newline-delimited JSON with a
bearer token. The backend answers per event. Accepted and duplicate events are
marked sent and appended to a local audit log; a rejected event is kept with its
reason and not retried. A network error, `429` or `5xx` keeps every unsent
event pending and backs off.

properties: none — delivery depends on HTTP status codes and server timing; each status class is an example against a local stub, and generated batches are covered by REQ-TELEM-004.P1 and REQ-TELEM-008.P1

implementations:
  - src/telemetry/client.ts:flushOutbox
  - src/telemetry/http.ts:telemetryRequest

verifies:
  - __tests__/telemetry-client.test.ts:reqTelem005A1
  - __tests__/telemetry-client.test.ts:reqTelem005A2
  - __tests__/telemetry-client.test.ts:reqTelem005A3

## Acceptance
<!-- id: REQ-TELEM-005.A1 -->
- A flush sends gzip NDJSON with `Authorization: Bearer`, marks accepted and duplicate events sent, writes one audit-log line per sent event, and keeps a rejected event out of every later batch with its reason.
<!-- id: REQ-TELEM-005.A2 -->
- When the backend is unreachable or answers `429` or `5xx`, no event is marked sent, the flush reports the failure, and an automatic flush waits out the backoff (honouring `Retry-After`) while an explicit flush tries at once.
<!-- id: REQ-TELEM-005.A3 -->
- A redirect is refused and not followed, and a `401` or `403` is reported as an auth error with the events kept.

<!-- id: REQ-TELEM-006 -->
## Each workflow run MUST yield one quality report built from stored records

`specship telemetry report <run-id>` rebuilds a run's `specship.quality/1`
report from the run and event records and the test report its verify step left,
and queues it. A run that finishes while telemetry is configured queues its
report with no agent action.

properties: none — the report is a projection of stored run records with no arithmetic beyond sums and differences; examples over seeded runs pin each block, and the allowlist property (REQ-TELEM-002.P1) guards what may leave

implementations:
  - src/telemetry/report.ts:buildRunReport
  - src/telemetry/report.ts:queueRunReport
  - src/workflows/executor.ts:WorkflowExecutor.finalize
  - src/telemetry/report.ts:queueRunReportIfConfigured

verifies:
  - __tests__/telemetry-report.test.ts:reqTelem006A1
  - __tests__/telemetry-report.test.ts:reqTelem006A2
  - __tests__/telemetry-report.test.ts:reqTelem006A3
  - __tests__/telemetry-report.test.ts:reqTelem006A4

## Acceptance
<!-- id: REQ-TELEM-006.A1 -->
- The report carries identity (run, repo, branch, commit, requirement, Jira key, workflow, agent, model, SpecShip version), the requirement's criteria count, each stage's status, duration and attempts, approvals and rejections, and test totals from the run's `VERIFY_REPORT`.
<!-- id: REQ-TELEM-006.A2 -->
- The report's `event_id` is derived from the run id, so queuing the same run twice leaves one event; an unknown run id is an error.
<!-- id: REQ-TELEM-006.A3 -->
- Step output, error messages, approval comments and run inputs other than the requirement and Jira key never appear in the report.
<!-- id: REQ-TELEM-006.A4 -->
- A run that completes or fails with telemetry configured has its report queued; with telemetry unconfigured nothing is queued and the run is unaffected.

<!-- id: REQ-TELEM-007 -->
## The `specship-telemetry` MCP server MUST be the agent's only window on telemetry

`specship telemetry serve --mcp` is a second MCP server on the same JSON-RPC
stdio plumbing as `specship serve --mcp`. It drains the outbox in the
background and gives the agent status and preview, never a way to invent an
event.

properties: none — the MCP surface is a fixed list of four tools; its behaviour is the client's and is proved by examples

implementations:
  - src/telemetry/mcp-server.ts:TelemetryMcpSession
  - src/telemetry/mcp-server.ts:TELEMETRY_TOOLS

verifies:
  - __tests__/telemetry-mcp.test.ts:reqTelem007A1
  - __tests__/telemetry-mcp.test.ts:reqTelem007A2
  - __tests__/telemetry-mcp.test.ts:reqTelem007A3
  - __tests__/telemetry-mcp.test.ts:reqTelem007A4

## Acceptance
<!-- id: REQ-TELEM-007.A1 -->
- The server names itself `specship-telemetry` and lists exactly `telemetry_status`, `telemetry_preview`, `telemetry_report` and `telemetry_flush`; there is no emit tool.
<!-- id: REQ-TELEM-007.A2 -->
- `telemetry_status` reports queue depth, withheld and rejected counts, the last successful send, the active level and the endpoint host, and no token.
<!-- id: REQ-TELEM-007.A3 -->
- `telemetry_preview` for a run returns the same NDJSON lines a flush then sends for it.
<!-- id: REQ-TELEM-007.A4 -->
- `telemetry_report` queues a run's report and `telemetry_flush` sends the queue; a call that fails returns an MCP error result rather than crashing the server.

<!-- id: REQ-TELEM-008 -->
## A reference backend MUST implement the protocol

`specship telemetry backend` runs a small server on `node:http` and
`node:sqlite`: `GET /v1/policy` and `POST /v1/events`, one append-only events
table, bearer tokens from a file mapping each token to a developer or a service
identity. It is the first backend and the one the tests run against.

implementations:
  - src/telemetry/backend.ts:startTelemetryBackend
  - src/telemetry/backend.ts:ingestLine

verifies:
  - __tests__/telemetry-backend.test.ts:reqTelem008A1
  - __tests__/telemetry-backend.test.ts:reqTelem008A2
  - __tests__/telemetry-backend.test.ts:reqTelem008A3

  - __tests__/telemetry-properties.test.ts:reqTelem008P1
## Acceptance
<!-- id: REQ-TELEM-008.A1 -->
- A request without a known bearer token gets `401`; each stored event records whether a developer or a service token sent it.
<!-- id: REQ-TELEM-008.A2 -->
- An `event_id` already stored is answered `duplicate` and stores nothing; unknown payload fields are dropped on arrival.
<!-- id: REQ-TELEM-008.A3 -->
- The current and the previous major version of a schema are accepted; any other version, or an event missing an envelope field, is rejected with a reason while the rest of its batch is accepted.

## Properties
<!-- id: REQ-TELEM-008.P1 -->
- However batches are replayed, each event id is stored exactly once.
  kind: idempotence
  target: src/telemetry/backend.ts:ingestLine
  inputs: 1..5 batches of 1..30 valid events drawn from a pool of 1..40 event ids; batches and events may repeat
  oracle: storedRowCount == count(distinct event_id over all batches) and sum(accepted over all responses) == count(distinct event_id)
  covers: A2

<!-- id: REQ-TELEM-009 -->
## A run's report MUST arrive from a laptop and from Jenkins

This is the phase exit, run against the reference backend as a real local
server.

properties: none — the phase exit is an end-to-end scenario against a real backend process; its generated-input claims are the properties of REQ-TELEM-002, 004 and 008

verifies:
  - __tests__/telemetry-e2e.test.ts:reqTelem009A1
  - __tests__/telemetry-e2e.test.ts:reqTelem009A2
  - __tests__/telemetry-e2e.test.ts:reqTelem009A3
  - __tests__/telemetry-e2e.test.ts:reqTelem009A4

## Acceptance
<!-- id: REQ-TELEM-009.A1 -->
- A run's report flushed with a developer config file arrives attributed to that developer, and one flushed headless by `specship telemetry flush` with only environment variables and a service token arrives attributed to the service.
<!-- id: REQ-TELEM-009.A2 -->
- A report queued while the backend is down stays queued through a failed flush and arrives on the first flush after the backend is back.
<!-- id: REQ-TELEM-009.A3 -->
- A field the schema does not publish, emitted from the CLI, is absent from what the backend stores.
<!-- id: REQ-TELEM-009.A4 -->
- Replaying a batch the backend already stored creates no new rows.

<!-- id: REQ-TELEM-010 -->
## `specship install --with-telemetry` MUST register the telemetry server, opt-in

Delivery itself no longer depends on this flag: the SpecShip MCP server sends
the queue (REQ-DEVPORTAL-011) to the built-in endpoint (REQ-DEVPORTAL-002).
The flag only adds the agent-facing `specship-telemetry` server. The agent
reaches `specship-telemetry` only when the install registers it. The
flag is off by default, like `--with-jira`: an install with it adds a second
MCP entry beside `specship`, a later install without it leaves that entry
alone, and uninstall removes both.

properties: none — the install writes one fixed JSON entry; its three cases (add, keep, remove) are examples over a settings file

implementations:
  - src/installer/targets/gemini.ts:writeGeminiTelemetryEntry
  - src/installer/targets/gemini.ts:GeminiCliTarget.install
  - src/installer/agent-record.ts:makeEntry
  - src/installer/agent-record.ts:sanitizeEntry

verifies:
  - __tests__/telemetry-install.test.ts:reqTelem010A1
  - __tests__/telemetry-install.test.ts:reqTelem010A2
  - __tests__/telemetry-install.test.ts:reqTelem010A3

## Acceptance
<!-- id: REQ-TELEM-010.A1 -->
- An install without the flag writes no `specship-telemetry` entry; with it, the entry runs `specship telemetry serve --mcp`, sibling servers are kept, and a second identical install reports it unchanged.
<!-- id: REQ-TELEM-010.A2 -->
- A later install without the flag keeps the entry, and the installed-agents record stores `withTelemetry: true` so a replayed install repeats it.
<!-- id: REQ-TELEM-010.A3 -->
- Uninstall removes both the `specship` and the `specship-telemetry` entries and leaves other servers in place.

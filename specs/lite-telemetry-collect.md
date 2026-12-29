---
id: COLLECT-DOC
title: Telemetry collection switch — turn all telemetry collection on or off
owner: specship
priority: high
---

<!-- id: COLLECT-DOC -->
# Telemetry collection switch

SpecShip-lite records telemetry events into the project's outbox and the MCP
server's background sender delivers them (TELEM-DOC, DEVPORTAL-DOC,
USAGE-DOC). The switches that exist today stop *delivery* but keep
*recording*: `SPECSHIP_PORTAL=0` withholds one process's events, and a local
`level: off` keeps events for `specship insights` but never sends them.

This document adds one switch for collection itself. When collection is
off, no capture path records an event and nothing is sent. The developer
turns it on or off from their own terminal. The agent cannot change it.

Owner decisions (2026-12-29):

- Collection is on by default, so an existing install behaves as before.
- Turning collection off keeps the events already queued. They are not
  sent while collection is off, and are sent once it is back on.
- The developer sets the switch. The agent cannot, because telemetry is
  configured by the developer (REQ-CLITOOLS-003).

Non-goals:

- **No purge.** Turning collection off does not delete queued events.
- **No per-schema switch.** Collection is all or nothing. The central
  policy's levels (`off`, `team`, `individual`) still apply when it is on.
- **No central override.** The backend cannot turn collection back on.

Test plan: one named test per acceptance criterion in
`__tests__/telemetry-collect.test.ts`. The tests use a temporary
`telemetry.json` (`SPECSHIP_TELEMETRY_CONFIG`), a real project outbox, the
session-capture hook on the recorded Gemini fixture, and the built CLI.

<!-- id: REQ-COLLECT-001 -->
## A collect switch MUST turn every telemetry capture and send on or off

The switch is resolved per process, first match wins:

1. `SPECSHIP_TELEMETRY_COLLECT`: `1`, `true` or `on` turn collection on;
   `0`, `false` or `off` turn it off. Any other value is ignored.
2. `collect` in `~/.specship/telemetry.json` (`true` or `false`).
3. Otherwise collection is on.

While collection is off:

- every capture path records nothing. That covers session turns and tool
  calls, MCP tool calls, spec lifecycle and inventory events, run and stage
  reports, CLI commands, guard events and `specship telemetry emit`;
- the sender and `specship telemetry flush` send nothing and say that
  collection is off;
- events already in the outbox stay there, unchanged.

properties: none — a three-step precedence and a gate; examples pin each source and each path

implementations:
  - src/telemetry/config.ts:collectionEnabled
  - src/telemetry/config.ts:collectionState
  - src/telemetry/emit.ts:emitEvent
  - src/telemetry/client.ts:flushOutbox
  - src/telemetry/cli-capture.ts:recordCliCommand

verifies:
  - __tests__/telemetry-collect.test.ts:reqCollect001A1
  - __tests__/telemetry-collect.test.ts:reqCollect001A2
  - __tests__/telemetry-collect.test.ts:reqCollect001A3
  - __tests__/telemetry-collect.test.ts:reqCollect001A4
  - __tests__/telemetry-collect.test.ts:reqCollect001A5

## Acceptance
<!-- id: REQ-COLLECT-001.A1 -->
- With `collect: false` in `telemetry.json`, a session-capture hook run on the fixture session, a spec sync, a run report, an MCP tool call record and a CLI command add no row to the outbox.
<!-- id: REQ-COLLECT-001.A2 -->
- With collection off and three events already pending, `flushOutbox` sends nothing to a running backend. It reports that collection is off, and the three events are still pending.
<!-- id: REQ-COLLECT-001.A3 -->
- After `collect` is set back to `true`, the next hook run records its events, and a flush sends them together with the three that waited.
<!-- id: REQ-COLLECT-001.A4 -->
- `SPECSHIP_TELEMETRY_COLLECT=0` turns collection off with `collect: true` in the file, and `SPECSHIP_TELEMETRY_COLLECT=1` turns it on with `collect: false`. `SPECSHIP_TELEMETRY_COLLECT=maybe` is ignored and the file decides.
<!-- id: REQ-COLLECT-001.A5 -->
- With no file and no variable, collection is on and events are recorded as before.

<!-- id: REQ-COLLECT-002 -->
## The developer MUST be able to turn collection on or off from their terminal, and the agent MUST NOT

`specship telemetry collect [on|off]` writes `collect` to
`~/.specship/telemetry.json`. It keeps every other key and the file's 0600
mode. With no argument it prints whether collection is on and what decided
it: the variable, the file or the default.

- `specship telemetry status` shows the same state.
- `specship install` and `specship update` write the portal endpoint and
  token into the file (REQ-DEVPORTAL-002), but leave `collect` as it is.
- Run inside an agent's shell, `specship telemetry collect on|off` is
  refused with a message saying the developer runs it in their own
  terminal. The agent's MCP runner (`specship_cli_run`) refuses it as
  developer-only (REQ-CLITOOLS-003). Printing the state is allowed in both.

properties: none — one command writing one key; examples pin each outcome

implementations:
  - src/telemetry/cli.ts:registerTelemetryCommand
  - src/telemetry/config.ts:setCollection
  - src/mcp/cli-tools.ts:CLI_DEVELOPER_ONLY

verifies:
  - __tests__/telemetry-collect.test.ts:reqCollect002A1
  - __tests__/telemetry-collect.test.ts:reqCollect002A2
  - __tests__/telemetry-collect.test.ts:reqCollect002A3
  - __tests__/telemetry-collect.test.ts:reqCollect002A4

## Acceptance
<!-- id: REQ-COLLECT-002.A1 -->
- `specship telemetry collect off` writes `"collect": false` and keeps the endpoint and token already in the file, with mode 0600. `specship telemetry collect` then prints `off` and `telemetry.json`. `specship telemetry collect on` writes `"collect": true`.
<!-- id: REQ-COLLECT-002.A2 -->
- `specship telemetry status --json` carries `collect: false` and `collect_source: "file"` after `collect off`.
<!-- id: REQ-COLLECT-002.A3 -->
- With `collect: false` in the file, the install-time portal defaults (`ensurePortalDefaults`) write the endpoint and token and keep `collect: false`.
<!-- id: REQ-COLLECT-002.A4 -->
- With `GEMINI_CLI=1` set, `specship telemetry collect off` exits 1 with a message containing "in their own terminal", and the file is unchanged. `specship_cli_run {command: "telemetry", args: ["collect", "off"]}` is refused the same way.

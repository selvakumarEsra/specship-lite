---
id: AGY-DOC
title: SpecShip-lite — Gemini CLI or agy, whichever is installed
owner: specship-lite
priority: medium
version: 1
---

<!-- id: AGY-DOC -->
# SpecShip-lite — Gemini CLI or agy, whichever is installed

The enterprise environment runs Gemini CLI; developer machines may have the
`agy` CLI instead. SpecShip-lite runs workflow steps through whichever is
installed, so it works the same on either. Both drive Gemini models, so `agy`
is a second driver of the one `gemini` agent (REQ-LITE-011), not a second
agent: `--agent` still only accepts `gemini`.

`agy` differs from Gemini CLI in three ways that matter here, read from agy
1.6.4 on 2026-12-28:

- The prompt is an argument to `--print`; an empty prompt is an error, so
  nothing is read from stdin.
- `--output-format stream-json` writes events keyed `event` (`init`,
  `step_update`, `result`) rather than Gemini CLI's `type`. Tool calls are
  `step_update` events with `step_type: "tool"`, assistant text arrives as
  `text_delta`, and token counts sit under `usage`.
- It has no allowed-tools flag and serves its own model list, which does not
  include `gemini-3.8-flash`.

**Non-goals:** enforcing a step's tool allowlist under agy; mapping Gemini CLI
model ids onto agy's models.

<!-- id: REQ-AGY-001 -->
## The Gemini agent MUST use whichever of Gemini CLI and agy is installed

SpecShip-lite does not care which of the two CLIs a machine has. The driver is
chosen per step, in this order:

1. `SPECSHIP_GEMINI_DRIVER` set to `gemini` or `agy` — that driver. Any other
   value fails the step, naming the accepted values.
2. `SPECSHIP_GEMINI_BIN` set — Gemini CLI at that path; `SPECSHIP_AGY_BIN`
   set — agy at that path.
3. `gemini` on `PATH` — Gemini CLI. It wins when both are installed, because
   it is what the enterprise environment runs.
4. `agy` on `PATH` — agy.
5. Neither — Gemini CLI, so the spawn error names the binary the enterprise
   environment expects.

properties: none — the choice is a fixed precedence over two env vars and two PATH lookups; an example per row covers it

implementations:
  - src/workflows/agents/gemini.ts:resolveGeminiDriver
  - src/workflows/agents/gemini.ts:geminiHeadlessAgent

verifies:
  - __tests__/gemini-agy-driver.test.ts:reqAgy001A1
  - __tests__/gemini-agy-driver.test.ts:reqAgy001A2
  - __tests__/gemini-agy-driver.test.ts:reqAgy001A3

## Acceptance
<!-- id: REQ-AGY-001.A1 -->
- With Gemini CLI on `PATH` (with or without agy), or with no driver found, a step's invocation is unchanged: bin `gemini` (or `SPECSHIP_GEMINI_BIN`), stream-json, the step's model, and the prompt on stdin.
<!-- id: REQ-AGY-001.A2 -->
- With only agy on `PATH`, or `SPECSHIP_GEMINI_DRIVER=agy`, or `SPECSHIP_AGY_BIN` set, the step runs agy.
<!-- id: REQ-AGY-001.A3 -->
- With an unknown `SPECSHIP_GEMINI_DRIVER` value, the step fails with an error naming `gemini` and `agy`, and nothing is spawned.

<!-- id: REQ-AGY-002 -->
## Under agy, a step MUST pass the prompt as an argument and say what it cannot enforce

The invocation is `agy --print <prompt> --output-format stream-json --mode auto`,
with the appended system prompt leading the prompt. `SPECSHIP_AGY_BIN`
overrides the binary. `--model` is passed only when `SPECSHIP_AGY_MODEL` is
set; otherwise agy uses its own default, because agy does not serve the Gemini
CLI model ids. Headless agy auto-denies MCP tools it has no allow rule for,
and then ends with an empty `SUCCESS` (seen in the 2026-12-28 local pilot), so
every step passes a session-only `--settings` allow rule for SpecShip's MCP
tools: `mcp(specship/*)` when the step names no allowed tools, otherwise one
`mcp(specship/<tool>)` per read-only SpecShip tool plus each `specship_*` tool
the step names. Unlike Gemini CLI, agy shows the agent every tool and ends the
turn when one is denied, so the read-only tools are always allowed; only the
tools that change the graph must be named. The same rule allows `read_file(.git)`, relative to the step's directory: in a linked worktree `.git` is a pointer file agy refuses to read without one, which also ended the turn. agy's `--settings` is
never saved, so the user's agy settings are untouched. agy has no flag to
restrict its built-in tools, so a step that names other allowed tools runs with
a warning event that those are not enforced under agy.
`denied_tools` is still refused, as under Gemini CLI.

properties: none — the invocation is a fixed translation of one step record; examples cover each optional field (system prompt, model, allowed tools, denied tools)

implementations:
  - src/workflows/agents/gemini.ts:buildAgyInvocation
  - src/workflows/agents/gemini.ts:agyPromptLimit
  - src/mcp/readonly-tools.ts:ReadOnlySpecShipTools

verifies:
  - __tests__/gemini-agy-driver.test.ts:reqAgy002A1
  - __tests__/gemini-agy-driver.test.ts:reqAgy002A2
  - __tests__/gemini-agy-driver.test.ts:reqAgy002A3
  - __tests__/gemini-agy-driver.test.ts:reqAgy002A4
  - __tests__/gemini-agy-driver.test.ts:reqAgy002A5
  - __tests__/gemini-agy-driver.test.ts:reqAgy002A6

## Acceptance
<!-- id: REQ-AGY-002.A1 -->
- The args are `--print`, the prompt (system prompt first when set), `--output-format stream-json`, `--mode auto`; stdin is empty.
<!-- id: REQ-AGY-002.A2 -->
- `--model <id>` is added only when `SPECSHIP_AGY_MODEL` is set; the step's Gemini CLI model is never passed to agy.
<!-- id: REQ-AGY-002.A3 -->
- A step with allowed tools gets a warning naming agy and the unenforced built-in tools; a step with denied tools is refused.
<!-- id: REQ-AGY-002.A5 -->
- A step with allowed tools ends its agy prompt with the SpecShip tools it may call (every read-only one plus each listed writer) and says any other SpecShip tool is denied and fails the step; a step without an allowlist gets no such line. Gemini CLI hides unlisted tools, while agy shows them and ends the turn on a denied call (seen in the 2026-12-28 local pilot, when the implement stage called `specship_link_assert`).
<!-- id: REQ-AGY-002.A6 -->
- A prompt over the one-argument limit (120,000 bytes; 30,000 characters on Windows) is refused before spawning, with an error naming its size and Gemini CLI, instead of failing the spawn with `E2BIG`.
<!-- id: REQ-AGY-002.A4 -->
- A step with no allowlist passes `--settings` allowing `mcp(specship/*)`; a step allowing `specship_link_verify` and `Read` allows every read-only SpecShip tool plus `mcp(specship/specship_link_verify)` and no other writer; every rule list also holds `read_file(.git)` and no other built-in tool rule; the settings JSON parses and holds nothing but `permissions.allow`.

<!-- id: REQ-AGY-003 -->
## The stream parser MUST read agy's events into the same step result

The same parser reads both formats, telling them apart per line. From agy it
keeps the assistant text, each tool call, the duration, token counts and a
failure, so a step run under agy records the same fields the Phase 0 baseline
reads from a Gemini CLI run.

properties: none — the parser maps a fixed set of event shapes captured from agy 1.6.4; each shape is pinned by a captured example, and malformed lines are covered by the shared JSON-line guard

implementations:
  - src/workflows/agents/gemini.ts:handleAgyStreamEvent

verifies:
  - __tests__/gemini-agy-driver.test.ts:reqAgy003A1
  - __tests__/gemini-agy-driver.test.ts:reqAgy003A2
  - __tests__/gemini-agy-driver.test.ts:reqAgy003A3
  - __tests__/gemini-agy-driver.test.ts:reqAgy003A4

## Acceptance
<!-- id: REQ-AGY-003.A1 -->
- `text_delta` fragments join into the assistant text, the `result.response` becomes the result text, and a tool `step_update` in state `ACTIVE` emits one `tool_called` with the tool name and a summary of its parameters.
<!-- id: REQ-AGY-003.A2 -->
- `result.usage` becomes the step's tokens: `input_tokens` → input, `output_tokens` plus `thinking_tokens` → output, `cache_read_tokens` → cached, `total_tokens` → total; `duration_seconds` becomes the duration in ms.
<!-- id: REQ-AGY-003.A3 -->
- A `result` with `status: "ERROR"` fails the step with its `error` text.
<!-- id: REQ-AGY-003.A4 -->
- A `result` with `status: "SUCCESS"` and an empty response fails the step, naming a denied tool as the likely cause, so a stage that did nothing is never recorded as complete.

<!-- id: REQ-AGY-004 -->
## `specship install` MUST register the MCP server with agy when agy is installed

A prompt step on agy can only call `specship_spec` and the other SpecShip tools
if agy knows the server. When agy is on `PATH` (or `SPECSHIP_AGY_BIN` is set),
the Gemini install also runs `agy mcp add` with the same command, arguments and
environment as the Gemini CLI entry it just wrote, so integrations enabled by an
earlier install carry over. The Gemini-only host marker `SPECSHIP_HOST=gemini`
is left out: under agy it would make the server size itself from Gemini CLI's
settings. agy's own command owns its config file, so
SpecShip never edits that file. `SPECSHIP_AGY_MCP=off` skips the step.

properties: none — the registration is one fixed command built from the install entry; examples cover present, absent, opted-out and failing agy

`specship uninstall` reverses it with `agy mcp remove specship`. agy keeps one
registration for all projects, so any Gemini uninstall removes it; a later
install adds it back.

implementations:
  - src/installer/targets/agy-mcp.ts:registerAgyMcp
  - src/installer/targets/agy-mcp.ts:unregisterAgyMcp
  - src/installer/targets/agy-mcp.ts:agyEntryFromGemini

verifies:
  - __tests__/gemini-agy-driver.test.ts:reqAgy004A1
  - __tests__/gemini-agy-driver.test.ts:reqAgy004A2
  - __tests__/gemini-agy-driver.test.ts:reqAgy004A3
  - __tests__/gemini-agy-driver.test.ts:reqAgy004A4
  - __tests__/gemini-agy-driver.test.ts:reqAgy004A5

## Acceptance
<!-- id: REQ-AGY-004.A1 -->
- With agy present, it runs `agy mcp add --env K=V … specship <command> <args…>` (flags before the name) and the install reports the registration.
<!-- id: REQ-AGY-004.A2 -->
- With agy absent, or `SPECSHIP_AGY_MCP=off`, nothing is run and the install is unchanged.
<!-- id: REQ-AGY-004.A3 -->
- When `agy mcp add` fails, the install still succeeds and reports the failure with agy's message, so the Gemini CLI entry is never lost to an agy problem.
<!-- id: REQ-AGY-004.A4 -->
- Uninstall runs `agy mcp remove specship` when agy is present and `SPECSHIP_AGY_MCP` is not `off`, and an agy failure never fails the uninstall.
<!-- id: REQ-AGY-004.A5 -->
- The agy entry is built from the Gemini entry as written, so `SPECSHIP_INTEGRATIONS` from an earlier `--with-jira` install is kept, and `SPECSHIP_HOST` is absent from it.

---
id: STEER-HOOK-DOC
title: Retrieval steering hook at install
owner: installer
priority: high
jira_issue_REQ-STEER-001: SSHIP-943
jira_fingerprint_REQ-STEER-001: 5735104dc44eedf7
jira_issue_REQ-STEER-002: SSHIP-946
jira_fingerprint_REQ-STEER-002: cfd7b178b6176a73
jira_issue_REQ-STEER-003: SSHIP-949
jira_fingerprint_REQ-STEER-003: 7a5be759c75e5771
jira_issue_REQ-STEER-004: SSHIP-951
jira_fingerprint_REQ-STEER-004: 4d87d9e30fe753bb
jira_issue_REQ-STEER-005: SSHIP-957
jira_fingerprint_REQ-STEER-005: 4cf37f61f1955404
jira_issue_REQ-STEER-006: SSHIP-962
jira_fingerprint_REQ-STEER-006: 7914bf5e0c933b54
properties: none — written before the property contract (PROP-DOC); properties are added when a requirement is next changed
---

<!-- id: STEER-HOOK-DOC -->
# Retrieval steering hook at install

Dynamic-dispatch coverage is repeatedly validated by probes but goes unused
because the agent never picks the tool ("agent A/B null — adoption-gated",
the recurring wall in the coverage matrix). The only channel that measurably
fixed adoption was high-salience per-run steering (`--append-system-prompt`:
excalidraw call count 3–10 → 3–4, trace adoption 4/4, best run 0-Read/51s);
low-salience channels (MCP initialize instructions, tool descriptions) failed
across 3 variants. Decision (2026-07-11 product review, Q4): ship that
high-salience channel as an installer-written `UserPromptSubmit` hook — the
same mechanism SDD steering already uses (SDD-INSTALL-DOC) — default-on,
opt-outable, and gated on an A/B reproducing the measured win.

<!-- id: REQ-STEER-002 -->
## The hook MUST be silent when it cannot help

The hook command emits nothing when the working project has no `.specship/`
index, and emits nothing when `SPECSHIP_NO_STEERING=1` is set. Uninitialized
projects and opted-out users get zero prompt noise and zero added latency
beyond the hook invocation itself.

implementations:
  - src/activation/steering.ts:buildSteeringNudge

verifies:
  - __tests__/steering-nudge.test.ts:reqSteer002A1
  - __tests__/steering-nudge.test.ts:reqSteer002EmitsWhenInitialized
  - __tests__/steering-nudge.test.ts:reqSteer002A2

## Acceptance
<!-- id: REQ-STEER-002.A1 -->
- In a directory without `.specship/`, the hook command exits 0 with empty
  output.
<!-- id: REQ-STEER-002.A2 -->
- With `SPECSHIP_NO_STEERING=1`, the hook command exits 0 with empty output
  even in an initialized project.

<!-- id: REQ-STEER-003 -->
## Shipping default-on MUST be gated on a reproduced A/B win

Before the hook ships enabled by default, an agent A/B (≥2 runs/arm, the
standard methodology) MUST show the hook arm matching or beating baseline on
flow questions (tool calls, Reads, duration) with no regression on non-flow
control prompts. Results are recorded in `docs/benchmarks/` (and feed the
BENCH-CLAIM-DOC manifest). If non-flow prompts regress, the hook ships
opt-in instead.

**GATE SATISFIED (2026-07-12):** `docs/benchmarks/steering-hook-ab.md` —
hook arm 1 explore/3 turns in 2/2 flow runs (vs 4–5 turns baseline), control
question unaffected.

implementations:
  - docs/benchmarks/steering-hook-ab.md

## Acceptance
<!-- id: REQ-STEER-003.A1 -->
- A recorded A/B in docs/benchmarks/ shows flow-question improvement and
  non-flow non-regression for the shipped wording.

<!-- id: REQ-STEER-005 -->
## The interceptor MUST self-silence once a session has used the index

Firing on every search-shaped call would make the hook noise, and noise is
what taught the agent to ignore the prompt-level nudge. The hook emits at most
one line per session, and only when the invoking session has made zero
specship tool calls. An agent that has already queried the index does not need
redirecting; the first specship call in a session silences the hook for the
remainder of that session.

implementations:
  - src/activation/search-intercept.ts:buildSearchIntercept

## Acceptance
<!-- id: REQ-STEER-005.A1 -->
- In a session that has made at least one specship tool call, a matched
  search-shaped call produces empty output.
<!-- id: REQ-STEER-005.A2 -->
- In a session with zero specship tool calls, the first matched call produces
  the redirect line and every subsequent matched call in that session produces
  empty output.
<!-- id: REQ-STEER-005.A3 -->
- Two sessions active in the same project are tracked independently: one
  session firing or being silenced does not change the other's behaviour.
<!-- id: REQ-STEER-005.A4 -->
- Per-session tracking state does not grow without bound — records for
  sessions older than 7 days are pruned on write.

<!-- id: REQ-STEER-006 -->
## Shipping the interceptor default-on MUST be gated on a reproduced A/B win

Same bar as REQ-STEER-003, and for the same reason (BENCH-CLAIM-DOC: promise
only what you can prove). Before the interceptor ships enabled by default, an
agent A/B (≥2 runs/arm, the standard methodology) MUST show the interceptor
arm reducing Read/Grep count on flow questions with no regression in total
turns or duration on non-flow control prompts. If the added per-call latency
or the redirect line costs more than it saves, the hook ships opt-in instead.

**GATE RESULT (2026-08-23):** `docs/benchmarks/search-intercept-ab.md` —
null-with-non-regression. Both arms hit 0 Read/Grep on flow questions
(opus + haiku, 2 runs/arm): with specship installed, server-instructions
steering already holds the headless baseline at the floor, so the reduction
clause is unmeasurable in this harness; the decay scenario the interceptor
targets (long interactive sessions) does not reproduce headlessly. The cost
clauses passed: firing verified on a legitimate-search control (advisory
honored, search proceeded, same turns/duration), latency ~95 ms warm within
the 150 ms budget. The A/B also caught and fixed a self-silencing false
positive (tool LISTING mistaken for tool use). **RATIFIED default-on
(user decision, 2026-08-23):** the reduction clause is waived as
unmeasurable-by-construction in the headless harness (baseline already at
the floor); the gate is judged on the cost clauses, which passed. The
target scenario (steering decay in long interactive sessions, observed
2026-08-16) is real, the measured cost is nil, and the hook self-silences.

implementations:
  - docs/benchmarks/search-intercept-ab.md
  - scripts/agent-eval/run-intercept-ab.sh

## Acceptance
<!-- id: REQ-STEER-006.A1 -->
- A recorded A/B in `docs/benchmarks/` shows reduced Read/Grep count on flow
  questions and non-regression on control prompts for the shipped wording and
  matcher.

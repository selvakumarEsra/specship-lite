---
description: Gate & health door — run the enforcement gate, review the drift queue, repair a drifted/broken/orphaned link, see code-health, or review CLAUDE.md governance findings. No arg = the gate; `drifted`/`fix`/`relink`/`health`/`claudemd` run the matching flow.
argument-hint: "(no arg = gate) | drifted | fix <SPEC_ID> | relink <SPEC_ID> | health | claudemd"
allowed-tools: Read, mcp__specship__specship_check, mcp__specship__specship_cli_run, mcp__specship__specship_drifted, mcp__specship__specship_spec, mcp__specship__specship_link_verify, mcp__specship__specship_read
---

# SpecShip Check: `$ARGUMENTS`

> **Fewer approvals.** Read every file you need in one `mcp__specship__specship_read`
> call and make all the edits of a step in one `mcp__specship__specship_edit` call —
> never one file per call. Each call may be a confirmation the developer gives.

The **gate & health door** — verify intent against code and keep the spec↔code
links honest. Route on the first token of `$ARGUMENTS`.

## Dispatch

- **(no argument)** → run the enforcement gate: call
  `mcp__specship__specship_check` with `{}`.
  Composes spec↔code drift, architecture fitness, maintainability, and the
  spec→test→verify behaviour chain. Strictly opt-in gating — with no `enforce`
  config it only advises and exits 0. Summarize the gated failures, if any.
- **`drifted`** → the review queue: call `mcp__specship__specship_drifted`
  (optional `state` filter) for links that are drifted (spec or code changed),
  broken (verification failed), or orphaned (target symbol gone).
- **`fix <SPEC_ID>`** → repair a drifted/broken link via the bundled workflow:
  call `mcp__specship__specship_cli_run` with
  `{command: "workflow", args: ["run", "spec-fix", "--input", "SPEC_ID=<ID>"]}`.
  It starts in the background and returns the run id.
  Diagnoses (spec hash vs code signature vs failing test) → approve → apply →
  `specship_link_verify` back to `verified`.
- **`relink <SPEC_ID>`** → for an **orphaned** link (the target symbol no longer
  exists): re-point it at the symbol's new location/name, then re-assert.
- **`health`** → graph-derived code health: call
  `mcp__specship__specship_cli_run` with `{command: "maintainability"}`.
  Shows the high-precision findings (oversized symbols, god files, dependency
  cycles), ranked and capped. Add `args: ["--deep"]` for the lower-confidence
  dead-code and coupling findings; `args: ["--json"]` for the full tagged set.
- **`claudemd`** → CLAUDE.md governance (CLAUDEMD-DOC). Read the stored audit,
  `.specship/claudemd-audit.json`, with the Read tool.
  Present the findings grouped by kind (root-too-long, nested-too-long,
  duplication, stale-path, module-candidate, missing-root), then offer fixes.
  **Fixes are drafted, shown, and written ONLY on explicit user confirmation
  (REQ-CLAUDEMD-004) — never write a CLAUDE.md without it.** Follow the
  router shape when drafting:
  - Root CLAUDE.md ≤200 lines, cross-cutting content only, with a short
    router table pointing at nested files.
  - Nested `<module>/CLAUDE.md` ≤100 lines, module-specific invariants /
    verification / glossary only. A nested file **adds to** the root — it
    never repeats it; resolve `duplication` findings by deferring to root.
  - `stale-path` findings: confirm the path's new location in the graph
    (`mcp__specship__specship_search`) before correcting it.
  - `module-candidate` findings are opportunities, not defects — create a
    nested file only when the module has distinct invariants or
    verification commands; otherwise tell the user why it doesn't need one.
- **any other free text** (not a `SPEC_ID`, not one of the verbs above) → the
  user brought a failing behaviour to the gate but it isn't a known route. Don't
  fail or behave undefined — hand it to triage, the single failure intake:
  `/specship:spec triage <text>`. Triage decides whether it's drift (and routes
  back here to `fix`) or a spec change.

## After running tests against a spec link

Report the outcome with `mcp__specship__specship_link_verify`
(`result: "pass" | "fail"`) so the link moves to `verified` (or `broken`).

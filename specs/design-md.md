---
id: DESIGNMD-DOC
title: design.md — a pixel-exact design reference any model can build from
owner: specship
priority: high
jira_issue_REQ-DESIGNMD-001: SSHIP-505
jira_fingerprint_REQ-DESIGNMD-001: 2c51f0660e896434
jira_issue_REQ-DESIGNMD-002: SSHIP-512
jira_fingerprint_REQ-DESIGNMD-002: bb0f2555dcb62a9a
jira_issue_REQ-DESIGNMD-003: SSHIP-516
jira_fingerprint_REQ-DESIGNMD-003: 798550d77f1ec806
jira_issue_REQ-DESIGNMD-004: SSHIP-520
jira_fingerprint_REQ-DESIGNMD-004: a5bd43554475df18
jira_issue_REQ-DESIGNMD-005: SSHIP-526
jira_fingerprint_REQ-DESIGNMD-005: 597809b713f36837
jira_issue_REQ-DESIGNMD-006: SSHIP-530
jira_fingerprint_REQ-DESIGNMD-006: 54e1eb80f99196a6
jira_issue_REQ-DESIGNMD-007: SSHIP-535
jira_fingerprint_REQ-DESIGNMD-007: 64c129bfac433d3d
jira_issue_REQ-DESIGNMD-008: SSHIP-543
jira_fingerprint_REQ-DESIGNMD-008: 38802f7a494f1e08
properties: none — written before the property contract (PROP-DOC); properties are added when a requirement is next changed
---

<!-- id: DESIGNMD-DOC -->
# design.md — a pixel-exact design reference any model can build from

A developer or business user hands SpecShip a Claude Design project or a Figma
file. Today the import keeps the raw snapshot and a `tokens.css`, and the spec
deliberately carries contract only (no hex, no pixels). A strong model can
re-derive the exact look from the raw HTML; a low-end model (Haiku, Gemini
Flash) cannot: it rounds values, invents near-miss colors, and misses hover and
focus states buried in a 2,000-line snapshot.

`design.md` closes that gap. It is one Markdown file per imported design, at
`specs/<slug>/design.md`, that states every visual value **verbatim** in a fixed
layout so an implementer looks a value up instead of inferring it. The values
are extracted **deterministically** by the CLI (`specship design extract`),
never transcribed by a model. A checker (`specship design check`) rejects a
design.md that is incomplete, stale, or vague. A shipped `design-md` skill
drives the import for both sources and keeps the file maintained as the design
changes. This follows the low-end-model rule (LOWEND-DOC): move work a cheap
model gets wrong out of the model and into deterministic code.

Non-goals: no screenshot pixel-diff of the built UI against the design (a later
visual-regression requirement). No calls to the Figma REST API of SpecShip's
own: Figma is read only through the Figma MCP server. No change to the spec's
contract-only rule: the spec still references tokens by name; design.md holds
the values. No Gemini CLI skill install: Gemini users get the same CLI commands.

<!-- id: REQ-DESIGNMD-006 -->
## The design import and implement workflows MUST use design.md

implementations:
  - src/workflows/defaults/spec-implement.yaml
  - commands/specship/spec.md

## Acceptance
<!-- id: REQ-DESIGNMD-006.A1 -->
- The `claude-design-implement` workflow writes `specs/<slug>/design.md` with `specship design extract`, runs `specship design check`, and records `design:` in the spec frontmatter. (evidence: unit)
<!-- id: REQ-DESIGNMD-006.A2 -->
- The `spec-implement` workflow tells the implementer that when the spec frontmatter names a `design:` file, it reads that file before any UI edit and uses its values verbatim. (evidence: unit)
<!-- id: REQ-DESIGNMD-006.A3 -->
- `/specship:spec design` names design.md as the reference the implementer builds from. (evidence: unit)

<!-- id: REQ-DESIGNMD-007 -->
## A UI change MUST update its design.md in the same change

design.md is only trustworthy if it describes the UI that ships. When code
that a design-backed spec governs changes the UI, the same change records it
in that spec's design.md, and `specship postcheck` (which
`/specship:spec implement` runs) refuses to pass otherwise. A spec is
design-backed when its frontmatter names `design:`. The UI files it governs
are the UI-type files in its `implementations:` blocks, plus every UI file
changed while implementing that spec.

implementations:
  - src/spec-quality/postcheck.ts:checkDesign
  - src/workflows/defaults/spec-implement.yaml

## Acceptance
<!-- id: REQ-DESIGNMD-007.A1 -->
- A change to a UI file named in a design-backed spec's `implementations:`, where that spec's design.md Change log is unchanged since the run base, is a postcheck failure that names the changed files and the design.md. (evidence: unit)
<!-- id: REQ-DESIGNMD-007.A2 -->
- The same change with a new Change log entry in the design.md passes. (evidence: unit)
<!-- id: REQ-DESIGNMD-007.A3 -->
- While implementing a design-backed requirement, a change to any UI file counts, even one not yet listed in `implementations:`. (evidence: unit)
<!-- id: REQ-DESIGNMD-007.A4 -->
- A touched design.md that fails `specship design check` (stale source, vague wording, missing section) is a postcheck failure, even with a new Change log entry. (evidence: unit)
<!-- id: REQ-DESIGNMD-007.A5 -->
- Changes to non-UI files, to UI files no design-backed spec governs, or in a project with no design-backed specs produce no design finding. (evidence: unit)
<!-- id: REQ-DESIGNMD-007.A6 -->
- `specship postcheck` runs this check and reports it. The `spec-implement` workflow tells the implementer to update design.md with the UI change, and the design-md skill tells anyone changing UI code to do the same. (evidence: unit)

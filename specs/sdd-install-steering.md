---
id: SDD-INSTALL-DOC
title: Spec-driven steering at install
owner: installer
priority: medium
brief: spec-driven-skill-gate/brief.md   # REQ-SDD-004 originated from this brainstorm brief
jira_issue_REQ-SDD-001: SSHIP-973
jira_fingerprint_REQ-SDD-001: a9d89455702f38a9
jira_issue_REQ-SDD-002: SSHIP-979
jira_fingerprint_REQ-SDD-002: b2ee94228b6dedbf
jira_issue_REQ-SDD-003: SSHIP-984
jira_fingerprint_REQ-SDD-003: 17655ee4d205ed8b
jira_issue_REQ-SDD-004: SSHIP-989
jira_fingerprint_REQ-SDD-004: c1da5b40bb748f1a
properties: none — written before the property contract (PROP-DOC); properties are added when a requirement is next changed
---

<!-- id: SDD-INSTALL-DOC -->
# Spec-driven steering at install

`specship install` makes spec-author the canonical first step for feature and
bug work in the project it's installed into, via three reinforcing mechanisms:

1. A short, human-readable rule in the project CLAUDE.md that tells the agent
   to author a spec (via spec-author, under `specs/`) before any brainstorming
   or planning skill — a deterministic ordering override, since a repo's
   CLAUDE.md takes precedence over a skill's own description.
2. A harness-executed `UserPromptSubmit` hook in `settings.json` that detects
   feature/bug-shaped intent and nudges toward the same path — independent of
   the agent's skill-selection judgment.
3. A harness-executed `PreToolUse` gate on skill invocation that, for
   feature/bug-shaped work, **blocks** a competing brainstorm/plan/spec skill
   and redirects the agent to the SpecShip flow. Mechanisms 1–2 are advisory
   (they can lose to a high-salience skill); the gate is the deterministic
   backstop for when they do.

All three are part of the **governance tier**, which — as of INSTALL-WEDGE-DOC —
is **opt-in** via the `--sdd` flag (it was previously written on-by-default; the
default install now provisions only the retrieval tier so the adoption wedge
lands without an unrequested spec workflow). When the governance tier is
installed they are idempotent and fully reversed by `specship uninstall`.
Mechanisms 1–2 are non-blocking (work always proceeds); mechanism 3 is blocking
by design — it is the only one that can stop a skill from running. This is Claude
Code only — the fork's single supported target.

Constraint carried from issue #529: the CLAUDE.md write here MUST stay a tiny
ordering rule and MUST NOT re-introduce a duplicate of the MCP server's
tool-usage instructions (which remain the single source of truth in the MCP
`initialize` response).

<!-- id: REQ-SDD-001 -->
## The installer MUST write a spec-author-first rule into the project CLAUDE.md

On a governance-tier (`--sdd`) install, the installer MUST add a short, marker-delimited rule
to the project's CLAUDE.md stating that feature/bug work in this repo invokes
spec-author to author a spec under `specs/` before any brainstorming or planning
skill, and that spec-driven development is canonical here. The block MUST be
delimited by its own dedicated markers — distinct from any legacy SpecShip
instructions block — so it can be located, updated, and removed independently.
The block MUST contain only the ordering rule; it MUST NOT duplicate the MCP
server's tool-usage playbook.

implementations:
  - src/installer/instructions-template.ts:SPECSHIP_SECTION_START
  - src/installer/targets/shared.ts:removeMarkedSection

## Acceptance
<!-- id: REQ-SDD-001.A1 -->
- After install on a repo with no CLAUDE.md, a CLAUDE.md exists containing the spec-author-first rule between the dedicated SDD markers.
<!-- id: REQ-SDD-001.A2 -->
- After install on a repo with an existing CLAUDE.md, the rule block is added without altering any of the user's content outside the markers.
<!-- id: REQ-SDD-001.A3 -->
- A second install at the same version reports the CLAUDE.md as `unchanged` (byte-identical, idempotent).
<!-- id: REQ-SDD-001.A4 -->
- The block states the ordering rule (spec-author before brainstorming/planning) and does NOT contain the MCP tool playbook from the server instructions.
<!-- id: REQ-SDD-001.A5 -->
- Installing a newer version whose rule text changed updates the block in place between the same markers, without leaving a second copy.

<!-- id: REQ-SDD-003 -->
## The steering MUST be opt-in (governance tier) and fully reversible

As of INSTALL-WEDGE-DOC the steering is **opt-in**: the CLAUDE.md rule
(REQ-SDD-001), the nudge hook (REQ-SDD-002), and the PreToolUse gate
(REQ-SDD-004) are written only by an explicit `--sdd` (governance-tier)
`specship install`; a no-flag install writes none of them (it provisions the
retrieval tier alone). The single `--sdd` flag toggles all three together.
`specship uninstall` MUST remove all of them — the marked CLAUDE.md block, the
nudge hook entry, and the gate hook entry — leaving no residue and preserving the
user's other CLAUDE.md content, permissions, and sibling hooks.

implementations:
  - src/bin/specship.ts:main

## Acceptance
<!-- id: REQ-SDD-003.A1 -->
- A `--sdd` (governance-tier) `specship install` writes all three SDD steering artifacts: the CLAUDE.md rule, the nudge hook, and the gate hook.
<!-- id: REQ-SDD-003.A2 -->
- A no-flag `specship install` writes none of the three and does not modify an existing CLAUDE.md or `settings.json` for these additions.
<!-- id: REQ-SDD-003.A3 -->
- `specship uninstall` removes the SDD CLAUDE.md block (via its markers), the nudge hook entry, and the gate hook entry, reporting `removed`; a CLAUDE.md left empty afterward is deleted, and user content outside the markers is preserved.
<!-- id: REQ-SDD-003.A4 -->
- An install → uninstall round-trip returns CLAUDE.md and `settings.json` to their pre-install state for the SpecShip-owned additions (byte-equivalent).

---
id: DASHTHEME-DOC
title: Dashboard theme from the BookMyGame UI design system
owner: dashboard
priority: high
version: 1
epicKey: SSHIP-635
jira: SSHIP-685
depends_on: [DASHSIMPLE-DOC, DASH-LEAN-DOC, SPECSHIP-DESKTOP-DOC]
jira_issue_REQ-DASHTHEME-001: SSHIP-669
jira_fingerprint_REQ-DASHTHEME-001: 471e2f3e73573424
jira_issue_REQ-DASHTHEME-002: SSHIP-674
jira_fingerprint_REQ-DASHTHEME-002: 0882cc044e6b4aee
jira_issue_REQ-DASHTHEME-003: SSHIP-680
jira_fingerprint_REQ-DASHTHEME-003: d6a26ecd74e617cf
jira_issue_REQ-DASHTHEME-004: SSHIP-685
jira_fingerprint_REQ-DASHTHEME-004: 1eadba9dffa1e591
jira_issue_REQ-DASHTHEME-005: SSHIP-690
jira_fingerprint_REQ-DASHTHEME-005: aa6e2dc594abb15a
properties: none — written before the property contract (PROP-DOC); properties are added when a requirement is next changed
---

<!-- id: DASHTHEME-DOC -->
# Dashboard theme from the BookMyGame UI design system

The dashboard adopts the look of the **BookMyGame UI** design system from
Claude Design. Its source is snapshotted byte-for-byte in
`specs/dashboard-theme-bmg/snapshot/`: the token stylesheet, page styles,
fonts, the sync record (`_ds_sync.json`) and `SHA256SUMS`. Its usage guide is
kept as `specs/dashboard-theme-bmg/source.md`. That snapshot is the reference
for every value below. Implementations read values from it, not from memory.

BookMyGame UI's components are React Native code compiled for the web. The
dashboard may only depend on `react` and `react-dom` (DASH-LEAN-DOC), so it
adopts the design system's **tokens, fonts and visual language**, re-built in
the dashboard's own shared UI kit. It does not adopt the component library.
The design system is dark-only, so the dashboard becomes dark-only.

This is a theme-layer change: the shared tokens, the theme handling and the UI
kit. Every screen picks it up through that layer, including the DASHSIMPLE
screens still being built.

It supersedes REQ-DASHLEAN-005 (keep the "SpecShip Desktop" visual design),
the light-theme and theme-toggle parts of REQ-DESKTOP-018, and the theme
setting in REQ-DESKTOP-028. REQ-DESKTOP-013's rule that controls take their
states from shared state tokens still holds; only the token values change.

**Non-goals.** Using the `@bmg/components` library or `react-native-web`; a
light variant; BookMyGame's domain tokens (per-sport colours, GP currency
styling, leaderboard medals); and changing any screen's layout or content
(DASHSIMPLE-DOC owns that).

**Test plan.** Component tests in `ui/src/__tests__/` check computed token use
and the removed theme controls. A guard test compares the dashboard's token
values with the snapshot. The existing `check-ui-deps` and `pack-guard` checks
cover dependencies and package size. A screenshot of each kept screen is
reviewed by a human before merge.

<!-- id: REQ-DASHTHEME-002 -->
## The dashboard MUST use the design system's fonts, served locally

Body text MUST use Space Grotesk, and headings and large numerals MUST use
Bricolage Grotesque. Both are loaded from font files shipped with the
dashboard, never from a network font service, so the dashboard still renders
correctly offline. Code, symbol names and IDs keep a monospace face, since the
design system defines none. The fonts the dashboard ships today are removed
once nothing uses them.

implementations:
  - __tests__/pack-budget.ts
  - __tests__/pack-budget.ts:MAX_PACKED_BYTES
  - __tests__/pack-budget.ts:readPackManifest

## Acceptance
<!-- id: REQ-DASHTHEME-002.A1 -->
- The body font-family resolves to Space Grotesk, and headings to Bricolage
  Grotesque.
<!-- id: REQ-DASHTHEME-002.A2 -->
- The built dashboard contains both font files and makes no request to any
  font host. A build with the network disabled renders the fonts.
<!-- id: REQ-DASHTHEME-002.A3 -->
- Code views and spec IDs render in a monospace font.
<!-- id: REQ-DASHTHEME-002.A4 -->
- No previously shipped font file remains in the built dashboard unless
  something still references it.
<!-- id: REQ-DASHTHEME-002.A5 -->
- The published package stays within the `pack-guard` size budget. If the
  font swap needs the budget raised, the raise and its measured cause are
  recorded next to the budget, as that file's policy requires.

<!-- id: REQ-DASHTHEME-005 -->
## Superseded visual requirements MUST be marked in their specs

The requirements this document replaces MUST carry a dated SUPERSEDED note
naming the requirement that replaces them, so the spec set never contradicts
the shipped look.

implementations:
  - specs/lean-dashboard.md
  - specs/specship-desktop.md

## Acceptance
<!-- id: REQ-DASHTHEME-005.A1 -->
- `specs/lean-dashboard.md` marks REQ-DASHLEAN-005 superseded by
  DASHTHEME-DOC.
<!-- id: REQ-DASHTHEME-005.A2 -->
- `specs/specship-desktop.md` marks the theme-toggle and light-theme parts of
  REQ-DESKTOP-018 and the theme setting of REQ-DESKTOP-028 superseded by
  REQ-DASHTHEME-003.
<!-- id: REQ-DASHTHEME-005.A3 -->
- `specship lint specs` reports no errors after the notes are added.

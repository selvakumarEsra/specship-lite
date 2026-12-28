---
id: DASHUX-DOC
title: Dashboard insight upgrade
owner: specship
priority: medium
version: 1
jira_issue_REQ-DASHUX-001: SSHIP-286
jira_fingerprint_REQ-DASHUX-001: 1373fc089f53f7b9
jira_issue_REQ-DASHUX-002: SSHIP-289
jira_fingerprint_REQ-DASHUX-002: 0de9a06bed7fe181
jira_issue_REQ-DASHUX-003: SSHIP-292
jira_fingerprint_REQ-DASHUX-003: f25958d5d7c97ad5
jira_issue_REQ-DASHUX-004: SSHIP-295
jira_fingerprint_REQ-DASHUX-004: 1d6fbd3e8ade255d
jira_issue_REQ-DASHUX-005: SSHIP-298
jira_fingerprint_REQ-DASHUX-005: 9d42c7d4d6ff14a4
jira_issue_REQ-DASHUX-006: SSHIP-301
jira_fingerprint_REQ-DASHUX-006: 184367bbe61c9b5e
properties: none — written before the property contract (PROP-DOC); properties are added when a requirement is next changed
---

<!-- id: DASHUX-DOC -->
# Dashboard insight upgrade

Follow-through on the 2026-07-03 dashboard review: the pages that visualize
SpecShip's fabric (graph, specs, spend/savings) should answer their core
question at a glance, stay fresh without manual refreshes, and not fight
themselves in the navigation. This document covers the SpecShip Impact
reframe, graph-page default view and layout memoization, spec-tree link-state
encoding, SSE-driven freshness, the Tips→Improvements merge, and the top-bar
project unification.

<!-- id: REQ-DASHUX-001 -->
## SpecShip Impact MUST lead with retrieval ROI, not raw net

> **SUPERSEDED (2026-07-15, maintainer):** the SpecShip Impact screen was not
> ported from the Angular dashboard to the React desktop SPA and will not be
> re-implemented as its own page (`api.specshipImpact` remains available in
> `ui/src/api.ts` for future consumers). Retained for history; carries no
> implementation links.

The page's primary stat is estimated tokens/dollars saved by retrieval tools,
with the per-tool breakdown directly under it. Net (saved − spend) remains
visible but demoted to a secondary stat, formatted compactly, and labeled to
separate retrieval spend from governance overhead (link_assert / link_verify
/ spec calls are bookkeeping, not retrieval) so a negative net is
explained rather than alarming.

## Acceptance
<!-- id: REQ-DASHUX-001.A1 -->
- The first (leading) stat tile is estimated savings; net is not the leading
  tile.
<!-- id: REQ-DASHUX-001.A2 -->
- A negative net renders compactly (e.g. `-972k`) with an inline explanation
  distinguishing governance overhead from retrieval spend.

<!-- id: REQ-DASHUX-003 -->
## Spec-tree entries MUST encode rolled-up link state, and the funnel MUST be visible

> **SUPERSEDED 2026-11-04** by REQ-DASHSIMPLE-004 — the spec tree is replaced by Review's completed/pending/drifted groups. Kept for history.

Each requirement's dot/badge in the specs tree is colored by its rolled-up
spec-link state (verified / implemented / drifted-or-broken / orphaned /
unlinked), not by node kind, so the tree reads as an alignment map. The
funnel summary is promoted to a visible stat strip on the page header.

## Acceptance
<!-- id: REQ-DASHUX-003.A1 -->
- Two requirements with different link states render visibly different dot
  colors; the mapping is documented in a legend or tooltip.
<!-- id: REQ-DASHUX-003.A2 -->
- The funnel counts are rendered in the page header at standard stat-tile
  size, not only as small breadcrumb text.

---
id: DASHLM-DOC
title: Dashboard quality last-mile — surface the shipped engines
owner: specship
priority: medium
version: 1
jira_issue_REQ-DASHLM-001: SSHIP-1843
jira_fingerprint_REQ-DASHLM-001: 7088e4821483c603
jira_issue_REQ-DASHLM-002: SSHIP-1846
jira_fingerprint_REQ-DASHLM-002: 067d0831c768aceb
jira_issue_REQ-DASHLM-003: SSHIP-1849
jira_fingerprint_REQ-DASHLM-003: ef7875a5d11dd6d1
jira_issue_REQ-DASHLM-004: SSHIP-1853
jira_fingerprint_REQ-DASHLM-004: c5532a18b3e80106
properties: none — written before the property contract (PROP-DOC); properties are added when a requirement is next changed
---

<!-- id: DASHLM-DOC -->
# Dashboard quality last-mile — surface the shipped engines

Three quality engines are fully shipped through their API layer but have no
dashboard consumer: maintainability (`GET /api/maintainability`), domain
knowledge (`GET /api/domain`), and reflection proposals (`GET /api/reflect`
plus per-proposal `preview` / `apply` / `undo` / `dismiss`). Meanwhile
`commands/specship/learn.md` points users at an "Improvements page" that does
not exist. This document contracts the last mile: three dashboard pages that
consume the existing endpoints, and agreement between the learn command's
wording and the shipped surface.

Constraints inherited from the codebase: server routes never bare-import the
published package (DOM-SPECSHIP-004 — the routes already comply; this work
adds no server code unless an endpoint gap is found), and pages follow the
existing `ui/src/pages/*.tsx` conventions (design-bundle chrome, `api.ts`
client types, `router.ts` navigation, one concern per page).

<!-- id: REQ-DASHLM-004 -->
## The learn command's wording MUST agree with the shipped surface

`commands/specship/learn.md` references the dashboard page users act on.
Once REQ-DASHLM-003 ships, its "Improvements page" wording becomes true and
MUST name the page's actual route/label; until then the command MUST NOT
reference a page that does not exist. Whichever ships first, command wording
and dashboard surface agree at every release.

implementations:
  - commands/specship/learn.md

## Acceptance
<!-- id: REQ-DASHLM-004.A1 -->
- `commands/specship/learn.md` names only navigation destinations that exist
  in the shipped dashboard at the same commit.

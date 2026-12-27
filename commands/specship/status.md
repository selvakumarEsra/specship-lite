---
description: My work — the active ticket, its stage and approvals, the pull request's reviews and builds, edits outside the plan, drifted links and unsent metrics.
argument-hint: "(no arg) | --json"
allowed-tools: Bash, mcp__specship__specship_drifted
---

# SpecShip Status: `$ARGUMENTS`

Show the developer where their work stands. Read-only.

```bash
specship work $ARGUMENTS
```

Summarize it in a few lines: the ticket and requirement, the state and stage,
which approvals are recorded and what comes next (`/specship:start`,
`specship approve`, `/specship:build`, or waiting on reviewers and Jenkins).
When it reports drifted links, list them with `mcp__specship__specship_drifted`
and offer `/specship:check fix <REQ>`.

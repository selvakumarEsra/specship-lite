---
description: Start a ticket — fetch the Jira issue (or take a description), open it into the "speccing" state, draft the spec and run the spec gate. Approval 1 is given by the developer in their terminal.
argument-hint: "<JIRA-KEY> | <one-line description>"
allowed-tools: Read, Write, Edit, mcp__specship__specship_start, mcp__specship__specship_ready, mcp__specship__specship_spec, mcp__specship__specship_explore, mcp__specship__specship_read, mcp__specship__specship_edit
---

# SpecShip Start: `$ARGUMENTS`

> **Fewer approvals.** Read every file you need in one `mcp__specship__specship_read`
> call and make all the edits of a step in one `mcp__specship__specship_edit` call —
> never one file per call. Each call may be a confirmation the developer gives.

Stages 1 to 4 of the enterprise workflow. The CLI owns the state; you only
draft the spec.

1. Open the ticket: call `mcp__specship__specship_start` with
   `{ticket: "$ARGUMENTS"}`. It fetches the Jira issue when the argument is a key, records the ticket and
   moves the work state to `speccing`. Read what it prints.
2. Ground the change: call `mcp__specship__specship_explore` on the issue's terms
   and `mcp__specship__specship_spec` with a free-text query to find an existing
   requirement it belongs to.
3. Draft or amend the spec with the **spec-author** skill under `specs/`:
   criteria, a `## Properties` block (or a waiver with a reason) and, for a Jira
   ticket, `jira_issue: <KEY>` in the frontmatter. Source files are blocked in
   this state — write only under `specs/`.
4. Run the spec gate with `mcp__specship__specship_ready` (`{specId: "<REQ>"}`)
   and fix every finding.
5. Stop. Tell the developer the spec is ready for **approval 1** and that they
   give it in their own terminal with `specship approve --spec <REQ>`. You cannot
   approve. After approval the next command is `/specship:build <REQ>`.

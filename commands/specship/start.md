---
description: Start a ticket — fetch the Jira issue (or take a description), open it into the "speccing" state, draft the spec and run the spec gate. Approval 1 is given by the developer in their terminal.
argument-hint: "<JIRA-KEY> | <one-line description>"
allowed-tools: Read, Write, Edit, mcp__specship__specship_start, mcp__specship__specship_lint, mcp__specship__specship_cli_run, mcp__specship__specship_ready, mcp__specship__specship_spec, mcp__specship__specship_explore, mcp__specship__specship_read, mcp__specship__specship_edit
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
3. Ask the developer about the business before you draft, at most 7 questions
   in one message, in the order `specship_start` printed: actor, trigger,
   outcome, rules, data, examples, failures, out of scope. Skip what the
   ticket already answers. Never invent a business rule or a limit.
4. Draft or amend the spec under `specs/`. Activate the **spec-author** skill
   when it is available and follow its loop; otherwise copy the template
   `specship_start` printed and fill every `<…>`. The spec declares
   `depth: full` and each requirement has `## Intent`, `## Rules`, `## Data`,
   `## Examples`, `## Acceptance` and a `## Properties` block (or a waiver with
   a reason). For a Jira ticket add `jira_issue: <KEY>` to the frontmatter.
   Source files are blocked in this state — write only under `specs/`.
5. Lint loop: call `mcp__specship__specship_lint` with
   `{paths: ["specs/<file>.md"]}`. For each finding apply its `hint`; when it
   has a `question`, ask the developer and use the answer. Repeat until there
   are 0 errors, for at most 5 rounds; then show what is left.
6. Run the spec gate with `mcp__specship__specship_ready` (`{specId: "<REQ>"}`)
   and fix every finding. Its plan lists the cases the tests must cover.
7. Stop. Tell the developer the spec is ready for **approval 1** and that they
   give it in their own terminal with `specship approve --spec <REQ>`. You cannot
   approve. After approval the next command is `/specship:build <REQ>`.

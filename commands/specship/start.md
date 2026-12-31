---
description: Start a ticket — fetch the Jira issue (or take a description), open it into the "speccing" state, draft the spec and run the spec gate. Approval 1 is given by the developer in their terminal.
argument-hint: "<JIRA-KEY> | <one-line description>"
allowed-tools: Read, Write, Edit, mcp__specship__specship_start, mcp__specship__specship_lint, mcp__specship__specship_cli_run, mcp__specship__specship_ready, mcp__specship__specship_files, mcp__specship__specship_spec, mcp__specship__specship_explore, mcp__specship__specship_read, mcp__specship__specship_edit
---

# SpecShip Start: `$ARGUMENTS`

> **Fewer approvals.** Read every file you need in one `mcp__specship__specship_read`
> call and make all the edits of a step in one `mcp__specship__specship_edit` call —
> never one file per call. Each call may be a confirmation the developer gives.

> **No shell for this.** Do not run `ls`, `cat`, `mkdir`, `npx` or `specship`
> in the shell. To see what files exist call `mcp__specship__specship_files`;
> to read them call `mcp__specship__specship_read`; to run a `specship`
> command (for example `properties ledger`) call
> `mcp__specship__specship_cli_run`. Writing a file creates its folders.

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
4. Draft or amend the spec under `specs/`. If the **spec-author** skill is
   already loaded in this session, follow its loop. If it is not, do NOT look
   for its files on disk and do not guess a path: the steps and the template
   that `specship_start` printed are complete. Copy that template and fill
   every `<…>`. The spec declares
   `depth: full` and each requirement has `## Intent`, `## Rules`, `## Data`,
   `## Examples`, `## Acceptance` and a `## Properties` block (or a waiver with
   a reason). For a Jira ticket add `jira_issue: <KEY>` to the frontmatter.
   Source files are blocked in this state — write only under `specs/`.
5. Lint loop: the result of every `mcp__specship__specship_edit` on the spec
   or its ledger ends with a **Spec check** — the lint findings, the ledger it
   wrote and the spec gate, already run. Do NOT call
   `mcp__specship__specship_lint` or `mcp__specship__specship_ready` after an
   edit. For each finding apply its `fix` (the lint's `hint`); when it says
   "ask the developer" (the lint's `question`), ask and use the answer. While the check's `Next` line says errors can be
   fixed now, fix ALL of them in ONE `mcp__specship__specship_edit` and read
   the new check — do not stop. Repeat until there are 0 errors, for at
   most 5 rounds; then show what is left.
6. Spec gate: with 0 lint errors the check ends with `READY=yes` or
   `READY=no` for the requirement. Fix every finding of a `READY=no`. Under
   `READY=yes` it lists the values to confirm: every number in the Rules and
   Data that the ticket does not state. Show that list to the developer.
7. Stop. Tell the developer the spec is ready for **approval 1** and repeat
   the values to confirm: you chose them, the ticket did not state them, and
   only the developer can say they are right. They give the approval in their
   own terminal with `specship approve --spec <REQ>`; when the list is not
   empty the approval needs `--confirm-values`. You cannot
   approve. After approval the next command is `/specship:build <REQ>`.

---
description: Build an approved requirement — stages 5 to 12 (tests first, implement, static gate, test stage, review, report) in a worktree, stopping at approval 2 before the Bitbucket pull request.
argument-hint: "<REQ-ID>"
allowed-tools: mcp__specship__specship_cli_run, mcp__specship__specship_work, mcp__specship__specship_spec
---

# SpecShip Build: `$ARGUMENTS`

Runs the bundled `specship-build` workflow. You do not write code in this
session: the stages run headless in a worktree, each with its own tools.

1. Start the build: call `mcp__specship__specship_cli_run` with
   `{command: "build", args: ["$ARGUMENTS"]}`. It starts in the background and
   returns the run id. It refuses without approval 1 — then tell the developer to run
   `specship approve --spec $ARGUMENTS` in their terminal.
2. Follow the run with `mcp__specship__specship_work` (`{}`). When it stops at
   **approval 2**, get the report with `{action: "report"}`, summarize it and
   show the diff.
3. Stop. Approval 2 is the developer's: they run `specship approve` (stage 12
   then pushes the branch, raises the Bitbucket pull request and moves the Jira
   issue) or `specship reject --reason "…"` in their own terminal. You cannot
   approve, push or open a pull request.
4. If a stage failed, show its output with `mcp__specship__specship_cli_run`
   `{command: "workflow", args: ["runs"]}` and, once the cause is fixed, resume
   it with `{command: "workflow", args: ["resume", "<runId>"]}`.

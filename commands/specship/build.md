---
description: Build an approved requirement — stages 5 to 12 (tests first, implement, static gate, test stage, review, report) in a worktree, stopping at approval 2 before the Bitbucket pull request.
argument-hint: "<REQ-ID>"
allowed-tools: Bash, mcp__specship__specship_spec
---

# SpecShip Build: `$ARGUMENTS`

Runs the bundled `specship-build` workflow. You do not write code in this
session: the stages run headless in a worktree, each with its own tools.

1. Start the build:
   ```bash
   specship build $ARGUMENTS
   ```
   It refuses without approval 1 — then tell the developer to run
   `specship approve --spec $ARGUMENTS` in their terminal.
2. When the run stops at **approval 2**, summarize the report it printed and
   show the diff:
   ```bash
   specship work
   ```
3. Stop. Approval 2 is the developer's: they run `specship approve` (stage 12
   then pushes the branch, raises the Bitbucket pull request and moves the Jira
   issue) or `specship reject --reason "…"` in their own terminal. You cannot
   approve, push or open a pull request.
4. If a stage failed, show its output with `specship workflow runs` and offer
   `specship workflow resume <runId>` once the cause is fixed.

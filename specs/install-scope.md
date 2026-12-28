---
id: INSTALL-SCOPE-DOC
title: specship install is wiring-only — binary acquisition is a separate step
owner: specship
priority: high
jira_issue_REQ-SCOPE-001: SSHIP-504
jira_fingerprint_REQ-SCOPE-001: f4fd0d0fb7575c4d
jira_issue_REQ-SCOPE-002: SSHIP-507
jira_fingerprint_REQ-SCOPE-002: ae3427f9648214d1
jira_issue_REQ-SCOPE-003: SSHIP-510
jira_fingerprint_REQ-SCOPE-003: 5d1d11f36d2e253e
properties: none — written before the property contract (PROP-DOC); properties are added when a requirement is next changed
---

<!-- id: INSTALL-SCOPE-DOC -->
# `specship install` is wiring-only

Getting the `specship` binary onto a machine and wiring Claude Code are two
different jobs with different constraints:

- **Binary acquisition** — `npm i -g @specship/specship` (online) or the
  release bundle's `install.sh` / `install.ps1` (offline, no npm, no
  compiler). This is where package managers may appear.
- **`specship install`** — pure wiring: the Claude Code setup (MCP entry,
  permissions, hooks, slash commands, subagents, steering) plus preparing the
  target repo's `.specship/` index. By definition the binary already exists
  when this runs.

Today's interactive install violates that split: its "Step 1" offers to run
`npm install -g @specship/specship` — pointless (the running process IS the
binary), wrong on offline machines (no npm), and dangerous on bundle
installs (it would switch the install method underneath the user).

<!-- id: REQ-SCOPE-001 -->
## `specship install` MUST NOT invoke a package manager

The installer never executes npm/npx (or any package manager). In place of
the removed CLI-install step, it performs a read-only PATH check: when the
`specship` command is not resolvable on PATH (Claude Code launches
`specship serve --mcp` by name), it prints guidance naming both acquisition
routes — it never runs them. Uninstall's existing binary-removal path
(`specship uninstall` purging an npm-method install) is out of scope: that
is deliberate teardown, not acquisition.

implementations:
  - src/installer/index.ts:runInstallerWithOptions

## Acceptance
<!-- id: REQ-SCOPE-001.A1 -->
- No code path reachable from `specship install` executes `npm install`/
  `npx` (guarded by a source-scan test on the installer module).
<!-- id: REQ-SCOPE-001.A2 -->
- With `specship` absent from PATH, install still completes the wiring and
  prints guidance naming `npm i -g` and the offline bundle installer.

<!-- id: REQ-SCOPE-002 -->
## `specship install` MUST accept a target repo

`--path <repo>` wires and initializes a specific repository regardless of
the current directory (the project-local files and the `.specship/` index
land in `<repo>`), matching the bundle installer's `--path`. A nonexistent
path fails with a clear message before any wiring. Without `--path`,
behavior is unchanged (cwd).

implementations:
  - src/bin/specship.ts:main

## Acceptance
<!-- id: REQ-SCOPE-002.A1 -->
- `specship install --yes --location local --path <repo>` run from another
  directory writes `<repo>/.mcp.json`, `<repo>/.claude/settings.json`, and
  initializes `<repo>/.specship` — nothing lands in the invoking cwd.
<!-- id: REQ-SCOPE-002.A2 -->
- A nonexistent `--path` exits non-zero with a clear message and writes
  nothing.

<!-- id: REQ-SCOPE-003 -->
## The documentation MUST present the two steps as separate

README and the site's installation page lead with "get the CLI" (npm OR
offline bundle) as step 1 and "`specship install` = wiring only" as step 2;
the site drops the `npx @specship/specship install` one-shot that conflated
acquisition with wiring (it breaks on offline machines and hides the split).

implementations:
  - site/src/content/docs/getting-started/installation.md

## Acceptance
<!-- id: REQ-SCOPE-003.A1 -->
- The installation page's first command acquires the binary; wiring is a
  distinct step described as configuration-only.

<!-- id: REQ-SCOPE-004 -->
## The interactive install MUST offer global, current folder and custom folder

When nothing on the command line answers "where", an interactive
`specship install` asks one question with three answers, in this order:

1. **All projects (global)**: the user-level Gemini CLI config, with no
   project wiring and no index.
2. **This folder** (the default), showing the current directory: wires and
   indexes the current directory, as `--location local` does today.
3. **Another folder**: asks for a folder path, then wires and indexes that
   folder exactly as `--path <folder>` would.

`--path` and `--location` still answer the question. `--path` on its own
means a local install into that folder, with no prompt. `--location global`
or `--location local` skips the prompt as before, and `--yes` or a non-TTY
stdin keeps the "this folder" default. No new flag is added. The installer
never creates a folder.

implementations:
  - src/installer/index.ts:runInstallerWithOptions
  - src/installer/index.ts:resolveInstallFolder
  - src/bin/specship.ts:main

verifies:
  - __tests__/install-location-prompt.test.ts:reqScope004A1
  - __tests__/install-location-prompt.test.ts:reqScope004A2
  - __tests__/install-location-prompt.test.ts:reqScope004A3
  - __tests__/install-location-prompt.test.ts:reqScope004A4
  - __tests__/install-location-prompt.test.ts:reqScope004A4Tilde
  - __tests__/install-location-prompt.test.ts:reqScope004A5
  - __tests__/install-location-prompt.test.ts:reqScope004A5Cancel
  - __tests__/install-location-prompt.test.ts:reqScope004A6
  - __tests__/install-location-prompt.test.ts:reqScope004A7
  - __tests__/install-location-prompt.test.ts:reqScope004A8
  - __tests__/install-location-prompt.test.ts:reqScope004A9
  - __tests__/install-location-prompt.test.ts:reqScope004P1
  - __tests__/install-location-prompt.test.ts:reqScope004P2
  - __tests__/install-location-prompt.test.ts:reqScope004P3

## Acceptance
<!-- id: REQ-SCOPE-004.A1 -->
- With a TTY, no `--location`, no `--path` and no `--yes`, the installer
  asks one location question whose options are, in order, all projects
  (global), this folder (naming the current directory, preselected) and
  another folder.
<!-- id: REQ-SCOPE-004.A2 -->
- Choosing all projects writes only the user-level Gemini CLI config:
  nothing is written under the current directory and no `.specship/` index
  is created.
<!-- id: REQ-SCOPE-004.A3 -->
- Choosing this folder produces the same files as
  `specship install --location local` run in that folder.
<!-- id: REQ-SCOPE-004.A4 -->
- Choosing another folder and entering an existing directory writes
  `<folder>/.gemini/settings.json`, `<folder>/GEMINI.md` and
  `<folder>/.specship/`, and nothing in the directory the command was run
  from. A leading `~` expands to the home directory, and a relative path
  resolves against the directory the command was run from.
<!-- id: REQ-SCOPE-004.A5 -->
- Entering a path that does not exist, or is not a directory, prints a
  warning naming the resolved path and asks again. No folder is created.
  An empty answer or Ctrl-C cancels the install with exit code 0 and writes
  nothing.
<!-- id: REQ-SCOPE-004.A6 -->
- Entering an existing directory that is not inside a git work tree prints
  a warning that worktree-based workflows need git, and the install
  continues.
<!-- id: REQ-SCOPE-004.A7 -->
- `specship install --path <repo>` without `--location` asks no location
  question and installs locally into `<repo>`.
<!-- id: REQ-SCOPE-004.A8 -->
- `--yes`, or a stdin that is not a TTY, asks no location question and
  installs into the current folder.
<!-- id: REQ-SCOPE-004.A9 -->
- The follow-up questions (gate on drift and behaviour, integration setup)
  and the record in `~/.specship/installed-agents.json` use the chosen
  folder, not the directory the command was run from.

## Properties
<!-- id: REQ-SCOPE-004.P1 -->
- A typed folder path resolves to one absolute path: `~` and `~/x` go under the home directory, a relative path goes under the invoking directory, and an absolute path stays as typed apart from normalisation.
  kind: model
  target: src/installer/index.ts:resolveInstallFolder
  inputs: input built as one of `~`, `~/` + segments, `/` + segments, or segments alone, where segments is 1..4 names of length 1..10 from [a-z0-9._-] (excluding `.` and `..`) joined by `/`, with 0..2 leading or trailing spaces; cwd and home are absolute paths of 1..3 such segments
  oracle: result == path.resolve(base, rest) where base is home for `~` forms, cwd for relative forms and `/` for absolute forms, and rest is the trimmed input with any `~` or `~/` prefix removed
  covers: A4
<!-- id: REQ-SCOPE-004.P2 -->
- Resolving a folder that was already resolved, from any invoking directory, returns it unchanged.
  kind: idempotence
  target: src/installer/index.ts:resolveInstallFolder
  inputs: input built as in P1; cwd, home and a second invoking directory cwd2 are absolute paths of 1..3 segments of length 1..10 from [a-z0-9._-] (excluding `.` and `..`)
  oracle: resolveInstallFolder(r, cwd2, home) == r where r = resolveInstallFolder(input, cwd, home)
  covers: A4
<!-- id: REQ-SCOPE-004.P3 -->
- Any typed text resolves to an absolute path without throwing.
  kind: total
  target: src/installer/index.ts:resolveInstallFolder
  inputs: input is any string of length 0..40 over printable ASCII; cwd and home as in P2
  oracle: path.isAbsolute(result) == true and no exception is raised
  covers: A4

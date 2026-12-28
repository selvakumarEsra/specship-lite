---
id: GIT-DOC
title: Git tools in the SpecShip MCP server
owner: specship
priority: high
depends_on: [GUARD-DOC]
---

<!-- id: GIT-DOC -->
# Git tools in the SpecShip MCP server

Client installs of Gemini CLI run without YOLO mode, by policy, so every
`run_shell_command` that calls `git` asks the developer to confirm. SpecShip-lite
serves the everyday git operations as its own MCP tools instead. The developer
trusts the `specship` server once, through the `--trust` policy or the managed
administrator policy, and the git tools run without a prompt each time.

Removing the prompt moves the safety check into SpecShip. Every tool enforces the
same rules the guards already apply to the shell: source is committed only while
a requirement is being built, protected branches are never committed to or pushed,
and a push happens only at stage 12, after approval 2 (REQ-GUARD-003,
REQ-GUARD-012).

The tools are written for SpecShip-lite. They run the `git` executable directly,
with no shell, and add no runtime dependency (REQ-LITE-001).

The project folder is not always a repository. A team often keeps one folder
that holds several services, each its own repository (`AOE/app-service`,
`AOE/gateway-service`, …), and opens Gemini CLI on that folder. Found on
2026-12-28 at a client: every git tool failed with "Not a git repository"
because the folder itself was not one, and the model fell back to `git -C` in
the shell, which asks for approval each time. The tools therefore act on any
repository inside the project folder (REQ-GIT-002) and can list them
(REQ-GIT-012).

Tools:

| Tool | Kind |
|---|---|
| `specship_yolo_git_repos`, `specship_yolo_git_status`, `specship_yolo_git_diff`, `specship_yolo_git_log`, `specship_yolo_git_show`, `specship_yolo_git_blame` | read |
| `specship_yolo_git_raw` | read, allowlisted subcommands |
| `specship_yolo_git_add`, `specship_yolo_git_commit`, `specship_yolo_git_smart_commit` | write, guarded |
| `specship_yolo_git_push` | write, stage 12 only (specified; not served yet) |

Non-goals:

- No tools that create, switch, merge, rebase or reset branches, or that rewrite
  history. Branch setup belongs to `/specship:start` and the build workflow.
- No pull-request creation. Stage 12 of `/specship:build` opens the pull request.
- No use of git with a shell, and no new runtime package.
- Gemini CLI is the only target (REQ-LITE-006).

<!-- id: REQ-GIT-001 -->
## The read tools MUST report repository state without changing it

`specship_yolo_git_status` reports the current branch, its upstream and how far
ahead or behind it is, and the staged, modified, deleted, renamed and untracked
files. `specship_yolo_git_diff` shows unstaged changes by default, staged changes with
`staged`, or a comparison given as `revisionRange`, as `from` and `to`, or as
`from` alone; it can be narrowed to one `filePath` and summarised as `stat`,
`nameStatus` or `nameOnly`. `specship_yolo_git_log` returns the last `maxCount`
commits (default 10, at most 200), optionally `oneline`, with `stat`, or over a
range. `specship_yolo_git_show` shows one commit, and `specship_yolo_git_blame` annotates
one file, optionally a line range. None of them changes the index, the working
tree, refs or config.

implementations:
  - src/mcp/git-tools.ts:handleGitRead
  - src/git/read.ts:buildDiffArgs
  - src/git/read.ts:buildLogArgs
  - src/git/read.ts:parseStatus

verifies:
  - __tests__/git-read-tools.test.ts:reqGit001A1
  - __tests__/git-read-tools.test.ts:reqGit001A2
  - __tests__/git-read-tools.test.ts:reqGit001A3
  - __tests__/git-read-tools.test.ts:reqGit001A4
  - __tests__/git-read-tools.test.ts:reqGit001A5
  - __tests__/git-read-tools.test.ts:reqGit001ShowBlame
  - __tests__/git-read-tools.test.ts:reqGit001P1
  - __tests__/git-read-tools.test.ts:reqGit001P2

## Acceptance
<!-- id: REQ-GIT-001.A1 -->
- On a repository with one staged, one modified and one untracked file, `specship_yolo_git_status` returns the branch name and each file in its own list.
<!-- id: REQ-GIT-001.A2 -->
- `specship_yolo_git_diff` with `staged: true` shows only the staged change; with `revisionRange: "main..feature"` it shows the commits' changes; with `nameStatus: true` each line is a status letter and a path.
<!-- id: REQ-GIT-001.A3 -->
- `specship_yolo_git_log` with no `maxCount` returns at most 10 commits, and a `maxCount` above 200 returns at most 200.
<!-- id: REQ-GIT-001.A4 -->
- After any sequence of read-tool calls, `git status --porcelain`, the refs and `.git/config` are byte-identical to before.
<!-- id: REQ-GIT-001.A5 -->
- A `revisionRange`, `from`, `to` or `filePath` that begins with `-` is refused as an invalid argument and git is not run.

## Properties
<!-- id: REQ-GIT-001.P1 -->
- Any user-supplied revision or path reaches git only as a separate argument after its option, never as an option itself.
  kind: invariant
  target: src/git/read.ts:buildDiffArgs
  inputs: staged, stat, nameStatus, nameOnly each true or false; revisionRange, from, to, filePath each absent or a string of length 1..30 over [A-Za-z0-9._/~^-] including strings that start with `-`
  oracle: either the builder throws an invalid-argument error for an input starting with `-`, or every supplied value appears in the result at an index after the `--` separator (paths) or as a whole element that does not start with `-` (revisions)
  covers: A5
<!-- id: REQ-GIT-001.P2 -->
- A log request never asks git for more than 200 commits, and asks for 10 when no count is given.
  kind: invariant
  target: src/git/read.ts:buildLogArgs
  inputs: maxCount absent, or an integer from -5..1000, or a non-integer number from 0..1000; oneline and stat each true or false; revisionRange absent or one of `main..HEAD`, `HEAD~3..HEAD`
  oracle: the value after `-n` is min(200, max(1, floor(maxCount))) when maxCount is a number ≥ 1, else 10
  covers: A3

<!-- id: REQ-GIT-002 -->
## Every git tool MUST act only on a repository inside the project, or one of its worktrees

A repository belongs to the project when its git folder (the one its
worktrees share) is inside the project folder, or when it is the repository
that holds the project folder. So the project folder may itself be a
repository, may sit inside one, or may be a plain folder that holds several
repositories, at any depth. A worktree of a repository that belongs to the
project belongs to it too, wherever the worktree is (the build workflow stages
work in worktrees outside the project).

`repoPath` is optional. Relative paths are taken from the project folder, and
symlinks are followed first. A `repoPath` naming any folder of a repository
that belongs to the project acts on that repository's top level. Any other
path is refused before git runs. Without `repoPath` the tools act on the
repository holding the project folder. When the project folder is not inside
a repository, the call is refused with a message listing the repositories
found inside it (REQ-GIT-012), so the caller can name one.

implementations:
  - src/git/policy.ts:decideRepoScope
  - src/git/policy.ts:scopeRepo

verifies:
  - __tests__/git-scope-raw.test.ts:reqGit002A1
  - __tests__/git-scope-raw.test.ts:reqGit002A2
  - __tests__/git-scope-raw.test.ts:reqGit002A3
  - __tests__/git-write-multi.test.ts:reqGit002A4
  - __tests__/git-write-multi.test.ts:reqGit002A5
  - __tests__/git-write-multi.test.ts:layoutMatrix
  - __tests__/git-scope-raw.test.ts:reqGit002P1

## Acceptance
<!-- id: REQ-GIT-002.A1 -->
- With no `repoPath`, the tools act on the repository holding the project folder.
<!-- id: REQ-GIT-002.A2 -->
- A `repoPath` naming a worktree created by the build workflow is accepted.
<!-- id: REQ-GIT-002.A3 -->
- A `repoPath` outside the project and its worktrees, or a symlink inside the project that points outside it, is refused with a message naming the resolved path, and git is not run.
<!-- id: REQ-GIT-002.A4 -->
- In a project folder that is not a repository and holds two repositories, `app-service` and `libs/gateway`, `repoPath: "app-service"` acts on `app-service`, `repoPath: "libs/gateway/src"` acts on `libs/gateway`, and a worktree of `app-service` outside the project folder is accepted.
<!-- id: REQ-GIT-002.A5 -->
- In that project folder, a call without `repoPath` is refused, and the message names both repositories and says to pass one as `repoPath`.

## Properties
<!-- id: REQ-GIT-002.P1 -->
- A repository is accepted only when its git folder is inside the project folder or is the git folder of the repository holding the project.
  kind: authorization
  target: src/git/policy.ts:decideRepoScope
  inputs: project an absolute path of 1..3 segments; projectGitDir absent, or an absolute path that is the project, an ancestor of it, or an unrelated path, followed by `.git`; repoGitDir absent, or built as projectGitDir, a path inside the project 1..3 segments deep, the project's parent or a sibling of the project, or a path with `..` segments that leaves the project, followed by `.git`; segments of length 1..8 from [a-z0-9_-]
  oracle: accepted == (repoGitDir is present and (normalize(repoGitDir) is the project or inside it, or projectGitDir is present and normalize(repoGitDir) == normalize(projectGitDir)))
  covers: A3, A4
  tags: security

<!-- id: REQ-GIT-003 -->
## `specship_yolo_git_raw` MUST run only allowlisted read-only git commands

`args` is a list of git arguments. The first argument must be one of `log`,
`show`, `diff`, `blame`, `status`, `rev-parse`, `ls-files`, `merge-base`,
`describe`, `shortlog`, `cat-file` or `branch`. `branch` takes only the
options `--list`, `-a`, `-r`, `-v` and `--show-current`, and a name only
together with `--list`, because `git branch <name>` creates a branch. Any
option before the subcommand (`-c`, `-C`, `--git-dir`, `--work-tree`,
`--exec-path` and the rest) is refused. These options are refused anywhere:
`--output`, `--upload-pack`, `--receive-pack`, `--exec` and `--ext-diff`, which
write files or run programs, and `--no-index` and `--contents`, which read
files outside the repository. `diff`, `show` and `log` always run with
`--no-ext-diff` and `--no-textconv`, so repository config cannot make them run
an external program.

implementations:
  - src/git/policy.ts:decideRawArgs

verifies:
  - __tests__/git-scope-raw.test.ts:reqGit003A1
  - __tests__/git-scope-raw.test.ts:reqGit003A2
  - __tests__/git-scope-raw.test.ts:reqGit003A3
  - __tests__/git-scope-raw.test.ts:reqGit003A4
  - __tests__/git-scope-raw.test.ts:reqGit003A5
  - __tests__/git-scope-raw.test.ts:reqGit003A6
  - __tests__/git-scope-raw.test.ts:reqGit003P1

## Acceptance
<!-- id: REQ-GIT-003.A1 -->
- `["log", "origin/main..HEAD", "--oneline"]`, `["diff", "--stat"]` and `["branch", "-a"]` run.
<!-- id: REQ-GIT-003.A2 -->
- `["push"]`, `["commit", "-m", "x"]`, `["reset", "--hard"]`, `["config", "user.name", "x"]`, `["branch", "-D", "x"]`, `["-c", "core.pager=sh", "log"]` and `["diff", "--output=/tmp/x"]` are refused with a message naming the rejected argument, and git is not run.
<!-- id: REQ-GIT-003.A3 -->
- An empty `args` list is refused.
<!-- id: REQ-GIT-003.A4 -->
- `["branch", "new-name"]` and `["branch", "-a", "new-name"]` are refused, and `["branch", "--list", "feat*"]` runs; no branch is created.
<!-- id: REQ-GIT-003.A5 -->
- `["diff", "--no-index", "/etc/hosts", "/dev/null"]` and `["blame", "--contents", "/etc/hosts", "a.txt"]` are refused.
<!-- id: REQ-GIT-003.A6 -->
- With `diff.external` set in the repository config to a program that writes a marker file, `["diff"]` and `["show"]` run without creating the marker.

## Properties
<!-- id: REQ-GIT-003.P1 -->
- No argument list whose subcommand is outside the allowlist, or that carries a refused option anywhere, is ever allowed.
  kind: authorization
  target: src/git/policy.ts:decideRawArgs
  inputs: a first element drawn from the allowlist, from 15 write subcommands (push, commit, reset, checkout, switch, merge, rebase, config, remote, tag, clean, stash, rm, mv, apply) or from the global options (`-c`, `-C`, `--git-dir`, `--work-tree`, `--exec-path`, `-p`); followed by 0..5 elements each drawn from benign options (`--oneline`, `--stat`, `-n`, `5`, `HEAD`, `main..HEAD`), the refused options (with and without `=value`), the `branch` read options (`--list`, `-a`, `-r`, `-v`, `--show-current`) or `branch` mutators (`-d`, `-D`, `-m`, `-M`, `--delete`, `-f`)
  oracle: decision.allow == (first in allowlist and no element equals a refused option or starts with one followed by `=` and (first != "branch" or (every element starting with `-` is a branch read option and (no element is a name or `--list` is present))))
  covers: A1, A2, A4, A5
  tags: security

<!-- id: REQ-GIT-004 -->
## Staging MUST refuse guard, credential and index files

`specship_yolo_git_add` takes `files`. `["."]` stages every change in the working
tree except refused paths, which it lists as skipped. A refused path named
explicitly fails the whole call and stages nothing. Refused paths are guard files
(REQ-GUARD-002), files under `.specship/`, credential files SpecShip knows
about, and paths outside the repository.

implementations:
  - src/git/policy.ts:planStaging
  - src/mcp/git-tools.ts:handleGitAdd

verifies:
  - __tests__/git-write-multi.test.ts:reqGit004A1
  - __tests__/git-write-multi.test.ts:reqGit004A2
  - __tests__/git-write-multi.test.ts:reqGit004A3
  - __tests__/git-write-multi.test.ts:reqGit004A4
  - __tests__/git-write-multi.test.ts:nestedRepoIsNeverStaged
  - __tests__/git-write-multi.test.ts:reqGit004P1

## Acceptance
<!-- id: REQ-GIT-004.A1 -->
- With changes to `src/a.ts` and `specship.config.json`, `files: ["."]` stages `src/a.ts`, leaves `specship.config.json` unstaged and names it as skipped.
<!-- id: REQ-GIT-004.A2 -->
- `files: ["src/a.ts", ".specship/specship.db"]` stages nothing and names `.specship/specship.db` as refused.
<!-- id: REQ-GIT-004.A3 -->
- `files: ["../outside.txt"]` is refused and stages nothing.
<!-- id: REQ-GIT-004.A4 -->
- `files: ["src"]` stages the changed files under `src/`, and a changed guard file under it is named as skipped.

## Properties
<!-- id: REQ-GIT-004.P1 -->
- A staging plan never includes a guard file, a `.specship/` path or a path outside the repository.
  kind: authorization
  target: src/git/policy.ts:planStaging
  inputs: changed a list of 0..10 repo-relative paths built from 1..3 segments of length 1..8 from [a-z0-9._-], mixed with guard file names, `.specship/` paths and `..` paths; request either `["."]` or a list of 1..5 entries drawn from the same pool
  oracle: plan.stage contains no path p with isGuardFile(p) or p under `.specship/` or p escaping the repository; and when request is explicit and names any refused path, plan.stage is empty
  covers: A1, A2, A3
  tags: security

<!-- id: REQ-GIT-005 -->
## A commit through the tools MUST pass the same gate as the pre-commit hook

`specship_yolo_git_commit` and `specship_yolo_git_smart_commit` refuse to commit when the
staged files change source and the work state is not `building` or
`awaiting-final` and no bypass is recorded, exactly as `decidePreCommit`
decides (REQ-GUARD-012). Spec and documentation files may be committed in any
work state. A commit on a protected branch (REQ-GIT-009) is refused in every
state. The tools never pass `--no-verify`, so the repository's pre-commit hook
still runs.

The work state and branch rules are the project's, also when the repository
is one of several inside the project folder.

implementations:
  - src/mcp/git-tools.ts:handleGitCommit
  - src/git/policy.ts:decideCommit
  - src/guard/git-guard.ts:decidePreCommit

verifies:
  - __tests__/git-write-multi.test.ts:reqGit005A1
  - __tests__/git-write-multi.test.ts:reqGit005A2
  - __tests__/git-write-multi.test.ts:reqGit005A3
  - __tests__/git-write-multi.test.ts:reqGit005A4
  - __tests__/git-write-multi.test.ts:reqGit005A5
  - __tests__/git-write-multi.test.ts:reqGit005Bypass
  - __tests__/git-write-multi.test.ts:reqGit005P1

## Acceptance
<!-- id: REQ-GIT-005.A1 -->
- In the `idle` state, a commit staging `src/a.ts` is refused with the pre-commit guard's message; a commit staging only `specs/x.md` succeeds.
<!-- id: REQ-GIT-005.A2 -->
- In the `building` state, a commit staging `src/a.ts` on a feature branch succeeds.
<!-- id: REQ-GIT-005.A3 -->
- On branch `main`, a commit is refused in every work state with a message naming the protected branch.
<!-- id: REQ-GIT-005.A4 -->
- A pre-commit hook that exits non-zero fails the tool call with the hook's output, and no commit is created.
<!-- id: REQ-GIT-005.A5 -->
- With nothing staged, the commit is refused as empty.

## Properties
<!-- id: REQ-GIT-005.P1 -->
- A commit is allowed only when the pre-commit gate allows it and the branch is not protected.
  kind: authorization
  target: src/git/policy.ts:decideCommit
  inputs: state one of the six work states; a bypass recorded or not; staged a list of 1..6 paths drawn from `src/` files, `specs/` and `docs/` markdown and README.md; branch drawn from main, master, develop, release/1.0, feature/x, fix/y; protected rules the defaults
  oracle: decision.allow == (decidePreCommit(state, staged).allow and not isProtectedBranch(branch, rules))
  covers: A1, A2, A3
  tags: security

<!-- id: REQ-GIT-006 -->
## Commit messages MUST be conventional and carry the ticket and requirement

The subject must be conventional: `type(scope)!: summary`, where type is one
of `feat`, `fix`, `docs`, `refactor`, `test`, `chore`, `perf`, `build`, `ci`,
`style` or `revert`, and scope and `!` are optional. A message whose subject is
not conventional, or is empty, is refused. When the work state carries a Jira
ticket key and the subject does not start with it, SpecShip prefixes
`<KEY>: `. When the work state has an active requirement and the message does
not mention it, SpecShip appends a `Spec: <REQ-ID>` trailer. The tool result
shows the final message.

implementations:
  - src/git/policy.ts:completeCommitMessage

verifies:
  - __tests__/git-write-multi.test.ts:reqGit006A1
  - __tests__/git-write-multi.test.ts:reqGit006A2
  - __tests__/git-write-multi.test.ts:reqGit006A3
  - __tests__/git-write-multi.test.ts:reqGit006A4
  - __tests__/git-write-multi.test.ts:reqGit006P1
  - __tests__/git-write-multi.test.ts:reqGit006P2

## Acceptance
<!-- id: REQ-GIT-006.A1 -->
- With ticket `SSHIP-12` and requirement `REQ-AUTH-001`, the message `feat(auth): add lockout` is committed as `SSHIP-12: feat(auth): add lockout` with the trailer `Spec: REQ-AUTH-001`.
<!-- id: REQ-GIT-006.A2 -->
- `SSHIP-12: fix: handle null` that already mentions `REQ-AUTH-001` in its body is committed unchanged.
<!-- id: REQ-GIT-006.A3 -->
- `updated stuff` and an empty or whitespace-only message are refused, naming the conventional format, and no commit is created.
<!-- id: REQ-GIT-006.A4 -->
- With no ticket and no active requirement, a conventional message is committed unchanged.

## Properties
<!-- id: REQ-GIT-006.P1 -->
- Completing a completed message changes nothing.
  kind: idempotence
  target: src/git/policy.ts:completeCommitMessage
  inputs: subject `type(scope)?!?: summary` with type from the eleven, scope absent or 1..10 chars of [a-z0-9-], summary 1..60 printable chars; body absent or 0..3 lines of 0..60 printable chars; ticket absent or matching [A-Z]{2,6}-[0-9]{1,5}; requirement absent or matching REQ-[A-Z]{2,8}-[0-9]{3}
  oracle: completeCommitMessage(completeCommitMessage(m, ctx), ctx) == completeCommitMessage(m, ctx)
  covers: A1, A2
<!-- id: REQ-GIT-006.P2 -->
- Completion keeps the author's subject and body text and only adds the prefix and trailer.
  kind: invariant
  target: src/git/policy.ts:completeCommitMessage
  inputs: as P1
  oracle: the completed message contains the original subject text after any `<KEY>: ` prefix, contains every original body line in order, starts with `<ticket>: ` when a ticket is given, and mentions the requirement when one is given
  covers: A1, A4

<!-- id: REQ-GIT-007 -->
## `specship_yolo_git_smart_commit` MUST stage, commit and summarise in one call

It stages `files` (default `["."]`) under REQ-GIT-004, commits under REQ-GIT-005
and REQ-GIT-006, and returns the commit hash, branch, final message, the
committed files with their status, the diffstat, and whether the working tree is
clean afterwards with any files left modified or untracked. If the commit is
refused, the files it staged are unstaged again, so a refused call leaves the
index as it found it.

It can commit several repositories of the project in one call: `repoPaths`
names them, or `allRepos: true` takes every repository of the project
(REQ-GIT-012) that has changes. Each repository is staged, checked and
committed on its own with the same message, so a refusal in one leaves the
others' commits in place and its own index as it was. The result has one
entry per repository, and the call is an error when any repository failed.

properties: none — composes REQ-GIT-004, REQ-GIT-005 and REQ-GIT-006, whose decisions carry the properties; A2 checks the index is restored

implementations:
  - src/mcp/git-tools.ts:handleGitSmartCommit

verifies:
  - __tests__/git-write-multi.test.ts:reqGit007A1
  - __tests__/git-write-multi.test.ts:reqGit007A2
  - __tests__/git-write-multi.test.ts:reqGit007A3

## Acceptance
<!-- id: REQ-GIT-007.A1 -->
- In `building` on a feature branch with two changed files, one call commits both and returns the hash, both files as `modified` or `new file`, a diffstat, and `clean: true`.
<!-- id: REQ-GIT-007.A2 -->
- When the commit is refused (for example `main`, or a non-conventional message), the index after the call equals the index before it.
<!-- id: REQ-GIT-007.A3 -->
- In a project folder holding three repositories, two with changes on feature branches and one on `main` with changes, `allRepos: true` commits the two, refuses the third naming its protected branch with its index unchanged, and returns three entries.

<!-- id: REQ-GIT-008 -->
## `specship_yolo_git_push` MUST push only at stage 12, after approval 2

The push is allowed only when the work state records approval 2 for the active
requirement, the current branch is the work state's branch, and that branch is
not protected. It pushes the current branch to `remote` (default `origin`),
setting upstream unless `setUpstream` is false. There is no force option, and
the tool never passes `--force`, `--force-with-lease`, `--no-verify` or a
refspec other than the current branch, so the pre-push hook still runs. The
decision agrees with guard G9 and with `decidePrePush`.

implementations:
  - src/mcp/git-tools.ts:handleGitPush
  - src/guard/work-state.ts:hasApproval

## Acceptance
<!-- id: REQ-GIT-008.A1 -->
- In `awaiting-final` without approval 2, a push is refused with G9's reason (stage 12, approval 2), and nothing is pushed.
<!-- id: REQ-GIT-008.A2 -->
- With approval 2 on the work state's branch, the branch is pushed to a local bare remote with upstream set, and the result names the branch and remote.
<!-- id: REQ-GIT-008.A3 -->
- With approval 2 but on a different branch than the work state's, or on a protected branch, the push is refused.
<!-- id: REQ-GIT-008.A4 -->
- A remote that does not exist fails the call with git's message and changes no state.

## Properties
<!-- id: REQ-GIT-008.P1 -->
- A push is allowed only with approval 2, on the work state's branch, when that branch is not protected.
  kind: authorization
  target: new:src/git/policy.ts:decidePush
  inputs: state one of the six work states; approvals any subset of {1, 2}; work-state branch absent or drawn from feature/a, feature/b, main; current branch drawn from feature/a, feature/b, main, release/2.0; protected rules the defaults
  oracle: decision.allow == (2 in approvals and current == stateBranch and not isProtectedBranch(current, rules)), and when refused for a missing approval 2 the reason names stage 12
  covers: A1, A3
  tags: security

<!-- id: REQ-GIT-009 -->
## Branch rules MUST come from `specship.config.json`

A `git` section holds `protectedBranches`, a list of names and glob patterns.
Without the section, the protected branches are `main`, `master`, `develop` and
`release/*`. Because `specship.config.json` is a guard file, the agent cannot
change these rules.

implementations:
  - src/git/policy.ts:loadGitRules
  - src/git/policy.ts:isProtectedBranch
  - src/mcp/git-tools.ts:handleGitRead

verifies:
  - __tests__/git-rules-trust-run.test.ts:reqGit009A1
  - __tests__/git-rules-trust-run.test.ts:reqGit009A2
  - __tests__/git-rules-trust-run.test.ts:reqGit009A3
  - __tests__/git-rules-trust-run.test.ts:reqGit009P1

## Acceptance
<!-- id: REQ-GIT-009.A1 -->
- With no `git` section, `main`, `master`, `develop` and `release/1.2` are protected and `feature/x` is not.
<!-- id: REQ-GIT-009.A2 -->
- With `git.protectedBranches: ["trunk", "hotfix/*"]`, `trunk` and `hotfix/9` are protected and `main` is not.
<!-- id: REQ-GIT-009.A3 -->
- An invalid `git` section (not an object, or a list with a non-string) falls back to the defaults and the tools report a configuration warning.

## Properties
<!-- id: REQ-GIT-009.P1 -->
- A branch is protected exactly when it equals a listed name or matches a listed `prefix/*` pattern.
  kind: model
  target: src/git/policy.ts:isProtectedBranch
  inputs: rules a list of 0..4 entries, each a name of 1..8 chars from [a-z0-9-] or such a name followed by `/*`; branch a name of 1..8 chars from [a-z0-9-], optionally followed by `/` and 1..8 such chars, or equal to one of the rule names
  oracle: result == rules.some(r => r.endsWith('/*') ? branch.startsWith(r.slice(0, -1)) : branch == r)
  covers: A1, A2

<!-- id: REQ-GIT-010 -->
## The trust policies MUST cover every git tool

So that one trust decision covers git work, the `--trust` policy
(REQ-GEMINI-009) and the managed administrator policy (REQ-GUARD-015) both allow
all fifteen `specship_yolo_git_*` tools: the seven read tools and the eight write tools (the four of REQ-SHELL-004..007 included). The read tools also join the agy driver's
per-step allow rule (REQ-AGY-002). The G9 shell denial of `git push` is
unchanged. The G10 rule for connector writes does not apply to the git tools,
because they enforce their own gates.

properties: none — the policies are fixed text; the examples check each rendered file

implementations:
  - src/mcp/readonly-tools.ts:ReadOnlySpecShipTools
  - src/installer/targets/gemini.ts:renderGeminiPolicyToml
  - src/installer/targets/gemini.ts:renderGeminiAdminPolicyToml

verifies:
  - __tests__/git-rules-trust-run.test.ts:reqGit010A1
  - __tests__/git-rules-trust-run.test.ts:reqGit010A2
  - __tests__/git-rules-trust-run.test.ts:reqGit010A3
  - __tests__/installer-targets.test.ts:geminiPlainInstallWritesNoPolicyFile

## Acceptance
<!-- id: REQ-GIT-010.A1 -->
- The `--trust` policy and the administrator policy each list all fifteen `specship_yolo_git_*` tools under a `decision = "allow"` rule for `mcpName = "specship"`.
<!-- id: REQ-GIT-010.A2 -->
- The administrator policy still denies `run_shell_command` with the prefix `git push`.
<!-- id: REQ-GIT-010.A3 -->
- The seven read tools are in `ReadOnlySpecShipTools`; the eight write tools are not.
<!-- id: REQ-GIT-010.A4 -->
- `specship install` without `--trust` writes no policy file, so the git tools are refused auto-approval and Gemini CLI asks before each one until the developer trusts the server or an administrator places the managed policy.

<!-- id: REQ-GIT-011 -->
## Git failures MUST come back as tool errors, never hang

Each git call has a time limit (30 seconds; 120 for push) and an output limit
(1 MB, truncated with a note). A failure, a timeout or a refusal returns an MCP
error result with a one-line reason and git's message, never a stack trace. Git
runs with no interactive prompts, so a remote that asks for credentials fails
instead of waiting.

properties: none — process plumbing around one git call; the examples drive the timeout, the truncation and the prompt-free push

implementations:
  - src/git/run.ts:runGit
  - src/git/run.ts:gitEnv
  - src/mcp/git-tools.ts:gitFailure

verifies:
  - __tests__/git-rules-trust-run.test.ts:reqGit011A1
  - __tests__/git-rules-trust-run.test.ts:reqGit011A2
  - __tests__/git-rules-trust-run.test.ts:reqGit011A3
  - __tests__/git-rules-trust-run.test.ts:reqGit011Errors
  - __tests__/git-run-spawn.test.ts:reqGit011A4

## Acceptance
<!-- id: REQ-GIT-011.A1 -->
- A git command that exceeds its time limit is stopped and returns an error naming the limit.
<!-- id: REQ-GIT-011.A2 -->
- Output above 1 MB is cut at 1 MB and the result says it was truncated.
<!-- id: REQ-GIT-011.A3 -->
- A push to an HTTPS remote with no stored credentials returns an error within the time limit instead of waiting for a password.
<!-- id: REQ-GIT-011.A4 -->
- On Windows, the tools find `git` on PATH and run it without a shell.

<!-- id: REQ-GIT-012 -->
## `specship_yolo_git_repos` MUST list the project's repositories

It lists the repository holding the project folder, if there is one, and every
repository inside the project folder up to four folders deep. It does not
look inside `node_modules`, build output or hidden folders other than the
repositories' own. For each repository it returns its path relative to the
project folder, the absolute path to pass as `repoPath`, the branch, the
upstream with the ahead and behind counts, and the number of staged, changed
and untracked files. It stops after 100 repositories and says so. Like the
other read tools it changes nothing.

properties: none — one directory walk and one git status per repository; the examples build real nested repositories

implementations:
  - src/git/policy.ts:findRepos
  - src/mcp/git-tools.ts:handleGitRepos

verifies:
  - __tests__/git-write-multi.test.ts:reqGit012A1
  - __tests__/git-write-multi.test.ts:reqGit012A2
  - __tests__/git-write-multi.test.ts:reqGit012A3

## Acceptance
<!-- id: REQ-GIT-012.A1 -->
- In a project folder that is not a repository and holds `app-service` and `libs/gateway`, the tool lists both with their branches, and `app-service` shows one changed file.
<!-- id: REQ-GIT-012.A2 -->
- When the project folder is itself a repository, it is listed first, with the path `.`.
<!-- id: REQ-GIT-012.A3 -->
- A repository inside `node_modules` is not listed.

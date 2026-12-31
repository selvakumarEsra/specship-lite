---
id: SHELL-DOC
title: Gemini uses SpecShip's tools, not the shell, for git, builds and services
owner: specship
priority: high
---

<!-- id: SHELL-DOC -->
# Gemini uses SpecShip's tools, not the shell, for git, builds and services

The god tools (GIT-DOC, BUILD-DOC, SVC-DOC) exist so that Gemini CLI can run
git, builds and local services without a confirmation prompt for every
command. On a client's machine on 2026-12-28, Gemini 3.8 Flash still ran
`git log`, `mvn clean install` and `java -version` through
`run_shell_command`, and each one asked the developer for approval.

A review of the 36 god tools against the commands developers run found two
kinds of gap:

- **Nothing steers the model at the moment it picks the shell.** The tool
  descriptions say "use this instead of the shell", but the MCP server's
  instructions do not mention the shell at all, and no policy redirects a
  shell command to its tool.
- **Common commands have no tool:** creating and switching branches, fetch
  and pull, stash, unstaging, Gradle builds, installing locked dependencies,
  tool versions (`java -version`, `mvn -v`, `node -v`), finding which program
  holds a port, and the read-only git commands `grep`, `reflog`, `remote -v`,
  `tag -l` and `worktree list`.

This document closes both. One table of shell commands and the tools that
cover them (REQ-SHELL-001) drives the policy redirects (REQ-SHELL-002) and the
instructions the model reads (REQ-SHELL-003). New tools fill the gaps
(REQ-SHELL-004 to REQ-SHELL-011).

Non-goals:

- Pushing stays the developer's or the ship stage's (guard G9); no tool pushes
  and the shell `git push` stays denied.
- No tool discards work: no `git restore <file>`, `git checkout -- <file>`,
  `git reset --hard`, `git clean`, `git stash drop` or branch deletion. Those
  stay in the developer's hands.
- No tool adds, removes or upgrades a dependency. Installing what the
  lockfile already names is covered; `npm install <package>` is not, and the
  shell form keeps its usual prompt.
- A shell command no tool covers is never denied by these rules.
- Gemini CLI is the only target (REQ-LITE-006).

The table is one new module, so the package file budget of REQ-SLIM-001.A2
is raised from 762 to 764.

<!-- id: REQ-SHELL-001 -->
## One table MUST map each covered shell command to the tool that replaces it

The table lists, for each shell command a SpecShip tool fully covers, the
command forms (exact prefixes, or a pattern for an exact command such as
`npm install` with no package), the tool to call instead, and a one-line
hint with example arguments. Every tool it names is served by the MCP
server. A command is in the table only when the tool covers every form the
entry matches; where one form is covered and another is not (`npm install`
versus `npm install lodash`, `git checkout -b x` versus `git checkout --
file`), the entry matches only the covered form.

The table covers: `git status`, `diff`, `log`, `show`, `blame`, `add`,
`commit`, `branch`, `switch`, `checkout -b`, `fetch`, `pull`, `stash`,
`restore --staged`, `reset HEAD --`, the read-only `rev-parse`, `ls-files`,
`merge-base`, `describe`, `shortlog`, `cat-file`, `grep`, `reflog`,
`remote -v`, `tag -l` and `worktree list`; Maven (`mvn`, `mvnw`), Gradle
(`gradle`, `gradlew`), `npm run`, `npm test`, `npm ci`, `npm install` with no
package, `npm ls`, `outdated`, `audit`, `explain`, `view` and `config get`,
`npx`, `node <file>`; the version commands of Java, Maven, Gradle, Node,
npm, git, Docker and Python, `where` and `which`; `netstat` and `lsof -i`;
`curl` and `Invoke-WebRequest` to `localhost` or `127.0.0.1`; and `docker
ps`, `docker logs` and `docker compose`.

implementations:
  - src/mcp/shell-redirects.ts:SHELL_REDIRECTS

properties: none — a fixed table; the examples check it against the served tools and the rule syntax Gemini accepts

verifies:
  - __tests__/shell-coverage.test.ts:reqShell001A1
  - __tests__/shell-coverage.test.ts:reqShell001A2

## Acceptance
<!-- id: REQ-SHELL-001.A1 -->
- Every tool named in the table is in the server's tool list, and every entry has at least one command form and a hint.
<!-- id: REQ-SHELL-001.A2 -->
- The table's forms match `git log --oneline -5`, `mvn clean install`, `./mvnw test`, `npm ci`, `npm install`, `java -version` and `curl http://localhost:8080/health`, and never match `npm install lodash`, `git checkout -- src/a.ts`, `git restore src/a.ts`, `git stash drop`, `curl https://example.com` and `ls -la`.

<!-- id: REQ-SHELL-002 -->
## The trust and administrator policies MUST deny covered shell commands with a message naming the tool

For each table entry, the `--trust` user policy (REQ-GEMINI-009) and the
managed administrator policy (REQ-GUARD-015) hold a `run_shell_command` rule
with decision `deny` and a message naming the tool and its arguments.
Gemini CLI applies a policy before it asks the developer, and returns the
message to the model ("Tool execution denied by policy. …"), so the model
calls the tool instead and the developer is never asked to approve a command
that is then refused. Gemini checks each part of a compound command (`cd
app && mvn test`) on its own. The message is written as both `denyMessage`
and `deny_message`, the older spelling; a Gemini CLI version that knows
neither ignores the key and still denies.

`git push` is denied in both policies with a message saying pushing is done
by the developer or the ship stage (G9). The `--trust` policy is written by
`specship install` by default and omitted with `--no-trust` (REQ-GEMINI-009).

implementations:
  - src/installer/targets/gemini.ts:renderGeminiPolicyToml
  - src/installer/targets/gemini.ts:renderGeminiAdminPolicyToml
  - src/mcp/shell-redirects.ts:renderShellRedirectRules

properties: none — fixed rendered text; the examples parse it and check each rule

verifies:
  - __tests__/shell-coverage.test.ts:reqShell002A1
  - __tests__/shell-coverage.test.ts:reqShell002A2

## Acceptance
<!-- id: REQ-SHELL-002.A1 -->
- The `--trust` policy and the administrator policy each hold one deny rule per table entry for `toolName = "run_shell_command"`, with `commandPrefix` or `commandRegex` (never both), a priority from 0 to 999, and a `denyMessage` and `deny_message` naming the entry's tool.
<!-- id: REQ-SHELL-002.A2 -->
- Both policies deny `git push` with a message naming the developer and the ship stage.

<!-- id: REQ-SHELL-003 -->
## The MCP server's instructions MUST tell the model which tool replaces each shell command

The instructions the server sends at `initialize` — the full and the compact
text — end with a short section listing the table's commands and their
tools, and two rules: never run those commands in the shell, and when a
policy denies a shell command or no tool covers what is needed, call the
named tool or ask the developer to run it, never retry the same command.

implementations:
  - src/mcp/server-instructions.ts:renderServerInstructions
  - src/mcp/shell-redirects.ts:shellInstructionsSection

properties: none — fixed text; the example checks both variants

verifies:
  - __tests__/shell-coverage.test.ts:reqShell003A1

## Acceptance
<!-- id: REQ-SHELL-003.A1 -->
- The full and the compact instructions each contain the section, naming `specship_god_mvn_run`, `specship_god_git_status`, `specship_god_toolchain` and `specship_god_service_start`, and the rule against retrying a denied command.

<!-- id: REQ-SHELL-004 -->
## `specship_god_git_branch` MUST list, create and switch branches, and never delete or force

`action: "list"` lists the local branches with the current one, its upstream
and ahead/behind counts. `action: "create"` creates `name` from `from`
(default the current commit) and switches to it; a name git rejects, an
existing branch, or a protected branch (REQ-GIT-009) is refused.
`action: "switch"` switches to an existing branch, or to a new local branch
tracking `origin/<name>` when only the remote one exists. When the switch
would overwrite uncommitted changes, git's refusal is returned with the
advice to commit or stash them (REQ-SHELL-006). No force, no discarding of
changes and no deletion. It acts on one repository of the project
(REQ-GIT-002).

implementations:
  - src/mcp/git-tools.ts:handleGitBranch
  - src/git/policy.ts:decideBranchName

properties: none — git decides the names and the switch; the examples run real repositories

verifies:
  - __tests__/shell-coverage.test.ts:reqShell004A1
  - __tests__/shell-coverage.test.ts:reqShell004A2
  - __tests__/shell-coverage.test.ts:reqShell004A3

## Acceptance
<!-- id: REQ-SHELL-004.A1 -->
- `create` with `feature/x` creates and switches to it; `list` shows it as current; `create` with `main`, with `bad..name` or with an existing branch is refused and the current branch is unchanged.
<!-- id: REQ-SHELL-004.A2 -->
- `switch` to an existing branch changes the current branch; `switch` to a branch only on `origin` creates a local branch tracking it.
<!-- id: REQ-SHELL-004.A3 -->
- `switch` with an uncommitted change that the other branch would overwrite is refused with git's message and the advice to commit or stash, and the file keeps its change.

<!-- id: REQ-SHELL-005 -->
## `specship_god_git_sync` MUST fetch, and pull only by fast-forward

`action: "fetch"` fetches from `remote` (default every remote).
`action: "pull"` fetches and fast-forwards the current branch; when the
branch has diverged from its upstream, or has none, nothing changes and the
tool says so, leaving merging or rebasing to the developer. `repoPaths` or
`allRepos: true` act on several repositories of the project, one entry each
(REQ-GIT-012). Git never asks for credentials: a remote that needs them
fails with advice for the developer to sign in once in their terminal. The
call stops after 120 seconds.

implementations:
  - src/mcp/git-tools.ts:handleGitSync

properties: none — network and merge behaviour belongs to git; the examples use real local remotes

verifies:
  - __tests__/shell-coverage.test.ts:reqShell005A1
  - __tests__/shell-coverage.test.ts:reqShell005A2
  - __tests__/shell-coverage.test.ts:reqShell005A3

## Acceptance
<!-- id: REQ-SHELL-005.A1 -->
- With one new commit on the remote, `fetch` updates `origin/<branch>` and leaves the working tree alone; `pull` then fast-forwards the branch to it.
<!-- id: REQ-SHELL-005.A2 -->
- With the local and remote branches diverged, `pull` is refused without changing anything, saying the branch has diverged.
<!-- id: REQ-SHELL-005.A3 -->
- With `allRepos: true` in a folder holding two repositories, `pull` returns one entry per repository.

<!-- id: REQ-SHELL-006 -->
## `specship_god_git_stash` MUST save, list, show and restore stashes, and never drop them

`action: "push"` saves the changes (with `message`, and untracked files with
`includeUntracked: true`); `list` lists the stashes; `show` shows one as a
stat or a diff; `apply` and `pop` restore one (`index`, default 0), and a
conflict is returned with git's output. Dropping or clearing stashes is not
offered.

implementations:
  - src/mcp/git-tools.ts:handleGitStash

properties: none — git does the work; the example runs a real repository

verifies:
  - __tests__/shell-coverage.test.ts:reqShell006A1

## Acceptance
<!-- id: REQ-SHELL-006.A1 -->
- `push` with a message saves a change and the working tree is clean; `list` names the stash; `pop` brings the change back and the list is empty.

<!-- id: REQ-SHELL-007 -->
## `specship_god_git_unstage` MUST unstage files without touching the working tree

It removes `files` (default every staged file) from the index and leaves
their contents in the working tree, also in a repository with no commits.
A path outside the repository is refused.

implementations:
  - src/mcp/git-tools.ts:handleGitUnstage

properties: none — one git call; the example checks the index and the file

verifies:
  - __tests__/shell-coverage.test.ts:reqShell007A1

## Acceptance
<!-- id: REQ-SHELL-007.A1 -->
- After staging two files, unstaging one leaves only the other staged and both files unchanged on disk; in a repository with no commits, unstaging works the same way; `../x` is refused.

<!-- id: REQ-SHELL-008 -->
## `specship_god_git_raw` MUST also run the read-only forms of grep, reflog, remote, tag and worktree

The allowlist of REQ-GIT-003 adds `grep` (without `-O`/`--open-files-in-pager`,
which runs a program), `reflog` (only listing: no `expire` or `delete`),
`remote` (only `-v`, `show` and `get-url`), `tag` (only listing: `-l`,
`--list`, `--contains`, `--points-at`, `--merged`, `--no-merged`, `-n`,
`--sort`, `--format`; a name without `-l` would create a tag) and `worktree`
(only `list`).

implementations:
  - src/git/policy.ts:decideRawArgs

properties: none — extends REQ-GIT-003's decision, whose property covers the refused options; the examples cover each new form

verifies:
  - __tests__/shell-coverage.test.ts:reqShell008A1

## Acceptance
<!-- id: REQ-SHELL-008.A1 -->
- `["grep", "-n", "TODO"]`, `["reflog", "-5"]`, `["remote", "-v"]`, `["tag", "-l"]` and `["worktree", "list"]` run; `["grep", "-O", "x"]`, `["reflog", "expire", "--all"]`, `["remote", "add", "x", "y"]`, `["tag", "v9"]` and `["worktree", "add", "x"]` are refused before git runs.

<!-- id: REQ-SHELL-009 -->
## `specship_god_gradle_run` MUST run Gradle tasks like the Maven tool runs goals

In a folder with a Gradle build (`build.gradle`, `build.gradle.kts`,
`settings.gradle` or `settings.gradle.kts`) it runs `tasks` with the
project's wrapper (`gradlew`, `gradlew.bat` on Windows) found in the folder
or a parent inside the project, else `gradle` on `PATH`, with
`--console=plain`. Publishing (`publish…`, `upload…`,
`artifactoryPublish`), servers (`bootRun`, `run`, `quarkusDev`,
`appRun`), continuous builds (`-t`, `--continuous`) and build scans
(`--scan`) are refused. On Windows a `.bat` wrapper runs through `cmd.exe`
only when every argument passes the check of REQ-BUILD-002. The time limit
is Maven's (REQ-BUILD-012).

implementations:
  - src/mcp/build-tools.ts:handleBuildTool
  - src/buildtools/policy.ts:decideGradleTasks
  - src/buildtools/policy.ts:gradleCommand

properties: none — the refusals are a fixed list; the examples run a wrapper and each refused kind

verifies:
  - __tests__/shell-coverage.test.ts:reqShell009A1
  - __tests__/shell-coverage.test.ts:reqShell009A2

## Acceptance
<!-- id: REQ-SHELL-009.A1 -->
- With a `gradlew` that prints its arguments, `tasks: ["test"]` runs it with `test --console=plain` and returns its output.
<!-- id: REQ-SHELL-009.A2 -->
- `bootRun`, `publish`, `--continuous` and `--scan` are refused before anything runs, and a folder with no Gradle build is refused.

<!-- id: REQ-SHELL-010 -->
## `specship_god_npm_install` MUST install exactly what the project's manifest and lockfile name

`mode: "ci"` runs `npm ci`; `mode: "install"` runs `npm install` with no
package names, which may update the lockfile. Without `mode`, `ci` is used
when a lockfile exists, else `install`. Only these flags are accepted:
`--ignore-scripts`, `--legacy-peer-deps`, `--no-audit`, `--no-fund`,
`--prefer-offline`, `--omit=dev`, `--include=dev`. A package name is
refused, since adding a dependency is the developer's change. It uses the
registry configured for the folder, as `npm` does, and Maven's time limit.

implementations:
  - src/mcp/build-tools.ts:handleBuildTool
  - src/buildtools/policy.ts:decideNpmInstall

properties: none — a small fixed allowlist; the examples cover each refusal and a real install

verifies:
  - __tests__/shell-coverage.test.ts:reqShell010A1
  - __tests__/shell-coverage.test.ts:reqShell010A2

## Acceptance
<!-- id: REQ-SHELL-010.A1 -->
- In a project with a lockfile and a local `file:` dependency, the tool runs `npm ci` and the dependency appears in `node_modules`.
<!-- id: REQ-SHELL-010.A2 -->
- `args: ["lodash"]` and `args: ["--global"]` are refused before npm runs.

<!-- id: REQ-SHELL-011 -->
## `specship_god_toolchain` and `specship_god_port_info` MUST answer the version, path and port questions

`specship_god_toolchain` reports, for Java, `javac`, Maven, Gradle, Node,
npm, git, Docker, Python, Go and .NET, whether each is found, its full path
and the first line of its version output, plus the project's Maven and
Gradle wrappers, `JAVA_HOME`, `MAVEN_HOME`, `M2_HOME`, `GRADLE_HOME`, the
operating system and the `PATH` folders. `tools` narrows it to some of them.
Each version command stops after 10 seconds. It changes nothing.

`specship_god_port_info` reports whether `port` is in use on this machine,
and if so the process id, its command line, and the service id when
SpecShip started it. It changes nothing.

implementations:
  - src/mcp/build-tools.ts:handleToolchain
  - src/mcp/service-tools.ts:handlePortInfo

properties: none — reads the real machine; the examples check found, missing and in-use cases

verifies:
  - __tests__/shell-coverage.test.ts:reqShell011A1
  - __tests__/shell-coverage.test.ts:reqShell011A2

## Acceptance
<!-- id: REQ-SHELL-011.A1 -->
- `specship_god_toolchain` reports Node as found with the running Node's version, a program missing from `PATH` as not found, and with `tools: ["node"]` reports only Node.
<!-- id: REQ-SHELL-011.A2 -->
- `specship_god_port_info` reports a free port as free, a port held by a test server as in use with that server's process id, and a port of a service SpecShip started with its service id.

<!-- id: REQ-SHELL-013 -->
## No tool-list trim MUST hide the tools that replace shell commands

The MCP server trims the tools it lists for small projects (under 500
indexed files, REQ-AUDFIX-009) and for small models (REQ-LOWEND-003). Those
trims target code-graph lookups, which a small project answers with one
search. The `specship_god_*` tools replace shell commands instead; hiding
them leaves the model no tool and sends it to the shell, so every trim keeps
them.

implementations:
  - src/mcp/tools.ts:ToolHandler.getTools
  - src/mcp/tools.ts:applyLiteTierTrim

properties: none — a filter over a fixed list; the example indexes a small project under both trims

verifies:
  - __tests__/shell-coverage.test.ts:reqShell013A1

## Acceptance
<!-- id: REQ-SHELL-013.A1 -->
- In a project with fewer than 500 indexed files, with and without a small-model session, the listed tools include every `specship_god_*` tool the server serves, while the trimmed code-graph tools (`specship_callers`, `specship_impact`) stay absent.

<!-- id: REQ-SHELL-012 -->
## The trust policies MUST cover the new tools

Both policies allow the eight new tools. `specship_god_toolchain` and
`specship_god_port_info` also join the read-only tool list (REQ-AGY-002);
the six that change a repository or install or run code do not.

implementations:
  - src/mcp/readonly-tools.ts:ReadOnlySpecShipTools

properties: none — fixed lists; the example checks them

verifies:
  - __tests__/shell-coverage.test.ts:reqShell012A1

## Acceptance
<!-- id: REQ-SHELL-012.A1 -->
- Both policies allow all eight new tools; the two read tools are in `ReadOnlySpecShipTools` and the other six are absent from it.

<!-- id: REQ-SHELL-014 -->
## The tools that replace shell commands MUST be named `specship_god_*`

The tools that run git, builds, local services and declared commands were
named `specship_yolo_*`. They are now `specship_god_*`. Only the prefix
changed: each tool keeps the rest of its name, its arguments, its checks and
its refusals.

Gemini CLI's own "YOLO mode" and its `--yolo` flag are Google's names and are
not part of this rename.

Non-goal: serving the old names as aliases. A call to an old name is answered
with the new name, so an agent working from an old note corrects itself in one
step.

implementations:
  - src/mcp/tools.ts:RENAMED_TOOL_PREFIX
  - src/mcp/tools.ts:ToolHandler.execute
  - src/telemetry/session-capture.ts:toolGroup

properties: none — a fixed prefix over a fixed tool list; the examples check every served name

verifies:
  - __tests__/shell-coverage.test.ts:reqShell014A1
  - __tests__/shell-coverage.test.ts:reqShell014A2
  - __tests__/shell-coverage.test.ts:reqShell014A3

## Acceptance
<!-- id: REQ-SHELL-014.A1 -->
- The server serves 0 tools whose name contains `yolo` and at least 36 tools whose name starts with `specship_god_`; neither trust policy and neither server instruction text contains `yolo`.
<!-- id: REQ-SHELL-014.A2 -->
- A call to `specship_yolo_git_status` returns an error whose text names `specship_god_git_status` and runs nothing; a call to `specship_yolo_nothing` is answered the same way, naming `specship_god_nothing`.
<!-- id: REQ-SHELL-014.A3 -->
- The telemetry tool group of `mcp_specship_specship_god_git_status` is `specship_action`, and the group of `mcp_specship_specship_explore` is `specship_lookup`.


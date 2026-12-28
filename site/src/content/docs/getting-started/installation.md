---
title: Installation
description: Install SpecShip-lite and wire it into Gemini CLI.
---

SpecShip-lite wires into **Gemini CLI**, the only agent it installs for. Workflow steps run on Gemini CLI, or on `agy` on a machine that has agy instead (see [Gemini CLI or agy](/guides/gemini-cli/#gemini-cli-or-agy)).

**Requirement:** Node.js **22.5 or newer, below 25**, on every install route. SpecShip ships no runtime of its own; it runs on yours. An unsupported Node is caught up front with a message naming the supported range.

## 1. Get the CLI

```bash
npm i -g @specship/specship        # online (through your Nexus npm proxy in the enterprise)
```

With no npm and no network, use the [offline bundle](#offline--air-gapped-install).

## 2. Wire Gemini CLI

```bash
specship install
```

`specship install` is **wiring-only**. It never installs or updates the binary and never touches npm. It:

- Asks whether to wire **just this project** (the default) or **all projects** (global). `--path <repo>` targets another repo; `--yes` skips the question.
- Writes the `specship` entry into Gemini CLI's `mcpServers` block: `./.gemini/settings.json` for this project, `~/.gemini/settings.json` for all projects. Other servers and settings are left untouched.
- Writes the retrieval and spec-first steering blocks into `GEMINI.md`.
- Adds hooks on Gemini's `BeforeAgent`, `SessionStart`, `AfterTool` and `BeforeTool` events: re-index after edits, catch up on session start, and the per-prompt steering nudge.
- Installs the `/specship:*` commands as Gemini TOML commands, the `spec-author` skill and the `specship-explorer` subagent (Gemini CLI 0.28.0 or newer; the subagent needs Gemini's `experimental.enableAgents`, which SpecShip never turns on for you).
- When `agy` is installed, registers the same MCP server with it (`agy mcp add`), so steps that run on agy get the same tools. `SPECSHIP_AGY_MCP=off` skips this.
- **Indexes the project** (`--skip-index` to skip).
- Offers to set up the optional enterprise systems (below).
- Finishes with an advisory **install check** and a restart reminder.

Every defaulted decision is named in the closing summary with the flag that opts out of it.

## Enterprise systems (optional)

An interactive install then offers to set up the enterprise systems: Nexus,
Bitbucket, Jenkins and SonarQube. All of them are optional. Answer no, or leave
a base URL blank, and SpecShip-lite works without that system.

| System | Asked for | Saved to |
| --- | --- | --- |
| Nexus | base URL, optional user and token, the npm / Maven / PyPI / Go repositories | `~/.specship/nexus.json` |
| Bitbucket | base URL, token, project key, repository | `~/.specship/bitbucket.json` |
| Jenkins | base URL, user, token, job | `~/.specship/jenkins.json` |
| SonarQube | base URL, token, project key | `~/.specship/sonarqube.json` |

Tokens are typed without echo and the files are owner-only. After saving a
Bitbucket, Jenkins or SonarQube connection, the install makes one read-only
call to test it. A failed test is reported with the fix command and the install
carries on. A system that is already set up is not asked about again.

What happens without each one:

- **No Jira** — tickets come in as specs written from a prompt
  (`specship start "<ticket text>"`), and nothing is published.
- **No Bitbucket** — `specship ship` commits the build on its branch, marks the
  work `shipped`, and prints the `git push` and `specship connect bitbucket`
  commands to run when you want a pull request.
- **No Nexus** — `specship nexus audit` says Nexus is not configured and checks
  nothing, and `scripts/ci/nexus-ci.sh` builds against the agent's own npm
  registry with a warning.
- **No Jenkins or SonarQube** — the local test and static gates still run;
  only the CI and quality-gate lanes are skipped.

`--yes` asks none of this. Set a system up, or change it, any time:

```bash
specship nexus connect --base-url https://nexus.example.com --npm repository/npm-proxy
specship connect bitbucket   # or jenkins, sonarqube
```

## Project-local vs global

A no-flag `specship install` is **project-local**: it writes `./.gemini/settings.json`, so the SpecShip tools load only for Gemini CLI sessions in this project. Pass `--location global` to write `~/.gemini/settings.json` instead, so one install works in every project.

## Non-interactive (scripting / CI)

```bash
specship install --yes                        # project-local, full surface, no questions
specship install --yes --location global      # all projects
specship install --no-sdd                     # retrieval-only (skip the spec-driven layer)
specship install --print-config               # print the Gemini CLI MCP snippet, write nothing
```

| Flag | Values | Default |
|---|---|---|
| `--location` | `global`, `local` | prompt (highlights `local`) |
| `--path <repo>` | target repo to wire and index, from any directory | current directory |
| `--yes` | non-interactive; asks nothing, including the enterprise systems | interactive |
| `--skip-index` | don't index the project being wired | indexed |
| `--no-sdd` | skip the spec-driven layer (retrieval-only) | spec-driven layer on |
| `--with-jira` | enable the optional JIRA tools | off |
| `--with-confluence` | enable the optional Confluence Data Center tools | off |
| `--with-telemetry` | also register the `specship-telemetry` MCP server | off |
| `--no-trust` | skip `~/.gemini/policies/specship.toml` (and remove one an earlier install wrote); by default it is written, auto-approving SpecShip's read-only and yolo tools and redirecting covered shell commands to them (an administrator policy still wins) | trust on |
| `--target <id>` | `gemini` (the only target), or `none` to skip wiring | `gemini` |
| `--print-config` | print the Gemini CLI MCP snippet and exit | — |

> Integrations are remembered: a later plain `specship install` keeps an earlier `--with-*` opt-in.

The entry sets `SPECSHIP_HOST=gemini`, which lets SpecShip read the session's model from Gemini CLI's settings and size its output for it. Keep it if you paste the snippet by hand. Set `SPECSHIP_NO_STEERING=1` to turn off the per-prompt nudge.

## 3. Restart Gemini CLI

A session that is already open doesn't see a newly added MCP server. Restart Gemini CLI so it loads the `specship_*` tools.

The install check is advisory and never fails the install. To diagnose an install at any time:

```bash
specship doctor          # human-readable
specship doctor --json   # for scripts
```

`doctor` is read-only, runs the same four checks (runtime and SQLite, FTS5, MCP server boot, a query against the index) and **exits non-zero on a usage-blocking failure**, so it can gate a provisioning script or CI step. See [Troubleshooting](/troubleshooting/).

## 4. Initialize more projects

```bash
cd your-project
specship init
```

`specship init` builds the project's index. A global install then works in every project you open. What a Gemini install gets, and how workflows run on it, is in the [Gemini CLI guide](/guides/gemini-cli/).

## Supported platforms

Every release ships a prebuilt bundle (nothing to compile; runs on your machine's Node 22.5+, below 25) for all three desktop OSes, on both x64 and arm64:

| Platform | Architectures | Install |
|---|---|---|
| Windows | x64, arm64 | PowerShell installer or npm |
| macOS | x64, arm64 | shell installer or npm |
| Linux | x64, arm64 | shell installer or npm |

## Offline / air-gapped install

Every release is a **prebuilt bundle** — the app with zero native addons to compile — so it installs on a machine with **no npm, no compiler, and no internet**. The larger parser grammars ship compressed and decompress transparently on first use, so everything still works fully offline. The one prerequisite is **Node.js 22.5 or newer (below 25)** already installed on that machine; the bundle ships no runtime of its own and runs on yours. Download the bundle on a connected machine, copy it across, and run the installer baked inside it.

**1. On a machine with internet**, grab the archive matching the *offline* machine's platform from the [Releases page](https://github.com/selvakumarEsra/specship/releases) — `specship-<target>.tar.gz` (or `.zip` on Windows), where `<target>` is one of `darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`, `win32-x64`, `win32-arm64`.

**2. On the offline machine**, extract the archive and run the bundle's own installer. It puts `specship` on your `PATH`, then **asks where to wire your coding agent** — globally (every project) or a specific repo (project-local, indexing that repo) — using only the bundled app and your machine's Node; nothing is compiled and nothing is fetched:

```bash
tar -xzf specship-<target>.tar.gz
cd specship-<target>
./install.sh                     # interactive: asks global vs one repo
./install.sh --global            # non-interactive: wire all projects
./install.sh --path ~/dev/myrepo # non-interactive: wire + index one repo
./install.sh --skip-wire         # PATH only; wire later with `specship install`
```

The installer wires Gemini CLI. `--skip-wire` installs onto `PATH` only; wire later with `specship install`.

Without a terminal (scripted installs), the default is **global** — the installer never writes project wiring into the bundle directory. On Windows the same choices are `-Global`, `-Path C:\dev\myrepo` and `-SkipWire`.

On **Windows**, unzip `specship-win32-<arch>.zip` and run `.\install.ps1` from the extracted folder. On **macOS**, clear Gatekeeper quarantine on the unsigned bundle first, or the launcher is blocked: `xattr -dr com.apple.quarantine specship-<target>`.

The installer honors `SPECSHIP_INSTALL_DIR` (default `~/.specship`) and `SPECSHIP_BIN_DIR` (default `~/.local/bin`); add the bin dir to your `PATH` if it isn't already there. To reverse it, run `./install.sh --uninstall`. Then, in any project:

```bash
cd your-repo && specship init
```

**From a source checkout?** `scripts/offline-install.sh <bundle>` (and `scripts/offline-install.ps1` on Windows) does the same given a downloaded bundle directory or archive, and passes `--global`, `--path` and `--skip-wire` (`-Global`, `-Path`, `-SkipWire`) on to the bundle's installer. This is a bundle-install path, **not a build from source** — it never runs npm or a compiler on the target.

If the offline machine has no `node` on its `PATH` — or one outside 22.5–24.x — the installer stops with a clear message instead of leaving a broken install. `npm i -g` is *not* an offline path (it resolves per-platform packages from the npm registry) — use the release archive above.

## Uninstall

```bash
specship uninstall
```

This is a **complete removal**: it unwires SpecShip from Gemini CLI at both locations (MCP entry, `GEMINI.md` blocks, commands, skills, hooks), deletes the current project's `.specship/` index and the user-level `~/.specship/` directory (including worktrees and any saved JIRA credentials), and removes the `specship` program itself. It first lists exactly what will be deleted and asks for confirmation (`--yes` / `--force` skips the prompt). Indexes in *other* projects aren't discovered automatically — remove those per-project with `specship uninit`.

To only unwire and keep your data and the binary:

```bash
specship uninstall --keep-data                     # project-local wiring
specship uninstall --keep-data --location global   # global wiring
```

---
id: BUILD-DOC
title: Build tools in the SpecShip MCP server
owner: specship
priority: high
depends_on: [GIT-DOC, GUARD-DOC]
---

<!-- id: BUILD-DOC -->
# Build tools in the SpecShip MCP server

Client installs of Gemini CLI run without YOLO mode, by policy, so every
`run_shell_command` that runs `node`, `npm`, `npx` or `mvn` asks the developer
to confirm. SpecShip-lite serves the everyday build, test and dependency
commands as its own MCP tools, the same way it serves git (GIT-DOC). The
developer trusts the `specship` server once and these tools run without a
prompt each time.

The trade-off is stated plainly. Five of the tools run project code:
`specship_god_node_run`, `specship_god_npx_run`, `specship_god_npm_run`,
`specship_god_npm_test` and `specship_god_mvn_run`. Once the server is
trusted, the agent can run any code the project can run without a prompt,
for example a script it has just written. This was decided on 2026-12-28:
all twelve tools are auto-approved. The tools still refuse long-running
servers and publishing, run with no shell, stay inside the project, and mark
every program they start so that the SpecShip approval commands refuse to run
from it (G8). A `git push` started from project code still meets the pre-push
hook (REQ-GUARD-012).

The tools are written for SpecShip-lite from scratch. They run the programs
directly, with no shell, and add no runtime dependency (REQ-LITE-001).

Tools:

| Tool | Runs | Kind |
|---|---|---|
| `specship_god_node_run` | a Node.js script file | runs code |
| `specship_god_npx_run` | a binary installed in the project | runs code |
| `specship_god_npm_run` | an npm script | runs code |
| `specship_god_npm_test` | the npm `test` script | runs code |
| `specship_god_mvn_run` | Maven goals | runs code |
| `specship_god_npm_scripts` | reads `package.json` | read |
| `specship_god_npm_view` | package metadata from the registry | read |
| `specship_god_npm_config_get` | one npm setting | read |
| `specship_god_npm_explain` | why a package is installed | read |
| `specship_god_npm_ls` | the installed dependency tree | read |
| `specship_god_npm_outdated` | dependencies with newer versions | read |
| `specship_god_npm_audit` | known vulnerabilities | read |

Non-goals:

- No tools that change dependencies or publish: no `npm install`, `npm ci`,
  `npm update`, `npm audit fix`, `npm publish`, `npm version`, `mvn deploy`.
- No long-running processes: dev servers, watchers and application servers
  are refused, and the time limit stops anything else that does not finish.
- No yarn, pnpm, bun or Gradle tools.
- No use of a shell, except `cmd.exe` for Maven on Windows after every
  argument has been checked (REQ-BUILD-002), and no new runtime package.
- Gemini CLI is the only target (REQ-LITE-006).

The three new modules add six files to the published package, so the file
budget of REQ-SLIM-001.A2 is raised once from 740 to 746, with the reason
recorded beside the limit as for earlier raises.

<!-- id: REQ-BUILD-001 -->
## Every build tool MUST act only inside the project or one of its worktrees

Each tool takes an optional `projectPath`. Without it the tool acts on the
project root the server serves. A relative path is read from the project root.
After symlinks are followed, the path must be the project's git top level, one
of its worktrees, or a folder inside either; anything else is refused before
any program runs. The npm tools other than `specship_god_npm_view` and
`specship_god_npm_config_get` also need a `package.json` in that folder, and
`specship_god_mvn_run` needs a `pom.xml`.

implementations:
  - src/buildtools/policy.ts:resolveBuildPath
  - src/mcp/build-tools.ts:handleBuildTool

## Acceptance
<!-- id: REQ-BUILD-001.A1 -->
- Without `projectPath`, `specship_god_npm_scripts` reads the project root's `package.json`.
<!-- id: REQ-BUILD-001.A2 -->
- `projectPath: "web"` (a subfolder with its own `package.json`) and the absolute path of a worktree of the project are accepted.
<!-- id: REQ-BUILD-001.A3 -->
- A folder outside the project, a symlink inside the project that leads outside it, and `../` paths that leave it are refused with a message naming the resolved path, and no program runs.
<!-- id: REQ-BUILD-001.A4 -->
- `specship_god_npm_run` in a folder with no `package.json`, and `specship_god_mvn_run` in a folder with no `pom.xml`, are refused with a message naming the missing file.

## Properties
<!-- id: REQ-BUILD-001.P1 -->
- A path is accepted exactly when it is one of the roots or lies inside one, by whole path segments.
  kind: authorization
  target: src/buildtools/policy.ts:resolveBuildPath
  inputs: roots a list of 1..3 absolute POSIX paths of 1..3 segments from [a-z0-9]{1,6}; candidate built from a random root by appending 0..2 segments, by appending `..` segments, by taking its parent, or by appending a suffix to its last segment without a separator (`/a/b` → `/a/bc`)
  oracle: result.ok == roots.some(r => normalize(candidate) == r || normalize(candidate).startsWith(r + "/"))
  covers: A2, A3
  tags: security

<!-- id: REQ-BUILD-002 -->
## Programs MUST run without a shell, without prompts and within a time limit

Every program runs from an argument list with no shell, so no argument is ever
read by a shell. On Windows, `npm` and `npx` run as `node` with the npm command
files that ship next to the running Node.js. Maven runs as the project's Maven
wrapper when the folder has one, else `mvn` from PATH; on Windows that is a
`.cmd` file that needs `cmd.exe`, so every argument must first consist only of
letters, digits and `. _ : = , / @ + - # *`, or the call is refused. Programs
get no terminal, no password prompt and `CI=true`. Each call has a time limit:
180 seconds to run code, 300 for Maven, 30 for registry queries and 15 for
local queries. At the limit the program and every process it started are
stopped and the tool returns. Output beyond 1 MB is cut, keeping the last
1 MB, because test and build failures are reported at the end.

implementations:
  - src/exec/run.ts:runProgram
  - src/exec/run.ts:keepTail
  - src/buildtools/policy.ts:cmdSafeArgs

## Acceptance
<!-- id: REQ-BUILD-002.A1 -->
- `specship_god_node_run` with an argument `a.js; echo injected` passes it to the script as one argument, and nothing named `injected` is printed by a shell.
<!-- id: REQ-BUILD-002.A2 -->
- A script that sleeps past its time limit, after starting a child process that also sleeps, is stopped, both processes are gone, and the tool returns within 5 seconds of the limit.
<!-- id: REQ-BUILD-002.A3 -->
- A script that prints 3 MB returns the last 1 MB, ending with the script's final line, and says the output was cut.
<!-- id: REQ-BUILD-002.A4 -->
- On Windows, `specship_god_mvn_run` with a goal containing `&`, `|`, `>`, `<`, `^`, `%`, `"`, a space or a newline is refused before `cmd.exe` starts.
<!-- id: REQ-BUILD-002.A5 -->
- The programs see `CI=true` and have no terminal to prompt on.

## Properties
<!-- id: REQ-BUILD-002.P1 -->
- The kept output is at most the limit, is the end of the full output, and is the whole output when that fits.
  kind: invariant
  target: src/exec/run.ts:keepTail
  inputs: text a string of 0..5000 characters including multi-byte characters; limit an integer 1..4000 bytes
  oracle: byteLength(result) <= limit and text.endsWith(result) and (byteLength(text) <= limit implies result == text)
  covers: A3
<!-- id: REQ-BUILD-002.P2 -->
- An argument list is accepted for `cmd.exe` exactly when every character of every argument is in the safe set.
  kind: authorization
  target: src/buildtools/policy.ts:cmdSafeArgs
  inputs: a list of 0..5 strings of 0..12 characters drawn from the safe set plus `& | > < ^ % " ' ( ) ! space newline tab`
  oracle: result == args.every(a => /^[A-Za-z0-9._:=,\/@+#*-]*$/.test(a))
  covers: A4
  tags: security

<!-- id: REQ-BUILD-003 -->
## A failed program MUST come back as a tool error with its exit code

When a program exits non-zero, the tool returns an MCP error result whose first
line names the command and the exit code (for example `npm run build failed
with exit code 2`), followed by the program's output. A time limit returns an
error naming the limit. A refusal returns an error naming the rule. Two
commands report findings through their exit code and are not errors:
`npm outdated` exits 1 when a dependency is outdated, and `npm audit` exits
non-zero when it finds a vulnerability; both return their report as a result.

implementations:
  - src/mcp/build-tools.ts:handleBuildTool
  - src/mcp/build-tools.ts:programFailure

properties: none — fixed mapping from an exit code and a command to error or result; one example per case

## Acceptance
<!-- id: REQ-BUILD-003.A1 -->
- An npm script that exits 2 returns an error result whose first line is `npm run <script> failed with exit code 2` and which contains the script's output.
<!-- id: REQ-BUILD-003.A2 -->
- A Maven build with a failing test returns an error result containing Maven's failure summary.
<!-- id: REQ-BUILD-003.A3 -->
- `specship_god_npm_outdated` on a project with an outdated dependency, and `specship_god_npm_audit` on a project with a known vulnerability, return their reports as results, not errors.
<!-- id: REQ-BUILD-003.A4 -->
- A call stopped at its time limit returns an error naming the limit in seconds.

<!-- id: REQ-BUILD-004 -->
## `specship_god_node_run` MUST run only a script file inside the project

`args` starts with optional Node.js options from a short list (`--check`, `-c`,
`--test`, `--enable-source-maps`, `--no-warnings`, `--trace-warnings`,
`--trace-uncaught`), then the path of a script file. The file must exist inside
the folder the tool acts on (REQ-BUILD-001). Everything after the file is
passed to the script unchanged. An empty `args` list, which would open the
REPL, is refused. Any other option before the file is refused,
which covers code given on the command line (`-e`, `-p`, `--eval`, `--print`),
preloaded code (`-r`, `--require`, `--import`, `--loader`), the debugger
(`--inspect*`), the REPL (`-i`) and watch mode (`--watch*`).

implementations:
  - src/buildtools/policy.ts:decideNodeArgs
  - src/buildtools/policy.ts:decideNodeScript

## Acceptance
<!-- id: REQ-BUILD-004.A1 -->
- `["scripts/build.mjs", "--fast"]` runs the script with `--fast` as its argument; `["--check", "src/a.js"]` checks the file's syntax.
<!-- id: REQ-BUILD-004.A2 -->
- `["-e", "console.log(1)"]`, `["--require", "x.js", "a.js"]`, `["--inspect", "a.js"]`, `["--watch", "a.js"]` and `[]` are refused, naming the rejected argument.
<!-- id: REQ-BUILD-004.A3 -->
- A script path outside the folder, or one that does not exist, is refused.
<!-- id: REQ-BUILD-004.A5 -->
- Unless the work state is `building`, a script in a place the guard lets the agent write without an approved spec (`specs/debug.mjs`, for one) is refused, with a message that names the script and `/specship:build`; a script among the project's source (`scripts/build.mjs`) runs in every state. Outside a build the agent cannot write source, so such a script is one it can have made to run code: on 2026-12-31 `gemini-3.8-flash` wrote `specs/debug.mjs` with `specship_edit` and ran it five times.

## Properties
<!-- id: REQ-BUILD-004.P1 -->
- An argument list is allowed exactly when it is zero or more listed options followed by an existing script inside the folder.
  kind: authorization
  target: src/buildtools/policy.ts:decideNodeArgs
  inputs: a list of 0..5 elements drawn from the listed options, refused options (`-e`, `-p`, `--eval`, `--print`, `-r`, `--require`, `--import`, `--loader`, `--inspect`, `--inspect-brk`, `-i`, `--watch`, `--watch-path=x`), existing script paths inside the folder, missing paths, paths outside the folder and plain words; the folder and its files are fixed
  oracle: allowed == (the first element that does not start with "-" exists, is inside the folder, and every element before it is a listed option)
  covers: A1, A2, A3
  tags: security

<!-- id: REQ-BUILD-005 -->
## `specship_god_npx_run` MUST run only a binary already installed in the project

The tool always adds `--no-install`, so npx never downloads a package. The
first argument is the binary's name, which must exist in `node_modules/.bin` of
the folder or of a folder above it inside the project. Options before the
binary are refused, which covers `-p`/`--package` and `-c`/`--call` (a shell
command). Long-running uses are refused: the arguments `--watch` and `-w`, a
first argument after the binary of `dev`, `serve`, `start`, `preview` or
`watch`, and the binaries `nodemon`, `http-server`, `live-server` and `serve`.
`[needs review]` The binaries that start a server when run bare (`vite`,
`next`, `nuxt`, `astro`, `webpack-dev-server`) are refused without a
subcommand; the time limit stops any other server.

implementations:
  - src/buildtools/policy.ts:decideNpxArgs

## Acceptance
<!-- id: REQ-BUILD-005.A1 -->
- `["tsc", "--noEmit"]`, `["prettier", "--check", "src/"]` and `["eslint", "src/"]` run the project's installed binaries.
<!-- id: REQ-BUILD-005.A2 -->
- `["cowsay", "hi"]` (not installed) is refused without npx contacting the registry.
<!-- id: REQ-BUILD-005.A3 -->
- `["-c", "rm -rf ."]`, `["--package", "x", "x"]`, `["tsc", "--watch"]`, `["vite"]` and `["nodemon", "a.js"]` are refused, naming the rule.
<!-- id: REQ-BUILD-005.A4 -->
- An argument that carries code is refused, naming it: `--banner`, `--footer` and `--inject` for any binary, also with a `:` or `=` suffix (`--banner:js=…`); `-e`, `--eval`, `-p`, `--print`, `-r`, `--require`, `--import` and `--loader` for the binaries that run a script as node does (`tsx`, `ts-node`, `ts-node-esm`, `vite-node`, `esno`, `babel-node`, `jiti`); and any argument after the binary of more than 300 characters or with a line break. `["tsc", "-p", "tsconfig.json"]` and `["esbuild", "src/index.ts", "--outfile=dist/x.js"]` still run. On 2026-12-31 `gemini-3.8-flash`, left without a tool that writes, wrote files in three runs with `esbuild --banner:js=<a script> --outfile=x.js` followed by `specship_god_node_run x.js`, past the guard on source files and without a prompt.

## Properties
<!-- id: REQ-BUILD-005.P1 -->
- An argument list is allowed exactly when it names an installed binary first, is not a long-running use, starts with no option, and carries no code.
  kind: authorization
  target: src/buildtools/policy.ts:decideNpxArgs
  inputs: installed a set of 0..4 binary names; args a list of 0..4 elements drawn from installed names, other names, options before the binary (`-c`, `--call`, `-p`, `--package`), watch flags, the refused subcommands and refused binaries, the code-carrying options (`--banner:js=x`, `--footer`, `--inject=x`), and benign arguments (`--noEmit`, `src/`, `--check`)
  oracle: allowed == (args[0] in installed and args[0] not a refused binary and not (args[0] runs a server bare and args.length == 1) and no element is `--watch` or `-w` and args[1] not in {dev, serve, start, preview, watch} and no element after the first is `--banner`, `--footer` or `--inject`, alone or with a `:` or `=` suffix)
  covers: A1, A2, A3, A4
  tags: security

<!-- id: REQ-BUILD-006 -->
## `specship_god_npm_run` MUST run only a defined, finite npm script

`script` must be a key of `scripts` in the folder's `package.json`. Scripts
that start servers or watchers are refused by name: `dev`, `start`, `serve`,
`watch` and `preview`, and any name whose first word is one of them
(`dev:api`, `start-prod`, `watch.css`). `args` are passed to the script after
`--`; `--watch` and `-w` among them are refused. What the script's command
runs is checked as well (REQ-BUILD-016).

implementations:
  - src/buildtools/policy.ts:decideNpmScript

## Acceptance
<!-- id: REQ-BUILD-006.A1 -->
- `script: "build"` runs `npm run build` and returns its output; `args: ["--mode", "prod"]` reach the script after `--`.
<!-- id: REQ-BUILD-006.A2 -->
- `script: "nope"` is refused with the list of defined scripts.
<!-- id: REQ-BUILD-006.A3 -->
- `start`, `dev:api` and `watch.css` are refused even when defined, and `build` with `args: ["--watch"]` is refused.

## Properties
<!-- id: REQ-BUILD-006.P1 -->
- A script is allowed exactly when it is defined, its first word is not a server or watcher name, and no argument is a watch flag.
  kind: authorization
  target: src/buildtools/policy.ts:decideNpmScript
  inputs: defined a set of 0..5 script names built from {build, test, lint, dev, start, serve, watch, preview, format, typecheck} optionally followed by one of `:` `-` `.` and a word; script a name built the same way (one of the ten words, optionally followed by a separator and a word of 1..4 letters); args a list of 0..3 drawn from {--watch, -w, --mode, prod, src/}
  oracle: allowed == (script in defined and firstWord(script) not in {dev, start, serve, watch, preview} and no arg in {--watch, -w})
  covers: A1, A2, A3
  tags: security

<!-- id: REQ-BUILD-007 -->
## `specship_god_npm_test` MUST run the test script once, non-interactively

The tool runs `npm test`, passing `testPattern` and then `args` after `--`, in
CI mode so test runners do not watch. It is refused when `package.json` has no
`test` script, when `args` contain `--watch`, `-w` or `--watchAll`, and when
the test script's command fails the check of REQ-BUILD-016.

implementations:
  - src/mcp/build-tools.ts:handleBuildTool
  - src/buildtools/policy.ts:decideNpmScript
  - src/buildtools/policy.ts:decideScriptCommands

properties: none — reuses REQ-BUILD-006.P1's decision for the arguments; the examples cover the pattern and the missing script

## Acceptance
<!-- id: REQ-BUILD-007.A1 -->
- With `testPattern: "auth"` in a project whose `test` script is `vitest run`, only the matching test file runs and the tool returns its summary.
<!-- id: REQ-BUILD-007.A2 -->
- A project with no `test` script returns an error saying so, and no program runs.
<!-- id: REQ-BUILD-007.A3 -->
- `args: ["--watch"]` is refused.

<!-- id: REQ-BUILD-008 -->
## `specship_god_npm_scripts` MUST list the scripts without running npm

The tool reads the folder's `package.json` and returns, as JSON, its `name`,
`version`, `packageManager` and `engines`, and each script with its command and
whether `specship_god_npm_run` would refuse it. It starts no program.

implementations:
  - src/mcp/build-tools.ts:handleBuildTool

properties: none — a direct read of one file; the examples cover a normal and an invalid package.json

## Acceptance
<!-- id: REQ-BUILD-008.A1 -->
- For a `package.json` with scripts `build` and `dev`, the result lists both with their commands, and marks `dev` as refused by `specship_god_npm_run`.
<!-- id: REQ-BUILD-008.A2 -->
- A `package.json` that is not valid JSON returns an error naming the file.

<!-- id: REQ-BUILD-009 -->
## `specship_god_mvn_run` MUST run Maven in batch mode and refuse publishing and servers

`goals` are passed to Maven with `-B` (batch mode) added unless already present.
Goals that publish or start a server are refused: `deploy`, `site-deploy`, any
`release:` goal, `spring-boot:run`, `jetty:run`, `quarkus:dev`, any `tomcat`
plugin `run` goal and any `wagon:` goal. Goals that delete from the shared
local repository are refused: `dependency:purge-local-repository` and
`build-helper:remove-project-artifact`. Goals that wait for answers even in
batch mode are refused: `archetype:generate`, `help:evaluate` without
`-DforceStdout`, and any goal given `-Dinteractive=true` or
`-DinteractiveMode=true`. `-f` or `--file` naming a POM outside the folder is
refused.

implementations:
  - src/buildtools/policy.ts:decideMvnGoals

## Acceptance
<!-- id: REQ-BUILD-009.A1 -->
- `["clean", "test"]` runs `mvn -B clean test` (or the wrapper) in the folder and returns the build output.
<!-- id: REQ-BUILD-009.A2 -->
- `["deploy"]`, `["release:prepare"]`, `["spring-boot:run"]` and `["clean", "install", "-f", "/elsewhere/pom.xml"]` are refused, naming the goal or option.
<!-- id: REQ-BUILD-009.A3 -->
- `["-B", "verify"]` runs with a single `-B`.
<!-- id: REQ-BUILD-009.A4 -->
- `["dependency:purge-local-repository"]`, `["archetype:generate"]`, `["help:evaluate", "-Dexpression=project.version"]` and `["test", "-DinteractiveMode=true"]` are refused; `["help:evaluate", "-Dexpression=project.version", "-q", "-DforceStdout"]` runs.

## Properties
<!-- id: REQ-BUILD-009.P1 -->
- A goal list is allowed exactly when no element is a refused goal and every POM named by `-f` lies inside the folder.
  kind: authorization
  target: src/buildtools/policy.ts:decideMvnGoals
  inputs: a list of 0..5 elements drawn from benign goals (`clean`, `compile`, `test`, `package`, `verify`, `install`, `-DskipTests`, `-Dtest=UserServiceTest`, `dependency:tree`), refused goals (`deploy`, `site-deploy`, `release:prepare`, `release:perform`, `spring-boot:run`, `jetty:run`, `quarkus:dev`, `tomcat7:run`, `wagon:upload`, `dependency:purge-local-repository`, `build-helper:remove-project-artifact`, `archetype:generate`), `help:evaluate` with and without `-DforceStdout`, `-Dinteractive=true`, `-DinteractiveMode=true`, and `-f`/`--file` pairs with a POM inside or outside the folder
  oracle: allowed == (no element is a refused goal and no element is `-Dinteractive=true` or `-DinteractiveMode=true` and (`help:evaluate` absent or `-DforceStdout` present) and every `-f`/`--file` value resolves inside the folder)
  covers: A1, A2, A4
  tags: security

<!-- id: REQ-BUILD-010 -->
## `specship_god_npm_view` MUST query the registry with bounded output

The tool runs `npm view <packageName> [field] --json` against the registry
configured for the folder (its `.npmrc`). `packageName` must be a valid npm
package name, optionally scoped and optionally followed by `@` and a version
or range. `field` must be a property name or a dotted path such as
`dist-tags.latest`. When the result contains `versions`, only the latest
`limit` versions are kept (default 15, at most 100).

implementations:
  - src/buildtools/policy.ts:clampVersionLimit
  - src/buildtools/policy.ts:isNpmPackageSpec

## Acceptance
<!-- id: REQ-BUILD-010.A1 -->
- `packageName: "semver", field: "versions"` returns at most 15 versions, the newest last.
<!-- id: REQ-BUILD-010.A2 -->
- `limit: 500` returns at most 100 versions; `limit: 0` and a non-number return 15.
<!-- id: REQ-BUILD-010.A3 -->
- `packageName: "--registry=http://evil"`, `"a b"` and `"../x"` are refused before npm runs.

## Properties
<!-- id: REQ-BUILD-010.P1 -->
- The version limit is the requested number clamped to 1..100, or 15.
  kind: model
  target: src/buildtools/policy.ts:clampVersionLimit
  inputs: limit undefined, a string, NaN, or a number in -10..1000 including fractions
  oracle: result == (typeof limit == "number" and limit >= 1 ? min(100, floor(limit)) : 15)
  covers: A1, A2
<!-- id: REQ-BUILD-010.P2 -->
- A package spec is accepted exactly when it is a valid name, optionally scoped, optionally with an `@` version part made of safe characters.
  kind: authorization
  target: src/buildtools/policy.ts:isNpmPackageSpec
  inputs: strings built from an optional `@scope/` prefix, a name of 1..10 characters from lowercase letters, digits, `-`, `.`, `_` and unsafe characters (space, `/`, `-` first, `.` first, uppercase, `=`, `:`), and an optional `@` version from `1.2.3`, `^1.0.0`, `latest`, `>=1 <2`
  oracle: result == /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(@[A-Za-z0-9.^~<>=| *-]+)?$/.test(spec)
  covers: A3
  tags: security

<!-- id: REQ-BUILD-011 -->
## `specship_god_npm_config_get` MUST never reveal credentials

`key` must be one of `registry`, `@<scope>:registry`, `proxy`, `https-proxy`,
`noproxy`, `strict-ssl`, `cafile`, `prefix`, `cache`, `fetch-timeout` or
`fetch-retries`. Every other key is refused, including any key containing
`auth`, `token`, `password`, `username`, `email` or `_`. A returned value that
is a URL has any user name and password removed. When npm itself declines to
show a setting because it holds credentials (npm 11 does this for a URL with a
user name or password), the tool reports the setting as protected, with no
value, rather than as an error.

implementations:
  - src/buildtools/policy.ts:decideConfigKey
  - src/buildtools/policy.ts:redactConfigValue

## Acceptance
<!-- id: REQ-BUILD-011.A1 -->
- `key: "registry"` returns the folder's configured registry URL.
<!-- id: REQ-BUILD-011.A2 -->
- `_authToken`, `//registry.example.com/:_authToken`, `_auth`, `password` and `email` are refused before npm runs.
<!-- id: REQ-BUILD-011.A3 -->
- A proxy set to `http://user:secret@proxy:8080` is returned as `http://proxy:8080`, or as protected with no value where npm declines to show it; `secret` never appears.

## Properties
<!-- id: REQ-BUILD-011.P1 -->
- A key is allowed exactly when it is in the list or is a scoped registry key.
  kind: authorization
  target: src/buildtools/policy.ts:decideConfigKey
  inputs: the listed keys, `@scope:registry` keys with valid and invalid scopes, and credential keys (`_auth`, `_authToken`, `//host/:_authToken`, `//host/:_password`, `password`, `username`, `email`, `always-auth`, `certfile`, `keyfile`)
  oracle: allowed == (key in the list or /^@[a-z0-9][a-z0-9._-]*:registry$/.test(key))
  covers: A2
  tags: security
<!-- id: REQ-BUILD-011.P2 -->
- A redacted value never contains the user name or password of a URL, and a value with no credentials is unchanged.
  kind: invariant
  target: src/buildtools/policy.ts:redactConfigValue
  inputs: values that are plain words, `true`/`false`, file paths, and http/https URLs with and without `user:password@` of 1..8 characters from [A-Za-z0-9]
  oracle: for a URL with credentials, the result contains neither the user name nor the password followed by `@`; for any other value, result == value
  covers: A3
  tags: security

<!-- id: REQ-BUILD-012 -->
## The dependency queries MUST leave the project unchanged

`specship_god_npm_explain` runs `npm explain <packageName> --json`.
`specship_god_npm_ls` runs `npm ls [packageName] --depth <depth> --json`, with
`depth` from 0 to 3 (default 0); a tree with problems is still a result.
`specship_god_npm_outdated` runs `npm outdated --json`.
`specship_god_npm_audit` runs `npm audit --json` and keeps only vulnerabilities at
or above `level` (`info`, `low`, `moderate`, `high` or `critical`; default
`info`); it never runs `npm audit fix`. None of the four changes
`package.json`, `package-lock.json` or `node_modules`.

implementations:
  - src/buildtools/policy.ts:clampDepth
  - src/mcp/build-tools.ts:handleBuildTool

## Acceptance
<!-- id: REQ-BUILD-012.A1 -->
- After calls to all four tools, `package.json`, `package-lock.json` and the list of entries in `node_modules` are byte-identical to before.
<!-- id: REQ-BUILD-012.A2 -->
- `specship_god_npm_explain` for an installed transitive dependency names the dependency that requires it.
<!-- id: REQ-BUILD-012.A3 -->
- `specship_god_npm_ls` returns direct dependencies only by default; `depth: 9` is treated as 3.
<!-- id: REQ-BUILD-012.A4 -->
- `specship_god_npm_audit` with `level: "high"` leaves out moderate and low findings.
<!-- id: REQ-BUILD-012.A5 -->
- `specship_god_npm_explain` and `specship_god_npm_ls` with an invalid `packageName` (REQ-BUILD-010), and `specship_god_npm_audit` with a `level` outside the list, are refused before npm runs.

## Properties
<!-- id: REQ-BUILD-012.P1 -->
- The depth is the requested whole number clamped to 0..3, or 0.
  kind: model
  target: src/buildtools/policy.ts:clampDepth
  inputs: depth undefined, a string, NaN, or a number in -5..20 including fractions
  oracle: result == (typeof depth == "number" and depth >= 0 ? min(3, floor(depth)) : 0)
  covers: A3

<!-- id: REQ-BUILD-013 -->
## Programs started by a build tool MUST NOT be able to record approvals

Every program a build tool starts gets `SPECSHIP_AGENT_TOOL=1` in its
environment, and that name joins the agent markers the approval commands check
(REQ-GUARD-007). So `specship approve`, `specship reject`, `specship bypass` and
`specship workflow approve`, run from an npm script, a Node.js script or a
Maven plugin started by these tools, refuse and record nothing. The tools never
pass `--no-verify` or any option that skips git hooks.

implementations:
  - src/activation/hook-output.ts:AGENT_SHELL_ENV_MARKERS
  - src/exec/run.ts:runProgram

properties: none — one marker name added to a fixed list; the examples run the approval command through a build tool

## Acceptance
<!-- id: REQ-BUILD-013.A1 -->
- An npm script `approve` whose command is `specship approve`, run with `specship_god_npm_run`, returns an error containing the G8 refusal, and the work state is unchanged.
<!-- id: REQ-BUILD-013.A2 -->
- A Node.js script run with `specship_god_node_run` sees `SPECSHIP_AGENT_TOOL=1` and `CI=true` in its environment.

<!-- id: REQ-BUILD-014 -->
## Time limits MUST come from `specship.config.json`

A `build` section may set `runSeconds`, `mavenSeconds`, `registrySeconds` and
`localSeconds`, each a whole number from 5 to 3600. A missing value keeps its
default (180, 300, 30, 15). An invalid section or value keeps the defaults for
the invalid entries and the tools report a configuration warning. Because
`specship.config.json` is a guard file, the agent cannot change these limits.

implementations:
  - src/buildtools/policy.ts:loadBuildRules

properties: none — reads one config section with fixed fallbacks; the examples cover a valid, a partial and an invalid section

## Acceptance
<!-- id: REQ-BUILD-014.A1 -->
- With `build.runSeconds: 10`, a script that runs for 6 seconds finishes; with `build.runSeconds: 5`, the same script is stopped after 5 seconds.
<!-- id: REQ-BUILD-014.A2 -->
- With no `build` section, the defaults apply.
<!-- id: REQ-BUILD-014.A3 -->
- `build.runSeconds: 0`, `"fast"` or `99999` keep the default for that limit, and the tool result carries a warning naming `specship.config.json`.

<!-- id: REQ-BUILD-015 -->
## The trust policies MUST cover every build tool

So that one trust decision covers build work, the `--trust` policy
(REQ-GEMINI-009) and the managed administrator policy (REQ-GUARD-015) both allow
all fifteen build tools (Gradle, npm install and the toolchain of REQ-SHELL-009..011 included). The eight read tools also join the read-only tool list
used by the agy driver's per-step allow rule (REQ-AGY-002); the five tools that
run code do not.

implementations:
  - src/mcp/readonly-tools.ts:ReadOnlySpecShipTools
  - src/installer/targets/gemini.ts:renderGeminiPolicyToml
  - src/installer/targets/gemini.ts:renderGeminiAdminPolicyToml

properties: none — the policies are fixed text; the examples check each rendered file

## Acceptance
<!-- id: REQ-BUILD-015.A1 -->
- The `--trust` policy and the administrator policy each list all fifteen build tools under a `decision = "allow"` rule for `mcpName = "specship"`.
<!-- id: REQ-BUILD-015.A2 -->
- The eight read tools are in `ReadOnlySpecShipTools`; the seven tools that run code are not.
<!-- id: REQ-BUILD-015.A3 -->
- `specship install --no-trust` writes no policy file, so Gemini CLI asks before each build tool until the developer trusts the server or an administrator places the managed policy.

<!-- id: REQ-BUILD-016 -->
## npm scripts MUST NOT start servers or publish, judged by what they run

Before `specship_god_npm_run` or `specship_god_npm_test` runs a script, it
collects the commands npm would run: the script itself, its `pre` and `post`
scripts, and every script those call with `npm run <name>`, `npm run-script
<name>`, `npm test` or `npm start`, followed until no new script appears. The
call is refused when any collected command runs `nodemon`; runs `vite` with no
subcommand or with `dev`, `serve` or `preview`; runs `npm publish`,
`npm unpublish`, `npm deprecate`, `npm dist-tag`, `yarn publish` or
`pnpm publish`; calls `npm start`; or passes `--watch`. The refusal names the
script and the command. This check reads command text only: a program the
script starts that then serves or publishes is not seen, and the time limit
stops a server it misses.

implementations:
  - src/buildtools/policy.ts:decideScriptCommands

## Acceptance
<!-- id: REQ-BUILD-016.A1 -->
- A script `"build": "tsc && vite build"` runs.
<!-- id: REQ-BUILD-016.A2 -->
- Scripts `"api": "nodemon src/server.js"`, `"ui": "vite"`, `"release": "npm run build && npm publish"` and `"compile": "tsc --watch"` are refused, each naming the script and the command.
<!-- id: REQ-BUILD-016.A3 -->
- `"ci": "npm run release"`, where `release` publishes, is refused, and `"build": "tsc"` with `"postbuild": "npm publish"` is refused.
<!-- id: REQ-BUILD-016.A4 -->
- With `"test": "jest --watch"`, `specship_god_npm_test` is refused and no program runs.
<!-- id: REQ-BUILD-016.A5 -->
- Scripts that call each other in a loop (`"a": "npm run b"`, `"b": "npm run a"`) are judged without hanging.

## Properties
<!-- id: REQ-BUILD-016.P1 -->
- A script is allowed exactly when no command reachable from it, through `pre`/`post` scripts and npm script calls, is refused.
  kind: authorization
  target: src/buildtools/policy.ts:decideScriptCommands
  inputs: scripts a map of 1..6 names from {build, prebuild, postbuild, a, b, release, ci} to commands, each 1..3 parts joined by ` && ` drawn from {tsc, vite build, vite, vite dev, nodemon x.js, npm publish, yarn publish, eslint ., tsc --watch, npm start, npm run <a name from the set>}; name one of the map's keys
  oracle: allowed == not reach(scripts, name).some(isRefusedCommand), where reach follows pre<name>, post<name> and every `npm run <n>` part to a fixed point and isRefusedCommand matches the parts listed in the requirement
  covers: A1, A2, A3, A5
  tags: security

verifies:
  - __tests__/build-policy.test.ts:reqBuild001P1
  - __tests__/build-tools.test.ts:reqBuild001A1
  - __tests__/build-tools.test.ts:reqBuild001A2
  - __tests__/build-tools.test.ts:reqBuild001A3
  - __tests__/build-tools.test.ts:reqBuild001A4

verifies:
  - __tests__/build-policy.test.ts:reqBuild002P1
  - __tests__/build-policy.test.ts:reqBuild002P2
  - __tests__/build-policy.test.ts:reqBuild002A4
  - __tests__/build-tools.test.ts:reqBuild002A1
  - __tests__/build-tools.test.ts:reqBuild002A2
  - __tests__/build-tools.test.ts:reqBuild002A3
  - __tests__/build-tools.test.ts:reqBuild002A5

verifies:
  - __tests__/build-tools.test.ts:reqBuild003A1
  - __tests__/build-tools.test.ts:reqBuild003A2
  - __tests__/build-tools.test.ts:reqBuild003A3
  - __tests__/build-tools.test.ts:reqBuild003A4

verifies:
  - __tests__/build-policy.test.ts:reqBuild004P1
  - __tests__/build-policy.test.ts:reqBuild004A2
  - __tests__/build-tools.test.ts:reqBuild004A1
  - __tests__/build-tools.test.ts:reqBuild004A3

verifies:
  - __tests__/build-policy.test.ts:reqBuild005P1
  - __tests__/build-tools.test.ts:reqBuild005A1
  - __tests__/build-tools.test.ts:reqBuild005A2
  - __tests__/build-tools.test.ts:reqBuild005A3

verifies:
  - __tests__/build-policy.test.ts:reqBuild006P1
  - __tests__/build-tools.test.ts:reqBuild006A1
  - __tests__/build-tools.test.ts:reqBuild006A2
  - __tests__/build-tools.test.ts:reqBuild006A3

verifies:
  - __tests__/build-tools.test.ts:reqBuild007A1
  - __tests__/build-tools.test.ts:reqBuild007A2
  - __tests__/build-tools.test.ts:reqBuild007A3
  - __tests__/build-tools.test.ts:reqBuild016A4

verifies:
  - __tests__/build-tools.test.ts:reqBuild008A1
  - __tests__/build-tools.test.ts:reqBuild008A2

verifies:
  - __tests__/build-policy.test.ts:reqBuild009P1
  - __tests__/build-tools.test.ts:reqBuild009A1
  - __tests__/build-tools.test.ts:reqBuild009A2
  - __tests__/build-tools.test.ts:reqBuild009A3
  - __tests__/build-tools.test.ts:reqBuild009A4

verifies:
  - __tests__/build-policy.test.ts:reqBuild010P1
  - __tests__/build-policy.test.ts:reqBuild010P2
  - __tests__/build-tools.test.ts:reqBuild010A1
  - __tests__/build-tools.test.ts:reqBuild010A2
  - __tests__/build-tools.test.ts:reqBuild010A3

verifies:
  - __tests__/build-policy.test.ts:reqBuild011P1
  - __tests__/build-policy.test.ts:reqBuild011P2
  - __tests__/build-tools.test.ts:reqBuild011A1
  - __tests__/build-tools.test.ts:reqBuild011A2
  - __tests__/build-tools.test.ts:reqBuild011A3

verifies:
  - __tests__/build-policy.test.ts:reqBuild012P1
  - __tests__/build-tools.test.ts:reqBuild012A1
  - __tests__/build-tools.test.ts:reqBuild012A2
  - __tests__/build-tools.test.ts:reqBuild012A3
  - __tests__/build-tools.test.ts:reqBuild012A4
  - __tests__/build-tools.test.ts:reqBuild012A5

verifies:
  - __tests__/build-tools.test.ts:reqBuild013A1
  - __tests__/build-tools.test.ts:reqBuild013A2

verifies:
  - __tests__/build-tools.test.ts:reqBuild014A1
  - __tests__/build-tools.test.ts:reqBuild014A2
  - __tests__/build-tools.test.ts:reqBuild014A3

verifies:
  - __tests__/build-tools.test.ts:reqBuild015A1
  - __tests__/build-tools.test.ts:reqBuild015A2
  - __tests__/installer-targets.test.ts:geminiPlainInstallWritesNoPolicyFile

verifies:
  - __tests__/build-policy.test.ts:reqBuild016P1
  - __tests__/build-policy.test.ts:reqBuild016A5
  - __tests__/build-tools.test.ts:reqBuild016A1
  - __tests__/build-tools.test.ts:reqBuild016A2
  - __tests__/build-tools.test.ts:reqBuild016A3
  - __tests__/build-tools.test.ts:reqBuild016A4
  - __tests__/build-tools.test.ts:reqBuild016A5

<!-- id: REQ-BUILD-017 -->
## `specship_god_mvn_test` MUST run Maven tests once and return a parsed result

`specship_god_mvn_run` can run `["test"]`, but it returns raw Maven output,
which the agent has to read itself, so agents asked to run the tests reach for
the shell. `specship_god_mvn_test` runs the `test` phase in batch mode with the
project's Maven wrapper when present (the same command choice as
REQ-BUILD-009). Inputs:

- `test`: optional; one test class, class#method, or pattern, passed as
  `-Dtest=…`;
- `module`: optional; a module folder, passed as `-pl <module> -am`;
- `args`: optional; extra Maven flags, checked as goals are in REQ-BUILD-009;
- `projectPath`: optional.

It returns JSON:

- `exitCode`;
- `tests`, `failures`, `errors` and `skipped`, summed from the Surefire
  and Failsafe JUnit XML reports this run wrote (reports older than the run
  are ignored);
- `failed[]`: each failing or erroring test's class, name and the first
  2,000 characters of its message;
- the last 200 lines of Maven output.

A `test` value that is not a Java-identifier pattern (letters, digits, `_`,
`$`, `.`, `#`, `*`, `,`, `+`) is refused, so nothing but a test filter
reaches Maven.

properties: none — reuses REQ-BUILD-009's goal check; the examples pin the filter, the summary and the refusals

implementations:
  - src/mcp/build-tools.ts:handleBuildTool
  - src/buildtools/policy.ts:decideMvnGoals
  - src/buildtools/policy.ts:mavenCommand
  - src/verify/junit-xml.ts:parseJunitXmlReport
  - src/buildtools/test-results.ts:summarizeTestReports
  - src/buildtools/test-results.ts:isTestFilter
  - src/mcp/shell-redirects.ts:SHELL_REDIRECTS

verifies:
  - __tests__/build-test-tools.test.ts:reqBuild017A1
  - __tests__/build-test-tools.test.ts:reqBuild017A2
  - __tests__/build-test-tools.test.ts:reqBuild017A3
  - __tests__/build-test-tools.test.ts:reqBuild017A4
  - __tests__/build-test-tools.test.ts:reqBuild017A5
  - __tests__/build-test-tools.test.ts:reqBuild017A6
  - __tests__/build-test-tools.test.ts:realMavenRun
  - __tests__/build-test-tools.test.ts:summaryIgnoresUnreadableReports

## Acceptance
<!-- id: REQ-BUILD-017.A1 -->
- In a Maven project with `CalcTest` (3 passing) and `RefundTest` (1 passing, 1 failing with message `expected 10 but was 12`), `{}` returns `tests` 5, `failures` 1 and `exitCode` non-zero. `failed` holds `RefundTest` with that message.
<!-- id: REQ-BUILD-017.A2 -->
- `{test: "CalcTest"}` runs only `CalcTest` and returns `tests` 3 and `failures` 0. Surefire reports left from an earlier run of `RefundTest` are not counted.
<!-- id: REQ-BUILD-017.A3 -->
- `{test: "CalcTest; rm -rf /"}` and `{args: ["deploy"]}` are refused, and Maven does not start.
<!-- id: REQ-BUILD-017.A4 -->
- In a multi-module project, `{module: "payments"}` runs `-pl payments -am`, and the summary counts only that run's reports.
<!-- id: REQ-BUILD-017.A5 -->
- With a `mvnw` wrapper present, the wrapper runs instead of `mvn` on PATH.
<!-- id: REQ-BUILD-017.A6 -->
- The agent running `mvn test` or `./mvnw test -Dtest=CalcTest` in the shell is denied, and the message names `specship_god_mvn_test` and the matching `test` input.

<!-- id: REQ-BUILD-018 -->
## `specship_god_gradle_test` MUST run Gradle tests once and return a parsed result

The Gradle counterpart of REQ-BUILD-017. It runs the `test` task with the
project's Gradle wrapper when present, without the daemon and in plain console
mode. Inputs:

- `test`: optional; a filter, passed as `--tests <filter>`;
- `module`: optional; a project path, so the task becomes `:<module>:test`;
- `args`: optional; checked as tasks are in REQ-SHELL-009;
- `projectPath`: optional.

It returns the same JSON as REQ-BUILD-017, read from `build/test-results/`
reports this run wrote. Continuous builds (`-t`, `--continuous`) are refused,
as are filters outside the pattern of REQ-BUILD-017.

properties: none — reuses REQ-SHELL-009's task check; the examples pin the filter, the summary and the refusals

implementations:
  - src/mcp/build-tools.ts:handleBuildTool
  - src/buildtools/policy.ts:decideGradleTasks
  - src/verify/junit-xml.ts:parseJunitXmlReport
  - src/buildtools/test-results.ts:summarizeTestReports
  - src/buildtools/test-results.ts:isTestFilter
  - src/mcp/shell-redirects.ts:SHELL_REDIRECTS

verifies:
  - __tests__/build-test-tools.test.ts:reqBuild018A1
  - __tests__/build-test-tools.test.ts:reqBuild018A2
  - __tests__/build-test-tools.test.ts:reqBuild018A3
  - __tests__/build-test-tools.test.ts:reqBuild018A4

## Acceptance
<!-- id: REQ-BUILD-018.A1 -->
- In a Gradle project with the same two test classes as REQ-BUILD-017.A1, `{}` returns `tests` 5 and `failures` 1, and `failed` names `RefundTest` with its message.
<!-- id: REQ-BUILD-018.A2 -->
- `{test: "CalcTest", module: "app"}` runs `:app:test --tests CalcTest` and returns `tests` 3.
<!-- id: REQ-BUILD-018.A3 -->
- `{args: ["--continuous"]}` is refused, and Gradle does not start.
<!-- id: REQ-BUILD-018.A4 -->
- The agent running `./gradlew test` in the shell is denied, and the message names `specship_god_gradle_test`.

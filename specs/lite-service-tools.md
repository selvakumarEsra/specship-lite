---
id: SVC-DOC
title: Local service tools in the SpecShip MCP server
owner: specship
priority: high
depends_on: [BUILD-DOC, GIT-DOC, GUARD-DOC]
---

<!-- id: SVC-DOC -->
# Local service tools in the SpecShip MCP server

Client installs of Gemini CLI run without YOLO mode, by policy, so starting a
backend, starting a frontend, calling the running API or reading a container's
logs each asks the developer to confirm, often several times per task. After
BUILD-DOC refuses dev servers in the build tools, the agent has no way to run
the application at all without a prompt. SpecShip-lite serves local services
as its own MCP tools: the developer trusts the `specship` server once and these
tools run without a prompt each time.

The tools work for any language and any folder layout. A detector finds the
runnable services in the project from the files each kind of project has
(REQ-SVC-002) and works out how to start each one (REQ-SVC-003). A `services`
section in `specship.config.json` can declare services the detector does not
find and override what it found (REQ-SVC-004). The agent may also start a
command of its own, within the rules of REQ-SVC-005.

The trade-off is stated plainly, as for BUILD-DOC. This was decided on
2026-12-28: all thirteen tools are auto-approved, and the agent may start a
command of its own. Once the server is trusted, the agent can start any
long-running program the project can run, without a prompt. The tools still
run with no shell, stay inside the project, never stop a program they did not
start, stop every service they started when the server exits, only call hosts the developer has allowed, and mark every program they
start so that the SpecShip approval commands refuse to run from it (G8,
REQ-BUILD-013).

The design follows a colleague's `local-services-mcp` (v3.0.0); the tools are
written for SpecShip-lite from scratch and add no runtime dependency
(REQ-LITE-001).

Tools:

| Tool | Does | Kind |
|---|---|---|
| `specship_god_service_detect` | lists the services found and declared, and how each would start | read |
| `specship_god_service_start` | starts one service, or the whole stack, and waits until it is ready | runs code |
| `specship_god_service_stop` | stops one service, or every service SpecShip started | runs code |
| `specship_god_service_restart` | stops and starts again | runs code |
| `specship_god_service_status` | each known service: running, stopped or crashed, with port and process id | read |
| `specship_god_service_logs` | the end of a service's log | read |
| `specship_god_http_request` | one HTTP or GraphQL request to an allowed host | calls a service |
| `specship_god_proxy_check` | frontend proxy targets against the backend port; rewrites them on request | writes a file |
| `specship_god_docker_status` | the containers Docker runs | read |
| `specship_god_docker_logs` | the end of one container's log | read |
| `specship_god_docker_compose` | `up`, `down`, `restart` or `status` of a compose file | runs code |
| `specship_god_bundle_size` | the largest built frontend files, compressed, against a budget | read |
| `specship_god_visual_diff` | compares two PNG screenshots and writes a difference image | writes a file |

Non-goals:

- No deployment, publishing, image building or pushing, and no change to
  dependencies.
- No remote services: every service runs on the developer's machine and is
  reached on `127.0.0.1`. HTTP calls to other hosts need the developer's
  allowlist (REQ-SVC-012).
- No browser automation or screenshot capture; `specship_god_visual_diff`
  compares PNG files that already exist.
- No use of a shell, except `cmd.exe` for a project's `.cmd` or `.bat` wrapper
  on Windows after every argument has been checked (REQ-BUILD-002).
- Gemini CLI is the only target (REQ-LITE-006).

The seven new modules add fourteen files to the published package, so the file
budget of REQ-SLIM-001.A2 is raised once from 746 to 760, with the reason
recorded beside the limit as for earlier raises. REQ-SVC-020 and REQ-SVC-021 add one more
module, `dist/services/preflight`, so the budget is raised once more, from
760 to 762.

<!-- id: REQ-SVC-001 -->
## Every service tool MUST act only inside the project or one of its worktrees

Each tool takes an optional `projectPath`, read and checked exactly as for the
build tools (REQ-BUILD-001): without it the tool acts on the project root; after
symlinks are followed the path must be the project's git top level, one of its
worktrees, or a folder inside either. Every other path a tool reads or writes —
a service folder, a compose file, a build output folder, a PNG — must also lie
inside that folder after symlinks are followed.

implementations:
  - src/buildtools/policy.ts:scopeBuildPath
  - src/mcp/service-tools.ts:handleServiceTool

properties: none — reuses the build tools' scope check, whose rule REQ-BUILD-001.P1 already tests; the examples cover each tool's extra paths

## Acceptance
<!-- id: REQ-SVC-001.A1 -->
- Without `projectPath`, `specship_god_service_detect` lists the services of the project root.
<!-- id: REQ-SVC-001.A2 -->
- A `projectPath` outside the project, and a compose file, build folder or PNG path that leads outside it through `../` or a symlink, are refused with a message naming the resolved path, and nothing is started, read or written.

<!-- id: REQ-SVC-002 -->
## The detector MUST find runnable services in any supported language from the project's files

The detector looks at the project folder and the folders up to two levels
below it, skipping dependency, build-output and tool folders (`node_modules`,
`.git`, `target`, `build`, `dist`, `out`, `vendor`, `.venv`, `venv`,
`__pycache__`, `.gradle`, `.idea`, `bin`, `obj`, `.specship`). A folder is a
service when it has the files of one of these kinds:

| Kind | Found by |
|---|---|
| Spring Boot (Maven) | `pom.xml` using the Spring Boot Maven plugin; in a multi-module build, each module that does |
| Quarkus (Maven) | `pom.xml` using the Quarkus Maven plugin, per module as above |
| Spring Boot / Quarkus (Gradle) | `build.gradle` or `build.gradle.kts` applying the Spring Boot or Quarkus plugin |
| Go | `go.mod` with a `main` package in the folder or in `cmd/<name>/` |
| Rust | `Cargo.toml` with a binary that depends on `actix-web`, `axum`, `rocket`, `warp` or `poem` |
| Django | `manage.py` |
| FastAPI | a Python dependency on `fastapi` and an entry file that creates the app |
| Flask | a Python dependency on `flask` and an entry file that creates the app |
| ASP.NET Core | a `.csproj` using the web SDK |
| Node backend | `package.json` depending on `express`, `@nestjs/core`, `koa`, `fastify` or `@hapi/hapi` and on none of `react`, `vue`, `@angular/core`, `svelte`, `next` |
| Angular | `angular.json` |
| Next.js | `next.config.*`, or a dependency on `next` |
| Vite | `vite.config.*` |
| Create React App | a dependency on `react-scripts` |

A folder that matches more than one kind takes the first in the table. A build
with no runnable application (a Maven or Gradle library, a Go module with no
`main`, a Node package with neither a server nor a frontend framework) is not a
service. Each service gets an id: its folder path relative to the project with
`/` replaced by `-`, or `app` for the project folder itself; when two services
would share an id, each gets its kind appended. Every result is the same
whatever order the file system lists folders in.

implementations:
  - src/services/detect.ts:detectServices

## Acceptance
<!-- id: REQ-SVC-002.A1 -->
- A project with `backend/pom.xml` (a Spring Boot application) and `frontend/vite.config.ts` gives two services, `backend` (Spring Boot) and `frontend` (Vite).
<!-- id: REQ-SVC-002.A2 -->
- A Maven parent with modules `core` (a library) and `api` (using the Spring Boot plugin) gives one service, `api`.
<!-- id: REQ-SVC-002.A3 -->
- One example project each for Go, Rust (axum), Django, FastAPI, Flask, ASP.NET Core, an Express backend, Angular, Next.js and Create React App is detected as that kind.
<!-- id: REQ-SVC-002.A4 -->
- A Maven library, a Go module with no `main` package, a `package.json` with only `lodash`, and a Spring Boot `pom.xml` inside `node_modules/` or three levels down are not services.

## Properties
<!-- id: REQ-SVC-002.P1 -->
- Detection does not depend on listing order, gives unique ids, and returns only folders at most two levels down outside the skipped folders.
  kind: metamorphic
  target: src/services/detect.ts:detectServices
  inputs: a project tree of 0..12 folders at depth 0..3 under names from [a-z]{1,5} and the skipped names, each holding 0..2 marker files drawn from the kinds' marker files with matching or non-matching content
  oracle: detect(tree) == detect(shuffle(tree)) and ids(detect(tree)) are unique and every result folder has depth <= 2 and no skipped segment
  covers: A1, A4

<!-- id: REQ-SVC-003 -->
## Each detected service MUST come with a start command, a port and a health address

For each kind the detector also works out how to start the service, which port
it listens on and which address answers when it is ready:

| Kind | Starts with | Port read from (default) | Health address |
|---|---|---|---|
| Spring Boot | the folder's Maven or Gradle wrapper if present, else `mvn` / `gradle`; `spring-boot:run` / `bootRun` | `server.port` in `application.properties` / `.yml` / `.yaml` (8080) | `/actuator/health` |
| Quarkus | as above; dev mode without its interactive console | `quarkus.http.port` (8080) | `/q/health` |
| Go | `go run` on the `main` package | a literal `":NNNN"` listen address in the main file (8080) | `/health` |
| Rust | `cargo run` | a literal port in `src/main.rs` (8080) | `/health` |
| Django | `manage.py runserver 127.0.0.1:<port> --noreload` | (8000) | `/` |
| FastAPI | `uvicorn <module>:<app>` | (8000) | `/docs` |
| Flask | `flask --app <file> run` | (5000) | `/` |
| ASP.NET Core | `dotnet run --project <csproj>` | `applicationUrl` in `Properties/launchSettings.json` (5000) | `/health` |
| Node backend | the first of the scripts `start:dev`, `dev`, `start`; else `node` on the package's `main` | (3000) | `/health` |
| Angular | the project's `ng serve` | `angular.json` serve options (4200) | `/` |
| Next.js | the project's `next dev` | (3000) | `/` |
| Vite | the project's `vite` | `server.port` in the Vite config (5173) | `/` |
| Create React App | the project's `react-scripts start` | (3000) | `/` |

Python services run with the folder's `.venv` or `venv` interpreter when one
exists, else `python3` (`python` on Windows). Node tools run as `node` with the
package's own bin file, so no `.cmd` file is needed on Windows. The chosen port
is passed to the service in the way its kind reads it (an argument, a system
property or the `PORT` variable), so an overridden port takes effect.

implementations:
  - src/services/detect.ts:planService
  - src/services/detect.ts:readConfiguredPort

## Acceptance
<!-- id: REQ-SVC-003.A1 -->
- A Spring Boot folder with `mvnw` and `server.port: 9090` in `application.yml` is planned as the wrapper running `spring-boot:run` on port 9090 with health `/actuator/health`.
<!-- id: REQ-SVC-003.A2 -->
- A FastAPI folder with `.venv/bin/python` and `app = FastAPI()` in `main.py` is planned as that interpreter running `uvicorn main:app` on port 8000.
<!-- id: REQ-SVC-003.A3 -->
- A port that the configuration files do not set, or set to something that is not a whole number from 1 to 65535, falls back to the kind's default.
<!-- id: REQ-SVC-003.A4 -->
- A Vite service started with `port: 5200` listens on 5200, not on the port in its config.

## Properties
<!-- id: REQ-SVC-003.P1 -->
- The configured port is read exactly when the file sets a valid port, and is the default otherwise.
  kind: model
  target: src/services/detect.ts:readConfiguredPort
  inputs: a properties, YAML or Vite config text built from 0..6 unrelated lines plus 0..1 port line with a value from -5..70000 or a non-number, in the format's syntax and at 0..2 nesting levels for YAML; the kind's default
  oracle: result == (the generated port line exists and its value is an integer in 1..65535 ? value : default)
  covers: A1, A3

<!-- id: REQ-SVC-004 -->
## `specship.config.json` MUST be able to declare and override services

A `services` section may set, under `define`, services by id, each with a
`folder` (inside the project), a `command` (a list of arguments), a `port`, a
`health` address, `env` variables, `dependsOn` (ids that must be ready first)
and a `startTimeoutSeconds`. An entry whose id matches a detected service
overrides the fields it sets; any other entry adds a service. When no
`dependsOn` is given anywhere, frontends start after every backend. Starting
the whole stack follows the dependencies; a dependency that names an unknown id
or forms a loop is refused before anything starts. Because the file is a guard
file, the agent cannot change it (REQ-BUILD-014).

implementations:
  - src/services/policy.ts:loadServiceRules
  - src/services/policy.ts:startOrder

## Acceptance
<!-- id: REQ-SVC-004.A1 -->
- `define.backend.port: 8181` makes the detected `backend` start on 8181; `define.worker` with a folder and command adds a service named `worker`.
<!-- id: REQ-SVC-004.A2 -->
- With `define.web.dependsOn: ["api"]`, starting the stack starts `api`, waits until it is ready, then starts `web`; stopping the stack stops `web` first.
<!-- id: REQ-SVC-004.A3 -->
- A loop (`a` depends on `b`, `b` on `a`) or a dependency on an unknown id is refused naming the ids involved, and nothing starts.
<!-- id: REQ-SVC-004.A4 -->
- An invalid entry (a folder outside the project, a command that is not a list of strings, a port outside 1..65535) is left out and reported as a configuration warning naming `specship.config.json`.

## Properties
<!-- id: REQ-SVC-004.P1 -->
- The start order puts every service after the services it depends on, and is refused exactly when the dependencies have a loop or an unknown id.
  kind: invariant
  target: src/services/policy.ts:startOrder
  inputs: 0..8 service ids from [a-e][0-9]; for each, 0..3 dependsOn ids drawn from the same ids plus one unknown id
  oracle: refused == (graph has a cycle or an unknown id) and, when not refused, result is a permutation of the ids with index(dep) < index(id) for every edge
  covers: A2, A3

<!-- id: REQ-SVC-005 -->
## A start command given by the agent MUST run only a known runtime or a file inside the project

`specship_god_service_start` may take a `command` (a list of arguments) with an
`id` (lowercase letters, digits and `-`, at most 40 characters), a `port` and
an optional `health` address, for a service the detector does not know. The
first argument must be one of `node`, `npm`, `npx`, `yarn`, `pnpm`, `bun`,
`deno`, `python`, `python3`, `py`, `uvicorn`, `gunicorn`, `flask`, `java`,
`mvn`, `gradle`, `go`, `cargo`, `dotnet`, `ruby`, `bundle`, `rails` or `php`,
or a path to an existing file inside the service folder. Refused:

- code on the command line (`node -e`/`-p`/`--eval`/`--print`, `python -c`,
  `ruby -e`, `php -r`), as for `specship_god_node_run` (REQ-BUILD-004);
- publishing and deploying (`publish` for npm, yarn, pnpm, bun and cargo;
  `deploy` and `release:` goals for Maven; Gradle `publish` tasks;
  `dotnet nuget push`);
- an `id` that a detected or declared service already uses.

Everything else about the service — no shell, the port check, the time limit,
the log, the marker — is the same as for a detected service.

implementations:
  - src/services/policy.ts:decideServiceCommand

## Acceptance
<!-- id: REQ-SVC-005.A1 -->
- `command: ["node", "server.js"]`, `id: "mock-api"`, `port: 4010` starts `server.js` and reports it ready on port 4010.
<!-- id: REQ-SVC-005.A2 -->
- `["bash", "-c", "…"]`, `["node", "-e", "…"]`, `["npm", "publish"]`, `["../outside/run"]` and an `id` already used by a detected service are refused, and nothing starts.

## Properties
<!-- id: REQ-SVC-005.P1 -->
- A command is accepted exactly when its first argument is a listed runtime or an existing file inside the folder and it has no inline-code or publishing argument.
  kind: authorization
  target: src/services/policy.ts:decideServiceCommand
  inputs: a command of 1..5 arguments; the first drawn from the listed runtimes, shells (`sh`, `bash`, `cmd`, `powershell`), `env`, `sudo`, existing and missing project files and `../` paths; the rest drawn from ordinary arguments, `-e`, `-c`, `--eval`, `publish`, `deploy`, `release:prepare`, `nuget push`
  oracle: allow == (first is listed or an existing file inside the folder) and no refused argument for that runtime is present
  covers: A1, A2
  tags: security

<!-- id: REQ-SVC-006 -->
## The tools MUST never stop or take over a program they did not start

Before a service starts, its port is checked. A port held by the same service,
started earlier by SpecShip, is reported as already running and nothing new
starts. A port held by any other program is refused, naming the program's
process id when the operating system reports it. The tools record every
service they start in `.specship/services.json`: its id, process id, port,
command, folder, log file and start time. They stop a process only when it is
recorded there and is still the process that was started: the same process id
running the recorded command. A recorded service whose process has gone is
reported as crashed or stopped and removed from the record.

implementations:
  - src/services/policy.ts:decideStop
  - src/services/manager.ts:preflightPort

## Acceptance
<!-- id: REQ-SVC-006.A1 -->
- With another program listening on 8080, starting a service planned on 8080 is refused naming that program's process id, and the other program keeps running.
<!-- id: REQ-SVC-006.A2 -->
- Starting a service that SpecShip already runs reports it as already running with its port, and no second copy starts.
<!-- id: REQ-SVC-006.A3 -->
- When the recorded process id now belongs to a different command, stopping the service removes the record and stops nothing.

## Properties
<!-- id: REQ-SVC-006.P1 -->
- A process is chosen to be stopped exactly when it is recorded and its current command matches the recorded one.
  kind: authorization
  target: src/services/policy.ts:decideStop
  inputs: a record of 0..5 services with process ids 100..110 and commands from a set of 3; a list of live processes, each a process id 100..115 with a command from the same set; the id to stop or none for all
  oracle: stopped pids == records (for that id, or all).filter(r => live has r.pid with the same command).map(pid)
  covers: A3
  tags: security

<!-- id: REQ-SVC-007 -->
## A started service MUST be ready, or reported failed with its log, before the tool returns

The service starts detached from the server with no shell and no terminal; its
output and errors go to `.specship/services/<id>.log`, which is replaced at each
start. The log begins with the command line, the folder it runs in, and the
program actually launched, so a service that fails before printing anything
still leaves a log that says what was run. The tool then waits until the service is ready: an HTTP request to its
health address on `127.0.0.1` answers with a status from 200 to 399, or, when
that answers otherwise or not at all, its port accepts a TCP connection. The
result says which of the two was seen. If the process exits first, the tool
returns an error with the exit code and the last 30 lines of the log. If it is
not ready within its start time limit (120 seconds by default), the tool stops
it and returns an error with the time limit and the last 30 lines of the log.

implementations:
  - src/services/manager.ts:startService
  - src/services/manager.ts:waitUntilReady

properties: none — starts real processes and waits on real ports; the examples run small real services

## Acceptance
<!-- id: REQ-SVC-007.A1 -->
- A small Node HTTP service answering 200 on `/health` is reported ready by HTTP, with its port, process id, log file and the time it took.
<!-- id: REQ-SVC-007.A2 -->
- A Python `http.server` with no health address (404) is reported ready by TCP.
<!-- id: REQ-SVC-007.A3 -->
- A service that prints `boom` and exits with code 3 during start returns an error naming exit code 3 and including `boom`.
<!-- id: REQ-SVC-007.A4 -->
- A service that never listens, with a start limit of 5 seconds, returns an error naming the 5-second limit after about 5 seconds, and its process is gone.
<!-- id: REQ-SVC-007.A5 -->
- A service that exits with code 1 without printing anything returns an error whose log lines name the command line and the folder.

<!-- id: REQ-SVC-008 -->
## Stop, restart, status and logs MUST work on one service or on the whole stack

`specship_god_service_stop` and `specship_god_service_restart` take an
optional `id`; without one they act on every service SpecShip started, in the
reverse of the start order. Stopping ends the service and every process it
started, then waits up to 10 seconds for its port to close.
`specship_god_service_start` without an `id` starts every detected and
declared service in the start order and stops at the first that fails, naming
it. `specship_god_service_status` lists every detected, declared and recorded
service as running, stopped or crashed, with its port and process id. `specship_god_service_logs` returns the last
`lines` lines of a service's log: 100 by default, at most 2000.

implementations:
  - src/services/manager.ts:stopService
  - src/services/manager.ts:serviceStatus
  - src/services/policy.ts:clampLogLines

## Acceptance
<!-- id: REQ-SVC-008.A1 -->
- Stopping a service whose process started a child process ends both, and its port accepts no connection afterwards.
<!-- id: REQ-SVC-008.A2 -->
- Starting the stack with two services where the second fails to start returns an error naming the second; the first stays running and is listed as running by status.
<!-- id: REQ-SVC-008.A3 -->
- `specship_god_service_logs` with `lines: 5000` returns at most 2000 lines; for a service that has never run it returns an error saying there is no log.

## Properties
<!-- id: REQ-SVC-008.P1 -->
- The number of log lines is clamped to 1..2000 with a default of 100.
  kind: model
  target: src/services/policy.ts:clampLogLines
  inputs: undefined, a string, NaN, or a number from -10..10000 including fractions
  oracle: result == (typeof n == "number" and n >= 1 ? min(2000, floor(n)) : 100)
  covers: A3

<!-- id: REQ-SVC-009 -->
## Services MUST stop when the server exits, and leftovers MUST be found again

When the MCP server exits — Gemini CLI closes it, ends it with a signal, or its
input closes — it stops every service it started, with every process each one
started, before it exits. Services have no other time limit: a service runs
until it is stopped or the server exits. If the server is killed in a way that
leaves no chance to clean up, its services keep running; the next server reads
`.specship/services.json`, reports those services as running, and can stop them
under the rules of REQ-SVC-006. When the tools run inside SpecShip's shared
MCP daemon rather than a server per session, the daemon is the server: its
services stop when the daemon exits.

implementations:
  - src/services/manager.ts:stopAllOnExit
  - src/services/manager.ts:serviceStatus

properties: none — process exit handling around real processes; the examples end a real server

## Acceptance
<!-- id: REQ-SVC-009.A1 -->
- Closing the input of a server that started a service which started a child process ends the server, the service and the child within 10 seconds.
<!-- id: REQ-SVC-009.A2 -->
- Ending the server with SIGTERM stops its services the same way.
<!-- id: REQ-SVC-009.A3 -->
- After a server is killed with SIGKILL, a new server lists the leftover service as running and `specship_god_service_stop` stops it; a recorded service whose process has gone is not stopped and is removed from the record.

<!-- id: REQ-SVC-010 -->
## Services MUST start with bounded memory and without prompts

Every service gets the environment of the build tools (REQ-BUILD-002,
REQ-BUILD-013): no terminal, `CI=true` and `SPECSHIP_AGENT_TOOL=1`, which an
`env` value from the configuration or the agent cannot remove. Services also
get `BROWSER=none`, so no frontend opens a browser, and `PYTHONUNBUFFERED=1`.
Memory is bounded at `memoryMb` (512 by default, from 128 to 16384): Java
through `JAVA_TOOL_OPTIONS`, Node.js through `NODE_OPTIONS`, Go through
`GOMEMLIMIT` and .NET through its heap limit, each added to any value the
developer already set rather than replacing it.

implementations:
  - src/services/manager.ts:serviceEnv

properties: none — builds one environment from fixed rules; the examples read it back from a started service

## Acceptance
<!-- id: REQ-SVC-010.A1 -->
- A started Node service sees `SPECSHIP_AGENT_TOOL=1`, `CI=true`, `BROWSER=none` and `--max-old-space-size=512` in `NODE_OPTIONS`, with a developer's existing `NODE_OPTIONS` value kept.
<!-- id: REQ-SVC-010.A2 -->
- An `env` that sets `SPECSHIP_AGENT_TOOL` to an empty value still leaves it set to `1`, and a service running `specship approve` is refused (REQ-BUILD-013).

<!-- id: REQ-SVC-011 -->
## Services MUST start without a shell on every platform

The service command runs from an argument list with no shell. SpecShip finds
the program before anything starts. A path, absolute or relative to the
service's folder, is used as given. A bare name is looked up in the folders of
the service's `PATH`; on Windows each name is tried with the extensions in
`PATHEXT` (`.COM;.EXE;.BAT;.CMD` when unset), so `mvn` is Maven's `mvn.cmd`,
never the extensionless shell script Maven ships beside it. When the program
is not found, the start is refused with a message naming the program, and
nothing is started. Before 2026-12-28 a bare `mvn` was handed to `cmd.exe` to
find, and on a client's Windows machine a Spring Boot service exited with code
1 and an empty log; the program is now found by SpecShip and named in full.

On Windows, a program that is a `.cmd` or `.bat` file (`mvn.cmd`, `mvnw.cmd`,
`gradlew.bat`) runs through `cmd.exe` by its full path, only when every
argument passes the safe-character check of REQ-BUILD-002, or the start is
refused; stopping uses the operating system's process-tree kill. On macOS and
Linux each service runs in its own process group so that it and every process
it started can be stopped together.

implementations:
  - src/services/manager.ts:findProgram
  - src/services/manager.ts:launchCommand
  - src/buildtools/policy.ts:cmdSafeArgs

properties: none — the argument check is REQ-BUILD-002.P2; the examples cover the launch

## Acceptance
<!-- id: REQ-SVC-011.A1 -->
- A declared command with the argument `x; echo injected` passes it to the program as one argument, and nothing named `injected` is printed by a shell.
<!-- id: REQ-SVC-011.A2 -->
- On Windows, a `.cmd` wrapper with an argument containing `&` is refused before `cmd.exe` starts.
<!-- id: REQ-SVC-011.A3 -->
- On Windows, with `PATH` holding a folder that has both `mvn` and `mvn.cmd`, the command `mvn` launches `cmd.exe` with the full path of `mvn.cmd`.
<!-- id: REQ-SVC-011.A4 -->
- A command whose program is on neither `PATH` nor in the service folder is refused with a message naming the program, and no process starts.

<!-- id: REQ-SVC-012 -->
## `specship_god_http_request` MUST call only allowed hosts and return a bounded answer

The tool sends one request (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD` or
`OPTIONS`) with optional headers and body; a `graphql` input (`query` and
`variables`) sends it as a JSON `POST`. Only `http` and `https` URLs are
accepted. The host must be `localhost`, `127.0.0.1` or `::1`, or match the
developer's `services.http.allowedHosts` (exact names, or `*.suffix` for any
name ending in `.suffix`); a host in `services.http.blockedHosts` is refused
even when it is allowed, and the cloud metadata address `169.254.169.254` is
always refused. Redirects are not followed: a 3xx answer is returned with its
`Location`. The answer — status, headers, time taken and body, read as JSON
when it is JSON — is cut at 24 KB with a note, so the answer reaches the model
whole (REQ-TOOLFIT-004), and the request stops after 30
seconds. A 4xx or 5xx answer is a result, not an error; a refused host, a
network failure and the time limit are errors. `insecure: true` skips TLS
certificate checks, for allowed hosts only.

implementations:
  - src/services/http.ts:decideHttpTarget
  - src/services/http.ts:sendRequest

## Acceptance
<!-- id: REQ-SVC-012.A1 -->
- `GET http://localhost:<port>/health` on a running service returns its status and JSON body.
<!-- id: REQ-SVC-012.A2 -->
- `https://example.com/`, `http://169.254.169.254/` and `file:///etc/passwd` are refused before any connection; with `allowedHosts: ["*.uat.example.corp"]`, `https://api.uat.example.corp/x` is allowed and `https://uat.example.corp.evil.io/` is not.
<!-- id: REQ-SVC-012.A3 -->
- A service answering with 1 MB returns the first 24 KB and says the answer was cut; a 302 answer is returned with its `Location` and the redirect is not followed.
<!-- id: REQ-SVC-012.A4 -->
- A `graphql` input reaches the service as a JSON `POST` body with `query` and `variables`.

## Properties
<!-- id: REQ-SVC-012.P1 -->
- A URL is allowed exactly when its scheme is http or https, its host is loopback or matches an allowed pattern, and it is neither blocked nor the metadata address.
  kind: authorization
  target: src/services/http.ts:decideHttpTarget
  inputs: a URL with a scheme from http, https, file, ftp; a host from localhost, 127.0.0.1, [::1], 169.254.169.254 and names of 1..3 labels from [a-z]{1,5} with optional suffixes of the patterns; 0..3 allowed and 0..2 blocked patterns, exact or `*.suffix`
  oracle: allow == scheme in {http, https} and host != 169.254.169.254 and not matches(blocked, host) and (isLoopback(host) or matches(allowed, host)), where `*.s` matches names ending in `.s`
  covers: A2
  tags: security

<!-- id: REQ-SVC-013 -->
## `specship_god_proxy_check` MUST report proxy targets and change only their port numbers on request

For a frontend service, the tool reads its `vite.config.*` proxy section or its
`proxy.conf.json` and lists every proxy route whose target is `localhost` or
`127.0.0.1`, with its port and whether it matches the backend's port (the
detected or declared backend, or `targetPort` when given). With `align: true` it
rewrites only the port numbers of the mismatched targets in that file, leaves
every other character unchanged, and returns the changed lines. With
`probe: true` it also sends one request through each route on the running
frontend and reports the answer. A frontend with no proxy configuration is
reported as such, as an error.

implementations:
  - src/services/proxy.ts:findProxyTargets
  - src/services/proxy.ts:alignProxyPorts

## Acceptance
<!-- id: REQ-SVC-013.A1 -->
- A Vite config proxying `/api` to `http://localhost:8080` with the backend on 8181 is reported as one mismatched route, and the file is unchanged.
<!-- id: REQ-SVC-013.A2 -->
- With `align: true` the same file then targets `http://localhost:8181` and differs from the original only in those digits; a target on another host is left as it was.
<!-- id: REQ-SVC-013.A3 -->
- A frontend folder with neither file returns an error naming both file names.

## Properties
<!-- id: REQ-SVC-013.P1 -->
- Aligning changes only the port digits of localhost targets and leaves every other character as it was.
  kind: invariant
  target: src/services/proxy.ts:alignProxyPorts
  inputs: a config text of 0..5 proxy entries, each a route from [a-z/]{1,6} with a target on localhost, 127.0.0.1 or another host and a port 1000..9999, mixed with 0..4 unrelated lines; a target port 1000..9999
  oracle: removing the port digits of localhost and 127.0.0.1 targets from input and output gives equal texts, and every such target in the output has the target port
  covers: A2
<!-- id: REQ-SVC-013.P2 -->
- Aligning a second time changes nothing.
  kind: idempotence
  target: src/services/proxy.ts:alignProxyPorts
  inputs: as for P1
  oracle: align(align(text, port), port) == align(text, port)
  covers: A2

<!-- id: REQ-SVC-014 -->
## The Docker read tools MUST read only, and only a named container's log

`specship_god_docker_status` lists the running containers (all containers with
`all: true`) with name, image, state, ports and status. `specship_god_docker_logs`
returns the last `tail` lines (100 by default, at most 1000) of one container,
with timestamps on request. A container name must start with a letter or digit
and contain only letters, digits, `_`, `.` and `-`. When Docker is not
installed or not running, both tools return an error saying so.

implementations:
  - src/services/policy.ts:isContainerName
  - src/mcp/service-tools.ts:handleServiceTool

## Acceptance
<!-- id: REQ-SVC-014.A1 -->
- With a fake `docker` on the path, status returns its containers and logs for `api-1` passes `--tail 100` and that name.
<!-- id: REQ-SVC-014.A2 -->
- A name of `--privileged`, `a;b` or an empty string is refused before Docker runs; a missing Docker gives an error naming Docker.

## Properties
<!-- id: REQ-SVC-014.P1 -->
- A container name is accepted exactly when it matches the allowed shape.
  kind: authorization
  target: src/services/policy.ts:isContainerName
  inputs: strings of 0..20 characters from letters, digits, `_ . -` and `; & | space / $ ( )`
  oracle: result == /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name)
  covers: A2
  tags: security

<!-- id: REQ-SVC-015 -->
## `specship_god_docker_compose` MUST only start, stop, restart or list a compose file inside the project

The tool takes an `action` of `up`, `down`, `restart` or `status` and an
optional compose `file` inside the folder (by default `compose.yaml`,
`compose.yml`, `docker-compose.yaml` or `docker-compose.yml`, the first found).
`up` always runs detached; `down` never removes volumes or images; no other
flag or argument is passed. Compose runs with a 300-second limit.

implementations:
  - src/services/policy.ts:decideComposeArgs

## Acceptance
<!-- id: REQ-SVC-015.A1 -->
- `action: "up"` with a fake `docker` runs `compose -f <file> up -d` with the file inside the project.
<!-- id: REQ-SVC-015.A2 -->
- `action: "build"`, a file outside the project and a folder with no compose file are refused, and Docker does not run.

## Properties
<!-- id: REQ-SVC-015.P1 -->
- The compose arguments are produced exactly for the four actions and a file inside the folder, and never contain a volume or image removal flag.
  kind: authorization
  target: src/services/policy.ts:decideComposeArgs
  inputs: an action from the set {up, down, restart, status, build, push, rm, exec, ""}; a file path from names inside the folder, `../x.yml` and absolute paths elsewhere
  oracle: allow == action in {up, down, restart, status} and file is inside the folder; when allowed, args contain no `-v`, `--volumes` or `--rmi` and `up` includes `-d`
  covers: A2
  tags: security

<!-- id: REQ-SVC-016 -->
## `specship_god_bundle_size` MUST rank the built frontend files by compressed size against a budget

The tool reads the frontend's build output folder (`dist`, else `build`, or an
`outDir` inside the folder), takes every `.js`, `.mjs`, `.cjs` and `.css` file,
and returns at most the ten largest by gzip-compressed size, largest first,
each with its path, size and compressed size, and the totals of all files. A
file whose compressed size is above the budget (`budgetKb`, 500 by default;
the budget always applies to the compressed size, not the uncompressed one) is
marked over budget. It does not follow symlinks and reads at most 20,000 files. A
missing output folder is an error that suggests building first.

implementations:
  - src/services/policy.ts:rankBundleFiles
  - src/mcp/service-tools.ts:handleServiceTool

## Acceptance
<!-- id: REQ-SVC-016.A1 -->
- A `dist` with twelve script and style files and two images returns the ten largest scripts and styles by compressed size, with the over-budget ones marked for `budgetKb: 1`.
<!-- id: REQ-SVC-016.A2 -->
- A frontend with no `dist` or `build` folder returns an error naming both and suggesting a build.

## Properties
<!-- id: REQ-SVC-016.P1 -->
- The ranking has at most ten files, in non-increasing compressed size, chosen from the largest, with the over-budget flag set exactly above the budget.
  kind: invariant
  target: src/services/policy.ts:rankBundleFiles
  inputs: 0..30 files, each a path from [a-z]{1,5} with a random extension and a size and compressed size 0..2000000; a budget 1..1000 KB
  oracle: result.length == min(10, scripts and styles count), sizes non-increasing, no excluded file larger than the last kept one, and overBudget == (gzip > budget * 1024)
  covers: A1

<!-- id: REQ-SVC-017 -->
## `specship_god_visual_diff` MUST compare two PNG images pixel by pixel

The tool reads two PNG files inside the project, both 8 bits per channel and
not interlaced, in any colour type; other PNGs, files that are not PNGs, and
images above 50 million pixels are refused with a message saying why. Images of
different sizes are reported as different sizes, with both sizes. Otherwise a
pixel differs when any of its red, green, blue or alpha values differ by more
than `tolerance` (0 by default, at most 255). The result gives the number and
percentage of differing pixels and passes when the percentage is at most
`threshold` (0.1 by default). When it does not pass, the tool writes a
difference image — differing pixels in red over a faded copy of the second
image — to `diffPath` inside the project, by default next to the second image
with `.diff.png`, never over either input. A failed comparison is a result,
not an error.

implementations:
  - src/services/png.ts:decodePng
  - src/services/png.ts:encodePng
  - src/services/png.ts:comparePixels

## Acceptance
<!-- id: REQ-SVC-017.A1 -->
- Two identical screenshots pass with 0 differing pixels and no difference image is written.
<!-- id: REQ-SVC-017.A2 -->
- Images differing in 50 of 10,000 pixels report 0.5 % and fail at the default threshold, and the difference image shows those 50 pixels in red.
<!-- id: REQ-SVC-017.A3 -->
- A JPEG renamed to `.png`, a 16-bit PNG, and a `diffPath` equal to an input are refused, and nothing is written.

## Properties
<!-- id: REQ-SVC-017.P1 -->
- Decoding an encoded image gives back the same pixels, whatever row filters the encoding used.
  kind: round-trip
  target: src/services/png.ts:decodePng
  inputs: an RGBA image of 1..16 by 1..16 pixels with random values; a filter type 0..4 for each row; colour type RGBA, RGB or grey
  oracle: decode(encode(image, filters, colourType)) has the same width, height and pixels as image converted to that colour type
  covers: A1, A2
<!-- id: REQ-SVC-017.P2 -->
- Comparing is symmetric, comparing an image with itself finds no difference, and a higher tolerance never finds more differences.
  kind: metamorphic
  target: src/services/png.ts:comparePixels
  inputs: two RGBA images of the same 1..12 by 1..12 size, the second derived from the first by changing 0..20 pixels by 0..255; tolerances t1 <= t2 in 0..255
  oracle: count(a, b, t) == count(b, a, t) and count(a, a, t) == 0 and count(a, b, t2) <= count(a, b, t1)
  covers: A1, A2

<!-- id: REQ-SVC-018 -->
## Service limits and the HTTP allowlist MUST come from `specship.config.json`

The `services` section may set `startTimeoutSeconds` (5 to 1800, default 120), `memoryMb` (128 to 16384,
default 512), `bundleBudgetKb` (1 to 100000, default 500) and an `http` object
with `allowedHosts`, `blockedHosts` (lists of exact names or `*.suffix`
patterns), `timeoutSeconds` (1 to 300, default 30) and `maxResponseKb` (1 to
10240, default 24). A missing value keeps its default; an invalid value keeps
the default for that entry and the tools report a configuration warning naming
`specship.config.json`. Because the file is a guard file, the agent cannot
change these limits or the allowlist.

implementations:
  - src/services/policy.ts:loadServiceRules

properties: none — reads one config section with fixed fallbacks; the examples cover a valid, a partial and an invalid section

## Acceptance
<!-- id: REQ-SVC-018.A1 -->
- With no `services` section the defaults apply.
<!-- id: REQ-SVC-018.A2 -->
- `startTimeoutSeconds: 0`, `"long"` or `99999` keeps 120, and the tool result carries a warning naming `specship.config.json`.
<!-- id: REQ-SVC-018.A3 -->
- `http.allowedHosts: ["*.uat.example.corp"]` lets `specship_god_http_request` reach `api.uat.example.corp` and nothing else outside loopback.

<!-- id: REQ-SVC-019 -->
## The trust policies MUST cover every service tool

As decided, the `--trust` policy (REQ-GEMINI-009) and the managed administrator
policy (REQ-GUARD-015) both allow all fourteen service tools (port_info of REQ-SHELL-011 included). The seven read
tools — `service_detect`, `service_status`, `service_logs`, `docker_status`,
`docker_logs` and `bundle_size` — also join the read-only tool list used by the
agy driver (REQ-AGY-002); the seven that start, stop, call or write do not.

implementations:
  - src/mcp/readonly-tools.ts:ReadOnlySpecShipTools
  - src/installer/targets/gemini.ts:renderGeminiPolicyToml
  - src/installer/targets/gemini.ts:renderGeminiAdminPolicyToml

properties: none — the policies are fixed text; the examples check each rendered file

## Acceptance
<!-- id: REQ-SVC-019.A1 -->
- The `--trust` policy and the administrator policy each list all fourteen service tools under a `decision = "allow"` rule for `mcpName = "specship"`.
<!-- id: REQ-SVC-019.A2 -->
- The seven read tools are in `ReadOnlySpecShipTools`; the other seven are not, and `specship install --no-trust` writes no policy file.

verifies:
  - __tests__/services-tools.test.ts:reqSvc001A1
  - __tests__/services-tools.test.ts:reqSvc001A2

verifies:
  - __tests__/services-policy.test.ts:reqSvc002P1
  - __tests__/services-policy.test.ts:reqSvc002A1
  - __tests__/services-policy.test.ts:reqSvc002A2
  - __tests__/services-policy.test.ts:reqSvc002A3
  - __tests__/services-policy.test.ts:reqSvc002A4

verifies:
  - __tests__/services-policy.test.ts:reqSvc003P1
  - __tests__/services-policy.test.ts:reqSvc003A1
  - __tests__/services-policy.test.ts:reqSvc003A2
  - __tests__/services-policy.test.ts:reqSvc003A3
  - __tests__/services-policy.test.ts:reqSvc003A4Plan

verifies:
  - __tests__/services-policy.test.ts:reqSvc004P1
  - __tests__/services-policy.test.ts:reqSvc004A3
  - __tests__/services-policy.test.ts:reqSvc004A4Rules
  - __tests__/services-tools.test.ts:reqSvc004A1
  - __tests__/services-tools.test.ts:reqSvc004A2
  - __tests__/services-tools.test.ts:reqSvc004A3
  - __tests__/services-tools.test.ts:reqSvc004A4

verifies:
  - __tests__/services-policy.test.ts:reqSvc005P1
  - __tests__/services-policy.test.ts:reqSvc005A2Rules
  - __tests__/services-tools.test.ts:reqSvc005A1
  - __tests__/services-tools.test.ts:reqSvc005A2

verifies:
  - __tests__/services-policy.test.ts:reqSvc006P1
  - __tests__/services-tools.test.ts:reqSvc006A1
  - __tests__/services-tools.test.ts:reqSvc006A2
  - __tests__/services-tools.test.ts:reqSvc006A3

verifies:
  - __tests__/services-tools.test.ts:reqSvc007A1
  - __tests__/services-tools.test.ts:reqSvc007A2
  - __tests__/services-tools.test.ts:reqSvc007A3
  - __tests__/services-tools.test.ts:reqSvc007A4
  - __tests__/services-tools.test.ts:reqSvc007A5

verifies:
  - __tests__/services-policy.test.ts:reqSvc008P1
  - __tests__/services-tools.test.ts:reqSvc008A1
  - __tests__/services-tools.test.ts:reqSvc008A2
  - __tests__/services-tools.test.ts:reqSvc008A3

verifies:
  - __tests__/services-tools.test.ts:reqSvc009A1
  - __tests__/services-tools.test.ts:reqSvc009A2
  - __tests__/services-tools.test.ts:reqSvc009A3

verifies:
  - __tests__/services-tools.test.ts:reqSvc010A1
  - __tests__/services-tools.test.ts:reqSvc010A2

verifies:
  - __tests__/services-tools.test.ts:reqSvc011A1
  - __tests__/services-tools.test.ts:reqSvc011A3
  - __tests__/services-tools.test.ts:reqSvc011A4

verifies:
  - __tests__/services-policy.test.ts:reqSvc012P1
  - __tests__/services-policy.test.ts:reqSvc012A2Rules
  - __tests__/services-tools.test.ts:reqSvc012A1
  - __tests__/services-tools.test.ts:reqSvc012A2
  - __tests__/services-tools.test.ts:reqSvc012A3
  - __tests__/services-tools.test.ts:reqSvc012A4

verifies:
  - __tests__/services-policy.test.ts:reqSvc013P1
  - __tests__/services-policy.test.ts:reqSvc013P2
  - __tests__/services-tools.test.ts:reqSvc013A1
  - __tests__/services-tools.test.ts:reqSvc013A2
  - __tests__/services-tools.test.ts:reqSvc013A3

verifies:
  - __tests__/services-policy.test.ts:reqSvc014P1
  - __tests__/services-tools.test.ts:reqSvc014A1
  - __tests__/services-tools.test.ts:reqSvc014A2

verifies:
  - __tests__/services-policy.test.ts:reqSvc015P1
  - __tests__/services-tools.test.ts:reqSvc015A1
  - __tests__/services-tools.test.ts:reqSvc015A2

verifies:
  - __tests__/services-policy.test.ts:reqSvc016P1
  - __tests__/services-tools.test.ts:reqSvc016A1
  - __tests__/services-tools.test.ts:reqSvc016A2

verifies:
  - __tests__/services-policy.test.ts:reqSvc017P1
  - __tests__/services-policy.test.ts:reqSvc017P2
  - __tests__/services-tools.test.ts:reqSvc017A1
  - __tests__/services-tools.test.ts:reqSvc017A2
  - __tests__/services-tools.test.ts:reqSvc017A3

verifies:
  - __tests__/services-tools.test.ts:reqSvc018A1
  - __tests__/services-tools.test.ts:reqSvc018A2
  - __tests__/services-tools.test.ts:reqSvc018A3

verifies:
  - __tests__/services-tools.test.ts:reqSvc019A1
  - __tests__/services-tools.test.ts:reqSvc019A2

<!-- id: REQ-SVC-020 -->
## SpecShip MUST check every service before it is started and keep the result in a plan file

Found on 2026-12-28 at a client: a Spring Boot module started with
`specship_god_service_start` exited with code 1, and nothing said why. What
fails is seldom detection. It is the machine and the build: a program that
is not installed, no Java, dependencies not installed, a port already taken,
or a Maven module whose sibling modules were never installed.

Before any service is started, SpecShip checks each planned service:

- its program is found (REQ-SVC-011);
- a Java service (Spring Boot or Quarkus, Maven or Gradle) has a Java
  runtime, from `JAVA_HOME` or on `PATH`;
- a Node service started with an npm script has its `node_modules`, and a
  frontend has its tool installed;
- its port is free, unless SpecShip itself runs that service on it;
- a Maven module inside a multi-module project finds, in the local Maven
  repository, every sibling module it depends on. A sibling that is missing
  is named, with the advice to run `mvn install -DskipTests` in the parent
  project first, which `specship_god_mvn_run` can do. The local repository
  is `localRepository` from `~/.m2/settings.xml`, else `~/.m2/repository`; a
  version SpecShip cannot work out is not checked.

The result goes to `.specship/services-plan.json` in the folder that holds
the service records, replacing the previous one. For each service it lists
the id, kind, folder, the program found, the arguments, port, health
address, start order and the problems found. A service with problems is
`problems`, one SpecShip runs is `running`, any other is `ready`.
`specship init` writes it after indexing and prints one line per service
with its problems. `specship_god_service_detect` writes it again and
returns the same checks. When `specship_god_service_start` fails, its
error ends with the problems found for that service. A problem is advice:
only a missing program, or a frontend tool that is not installed, stops a
start.

The tools read `specship.config.json` and keep their records in the top
folder of the repository that holds the folder they act on. When that
folder is in no repository, they use the folder itself. A service folder
inside one of several repositories under the project folder therefore uses
that repository's configuration (REQ-GIT-002).

implementations:
  - src/services/preflight.ts:checkService
  - src/services/preflight.ts:missingMavenSiblings
  - src/services/preflight.ts:writePlanFile
  - src/mcp/service-tools.ts:serviceScope

properties: none — every check reads the real machine (files, PATH, ports, the Maven repository); the examples build each failing case

verifies:
  - __tests__/services-preflight.test.ts:reqSvc020A1
  - __tests__/services-preflight.test.ts:reqSvc020A2
  - __tests__/services-preflight.test.ts:reqSvc020A3
  - __tests__/services-preflight.test.ts:reqSvc020A4
  - __tests__/services-preflight.test.ts:reqSvc020A5
  - __tests__/services-preflight.test.ts:reqSvc020A6

## Acceptance
<!-- id: REQ-SVC-020.A1 -->
- In a multi-module Maven project whose module `staticdata` depends on its sibling `common`, with `common` missing from the local repository, the plan file lists `staticdata` as `problems`, names `common` and the parent folder, and says to run `mvn install -DskipTests` there; once the sibling's `.pom` is in the local repository the problem is gone.
<!-- id: REQ-SVC-020.A2 -->
- A service whose program is not installed, and a Java service with no Java runtime, are listed with a problem naming what is missing.
<!-- id: REQ-SVC-020.A3 -->
- A service whose port another program holds is listed with a problem naming the port; a service SpecShip runs is listed as `running` with no port problem.
<!-- id: REQ-SVC-020.A4 -->
- A Node service with an npm script and no `node_modules` is listed with a problem saying to run `npm install` in its folder.
<!-- id: REQ-SVC-020.A5 -->
- `specship init` in a project with one detected service writes `.specship/services-plan.json` and prints the service's id and its problems.
<!-- id: REQ-SVC-020.A6 -->
- When `specship_god_service_start` fails for a service that has problems, the error ends with those problems.

<!-- id: REQ-SVC-021 -->
## `specship services save` MUST record the detected plans in the configuration, run by the developer only

Detection guesses; a team knows. `specship services save [path]` writes each
detected service's plan into `services.define` in the `specship.config.json`
the service tools read for that folder (REQ-SVC-020). The developer can then
correct it — a profile, a port, an extra argument — and commit it, so every
machine starts the service the same way. The written plan holds no path
specific to one machine: the program is a name on `PATH`, `node`, or the
project's wrapper relative to the service folder without its Windows
extension (`./mvnw`, `./gradlew`), and arguments inside the project are
relative to the service folder. An id that is already declared is never
changed, other settings in the file are kept, and the command prints which
ids it added and which it kept. A file that is not valid JSON is refused and
left as it was. `specship services check [path]` runs the checks of
REQ-SVC-020, writes the plan file and prints the result without changing the
configuration.

`specship.config.json` is a guard file (REQ-GUARD-002), which the agent's
tools never write. So saving is a command for the developer's terminal: like
`specship approve`, it is refused inside a coding agent's shell, and no MCP
tool writes the file. `specship_god_service_detect` says the command to run.

implementations:
  - src/services/preflight.ts:portableDefinition
  - src/services/preflight.ts:saveDefinitions

properties: none — one merge into one JSON file; the examples check what is added, what is kept and what is refused

verifies:
  - __tests__/services-preflight.test.ts:reqSvc021A1
  - __tests__/services-preflight.test.ts:reqSvc021A2
  - __tests__/services-preflight.test.ts:reqSvc021A3
  - __tests__/services-preflight.test.ts:reqSvc021A4

## Acceptance
<!-- id: REQ-SVC-021.A1 -->
- In a project with a detected Maven service that has a `mvnw` wrapper and a detected Vite frontend, `specship services save` adds both under `services.define`, with the command `./mvnw …` for one and `node` with a project-relative tool path for the other, and no absolute path anywhere in the file.
<!-- id: REQ-SVC-021.A2 -->
- An id already under `services.define` is left exactly as it was, other keys of the file are kept, and the command names it as kept.
<!-- id: REQ-SVC-021.A3 -->
- A `specship.config.json` that is not valid JSON is refused and its contents are unchanged.
<!-- id: REQ-SVC-021.A4 -->
- With `SPECSHIP_AGENT_TOOL=1` in the environment, `specship services save` is refused and the file is not written.

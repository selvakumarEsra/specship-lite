---
id: BASE-DOC
title: SpecShip-lite — Phase 0 baseline and Nexus audit tooling
owner: specship-lite
priority: high
version: 1
---

<!-- id: BASE-DOC -->
# SpecShip-lite — Phase 0 baseline and Nexus audit tooling

Phase 0 measures today's pipeline before anything is tuned, and finds the
packages the curated Nexus cannot serve. Its exit is "pass rate, fix attempts
and tokens recorded for ten tickets; a list of packages Nexus cannot serve".
Both halves need systems this tree cannot reach — the user's Nexus and live
Gemini 3.8 Flash runs — so this spec is the tooling that turns each half into
one command and produces the exit data, proved offline against stub servers
and seeded run records:

- `specship nexus audit` lists every package the build needs and each
  enterprise language's test tooling, checks each against the configured Nexus
  repositories with that format's standard API, and reports each item as
  `available`, `missing` (an onboarding request) or `unchecked`.
- The Gemini adapter keeps the token counts of each prompt step, so a run
  records tokens per stage.
- `specship baseline` turns a set of workflow runs into the Phase 0 table:
  pass or fail, fix attempts, tokens and wall time per stage, and the model,
  per ticket, with pass rate and token percentiles across them.

Source: *SpecShip assessment and enterprise edition design*, "What to check in
Nexus first", "Test stage → Tools by language", "Tuning for Gemini 3.8 Flash"
("Measure before rollout") and "Build plan → Phase 0".

Notes on the reading of the design (each `[needs review]`):

- "Every package in the lockfile" means every entry of `package-lock.json`,
  runtime and dev alike, because CI runs `npm ci` with both. Optional
  platform packages (an `esbuild` binary for another OS) are listed and marked
  optional: Nexus must serve the one CI's platform needs. `[needs review]`
- The tooling versions in `nexus-tooling.json` are the stable releases known on
  2026-12-28, not versions read from the target repos. Each team confirms or
  edits them before filing requests. `[needs review]`
- Gemini CLI's stream-json `result` event carries `stats.input_tokens`,
  `stats.output_tokens`, `stats.total_tokens`, `stats.cached` and
  `stats.input` (input not served from cache). These names were read from the
  installed Gemini CLI 0.28.0 output formatter (recorded in
  `scripts/agent-eval/parse-run-gemini.mjs` and the repo's
  `__tests__/fixtures/gemini-eval/*.jsonl`). A per-model breakdown is not in
  0.28.0's stream stats; it is read from `stats.models[<id>]` in either the
  stream shape (`input_tokens`/`output_tokens`/`total_tokens`/`cached`) or the
  `--output-format json` shape (`tokens.prompt`/`candidates`/`thoughts`/
  `total`/`cached`) when a later CLI sends it. The per-model shape in
  stream-json is unconfirmed. `[needs review]`
- A run "passes" when its status is `completed` and the last `VERIFY_RESULT`
  marker its `verify` step printed is `ran-and-passed`. A completed run whose
  tests were `skipped` is a fail for the baseline: nothing was shown to work.
  `[needs review]`
- A fix attempt is any extra pass the pipeline made to get a stage through:
  an `on_reject` revision, a marker-routed fix step that ran (a step whose id
  starts with `fix_` and was not skipped), and a retry of a step (a second
  start after a resume, or an automatic retry inside one start). `[needs review]`
- Percentiles use the nearest-rank method: the p-th percentile of n sorted
  values is the value at rank ⌈p·n/100⌉. `[needs review]`

**Non-goals:**

- Running the ten tickets or reaching a real Nexus. The user runs both with
  the procedure in REQ-BASE-011.
- Filing onboarding requests. The audit's `missing` list is the request; how it
  is filed (a ticket, an email) is the team's process.
- Cost in money. Tokens are recorded; a price per token is a later decision.
- Choosing the ten tickets. The procedure says what makes a fair sample.

<!-- id: REQ-BASE-001 -->
## The enterprise test tooling MUST be reviewed data in a checked-in file

`nexus-tooling.json`, next to `nexus-allowlist.json`, lists each enterprise
language's test tooling at a pinned version with its ecosystem and coordinates:
Java's JUnit 5, Surefire, jqwik, JaCoCo, PIT, Checkstyle, SpotBugs and the
Maven compiler plugin; TypeScript's vitest, fast-check, @vitest/coverage-v8,
StrykerJS and ESLint; Python's pytest, Hypothesis, coverage, mutmut, ruff and
mypy; Go's rapid, gremlins and staticcheck. It ships in the package so the
audit has a default list, and `--tooling <file>` replaces it.

properties: none — a static data file; one example checks it names each tool at an exact version

implementations:
  - nexus-tooling.json
  - src/nexus/inventory.ts:loadToolingList

verifies:
  - __tests__/nexus-audit.test.ts:reqBase001A1
  - __tests__/nexus-audit.test.ts:reqBase001A2

## Acceptance
<!-- id: REQ-BASE-001.A1 -->
- `nexus-tooling.json` names every tool listed above for its language, each with an ecosystem of `maven`, `npm`, `pypi` or `go` and an exact version (no range, tag or `latest`), and `package.json` ships the file.
<!-- id: REQ-BASE-001.A2 -->
- A tooling file with an unknown ecosystem, a missing version or a version range is refused with an error naming the entry, before any request is sent.

<!-- id: REQ-BASE-002 -->
## The audit MUST list every lockfile package and every tooling item

The inventory is every package entry in `package-lock.json` (lockfile version
2 or 3 `packages`, or version 1 `dependencies`), runtime and dev, named by the
last `node_modules/` segment of its path or its own `name` field when it is an
alias, de-duplicated by name and version. The project's own root entry and
workspace links are not packages. Each entry keeps whether it is dev-only and
whether it is optional. The tooling items follow, tagged with their language.

properties: none — a projection of the lockfile's JSON map into a list; examples cover nested, scoped, aliased, linked and duplicate entries

implementations:
  - src/nexus/inventory.ts:readLockfilePackages
  - src/nexus/inventory.ts:buildInventory

verifies:
  - __tests__/nexus-audit.test.ts:reqBase002A1
  - __tests__/nexus-audit.test.ts:reqBase002A2
  - __tests__/nexus-audit.test.ts:reqBase002A3

## Acceptance
<!-- id: REQ-BASE-002.A1 -->
- A version 3 lockfile with a runtime package, a dev package, a scoped package, a nested `node_modules/a/node_modules/b` copy at another version, an optional platform package and a workspace link lists each package version once, marks dev and optional ones, and leaves out the root and the link.
<!-- id: REQ-BASE-002.A2 -->
- A version 1 lockfile's nested `dependencies` give the same list, and an aliased entry (`"name": "real-pkg"`) is listed under its real name.
<!-- id: REQ-BASE-002.A3 -->
- The audit of this repository lists every entry of its own `package-lock.json` plus every item of `nexus-tooling.json`, and a missing or unparseable lockfile is an error naming the file, not an empty audit.

<!-- id: REQ-BASE-003 -->
## Each item MUST be checked with its format's standard API

- npm: `GET <repo>/<name>` (a scoped name as `@scope%2fname`) for the registry
  metadata, then whether `versions` holds the version.
- Maven: `GET <repo>/<group path>/<artifact>/<version>/<artifact>-<version>.pom`.
- PyPI: `GET <repo>/simple/<normalized name>/`, then whether a file link names
  that version (wheel or source archive).
- Go: `GET <repo>/<escaped module path>/@v/<version>.info`, with upper-case
  letters escaped as `!` plus the lower-case letter.

A 2xx with the version present is `available`. A 404 (or 410 for Go), or a
package whose metadata lacks the version, is `missing` with the reason (the
package is absent, or which versions it does hold). Any other answer — 401,
403, a redirect, 5xx, a time-out, a refused connection — is `unchecked` with
the reason, because nothing is known about the package. One npm metadata
request serves every version of a name.

implementations:
  - src/nexus/check.ts:checkItem
  - src/nexus/check.ts:escapeGoModulePath
  - src/nexus/check.ts:mavenPomPath
  - src/nexus/check.ts:pypiHasVersion

verifies:
  - __tests__/nexus-audit.test.ts:reqBase003A1
  - __tests__/nexus-audit.test.ts:reqBase003A2
  - __tests__/nexus-audit.test.ts:reqBase003A3
  - __tests__/nexus-audit.test.ts:reqBase003A4
  - __tests__/nexus-audit-properties.test.ts:reqBase003P1

## Acceptance
<!-- id: REQ-BASE-003.A1 -->
- Against a stub Nexus, an npm package whose metadata holds the version is `available`, one whose metadata lacks it is `missing` naming the newest version held, and an absent scoped package is `missing`; the stub sees `/@scope%2fname` and one metadata request per name.
<!-- id: REQ-BASE-003.A2 -->
- `org.junit.jupiter:junit-jupiter:5.11.4` is requested as `org/junit/jupiter/junit-jupiter/5.11.4/junit-jupiter-5.11.4.pom`; a 200 is `available` and a 404 is `missing`.
<!-- id: REQ-BASE-003.A3 -->
- `Typing_Extensions` is requested at `simple/typing-extensions/`, a page linking `typing_extensions-4.12.2-py3-none-any.whl` makes 4.12.2 `available` and 4.99.0 `missing`; `github.com/BurntSushi/toml` is requested at `github.com/!burnt!sushi/toml/@v/v1.4.0.info`.
<!-- id: REQ-BASE-003.A4 -->
- A 401, a 503 and a closed port make the item `unchecked` with `auth`, `HTTP 503` or `network` in the reason, not `missing`.

## Properties
<!-- id: REQ-BASE-003.P1 -->
- Escaping a Go module path for the proxy is reversible and leaves no upper-case letter.
  kind: round-trip
  target: src/nexus/check.ts:escapeGoModulePath
  inputs: module paths of 1..60 characters drawn from a-z, A-Z, 0-9, `.`, `-`, `_`, `~` and `/`
  oracle: with e = escapeGoModulePath(p): unescapeGoModulePath(e) == p, and e contains no character in A-Z
  covers: A3

<!-- id: REQ-BASE-004 -->
## Nexus endpoints and credentials MUST follow the connector credential pattern

Settings live in the owner-only `~/.specship/nexus.json` (overridable with
`SPECSHIP_NEXUS_CONFIG`), each field overridable by an environment variable:
`SPECSHIP_NEXUS_BASE_URL`, `_USER`, `_TOKEN`, `_NPM`, `_MAVEN`, `_PYPI`,
`_GO`, `_CA_CERT`, `_INSECURE_TLS`, `_TIMEOUT_MS`. A repository is a path
under the base URL (`repository/npm-group`) or an absolute URL on the base
URL's host. `specship nexus connect` saves the settings with mode `0600`.
Requests go through the shared connector transport (REQ-CONN-001): host lock,
no redirects followed, time limit, custom CA; with a user the token is sent as
HTTP Basic, without one as a Bearer token, and with no token no
`Authorization` header is sent. The token is in none of the output: not the
terminal, not the reports. The G12 read guard covers the file.

properties: none — configuration and transport reuse the Phase 6 code whose host-lock and redaction properties are REQ-CONN-001.P1 and .P2; each Nexus case is an example against the stub

implementations:
  - src/nexus/config.ts:resolveNexusSettings
  - src/nexus/config.ts:saveNexusConfig
  - src/nexus/config.ts:repositoryUrl
  - src/connectors/config.ts:credentialFilePaths
  - src/guard/guardrails.ts:decideRead
  - src/connectors/http.ts:ConnectorHttp

verifies:
  - __tests__/nexus-audit.test.ts:reqBase004A1
  - __tests__/nexus-audit.test.ts:reqBase004A2
  - __tests__/nexus-audit.test.ts:reqBase004A3

## Acceptance
<!-- id: REQ-BASE-004.A1 -->
- `specship nexus connect --base-url <stub> --user ci --token <t> --npm repository/npm-group` writes `nexus.json` with mode `0600`, and `SPECSHIP_NEXUS_NPM` overrides the saved npm repository.
<!-- id: REQ-BASE-004.A2 -->
- The stub receives `Authorization: Basic base64(ci:<t>)` with a user, `Bearer <t>` without one and no header without a token, and the token appears in neither the command's output nor the JSON or Markdown report.
<!-- id: REQ-BASE-004.A3 -->
- A repository URL on another host than the base URL is not requested: its items are `unchecked` naming the host lock; the G12 guard denies reading `~/.specship/nexus.json`.

<!-- id: REQ-BASE-005 -->
## The audit MUST write a JSON and a Markdown report and fail only when asked

Each item in the report carries its ecosystem, name, version, source
(`lockfile` or `tooling`), language for tooling items, its status and, unless
`available`, a reason. An ecosystem with no configured repository makes its
items `unchecked` with the reason `no <ecosystem> repository configured`.
The Markdown report opens with the counts per status and ecosystem, then lists
the `missing` items as onboarding requests, then the `unchecked` ones with
their reasons. `--out <dir>` writes `nexus-audit.json` and `nexus-audit.md`
(default `.specship/reports/`); `--json` prints the JSON. The command exits 0
whatever it finds unless `--fail-on-gaps` is given, which exits 1 when any
item is `missing` or `unchecked`.

properties: none — a render of a fixed report shape; one example per status and per exit path

implementations:
  - src/nexus/audit.ts:runNexusAudit
  - src/nexus/audit.ts:renderNexusAuditMarkdown
  - src/nexus/cli.ts:registerNexusCommand

verifies:
  - __tests__/nexus-audit.test.ts:reqBase005A1
  - __tests__/nexus-audit.test.ts:reqBase005A2
  - __tests__/nexus-audit.test.ts:reqBase005A3
  - __tests__/nexus-audit.test.ts:reqBase005A4

## Acceptance
<!-- id: REQ-BASE-005.A1 -->
- With only an npm repository configured, the Maven, PyPI and Go tooling items are `unchecked` with `no maven repository configured` (and so on), and the npm items carry the stub's answer.
<!-- id: REQ-BASE-005.A2 -->
- `nexus-audit.json` and `nexus-audit.md` are written to `--out`; the Markdown has the counts table, an onboarding section listing each `missing` item as `ecosystem name@version` and an unchecked section with each reason.
<!-- id: REQ-BASE-005.A3 -->
- With a missing item the command exits 0, and with `--fail-on-gaps` it exits 1; with every item available, `--fail-on-gaps` exits 0.
<!-- id: REQ-BASE-005.A4 -->
- With no Nexus configured at all, the command exits 0 and the report says first that Nexus is not configured, that it is optional, and that `specship nexus connect` sets it up; it never claims Nexus holds the items it did not check.

<!-- id: REQ-BASE-006 -->
## The Gemini adapter MUST read token counts from the result stats

The stream-json `result` event's `stats` gives the step's input, output and
total tokens and its cached input, and a per-model breakdown when
`stats.models` is present. Each count is read only when it is a non-negative
finite number; a missing, negative or non-numeric field is left out, never
read as zero, and a malformed `stats` never fails the step. Total falls back
to input plus output when the event gives no total.

implementations:
  - src/workflows/agents/gemini.ts:readGeminiTokenStats
  - src/workflows/agents/gemini.ts:handleGeminiStreamLine

verifies:
  - __tests__/baseline-tokens.test.ts:reqBase006A1
  - __tests__/baseline-tokens.test.ts:reqBase006A2
  - __tests__/baseline-tokens.test.ts:reqBase006A3
  - __tests__/baseline-properties.test.ts:reqBase006P1

## Acceptance
<!-- id: REQ-BASE-006.A1 -->
- The `result` line from `__tests__/fixtures/gemini-eval/without-specship.jsonl` gives input 52100, output 1400, total 53500 and cached 9000, and the duration is still read.
<!-- id: REQ-BASE-006.A2 -->
- `stats.models` in the stream shape and in the `tokens.prompt`/`candidates`/`thoughts` shape each give a per-model entry, with output counting candidates plus thoughts.
<!-- id: REQ-BASE-006.A3 -->
- A `stats` of `null`, a string, or fields of `"12"`, `-5` or `NaN` give no token record (or no such field) and the step still completes.

## Properties
<!-- id: REQ-BASE-006.P1 -->
- Whatever a result event's stats hold, reading them returns no field that is not a non-negative integer, and does not throw.
  kind: total
  target: src/workflows/agents/gemini.ts:readGeminiTokenStats
  inputs: JSON values of depth 0..4 built from null, booleans, numbers in -1e12..1e12 including NaN and Infinity, strings of 0..8 characters, arrays of 0..4 items and objects over the keys input_tokens, output_tokens, total_tokens, cached, input, models, tokens, prompt, candidates, thoughts, total
  oracle: result is undefined, or each of result.input, result.output, result.total, result.cached and every byModel count is undefined or Number.isSafeInteger(n) && n >= 0
  covers: A3

<!-- id: REQ-BASE-007 -->
## Each prompt step's completion event MUST carry its tokens

The prompt runner adds the parsed counts to the step's stats as
`stats.tokens` (`input`, `output`, `total`, `cached`, `byModel`), so the
`step_completed` event of every prompt step and every revise step holds them.
A step whose agent sent no counts has no `tokens` field. The run quality
report (`buildRunReport`, TELEM-DOC) fills its `cost` block from them: one
entry per stage with `input_tokens`, `output_tokens` and `cached_tokens`. An
automatic retry inside one start is counted on the step's settle event as
`retries`.

properties: none — threads parsed fields onto an existing event and report; the parsing has its property in REQ-BASE-006.P1

implementations:
  - src/workflows/runners/prompt.ts:PromptRunner
  - src/workflows/executor.ts:WorkflowExecutor
  - src/telemetry/report.ts:buildRunReport

verifies:
  - __tests__/baseline-tokens.test.ts:reqBase007A1
  - __tests__/baseline-tokens.test.ts:reqBase007A2
  - __tests__/baseline-tokens.test.ts:reqBase007A3

## Acceptance
<!-- id: REQ-BASE-007.A1 -->
- A workflow whose prompt step runs a fake `gemini` printing a stream with token stats stores `stats.tokens` with those counts on the step's `step_completed` event, beside the model and duration.
<!-- id: REQ-BASE-007.A2 -->
- `buildRunReport` on that run has `cost.<step>` with the input, output and cached counts, and the queued quality event drops none of them.
<!-- id: REQ-BASE-007.A3 -->
- A step that failed once with a transient error and then completed carries `retries: 1` on its `step_completed` event.

<!-- id: REQ-BASE-008 -->
## `specship baseline` MUST select runs by id, by date or from a batch

Runs are chosen by run ids (full or a unique prefix) given as arguments, by
`--since <date>` (runs created at or after it, optionally narrowed by
`--workflow <name>`), or by `--batch <file>`, the JSON that `specship workflow
run-batch … --json` prints. The selections combine and a run is counted once.
An unknown run id is an error naming it. A run that has not settled
(`running` or `paused`) is listed as `unsettled` and left out of the numbers.

properties: none — a set union over three lookups; one example per source and one for the overlap

implementations:
  - src/baseline/report.ts:selectBaselineRuns
  - src/baseline/cli.ts:registerBaselineCommand
  - src/bin/specship.ts

verifies:
  - __tests__/baseline-report.test.ts:reqBase008A1
  - __tests__/baseline-report.test.ts:reqBase008A2
  - __tests__/baseline-report.test.ts:reqBase008A3

## Acceptance
<!-- id: REQ-BASE-008.A1 -->
- Two run ids, a `--since` date that matches a third run and a batch file naming the first again select three runs, once each.
<!-- id: REQ-BASE-008.A2 -->
- `run-batch --json` output saved to a file is read as a batch, and its pause notices go to stderr so the saved JSON parses.
<!-- id: REQ-BASE-008.A3 -->
- An unknown run id exits non-zero naming it, and a paused run is listed as `unsettled` and counted in no aggregate.

<!-- id: REQ-BASE-009 -->
## The baseline MUST record pass, fix attempts, tokens, time and model per ticket

For each run: the ticket (the run's `JIRA_KEY` input, else its `SPEC_ID`),
pass or fail with the reason (the run status and the `VERIFY_RESULT` marker of
its `verify` step), fix attempts split into revisions, fix steps and retries,
the model, the run's wall time, and per stage its status, wall time, attempts
and tokens. The stage, model and token figures come from `buildRunReport`;
the baseline adds only the verify marker and the fix-attempt split.

properties: none — a join of the run report with two counts from the same records; examples pin each count

implementations:
  - src/baseline/report.ts:buildTicketBaseline
  - src/telemetry/report.ts:buildRunReport

verifies:
  - __tests__/baseline-report.test.ts:reqBase009A1
  - __tests__/baseline-report.test.ts:reqBase009A2
  - __tests__/baseline-report.test.ts:reqBase009A3

## Acceptance
<!-- id: REQ-BASE-009.A1 -->
- A completed run whose verify step printed `VERIFY_RESULT=ran-and-passed` passes; a completed run with `skipped`, a failed run and a run with no marker each fail with the marker or status as the reason.
<!-- id: REQ-BASE-009.A2 -->
- A run with one revise step, `fix_quality` run, `fix_postcheck` skipped, `implement` started twice and a `retries: 1` event has 4 fix attempts: revisions 1, fix steps 1 and retries 2.
<!-- id: REQ-BASE-009.A3 -->
- The ticket's stages carry the wall time, attempts and tokens from the step events, its total tokens are their sum, its model is `gemini-3.8-flash`, and a run with no token data shows tokens as not recorded rather than 0.

<!-- id: REQ-BASE-010 -->
## The baseline MUST aggregate across tickets and say when it is not the Phase 0 exit

Across the settled tickets: the pass rate, total and mean fix attempts, the
median and p90 of tokens per ticket and per stage, the median wall time per
ticket and the total wall time. A ticket without token data is left out of the
token figures and counted. The JSON and Markdown both state whether the set
meets the Phase 0 exit: ten or more settled tickets, each with token data.
Fewer than ten says so in the heading, so the numbers are not read as the exit.

implementations:
  - src/baseline/report.ts:aggregateBaseline
  - src/baseline/report.ts:percentile
  - src/baseline/report.ts:renderBaselineMarkdown

verifies:
  - __tests__/baseline-report.test.ts:reqBase010A1
  - __tests__/baseline-report.test.ts:reqBase010A2
  - __tests__/baseline-report.test.ts:reqBase010A3
  - __tests__/baseline-properties.test.ts:reqBase010P1

## Acceptance
<!-- id: REQ-BASE-010.A1 -->
- Ten seeded tickets, seven passing, with known token totals give a pass rate of 70%, the nearest-rank median and p90 of their tokens, and per-stage medians for `implement` and `plan`.
<!-- id: REQ-BASE-010.A2 -->
- Three tickets give `phase0Exit.met: false` with the reason `3 of 10 tickets`, and the Markdown heading says it is not the Phase 0 exit; ten tickets, one without tokens, also is not met and names the ticket count without tokens.
<!-- id: REQ-BASE-010.A3 -->
- `--out <dir>` writes `baseline.json` and `baseline.md`, and the Markdown has one row per ticket and the aggregate table.

## Properties
<!-- id: REQ-BASE-010.P1 -->
- The median and p90 of a set of token counts are members of the set and ordered between its minimum and maximum.
  kind: invariant
  target: src/baseline/report.ts:percentile
  inputs: lists of 1..200 integers in 0..1e9
  oracle: xs.includes(m) && xs.includes(p) && min(xs) <= m && m <= p && p <= max(xs), where m = percentile(xs, 50) and p = percentile(xs, 90)
  covers: A1

<!-- id: REQ-BASE-011 -->
## The one-command procedure for the real Phase 0 run MUST be documented

This spec and the README give the procedure the user runs on a machine that
reaches Nexus and has Gemini CLI:

1. Configure Nexus once:
   `specship nexus connect --base-url https://nexus.example.com --user <id> --token <token> --npm repository/npm-group --maven repository/maven-public --pypi repository/pypi-group --go repository/go-proxy`
2. Pick ten representative requirements across Java, TypeScript, Python and Go
   (with a `JIRA_KEY` each where there is one) and run them as one batch on the
   real model:
   `specship workflow run-batch spec-implement --specs REQ-A,…,REQ-J --agent gemini --json > .specship/reports/phase0-batch.json`
   (the bundled default model is `gemini-3.8-flash`; approve each run's plan
   gate as it pauses).
3. Build the baseline:
   `specship baseline --batch .specship/reports/phase0-batch.json --out .specship/reports`
4. Audit Nexus:
   `specship nexus audit --out .specship/reports --fail-on-gaps`

`baseline.md` is the Phase 0 table; `nexus-audit.md`'s onboarding section is
the list of packages Nexus cannot serve.

properties: none — documentation and one argument check; examples check the README carries the four commands and the empty selection is refused

implementations:
  - README.md

verifies:
  - __tests__/baseline-report.test.ts:reqBase011A1
  - __tests__/baseline-report.test.ts:reqBase011A2

## Acceptance
<!-- id: REQ-BASE-011.A1 -->
- The README and this spec both carry the `nexus connect`, `run-batch spec-implement … --agent gemini --json`, `baseline --batch` and `nexus audit` commands, and the CLI accepts each flag they use.
<!-- id: REQ-BASE-011.A2 -->
- `specship baseline` with no run ids, no `--since` and no `--batch` refuses, naming the three ways to choose runs, and writes no report.

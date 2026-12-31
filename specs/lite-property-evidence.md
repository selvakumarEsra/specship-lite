---
id: PEVID-DOC
title: SpecShip-lite — Phase 4 property evidence in two tiers
owner: specship-lite
priority: high
version: 1
---

<!-- id: PEVID-DOC -->
# SpecShip-lite — Phase 4 property evidence in two tiers

Phase 3 made every requirement declare properties. This phase runs them and
decides whether a passing property means anything. A property test that passes
is not yet evidence: its generator may discard nearly every input, it may never
reach the code it names, its oracle may not notice the code breaking, or it may
have passed before the code existed. Four measurements answer those questions
— reach, bite, generator health and fail-first — and each property ends with
one of four results: `held`, `falsified`, `vacuous` or `unrun`. Only `held`
counts as evidence.

Testing runs in two tiers. The lite tier runs inside the developer's build run:
every declared property of the requirement, few tries, reach measured, no
mutation, two minutes. The full tier is `specship check --full --since <base>`,
run by the CI pipeline on a push: every property in the repo, many tries, and
mutation of the property targets in the changed code.

SpecShip runs the property, coverage and mutation tools the stack already uses
and reads their standard outputs. It never ships a property library, a
coverage tool or a mutation tool of its own.

| Stack | Property tests | Coverage | Mutation |
| --- | --- | --- | --- |
| Java | jqwik | JaCoCo XML | PIT `mutations.xml` |
| TypeScript and React | fast-check | V8 or Istanbul `coverage-final.json` | StrykerJS mutation-testing-elements JSON |
| Python | Hypothesis | coverage.py XML (Cobertura) | mutmut, converted to mutation-testing-elements JSON |
| Go | rapid | `go test -coverprofile` | gremlins JSON |

Source: *SpecShip assessment and enterprise edition design*, "Test stage"
through "Mutation and properties together", the Budgets table, and "Build plan
→ Phase 4".

Exit for the phase: a deliberately vacuous property is reported `vacuous`; a
planted bug is reported `falsified` with a seed; the lite tier finishes inside
its time limit.

Notes on the reading of the design (each `[needs review]`):

- A property is tied to its test by name: a test whose title or name contains
  the property id (`REQ-PAY-014.P1`) or the test name the evidence plan
  suggested for it (`reqPay014P1`, `test_req_pay_014_p1`, `TestReqPay014P1`).
  The design says "the property's own test class"; a name is what every one of
  the four report formats carries. `[needs review]`
- Reach is branch coverage of the target's line range. Where the coverage tool
  records no branch in that range (a straight-line function, or Go, whose
  cover tool counts blocks), statement coverage stands in. `[needs review]`
- A declared boundary is each end of a numeric range in the property's
  `inputs` (`amount 0.01..1e9` declares `0.01` and `1e9`), and it was produced
  when that exact number appears among the generated values. Only fast-check
  reports every generated value; for the other three libraries boundary
  production is not measured. `[needs review]`
- A measure the tier runs but could not compute (no coverage report, no
  mutation report) leaves the lite result alone with a note, but in the full
  tier it makes the property `unrun`: the full tier decides `verified`, and an
  unmeasured property must never be shown as a pass. `[needs review]`
- A mutant counts as killed by a property when the report names that
  property's test among its killers. A report that names no killer for a
  killed mutant is read as a run of the property's test alone, which is how
  the design says bite is measured. `[needs review]`
- Fail-first evidence is recorded by `specship evidence --fail-first` at the
  tests-first stage and kept with a hash of each property's test file. Editing
  the test discards the record, so a strengthened test is judged afresh.
  `[needs review]`
- A falsified property's shrunk input is pinned to
  `specs/ledgers/<REQ-ID>.pins.yaml` beside the ledger, with the snippet that
  replays it in the property's framework. SpecShip cannot write the example
  test itself: the property body lives in the user's test. `[needs review]`

**Non-goals:**

- Stateful properties with command sequences, and contract fuzz with
  Schemathesis. Both are listed in the design's test-stage table; neither is in
  the Phase 4 build line.
- The SonarQube lane. That is the Phase 6 connector.
- Opening a Jira bug for a nightly falsification and marking the link
  `broken`, and turning survivor patterns into catalog hints. Both need the
  run history the telemetry phase stores.
- Promoting a link to `verified` from a held property. The full tier reports
  which properties may count; the link states are unchanged.
- Marking a mutant equivalent. Survivors are listed; the equivalence mark and
  its count come with the review surface.

<!-- id: REQ-PEVID-001 -->
## Each property library's output MUST be read into one run record

A run record names the property it belongs to and holds the tries, the
discards, the seed, whether it failed, the shrunk counterexample, the shrink
count and, for fast-check, the declared boundaries that were produced.

properties: none — the input is a third-party tool's output format; each reader is proved by an example report in that tool's real format, not by generated input

implementations:
  - src/properties/evidence/runs.ts:readFastCheckLog
  - src/properties/evidence/runs.ts:jqwikRunsFromJunit
  - src/properties/evidence/runs.ts:hypothesisRunsFromJunit
  - src/properties/evidence/runs.ts:rapidRunsFromGoJson
  - src/properties/evidence/runs.ts:testMatchesProperty
  - src/properties/evidence/fast-check-setup.ts:fastCheckSetupSource

verifies:
  - __tests__/property-evidence-readers.test.ts:reqPevid001A1
  - __tests__/property-evidence-readers.test.ts:reqPevid001A2
  - __tests__/property-evidence-readers.test.ts:reqPevid001A3
  - __tests__/property-evidence-readers.test.ts:reqPevid001A4
  - __tests__/property-evidence-readers.test.ts:reqPevid001A5

## Acceptance
<!-- id: REQ-PEVID-001.A1 -->
- fast-check runs are recorded by a setup file SpecShip generates, which sets the tries and the seed for every `fc.assert` through `fc.configureGlobal` and appends one record per run; the record holds `numRuns` as tries, `numSkips` as discards, the seed, the counterexample path, the shrunk counterexample and the shrink count, and a failed run still fails its test with fast-check's own message.
<!-- id: REQ-PEVID-001.A2 -->
- A jqwik case in Surefire JUnit XML yields tries and checks from its report block (`tries = 1000 | checks = 980`, so 20 discards) and the seed; a failed case yields the seed and the `Shrunk Sample` values as the counterexample.
<!-- id: REQ-PEVID-001.A3 -->
- A Hypothesis case yields its `Falsifying example:` call as the counterexample and the `@seed(...)` or `--hypothesis-seed=` value as the seed; with the `--hypothesis-show-statistics` output, a passing case yields its passing examples as tries and its invalid examples as discards.
<!-- id: REQ-PEVID-001.A4 -->
- A rapid test in `go test -json` output yields its tries from `[rapid] OK, passed N tests`, and on failure the tries from `failed after N tests`, the `-rapid.seed=` value and the drawn values as the counterexample.
<!-- id: REQ-PEVID-001.A5 -->
- A test is tied to a property when its title or name contains the property id or the planned test name for the property's framework, ignoring case; a test naming `REQ-PAY-014.P1` is never tied to `REQ-PAY-014.P10`.

<!-- id: REQ-PEVID-002 -->
## Reach MUST be the coverage of the target from the property's test alone

Coverage is read from the report the stack's coverage tool wrote for a run of
the property's test alone, and scoped to the target's line range from the
index.

implementations:
  - src/properties/evidence/coverage.ts:parseIstanbulCoverage
  - src/properties/evidence/coverage.ts:parseJacocoXml
  - src/properties/evidence/coverage.ts:parseCoberturaXml
  - src/properties/evidence/coverage.ts:parseGoCoverprofile
  - src/properties/evidence/coverage.ts:computeReach

verifies:
  - __tests__/property-evidence-scoring.test.ts:reqPevid002A1
  - __tests__/property-evidence-scoring.test.ts:reqPevid002A2
  - __tests__/property-evidence-scoring.test.ts:reqPevid002A3
  - __tests__/property-evidence-scoring.test.ts:reqPevid002P1

## Acceptance
<!-- id: REQ-PEVID-002.A1 -->
- An Istanbul or V8 `coverage-final.json`, a JaCoCo XML, a coverage.py Cobertura XML and a Go coverprofile are each read into the covered and missed branch arms and statements per project-relative file.
<!-- id: REQ-PEVID-002.A2 -->
- Reach is the share of branch arms inside the target's line range that ran; with no branch arm in the range it is the share of statements that ran; a target whose own function never ran, or with neither in the report, has reach 0, never 100%.
<!-- id: REQ-PEVID-002.A3 -->
- Points outside the target's line range, or in another file, do not count toward its reach.

## Properties
<!-- id: REQ-PEVID-002.P1 -->
- Reach is a share between 0 and 1, and marking one more point inside the target as run never lowers it.
  kind: monotonic
  target: src/properties/evidence/coverage.ts:computeReach
  inputs: 0..40 coverage points; lines 1..200; kind branch or statement; covered true or false; target range start 1..200 with length 0..100
  oracle: 0 <= reach(points) <= 1 and reach(points with one uncovered in-range point set covered) >= reach(points)
  covers: A2, A3

<!-- id: REQ-PEVID-003 -->
## Bite MUST be the share of the target's mutants that the property's test kills

Mutants are read from the stack's mutation report and scoped to the target's
line range. A mutant the tool never reached before its time limit is `partial`
and left to the nightly run.

implementations:
  - src/properties/evidence/mutants.ts:parseStrykerReport
  - src/properties/evidence/mutants.ts:parsePitXml
  - src/properties/evidence/mutants.ts:parseGremlinsReport
  - src/properties/evidence/mutants.ts:computeBite

verifies:
  - __tests__/property-evidence-scoring.test.ts:reqPevid003A1
  - __tests__/property-evidence-scoring.test.ts:reqPevid003A2
  - __tests__/property-evidence-scoring.test.ts:reqPevid003A3
  - __tests__/property-evidence-scoring.test.ts:reqPevid003A4
  - __tests__/property-evidence-scoring.test.ts:reqPevid003P1

## Acceptance
<!-- id: REQ-PEVID-003.A1 -->
- A Stryker mutation-testing-elements JSON, a PIT `mutations.xml` and a gremlins JSON report are each read into mutants with file, line, mutator, replacement where the tool gives one, status and the names of the tests that killed it.
<!-- id: REQ-PEVID-003.A2 -->
- Bite is the share of the target's reached mutants that a test tied to the property killed; a mutant killed only by another test counts as survived for this property.
<!-- id: REQ-PEVID-003.A3 -->
- A mutant the tool never started (Stryker `Pending`, PIT `NOT_STARTED`) is counted as `partial` and is left out of bite; a compile error or a non-viable mutant is left out of both.
<!-- id: REQ-PEVID-003.A4 -->
- Each surviving mutant is listed with its file, line, mutator and the change made, so the agent can strengthen the oracle, add a property or pin an example test.

## Properties
<!-- id: REQ-PEVID-003.P1 -->
- Bite is absent or a share between 0 and 1, and a property's killed and survived mutants plus its partial ones always add up to the target's countable mutants.
  kind: conservation
  target: src/properties/evidence/mutants.ts:computeBite
  inputs: mutants 0..40 entries; lines 1..200; status one of `Killed`, `Survived`, `NoCoverage`, `Timeout`, `Pending`, `CompileError`; killing tests 0..3 named from a set of 4; target range start 1..200 with length 0..100
  oracle: killed + survived + partial == count(mutants in range whose status is not CompileError) and (bite is null or 0 <= bite <= 1)
  covers: A2, A3

<!-- id: REQ-PEVID-004 -->
## Each property MUST end with exactly one of held, falsified, vacuous or unrun

Thresholds follow the design's Budgets table: reach at least 80% of the
target's branches, discards at most 20% of generated inputs, bite at least 70%
of the target's mutants in the full tier.

implementations:
  - src/properties/evidence/decide.ts:decideResult
  - src/properties/evidence/budgets.ts:TIER_BUDGETS

verifies:
  - __tests__/property-evidence-scoring.test.ts:reqPevid004A1
  - __tests__/property-evidence-scoring.test.ts:reqPevid004A2
  - __tests__/property-evidence-scoring.test.ts:reqPevid004A3
  - __tests__/property-evidence-scoring.test.ts:reqPevid004A4
  - __tests__/property-evidence-scoring.test.ts:reqPevid004A5
  - __tests__/property-evidence-scoring.test.ts:reqPevid004P1

## Acceptance
<!-- id: REQ-PEVID-004.A1 -->
- A run that found a counterexample is `falsified` and carries the seed and the shrunk input, whatever the other measures say.
<!-- id: REQ-PEVID-004.A2 -->
- A passing property is `vacuous`, naming each reason, when its reach is below 80%, its discards exceed 20% of generated inputs, a declared boundary was not produced, its bite in the full tier is below 70%, or it passed before the code existed.
<!-- id: REQ-PEVID-004.A3 -->
- A property with no run record and no tied test case, one whose test failed without a counterexample, one the time limit stopped, or one whose stack has no runner is `unrun` with the reason, and it is never counted as a pass.
<!-- id: REQ-PEVID-004.A4 -->
- A property that passed with every measure the tier runs at or above its threshold is `held`; in the lite tier a measure that could not be computed is noted, and in the full tier it makes the property `unrun`.
<!-- id: REQ-PEVID-004.A5 -->
- The lite tier runs 100 tries with a seed fixed per commit; the full tier runs 1,000 tries with a seed fixed per commit; the nightly full tier runs 10,000 tries with a random seed that is recorded.

## Properties
<!-- id: REQ-PEVID-004.P1 -->
- Whatever the measures, a property is held only when it found no counterexample and every measure that was taken is at or above its threshold, and it is falsified whenever it found one.
  kind: invariant
  target: src/properties/evidence/decide.ts:decideResult
  inputs: run absent, passed or failed; tries 0..10000; discards 0..10000; reach absent or 0..1; bite absent or 0..1; boundaries missing 0..2; passed-first absent, true or false; tier in [lite, full, nightly]
  oracle: (result == held) implies (a run is present and passed with no counterexample and reach >= 0.8 when present and discards / (tries + discards) <= 0.2 and bite >= 0.7 when present in a full tier and no missing boundary and passed-first is not true) and (run failed with a counterexample) implies (result == falsified)
  covers: A1, A2, A3, A4
  tags: business

<!-- id: REQ-PEVID-005 -->
## `specship evidence` MUST run the lite tier for a requirement's properties

`specship evidence <REQ-ID...>` runs each declared property's test alone with
the lite budget, measures reach, scores generator health and fail-first, and
prints one line per property with its result and the
`PROPERTY_EVIDENCE_RESULT=` marker the build run routes on. The record is kept
under `.specship/property-evidence/`. The `spec-implement` workflow runs it
after the test lane.

properties: none — the lane drives external tools; what it decides comes from the scored functions of REQ-PEVID-002 to REQ-PEVID-004, which carry the properties

implementations:
  - src/properties/evidence/tier.ts:runPropertyEvidence
  - src/properties/evidence/node-lane.ts:runNodePropertyLane
  - src/properties/evidence/stack-lanes.ts:runStackPropertyLane
  - src/properties/evidence/format.ts:formatEvidence
  - src/workflows/defaults/spec-implement.yaml

verifies:
  - __tests__/property-evidence-tier.test.ts:reqPevid005A1
  - __tests__/property-evidence-tier.test.ts:reqPevid005A2
  - __tests__/property-evidence-tier.test.ts:reqPevid005A3
  - __tests__/property-evidence-tier.test.ts:reqPevid005A4
  - __tests__/property-evidence-tier.test.ts:reqPevid005A5

## Acceptance
<!-- id: REQ-PEVID-005.A1 -->
- Each property's test runs alone (one run per property, filtered to its test), so its reach and its run record are its own.
<!-- id: REQ-PEVID-005.A2 -->
- When the two-minute limit is reached, the properties not yet run are `unrun` with the reason `time limit`, and the elapsed time is reported.
<!-- id: REQ-PEVID-005.A3 -->
- The marker is `PROPERTY_EVIDENCE_RESULT=held` only when every property held, `none` when the requirement declares no property, and otherwise the worst result in the order falsified, unrun, vacuous; the command exits non-zero for any result but `held` and `none`.
<!-- id: REQ-PEVID-005.A4 -->
- For Java, Python and Go the lane runs the stack's tool with the lite budget (jqwik `-Djqwik.tries.default`, Hypothesis with a generated settings profile, rapid `-rapid.checks`) and coverage on, and reads the reports it wrote; a tool that is not installed makes the property `unrun`.
<!-- id: REQ-PEVID-005.A5 -->
- The bundled `spec-implement` workflow has a `property_evidence` step after `verify` that calls `specship evidence` for the run's requirement.

<!-- id: REQ-PEVID-006 -->
## A property that passes before the code exists MUST be vacuous

properties: none — the check compares one recorded outcome and one file hash; there is no input domain to generate over

implementations:
  - src/properties/evidence/fail-first.ts:recordFailFirst
  - src/properties/evidence/fail-first.ts:failFirstFor

verifies:
  - __tests__/property-evidence-tier.test.ts:reqPevid006A1
  - __tests__/property-evidence-tier.test.ts:reqPevid006A2

## Acceptance
<!-- id: REQ-PEVID-006.A1 -->
- `specship evidence <REQ> --fail-first` records, per property, whether it passed and a hash of its test file; a later run treats a property recorded as passing as `vacuous` with the reason `passed before the code existed`, and a property recorded as failing or unrun as having failed first.
<!-- id: REQ-PEVID-006.A2 -->
- A record whose test file has changed since is ignored, and the property is judged without it.

<!-- id: REQ-PEVID-007 -->
## `specship check --full --since <base>` MUST run the full tier

The CI pipeline runs one command. It runs the enforcement gate as before, then
every property in the repo with the full budget, and mutation for the targets
in files changed since `<base>`.

properties: none — the command wires the tier together; its decisions are the scored functions of REQ-PEVID-002 to REQ-PEVID-004, which carry the properties

implementations:
  - src/properties/evidence/tier.ts:runPropertyEvidence
  - src/properties/evidence/mutation-lane.ts:loadMutants
  - src/properties/evidence/cli.ts:runEvidenceTier

verifies:
  - __tests__/property-evidence-tier.test.ts:reqPevid007A1
  - __tests__/property-evidence-tier.test.ts:reqPevid007A2
  - __tests__/property-evidence-tier.test.ts:reqPevid007A3
  - __tests__/property-evidence-tier.test.ts:reqPevid007A4

## Acceptance
<!-- id: REQ-PEVID-007.A1 -->
- The full tier runs every property of every spec in the repo with 1,000 tries; `--nightly` runs 10,000 tries with a random seed, which the record keeps.
<!-- id: REQ-PEVID-007.A2 -->
- Bite is measured for properties whose target file changed since `<base>` (the whole repo with `--nightly`), from the stack's mutation report — the mutation lane's output, run with a 10-minute limit unless `--mutation-report` names one already written; a property outside that scope has no bite threshold.
<!-- id: REQ-PEVID-007.A3 -->
- When the mutation report cannot be produced or read, each property in scope is `unrun` with the reason, never `held`.
<!-- id: REQ-PEVID-007.A4 -->
- `check --full` exits non-zero when the gate fails or any property is not `held`, and its JSON output carries each property's result, measures, reasons and surviving mutants.

<!-- id: REQ-PEVID-008 -->
## A counterexample MUST be pinned and survivors handed back

properties: none — writing a pin and printing survivors are formatting of one record; each is proved by an example

implementations:
  - src/properties/evidence/pins.ts:pinCounterexample
  - src/properties/evidence/pins.ts:pinSnippet
  - src/properties/evidence/format.ts:survivorWork

verifies:
  - __tests__/property-evidence-tier.test.ts:reqPevid008A1
  - __tests__/property-evidence-tier.test.ts:reqPevid008A2
  - __tests__/property-evidence-tier.test.ts:reqPevid008A3

## Acceptance
<!-- id: REQ-PEVID-008.A1 -->
- A falsified property adds an entry to `specs/ledgers/<REQ-ID>.pins.yaml` with the property id, framework, seed, replay path, shrunk counterexample, commit and a snippet that replays it: fast-check `examples` plus `seed` and `path`, a jqwik `@Property(seed = ...)`, a Hypothesis `@example(...)`, a rapid `-rapid.seed=` command.
<!-- id: REQ-PEVID-008.A2 -->
- Pinning the same counterexample twice keeps one entry, and entries already in the file are never dropped.
<!-- id: REQ-PEVID-008.A3 -->
- The output for a property with surviving mutants carries a `SURVIVING_MUTANTS` block listing each one and telling the agent to strengthen the oracle, add a property or pin an example test.

<!-- id: REQ-PEVID-009 -->
## Real fast-check properties MUST reach each result end to end

This is the phase exit, run on a real TypeScript project with real fast-check
properties under vitest and V8 coverage, indexed by SpecShip.

properties: none — this requirement is the end-to-end exit; it runs other requirements' properties rather than declaring its own

verifies:
  - __tests__/property-evidence-e2e.test.ts:reqPevid009A1
  - __tests__/property-evidence-e2e.test.ts:reqPevid009A2
  - __tests__/property-evidence-e2e.test.ts:reqPevid009A3
  - __tests__/property-evidence-e2e.test.ts:reqPevid009A4

## Acceptance
<!-- id: REQ-PEVID-009.A1 -->
- A property whose generator is filtered so that most inputs are discarded, and a property whose target its test never calls, are each reported `vacuous` with the reason.
<!-- id: REQ-PEVID-009.A2 -->
- A property over a function with a planted bug is reported `falsified` with its seed and shrunk counterexample, and the counterexample is pinned.
<!-- id: REQ-PEVID-009.A3 -->
- A sound property over correct code is reported `held` with its reach, and the lite tier over all of them finishes inside two minutes.
<!-- id: REQ-PEVID-009.A4 -->
- In the full tier, with a Stryker report in which the held property's test killed too few of its target's mutants, that property is `vacuous` for bite and its survivors are listed.

---
id: STACK-RUN-DOC
title: SpecShip-lite — Phase 2 stack runners
owner: specship-lite
priority: high
version: 1
properties: none — written before the property contract (PROP-DOC); properties are added when a requirement is next changed
---

<!-- id: STACK-RUN-DOC -->
# SpecShip-lite — Phase 2 stack runners

SpecShip promotes a `tests` link to `verified` only from an ingested test
report, and today it reads only the vitest JSON report. The enterprise stack is
Java (Maven on JDK 21), TypeScript and React, Python and Go. This phase adds one
runner per stack and teaches the ingest the other two report formats the design
names: JUnit XML (Surefire, pytest) and `go test -json`.

Source: *SpecShip assessment and enterprise edition design*, "Test stage →
Tools by language" and "Build plan → Phase 2".

Exit for the phase: one requirement in each language reaches `verified` from
its own test report with no manual step.

**Non-goals:**

- Property evidence (reach, bite, generator health, fail-first). That is Phase 4.
  The runners declare where coverage and mutation reports land, but nothing
  scores them yet.
- Running mutation testing locally. The design keeps it off developer machines,
  so the runner names the command and the full tier runs it.
- Gradle, Cargo and other stacks. A stack outside the four is reported as
  having no runner and its tests are not run.

<!-- id: REQ-STACK-001 -->
## Each enterprise stack MUST have a runner that declares its lanes

A runner names its stack and decides from files in the project root whether the
project is that stack. It declares the command for each lane (lint, test,
coverage, mutation) and the format and location of the test report its test
command writes. Detection reads files only and never runs a tool.

implementations:
  - src/stacks/registry.ts:detectStack
  - src/stacks/runners.ts

verifies:
  - __tests__/stack-runners.test.ts:reqStack001A1
  - __tests__/stack-runners.test.ts:reqStack001A2
  - __tests__/stack-runners.test.ts:reqStack001A3
  - __tests__/stack-runners.test.ts:reqStack001A4

## Acceptance
<!-- id: REQ-STACK-001.A1 -->
- A project with `pom.xml` is detected as `maven`, with `go.mod` as `go`, with `pyproject.toml`, `setup.cfg` or `requirements.txt` plus a test directory as `python`, and with `package.json` naming vitest or jest as `node`.
<!-- id: REQ-STACK-001.A2 -->
- Each runner's test lane writes JUnit XML (`maven`, `python`), `go test -json` output (`go`) or vitest/jest JSON (`node`), and names where.
<!-- id: REQ-STACK-001.A3 -->
- The mutation lane of every runner is marked full-tier only, and the Maven runner names PIT, JaCoCo and Surefire as its mutation, coverage and test tools.
<!-- id: REQ-STACK-001.A4 -->
- A project matching none of the four is reported as `none` and no tool is run for it. When more than one matches, the one at the root with the higher precedence wins (maven, go, python, node), and the others are listed.

<!-- id: REQ-STACK-002 -->
## The ingest MUST read JUnit XML reports

`specship verify --report` accepts a JUnit XML file, or a directory of them such
as `target/surefire-reports/`. A test case is tied to a test file through its
`file` attribute, or failing that its `classname`. A JUnit report carries no file
path for Java, so the class name is resolved to a test source in the project.

implementations:
  - src/verify/junit-xml.ts:parseJunitXmlReport
  - src/verify/report-ingest.ts:ingestTestReport

verifies:
  - __tests__/stack-report-formats.test.ts:reqStack002A1
  - __tests__/stack-report-formats.test.ts:reqStack002A2
  - __tests__/stack-report-formats.test.ts:reqStack002A3
  - __tests__/stack-report-formats.test.ts:reqStack002A4

## Acceptance
<!-- id: REQ-STACK-002.A1 -->
- A case with a `<failure>` or `<error>` child is failed, one with `<skipped>` is skipped, and any other case is passed.
<!-- id: REQ-STACK-002.A2 -->
- A Surefire case with `classname="com.acme.BillingTest"` matches a link to `src/test/java/com/acme/BillingTest.java`. A pytest case with `classname="tests.test_billing"` or `file="tests/test_billing.py"` matches a link to `tests/test_billing.py`.
<!-- id: REQ-STACK-002.A3 -->
- Given a directory, every `*.xml` report in it is read, and a file that is not a JUnit report is a parse error naming that file. Nothing is written to the store before every file parses.
<!-- id: REQ-STACK-002.A4 -->
- XML entities in names and failure messages are decoded, and a CDATA failure body is kept as the failure message.

<!-- id: REQ-STACK-003 -->
## The ingest MUST read `go test -json` output

Each `pass`, `fail` or `skip` event for a named test is one case. Go reports a
package, not a file, so a case is tied to the `_test.go` file in that package
that declares the test function.

implementations:
  - src/verify/go-test-json.ts:parseGoTestJsonReport

verifies:
  - __tests__/stack-report-formats.test.ts:reqStack003A1
  - __tests__/stack-report-formats.test.ts:reqStack003A2

## Acceptance
<!-- id: REQ-STACK-003.A1 -->
- `TestCharge` in package `example.com/shop/billing` matches a link to `billing/charge_test.go` when that file declares `func TestCharge(`. A subtest `TestCharge/zero` counts toward its parent's file.
<!-- id: REQ-STACK-003.A2 -->
- A stream whose lines are not JSON test events, or one with no test events at all, is a parse error, never an empty pass.

<!-- id: REQ-STACK-004 -->
## The report format MUST be detected from the content

Callers pass a report and never name its format. The verification record shows
the format it was read as.

implementations:
  - src/verify/report-ingest.ts:parseTestReport

verifies:
  - __tests__/stack-report-formats.test.ts:reqStack004A1
  - __tests__/stack-report-formats.test.ts:reqStack004A2

## Acceptance
<!-- id: REQ-STACK-004.A1 -->
- A vitest JSON report, a JUnit XML report and a `go test -json` stream are each read correctly with no format flag, and the existing vitest behaviour is unchanged.
<!-- id: REQ-STACK-004.A2 -->
- The link's verification record names its source as `vitest-json`, `junit-xml` or `go-test-json`.

<!-- id: REQ-STACK-005 -->
## `specship stack` MUST run the detected stack's test lane and leave its report

`specship stack detect` prints the detected stack and its lanes.
`specship stack test` runs the test lane, leaves the report in the run's
artifacts directory, and prints the same `VERIFY_RESULT` and `VERIFY_REPORT`
markers the workflow's verify step routes on. The bundled `spec-implement`
workflow uses it for every stack, so a Maven, Python or Go project gets a
report that `specship verify` can read.

implementations:
  - src/stacks/run.ts:runStackTests
  - src/workflows/defaults/spec-implement.yaml

verifies:
  - __tests__/stack-runners.test.ts:reqStack005A1
  - __tests__/stack-runners.test.ts:reqStack005A2
  - __tests__/stack-runners.test.ts:reqStack005A3
  - __tests__/stack-runners.test.ts:reqStack005A4

## Acceptance
<!-- id: REQ-STACK-005.A1 -->
- A passing run prints `VERIFY_RESULT=ran-and-passed` and `VERIFY_REPORT=<path>`, a failing run prints `ran-and-failed` and exits non-zero, and a project with no runner prints `skipped`.
<!-- id: REQ-STACK-005.A2 -->
- When the test tool is not installed, the result is `env-failed`, never a pass or a test failure.
<!-- id: REQ-STACK-005.A4 -->
- A run whose report holds zero test cases and zero test files (vitest's "No test files found"; a test file that fails to import still counts as a failing suite), a Surefire directory with no `testcase`, a `go test -json` stream with no test) is `skipped` with the reason `the test run found no tests` and exits non-zero, never `ran-and-failed`; a report with zero tests but a failure marker (a `go test -json` package `fail` with no test, a JUnit `<error>`, a runtime-error suite) is still decided by the exit code; so the build's fail-first gate cannot read "no tests yet" as "the new tests fail" (seen in the 2026-12-28 local pilot).
<!-- id: REQ-STACK-005.A3 -->
- The `spec-implement` verify step calls `specship stack test` and no longer carries its own per-stack branches.

<!-- id: REQ-STACK-006 -->
## A requirement in each language MUST reach `verified` from its own report

This is the phase exit. For a sample project in each stack, run its real test
tool, ingest the report it wrote, and the requirement's `tests` link becomes
`verified` with no manual step. A failing test turns the link `broken`.

verifies:
  - __tests__/stack-e2e.test.ts:reqStack006A1
  - __tests__/stack-e2e.test.ts:reqStack006A2

## Acceptance
<!-- id: REQ-STACK-006.A1 -->
- For Java (Maven), TypeScript (vitest), Python (pytest) and Go, a `verifies:` link to a passing test becomes `verified` after `stack test` and `verify --report`. Where a toolchain is missing on the machine, that language's case is skipped and says why.
<!-- id: REQ-STACK-006.A2 -->
- With the test changed to fail, the same flow turns the link `broken` and keeps the failure message.

---
id: TVIZ-DOC
title: Review remediation Wave 4 — testing depth & dashboard traceability
owner: specship-core
priority: medium
version: 1
jira_issue_REQ-TVIZ-001: SSHIP-285
jira_fingerprint_REQ-TVIZ-001: f18933f83206853e
jira_issue_REQ-TVIZ-002: SSHIP-290
jira_fingerprint_REQ-TVIZ-002: de784154d8354ad8
jira_issue_REQ-TVIZ-003: SSHIP-293
jira_fingerprint_REQ-TVIZ-003: 25739681df27d89f
jira_issue_REQ-TVIZ-004: SSHIP-297
jira_fingerprint_REQ-TVIZ-004: 8d4d0526b03120c9
jira_issue_REQ-TVIZ-005: SSHIP-301
jira_fingerprint_REQ-TVIZ-005: b6f4819a31d3b022
jira_issue_REQ-TVIZ-006: SSHIP-304
jira_fingerprint_REQ-TVIZ-006: c99ad85bd182caa0
jira_issue_REQ-TVIZ-007: SSHIP-308
jira_fingerprint_REQ-TVIZ-007: ff295b65c91fca10
jira_issue_REQ-TVIZ-008: SSHIP-312
jira_fingerprint_REQ-TVIZ-008: 8dee7f9da05fb688
jira_issue_REQ-TVIZ-009: SSHIP-316
jira_fingerprint_REQ-TVIZ-009: f4f0947bae31241a
jira_issue_REQ-TVIZ-010: SSHIP-320
jira_fingerprint_REQ-TVIZ-010: 7cb0d224ea4067ce
properties: none — written before the property contract (PROP-DOC); properties are added when a requirement is next changed
---

<!-- id: TVIZ-DOC -->
# Review remediation Wave 4 — testing depth & dashboard traceability

Property-based and contract testing for the engine; the dashboard build-out
that makes spec↔code↔test traceability visible. Depends on VSTATE-DOC for the
coverage rollup and durable test links.

Non-goals: live test-run status per criterion (needs its own spec and a
runner decision — deliberately deferred), new visual design language.

<!-- id: REQ-TVIZ-001 -->
## Core parsers and traversal MUST have property-based tests

The repo has zero property-based tests. Add `fast-check` suites for the pure
functions with the richest input spaces.

implementations:
  - __tests__/property/query-parser.property.test.ts:adversarialQuery
  - __tests__/property/spec-extractor.property.test.ts:specDocument
  - __tests__/property/graph-traversal.property.test.ts:graphSpec

## Acceptance
<!-- id: REQ-TVIZ-001.A1 -->
- FTS query parser: for arbitrary strings, `parseQuery` never throws; `boundedEditDistance` is symmetric, satisfies the triangle inequality on sampled triples, and never exceeds its bound.
<!-- id: REQ-TVIZ-001.A2 -->
- Markdown spec extractor: for generated spec documents (random headings/ids/bullets), extraction never throws and every emitted spec's ID appears in the source.
<!-- id: REQ-TVIZ-001.A3 -->
- Graph traversal: on random graphs (including cycles), BFS/DFS agree on the reachable node set at equal depth, `maxDepth` is respected, and impact radius terminates.
<!-- id: REQ-TVIZ-001.A4 -->
- The property suites run in the normal `npm test` run within a bounded time (fixed run counts, seeded).

<!-- id: REQ-TVIZ-002 -->
## The JIRA client MUST be covered by contract tests against a local HTTP stub

36 test files stub `globalThis.fetch`; nothing exercises real transport.

implementations:
  - __tests__/jira/fixtures/jira-stub-server.ts:startJiraStub
  - __tests__/jira/jira-contract.test.ts:expectTypedAndCredentialFree

## Acceptance
<!-- id: REQ-TVIZ-002.A1 -->
- A shared fixture starts a local HTTP server speaking JIRA response shapes; client tests for auth, issue read, publish, and reconcile run against it over real HTTP.
<!-- id: REQ-TVIZ-002.A2 -->
- Negative transport cases are covered: 401, 429 (with retry semantics if implemented), 5xx, and a non-JSON (HTML) error body — each surfacing a typed error, not a crash.

<!-- id: REQ-TVIZ-003 -->
## The link lifecycle MUST have an end-to-end test

implementations:
  - __tests__/integration/link-lifecycle.test.ts:writeProject
  - __tests__/integration/link-lifecycle.test.ts:assertAgentLink

## Acceptance
<!-- id: REQ-TVIZ-003.A1 -->
- An integration test asserts a link, runs a full index, and proves the link survives with state preserved (per REQ-VSTATE-001).
<!-- id: REQ-TVIZ-003.A2 -->
- The test then mutates the target symbol's signature, re-resolves, and proves the link lands in `drifted(code)`; repairing (re-verify) restores it.
<!-- id: REQ-TVIZ-003.A3 -->
- The `implementations:`-block variant and the agent-asserted variant are both covered.

<!-- id: REQ-TVIZ-005 -->
## Retrieval evals and coverage MUST be wired into CI

## Acceptance
<!-- id: REQ-TVIZ-005.A1 -->
- DEFERRED (2026-09-27): PRs touching retrieval code run the eval suite in CI. The eval runner requires an externally indexed corpus (`EVAL_CODEBASE`, test cases target Elasticsearch symbols) that no CI runner has; the first wiring attempt gated PRs on `npm run test:eval`, which matches zero vitest files and fails unconditionally. CI wiring needs its own spec'd fixture design (small pinned repo + matching test cases) before this can be a gate. Local runs (`npm run eval`) remain the bar per `scripts/agent-eval/CLAUDE.md`.
<!-- id: REQ-TVIZ-005.A2 -->
- The main test workflow collects v8 coverage and publishes the summary; a floor is set that can only be raised.

<!-- id: REQ-TVIZ-007 -->
## The Specs page MUST show the funnel and per-requirement coverage badges

> **SUPERSEDED 2026-11-04** by REQ-DASHSIMPLE-004 — the Specs page (funnel tiles, coverage chips, ideas branch) is replaced by Review and Plan; ideas stay available via `specship spec`. Kept for history.

## Acceptance
<!-- id: REQ-TVIZ-007.A1 -->
- The Specs page header renders funnel stat tiles from `GET /api/spec/funnel` (closing REQ-DASHUX-003.A2).
<!-- id: REQ-TVIZ-007.A2 -->
- Each requirement row shows compact code/test link indicators and its criteria N/M; document rows show a rollup.
<!-- id: REQ-TVIZ-007.A3 -->
- Idea-state briefs render in the tree as a visibly distinct branch (closing REQ-FUNNEL-006.A2/A3) instead of being dropped.

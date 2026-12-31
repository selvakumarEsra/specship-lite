---
id: PROP-DOC
title: SpecShip-lite — Phase 3 property contract
owner: specship-lite
priority: high
version: 1
properties: none — this phase declares and lints properties but cannot run one; property tests need the Phase 4 runner, so every criterion here is proved by an example test
---

<!-- id: PROP-DOC -->
# SpecShip-lite — Phase 3 property contract

A property is a statement that must hold for every valid input, not one
example. This phase puts properties at the spec door: each requirement gains a
`## Properties` block beside `## Acceptance`, each property is a spec node with
its own `.P<N>` id, and the lint refuses a requirement that has none unless it
carries a written waiver. Discovery is made complete by a ledger rather than by
the prompt alone: every criterion, every target against every catalog kind and
every harvested signal ends as a property, an example test or a written reason.

Source: *SpecShip assessment and enterprise edition design*, "Properties at
the spec door" through "Property lint", and "Build plan → Phase 3". Confirmed
input: properties are required in every spec, with a waiver that carries a
reason.

Exit for the phase: the lint blocks a requirement with no property, a property
with an unresolved target, and a property with a tautological oracle.

Notes on the reading of the design (each `[needs review]`):

- The waiver `properties: none — <reason>` may be written in a requirement's
  body or once in a spec's frontmatter, where it covers every requirement in
  the file. The design does not say where the waiver lives; the file-level form
  lets the specs written before this phase carry one line each instead of one
  per requirement. `[needs review]`
- The design lists "must" among the spec words to harvest. Nearly every
  criterion says "must", so the harvest takes the words that narrow a rule:
  never, always, only, at most, at least, no more than, must not, every.
  `[needs review]`
- A criterion is "classified as an invariant" when its text holds one of
  never, always, at all times, at most, at least, no more than, no less than,
  must not exceed, for every, for all, for any. `[needs review]`
- "Targets touch money, entitlements or lifecycle state" is read as: the
  harvest found a money, security or state signal in a target's source.
  `[needs review]`
- "The oracle calls the target on both sides" is read as calling it with
  the same arguments on both sides. Read literally, the rule would reject
  every idempotence oracle (`f(f(x)) == f(x)`) and every metamorphic one
  (`f(scale(x)) == scale(f(x))`), which call the target on both sides by
  design. `[needs review]`
- The ledger is kept in `specs/ledgers/<REQ-ID>.yaml`, one file per
  requirement, so a ledger change is reviewed beside the spec but does not
  bloat it. `[needs review]`

**Non-goals:**

- Running properties. Reach, bite, generator health, the fail-first check and
  the four results (held, falsified, vacuous, unrun) are Phase 4. This phase
  declares, parses, lints and plans; it never generates or runs a property test.
- Jira issue text and run history as signals. The harvest names a linked Jira
  key as a signal but does not fetch the issue, and surviving mutants or past
  counterexamples reopen the ledger only once Phase 4 records them.
- Counting waivers in fleet metrics. That is Phase 5 telemetry.
- Writing properties for the specs that predate this phase. They carry a
  file-level waiver.

<!-- id: REQ-PROP-001 -->
## The spec parser MUST read a `## Properties` block into property nodes

`## Properties` is a container heading like `## Acceptance`: it needs no id and
yields no node. Each id-marked bullet under it is a property. Its first line is
the statement; the indented `field: value` lines that follow are its fields:
`kind`, `target`, `inputs`, `oracle`, `covers`, `tags`, `sources`, and for a
`stateful` property `model` and `commands`.

implementations:
  - src/extraction/specs/markdown-spec-extractor.ts:MarkdownSpecExtractor.extract
  - src/properties/parse.ts:parsePropertyFields
  - src/spec-lint/lint.ts:lintSpecSource

verifies:
  - __tests__/properties-parse.test.ts:reqProp001A1
  - __tests__/properties-parse.test.ts:reqProp001A2
  - __tests__/properties-parse.test.ts:reqProp001A3
  - __tests__/properties-parse.test.ts:reqProp001A4

## Acceptance
<!-- id: REQ-PROP-001.A1 -->
- A `## Properties` heading with no id raises no `spec_missing_id` error and yields no spec node.
<!-- id: REQ-PROP-001.A2 -->
- A bullet marked `REQ-PAY-014.P1` becomes a `property` node parented to `REQ-PAY-014`, titled with its statement, whose metadata holds each field; `covers: A1, A3` is read as the criteria `REQ-PAY-014.A1` and `REQ-PAY-014.A3`.
<!-- id: REQ-PROP-001.A3 -->
- A `.P<N>` id whose requirement is not declared in the file is the error `spec_orphan_acceptance_parent`.
<!-- id: REQ-PROP-001.A4 -->
- A property is not an acceptance criterion: a requirement whose only id-marked bullets are properties still fails `spec_requirement_without_acceptance`.

<!-- id: REQ-PROP-002 -->
## A requirement MUST carry a property or a waiver with a reason

Every requirement declares at least one property. The single exit is a waiver:
a line `properties: none — <reason>` in the requirement's body, or the same
`properties:` key in the spec's frontmatter for the whole file. A waiver with
no reason is not a waiver.

implementations:
  - src/properties/lint.ts:lintProperties
  - src/properties/parse.ts:parseWaiver

verifies:
  - __tests__/properties-lint.test.ts:reqProp002A1
  - __tests__/properties-lint.test.ts:reqProp002A2
  - __tests__/properties-lint.test.ts:reqProp002A3
  - __tests__/properties-lint.test.ts:reqProp002A4

## Acceptance
<!-- id: REQ-PROP-002.A1 -->
- A requirement with no property and no waiver is the error `prop_missing`.
<!-- id: REQ-PROP-002.A2 -->
- A requirement-level waiver with a reason, or a frontmatter waiver with a reason, clears `prop_missing` for that requirement or for every requirement in the file.
<!-- id: REQ-PROP-002.A3 -->
- `properties: none` with no reason is still the error `prop_missing`, and its message says the reason is missing.
<!-- id: REQ-PROP-002.A4 -->
- A requirement with at least one property raises no `prop_missing`, and a waived requirement is exempt from every other property rule.

<!-- id: REQ-PROP-003 -->
## The lint MUST reject a property whose kind, inputs or oracle is unusable

These rules read only the spec, so they run with or without an index.

implementations:
  - src/properties/lint.ts:lintProperties
  - src/properties/catalog.ts:PROPERTY_KINDS

verifies:
  - __tests__/properties-lint.test.ts:reqProp003A1
  - __tests__/properties-lint.test.ts:reqProp003A2
  - __tests__/properties-lint.test.ts:reqProp003A3
  - __tests__/properties-lint.test.ts:reqProp003A4
  - __tests__/properties-lint.test.ts:reqProp003A5
  - __tests__/properties-lint.test.ts:reqProp003A6

## Acceptance
<!-- id: REQ-PROP-003.A1 -->
- A `kind` outside the ten catalog kinds, or a missing `kind`, is the error `prop_kind_unknown`, and so is a `stateful` property missing `model` or `commands`.
<!-- id: REQ-PROP-003.A2 -->
- A missing or empty `inputs` is the error `prop_inputs_missing`.
<!-- id: REQ-PROP-003.A3 -->
- An `inputs` clause naming a numeric or string input with no bound (a range, a comparison, a length, a set or a pattern) is the error `prop_inputs_missing`, and so is an unanswered `QUESTION`; a clause such as `amount 0.01..1e9 at 2 dp` passes.
<!-- id: REQ-PROP-003.A4 -->
- An oracle that calls the target's function with the same arguments on both sides of its comparison, or whose two sides are identical, is the error `prop_oracle_tautology`; `f(f(x)) == f(x)` and `f(scale(x, 2)) == 2 * f(x)` pass.
<!-- id: REQ-PROP-003.A5 -->
- An oracle that restates the statement (the same words, ignoring case and punctuation) is the error `prop_oracle_tautology`; `sum(debits) == sum(credits) + fee` against its transfer statement passes.
<!-- id: REQ-PROP-003.A6 -->
- A missing `oracle` is the error `prop_oracle_tautology`, never a silent pass.

<!-- id: REQ-PROP-004 -->
## The lint MUST check that properties cover the requirement

implementations:
  - src/properties/lint.ts:lintProperties

verifies:
  - __tests__/properties-lint.test.ts:reqProp004A1
  - __tests__/properties-lint.test.ts:reqProp004A2
  - __tests__/properties-lint.test.ts:reqProp004A3

## Acceptance
<!-- id: REQ-PROP-004.A1 -->
- A criterion classified as an invariant (its text says never, always, at most, at least and the like) that no property's `covers` names is the error `prop_uncovered_invariant`.
<!-- id: REQ-PROP-004.A2 -->
- Two properties of one requirement with the same target, kind and oracle are the warning `prop_duplicate`, never an error.
<!-- id: REQ-PROP-004.A3 -->
- No lint rule limits how many properties a requirement declares: a requirement with twelve distinct properties draws no finding about their number, and the rule set has no `prop_excess` code. Discovery walks every criterion and target through the full catalog and keeps every relevant property it finds.

<!-- id: REQ-PROP-005 -->
## The lint MUST check each property's target against the code graph

A target is `path:Symbol`. With an index, it must match exactly one symbol in
that file, and it must be one of the requirement's `implementations:` or within
two call hops of one. A target written `new:path:Symbol` names code not yet
written and is exempt from both checks. Without an index the lint can only
check that the target's file exists.

implementations:
  - src/properties/lint.ts:lintProperties
  - src/properties/code-view.ts:createIndexCodeView
  - src/spec-lint/lint.ts:lintSpecs

verifies:
  - __tests__/properties-lint.test.ts:reqProp005A1
  - __tests__/properties-lint.test.ts:reqProp005A2
  - __tests__/properties-lint.test.ts:reqProp005A3
  - __tests__/properties-lint.test.ts:reqProp005A4
  - __tests__/properties-lint.test.ts:reqProp005A5

## Acceptance
<!-- id: REQ-PROP-005.A1 -->
- With an index, a target matching no symbol, or more than one (an overload), is the error `prop_target_unresolved`; a missing or malformed `target` is the same error.
<!-- id: REQ-PROP-005.A2 -->
- A `new:` target raises neither `prop_target_unresolved` nor `prop_target_unrelated`.
<!-- id: REQ-PROP-005.A3 -->
- Without an index, a target whose file does not exist is the error `prop_target_unresolved`, and the hop check is not made.
<!-- id: REQ-PROP-005.A4 -->
- With an index, a resolved target that is not in the requirement's `implementations:` and is more than two call hops from every one of them is the error `prop_target_unrelated`.
<!-- id: REQ-PROP-005.A5 -->
- A target one or two call hops from an implementation, in either direction, passes.

<!-- id: REQ-PROP-006 -->
## `specship properties harvest` MUST list a requirement's signals deterministically

The harvest collects numbered signals S1..Sn from the spec, the domain facts
linked to the requirement and the code of its targets. It uses no model: the
same spec and index give the same list. Each signal has a stable key that the
ledger refers to, a source, a location, the text found and the property kinds
it usually yields.

implementations:
  - src/properties/harvest.ts:harvestSignals
  - src/properties/cli.ts:runPropertiesCli

verifies:
  - __tests__/properties-harvest.test.ts:reqProp006A1
  - __tests__/properties-harvest.test.ts:reqProp006A2
  - __tests__/properties-harvest.test.ts:reqProp006A3
  - __tests__/properties-harvest.test.ts:reqProp006A4
  - __tests__/properties-harvest.test.ts:reqProp006A5

## Acceptance
<!-- id: REQ-PROP-006.A1 -->
- Every number with its unit or bound word, and every narrowing word (never, always, only, at most, at least, no more than, must not, every) in the requirement or its criteria, is a `spec` signal located at the criterion it came from.
<!-- id: REQ-PROP-006.A2 -->
- With an index, a target's source yields `signature`, `validation`, `paired`, `state`, `money`, `ordering`, `persistence`, `security`, `callers` and `tests` signals where present, for Java, TypeScript, Python and Go source.
<!-- id: REQ-PROP-006.A3 -->
- A domain fact under `specs/domain/` whose `parent_id` or `depends_on` names the requirement is a `domain` signal, and a `jira_issue_<REQ>` key in the frontmatter is a `jira` signal.
<!-- id: REQ-PROP-006.A4 -->
- Two harvests of the same inputs give identical lists, in the same order, with the same keys.
<!-- id: REQ-PROP-006.A5 -->
- `specship properties harvest <REQ>` for an id that is not a requirement exits non-zero and names the id; it never prints an empty harvest as a success.

<!-- id: REQ-PROP-007 -->
## Every criterion, target-and-kind pair and signal MUST have a ledger disposition

The ledger is `specs/ledgers/<REQ-ID>.yaml`. Its rows are each criterion, each
target against each of the ten catalog kinds, and each harvested signal other
than the usage signals (a target's callers and the tests that reach it). A
disposition is `PROPERTY <Pn>`, `APPLIES <Pn>`, `COVERED BY <Pn>`, `EXAMPLE`,
`NOT APPLICABLE <reason>` or `DOES NOT APPLY <reason>`. The ledger is needed
only for a requirement that declares properties.

implementations:
  - src/properties/ledger.ts:checkLedger
  - src/properties/ledger.ts:ledgerSkeleton
  - src/properties/lint.ts:lintProperties
  - src/properties/harvest.ts:ledgerSignals

verifies:
  - __tests__/properties-ledger.test.ts:reqProp007A1
  - __tests__/properties-ledger.test.ts:reqProp007A2
  - __tests__/properties-ledger.test.ts:reqProp007A3
  - __tests__/properties-ledger.test.ts:reqProp007A4
  - __tests__/properties-ledger.test.ts:reqProp007A5
  - __tests__/properties-ledger.test.ts:reqProp007A6

## Acceptance
<!-- id: REQ-PROP-007.A1 -->
- A requirement with properties and no ledger file, or a ledger missing any criterion, target-and-kind or signal row, is the error `prop_ledger_incomplete` naming the first missing rows.
<!-- id: REQ-PROP-007.A2 -->
- An empty disposition, a `NOT APPLICABLE` or `DOES NOT APPLY` with no reason, an unknown verb, or a `COVERED BY` naming a property the requirement does not declare is the error `prop_ledger_incomplete`.
<!-- id: REQ-PROP-007.A3 -->
- A ledger with every row dispositioned raises no `prop_ledger_incomplete`. Code signals are required rows only when the index is available.
<!-- id: REQ-PROP-007.A4 -->
- `specship properties ledger <REQ> --write` writes a skeleton with every required row, keeps each disposition already written, and never drops a row the author added.
<!-- id: REQ-PROP-007.A5 -->
- A ledger file that is not valid YAML is the error `prop_ledger_incomplete` naming the file, not a crash.
<!-- id: REQ-PROP-007.A6 -->
- A target's callers and the tests that reach it are harvested as leads and are never required rows: a complete ledger stays complete when another function starts calling the target or another requirement's test reaches it, `--write` adds no row for either, and a caller or test row an older ledger holds is kept and not checked. A signal from the target's own code (its signature, a validation, a state read) is still a required row. On 2026-12-31 a lint of this repository showed 14 requirements with an incomplete ledger; of the 57 rows missing in the five that were read, about 55 were callers of a shared helper or tests of other requirements, none of which asked for a decision.

<!-- id: REQ-PROP-008 -->
## A requirement touching money, entitlements or lifecycle state MUST have a business property

implementations:
  - src/properties/lint.ts:lintProperties
  - src/properties/lint.ts:businessRulings
  - src/spec-quality/readiness.ts:assessReadiness

verifies:
  - __tests__/properties-lint.test.ts:reqProp008A1
  - __tests__/properties-lint.test.ts:reqProp008A2
  - __tests__/properties-lint.test.ts:reqProp008A3
  - __tests__/properties-lint.test.ts:reqProp008A4

## Acceptance
<!-- id: REQ-PROP-008.A1 -->
- With an index, a requirement whose harvest finds a `money`, `security` or `state` signal in a target, and none of whose properties is tagged `business`, is the error `prop_business_missing`.
<!-- id: REQ-PROP-008.A2 -->
- The same requirement with one property tagged `business` passes, and a requirement whose targets carry none of those signals is not asked for one.
<!-- id: REQ-PROP-008.A3 -->
- A signal is a word in the code, and the word can mean something else: an HTTP response `status`, git's status letter for a file, "price" in a comment. When the requirement's ledger marks every `money`, `security` and `state` signal `DOES NOT APPLY` (or `NOT APPLICABLE`) with a specific reason, the error is not raised and the warning `prop_business_ruled_out` is, naming the first signal and its reason. One such signal with another disposition, with a reason that says nothing, or with no row keeps the error. On 2026-12-31 this repository had 12 such errors, none of them about money, entitlements or a lifecycle.
<!-- id: REQ-PROP-008.A4 -->
- A requirement with the warning `prop_business_ruled_out` lists "no business property" with the signal and the reason among the values to confirm, so approval 1 is refused until the developer confirms it with `--confirm-values`. Whoever wrote the ledger made that call; only a person can say it is right.

<!-- id: REQ-PROP-009 -->
## The readiness gate MUST enforce the property rules and plan the property tests

`specship ready` and the implement workflow's readiness step treat a property
lint error like any other lint error: the requirement is not ready. A ready
requirement's evidence plan lists every property with its framework, a
suggested test name and its generator, business properties first. The
framework follows the target's language: jqwik for Java, fast-check for
TypeScript and React, Hypothesis for Python, rapid for Go.

implementations:
  - src/spec-quality/readiness.ts:assessReadiness
  - src/spec-quality/readiness.ts:formatEvidencePlan
  - src/properties/plan.ts:propertyPlan

verifies:
  - __tests__/properties-readiness.test.ts:reqProp009A1
  - __tests__/properties-readiness.test.ts:reqProp009A2
  - __tests__/properties-readiness.test.ts:reqProp009A3
  - __tests__/properties-readiness.test.ts:reqProp009A4

## Acceptance
<!-- id: REQ-PROP-009.A1 -->
- A requirement failing `prop_missing` or another property error is `READY=no` with that finding as a reason, and a sibling requirement's property error does not block it.
<!-- id: REQ-PROP-009.A2 -->
- Each property in the plan names its id, kind, target, framework, test name and generator; a `.java` target plans jqwik, `.ts`/`.tsx` fast-check, `.py` Hypothesis and `.go` rapid, with a test name in that language's style.
<!-- id: REQ-PROP-009.A3 -->
- Properties tagged `business` are listed before the others, and an input range such as `0.01..1e9` becomes a bounded generator for the target's framework.
<!-- id: REQ-PROP-009.A4 -->
- A waived requirement's plan shows `properties: none` with its reason, so the waiver is visible at approval.

<!-- id: REQ-PROP-010 -->
## The discovery and critic prompts MUST ship with the spec-author skill and the CLI

The discovery prompt runs the six passes in order and returns the four-part
output; the critic prompt, run in fresh context, challenges each "does not
apply" and names three defects per target that no listed property would catch.
`specship properties prompt <REQ>` prints the discovery prompt with its inputs
gathered (requirement, criteria, targets, signals, domain facts, catalog);
`--critic` prints the critic prompt with the ledger added. The skill gains a
`references/properties.md` and a catalog walk step, and the `spec-author`
workflow runs derive and critic before its quality review.

implementations:
  - src/properties/prompts.ts:buildDiscoveryPrompt
  - src/properties/prompts.ts:buildCriticPrompt
  - skills/spec-author/references/properties.md
  - skills/spec-author/SKILL.md
  - src/workflows/defaults/spec-author.yaml

verifies:
  - __tests__/properties-prompts.test.ts:reqProp010A1
  - __tests__/properties-prompts.test.ts:reqProp010A2
  - __tests__/properties-prompts.test.ts:reqProp010A3
  - __tests__/properties-prompts.test.ts:reqProp010A4
  - __tests__/properties-prompts.test.ts:reqProp010A5
  - __tests__/properties-prompts.test.ts:reqProp010A6

## Acceptance
<!-- id: REQ-PROP-010.A1 -->
- The discovery prompt holds the role, the inputs, passes 1 to 6, the rules and the four-part output; `properties prompt <REQ>` fills it with the requirement's criteria, its targets, the harvested signals and the ten catalog kinds.
<!-- id: REQ-PROP-010.A2 -->
- The critic prompt asks for each disputed "does not apply", three defects per target with a property drafted for each, and carries the ledger when one exists.
<!-- id: REQ-PROP-010.A3 -->
- `skills/spec-author/references/properties.md` holds the property format, the ten-kind catalog, both prompts word for word as the CLI prints them, the ledger format and the eleven lint rules.
<!-- id: REQ-PROP-010.A4 -->
- The skill's loop has a step that walks each criterion against the catalog, harvests, derives, writes the ledger and runs the critic before review, and its reference table lists `references/properties.md`.
<!-- id: REQ-PROP-010.A5 -->
- The `spec-author` workflow has `properties_derive` and `properties_critic` steps before `quality_review`, and the critic step does not depend on the derive step's reasoning, only its output.
<!-- id: REQ-PROP-010.A6 -->
- The skill's catalog-walk step, and the discovery section of `references/properties.md`, say to keep every relevant property the walk finds and that there is no limit on their number; neither tells the author to cap, trim or split requirements to reduce the count.

<!-- id: REQ-PROP-011 -->
## The lint MUST block the three exit cases on an indexed project

This is the phase exit, run end to end: a real project is indexed, and
`specship lint` over its specs reports each case as an error and exits
non-zero.

implementations:
  - src/spec-lint/lint.ts:runLintCli
  - src/properties/code-view.ts:createIndexCodeView

verifies:
  - __tests__/properties-exit.test.ts:reqProp011A1
  - __tests__/properties-exit.test.ts:reqProp011A2

## Acceptance
<!-- id: REQ-PROP-011.A1 -->
- On an indexed project, a requirement with no property, a property whose target matches no symbol and a property whose oracle calls its target on both sides are reported as `prop_missing`, `prop_target_unresolved` and `prop_oracle_tautology`, and the lint fails.
<!-- id: REQ-PROP-011.A2 -->
- The same project with each case fixed (a property added, the target corrected, the oracle stated independently, the ledger completed) lints with no property error.

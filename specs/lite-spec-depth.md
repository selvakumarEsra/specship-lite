---
id: DEPTH-DOC
title: Spec depth — business intent, rules, data and examples
owner: specship-lite
priority: high
version: 1
depth: full
---

<!-- id: DEPTH-DOC -->
# Spec depth — business intent, rules, data and examples

A spec written by a smaller model (Gemini 3.8 Flash) came out structurally
valid and thin: no actors, no numbered business rules, no input ranges, no
worked examples. The property step then had no bounds to quantify over, so the
model invented them, and the tests at the verification step only had to mention
a criterion id.

This document adds a depth contract. A spec that declares `depth: full` states,
for every requirement, who needs it and why (`## Intent`), the business rules
(`## Rules`), the inputs with their domains (`## Data`) and worked examples
with concrete values (`## Examples`). The lint checks each part mechanically,
says how to fix each gap, and gives the question to ask the developer when the
information is missing. The model is led by a template, findings and a loop,
not by its own judgement.

Non-goals:

- No model call inside the lint. Every check is a pure function of the spec text.
- No judgement of whether a business rule is right. The lint checks that rules
  are stated, concrete and traced. A person approves their content.
- No change to specs that do not declare `depth: full`, beyond one warning.

<!-- id: REQ-DEPTH-001 -->
## The spec format MUST accept Intent, Rules, Data and Examples sections

A requirement may carry four more sections beside `## Acceptance` and
`## Properties`. Like those two, their headings need no id. Their bullets are
plain bullets inside the requirement.

## Intent
- actor: a spec author (a developer, or the model drafting for one)
- trigger: the author writes a requirement that has business content
- outcome: the business content sits in four named sections that a program can read
- out of scope: tables, nested bullets and free-form sections; ids on the new bullets

## Rules
- R1: A heading titled `Intent`, `Rules`, `Data` or `Examples` (any letter case) with no id marker raises no `spec_missing_id` error and creates no spec node.
- R2: Any other heading with no id marker still raises `spec_missing_id`.
- R3: An intent bullet is `- <key>: <text>`; a rule bullet is `- R<n>: <text>`; a data bullet is `- <name>: <type>; <domain>; <notes>`; an example bullet is `- E<n> (R<n>, …): given <…>; when <…>; then <…>`.
- R4: An acceptance criterion names the rules it checks in a `(rules: R1, R2)` tag.
- R5: A `## Data` section holding the single bullet `- none — <reason>` declares that the requirement takes no inputs.

## Data
- none — the input is the text of a spec file; its grammar is the rules above

## Examples
- E1 (R1): given a requirement with an id-less `## Rules` heading; when the file is extracted; then there are 0 `spec_missing_id` errors
- E2 (R2): given a requirement with an id-less `## Notes` heading; when the file is extracted; then there is 1 `spec_missing_id` error naming "Notes"
- E3 (R3, R4): given the bullets `- R1: The fee is 2.50 EUR.` and a criterion ending `(rules: R1)`; when the sections are parsed; then rule `R1` has that text and the criterion cites `R1`

implementations:
  - src/spec-depth/parse.ts:isDepthContainerHeading
  - src/spec-depth/parse.ts:parseDepthSections
  - src/spec-depth/parse.ts:citedRules

verifies:
  - __tests__/spec-depth.test.ts:reqDepth001A1
  - __tests__/spec-depth.test.ts:reqDepth001A2
  - __tests__/spec-depth.test.ts:reqDepth001A3
  - __tests__/spec-depth.test.ts:reqDepth001A4

properties: none — a parser for four fixed bullet shapes; the examples pin each shape

## Acceptance
<!-- id: REQ-DEPTH-001.A1 -->
- A spec whose requirement has id-less `## Intent`, `## Rules`, `## Data` and `## Examples` headings extracts with 0 `spec_missing_id` errors and the same spec nodes as without them (rules: R1)
<!-- id: REQ-DEPTH-001.A2 -->
- An id-less `## Notes` heading in the same spec raises exactly 1 `spec_missing_id` error (rules: R2)
<!-- id: REQ-DEPTH-001.A3 -->
- Parsing returns each intent key, each rule `R<n>`, each data field with its type and domain, and each example with its rules and its given, when and then parts; a bullet that fits no shape is returned as malformed with its line number (rules: R3)
<!-- id: REQ-DEPTH-001.A4 -->
- A criterion ending `(rules: R1, R3)` cites `R1` and `R3`; a criterion with no tag cites 0 rules; `- none — no inputs` under `## Data` parses as a waiver with the reason "no inputs" (rules: R4, R5)

<!-- id: REQ-DEPTH-002 -->
## A `depth: full` spec MUST state intent, rules, data and examples for every requirement

The frontmatter key `depth` declares the contract. `depth: full` turns every
check in this document and in REQ-DEPTH-003 into a lint error, so the readiness
gate refuses a thin requirement. `depth: legacy — <reason>` exempts a spec
written before the contract.

## Intent
- actor: the model or developer drafting a spec, and the reviewer who approves it
- trigger: `specship lint`, or the readiness gate, reads a spec file
- outcome: a requirement cannot reach implementation without stated intent, rules, bounded data and examples
- out of scope: judging whether the stated rules are the right ones

## Rules
- R1: Under `depth: full`, a requirement with no `actor`, `trigger`, `outcome` or `out of scope` intent bullet gets one `depth_intent_missing` error naming the missing keys.
- R2: Under `depth: full`, a requirement with 0 rules gets `depth_rules_missing`; one with no data bullet and no data waiver, or a waiver whose reason is itself open wording, gets `depth_data_missing`; one with fewer than 2 examples gets `depth_examples_missing`.
- R3: Under `depth: full`, a data field of type `integer`, `decimal`, `number`, `string`, `text`, `enum`, `date`, `datetime` or `list` that states no domain gets `depth_data_unbounded`.
- R4: A spec with requirements and no `depth` key gets exactly 1 `spec_depth_undeclared` warning and no depth error.
- R5: `depth: legacy` followed by a reason gets no depth finding; a `depth` value that is not `full` or `legacy — <reason>` gets a `depth_declaration_invalid` error.

## Data
- depth: enum; full | legacy; frontmatter key, optional; `legacy` is followed by a dash and a reason
- type: enum; integer | decimal | number | string | text | enum | boolean | date | datetime | list | id | object; the type word of a data bullet

## Examples
- E1 (R1): given a `depth: full` requirement whose intent has only `actor`; when linted; then 1 `depth_intent_missing` error names `trigger`, `outcome` and `out of scope`
- E2 (R2): given a `depth: full` requirement with 0 rules, no data and 1 example; when linted; then it gets `depth_rules_missing`, `depth_data_missing` and `depth_examples_missing`
- E3 (R3): given the data bullets `- amount: decimal` and `- currency: enum; EUR | USD`; when linted; then `amount` gets `depth_data_unbounded` and `currency` gets nothing
- E4 (R4, R5): given the same thin requirement with no `depth` key; when linted; then there is 1 `spec_depth_undeclared` warning and 0 errors whose code starts with `depth_`; with `depth: legacy — written before DEPTH-DOC` there are 0 depth findings; with `depth: deep` there is 1 `depth_declaration_invalid` error

implementations:
  - src/spec-depth/lint.ts:lintDepth
  - src/spec-depth/parse.ts:depthDeclaration

verifies:
  - __tests__/spec-depth.test.ts:reqDepth002A1
  - __tests__/spec-depth.test.ts:reqDepth002A2
  - __tests__/spec-depth.test.ts:reqDepth002A3
  - __tests__/spec-depth.test.ts:reqDepth002A4

properties: none — presence checks over parsed sections; one example per rule pins them

## Acceptance
<!-- id: REQ-DEPTH-002.A1 -->
- A `depth: full` requirement missing the `trigger`, `outcome` and `out of scope` intent bullets gets exactly 1 `depth_intent_missing` error whose message names those 3 keys (rules: R1)
<!-- id: REQ-DEPTH-002.A2 -->
- A `depth: full` requirement with 0 rules, no data section and 1 example gets `depth_rules_missing`, `depth_data_missing` and `depth_examples_missing`, each with the requirement's id; the same requirement with the data bullet `- none — the clock is the only input` gets 0 `depth_data_missing`, and with `- none — bounds are not specified` it gets 1 (rules: R2)
<!-- id: REQ-DEPTH-002.A3 -->
- `- amount: decimal` gets `depth_data_unbounded`; `- amount: decimal; 0.01..50000.00`, `- currency: enum; EUR | USD`, `- note: string; length 0..140` and `- active: boolean` get none (rules: R3)
<!-- id: REQ-DEPTH-002.A4 -->
- With no `depth` key the thin spec gets 1 `spec_depth_undeclared` warning and 0 `depth_` errors; with `depth: legacy — written before DEPTH-DOC` it gets 0 depth findings; `depth: legacy` with no reason, and `depth: deep`, each get 1 `depth_declaration_invalid` error (rules: R4, R5)

<!-- id: REQ-DEPTH-003 -->
## Rules, criteria and examples MUST trace to each other and be concrete

A rule nobody tests and a criterion that checks no rule are both gaps. Under
`depth: full` the lint closes them, and it refuses wording that cannot be
tested.

## Intent
- actor: the model or developer drafting a spec
- trigger: `specship lint`, or the readiness gate, reads a `depth: full` spec
- outcome: every rule is checked by a criterion, every criterion and example names its rule, every numeric limit has a boundary case, and no sentence hides behind a vague word
- out of scope: checking that an example's arithmetic is right

## Rules
- R1: A rule cited by no criterion gets `depth_rule_uncovered`.
- R2: A criterion that cites no rule gets `depth_criterion_unanchored`; a criterion or example citing a rule the requirement does not declare gets `depth_unknown_rule`.
- R3: An example with no rule in brackets, or without all of `given`, `when` and `then`, gets `depth_example_malformed`.
- R4: A rule, criterion or example containing a vague word gets `depth_vague_wording` naming the word. The words are: `appropriate, appropriately, proper, properly, correct, correctly, graceful, gracefully, as needed, as required, as expected, if necessary, etc, and so on, user-friendly, intuitive, fast, quick, quickly, efficient, efficiently, robust, seamless, seamlessly, reasonable, sensible, suitable, adequate, flexible, handle, handles, support, supports, manage, manages, various, several, tbd`.
- R5: Text inside backticks is never scanned for vague words.
- R6: For a data field with a numeric range `a..b`, each of `a` and `b` that appears as a number in no criterion and no example gets `depth_boundary_uncovered`. Numbers are compared by value, so `50000`, `50,000` and `50000.00` are the same.
- R7: A requirement with data fields whose criteria and examples name no refusal or failure gets `depth_no_failure_case`.
- R8: A criterion with no digit, no quoted or backticked value and no `UPPER_SNAKE` code gets a `depth_criterion_no_value` error; an example with none gets `depth_example_no_value`. Each carries the question to ask.
- R9: A rule, data bullet, example or criterion that still carries an open marker (`[needs review]`, `[needs user confirmation]`, `TODO`, `TBC`, `QUESTION:`), an unfilled slot (`<OPEN: …>`, or a template slot such as `<lowest>`) or open wording (`open question`, `not specified`, `to be confirmed`, `pending confirmation`) gets `depth_open_marker`, with the question to ask.

## Data
- limit: decimal; -1e15..1e15; a bound of a numeric range in a data bullet

## Examples
- E1 (R1, R2): given rules R1 and R2 and one criterion tagged `(rules: R1)`; when linted; then R2 gets `depth_rule_uncovered`; with the tag removed the criterion gets `depth_criterion_unanchored`; with the tag `(rules: R9)` it gets `depth_unknown_rule`
- E2 (R3): given the example `- E1: a transfer of 10 works`; when linted; then it gets `depth_example_malformed`
- E3 (R4, R5): given the rule `- R1: Errors are handled gracefully.`; when linted; then it gets `depth_vague_wording` naming `gracefully`; the rule ``- R1: The word `gracefully` is refused.`` gets none
- E4 (R6): given `- amount: decimal; 0.01..50000.00` and criteria that mention 0.01 and 50,000; when linted; then there is 0 `depth_boundary_uncovered`; with 50,000 removed there is 1, naming 50000.00
- E5 (R6): given the lowest limit -1e15 and the highest limit 1e15 as range bounds; when linted; then both are read as numbers and compared by value
- E7 (R9): given the rule `- R1: The fee is 2.50 EUR [needs review].`; when linted; then it gets 1 `depth_open_marker` error with a question; the same marker written in backticks is refused 0 times
- E6 (R7, R8): given data fields and criteria that only describe success; when linted; then the requirement gets `depth_no_failure_case`; a criterion "The total is updated" gets 1 `depth_criterion_no_value` error

implementations:
  - src/spec-depth/lint.ts:lintDepth
  - src/spec-depth/lint.ts:vagueWords

verifies:
  - __tests__/spec-depth.test.ts:reqDepth003A1
  - __tests__/spec-depth.test.ts:reqDepth003A2
  - __tests__/spec-depth.test.ts:reqDepth003A3
  - __tests__/spec-depth.test.ts:reqDepth003A4
  - __tests__/spec-depth.test.ts:reqDepth003A5
  - __tests__/spec-depth.test.ts:reqDepth003A6

properties: none — text rules over parsed sections; one example per rule pins them, and REQ-DEPTH-004 carries the property over all inputs

## Acceptance
<!-- id: REQ-DEPTH-003.A1 -->
- With rules R1 and R2 and one criterion tagged `(rules: R1)`, R2 gets `depth_rule_uncovered`; an untagged criterion gets `depth_criterion_unanchored`; a criterion tagged `(rules: R9)` gets `depth_unknown_rule` (rules: R1, R2)
<!-- id: REQ-DEPTH-003.A2 -->
- The example `- E1: a transfer of 10 works` gets `depth_example_malformed`; `- E1 (R1): given a balance of 10; when 10 is sent; then the balance is 0` gets none (rules: R3)
<!-- id: REQ-DEPTH-003.A3 -->
- A rule reading `Errors are handled gracefully.` gets `depth_vague_wording` naming `gracefully`; the same word written inside backticks in a rule gets none (rules: R4, R5)
<!-- id: REQ-DEPTH-003.A4 -->
- For `- amount: decimal; 0.01..50000.00`, criteria naming 0.01 and 50,000 give 0 `depth_boundary_uncovered`; removing 50,000 gives exactly 1, naming 50000.00; the bounds -1e15 and 1e15 are read as numbers (rules: R6)
<!-- id: REQ-DEPTH-003.A5 -->
- A requirement with a data field and success-only criteria gets `depth_no_failure_case`; adding a criterion that says a value of 0 is rejected clears it; a criterion with no digit and no quoted value gets 1 `depth_criterion_no_value` error, and an example reading "given a customer; when they redeem points; then a discount is applied" gets 1 `depth_example_no_value` error; each has a question (rules: R7, R8)
<!-- id: REQ-DEPTH-003.A6 -->
- A rule ending `[needs review]`, a data bullet holding `TBC` and an example holding `QUESTION:` each get 1 `depth_open_marker` error that carries a question; so does a rule holding `<OPEN: minimum points>`, a criterion holding the unfilled slot `<lowest>`, and a rule that starts `Open question` with 0 values in it; a rule that only quotes the marker in backticks gets 0 (rules: R9)

<!-- id: REQ-DEPTH-004 -->
## Depth findings MUST say how to fix them, and the lint MUST report a depth score

A smaller model fixes a finding reliably when the finding carries the fix. Each
depth finding has a `hint`. A finding that needs information only a person has
also carries the `question` to ask. The score lets a team see whether specs are
getting deeper.

## Intent
- actor: the model in its lint loop, and a team lead reading the score
- trigger: `specship lint` returns its report, as text or as JSON
- outcome: the model applies each hint or relays each question, and the report shows a score from 0 to 100 per file
- out of scope: sending the score anywhere; ranking developers

## Rules
- R1: Every finding whose code starts with `depth_` carries a non-empty `hint`.
- R2: `depth_intent_missing`, `depth_rules_missing`, `depth_data_missing`, `depth_data_unbounded` and `depth_examples_missing` each carry a non-empty `question`.
- R3: The JSON report lists each distinct question once, in finding order, under `questions`.
- R4: Each file with at least 1 requirement reports `depth.score`, an integer from 0 to 100: the share of the 11 depth checks its requirements pass, whatever its `depth` key says.
- R5: A requirement that passes all 11 checks scores 100; one with no depth section and untagged criteria scores at most 20.
- R6: The text report prints the hint under each finding and the score per file.

## Data
- score: integer; 0..100; per file

## Examples
- E1 (R1, R2): given a `depth: full` requirement with no data section; when linted; then its `depth_data_missing` finding has a hint naming `## Data` and the question "What inputs does this take, and what are the smallest and largest allowed values of each?"
- E2 (R3): given 2 requirements that both lack rules; when linted as JSON; then `questions` holds the rules question once per requirement id and no duplicate string
- E3 (R4, R5): given the complete transfer requirement in the test fixtures; when linted; then `depth.score` is 100; the thin pilot-style requirement scores 20 or less, and never below 0
- E4 (R6): given a finding with a hint; when the text report is printed; then the line after the finding starts with "fix:" and the file's line shows "depth score"; a file with 0 requirements is rejected from scoring and reports no score

implementations:
  - src/spec-depth/lint.ts:depthScore
  - src/spec-depth/lint.ts:lintDepth
  - src/spec-lint/lint.ts:formatLintReport

verifies:
  - __tests__/spec-depth.test.ts:reqDepth004A1
  - __tests__/spec-depth.test.ts:reqDepth004A2
  - __tests__/spec-depth.test.ts:reqDepth004A3
  - __tests__/spec-depth.test.ts:reqDepth004A4
  - __tests__/spec-depth.test.ts:reqDepth004P1
  - __tests__/spec-depth.test.ts:reqDepth004P2

## Acceptance
<!-- id: REQ-DEPTH-004.A1 -->
- Every `depth_` finding from the thin fixture has a non-empty `hint`; its `depth_data_missing` finding has a `question` containing "smallest and largest" (rules: R1, R2)
<!-- id: REQ-DEPTH-004.A2 -->
- The JSON report of a file with 2 rule-less requirements has a `questions` array holding 2 or more entries, with no string repeated (rules: R3)
<!-- id: REQ-DEPTH-004.A3 -->
- The complete fixture scores 100 and the thin fixture scores 20 or less, with or without a `depth` key; a file with 0 requirements has no `depth` entry (rules: R4, R5)
<!-- id: REQ-DEPTH-004.A4 -->
- The text report prints a line starting "fix:" under a finding that has a hint, and "depth score 100" for the complete fixture; a finding with no hint prints 0 "fix:" lines (rules: R6)

## Properties
<!-- id: REQ-DEPTH-004.P1 -->
- For every spec text, the depth score is a whole number from 0 to 100, and linting the same text twice gives the same findings.
  kind: invariant
  target: src/spec-depth/lint.ts:depthScore
  inputs: spec text built from 0..6 requirements, each with 0..4 rules, 0..3 data bullets, 0..3 examples and 0..4 criteria
  oracle: Number.isInteger(score) && score >= 0 && score <= 100, and JSON of the two finding lists is equal
  covers: A3
<!-- id: REQ-DEPTH-004.P2 -->
- For every spec text that declares `depth: full`, every finding whose code starts with `depth_` carries a non-empty hint.
  kind: invariant
  target: src/spec-depth/lint.ts:lintDepth
  inputs: spec text built from 0..6 requirements, each with 0..4 rules, 0..3 data bullets, 0..3 examples and 0..4 criteria
  oracle: findings.filter(f => f.code.startsWith('depth_')).every(f => f.hint.trim().length > 0)
  covers: A1

<!-- id: REQ-DEPTH-005 -->
## The property harvest and prompt MUST use the rules and data

Properties are only as good as their inputs. The harvest turns each rule and
each data field into a signal, so the ledger demands a disposition for every
rule, and the discovery prompt receives the requirement's full text.

## Intent
- actor: the model deriving properties for a requirement
- trigger: `specship properties harvest`, `ledger` or `prompt` runs for a requirement that has Rules or Data
- outcome: every rule ends as a property, an example or a written reason, and property inputs take their bounds from Data
- out of scope: changing the ten property kinds or the ledger's dispositions

## Rules
- R1: Each rule `R<n>` yields 1 signal with source `rule` and key `spec:rule:<REQ>:R<n>`.
- R2: Each data field yields 1 signal with source `data` and key `spec:data:<REQ>:<name>`, whose text holds the field's domain.
- R3: Numbers and narrowing words inside the four depth sections yield 0 generic `spec:number` or `spec:word` signals.
- R4: The discovery and critic prompts print the requirement's own text (intent, rules, data and examples) under REQUIREMENT, and each linked domain fact's body under DOMAIN FACTS.
- R5: The prompts tell the model to take input bounds from DATA and to give every rule a property or a reason.
- R6: A requirement with no depth section harvests the same signals as before this document.
- R7: A property whose `inputs` state no domain (`none`, or open wording such as `bounds pending`) gets `prop_inputs_missing`.

## Data
- rules: list; 0..200 items; the rules of one requirement
- fields: list; 0..200 items; the data fields of one requirement

## Examples
- E1 (R1, R2, R3): given a requirement with rules R1 and R2 and the field `- amount: decimal; 0.01..50000.00`; when harvested; then the keys include `spec:rule:REQ-T-001:R1`, `spec:rule:REQ-T-001:R2` and `spec:data:REQ-T-001:amount`, and 0 keys start with `spec:number:REQ-T-001:0.01`
- E2 (R4, R5): given the same requirement; when the discovery prompt is built; then it contains the text of rule R1, the line `amount: decimal; 0.01..50000.00` and the words "from DATA"
- E4 (R7): given a property with `inputs: none — bounds pending open questions`; when linted; then it gets 1 `prop_inputs_missing` error; with `inputs: amount 0.01..50000.00` it is refused 0 times
- E3 (R6): given a requirement with 0 rules and 0 fields; when harvested; then its signals equal the signals harvested before this change; a requirement with 200 rules is not refused

implementations:
  - src/properties/harvest.ts:harvestSignals
  - src/properties/cli.ts:runPropertiesCli
  - src/properties/prompts.ts:buildDiscoveryPrompt
  - src/properties/lint.ts:lintProperties

verifies:
  - __tests__/spec-depth.test.ts:reqDepth005A1
  - __tests__/spec-depth.test.ts:reqDepth005A2
  - __tests__/spec-depth.test.ts:reqDepth005A3
  - __tests__/spec-depth.test.ts:reqDepth005A4

properties: none — a mapping from parsed bullets to signal keys; the examples pin each key shape

## Acceptance
<!-- id: REQ-DEPTH-005.A1 -->
- Harvesting the fixture requirement yields signals keyed `spec:rule:REQ-T-001:R1` and `spec:data:REQ-T-001:amount`, the data signal's text contains "0.01..50000.00", and 0 signals of source `spec` are located in the depth sections (rules: R1, R2, R3)
<!-- id: REQ-DEPTH-005.A2 -->
- `properties prompt` output contains the text of rule R1, the `amount` data line and "from DATA"; with `--critic` it contains them too; a linked domain fact's body text appears under DOMAIN FACTS (rules: R4, R5)
<!-- id: REQ-DEPTH-005.A3 -->
- A requirement with 0 depth sections yields no signal of source `rule` or `data`, and the ledger of an existing spec is not reported incomplete by this change (rules: R6)
<!-- id: REQ-DEPTH-005.A4 -->
- A property with `inputs: none — bounds pending open questions` gets 1 `prop_inputs_missing` error; the same property with `inputs: amount 0.01..50000.00 at 2 dp` gets 0 (rules: R7)

<!-- id: REQ-DEPTH-006 -->
## The readiness plan MUST list the cases to test, and postcheck MUST require a test per example

The verification step wrote one test per criterion and nothing told it which
values to use. The plan now lists the cases, and an example is evidence only
when a test names it.

## Intent
- actor: the model writing tests before the code, and the postcheck that follows it
- trigger: `specship ready <REQ>` builds the evidence plan; `specship postcheck <REQ>` runs after implementation
- outcome: tests use the spec's own values at each boundary, and every worked example has a named test
- out of scope: generating test code; checking a test's assertions

## Rules
- R1: The plan lists 1 case per example, with id `<REQ>.E<n>` and the example's text.
- R2: For a numeric range `a..b` the plan lists 4 boundary cases: `a`, `b`, just below `a` and just above `b`.
- R3: For an `enum` field the plan lists 1 case per value and 1 case for a value outside the set.
- R4: For a `length a..b` domain the plan lists the lengths `a` and `b`, and `b + 1`.
- R5: A requirement with no depth section has 0 cases, and its plan text is unchanged.
- R7: The test-writing steps of the build and implement workflows tell the model to call the plan and to write 1 named test per example case.
- R6: Under `depth: full`, postcheck reports each example id `<REQ>.E<n>` that no test file listed in `verifies:` mentions.

## Data
- a: decimal; -1e15..1e15; the lower bound of a range
- b: decimal; -1e15..1e15; the upper bound of a range
- values: list; 2..50 items; the values of an enum field

## Examples
- E1 (R1, R2): given 2 examples and the field `- amount: decimal; 0.01..50000.00`; when the plan is built; then it has cases `REQ-T-001.E1` and `REQ-T-001.E2` and 4 boundary cases naming 0.01, 50000.00, "below 0.01" and "above 50000.00"
- E2 (R3, R4): given `- currency: enum; EUR | USD` and `- note: string; length 0..140`; when the plan is built; then it has 3 enum cases and length cases for 0, 140 and 141
- E3 (R5): given a requirement with 0 depth sections; when the plan is printed; then it has 0 cases and no "Cases to test" line
- E5 (R7): given the build workflow's tests-first step; when read; then it allows `specship_ready` and names the example id `$INPUT.SPEC_ID.E<n>`; a step that lists 0 cases is refused by the test
- E4 (R6): given a `depth: full` requirement with examples E1 and E2 and a test file that mentions only `REQ-T-001.E1`; when postcheck runs; then it reports `REQ-T-001.E2` as having no test and does not report E1; the bounds -1e15 and 1e15 and an enum of 50 values are accepted, and an enum of 2 values gives 3 cases

implementations:
  - src/spec-depth/cases.ts:deriveCases
  - src/spec-quality/readiness.ts:formatEvidencePlan
  - src/spec-quality/postcheck.ts:checkExampleCoverage
  - src/workflows/defaults/specship-build.yaml
  - src/workflows/defaults/spec-implement.yaml

verifies:
  - __tests__/spec-depth.test.ts:reqDepth006A1
  - __tests__/spec-depth.test.ts:reqDepth006A2
  - __tests__/spec-depth.test.ts:reqDepth006A3
  - __tests__/spec-depth.test.ts:reqDepth006A4
  - __tests__/spec-depth.test.ts:reqDepth006A5

properties: none — a fixed mapping from each domain shape to its cases; the examples pin every shape

## Acceptance
<!-- id: REQ-DEPTH-006.A1 -->
- For the fixture requirement the plan holds cases `REQ-T-001.E1` and `REQ-T-001.E2` plus 4 boundary cases for `amount` that name 0.01 and 50000.00, and the printed plan has a "Cases to test" section listing them (rules: R1, R2)
<!-- id: REQ-DEPTH-006.A2 -->
- `- currency: enum; EUR | USD` gives 3 cases (EUR, USD and a value outside the set); `- note: string; length 0..140` gives cases for the lengths 0, 140 and 141 (rules: R3, R4)
<!-- id: REQ-DEPTH-006.A3 -->
- A requirement with 0 depth sections has 0 cases and its printed plan has no "Cases to test" line (rules: R5)
<!-- id: REQ-DEPTH-006.A5 -->
- The build workflow's tests-first step lists `specship_ready` in its tools and its prompt names `$INPUT.SPEC_ID.E<n>` and the word "boundary"; both test-writing prompts of the implement workflow name "Cases to test" (rules: R7)
<!-- id: REQ-DEPTH-006.A4 -->
- With examples E1 and E2 and a verifies-listed test file naming only `REQ-T-001.E1`, postcheck fails with exactly 1 finding, for `REQ-T-001.E2`; without `depth: full` it reports 0 example findings (rules: R6)

<!-- id: REQ-DEPTH-007 -->
## The authoring pack MUST lead the model through intent capture and a lint loop

The pack is what the model reads. It gives a template to fill, one complete
example to copy from, a fixed order of questions about the business, and a loop:
write, lint, apply each hint, ask each question, repeat until the lint is clean.

## Intent
- actor: Gemini 3.8 Flash authoring a spec through `/specship:start` or `/specship:spec new`
- trigger: a developer asks for a change that needs a new or amended requirement
- outcome: the written spec declares `depth: full` and reaches 0 lint errors before it is handed to implementation
- out of scope: a new MCP tool; auto-approval of any prompt; another agent target

## Rules
- R1: The `spec-author` skill ships `references/template.md` (the fill-in template with `depth: full`) and `references/example.md` (one complete requirement that lints with 0 errors and scores 100).
- R7: `specship start` prints the authoring steps and the same template, so the model has them where the skill is not installed.
- R2: The skill's loop names the business interview before the draft, in this order: actor, trigger, outcome, rules, data, examples, failures, out of scope.
- R3: The skill and the `spec` and `start` commands each tell the model to run the lint after writing, apply every `hint`, ask the developer every `question`, and repeat until there are 0 errors, for at most 5 rounds.
- R4: The quality rubric and the review checklist no longer tell the author to strip business detail; they state that rules with concrete values are the contract.
- R5: The `spec-author` workflow has an intent step that outputs the questions for the developer, shows them at its first approval, and has a lint gate that sends failing findings back to the model.
- R6: The server instructions tell the agent to lint a spec after writing it and to follow each finding's hint.

## Data
- rounds: integer; 1..5; lint rounds before the model stops and reports what is left
- questions: integer; 1..7; questions put to the developer in one message

## Examples
- E1 (R1): given the shipped `references/example.md`; when its fenced spec is linted; then it has 0 errors and a depth score of 100
- E2 (R2, R3): given the shipped SKILL.md; when read; then "actor" comes before "trigger", "rules" before "data" and "data" before "examples" in the interview list, and the loop names "5 rounds" and "at most 7 questions"; a round count of 1 and of 5 are both inside the stated limit
- E3 (R4): given the shipped quality rubric; when read; then it does not contain "Strip the narrative" and it contains "concrete values"
- E5 (R7): given a free-text ticket; when `specship start` runs; then its output holds the template's `depth: full` line and the words "at most 7 questions"
- E4 (R5, R6): given the `spec-author` workflow; when parsed; then it has a node `intent` before `draft` and a node of kind `gate` whose command runs the lint; a workflow with no gate node is rejected by the test

implementations:
  - skills/spec-author/SKILL.md
  - skills/spec-author/references/template.md
  - skills/spec-author/references/example.md
  - commands/specship/spec.md
  - commands/specship/start.md
  - src/workflows/defaults/spec-author.yaml
  - src/mcp/server-instructions.ts:SERVER_INSTRUCTIONS
  - src/spec-depth/template.ts:AUTHORING_STEPS
  - src/spec-depth/template.ts:SPEC_TEMPLATE

verifies:
  - __tests__/spec-depth-pack.test.ts:reqDepth007A1
  - __tests__/spec-depth-pack.test.ts:reqDepth007A1Start
  - __tests__/spec-depth-pack.test.ts:reqDepth007A2
  - __tests__/spec-depth-pack.test.ts:reqDepth007A3
  - __tests__/spec-depth-pack.test.ts:reqDepth007A4

properties: none — shipped text; the tests pin the sentences and lint the shipped example

## Acceptance
<!-- id: REQ-DEPTH-007.A1 -->
- The spec fenced in `references/example.md` lints with 0 errors and scores 100; `references/template.md` contains `depth: full` and the four section headings, and holds the same template text that `specship start` prints after its "at most 7 questions" step (rules: R1, R7)
<!-- id: REQ-DEPTH-007.A2 -->
- SKILL.md lists the interview in the order actor, trigger, outcome, rules, data, examples, failures, out of scope, and states "at most 7 questions" and "5 rounds"; the `spec` and `start` commands each name `specship_lint`, `hint` and `question` (rules: R2, R3)
<!-- id: REQ-DEPTH-007.A3 -->
- The quality rubric and the review checklist contain 0 occurrences of "Strip the narrative" and of "Body is concise", and the rubric contains "concrete values" (rules: R4)
<!-- id: REQ-DEPTH-007.A4 -->
- The `spec-author` workflow has a node `intent` placed before `draft`, its first approval message contains `$intent.output`, and it has 1 `gate` node whose command contains "lint"; the server instructions contain "hint" in the sentence about linting a spec; a workflow file missing the gate is rejected (rules: R5, R6)

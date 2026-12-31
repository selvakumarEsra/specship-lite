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
- R10: A data bullet that states a lower limit (`min 0`, `>= 10.00`, `non-empty`) may add a phrase such as `upper bound unspecified by ticket`; beside a lower limit that phrase is the honest answer and gets 0 `depth_open_marker` findings.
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
- A rule ending `[needs review]`, a data bullet holding `TBC` and an example holding `QUESTION:` each get 1 `depth_open_marker` error that carries a question; so does a rule holding `<OPEN: minimum points>`, a criterion holding the unfilled slot `<lowest>`, and a rule that starts `Open question` with 0 values in it; a rule that only quotes the marker in backticks gets 0; the data bullet `- balance: integer; >= 0; points (upper bound unspecified by ticket)` gets 0, and `- balance: integer; unspecified` is refused with 1 (rules: R9, R10)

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
- E3 (R4, R5): given the complete transfer requirement in the test fixtures; when linted; then the depth score is 100; the thin pilot-style requirement scores 20 or less, and never below 0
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

examples only: R2, R3, R6 — fixed codes and report shapes with no input range, pinned by A1, A2 and A4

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
- R7: A property whose `inputs` state no domain (`none`, or open wording such as `bounds pending`) gets `prop_inputs_missing`; a value quoted in backticks is a literal of the domain and is not read as open wording.

## Data
- rules: list; 0..200 items; the rules of one requirement
- fields: list; 0..200 items; the data fields of one requirement

## Examples
- E1 (R1, R2, R3): given a requirement with rules R1 and R2 and the field `- amount: decimal; 0.01..50000.00`; when harvested; then the keys include `spec:rule:REQ-T-001:R1`, `spec:rule:REQ-T-001:R2` and `spec:data:REQ-T-001:amount`, and 0 keys start with `spec:number:REQ-T-001:0.01`
- E2 (R4, R5): given the same requirement; when the discovery prompt is built; then it contains the text of rule R1, the line `amount: decimal; 0.01..50000.00` and the words "from DATA"
- E4 (R7): given a property with `inputs: none — bounds pending open questions`; when linted; then it gets 1 `prop_inputs_missing` error; with `inputs: amount 0.01..50000.00` it is refused 0 times, and with a status named `Pending` quoted in its inputs it is refused 0 times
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

<!-- id: REQ-DEPTH-008 -->
## Every rule MUST reach a property or carry a written reason

On 2026-12-30 Gemini wrote 8 rules and 3 properties for one requirement, and
its ledger passed with eight rows reading "EXAMPLE: not applicable". A rule
with no property and no reason is a rule nobody decided how to test.

## Intent
- actor: the model deriving properties, and the reviewer reading them
- trigger: `specship lint`, or the readiness gate, reads a `depth: full` spec that declares properties
- outcome: each rule is checked by a property, or the spec says in words why worked examples are enough for it
- out of scope: judging whether a property's oracle is strong enough

## Rules
- R1: A property reaches a rule when the property's `covers` lists a criterion that cites the rule, and the property speaks about the rule. A rule's own values are its numbers other than 0, its codes (words in capitals with an underscore) and its backticked values; when the rule has any, the property's statement, inputs or oracle must hold at least 1 of them. A rule with no value of its own is reached by `covers` alone.
- R2: Under `depth: full`, in a requirement with 1 or more properties, a rule that no property reaches gets `depth_rule_no_property`, unless the requirement's `examples only:` line names it.
- R3: The line is `examples only: R2, R5 — <reason>`. A reason of fewer than 3 words, or one of `not applicable`, `n/a`, `none`, `obvious`, `trivial`, gets `depth_examples_only_invalid`. A rule it names that the requirement does not declare gets `depth_unknown_rule`.
- R4: A requirement that waives properties with `properties: none — <reason>` gets 0 `depth_rule_no_property` findings.
- R5: Under `depth: full`, a ledger row whose disposition is `EXAMPLE`, `NOT APPLICABLE` or `DOES NOT APPLY` with a reason of fewer than 3 words, or one of the reasons listed in R3, counts as not dispositioned.
- R7: The `depth_rule_no_property` finding of a rule that a property covers without speaking about it names that property and lists the rule's own values.
- R6: A property input clause that holds a numeric range and names no field of `## Data` gets a `depth_property_input_undeclared` warning. Clauses about the test itself (repeats, sequences, runs, steps, calls) are exempt.

## Data
- none — the inputs are the text of a spec file and of its ledger

## Examples
- E1 (R1, R2): given rules R1 and R2, criterion A1 tagged `(rules: R1)`, A2 tagged `(rules: R2)` and 1 property with `covers: A1`; when linted; then R2 gets 1 `depth_rule_no_property` error and R1 gets 0
- E2 (R2, R3): given the same spec plus the line `examples only: R2 — one fixed code, pinned by A2`; when linted; then there are 0 `depth_rule_no_property` errors; with the reason `n/a` there is 1 `depth_examples_only_invalid` error; with `examples only: R9 — one fixed code` there is 1 `depth_unknown_rule` error
- E3 (R4): given the same rules and `properties: none — glue code`; when linted; then there are 0 `depth_rule_no_property` errors
- E4 (R5): given a ledger row `EXAMPLE: not applicable` under `depth: full`; when the ledger is checked; then the row is refused as not dispositioned; the row `EXAMPLE — one fixed cut-off date` is accepted; without `depth: full` the first row is accepted as before
- E6 (R1, R7): given 7 rules that each refuse with their own code, 7 criteria citing 1 rule each, and 1 property "For every refused request, the balance is unchanged" with `covers` listing all 7 criteria; when linted; then each of the 7 rules gets 1 `depth_rule_no_property` error naming P1 and the rule's code; a second property whose statement holds `POINTS_BELOW_MINIMUM` reaches the rule that names that code, leaving 6
- E5 (R6): given `- amount: decimal; 0.01..50000.00` and a property with `inputs: amount 0.01..50000.00; balance 0.00..999999.00; repeats 2..5`; when linted; then `balance` gets 1 `depth_property_input_undeclared` warning and `amount` and `repeats` get 0

implementations:
  - src/spec-depth/lint.ts:lintDepth
  - src/spec-depth/parse.ts:parseExamplesOnly
  - src/spec-depth/parse.ts:propertySpeaksAbout
  - src/properties/ledger.ts:dispositionProblem

verifies:
  - __tests__/spec-depth-evidence.test.ts:reqDepth008A1
  - __tests__/spec-depth-evidence.test.ts:reqDepth008A2
  - __tests__/spec-depth-evidence.test.ts:reqDepth008A3
  - __tests__/spec-depth-evidence.test.ts:reqDepth008A4
  - __tests__/spec-depth-evidence.test.ts:reqDepth008A5

properties: none — set membership over parsed bullets and a word count; one example per rule pins them

## Acceptance
<!-- id: REQ-DEPTH-008.A1 -->
- With rules R1 and R2, criteria citing 1 rule each and 1 property with `covers: A1`, R2 gets exactly 1 `depth_rule_no_property` error carrying a hint, and R1 gets 0; with `properties: none — glue code` and no property there are 0 (rules: R1, R2, R4)
<!-- id: REQ-DEPTH-008.A2 -->
- The line `examples only: R2 — one fixed code, pinned by A2` clears the error; the reason `n/a` gets 1 `depth_examples_only_invalid` error; naming `R9` gets 1 `depth_unknown_rule` error (rules: R3)
<!-- id: REQ-DEPTH-008.A3 -->
- With strict reasons on, `EXAMPLE: not applicable`, `EXAMPLE` with 0 words of reason and `DOES NOT APPLY — n/a` are each refused, and `EXAMPLE — one fixed cut-off date` is accepted; with strict reasons off, `EXAMPLE` with 0 words is accepted as before (rules: R5)
<!-- id: REQ-DEPTH-008.A4 -->
- A property that covers the criteria of 7 rules, each with its own refusal code, and whose text holds none of those codes reaches 0 of the 7 rules: each gets 1 `depth_rule_no_property` error that names the property and the rule's code; a rule with no number, code or backticked value is reached by `covers` alone (rules: R1, R7)
<!-- id: REQ-DEPTH-008.A5 -->
- A property with `inputs: amount 0.01..50000.00; balance 0.00..999999.00; repeats 2..5` beside the data field `amount` gets exactly 1 `depth_property_input_undeclared` warning, naming `balance`; a requirement with 0 data fields gets 0 (rules: R6)

<!-- id: REQ-DEPTH-009 -->
## Postcheck MUST find each example's codes in the tests

Naming an example in a test title proves the test exists, not that it checks
the example. The error codes, states and other literal values an example
promises in its `then` part must appear in the tests.

## Intent
- actor: the postcheck that runs after implementation
- trigger: `specship postcheck <REQ>` on a `depth: full` requirement with examples and a `verifies:` block
- outcome: a test that names an example without asserting its outcome is reported
- out of scope: numbers, because tests may hold them in another unit (cents for EUR); reading a test's assertions

## Rules
- R1: A code is a word in capitals of 3 or more characters, backticked or holding an underscore, in an example's `then` part: an error code or a state such as `ORDER_TOO_SMALL` or `ACTIVE`. A backticked field name, number or phrase is the spec's wording, not a code.
- R2: Under `depth: full`, each code that appears in none of the test files listed under `verifies:` gets 1 postcheck finding naming the example and the code.
- R3: A requirement with 0 examples, or a spec without `depth: full`, gets 0 such findings.

## Data
- none — the inputs are a spec file and the test files it lists

## Examples
- E1 (R1, R2): given example E2 ending "then it is refused with `AMOUNT_OUT_OF_RANGE`" and a test file that names `REQ-T-001.E2` and holds no such code; when postcheck runs; then it reports 1 finding naming E2 and `AMOUNT_OUT_OF_RANGE`
- E2 (R2): given the same test file with the text `AMOUNT_OUT_OF_RANGE` added; when postcheck runs; then it reports 0 code findings
- E3 (R3): given the same spec without `depth: full`; when postcheck runs; then 0 code findings are reported and nothing is refused

implementations:
  - src/spec-quality/postcheck.ts:checkExampleValues

verifies:
  - __tests__/spec-depth-evidence.test.ts:reqDepth009A1
  - __tests__/spec-depth-evidence.test.ts:reqDepth009A2

properties: none — substring search over listed files; the examples pin both outcomes

## Acceptance
<!-- id: REQ-DEPTH-009.A1 -->
- With example E2 ending "then it is refused with `AMOUNT_OUT_OF_RANGE`" and a verifies-listed test file that lacks that code, postcheck fails with exactly 1 finding that names `REQ-T-001.E2` and `AMOUNT_OUT_OF_RANGE`; adding the code to the test file gives 0; a backticked phrase such as `amount 0.01`, a field name such as `orderTotalEur` and a number such as `20.00` are never asked for (rules: R1, R2)
<!-- id: REQ-DEPTH-009.A2 -->
- The same spec without `depth: full`, and a `depth: full` requirement with 0 examples, each get 0 code findings (rules: R3)

<!-- id: REQ-DEPTH-010 -->
## A requirement with two or more refusal codes MUST say which one wins

Nearly every run on a detailed ticket ended with the same open question: when
a request breaks two rules at once, which error comes back? No ticket said, and
no spec did either, so each implementation would have chosen for itself.

## Intent
- actor: the model drafting a spec, and the developer who answers
- trigger: the lint reads a `depth: full` requirement whose rules name 2 or more refusal codes
- outcome: the spec states the order of the checks, or states that any one code may be returned
- out of scope: checking that the stated order is the right one

## Rules
- R1: A refusal code is a word in capitals with an underscore, in a rule that also speaks of refusing, rejecting, an error, a code or a reason.
- R2: Under `depth: full`, a requirement whose rules name 2 or more distinct refusal codes, and whose rules never speak of precedence, gets 1 `depth_precedence_unstated` error with the question to ask.
- R3: A rule speaks of precedence when it holds one of: `precedence`, `priority`, `in this order`, `in the order`, `checked first`, `first failing`, `first broken`, `more than one rule`, `several rules`, `any one of`, `any of the`, `wins`.
- R4: A requirement whose rules name 0 or 1 refusal codes gets 0 such errors.

## Data
- none — the input is the text of the requirement's rules

## Examples
- E1 (R1, R2): given 2 rules that refuse with `AMOUNT_TOO_LOW` and `AMOUNT_TOO_HIGH` and no rule about order; when linted; then the requirement gets 1 `depth_precedence_unstated` error whose question holds "which"
- E2 (R3): given the same rules plus a rule reading "When more than one rule is broken, the first failing check in the order R1, R2 gives the code."; when linted; then there are 0 such errors
- E3 (R4): given rules that name 1 refusal code, or the 2 states `IN_PROGRESS` and `NOT_STARTED` with no refusal word; when linted; then 0 such errors are reported and nothing is refused

implementations:
  - src/spec-depth/lint.ts:lintDepth
  - src/spec-depth/parse.ts:refusalCodes

verifies:
  - __tests__/spec-depth-evidence.test.ts:reqDepth010A1
  - __tests__/spec-depth-evidence.test.ts:reqDepth010A2
  - __tests__/spec-depth-evidence.test.ts:reqDepth010A3

properties: none — a word search over the rules; the examples pin each branch

## Acceptance
<!-- id: REQ-DEPTH-010.A1 -->
- Rules that refuse with `AMOUNT_TOO_LOW` and `AMOUNT_TOO_HIGH` and state no order get exactly 1 `depth_precedence_unstated` error with a question; adding a rule that holds "more than one rule" and "first failing" gives 0 (rules: R1, R2, R3)
<!-- id: REQ-DEPTH-010.A2 -->
- Rules naming 1 refusal code get 0 such errors; rules naming the 2 states `IN_PROGRESS` and `NOT_STARTED` with no refusal word get 0 (rules: R4)
<!-- id: REQ-DEPTH-010.A3 -->
- The hint of `depth_precedence_unstated` holds "ask the developer" and offers 0 ready-made answers; a criterion holding the words `precedence order pending user confirmation` outside backticks gets 1 `depth_open_marker` error (rules: R2)

<!-- id: REQ-DEPTH-011 -->
## A project MAY require `depth: full` for every spec

A spec with no `depth` key gets one warning, so a model that leaves the key out
escapes every depth check. A team that wants the contract enforced sets one
project key.

## Intent
- actor: a team lead setting the project's rules
- trigger: `specship lint`, or the readiness gate, runs in a project whose `specship.config.json` sets `spec.depth` to `required`
- outcome: a spec without a depth declaration cannot pass the gate
- out of scope: changing the default for projects that do not set the key; rewriting existing specs

## Rules
- R1: With `"spec": { "depth": "required" }` in `specship.config.json`, a spec with requirements and no `depth` key gets `spec_depth_undeclared` as an error.
- R2: With the key set, `depth: legacy` followed by a reason still gets 0 depth findings.
- R3: With no config file, an unreadable one, or any other value, `spec_depth_undeclared` stays a warning.

## Data
- spec.depth: enum; required | optional; a key of `specship.config.json`

## Examples
- E1 (R1): given a project whose config sets `spec.depth` to `required` and a spec with no `depth` key; when linted; then `spec_depth_undeclared` has severity error and the lint is refused with exit code 1
- E2 (R2, R3): given the same project and a spec with `depth: legacy — written before DEPTH-DOC`; when linted; then there are 0 depth findings; with the config value `optional`, or with no config file, the undeclared spec gets 1 warning and exit code 0

implementations:
  - src/spec-depth/lint.ts:depthRequired
  - src/spec-lint/lint.ts:lintSpecSource

verifies:
  - __tests__/spec-depth-evidence.test.ts:reqDepth011A1
  - __tests__/spec-depth-evidence.test.ts:reqDepth011A2

properties: none — one config key read; the examples pin each value

## Acceptance
<!-- id: REQ-DEPTH-011.A1 -->
- In a project whose `specship.config.json` holds `"spec": { "depth": "required" }`, an undeclared spec gets `spec_depth_undeclared` with severity error and the report has errors; the same spec with `depth: legacy — written before DEPTH-DOC` gets 0 depth findings (rules: R1, R2)
<!-- id: REQ-DEPTH-011.A2 -->
- With the value `optional`, with no config file and with a config file that is not valid JSON, the undeclared spec gets exactly 1 `spec_depth_undeclared` warning and 0 errors from it; a value outside `required | optional` is refused as a requirement and treated as `optional` (rules: R3)

<!-- id: REQ-DEPTH-012 -->
## The lint report MUST say what to do next

On 2026-12-30 Gemini ran `/specship:start` through its MCP tools, linted once,
got 11 errors and stopped. At least 4 of them needed no developer: a missing
ledger and three property targets that only lacked the `new:` prefix. The
property findings carried no hint, and nothing in the report said to continue.
A smaller model follows the last thing a tool tells it.

## Intent
- actor: the model in its lint loop
- trigger: `specship lint` returns a report that holds 1 or more errors
- outcome: the model fixes what it can fix alone, asks the developer the rest in one message, and lints again
- out of scope: fixing a finding for the model; deciding an answer only the developer has

## Rules
- R1: An error that carries a `question` needs the developer; every other error can be fixed now.
- R2: A report with 1 or more errors has a `next` entry holding `fixNow` (the count of errors to fix now), `askDeveloper` (the count that need the developer) and an `instruction` sentence that names both counts.
- R3: When `fixNow` is 1 or more, the instruction tells the model to fix those findings from their hints and run the lint again, and holds the words "Do not stop".
- R4: When `fixNow` is 0 and `askDeveloper` is 1 or more, the instruction tells the model to ask the listed questions in one message and to report the spec as not ready.
- R5: A report with 0 errors has no `next` entry, and its text output is unchanged.
- R6: Every finding whose code starts with `prop_` carries a non-empty `hint`. The hint of `prop_target_unresolved` names the `new:` prefix, and the hint of `prop_ledger_incomplete` names the ledger command.
- R7: The text report ends with a line starting "Next:" that holds the instruction.

## Data
- fixNow: integer; min 0; errors with no question
- askDeveloper: integer; min 0; errors with a question

## Examples
- E1 (R1, R2, R3): given a spec with 2 errors that carry a question and 3 that do not; when linted as JSON; then `fixNow` is 3, `askDeveloper` is 2 and the instruction holds "Do not stop"
- E2 (R4): given a spec whose 2 errors both carry a question; when linted; then `fixNow` is 0 and the instruction holds "not ready" and is refused the words "Do not stop"
- E3 (R5, R7): given a spec with 0 errors; when linted; then the report has no `next` entry and its text holds 0 lines starting "Next:"; with 1 error the last line of the text starts "Next:"
- E4 (R6): given a property whose target `src/pay/transfer.ts:transfer` matches no symbol; when linted with an index; then its `prop_target_unresolved` error has a hint holding `new:`; a `prop_ledger_incomplete` error has a hint holding "ledger"

implementations:
  - src/spec-lint/lint.ts:nextAction
  - src/spec-lint/lint.ts:formatLintReport
  - src/spec-lint/lint.ts:propertyHint

verifies:
  - __tests__/spec-depth-evidence.test.ts:reqDepth012A1
  - __tests__/spec-depth-evidence.test.ts:reqDepth012A2
  - __tests__/spec-depth-evidence.test.ts:reqDepth012A3

properties: none — two counts over the findings and fixed sentences; the examples pin each branch

## Acceptance
<!-- id: REQ-DEPTH-012.A1 -->
- A report with 3 errors that carry no question and 2 that carry one has `next.fixNow` 3 and `next.askDeveloper` 2, its instruction holds "3" and "2" and "Do not stop", and the last line of its text output starts "Next:" (rules: R1, R2, R3, R7)
<!-- id: REQ-DEPTH-012.A2 -->
- A report whose errors all carry a question has `next.fixNow` 0, and its instruction holds "not ready" and 0 occurrences of "Do not stop"; a report with 0 errors has no `next` entry and 0 text lines starting "Next:" (rules: R4, R5)
<!-- id: REQ-DEPTH-012.A3 -->
- Every `prop_` finding of a spec with a missing ledger, an unresolved target and a property with no inputs carries a non-empty hint; the `prop_target_unresolved` hint holds `new:` and the `prop_ledger_incomplete` hint holds "ledger"; a `prop_` code with no hint is refused by the test (rules: R6)

<!-- id: REQ-DEPTH-013 -->
## Writing the ledger MUST fill the rows the spec already answers

On 2026-12-30 Gemini Helium at low effort created a ledger of 67 rows and left
every row empty. Many of those rows have one answer that follows from the spec:
a criterion a property covers, a rule a property reaches. The tool writes those,
and the model decides only the rows that need judgement.

## Intent
- actor: the model filling a property ledger
- trigger: `specship properties ledger <REQ> --write` runs for a requirement that declares properties
- outcome: every row the spec already answers is filled, and the rows left empty are the ones that need a decision
- out of scope: filling a row that needs judgement; changing a row someone already filled

## Rules
- R1: An empty criterion row is filled with `PROPERTY P<n>` for each property whose `covers` lists the criterion.
- R2: An empty target-and-kind row is filled with `APPLIES P<n>` for each property with that target and that kind.
- R3: An empty row of a rule signal is filled with `COVERED BY P<n>` when a property reaches the rule, and with `EXAMPLE — <reason>` when the requirement's `examples only:` line names the rule and gives a real reason.
- R4: An empty row of a data signal is filled with `COVERED BY P<n>` for each property whose `inputs` name the field.
- R5: An empty row of a number or word signal located in a criterion is filled with `COVERED BY P<n>` for each property that covers that criterion.
- R6: A row that already holds text is never changed, and a row no rule above answers stays empty.
- R7: The command's output states how many rows it filled from the spec and how many still need a disposition.

## Data
- none — the inputs are a spec file and its ledger file

## Examples
- E1 (R1, R2, R7): given a requirement with criteria A1 and A2, 1 property of kind `total` with `covers: A1` and no ledger; when the ledger is written; then row `A1` reads `PROPERTY P1`, the row of the property's target and kind `total` reads `APPLIES P1`, row `A2` is empty, and the output holds "filled from the spec"
- E2 (R3, R4, R5): given rules R1 and R2, A1 tagged `(rules: R1)`, the data field `amount`, a property with `covers: A1` and `inputs: amount 0.01..50000.00`, and the line `examples only: R2 — one fixed code, pinned by A2`; when the ledger is written; then the rule row `R1` reads `COVERED BY P1`, the rule row `R2` starts `EXAMPLE —`, the data row `amount` reads `COVERED BY P1`, and a number signal inside A1 reads `COVERED BY P1`
- E3 (R6): given a ledger whose row `A1` already reads `EXAMPLE — one fixed date`; when the ledger is written again; then row `A1` still reads `EXAMPLE — one fixed date` and a change to it is refused

implementations:
  - src/properties/ledger.ts:prefillLedger
  - src/properties/cli.ts:derivedDispositions
  - src/properties/cli.ts:runPropertiesCli

verifies:
  - __tests__/spec-depth-evidence.test.ts:reqDepth013A1
  - __tests__/spec-depth-evidence.test.ts:reqDepth013A2
  - __tests__/spec-depth-evidence.test.ts:reqDepth013A3

properties: none — a fixed mapping from parsed spec parts to ledger rows; the examples pin every row kind

## Acceptance
<!-- id: REQ-DEPTH-013.A1 -->
- Writing the ledger of a requirement with criteria A1 and A2 and 1 `total` property with `covers: A1` fills row `A1` with `PROPERTY P1` and the target's `total` row with `APPLIES P1`, leaves row `A2` empty, and prints a line holding "filled from the spec" and the count of rows still open (rules: R1, R2, R7)
<!-- id: REQ-DEPTH-013.A2 -->
- The rule row of R1 reads `COVERED BY P1`, the rule row of R2 starts `EXAMPLE —` and holds the reason from the `examples only:` line, the data row `amount` reads `COVERED BY P1`, and a number signal located in A1 reads `COVERED BY P1` (rules: R3, R4, R5)
<!-- id: REQ-DEPTH-013.A3 -->
- A row that already reads `EXAMPLE — one fixed date` is unchanged after a second write, 0 filled rows name a property the requirement does not declare, and the ledger check accepts every filled row (rules: R6)

<!-- id: REQ-DEPTH-014 -->
## The readiness plan MUST list the values the ticket does not state

At low effort both Gemini models invented upper limits the ticket never gave:
0..1000000 for a points balance, a length of 1..128 for a request id. The lint
cannot tell an invented limit from a real one. The ticket can: `specship start`
records its text, so every number in the spec that is absent from the ticket is
a value someone must confirm.

## Intent
- actor: the developer about to give approval 1, and the model reading the gate's answer
- trigger: `specship ready <REQ>` or `specship approve --spec <REQ>` runs in a project whose work state holds the ticket text
- outcome: the developer sees, before approving, each number in the spec's Rules and Data that the ticket does not state
- out of scope: blocking the approval; judging whether a value is right; values in examples and criteria, which repeat the rules

## Rules
- R1: A value to confirm is a number written in a rule or in a data bullet of the requirement that appears, by value, nowhere in the recorded ticket text.
- R2: Numbers are compared by value: `20,000`, `20000` and `20000.00` are the same. The number 0 is never listed.
- R3: Each value is listed once, with the rule or the data field it comes from.
- R4: The readiness result holds the list as `confirm`, and the printed plan shows it under a line holding "not in the ticket".
- R5: With no recorded ticket text, the list is empty and the plan prints no such line.
- R6: The list never changes whether the requirement is ready: the model cannot confirm a value, so the gate does not ask it to.
- R9: `specship approve` refuses approval 1 while the list holds 1 or more entries, prints the list, and names the flag `--confirm-values`. With that flag the approval is recorded together with the count of values confirmed. On 2026-12-31 `gemini-3.8-flash` turned a one-line ticket into a spec with an invented rate, 3 invented error codes and invented limits, and the gate passed it.
- R7: A code (a word in capitals with an underscore) that a rule names and the ticket text does not hold is listed, once.
- R8: When a rule states which error is returned for a request that breaks more than one rule and the ticket text says nothing about that order, the list holds 1 entry for it, naming the rule.

## Data
- value: decimal; -1e15..1e15; a number written in a rule or a data bullet

## Examples
- E1 (R1, R2, R3): given a ticket holding "at least 0.01 and at most 50,000 EUR" and a spec whose rules and data hold 0.01, 50000.00 and a balance range 0..999999; when the plan is built; then `confirm` holds exactly 1 entry, for 999999, naming the data field `balance`
- E2 (R4, R5): given the same spec; when the plan is printed; then it holds a line with "not in the ticket" and the value 999999; with no recorded ticket the plan holds 0 such lines and the list is refused any entry
- E4 (R7, R8): given the same ticket and rules naming `AMOUNT_OUT_OF_RANGE` and `LIMIT_REACHED`, plus a rule reading "When more than one rule is broken, any of the codes may be returned."; when the plan is built; then the list holds `LIMIT_REACHED` and 1 entry about which error is returned, and it holds 0 entries for `AMOUNT_OUT_OF_RANGE`, which the ticket names
- E3 (R6, R9): given the same project in the `speccing` state; when approval 1 is asked for with no flag; then it is refused and the output holds 999999, "not in the ticket" and `--confirm-values`; with the flag the approval is recorded with 1 value confirmed; the limits -1e15 and 1e15 are read as numbers

implementations:
  - src/spec-depth/cases.ts:valuesToConfirm
  - src/spec-quality/readiness.ts:formatEvidencePlan
  - src/lifecycle/approve.ts:recordApproval

verifies:
  - __tests__/spec-depth-evidence.test.ts:reqDepth014A1
  - __tests__/spec-depth-evidence.test.ts:reqDepth014A2
  - __tests__/spec-depth-evidence.test.ts:reqDepth014A3
  - __tests__/spec-depth-evidence.test.ts:reqDepth014A4

properties: none — a set difference over numbers; the examples pin the comparison and both outputs

## Acceptance
<!-- id: REQ-DEPTH-014.A1 -->
- With a ticket holding "at least 0.01 and at most 50,000 EUR" and a spec holding 0.01, 50000.00 and the data bullet `- balance: integer; 0..999999`, the list has exactly 1 entry, for 999999, naming `balance`; the bounds -1e15 and 1e15 written in a data bullet are compared as numbers (rules: R1, R2, R3)
<!-- id: REQ-DEPTH-014.A2 -->
- The printed plan holds one line with "not in the ticket" followed by the value 999999; with no recorded ticket text the result's `confirm` is empty and the plan holds 0 lines with "not in the ticket" (rules: R4, R5)
<!-- id: REQ-DEPTH-014.A3 -->
- Approval 1 for a ready requirement with 1 value to confirm is refused without `--confirm-values`, and its output holds 999999, "not in the ticket" and the flag's name; with the flag it is recorded and the approval holds 1 confirmed value; a requirement with 0 values to confirm is approved with no flag; one that is not ready is refused either way (rules: R6, R9)
<!-- id: REQ-DEPTH-014.A4 -->
- With rules naming `AMOUNT_OUT_OF_RANGE` (in the ticket) and `LIMIT_REACHED` (not in it), and a rule on which code is returned when more than one rule is broken, the list holds `LIMIT_REACHED` once, exactly 1 entry about which error is returned, and 0 entries for `AMOUNT_OUT_OF_RANGE`; when the ticket itself says "checked in this order", that entry is absent (rules: R7, R8)

<!-- id: REQ-DEPTH-015 -->
## The static gate MUST keep the ledger current after the code is written

On 2026-12-31 a real build on Gemini wrote 32 passing tests and the
implementation, then failed its static gate 3 times. Writing the code had added
3 code signals (a signature, a money word, an idempotence word), so the ledger
was missing 3 rows. The gate printed the fault without its fix, and its fix
step had no tool to refresh the ledger.

## Intent
- actor: the build workflow at its static gate, and the model in the gate's fix step
- trigger: stage 7 of `/specship:build` runs after the implementation exists
- outcome: rows for the new code's signals exist and are filled where the spec answers them, so the gate fails only on a row that needs a decision
- out of scope: deciding a row that needs judgement; the stale ledgers of other requirements

## Rules
- R1: The static gate writes the requirement's ledger (`properties ledger <REQ> --write`) after it refreshes the index and before it checks readiness.
- R2: An empty row of a code signal is filled with `COVERED BY P<n>` for each property that targets the signal's symbol and whose kind is one the signal suggests. A `signature`, `callers` or `tests` signal is covered by any property that targets the symbol.
- R3: Each readiness reason that comes from a lint finding with a hint ends with "Fix:" and the hint.
- R4: The gate's fix step may call the CLI tool and the lint tool, and its prompt tells the model to give each empty ledger row a disposition.
- R5: A code signal that no property answers stays empty, and a filled row is never changed.
- R6: The static gate runs `postcheck` for the requirement, so a `verifies:` bullet that names no real function, a criterion with no test and an example with no test each fail the gate.
- R7: The tests-first step tells the model to write each test as a named function passed to `it()`, shows 1 example of that shape, and says the `verifies:` bullet names the function.

## Data
- none — the inputs are a spec file, its ledger and the code index

## Examples
- E1 (R2, R5): given a property of kind `conservation` targeting `src/pay/transfer.ts:transfer`, and code signals of that symbol with sources `signature`, `money` (suggests conservation, model) and `security` (suggests authorization); when the ledger is written; then the `signature` and `money` rows read `COVERED BY P1` and the `security` row is empty and is refused a guess
- E2 (R3): given a requirement whose lint has 1 error with a hint; when readiness is assessed; then its reason holds "Fix:" followed by the hint; a finding with 0 hint text adds 0 "Fix:" text
- E3 (R1, R4): given the build workflow; when read; then the static gate's run step holds `properties ledger` before `ready`, its fix tools include `specship_cli_run`, and its fix prompt names the ledger file
- E4 (R6, R7): given the build workflow; when read; then the static gate's run step holds `postcheck`, and the tests-first prompt holds "NAMED function" and a line of the shape `it('REQ-X.A1 …', nameOfFunction)`; on 2026-12-31 a real build listed 43 `verifies:` bullets naming ids and 0 naming a function, which this step is refused

implementations:
  - src/properties/cli.ts:derivedDispositions
  - src/spec-quality/readiness.ts:assessReadiness
  - src/workflows/defaults/specship-build.yaml

verifies:
  - __tests__/spec-depth-evidence.test.ts:reqDepth015A1
  - __tests__/spec-depth-evidence.test.ts:reqDepth015A2
  - __tests__/spec-depth-evidence.test.ts:reqDepth015A3
  - __tests__/spec-depth-evidence.test.ts:reqDepth015A4

properties: none — a mapping from signal sources to property kinds, and fixed text; the examples pin each part

## Acceptance
<!-- id: REQ-DEPTH-015.A1 -->
- With 1 `conservation` property targeting a symbol, the symbol's `signature` and `money` code signals are derived as `COVERED BY P1` and its `security` signal gets 0 derived rows; a property that targets another symbol covers 0 of them (rules: R2, R5)
<!-- id: REQ-DEPTH-015.A2 -->
- A readiness reason for a lint error whose finding has a hint holds "Fix:" and the hint's text; `READY=no` is still printed first (rules: R3)
<!-- id: REQ-DEPTH-015.A3 -->
- In the build workflow the static gate's run step names `properties ledger $INPUT.SPEC_ID --write` on a line before the line that runs `ready`, its fix tools hold `specship_cli_run` and `specship_lint`, and its fix prompt holds "specs/ledgers"; a gate with 0 ledger step is refused by the test (rules: R1, R4)
<!-- id: REQ-DEPTH-015.A4 -->
- The static gate's run step holds `postcheck $INPUT.SPEC_ID`; the tests-first prompt holds "NAMED function" and 1 example line passing a function name to `it()`; a `verifies:` bullet `path:REQ-T-001.A1` is reported by postcheck as naming no defined symbol (rules: R6, R7)

<!-- id: REQ-DEPTH-016 -->
## A rule, a criterion and a property MUST each state one thing

On 2026-12-31 two low-effort Gemini runs passed every check with 3 properties
for 8 and 10 rules. One rule held three limits. One criterion listed seven
refusals. One property said the error "is one of" seven codes, which names
every rule's code and proves no rule: a request for 400 points answered with
the wrong code would pass it.

## Intent
- actor: the model drafting a spec, and the tester who writes one test per criterion
- trigger: `specship lint`, or the readiness gate, reads a `depth: full` spec whose rules name refusal codes
- outcome: each refusal code has its own rule, its own criterion and its own property, so each gets its own test
- out of scope: rules that name no refusal code; judging whether a condition is the right one

## Rules
- R1: Every refusal code the rules name must have a rule of its own: a rule that names that code and no other. A code named only in rules that list 2 or more codes gets `depth_code_unmapped`.
- R2: A criterion that names 2 or more of the requirement's refusal codes gets `depth_criterion_bundled`, unless it cites a rule about which error is returned when more than one rule is broken.
- R3: A property speaks about a rule that has exactly 1 refusal code only when its text holds that code and holds no other refusal code of the requirement.
- R4: The `examples only:` line may not name a rule that holds a number: a limit holds for a whole range of inputs, so it needs a property. Such a line gets `depth_examples_only_invalid` naming the rule and the number.
- R5: A rule that lists 2 or more codes (for example "a refusal returns one of …") is allowed beside the per-code rules, and a requirement whose rules name 0 or 1 refusal codes gets 0 findings from R1 and R2.

## Data
- none — the input is the text of the requirement's rules, criteria and properties

## Examples
- E1 (R1, R5): given a rule "Points are at least 500 and at most 20000." and a rule "A refusal returns one of `POINTS_BELOW_MINIMUM`, `POINTS_ABOVE_MAXIMUM`."; when linted; then each of the 2 codes gets 1 `depth_code_unmapped` error; after adding "Fewer than 500 points is refused with `POINTS_BELOW_MINIMUM`." and "More than 20000 points is refused with `POINTS_ABOVE_MAXIMUM`." there are 0, and the list rule is still accepted
- E2 (R2): given a criterion "400 points is refused with `POINTS_BELOW_MINIMUM`; 20100 points with `POINTS_ABOVE_MAXIMUM`"; when linted; then it gets 1 `depth_criterion_bundled` error; a criterion that names both codes and cites the order-of-checks rule is refused 0 times
- E3 (R3): given a property whose oracle reads "code in {POINTS_BELOW_MINIMUM, POINTS_ABOVE_MAXIMUM}" covering both criteria; when linted; then both per-code rules get `depth_rule_no_property`; a property whose statement holds only `POINTS_BELOW_MINIMUM` reaches its rule, leaving 1
- E4 (R4): given the line `examples only: R2 — the limit is checked by A2` where R2 holds the number 500; when linted; then there is 1 `depth_examples_only_invalid` error naming R2 and 500; a rule with 0 numbers on that line is accepted

implementations:
  - src/spec-depth/lint.ts:lintDepth
  - src/spec-depth/lint.ts:refusalCodes

verifies:
  - __tests__/spec-depth-evidence.test.ts:reqDepth016A1
  - __tests__/spec-depth-evidence.test.ts:reqDepth016A2
  - __tests__/spec-depth-evidence.test.ts:reqDepth016A3
  - __tests__/spec-depth-evidence.test.ts:reqDepth016A4

properties: none — set operations over the codes each bullet names; the examples pin each rule

## Acceptance
<!-- id: REQ-DEPTH-016.A1 -->
- With a limit rule that names 0 codes and a list rule naming 2 codes, each of the 2 codes gets exactly 1 `depth_code_unmapped` error with a hint; adding 1 rule per code gives 0, with the list rule kept (rules: R1, R5)
<!-- id: REQ-DEPTH-016.A2 -->
- A criterion naming 2 refusal codes gets exactly 1 `depth_criterion_bundled` error; the same criterion citing the order-of-checks rule gets 0; a requirement whose rules name 1 refusal code gets 0 `depth_code_unmapped` and 0 `depth_criterion_bundled` (rules: R2, R5)
<!-- id: REQ-DEPTH-016.A3 -->
- A property naming 2 refusal codes and covering both criteria reaches 0 of the 2 per-code rules; a property naming exactly 1 of the codes reaches that code's rule (rules: R3)
<!-- id: REQ-DEPTH-016.A4 -->
- `examples only: R2 — the limit is checked by A2`, where R2 holds 500, gets exactly 1 `depth_examples_only_invalid` error whose message holds R2 and 500; the same line naming a rule that holds 0 numbers gets 0 (rules: R4)


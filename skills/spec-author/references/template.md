# Spec template — copy, then fill every `<…>`

Copy the block below into `specs/<slug>.md`. Replace every `<…>` with real
content. Do not delete a section. If you do not know what goes in a slot, do
not guess: ask the developer, then fill it.

A finished example is in `references/example.md`.

```markdown
---
id: <AREA>-DOC
title: <feature area, 2 to 5 words>
owner: <team or person who decides on changes>
priority: <high | medium | low>
depth: full
---

<!-- id: <AREA>-DOC -->
# <feature area>

<One or two sentences: what this area does for the business.>

Non-goals: <the nearest things this does NOT do>.

<!-- id: REQ-<AREA>-001 -->
## <Who> MUST <do what> <under which condition>

<Two or three sentences in business words. No library, class or table names.>

## Intent
- actor: <who uses or starts this: a role, a system, a schedule>
- trigger: <the event that starts it>
- outcome: <what must be true afterwards, in business words>
- out of scope: <the nearest things this requirement does not do>

## Rules
- R1: <one business rule with its exact numbers, names or states>
- R2: <the next rule: a limit, a calculation, a condition, who may do it>
- R3: <what happens when a rule is broken: the exact error, message or state>

## Data
- <input name>: <type>; <lowest>..<highest>; <unit or format>
- <input name>: enum; <value> | <value> | <value>
- <input name>: string; length <shortest>..<longest>

## Examples
- E1 (R1): given <start state with values>; when <action with values>; then <result with values>
- E2 (R1): given <start state>; when <the lowest or highest allowed value is used>; then <result>
- E3 (R3): given <start state>; when <a value just outside the limit is used>; then <the exact refusal, and what did not change>

implementations:
  - <path/to/file>:<Symbol>

## Acceptance
<!-- id: REQ-<AREA>-001.A1 -->
- <one checkable statement with exact input and exact result> (rules: R1)
<!-- id: REQ-<AREA>-001.A2 -->
- <the lowest and the highest allowed value, and what each gives> (rules: R1, R2)
<!-- id: REQ-<AREA>-001.A3 -->
- <a value outside the limit, and the exact refusal> (rules: R3)

## Properties
<!-- id: REQ-<AREA>-001.P1 -->
- For every <input> such that <condition>, <what always holds>.
  kind: <round-trip | idempotence | conservation | invariant | metamorphic | model | monotonic | total | authorization | stateful>
  target: <new:path/to/file:Symbol when the code is not written yet, else path/to/file:Symbol>
  inputs: <name> <lowest>..<highest>; <name> in {<value>, <value>}
  oracle: <the check, written without calling the target for the expected value>
  covers: A1
  tags: business
```

## Rules for filling it

1. **Types** for `## Data`: `integer`, `decimal`, `number`, `string`, `text`,
   `enum`, `boolean`, `date`, `datetime`, `list`, `id`, `object`.
2. **Every typed input needs its domain.** A number needs `lowest..highest`. A
   string needs `length a..b` or a format. An enum needs its values. If the
   requirement takes no input, write the single bullet `- none — <reason>`.
   When the business sets a lower limit and no upper limit, write `min 0`
   (for example `- balance: integer; min 0; points`). Never invent a maximum:
   a made-up limit becomes a wrong test.
3. **Every rule needs a criterion** that ends `(rules: R<n>)`. Every criterion
   needs at least one rule.
4. **Both ends of every range** must appear in an example or a criterion, with
   one step outside each end.
5. **At least 2 examples**, and at least one refusal with its exact error.
6. **No vague words** such as "properly", "gracefully", "handles", "supports",
   "as needed", "etc". Write the value a test can check.
7. **Property input bounds come from `## Data`.** Copy them; never invent one.
8. **Two or more error codes need an order.** Add a rule such as
   `- R4: When more than one rule is broken, the first failing check in the
   order R1, R2, R3 gives the error code.`
9. **Every rule needs a property** whose `covers` lists a criterion citing the
   rule and whose statement or oracle holds the rule's own number or code. A
   property about something else does not count for the rule. For a rule that worked examples really cover, add one line to the
   requirement: `examples only: R4 — <why examples are enough>`.
10. **One thing each.** One limit per rule. Each error code gets a rule of its
    own that says when it is returned. One refusal per criterion. One error
    code per property, never "the code is one of A, B, C".
11. A requirement that is only glue code or a text change may waive properties
   with `properties: none — <reason>` in its body. It still needs the other
   sections.

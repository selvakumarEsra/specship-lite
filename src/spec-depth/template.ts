/**
 * The fill-in spec template and the authoring steps (DEPTH-DOC, REQ-DEPTH-007).
 *
 * One source for both: `specship start` prints them, so the model has the
 * template in its context even where the spec-author skill is not installed,
 * and `skills/spec-author/references/template.md` carries the same template
 * word for word (a test keeps them in step).
 */

export const SPEC_TEMPLATE: string = `---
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
  tags: business`;

/** The order of the business interview (REQ-DEPTH-007.A2). */
export const INTERVIEW_ORDER = ['actor', 'trigger', 'outcome', 'rules', 'data', 'examples', 'failures', 'out of scope'] as const;

export const MAX_QUESTIONS_PER_MESSAGE = 7;
export const MAX_LINT_ROUNDS = 5;

/** The authoring procedure, as short numbered steps a smaller model can follow. */
export const AUTHORING_STEPS: string = [
  'How to write the spec (do the steps in order):',
  `  a. Ask the developer about the business first: at most ${MAX_QUESTIONS_PER_MESSAGE} questions in one message, in this order — ` +
    'actor (who uses it), trigger (what starts it), outcome (what must be true afterwards), ' +
    'rules (every limit, calculation, condition and permission, with exact numbers), ' +
    'data (each input with its lowest and highest allowed value), ' +
    'examples (one success and one refusal, with real values), ' +
    'failures (the exact error for each broken rule, and which error wins when two rules are broken at once), out of scope. ' +
    'Skip a question the ticket already answers. Never invent a business rule or a limit.',
  '  b. Copy the template below into specs/<slug>.md and fill every <…>. Keep `depth: full`. One limit per rule; each error code gets a rule of its own; one refusal per criterion; one error code per property.',
  '  c. Run the spec lint on the file. For each finding, apply its `hint`; when it has a `question`, ask the developer and use the answer. ' +
    `Repeat until there are 0 errors, for at most ${MAX_LINT_ROUNDS} rounds. If errors remain after ${MAX_LINT_ROUNDS} rounds, stop and show them.`,
  '  d. Write the `## Properties`: one for every rule that must hold for every input, listing in `covers` a criterion that cites the rule and naming the rule\'s own number or code in its statement or oracle. ' +
    'Take each input bound from `## Data`; never invent one. A rule that worked examples really cover goes on one line: `examples only: R5 — <why examples are enough>`.',
].join('\n');

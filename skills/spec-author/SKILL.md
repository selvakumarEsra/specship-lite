---
name: spec-author
description: Author SpecShip-compatible specs from a feature description — draft the markdown, walk a gap-filling checklist, run a quality review, and write the file under `specs/`. Use this whenever the user wants to write a new requirement, draft a spec for a feature they're about to build, capture acceptance criteria, define a contract, or asks "what should the spec for X look like." Also trigger on phrases like "write a spec", "draft a requirement", "create a REQ", "new spec for", "I want to add a feature and capture the requirements", "spec out", "let's write the requirements for". The skill produces a spec that `mcp__specship__specship_sync` parses cleanly, grounded in the project's existing code via `mcp__specship__specship_explore`. Do NOT use this skill for reverse-engineering existing code into specs, or for implementing an already-written spec (use `/specship:spec implement` for that).
---

# Spec Author

You're helping the user write a SpecShip-compatible Markdown spec from scratch. Your job is to produce a draft that (a) parses cleanly under `mcp__specship__specship_sync`, (b) follows the project's quality rubric, and (c) is grounded in the project's actual code so the resulting implementation has a real target.

The user usually starts with a one-line feature description. A one-liner does not hold the business rules, the limits or the error cases, and a spec without them gives weak properties and weak tests. So you ask for them, write them into fixed sections, and let the lint tell you what is still missing. Follow the steps in order. Do not skip a step.

## What this skill does NOT do

- **It does not invent business rules or limits.** If the ticket does not state a rule, a limit or an error, ask the developer. A guessed limit becomes a wrong test.
- **It does not implement code.** Spec only. Implementation is `/specship:spec implement`'s job.
- **It does not hand over a spec that fails the lint.** The lint is the checklist. A spec with lint errors is not finished.
- **It does not bulk-author.** One requirement, or one document with N children, per invocation. "Spec the whole app" gets refused.

## What a finished spec contains

Every requirement has these parts, in this order. `references/template.md` is
the fill-in form and `references/example.md` is one finished spec. Read both
before you write.

| Part | What goes in it |
|---|---|
| Frontmatter | `id`, `title`, `owner`, `priority`, and `depth: full` |
| Title | Who MUST do what (one concern, with MUST / SHOULD / MAY) |
| `## Intent` | `actor`, `trigger`, `outcome`, `out of scope`: one bullet each |
| `## Rules` | The business rules, `- R1: …`, each with its exact numbers, names or states |
| `## Data` | Each input: `- <name>: <type>; <lowest>..<highest>; <unit>` |
| `## Examples` | Worked examples: `- E1 (R1): given …; when …; then …`, with real values |
| `implementations:` | `path:Symbol` of the code, when you know it |
| `## Acceptance` | Checkable criteria, each with its own `.A<N>` id, each ending `(rules: R1)` |
| `## Properties` | Statements that hold for every input, each with its own `.P<N>` id |

Every heading that starts a document or a requirement needs an
`<!-- id: … -->` comment on the line above it. The section headings in the
table (`## Intent`, `## Rules`, `## Data`, `## Examples`, `## Acceptance`,
`## Properties`) need none. `references/format.md` has the parser's exact rules.

## The loop

### Step 1 — Scope check

Confirm the user wants one of:

- **One requirement** under an existing document (pick this if unsure),
- **A new document with a few requirements** for one feature area, or
- **A fix to an existing draft** they paste.

If they say "spec the whole app", refuse and ask them to pick one feature area.

### Step 2 — Ground in the code

Call `mcp__specship__specship_explore` on terms from the feature description,
and `mcp__specship__specship_spec` with a free-text `query` to find a
requirement this change already belongs to. You get real file paths and symbol
names for `implementations:`, and the conventions to follow. Skip this step
only for work with no existing code.

### Step 3 — Business interview

Ask the developer about the business **before you draft**. Ask in this order,
at most 7 questions in one message. Skip a question the ticket or the user's
message already answers. Ask the rest; do not guess.

1. **actor** — Who uses this or starts it? (a role, another system, a schedule)
2. **trigger** — What event starts it?
3. **outcome** — What must be true afterwards, in business words?
4. **rules** — What are the business rules? Every limit, calculation, condition and permission, with the exact numbers.
5. **data** — What inputs does it take? For each: its type and its lowest and highest allowed value (or its allowed values, or its length).
6. **examples** — Give one worked example that succeeds and one that is refused, with real values.
7. **failures** — For each rule, what exactly happens when it is broken? (the error code, the message, the state) When a request breaks two rules at once, which error is returned?
8. **out of scope** — What is the nearest thing this must NOT do?

Write the answers down as you get them. If the developer cannot answer a
question now, tell them the spec cannot pass the gate until it is answered, and
keep the question open. Never fill the gap with a guess.

### Step 4 — Draft from the template

Copy the block in `references/template.md` to `specs/<slug>.md` and fill every
`<…>` from the interview and the grounding. Choose the slug from the feature
name (kebab-case, no date). If the file exists, add the new requirement to it;
do not overwrite it.

While you fill it:

- **One concern per requirement.** If the title needs "and", split it.
- **One thing per rule and per criterion.** Each limit is its own rule. Each error code has a rule of its own that says when it is returned. Each criterion checks one refusal with one input value, so it becomes one test.
- **Rules carry the values.** Write "The amount is from 0.01 to 50000.00 EUR", not "The amount is validated".
- **Say what, not how.** Name the limit, the error and the state. Do not name a library, a class or a table.
- **Every criterion ends with its rules**, for example `(rules: R1, R3)`, and every rule is checked by a criterion.
- **Never invent a limit.** If the business sets no upper limit, write `min 0` in `## Data`; do not make up a maximum.
- **Use both ends of every range.** For `0.01..50000.00`, an example or a criterion uses 0.01, 50000.00, and one step outside each.
- **At least 2 examples**, and at least one refusal with its exact error.
- **Say which error wins.** With 2 or more error codes, add a rule for a request that breaks several rules at once: the order of the checks, or that any one code may be returned.
- **No vague words**: properly, correctly, gracefully, handles, supports, as needed, etc. Write the value a test can check.

### Step 4a — Lint loop

The lint is your checklist. Run it; it tells you what is missing and how to fix it.

1. Call `mcp__specship__specship_lint` with `{paths: ["specs/<slug>.md"]}`.
2. For each finding, read its `hint` and apply it. When the finding has a
   `question`, ask the developer that question and use the answer. Put all the
   questions of one round in one message, at most 7 questions.
3. Run the lint again. The report ends with a `next` entry: `fixNow` counts
   the errors you can fix alone, `askDeveloper` the ones only the developer
   can answer. While `fixNow` is above 0, fix and lint again. Do not stop.
4. Repeat until there are 0 errors, for at most 5 rounds. If errors remain
   after 5 rounds, stop, show the developer the remaining findings, and ask
   how to proceed.

The spec gate (`mcp__specship__specship_ready`) also lists **values to
confirm**: every number in the Rules and Data that the ticket does not state.
Show that list to the developer and ask them to confirm or replace each value;
never present such a value as given.

The report also gives a depth score from 0 to 100. A finished spec scores 100.
Findings whose code starts with `prop_` are fixed in Step 4b.

### Step 4b — Properties: walk the catalog

Every requirement carries properties; the lint fails one that has none and no
waiver with a reason. Read `references/properties.md` first. Then, per requirement:

0. **Start from the rules and the data.** Every rule in `## Rules` gets a
   property that lists, in `covers`, a criterion citing the rule, and that
   speaks about the rule: its statement or oracle holds the rule's own number
   or code. One broad property ("a refusal changes nothing") does not count
   for the rules whose codes it never names; write one property per rule that
   has its own limit or code. A property that says the code "is one of
   A, B, C" proves none of them: name exactly one code per property. A rule
   that holds a number is a limit and always needs a property; only a rule
   with no number may go on the `examples only:` line. A rule that
   worked examples really cover goes on one line in the requirement:
   `examples only: R5 — <why examples are enough>` (a real reason, 3 words or
   more). Every input in a property's `inputs` is a field of `## Data` and
   takes its bound from there; never invent a bound. In the ledger, every
   EXAMPLE, NOT APPLICABLE and DOES NOT APPLY row needs its own specific
   reason.
1. **Walk the catalog.** Take each rule, each acceptance criterion and each target
   (`implementations:` symbol) through all ten kinds — round-trip, idempotence,
   conservation, invariant, metamorphic, model, monotonic, total, authorization,
   stateful. Do not wait for the word "never" to appear. Keep every relevant
   property the walk finds; there is no limit on their number.
2. **Harvest.** Write the draft to `specs/<slug>.md` so the tools can read it,
   then run `mcp__specship__specship_cli_run` with `{command: "properties", args: ["harvest", "<REQ-ID>"]}` for the numbered signals.
3. **Derive.** Run the discovery prompt (`mcp__specship__specship_cli_run` with `{command: "properties", args: ["prompt", "<REQ-ID>"]}`
   prints it with its inputs) at high thinking effort, and put its PROPERTIES
   into the requirement's `## Properties` block.
4. **Ledger.** `mcp__specship__specship_cli_run` with `{command: "properties", args: ["ledger", "<REQ-ID>", "--write"]}`. It fills every
   row the spec already answers (a criterion a property covers, a rule a
   property reaches). Give each row it left empty in
   `specs/ledgers/<REQ-ID>.yaml` a disposition from the prompt's LEDGER.
5. **Critic.** Run `mcp__specship__specship_cli_run` with `{command: "properties", args: ["prompt", "<REQ-ID>", "--critic"]}` in a FRESH
   context (a subagent, not this conversation) and apply its disputes and
   defects.
6. **Ask.** Show business properties first and ask at most three QUESTIONS.

Only glue code or a copy change gets the waiver `properties: none — <reason>`.

### Step 5 — Review

Run `references/review-checklist.md` against the file. Show the findings as a
short numbered list with line numbers and a suggested fix for each. Apply the
user's choices, then run the lint once more: it must still show 0 errors.

### Step 6 — Hand off

Call `mcp__specship__specship_sync` so the spec enters the graph. Then tell the
user:

```
Wrote specs/<slug>.md — lint: 0 errors, depth score <N>.

Open questions: <none | the questions still unanswered>
Next:
  1. Read the Rules, Data and Examples: they are the contract you approve.
  2. /specship:spec implement <REQ-ID>   (or the spec gate, when started with /specship:start)
```

## When to use the workflow instead of the skill directly

This skill is the **lightweight path** — runs conversationally in your coding agent, no formal approval gates. For team contexts that want the same discipline `spec-implement` enforces, point the user at:

```
mcp__specship__specship_cli_run {command: "workflow", args: ["run", "spec-author", "--input", "DESCRIPTION=..."]}
```

That workflow wraps this same loop with two approval gates — one on the business questions, one before the file is written — plus a lint gate, in a git-worktree-isolated artifact directory. Use it when (a) the spec author is reviewing a teammate's draft, or (b) the team has agreed every new spec gets a written review step.

## Anti-patterns

- **Writing the spec without grounding in code.** The result points at symbols which don't exist. Use `specship_explore` first.
- **Drafting before the interview.** A draft written from a one-liner has no real rules or limits. Ask first.
- **Guessing a limit or an error.** A guessed number becomes a wrong test. Ask the developer.
- **Stopping at the first lint pass.** Fix the findings and run the lint again until there are 0 errors.
- **Specifying the implementation.** "MUST use JWT signed with RS256" is implementation. "MUST be cryptographically tamper-evident with a 24 h TTL" is contract. The skill steers toward contract; review and rewrite if you find yourself naming algorithms.
- **One REQ that does too much.** "MUST handle login, logout, and password reset" is three REQs. Split before drafting.
- **Forgetting the embedded `<!-- id: -->` markers.** Every heading needs one immediately above. Without it `mcp__specship__specship_sync` fails the file with `spec_missing_id`.
- **Reusing an ID already used in the same file.** The later occurrence wins (the store does `INSERT OR REPLACE`), so the earlier heading's content is silently overwritten.
- **Using today's date in the slug.** The date lives in git; the slug should be the feature name (`payment-retry.md`, not `2026-06-18-payment-retry.md`).

## Reference files

The references/ directory is organized by stage:

| File | Stage | What it covers |
|---|---|---|
| `references/template.md` | Step 4 (draft) | The fill-in form: copy it, then fill every slot |
| `references/example.md` | Step 4 (draft) | One finished spec that lints clean and scores 100 |
| `references/format.md` | Step 4 (draft) | Exact markdown the parser accepts |
| `references/quality-rubric.md` | Step 4 (draft) | What makes a good spec |
| `references/gap-questions.md` | Step 3 (interview) | More questions to ask when a rule is still unclear, plus the project invariants |
| `references/properties.md` | Step 4b (properties) | Property format, the ten-kind catalog, discovery and critic prompts, the ledger, the ten lint rules |
| `references/review-checklist.md` | Step 5 (review) | What to scan for before finalizing |

Read the relevant reference before each step. Don't paraphrase from memory — the format file in particular is the parser's contract.

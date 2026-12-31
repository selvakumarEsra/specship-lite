---
description: Intent door — view, list, capture or review ideas, author, fast-path, implement, review, or extend a spec. No arg = the spec funnel; a SPEC_ID = that spec's detail; `idea`/`ideas`/`list`/`new`/`fast`/`design`/`implement`/`review`/`triage`/`behaviour`/`domain` run the matching flow.
argument-hint: "<SPEC_ID> | idea <one-liner> | ideas | list | new <desc> | fast <desc> | implement <ID> | review <ID> | triage <prompt> | behaviour <ID> | domain"
allowed-tools: Read, Edit, Write, Bash, mcp__specship__specship_sync, mcp__specship__specship_lint, mcp__specship__specship_cli_run, mcp__specship__specship_spec, mcp__specship__specship_node, mcp__specship__specship_explore, mcp__specship__specship_search, mcp__specship__specship_link_assert, mcp__specship__specship_link_verify, mcp__specship__specship_drifted, mcp__specship__specship_read, mcp__specship__specship_edit, mcp__specship__specship_steps
---

# SpecShip Spec: `$ARGUMENTS`

> **Fewer approvals.** Read every file you need in one `mcp__specship__specship_read`
> call and make all the edits of a step in one `mcp__specship__specship_edit` call —
> never one file per call. Each call may be a confirmation the developer gives.

> **No shell for this.** Do not run `ls`, `cat`, `mkdir`, `npx` or `specship`
> in the shell. To see what files exist call `mcp__specship__specship_files`;
> to read them call `mcp__specship__specship_read`; to run a `specship`
> command (for example `properties ledger`) call
> `mcp__specship__specship_cli_run`. Writing a file creates its folders.

The **intent door** — one entry for the whole spec lifecycle. Route on the first
token of `$ARGUMENTS`; everything the old `ss-spec*` / `ss-implement` / `ss-triage`
/ `ss-behaviour` / `ss-domain` commands did is reachable here, with no capability
lost.

## Dispatch

- **(no argument)** → call `mcp__specship__specship_spec` with no `spec_id`: the
  project's spec lifecycle funnel (brainstormed ideas → specs → implemented).
- **a bare `SPEC_ID`** (e.g. `REQ-AUTH-005`) → call `specship_spec` with that
  `spec_id`: the body, parent/siblings, and linked code with state. Use this
  before Read-ing the spec file. Jump into linked code via `specship_node`; if
  nothing is linked yet, `specship_explore` on terms from the spec's title.
- **`idea <one-liner>`** → park the thought as an idea brief and return to the
  interrupted work, without breaking flow (see *Idea* below). Append-only: no
  gap-fill questions, no review pass, one confirmation line.
- **`list`** → call `specship_spec` with `list: true`: the flat spec inventory —
  idea briefs, then every document's requirements, each carrying exactly one
  rolled-up status (`authored · in-progress · implemented · verified ·
  needs-attention`), closing with per-status totals (REQ-DOORS-008). ONE call;
  render what it returns — no per-spec follow-up calls, no file reading. For
  pipeline-health rollups use the no-argument funnel instead.
- **`ideas`** → call `specship_spec` with `ideas: true`: the ideas review view —
  exactly the idea-state briefs (parked, unpromoted brainstorms), each showing
  id, title, age since capture, and labels, closing with the promotion hand-off
  (`/specship:spec new <brief-id>`) (REQ-IDEAS-002). ONE call; render what it
  returns as-is — no per-idea follow-up calls, no file reading. An empty lane is
  reported cleanly, not as an error. Promote a listed idea with
  `/specship:spec new <brief-id>`.
- **`new <description>`** → the full, gated authoring loop (see *Author* below).
  Use when the design isn't settled. A first token shaped `brief:<slug>` (a
  parked idea's id) instead opens the **brief-seeded** loop: the interview
  starts pre-filled from that brief and asks only what it leaves open, and the
  written spec points back at the brief. Plain text still opens a blank
  interview — the seeded path is additive.
- **`fast <description>`** → the **fast-path** (see below).
- **`implement <SPEC_ID>`** → run the bundled workflow: call `mcp__specship__specship_cli_run`
  with `{command: "workflow", args: ["run", "spec-implement", "--input", "SPEC_ID=<ID>"]}`
  — it starts in the background and returns the run id (plan → approve →
  implement → verify → link, in an isolated worktree). **If the session is in
  plan mode, exit it first** (present the spec + the workflow's own gates as
  the plan) — the spec IS the plan, the workflow carries its own plan→approve
  gate, and plan mode blocks the workflow launch
  (REQ-DOORS-007). **On a JIRA-bound repo, first pass the Board-first anchor
  gate** (see below) — the resolved issue key is attached to the run as
  `jira: <KEY>` in the spec frontmatter.
- **`review <SPEC_ID>`** → a read-only rubric pass (see *Review* below); no edits.
- **`triage <prompt>`** → the triage flow (route a bug / error / one-line
  enhancement to the existing spec it belongs to and append to it): see below.
- **`behaviour <SPEC_ID>`** → author + run E2E tests from the requirement's
  acceptance criteria; see below.
- **`domain`** → capture a human-confirmed domain fact; see below.
- **any other free text** (not empty, not a `SPEC_ID`, not a known sub-route
  verb — the known verbs are `idea`, `ideas`, `list`, `new`, `fast`,
  `implement`, `review`, `triage`, `behaviour`, `domain`, so `idea …` routes to
  the capture flow above and `ideas` to the review view, never reaching this
  disambiguation — REQ-IDEAS-001.A6, REQ-IDEAS-002.A5)
  → don't fall through to undefined behaviour. Ask **one** clarifying
  question offering `new`, `fast`, and `triage`, **leading with an inferred
  recommendation** from the input's shape: error-log-shaped input (a stack
  trace, `file:line`, an exception/failure message) → recommend `triage`;
  feature-shaped input (a capability the user wants) → recommend `new` (or
  `fast` if it reads as a quick, settled change). Route to the chosen sub-route
  once answered. The no-argument funnel and bare-`SPEC_ID` detail behaviours
  above are unchanged.

## Idea (`idea <one-liner>`)

The **five-second capture verb** (REQ-IDEAS-001). An idea arrives mid-flow; park
it and get back to what you were doing. This path is deliberately dumb — **no
brainstorm, no gap-fill questions, no diverge, no Post-write review** (those are
for authoring; parking is not authoring). Enrichment is what promotion
(`new <brief-id>`) is for.

**This path SKIPS both authoring gates below.** It does *not* run the "Plan mode
at the write/hand-off boundary" exit dance and it does *not* run the "Post-write
review" pass — capture is append-only. (If the session happens to be in plan
mode, exit it only so the one `Write` can land, nothing more — there is no plan
to present; the whole point is not to interrupt.)

Steps:

1. **Empty guard (A5).** If the one-liner is empty (bare `idea`, or only
   whitespace), **write nothing** — print the one-line usage hint
   `Usage: /specship:spec idea <one-liner>` and return. No file, no sync.
2. **Label prefix (A3).** If the one-liner begins with a bare `word:` prefix
   (a single leading word immediately followed by a colon, e.g.
   `idea perf: cache the snapshots`), take that word as the **label** and the
   remainder (trimmed) as the one-liner. Match only a single leading
   `^(\w+):\s*` — `we should: cache X` has no label (its first word isn't
   colon-terminated). If stripping the label leaves an empty remainder, fall
   back to the empty guard (A5).
3. **Slug.** Kebab-case the one-liner (lowercase, non-alphanumeric → `-`,
   collapse repeats, trim `-`), truncated to a sane length. If
   `specs/<slug>/brief.md` already exists, append `-2`, `-3`, … until the path
   is free — never overwrite an existing brief.
4. **Grounding (A4), opportunistic — never blocking.** If the current
   conversation already makes the code under discussion obvious (files just
   read/edited, symbols named in the exchange), record them as a `## Grounding`
   body section of `file:symbol` / `file` bullets so future review can
   re-ground. If nothing is clearly in scope, **skip it silently** — absence of
   context never blocks or delays capture. Do **not** go search for grounding.
5. **Write the brief (A1).** `Write` `specs/<slug>/brief.md`:
   ```markdown
   ---
   slug: <slug>
   created: <YYYY-MM-DD>   # today, from `date +%F`
   label: <label>          # only when a prefix label was parsed (A3)
   ---
   # <one-liner>

   <one-liner>

   ## Grounding            # only when step 4 captured something (A4)
   - <file>:<symbol>
   ```
   There is **no `spec:` key** — a brief without one reconciles to the `idea`
   state, so it indexes as an `idea`-state `brief:<slug>` on the next sync (A1).
6. **Sync + confirm (A2).** Call `mcp__specship__specship_sync`, then print exactly **one**
   confirmation line naming the brief — e.g. `Parked as brief:<slug>.` — and
   return to the interrupted work. Ask nothing.

## Plan mode at the write/hand-off boundary (every authoring path)

Plan mode is fine — even natural — for the authoring *conversation* (the
diverge phase is read-only exploration). But the moment the human confirms,
plan mode has served its purpose: **exit it before the confirmed `Write` of
`specs/<slug>.md`, and before launching `implement`** (REQ-DOORS-007). The
human's confirmation inside this flow is the approval plan mode was waiting
for; staying in plan mode past it just blocks the write and stalls the
hand-off. Don't re-plan the spec in the exit — the spec is the plan.

## Author (`new <description | brief:<slug>>`)

The gated authoring loop, run conversationally — diverge, then formalize. Write
NOTHING to disk until the human explicitly confirms.

**Seeded from a brief (`new brief:<slug>`).** A first token shaped `brief:<slug>`
means this is the promotion of a parked idea, not a blank author. This path is
purely additive — a plain description still falls straight to the loop below
(A4). When the argument is `brief:`-shaped:

- **Resolve** the brief first: call `specship_spec` with `spec_id:
  "brief:<slug>"` (or `Read specs/<slug>/brief.md`).
- **Not found (A3):** if `specship_spec` reports no such brief, **stop** — print
  a one-line not-found notice pointing at `/specship:spec ideas` to browse the
  parked ideas (and offer plain `new <description>`). Never fall through to a
  blank interview.
- **Found (A1):** treat the brief's problem statement, evidence, and code
  grounding as **already-answered** interview inputs. Pre-fill step 1's
  scope/ground and step 2's diverge from the brief, and interview **only** on
  what the brief leaves open (UX, edge cases, non-goals). Still run
  `specship_explore` on the brief's terms in step 1 — the brief's captured
  grounding may be stale.

Then run the loop below, skipping every question the brief already answers; on
the write (step 3) the spec points back at the brief so the funnel promotes it.

1. **Scope + ground.** Confirm it's one feature area (refuse "spec the whole
   app"). Call `specship_explore` on terms from the description to find where
   similar features live and which files the work will touch.
2. **Business interview, then diverge.** Ask the developer about the business
   before you draft, at most 7 questions in one message, in this order:
   **actor** (who uses it), **trigger** (what starts it), **outcome** (what
   must be true afterwards), **rules** (every limit, calculation, condition
   and permission, with exact numbers), **data** (each input with its lowest
   and highest allowed value), **examples** (one success and one refusal, with
   real values), **failures** (the exact error for each broken rule), **out of
   scope**. Skip a question the description or the brief already answers.
   Never invent a business rule or a limit: ask. When the design itself is
   open, propose 2–3 approaches with trade-offs and lead with a recommendation.
3. **Draft + write.** On confirmation, `Write` `specs/<slug>.md` in the
   depth format (*Depth format* below): frontmatter (id/title/owner/priority
   and `depth: full`), `<!-- id: -->` markers above every document and
   requirement heading, an RFC-2119 keyword per requirement title, one concern
   per requirement, then `## Intent`, `## Rules`, `## Data`, `## Examples`,
   and `## Acceptance` with `.A<N>` bullets that each end `(rules: R<n>)`.
   Never write `[needs review]`: an open point is a question for the
   developer. Declare code and
   test evidence in the two link blocks (**REQ-REVINT-001**) — same
   `path:Symbol` bullet syntax, one block per requirement:
   ```markdown
   implementations:
     - src/auth/session.ts:refreshSession

   verifies:
     - __tests__/session.test.ts:refreshesAnExpiredSession
   ```
   `implementations:` records the code that realizes the requirement;
   `verifies:` records the test that proves it and is the ONLY thing that
   creates a `tests`-kind link — the evidence a requirement needs to reach the
   `verified` state. Both blocks take `path:Symbol` bullets; a bare path
   creates no link. The `Symbol` must be a **real symbol in the file** — an
   `it(...)`/`describe(...)` title is a string, not a symbol, so a linkable
   test is a **named function** handed to `it()`
   (`it('… (REQ-X.A1)', refreshesAnExpiredSession)`), which is the convention
   the repo's own specs use. When the tests don't exist yet, omit `verifies:`
   and say so explicitly at the hand-off rather than leaving it silently
   absent.
   **Seeded from a
   brief:** the frontmatter MUST also carry `brief: <brief-slug>/brief.md` — the
   value is relative to the spec file's own directory, so a spec at
   `specs/<slug>.md` names `<brief-slug>/brief.md` (A2). After the step-4 sync,
   the funnel's brief↔spec reconciliation flips that brief to `specified` and it
   drops out of the `ideas` view automatically — no extra bookkeeping.
4. **Lint loop, sync, review:** run the *Lint loop* below until the spec has
   0 errors, call `mcp__specship__specship_sync`, then run the shared
   **Post-write review** (see below) — it is automatic, not optional. Then
   hand off with `/specship:spec implement <ID>`.

(If the **spec-author** skill is already loaded in this session, follow its
loop: it has the fill-in template and a finished example. If it is not, do NOT
look for its files on disk and do not guess a path: this inline flow is
complete on its own.)

## Depth format (every spec you write)

A new spec declares `depth: full` in its frontmatter. Each requirement then
carries these sections, whose headings need no id:

```markdown
<!-- id: REQ-PAY-014 -->
## A customer MUST be able to move money between two of their own accounts

## Intent
- actor: a signed-in retail customer
- trigger: the customer confirms a transfer
- outcome: the amount has left the source and arrived in the destination, once
- out of scope: transfers to another customer

## Rules
- R1: The amount is from 0.01 to 50000.00 EUR.
- R2: A refused transfer changes no balance and returns `AMOUNT_OUT_OF_RANGE`.

## Data
- amount: decimal; 0.01..50000.00; 2 dp; EUR

## Examples
- E1 (R1): given a source of 100.00; when the customer transfers 0.01; then the source is 99.99
- E2 (R1, R2): given a source of 100.00; when the customer transfers 50000.01; then it is refused with `AMOUNT_OUT_OF_RANGE`

## Acceptance
<!-- id: REQ-PAY-014.A1 -->
- A transfer of 0.01 and a transfer of 50000.00 each succeed (rules: R1)
<!-- id: REQ-PAY-014.A2 -->
- A transfer of 0.00 or of 50000.01 is refused with `AMOUNT_OUT_OF_RANGE` (rules: R1, R2)
```

- **Rules carry the values.** Each rule states its exact numbers, names or states.
- **Every input has a domain**: `lowest..highest` for a number, `length a..b`
  for a string, `a | b | c` for an enum. With no input, write `- none — <reason>`.
- **Every rule is checked by a criterion**, and every criterion ends with its rules.
- **Both ends of every range** appear in an example or a criterion.
- **At least 2 examples**, one of them a refusal with its exact error.
- **One thing each.** One limit per rule; each error code has a rule of its own; one refusal per criterion; one error code per property.
- **Two or more error codes need a rule that says which one wins** when a request breaks several rules at once.
- **Every rule is reached by a property** (through a criterion the property covers), or is named on a line `examples only: R5 — <why examples are enough>`.
- **Property input bounds are copied from `## Data`.**

## Lint loop (every authoring path)

1. Call `mcp__specship__specship_lint` with `{paths: ["specs/<slug>.md"]}`.
2. For each finding, apply its `hint`. When the finding has a `question`, ask
   the developer that question and use the answer; put the questions of one
   round in one message, at most 7.
3. Run the lint again. The report's `next` entry says what to do: while its
   `fixNow` is above 0, fix those findings and lint again — do not stop.
   Repeat until there are 0 errors, for at most 5 rounds.
4. If errors remain after 5 rounds, stop and show the developer what is left.

The report's depth score runs from 0 to 100; a finished spec scores 100.

## Review (`review <SPEC_ID>`)

Read-only — do NOT modify the file. Fetch the spec (`specship_spec`), verify each
`implementations:` path exists (`specship_node`), run `mcp__specship__specship_lint` on the
spec's file for the mechanical half, then walk the rubric and output
a numbered findings list grouped **STRUCTURAL** (the lint's findings: embedded id
markers, no stranded ids, unique ids, valid frontmatter, valid
`implementations:`, every requirement has acceptance criteria, the depth
findings (`depth_…`: intent, rules, data, examples and their traceability), plus test-evidence
declared via `verifies:` or explicitly deferred), **QUALITY**
(RFC-2119 keywords, no weasel words, no implementation leak, testable acceptance,
one concern per REQ, failure-path coverage), **HYGIENE** (owner/priority set, no
stale `[needs review]`/TODO). End with a one-line verdict.

## Post-write review (automatic, every authoring path)

The uniform review backstop — **no spec reaches disk unreviewed**. After **any**
authoring path (`new`, `fast`) has written a spec and synced it with
`mcp__specship__specship_sync`, run the same rubric pass automatically. This is not a separate interview
and not the opt-in `review <SPEC_ID>` route; it always runs, once, on the
just-written spec:

1. **Call `mcp__specship__specship_lint` with `{paths: ["<path-to-the-new-spec>"]}`** — the structural pass is
   mechanical, not a mental scan (REQ-AUTHG-003.A1). It reports duplicate ids,
   headings with no id marker, `.A<N>` ids whose parent requirement is missing,
   requirements with zero acceptance criteria, bare-path link bullets, and
   leftover `[needs review]` markers. The tool returns the findings as JSON.
2. **Every error-severity lint finding is fixed or blocks.** Fix
   automatically where the fix is unambiguous (id markers, frontmatter, a
   `path:Symbol` bullet that lost its symbol, a missing `(rules: R<n>)` tag),
   follow each finding's `hint`, ask the developer each `question`, then
   re-run the lint and re-`sync`. Do not hand off a spec that still lints with errors — say what is
   unfixable and stop. Lint *warnings* are advisory: mention them, don't block.
   Test evidence is part of this check (REQ-REVINT-001.A2): every requirement
   either declares `verifies:` with `path:Symbol` bullets, or the deferral is
   stated out loud in the review output. Silence is a finding, not a pass.
3. Walk the **QUALITY / HYGIENE** halves of the rubric defined in *Review* above
   — the judgement calls the lint cannot make (is the criterion testable, is
   there one concern per REQ, is an implementation detail leaking).
4. For **QUALITY findings that would change implementation behaviour** (a vague
   or untestable acceptance criterion, a leaked implementation detail, a missing
   failure path), surface them as **one** proceed/adjust prompt — apply the
   adjustments or proceed as-is on the user's call. No extra gap-fill interview.
5. HYGIENE nits are noted in passing; they don't block the hand-off.

This is what enforces REQ-DOORS-002.A3 ("speed does not sacrifice correctness")
for the fast-path rather than leaving it aspirational.

## JIRA offer (automatic, every authoring path — REQ-JIRAPUB-003)

After the Post-write review completes, **when the JIRA integration is
configured** (the `specship_jira_*` tools are present and not returning the
"not configured" pointer), offer **exactly one** prompt:

> Create a JIRA Story for this spec? (its acceptance criteria become Sub-tasks)

- **Yes** → call `specship_jira_publish` with the new requirement's `spec_id`
  (pass `project` only if the user names one; the configured default applies
  otherwise). Relay the result — the created key, Sub-task count, and the
  updated spec path — and note that commits for this spec should be prefixed
  with the key (`PROJ-123: …`). The publish writes `jira_issue:` into the
  spec's frontmatter, which is what wires branch naming, PR linkage, and
  tracking automatically.
- **No** → proceed to the implement hand-off unchanged; write nothing to JIRA.
- **JIRA not configured** → skip this section entirely — no prompt, no
  mention (REQ-JIRAPUB-003.A1).

## Board-first intake gate (bound repo, REQ-JIRATEAM-006)

When the repo carries a `jira` binding in `specship.config.json`, the JIRA
offer above is **not optional** — a new spec MUST be created in JIRA under
an epic before the authoring flow reports done. Resolve the epic in this
order:

1. Spec frontmatter `epicKey:` — if the draft already carries one, use it.
2. Binding default `jira.epicKey` in `specship.config.json` — use it and
   record it into the spec frontmatter.
3. Offer to pick from the project's open epics (007 supplies the menu). Once
   picked, write the chosen `epicKey:` into the spec frontmatter.

Then publish. The published Story is parented under that epic, and the
result is stamped into the spec's frontmatter (`jira_issue`, `epicKey`,
`jira_fingerprint`).

**Refusal (A3).** On a bound repo with no resolvable epic and the user
declines to pick, **do NOT create an unanchored Story**. Print exactly:

> Refusing to create a JIRA Story without an epic anchor. Set `jira.epicKey`
> in `specship.config.json` (the committed binding) or pick an epic — I
> won't create an unanchored Story.

**Unbound repo (A5).** No binding → the intake gate does not apply. The
plain JIRA offer above still runs when JIRA is user-level configured.

**Re-publish (A4).** A later re-publish (from `auto-publish` on `sync`, or a
manual re-publish) NEVER re-parents a live Story. If the spec's frontmatter
`epicKey` differs from JIRA's live parent, SpecShip logs a `reparent_skipped`
warning and leaves JIRA untouched — moving a Story between epics is a JIRA
UI action, not a SpecShip side effect.

## Fast-path (`fast <description>`)

For a solo dev who wants to record intent and move, **without** the brainstorm /
gap-question interview (REQ-DOORS-002):

1. **Ask exactly two questions before drafting** (REQ-AUTHG-003.A2) — the floor
   the fast-path never goes below, because guessing either answer produces a
   spec that specifies only the happy path and has no stated boundary:
   - What is the **primary failure mode** — the way this most plausibly goes
     wrong in production?
   - What is the **primary non-goal** — the nearest thing this explicitly does
     not do?

   Put both in one message, accept terse answers, and ask nothing else. The
   failure-mode answer becomes a negative-path acceptance criterion; the
   non-goal answer becomes the document's non-goals line. If the user declines
   to answer, say what you are assuming for each and draft on.
2. Ground briefly with `specship_explore` on terms from the description (one call).
3. Draft a complete spec in memory in the *Depth format* above — frontmatter
   (id/title/owner/priority and `depth: full`), `<!-- id: -->` markers above
   every document and requirement heading, an RFC-2119 keyword per requirement,
   `## Intent`, `## Rules`, `## Data`, `## Examples`, and `## Acceptance` with
   `.A<N>` bullets (happy + failure) that each end `(rules: R<n>)`. Take
   structure and wording from the description; never invent a limit, a rule or
   an error — the lint loop returns the `question` to ask for each one that is
   missing. Include both link
   blocks —
   `implementations:` for the code and `verifies:` for the test evidence, each a
   list of `path:Symbol` bullets naming a real symbol — for a test, a named
   function passed to `it()` (**REQ-REVINT-001**). `verifies:` is what creates
   the `tests`-kind link that gates promotion to `verified`; speed is no reason
   to skip it. If the tests aren't written yet, omit the block and name the gap
   in the hand-off line — never leave test evidence silently missing.
4. `Write` it to `specs/<slug>.md` and tell the user the path.
5. Run the *Lint loop* above until there are 0 errors, call
   `mcp__specship__specship_sync`, then run the shared **Post-write review** (below) — it is
   part of the single guided step, so speed doesn't skip the backstop. Then hand
   off with `/specship:spec implement <ID>` when ready.

The fast-path still produces a well-formed spec that indexes cleanly and is ready
for implementation + linking — it trades the interview for speed, not correctness.

## Triage (`triage <prompt>`)

Triage is the **single intake for anything broken** — the user can't be expected
to know whether their failing behaviour is a "bug" (append a criterion) or "drift"
(a stale spec↔code link); triage decides.

Classify the input (bug / error log / enhancement). Retrieve candidates: prose →
`specship_spec` with a `query`; an error log → parse the `file:line`/symbol →
`specship_explore`/`specship_node` → the owning requirement. Present the ranked
match + recommended target.

**Before proposing an append, consult the drift queue** (`specship_drifted`): if
the matched spec has links in the `drifted` or `broken` state, its real problem is
a stale link, not a missing criterion — recommend the gate door's fix flow,
`/specship:check fix <SPEC_ID>`, instead of appending. When the matched spec's
links are healthy, proceed with the append:

**Preview the exact diff → confirm** (offer edit / new-spec / cancel), then append
a new requirement (new concern) or a new `.A<N>` acceptance criterion (a regression
an existing requirement should have covered), auto-deriving the next
collision-checked id, and `specship_link_assert` it. When nothing clears the match
floor, say so and offer `/specship:spec new` instead — never auto-create. Write
nothing until confirmed.

## Behaviour tests (`behaviour <SPEC_ID>`)

Pull the requirement's acceptance criteria and its behaviour surface
(`specship_spec` with `spec_id` + `behaviour_surface: true` → UI tier / backend
tier). For **each** acceptance criterion, author a Playwright test when a UI
exists and/or a backend test, mirroring the repo's existing test conventions.
**Honour the surface's test-shape classification (REQ-QGATE-001):** a criterion
marked `[invariant]` is authored as a **property-based test** with the framework
the surface names — Hypothesis (`@given` + strategies) on a Python backend,
fast-check on TypeScript/JavaScript — generating inputs and asserting the
stated property, never a single hard-coded example. Criteria marked
`[example]` stay concrete example tests.
**Contract-fuzz leg (REQ-QGATE-003):** when the surface marks the spec
route-backed, it emits a Schemathesis command scoped to the linked routes.
Fill in the OpenAPI schema ref, show the command for review (staging only —
never run it silently), and record the outcome via `specship_link_verify`
(fail → result "fail" with the failing case as reason). The fuzz run never
mints `tests`-kind links.
**Preview the files → confirm → write**, then `specship_link_assert … kind:tests`
at the `.A<N>`, run the suite, and `specship_link_verify` each (pass→verified,
fail→broken; a suite that can't run is reported unrun, never marked broken).

## Domain fact (`domain`)

Call `mcp__specship__specship_cli_run` with `{command: "domain-gaps", args: ["--json"]}` for the real undocumented entities/specs, ask
targeted per-type questions, and **only on explicit confirmation** `Write` a
`domain`-kind fact under `specs/domain/` (frontmatter `id: DOM-<AREA>-NNN`,
`type:` one of term/rule/decision/constraint, linked via `depends_on`/`parent_id`).
Then call `mcp__specship__specship_sync`.

## Board-first anchor gate (REQ-JIRATEAM-007)

On a JIRA-bound repo, **every work-creating flow** — `implement`, `fast`,
`triage`-that-writes, and any external `start` — first resolves a JIRA anchor
before the workflow launches. Read-only routes (`list`, `ideas`, `review`,
bare `SPEC_ID` detail, `domain`) are **never** gated.

Steps for the gate:

1. Call `mcp__specship__specship_jira_anchor` (or `resolveWorkAnchor` via the
   library). Pass `issue_key` when the user typed one; otherwise pass
   `picked_issue_key` when the caller has just picked one from
   `specship_jira_issues`; otherwise omit both.
2. **`unbound`** → the repo has no JIRA binding. Proceed unchanged.
3. **`anchored`** → attach the returned key to the spec's frontmatter as
   `jira: <KEY>` (if not already present) and pass it into the existing
   pick→spec→implement pipeline.
4. **`refused`** → print the tool's refusal verbatim (it already lists the
   pickable epic-scoped work when applicable) and **exit** — do not start
   the workflow. The fix is named (either `jira.epicKey` in
   `specship.config.json` or a `specship_jira_pick <KEY>`).

**CI-publish repos (REQ-MULTIDEV-005).** When `specship.config.json` sets
`jira.publishFrom: "ci"`, JIRA issues are created only by CI on the publish
branch (`jira.publishBranch`, default `main`) after merge. Pass the spec's
frontmatter `epicKey` as `epic_key` to `specship_jira_anchor`: an epic-only
anchor (spec `epicKey` or the binding's `jira.epicKey`) then returns
`anchored` with source `epic-pending-ci` and no issue key — proceed with the
workflow, do not write a `jira:` key, and tell the user the spec stays
pending CI publication. With no epic anchor at all it is still refused.

Note: `explore`, `search`, `callers`, `callees`, `impact`, `status`,
`coverage`, and `track` are read-only retrieval and are NOT gated.

## After editing code for a spec

Call `mcp__specship__specship_link_assert` before reporting done — idempotent, and
it supersedes the `// @implements REQ-X` comment backstop.

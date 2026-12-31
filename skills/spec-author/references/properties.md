# Properties — format, catalog, discovery and ledger

Every requirement carries properties. A property is a statement that must hold
for EVERY valid input, not one example. It is written, reviewed and linted in the
spec before any code exists, and it is a spec node with its own `.P<N>` id.

The single exit is a waiver with a reason. Write it in the requirement's body,
or once in the spec's frontmatter to cover every requirement in the file:

```markdown
properties: none — copy change only; no input domain to quantify over
```

A waiver with no reason is not a waiver: `mcp__specship__specship_lint` still reports `prop_missing`.

## Format

A `## Properties` block sits beside `## Acceptance`. Like `## Acceptance` it
needs no id. Each property is an id-marked bullet; its first line is the
statement, its indented `field: value` lines are the fields.

```markdown
## Properties
<!-- id: REQ-PAY-014.P1 -->
- For every accepted transfer, total debits equal total credits plus the fee.
  kind: conservation
  target: src/main/java/com/bank/pay/TransferService.java:TransferService.execute
  inputs: amount 0.01..1e9 at 2 dp; currency in supported set; two distinct open accounts
  oracle: sum(debits) == sum(credits) + fee
  covers: A1, A3
  tags: business
  sources: S2, S7
```

| Field | Meaning | Why it is required |
| --- | --- | --- |
| Statement | One universally quantified sentence in business words | The reviewer approves this line |
| `kind` | One entry from the catalog below | Picks the test shape and the generator pattern |
| `target` | `path:Symbol` of the function or flow entry point under test; `new:path:Symbol` for code not yet written | Makes "hits the correct function" checkable |
| `inputs` | The generator domain, with bounds and preconditions, clauses separated by `;` | Stops both trivial inputs and inputs the system would reject |
| `oracle` | What must hold, stated without re-running the target's own logic | Stops tautologies |
| `covers` | The acceptance criteria this property proves (`A1, A3`) | Feeds evidence coverage |
| `tags` | `business` for a property a product owner should read first | Listed first at approval |
| `sources` | The signal ids (S1..Sn) the property came from | Traces the property to its clue |

A `stateful` property adds `model` (the simple state it tracks) and `commands`
(the operations to sequence).

## The catalog

Walk every criterion and every target against all ten kinds — do not wait for
the word "never" to appear.

| Kind | Shape | Typical banking use |
| --- | --- | --- |
| `round-trip` | decode(encode(x)) equals x | Message mapping, serialisation, encryption |
| `idempotence` | Applying twice equals applying once | Retried payment instructions, upserts |
| `conservation` | A total is unchanged by the operation | Ledger postings, balance transfers |
| `invariant` | A condition holds after every call | Balance never below the limit |
| `metamorphic` | A known change to input gives a known change to output | Pagination, sort order, fee tiers |
| `model` | Output equals a simple reference implementation | Interest and fee calculators |
| `monotonic` | More of an input never gives less of an output | Tiered pricing, risk scores |
| `total` | Every input in the domain returns a valid result or a declared error | Validators, parsers |
| `authorization` | No input lets a role reach data outside its scope | Entitlement checks |
| `stateful` | A random sequence of commands keeps a model and the system in agreement | Account lifecycle, workflow states |

The framework follows the target's language: jqwik for Java, fast-check for
TypeScript and React, Hypothesis for Python, rapid for Go. `mcp__specship__specship_ready`
lists each property with its framework, a suggested test name and a generator.

## Discovery, in five steps

Walk every criterion and every target through all ten kinds and keep every
relevant property the walk finds. There is no limit on their number: never
trim properties to shorten the list. Merge only true duplicates (same target,
kind and oracle).

1. **Harvest.** `mcp__specship__specship_cli_run` with `{command: "properties", args: ["harvest", "<REQ-ID>"]}` lists numbered signals
   S1..Sn from the spec, the linked domain facts and (with an index) the code
   of the targets. Deterministic; no model.
2. **Derive.** `mcp__specship__specship_cli_run` with `{command: "properties", args: ["prompt", "<REQ-ID>"]}` prints the discovery
   prompt below with its inputs gathered. Run it at high thinking effort.
3. **Ledger.** `mcp__specship__specship_cli_run` with `{command: "properties", args: ["ledger", "<REQ-ID>", "--write"]}` writes
   `specs/ledgers/<REQ-ID>.yaml` with every required row; fill each one.
   `mcp__specship__specship_cli_run` with `{command: "properties", args: ["ledger", "<REQ-ID>"]}` lists the rows still open.
4. **Critic.** `mcp__specship__specship_cli_run` with `{command: "properties", args: ["prompt", "<REQ-ID>", "--critic"]}` prints the critic
   prompt with the ledger. Run it in a fresh context — not the one that wrote
   the properties — and apply what it finds.
5. **Developer.** Business properties are shown first at approval, with at
   most three questions the inputs could not answer.

### The discovery prompt

```text
ROLE
You derive correctness properties for ONE requirement.
A property is a statement that must hold for EVERY valid input, not one example.
Your goal is completeness: no rule in the spec or the code may be left without
a property, an example test, or a written reason.

INPUTS (already gathered; do not search again unless a symbol is missing)
REQUIREMENT   id, text (intent, RULES R1..Rn, DATA, examples), acceptance criteria
TARGETS       source and signature of each implementation symbol
SIGNALS       numbered list S1..Sn, each with a kind and a location
DOMAIN FACTS  business rules and constraints for this area
CATALOG       round-trip, idempotence, conservation, invariant, metamorphic,
              model, monotonic, total, authorization, stateful

METHOD  Do the passes in order. Write each pass before starting the next.

Pass 1  CRITERIA
  Rewrite each criterion as: for every <input> such that <precondition>,
  <outcome>. If it cannot be generalised, mark it EXAMPLE and say why.

Pass 1b RULES
  Take each rule R1..Rn of the requirement in turn. Write the property that
  must hold for every input the rule speaks about, or EXAMPLE + one reason.
  Never skip a rule.

Pass 2  TARGETS
  For each target, go through the CATALOG one kind at a time.
  For each kind write: APPLIES + draft property, or DOES NOT APPLY + one reason.
  Never skip a kind.

Pass 3  SIGNALS
  For each signal S1..Sn write exactly one disposition:
  PROPERTY <draft> | COVERED BY <property> | EXAMPLE | NOT APPLICABLE <reason>.
  Every signal appears once.

Pass 4  BUSINESS
  Put the code aside. Ask what the business would call a disaster here:
  money created or lost; a limit or cut-off exceeded; one customer seeing
  another's data; an action applied twice; a required step skipped; a change
  with no audit record; totals that do not reconcile; a state that cannot be
  left; a rounding gain; an approval by the wrong role.
  Write one property for each disaster this requirement could cause.
  Tag each one BUSINESS and state it in business words.

Pass 5  SEQUENCES
  Take operations in pairs: swapped order, repeated, interleaved, undone,
  retried after failure. Where state is kept, write stateful properties with
  a model and a command list.

Pass 6  MERGE
  Merge duplicates (same target, kind and oracle); keep the stronger statement.
  Do not drop a property because it looks obvious or hard to test.

RULES
- Properties come from the spec and domain facts, not from what the code does
  today. If code and spec disagree, write what the spec says and flag CONFLICT.
- The oracle must not call the target to compute the expected value.
- Inputs need real bounds taken from DATA or from signals. Copy each bound
  as the spec writes it. If no bound exists, write QUESTION; do not guess one.
- Do not invent business rules. A rule you suspect but cannot find in the
  inputs is a QUESTION for the developer. At most three, most valuable first.
- There is no upper limit on the number of properties.

OUTPUT  exactly these four parts
1. PROPERTIES in the spec format: statement, kind, target, inputs, oracle,
   covers, tags, sources (the signal ids it came from).
2. LEDGER: every criterion, every target x kind, every signal, with its
   disposition.
3. QUESTIONS (0 to 3).
4. CONFLICTS (code against spec).
```

### The critic prompt

```text
ROLE
You are the critic for ONE requirement's properties. You did not write them.
Assume they are incomplete and find where.

INPUTS (the same inputs the author had, plus the author's output)
REQUIREMENT   id, text (intent, RULES R1..Rn, DATA, examples), acceptance criteria
TARGETS       source and signature of each implementation symbol
SIGNALS       numbered list S1..Sn, each with a kind and a location
DOMAIN FACTS  business rules and constraints for this area
CATALOG       round-trip, idempotence, conservation, invariant, metamorphic,
              model, monotonic, total, authorization, stateful
PROPERTIES    the properties the author wrote
LEDGER        every criterion, target x kind and signal, with its disposition

METHOD
1. DISPUTES  Read every DOES NOT APPLY and NOT APPLICABLE row. List each one
   you disagree with, say why in one line, and draft the property it should
   have been.
2. DEFECTS   For each target, name three defects that no listed property
   would catch: a wrong result that every oracle still accepts. Draft a
   property for each one.
3. CHECK     For each drafted property, give the ledger row it fills.

RULES
- Do not restate properties that already exist.
- The oracle must not call the target to compute the expected value.
- Inputs need real bounds taken from DATA or from the signals; otherwise write QUESTION.
- Do not invent business rules; a suspected rule is a QUESTION.

OUTPUT  exactly these three parts
1. DISPUTES: row, reason, drafted property.
2. DEFECTS: target, defect, drafted property (three per target).
3. LEDGER CHANGES: each row that changes, with its new disposition.
```

## The ledger

One YAML file per requirement. Every criterion, every target against every
catalog kind, and every harvested signal gets exactly one disposition:
`PROPERTY <Pn>`, `APPLIES <Pn>`, `COVERED BY <Pn>`, `EXAMPLE`,
`NOT APPLICABLE <reason>` or `DOES NOT APPLY <reason>`. A row naming a property
the requirement does not declare, or a "not applicable" with no reason, is
still open.

```yaml
requirement: REQ-PAY-014
criteria:
  A1: PROPERTY P1
  A2: EXAMPLE — one fixed cut-off date
targets:
  src/main/java/com/bank/pay/TransferService.java:TransferService.execute:
    round-trip: DOES NOT APPLY — no inverse operation
    idempotence: APPLIES P2
    conservation: APPLIES P1
    # … one row per catalog kind
signals:
  "spec:number:REQ-PAY-014.A1:0.01..1e9": COVERED BY P1
critic:
  - notes from the critic pass (not checked)
```

Code signals are required rows only when the project is indexed.

## The eleven lint rules

`mcp__specship__specship_lint` and the readiness gate run them. An error blocks approval.

| Rule | Fails when | Severity |
| --- | --- | --- |
| `prop_missing` | A requirement has no property and no waiver | Error |
| `prop_ledger_incomplete` | A criterion, a target-and-kind pair or a harvested signal has no disposition | Error |
| `prop_business_missing` | Targets touch money, entitlements or lifecycle state and no property is tagged `business` | Error |
| `prop_business_ruled_out` | No property is tagged `business` and the ledger marks every such signal `DOES NOT APPLY` with a reason; the developer confirms it at approval 1 | Warning |
| `prop_target_unresolved` | `target` matches no symbol or more than one, and is not marked `new:` | Error |
| `prop_target_unrelated` | `target` is neither in the requirement's `implementations:` nor within two call hops of one | Error |
| `prop_inputs_missing` | No domain is given, or a numeric or string input has no bounds | Error |
| `prop_oracle_tautology` | The oracle calls the target with the same arguments on both sides, or restates the statement (`f(f(x)) == f(x)` is fine) | Error |
| `prop_kind_unknown` | `kind` is outside the catalog, or `stateful` lacks `model` and `commands` | Error |
| `prop_uncovered_invariant` | A criterion classified as an invariant has no property covering it | Error |
| `prop_duplicate` | Two properties share target, kind and oracle | Warning |

Without an index, the graph rules shrink: a target only has to name a file that
exists, the two-hop check is skipped, and `prop_business_missing` cannot fire.

/**
 * The discovery and critic prompts (PROP-DOC, REQ-PROP-010).
 *
 * The discovery prompt is written as ordered passes with a fixed output,
 * because a smaller model follows a procedure more reliably than a principle.
 * The critic runs in a fresh context with the same inputs plus the ledger.
 * `skills/spec-author/references/properties.md` carries both texts word for
 * word; a test keeps them in step.
 */

import { PROPERTY_CATALOG, PROPERTY_KINDS } from './catalog';
import type { Signal } from './harvest';

export const DISCOVERY_PROMPT = `ROLE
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
4. CONFLICTS (code against spec).`;

export const CRITIC_PROMPT = `ROLE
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
3. LEDGER CHANGES: each row that changes, with its new disposition.`;

export interface PromptInputs {
  requirementId: string;
  requirementText: string;
  criteria: Array<{ id: string; text: string }>;
  targets: Array<{ target: string; signature?: string; source?: string }>;
  signals: Signal[];
  domainFacts: Array<{ id: string; title: string; body?: string }>;
  /** Existing properties (for the critic). */
  properties?: string;
  /** The ledger YAML (for the critic). */
  ledger?: string;
}

function inputsBlock(i: PromptInputs): string {
  const out: string[] = [];
  out.push('REQUIREMENT');
  out.push(`${i.requirementId}: ${i.requirementText}`.trim());
  out.push('ACCEPTANCE CRITERIA');
  for (const c of i.criteria) out.push(`  ${c.id}: ${c.text}`);
  out.push('');
  out.push('TARGETS');
  if (i.targets.length === 0) out.push('  (none declared — use new:path:Symbol for code not yet written)');
  for (const t of i.targets) {
    out.push(`  ${t.target}${t.signature ? `  — ${t.signature}` : ''}`);
    if (t.source) {
      out.push('  ```');
      for (const l of t.source.split(/\r?\n/)) out.push(`  ${l}`);
      out.push('  ```');
    }
  }
  out.push('');
  out.push('SIGNALS');
  if (i.signals.length === 0) out.push('  (none)');
  for (const s of i.signals) out.push(`  ${s.id} [${s.source}] ${s.location} — ${s.text}  (key: ${s.key})`);
  out.push('');
  out.push('DOMAIN FACTS');
  if (i.domainFacts.length === 0) out.push('  (none linked)');
  for (const d of i.domainFacts) {
    out.push(`  ${d.id}: ${d.title}`);
    const body = (d.body ?? '').trim();
    if (body && body !== d.title.trim()) for (const l of body.split(/\r?\n/)) out.push(`    ${l}`);
  }
  out.push('');
  out.push('CATALOG');
  for (const k of PROPERTY_CATALOG) out.push(`  ${k.kind} — ${k.shape}`);
  return out.join('\n');
}

/** The discovery prompt followed by its gathered inputs. */
export function buildDiscoveryPrompt(inputs: PromptInputs): string {
  return `${DISCOVERY_PROMPT}\n\n---\n${inputsBlock(inputs)}\n`;
}

/** The critic prompt followed by the same inputs plus the properties and the ledger. */
export function buildCriticPrompt(inputs: PromptInputs): string {
  const extra = [
    '',
    'PROPERTIES',
    inputs.properties && inputs.properties.trim() ? inputs.properties.trim() : '  (none written yet)',
    '',
    'LEDGER',
    inputs.ledger && inputs.ledger.trim() ? inputs.ledger.trim() : '  (no ledger yet)',
  ].join('\n');
  return `${CRITIC_PROMPT}\n\n---\n${inputsBlock(inputs)}\n${extra}\n`;
}

export { PROPERTY_KINDS };

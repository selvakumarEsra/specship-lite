/**
 * The four results (PEVID-DOC, REQ-PEVID-004).
 *
 *   held       no counterexample, every measure the tier runs at threshold
 *   falsified  a counterexample was found
 *   vacuous    passed, but reach, bite or generator health is below threshold,
 *              or it passed before the code existed
 *   unrun      could not execute — never shown as a pass
 *
 * A pure function of the run record and the measures, so the lite tier, the
 * full tier and the tests decide the same way.
 */
import { TIER_BUDGETS, type EvidenceTier } from './budgets';
import type { PropertyRunRecord } from './runs';

export type PropertyResult = 'held' | 'falsified' | 'vacuous' | 'unrun';

export interface MeasuredValue {
  /** 0..1, or null when the measure produced no number. */
  value: number | null;
  /** Why the measure could not be taken (a missing or unreadable report). */
  error?: string;
}

export interface DecideInput {
  tier: EvidenceTier;
  /** The property's run record (null: none was written). */
  run: PropertyRunRecord | null;
  /** The runner could not run the property at all (no runner, tool missing, time limit). */
  unrunReason?: string;
  /** The property's test failed; the message (used when there is no counterexample). */
  testFailure?: string;
  reach?: MeasuredValue;
  /** Bite; only consulted in a full tier and when the target is in the mutation scope. */
  bite?: MeasuredValue & { inScope: boolean };
  /** True when the fail-first record says the property passed before the code existed. */
  passedFirst?: boolean | null;
}

export interface Decision {
  result: PropertyResult;
  /** Why the result is not `held` (each failed measure, or the unrun cause). */
  reasons: string[];
  /** Measures that were not taken, in a tier where that does not change the result. */
  notes: string[];
}

const pct = (x: number): string => `${Math.round(x * 1000) / 10}%`;

export function decideResult(input: DecideInput): Decision {
  const budget = TIER_BUDGETS[input.tier];
  const notes: string[] = [];
  if (input.unrunReason) return { result: 'unrun', reasons: [input.unrunReason], notes };

  const run = input.run;
  if (run?.failed) {
    if (run.counterexample) {
      return {
        result: 'falsified',
        reasons: [`counterexample ${run.counterexample} (seed ${run.seed ?? 'unknown'}${run.path ? `, path ${run.path}` : ''})`],
        notes,
      };
    }
    return { result: 'unrun', reasons: [`the test failed without a counterexample: ${run.error ?? input.testFailure ?? 'no message'}`], notes };
  }
  if (!run) {
    if (input.testFailure) return { result: 'unrun', reasons: [`the test failed before the property ran: ${input.testFailure}`], notes };
    return { result: 'unrun', reasons: ['no run record: no test tied to the property ran'], notes };
  }

  const reasons: string[] = [];
  const unmeasured: string[] = [];
  const full = input.tier !== 'lite';

  // Generator health.
  if (run.tries !== null && run.tries <= 0) reasons.push('no generated input was checked');
  if (run.tries !== null && run.discards !== null) {
    const generated = run.tries + run.discards;
    const ratio = generated > 0 ? run.discards / generated : 0;
    if (ratio > budget.discardCeiling) {
      reasons.push(`generator health: ${pct(ratio)} of generated inputs discarded (ceiling ${pct(budget.discardCeiling)})`);
    }
  } else {
    notes.push('discards not reported by the property library');
  }
  if (run.boundaries) {
    const missing = run.boundaries.declared.filter((b) => !run.boundaries!.produced.includes(b));
    if (missing.length) reasons.push(`generator health: declared boundary ${missing.join(', ')} never generated`);
  }

  // Reach.
  if (input.reach) {
    if (input.reach.value === null) unmeasured.push(`reach not measured: ${input.reach.error ?? 'no coverage for the target'}`);
    else if (input.reach.value < budget.reachThreshold) {
      reasons.push(`reach: ${pct(input.reach.value)} of the target's branches (threshold ${pct(budget.reachThreshold)})`);
    }
  } else {
    unmeasured.push('reach not measured');
  }

  // Bite (full tier, mutation scope only).
  if (full && budget.biteThreshold !== null && input.bite?.inScope) {
    if (input.bite.error) unmeasured.push(`bite not measured: ${input.bite.error}`);
    else if (input.bite.value === null) notes.push('bite: no mutant was planted in the target');
    else if (input.bite.value < budget.biteThreshold) {
      reasons.push(`bite: ${pct(input.bite.value)} of the target's mutants killed (threshold ${pct(budget.biteThreshold)})`);
    }
  }

  // Fail first.
  if (input.passedFirst === true) reasons.push('passed before the code existed');

  if (reasons.length) return { result: 'vacuous', reasons, notes: [...notes, ...unmeasured] };
  if (full && unmeasured.length) return { result: 'unrun', reasons: unmeasured, notes };
  return { result: 'held', reasons: [], notes: [...notes, ...unmeasured] };
}

/** The worst of several results, for the run's marker (REQ-PEVID-005.A3). */
export function worstResult(results: readonly PropertyResult[]): PropertyResult | 'none' {
  if (results.length === 0) return 'none';
  for (const r of ['falsified', 'unrun', 'vacuous'] as const) if (results.includes(r)) return r;
  return 'held';
}

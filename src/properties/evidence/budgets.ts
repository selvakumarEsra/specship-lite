/**
 * Tier budgets and thresholds (PEVID-DOC, REQ-PEVID-004.A5), from the design's
 * Budgets table. One place, so the lite tier, the full tier and the scorer read
 * the same numbers.
 */

export type EvidenceTier = 'lite' | 'full' | 'nightly';

export interface TierBudget {
  tier: EvidenceTier;
  /** Tries per property. */
  tries: number;
  /** `commit`: fixed per commit; `random`: random and recorded. */
  seed: 'commit' | 'random';
  /** Minimum share of the target's branches the property's test reached. */
  reachThreshold: number;
  /** Maximum share of generated inputs discarded by assumptions. */
  discardCeiling: number;
  /** Mutation scope: none, the targets in changed code, or the whole module. */
  mutationScope: 'none' | 'changed' | 'all';
  /** Minimum share of the target's mutants the property's test kills; null = not applied. */
  biteThreshold: number | null;
  /** Wall-clock limit for running the properties, ms; null = none. */
  propertyTimeLimitMs: number | null;
  /** Wall-clock limit for the mutation run, ms; null = none. */
  mutationTimeLimitMs: number | null;
}

export const TIER_BUDGETS: Readonly<Record<EvidenceTier, TierBudget>> = {
  lite: {
    tier: 'lite',
    tries: 100,
    seed: 'commit',
    reachThreshold: 0.8,
    discardCeiling: 0.2,
    mutationScope: 'none',
    biteThreshold: null,
    propertyTimeLimitMs: 2 * 60_000,
    mutationTimeLimitMs: null,
  },
  full: {
    tier: 'full',
    tries: 1000,
    seed: 'commit',
    reachThreshold: 0.8,
    discardCeiling: 0.2,
    mutationScope: 'changed',
    biteThreshold: 0.7,
    propertyTimeLimitMs: null,
    mutationTimeLimitMs: 10 * 60_000,
  },
  nightly: {
    tier: 'nightly',
    tries: 10_000,
    seed: 'random',
    reachThreshold: 0.8,
    discardCeiling: 0.2,
    mutationScope: 'all',
    biteThreshold: 0.7,
    propertyTimeLimitMs: null,
    mutationTimeLimitMs: null,
  },
};

/** A 31-bit seed derived from a commit sha (fixed per commit). */
export function seedForCommit(sha: string | null): number {
  const src = sha && sha.length > 0 ? sha : 'no-commit';
  // FNV-1a over the sha, folded to a positive int32.
  let h = 0x811c9dc5;
  for (let i = 0; i < src.length; i++) {
    h ^= src.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) & 0x7fffffff;
}

export function randomSeed(): number {
  return Math.floor(Math.random() * 0x7fffffff);
}

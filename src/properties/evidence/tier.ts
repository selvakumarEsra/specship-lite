/**
 * The two tiers of property evidence (PEVID-DOC, REQ-PEVID-005 / 007).
 *
 *   lite     `specship evidence <REQ...>` in the build run: the requirement's
 *            properties, 100 tries, seed fixed per commit, reach measured, no
 *            mutation, two minutes.
 *   full     `specship check --full --since <base>` in CI: every property in
 *            the repo, 1,000 tries, bite for targets in changed files.
 *   nightly  `--nightly`: 10,000 tries, random recorded seed, bite everywhere.
 *
 * Each property's test runs alone (a lane per stack), then reach, bite,
 * generator health and fail-first are scored and one of the four results is
 * decided (decide.ts). Falsified properties are pinned; survivors are handed
 * back to the agent (format.ts).
 */
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { MarkdownSpecExtractor } from '../../extraction/specs/markdown-spec-extractor';
import { detectStack } from '../../stacks/registry';
import type { StackId } from '../../stacks/runners';
import type { Spec } from '../../types';
import { frameworkForPath, type PropertyFramework } from '../catalog';
import type { PropertyCodeView } from '../code-view';
import { parseTarget, propertyFieldsOf } from '../parse';
import { randomSeed, seedForCommit, TIER_BUDGETS, type EvidenceTier } from './budgets';
import { computeReach, pointsForFile, type LineRange } from './coverage';
import { decideResult, worstResult, type PropertyResult } from './decide';
import { failFirstFor, loadFailFirst, recordFailFirst } from './fail-first';
import { declaredBounds } from './fast-check-setup';
import { defaultEvidenceExec, findPropertyTest, listTestFiles, type EvidenceExec, type LaneOutcome, type LaneProperty } from './lane';
import { loadMutants } from './mutation-lane';
import { computeBite, type Mutant } from './mutants';
import { pinCounterexample, pinSnippet } from './pins';
import { testMatchesProperty } from './runs';
import { runStackPropertyLane } from './stack-lanes';

export const STACK_FRAMEWORK: Record<StackId, PropertyFramework> = {
  maven: 'jqwik',
  node: 'fast-check',
  python: 'Hypothesis',
  go: 'rapid',
};

export interface PropertyEvidence {
  propertyId: string;
  requirementId: string;
  statement: string;
  target: string;
  framework: PropertyFramework;
  testFile: string | null;
  result: PropertyResult;
  reasons: string[];
  notes: string[];
  run: {
    tries: number | null;
    discards: number | null;
    seed: string | null;
    path: string | null;
    counterexample: string | null;
    shrinks: number | null;
    boundaries?: { declared: number[]; produced: number[] };
  } | null;
  reach: { value: number | null; basis: string; covered: number; total: number; error?: string } | null;
  bite: { value: number | null; killed: number; survived: number; partial: number; inScope: boolean; error?: string } | null;
  survivors: Mutant[];
  passedFirst: boolean | null;
  pin?: { file: string; snippet: string; added: boolean };
  durationMs: number;
}

export interface EvidenceReport {
  tier: EvidenceTier;
  failFirst: boolean;
  stack: StackId | 'none';
  seed: number;
  tries: number;
  commit: string | null;
  startedAt: string;
  elapsedMs: number;
  timeLimitMs: number | null;
  result: PropertyResult | 'none';
  properties: PropertyEvidence[];
  mutation?: { reportPath?: string; error?: string; timedOut?: boolean };
  recordPath: string;
}

export interface EvidenceOptions {
  projectRoot: string;
  tier: EvidenceTier;
  /** Requirements whose properties to run; omitted = every property in the repo. */
  requirementIds?: string[];
  /** Files changed since the base (full tier: the mutation scope). */
  changedFiles?: string[];
  /** Record fail-first outcomes instead of judging against them. */
  failFirst?: boolean;
  /** A mutation report already written (full tier). */
  mutationReport?: string;
  codeView?: PropertyCodeView | null;
  exec?: EvidenceExec;
  /** Override the seed (tests). */
  seed?: number;
  /** Override the property time limit, ms (tests). */
  timeLimitMs?: number | null;
}

export class EvidenceInputError extends Error {}

function gitHead(root: string): string | null {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
}

function specFiles(dir: string, out: string[] = []): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) specFiles(p, out);
    else if (e.isFile() && e.name.toLowerCase().endsWith('.md')) out.push(p);
  }
  return out;
}

/** Every requirement and property declared under `specs/`. */
export function collectProperties(projectRoot: string): { requirements: Set<string>; properties: Spec[] } {
  const requirements = new Set<string>();
  const properties: Spec[] = [];
  for (const file of specFiles(path.join(projectRoot, 'specs'))) {
    let specs: Spec[];
    try {
      specs = new MarkdownSpecExtractor(path.relative(projectRoot, file), fs.readFileSync(file, 'utf-8')).extract().specs;
    } catch {
      continue;
    }
    for (const s of specs) {
      if (s.kind === 'requirement') requirements.add(s.id);
      if (s.kind === 'property') properties.push(s);
    }
  }
  return { requirements, properties };
}

function targetRange(view: PropertyCodeView | null | undefined, filePath: string, symbol: string): { range?: LineRange; error?: string } {
  if (!view) return { error: 'no index: the target line range is unknown (run specship init)' };
  const found = view.findSymbols(filePath, symbol);
  if (found.length !== 1) return { error: `target ${filePath}:${symbol} ${found.length ? 'is ambiguous' : 'is not in the index'}` };
  return { range: { start: found[0]!.startLine, end: found[0]!.endLine } };
}

export function runPropertyEvidence(options: EvidenceOptions): EvidenceReport {
  // The real path: tools report the files they loaded by their real path
  // (macOS /var → /private/var), so coverage keys must be relative to it.
  const root = fs.realpathSync(path.resolve(options.projectRoot));
  const budget = TIER_BUDGETS[options.tier];
  const exec = options.exec ?? defaultEvidenceExec;
  const started = Date.now();
  const commit = gitHead(root);
  const seed = options.seed ?? (budget.seed === 'random' ? randomSeed() : seedForCommit(commit));
  const timeLimitMs = options.timeLimitMs !== undefined ? options.timeLimitMs : budget.propertyTimeLimitMs;

  const { requirements, properties: all } = collectProperties(root);
  let selected = all;
  if (options.requirementIds && options.requirementIds.length) {
    const unknown = options.requirementIds.filter((id) => !requirements.has(id));
    if (unknown.length) throw new EvidenceInputError(`not a requirement under specs/: ${unknown.join(', ')}`);
    const want = new Set(options.requirementIds);
    selected = all.filter((p) => p.parentId && want.has(p.parentId));
  }

  const { runner } = detectStack(root);
  const stack: StackId | 'none' = runner?.id ?? 'none';
  const testFiles = selected.length ? listTestFiles(root) : [];
  const failFirstStore = loadFailFirst(root);

  interface Planned {
    spec: Spec;
    lane: LaneProperty | null;
    unrunReason?: string;
    range?: LineRange;
    rangeError?: string;
  }
  const planned: Planned[] = selected.map((spec) => {
    const fields = propertyFieldsOf(spec);
    const target = parseTarget(fields.target);
    const requirementId = spec.parentId ?? '';
    if (!target) return { spec, lane: null, unrunReason: `target ${fields.target ?? '(missing)'} is malformed` };
    const framework = frameworkForPath(target.filePath);
    const { testFile, testFilter } = findPropertyTest(root, spec.id, framework, testFiles);
    const lane: LaneProperty = {
      id: spec.id,
      requirementId,
      framework,
      targetFile: target.filePath,
      testFile,
      testFilter,
      bounds: declaredBounds(fields.inputs),
    };
    if (!runner) return { spec, lane, unrunReason: 'no runner for this project (maven, go, python or node); properties did not run' };
    if (STACK_FRAMEWORK[runner.id] !== framework) {
      return { spec, lane, unrunReason: `no ${framework} lane for the ${runner.id} stack` };
    }
    const r = target.isNew ? { error: 'target is new: code not written yet' } : targetRange(options.codeView, target.filePath, target.symbol);
    return { spec, lane, range: r.range, rangeError: r.error };
  });

  // Run the lane (each property alone).
  const runnable = planned.filter((p) => !p.unrunReason && p.lane).map((p) => p.lane!);
  const workDir = path.join(root, '.specship', 'property-evidence', 'run');
  const outcomes = new Map<string, LaneOutcome>();
  if (runner && runnable.length) {
    for (const o of runStackPropertyLane(runner.id, runnable, {
      projectRoot: root,
      workDir,
      tries: budget.tries,
      seed,
      deadline: timeLimitMs !== null ? started + timeLimitMs : null,
      exec,
    })) {
      outcomes.set(o.propertyId, o);
    }
  }

  // Mutation (full tiers only).
  let mutation: EvidenceReport['mutation'];
  const changed = new Set((options.changedFiles ?? []).map((f) => f.replace(/\\/g, '/')));
  const inMutationScope = (p: Planned): boolean =>
    budget.mutationScope === 'all' || (budget.mutationScope === 'changed' && !!p.lane && changed.has(p.lane.targetFile));
  let mutants: Mutant[] | undefined;
  if (!options.failFirst && budget.mutationScope !== 'none' && planned.some((p) => !p.unrunReason && inMutationScope(p))) {
    const load = loadMutants({ projectRoot: root, runner, report: options.mutationReport, exec, timeLimitMs: budget.mutationTimeLimitMs });
    mutants = load.mutants;
    mutation = {
      ...(load.reportPath ? { reportPath: path.relative(root, load.reportPath) || load.reportPath } : {}),
      ...(load.error ? { error: load.error } : {}),
      ...(load.timedOut ? { timedOut: true } : {}),
    };
  }

  const evidence: PropertyEvidence[] = planned.map((p) => {
    const fields = propertyFieldsOf(p.spec);
    const lane = p.lane;
    const outcome = outcomes.get(p.spec.id);
    const framework = lane?.framework ?? 'unknown';
    const record = outcome?.record ?? null;

    let reach: PropertyEvidence['reach'] = null;
    if (outcome && record && !record.failed) {
      if (!p.range) reach = { value: null, basis: 'none', covered: 0, total: 0, error: p.rangeError };
      else if (!outcome.coverage) reach = { value: null, basis: 'none', covered: 0, total: 0, error: outcome.coverageError ?? 'no coverage report' };
      else {
        const pts = pointsForFile(outcome.coverage, lane!.targetFile) ?? [];
        const r = computeReach(pts, p.range);
        reach = { value: r.reach, basis: r.basis, covered: r.covered, total: r.total };
      }
    }

    let bite: PropertyEvidence['bite'] = null;
    let survivors: Mutant[] = [];
    if (mutation && lane && inMutationScope(p) && record && !record.failed) {
      if (!mutants) bite = { value: null, killed: 0, survived: 0, partial: 0, inScope: true, error: mutation.error ?? 'no mutation report' };
      else if (!p.range) bite = { value: null, killed: 0, survived: 0, partial: 0, inScope: true, error: p.rangeError ?? 'target range unknown' };
      else {
        const b = computeBite(mutants, lane.targetFile, p.range, (name) => testMatchesProperty(name, p.spec.id, framework));
        bite = { value: b.bite, killed: b.killed, survived: b.survived, partial: b.partial, inScope: true };
        survivors = b.survivors;
      }
    }

    const passedFirst = options.failFirst
      ? record !== null && !record.failed
      : lane
        ? failFirstFor(root, p.spec.id, lane.testFile, failFirstStore)
        : null;

    const decision = decideResult({
      tier: options.tier,
      run: record,
      unrunReason: p.unrunReason ?? outcome?.unrunReason,
      testFailure: outcome?.testFailure,
      reach: reach ? { value: reach.value, ...(reach.error ? { error: reach.error } : {}) } : undefined,
      bite: bite ? { value: bite.value, inScope: bite.inScope, ...(bite.error ? { error: bite.error } : {}) } : undefined,
      passedFirst,
    });
    if (options.failFirst && passedFirst === false && decision.result !== 'falsified') {
      decision.notes.push('failed first, as it should before the code exists');
    }

    return {
      propertyId: p.spec.id,
      requirementId: p.spec.parentId ?? '',
      statement: p.spec.title,
      target: fields.target ?? '',
      framework,
      testFile: lane?.testFile ?? null,
      result: decision.result,
      reasons: decision.reasons,
      notes: decision.notes,
      run: record
        ? {
            tries: record.tries,
            discards: record.discards,
            seed: record.seed,
            path: record.path ?? null,
            counterexample: record.counterexample ?? null,
            shrinks: record.shrinks ?? null,
            ...(record.boundaries ? { boundaries: record.boundaries } : {}),
          }
        : null,
      reach,
      bite,
      survivors,
      passedFirst,
      durationMs: outcome?.durationMs ?? 0,
    };
  });

  // Pin counterexamples (not in a fail-first run: the code does not exist yet).
  if (!options.failFirst) {
    for (const e of evidence) {
      if (e.result !== 'falsified' || !e.run?.counterexample) continue;
      const pinned = pinCounterexample(root, e.requirementId, {
        property: e.propertyId,
        framework: e.framework,
        seed: e.run.seed,
        path: e.run.path,
        counterexample: e.run.counterexample,
        commit,
      });
      e.pin = {
        file: path.relative(root, pinned.file),
        snippet: pinSnippet(e.propertyId, e.framework, { seed: e.run.seed, path: e.run.path, counterexample: e.run.counterexample }),
        added: pinned.added,
      };
    }
  } else {
    recordFailFirst(
      root,
      evidence.filter((e) => e.result !== 'unrun' || e.testFile).map((e) => ({
        propertyId: e.propertyId,
        passed: e.passedFirst === true,
        result: e.result,
        testFile: e.testFile,
      })),
      commit,
    );
  }

  const recordDir = path.join(root, '.specship', 'property-evidence');
  const recordPath = path.join(recordDir, `${options.failFirst ? 'fail-first-run' : options.tier}-latest.json`);
  const report: EvidenceReport = {
    tier: options.tier,
    failFirst: options.failFirst === true,
    stack,
    seed,
    tries: budget.tries,
    commit,
    startedAt: new Date(started).toISOString(),
    elapsedMs: Date.now() - started,
    timeLimitMs,
    result: worstResult(evidence.map((e) => e.result)),
    properties: evidence,
    ...(mutation ? { mutation } : {}),
    recordPath: path.relative(root, recordPath),
  };
  fs.mkdirSync(recordDir, { recursive: true });
  fs.writeFileSync(recordPath, `${JSON.stringify(report, null, 2)}\n`);
  return report;
}

/** Exit status for a report (REQ-PEVID-005.A3): 0 only for held or none. */
export function evidencePassed(report: EvidenceReport): boolean {
  if (report.failFirst) return !report.properties.some((p) => p.passedFirst === true);
  return report.result === 'held' || report.result === 'none';
}

/**
 * The Phase 0 baseline (BASE-DOC REQ-BASE-008..010): a set of workflow runs
 * turned into pass rate, fix attempts, tokens and wall time per stage.
 *
 * Stage, model, wall-time and token figures come from the run quality report
 * (`buildRunReport`, TELEM-DOC); this module adds only what that report does
 * not carry — the verify step's `VERIFY_RESULT` marker and the fix-attempt
 * split — and the aggregates across runs.
 */

import * as fs from 'fs';
import * as path from 'path';
import type { SqliteDatabase } from '../db/sqlite-adapter';
import { getSpecShipDir } from '../directory';
import { buildRunReport, findRun, RunReportError } from '../telemetry/report';

export { RunReportError };

/** Ten tickets with token counts make the Phase 0 exit ("Build plan → Phase 0"). */
export const PHASE0_TICKETS = 10;

const SETTLED = new Set(['completed', 'failed', 'cancelled', 'rejected']);

export interface StageTokens {
  input?: number;
  output?: number;
  cached?: number;
  /** input + output. */
  total?: number;
}

export interface StageBaseline {
  id: string;
  kind?: string;
  status?: string;
  wallMs?: number;
  attempts?: number;
  model?: string;
  tokens?: StageTokens;
}

export interface TicketBaseline {
  runId: string;
  /** The Jira key when the run has one, else the requirement id, else the run id. */
  ticket: string;
  requirement?: string;
  jira?: string;
  workflow: string;
  runStatus: string;
  settled: boolean;
  /** The last VERIFY_RESULT marker the run's verify step printed, or null. */
  verifyResult: string | null;
  passed: boolean;
  reason: string;
  model?: string;
  models: string[];
  wallMs?: number;
  fixAttempts: { total: number; revisions: number; fixSteps: number; retries: number };
  /** Sum over the stages; null when the run recorded no token counts. */
  tokens: StageTokens | null;
  stages: StageBaseline[];
}

export interface Distribution {
  n: number;
  median: number | null;
  p90: number | null;
}

export interface BaselineAggregate {
  tickets: number;
  passed: number;
  passRate: number | null;
  fixAttempts: { total: number; mean: number | null };
  tokensPerTicket: Distribution;
  ticketsWithoutTokens: string[];
  tokensPerStage: Record<string, Distribution>;
  wallTime: { totalMs: number; medianMs: number | null };
  phase0Exit: { met: boolean; reason: string };
}

export interface BaselineReport {
  schema: 'specship.baseline/1';
  generatedAt: string;
  tickets: TicketBaseline[];
  unsettled: Array<{ runId: string; ticket: string; runStatus: string }>;
  aggregate: BaselineAggregate;
}

/**
 * Nearest-rank percentile: the value at rank ⌈p·n/100⌉ of the sorted list
 * (REQ-BASE-010.P1). Null for an empty list.
 */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.min(sorted.length, Math.max(1, Math.ceil((p / 100) * sorted.length)));
  return sorted[rank - 1]!;
}

function distribution(values: number[]): Distribution {
  return { n: values.length, median: percentile(values, 50), p90: percentile(values, 90) };
}

function parseJson(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string' || !raw) return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

// ---------------------------------------------------------------------------
// Selection (REQ-BASE-008)
// ---------------------------------------------------------------------------

/** Run ids out of a `specship workflow run-batch --json` document. */
export function readBatchFile(file: string): string[] {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf-8');
  } catch (e) {
    throw new RunReportError(`Could not read the batch file ${file}: ${e instanceof Error ? e.message : String(e)}`);
  }
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    // Tolerate lines printed before the JSON (an older CLI wrote pause notices to stdout).
    const start = text.search(/^\{/m);
    try {
      doc = start >= 0 ? JSON.parse(text.slice(start)) : undefined;
    } catch {
      doc = undefined;
    }
  }
  const runs = (doc as { runs?: unknown })?.runs;
  if (!Array.isArray(runs)) throw new RunReportError(`${file} is not \`specship workflow run-batch --json\` output (no "runs" array).`);
  return runs.map((r) => (r as { runId?: unknown })?.runId).filter((id): id is string => typeof id === 'string' && !!id);
}

export interface BaselineSelection {
  runIds?: string[];
  /** Runs created at or after this time. */
  since?: Date;
  /** Narrow `since` to one workflow. */
  workflow?: string;
  batchFile?: string;
}

/** Resolve the selection to full run ids, each once, in first-seen order. */
export function selectBaselineRuns(db: SqliteDatabase, sel: BaselineSelection): string[] {
  const ids: string[] = [];
  const add = (id: string): void => {
    if (!ids.includes(id)) ids.push(id);
  };
  for (const id of sel.runIds ?? []) add(findRun(db, id).id);
  if (sel.since) {
    const rows = (sel.workflow
      ? db.prepare('SELECT id FROM workflow_runs WHERE created_at >= ? AND workflow_name = ? ORDER BY created_at, id').all(sel.since.getTime(), sel.workflow)
      : db.prepare('SELECT id FROM workflow_runs WHERE created_at >= ? ORDER BY created_at, id').all(sel.since.getTime())) as Array<{ id: string }>;
    for (const r of rows) add(r.id);
  }
  if (sel.batchFile) for (const id of readBatchFile(sel.batchFile)) add(findRun(db, id).id);
  return ids;
}

// ---------------------------------------------------------------------------
// Per ticket (REQ-BASE-009)
// ---------------------------------------------------------------------------

const MARKER = /VERIFY_RESULT=([a-z-]+)/g;

function lastMarker(text: string): string | null {
  const all = [...text.matchAll(MARKER)];
  return all.length ? all[all.length - 1]![1]! : null;
}

/** The last VERIFY_RESULT marker of the run's `verify` step: its artifact, else its stored output. */
function verifyMarker(projectRoot: string, runId: string, metadata: Record<string, unknown>): string | null {
  const artifact = path.join(getSpecShipDir(projectRoot), 'artifacts', 'runs', runId, 'nodes', 'verify.md');
  try {
    const m = lastMarker(fs.readFileSync(artifact, 'utf-8'));
    if (m) return m;
  } catch {
    /* no artifact */
  }
  const outputs = metadata.outputs && typeof metadata.outputs === 'object' ? (metadata.outputs as Record<string, unknown>) : {};
  const verify = outputs.verify as { text?: unknown } | undefined;
  return typeof verify?.text === 'string' ? lastMarker(verify.text) : null;
}

/** Automatic retries recorded on settle events (REQ-BASE-007.A3). */
function eventRetries(db: SqliteDatabase, runId: string): number {
  const rows = db
    .prepare("SELECT data FROM workflow_events WHERE workflow_run_id = ? AND event_type IN ('step_completed', 'step_failed')")
    .all(runId) as Array<{ data: string | null }>;
  let n = 0;
  for (const r of rows) {
    const v = parseJson(r.data).retries;
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) n += Math.round(v);
  }
  return n;
}

const add = (a: number | undefined, b: number | undefined): number | undefined =>
  a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0);

/** One run as a baseline ticket. */
export function buildTicketBaseline(db: SqliteDatabase, projectRoot: string, runId: string): TicketBaseline {
  const run = findRun(db, runId);
  const { payload } = buildRunReport(db, projectRoot, run.id);
  const metadata = parseJson(run.metadata);
  const reportStages = (payload.stages as Array<Record<string, unknown>> | undefined) ?? [];
  const cost = (payload.cost as Record<string, { input_tokens?: number; output_tokens?: number; cached_tokens?: number }> | undefined) ?? {};

  const stages: StageBaseline[] = reportStages.map((s) => {
    const c = cost[String(s.id)];
    const tokens: StageTokens | undefined = c
      ? { input: c.input_tokens, output: c.output_tokens, cached: c.cached_tokens, total: add(c.input_tokens, c.output_tokens) }
      : undefined;
    return {
      id: String(s.id),
      kind: s.kind as string | undefined,
      status: s.status as string | undefined,
      wallMs: s.duration_ms as number | undefined,
      attempts: s.attempts as number | undefined,
      model: s.model as string | undefined,
      tokens,
    };
  });

  let tokens: StageTokens | null = null;
  for (const s of stages) {
    if (!s.tokens) continue;
    tokens ??= {};
    tokens.input = add(tokens.input, s.tokens.input);
    tokens.output = add(tokens.output, s.tokens.output);
    tokens.cached = add(tokens.cached, s.tokens.cached);
    tokens.total = add(tokens.total, s.tokens.total);
  }

  const ran = (s: StageBaseline): boolean => s.status === 'completed' || s.status === 'failed';
  const revisions = stages.filter((s) => /__revise_\d+$/.test(s.id) && ran(s)).length;
  const fixSteps = stages.filter((s) => /^fix_/.test(s.id) && ran(s)).length;
  const restarts = stages.reduce((n, s) => n + Math.max(0, (s.attempts ?? 0) - 1), 0);
  const retries = restarts + eventRetries(db, run.id);

  const runStatus = String(payload.run_status ?? run.status);
  const settled = SETTLED.has(runStatus);
  const verifyResult = verifyMarker(projectRoot, run.id, metadata);
  const passed = runStatus === 'completed' && verifyResult === 'ran-and-passed';
  const reason = passed
    ? 'completed; VERIFY_RESULT=ran-and-passed'
    : runStatus !== 'completed'
      ? `run ${runStatus}${verifyResult ? `; VERIFY_RESULT=${verifyResult}` : ''}`
      : verifyResult
        ? `completed but VERIFY_RESULT=${verifyResult}`
        : 'completed but no VERIFY_RESULT marker from the verify step';

  const requirement = payload.requirement as string | undefined;
  const jira = payload.jira as string | undefined;
  const models = [...new Set(stages.map((s) => s.model).filter((m): m is string => !!m))];
  return {
    runId: run.id,
    ticket: jira ?? requirement ?? run.id,
    requirement,
    jira,
    workflow: run.workflow_name,
    runStatus,
    settled,
    verifyResult,
    passed,
    reason,
    model: (payload.model as string | undefined) ?? models[0],
    models,
    wallMs: payload.duration_ms as number | undefined,
    fixAttempts: { total: revisions + fixSteps + retries, revisions, fixSteps, retries },
    tokens,
    stages,
  };
}

// ---------------------------------------------------------------------------
// Aggregates (REQ-BASE-010)
// ---------------------------------------------------------------------------

export function aggregateBaseline(tickets: TicketBaseline[]): BaselineAggregate {
  const settled = tickets.filter((t) => t.settled);
  const passed = settled.filter((t) => t.passed).length;
  const fixTotal = settled.reduce((n, t) => n + t.fixAttempts.total, 0);
  const withTokens = settled.filter((t) => t.tokens?.total !== undefined);
  const ticketsWithoutTokens = settled.filter((t) => t.tokens?.total === undefined).map((t) => t.ticket);

  const perStage = new Map<string, number[]>();
  for (const t of settled) {
    for (const s of t.stages) {
      if (s.tokens?.total === undefined) continue;
      const list = perStage.get(s.id) ?? [];
      list.push(s.tokens.total);
      perStage.set(s.id, list);
    }
  }
  const walls = settled.map((t) => t.wallMs).filter((w): w is number => typeof w === 'number');

  let phase0Exit: BaselineAggregate['phase0Exit'];
  if (settled.length < PHASE0_TICKETS) {
    phase0Exit = { met: false, reason: `${settled.length} of ${PHASE0_TICKETS} tickets` };
  } else if (ticketsWithoutTokens.length > 0) {
    phase0Exit = { met: false, reason: `${ticketsWithoutTokens.length} of ${settled.length} tickets have no token counts` };
  } else {
    phase0Exit = { met: true, reason: `${settled.length} tickets with token counts` };
  }

  return {
    tickets: settled.length,
    passed,
    passRate: settled.length ? passed / settled.length : null,
    fixAttempts: { total: fixTotal, mean: settled.length ? fixTotal / settled.length : null },
    tokensPerTicket: distribution(withTokens.map((t) => t.tokens!.total!)),
    ticketsWithoutTokens,
    tokensPerStage: Object.fromEntries([...perStage.entries()].map(([id, v]) => [id, distribution(v)])),
    wallTime: { totalMs: walls.reduce((a, b) => a + b, 0), medianMs: percentile(walls, 50) },
    phase0Exit,
  };
}

/** Build the baseline for the selected runs. */
export function buildBaseline(db: SqliteDatabase, projectRoot: string, runIds: string[], now: Date = new Date()): BaselineReport {
  const all = runIds.map((id) => buildTicketBaseline(db, projectRoot, id));
  return {
    schema: 'specship.baseline/1',
    generatedAt: now.toISOString(),
    tickets: all.filter((t) => t.settled),
    unsettled: all.filter((t) => !t.settled).map((t) => ({ runId: t.runId, ticket: t.ticket, runStatus: t.runStatus })),
    aggregate: aggregateBaseline(all),
  };
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function fmtTokens(n: number | null | undefined): string {
  return n === null || n === undefined ? '—' : n.toLocaleString('en-US');
}

function fmtMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—';
  const s = Math.round(ms / 1000);
  return s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`;
}

export function renderBaselineMarkdown(r: BaselineReport): string {
  const a = r.aggregate;
  const lines: string[] = [];
  lines.push(a.phase0Exit.met ? '# Phase 0 baseline' : `# Baseline — not the Phase 0 exit (${a.phase0Exit.reason})`, '');
  lines.push(
    a.phase0Exit.met
      ? `Generated ${r.generatedAt}. ${a.phase0Exit.reason}: these numbers are the Phase 0 exit.`
      : `Generated ${r.generatedAt}. The Phase 0 exit needs ${PHASE0_TICKETS} settled tickets, each with token counts; read these numbers as a partial sample.`,
    '',
  );
  lines.push('## Aggregate', '', '| Measure | Value |', '| --- | --- |');
  lines.push(`| Tickets | ${a.tickets} |`);
  lines.push(`| Pass rate | ${a.passRate === null ? '—' : `${Math.round(a.passRate * 1000) / 10}% (${a.passed} of ${a.tickets})`} |`);
  lines.push(`| Fix attempts | ${a.fixAttempts.total} total, ${a.fixAttempts.mean === null ? '—' : (Math.round(a.fixAttempts.mean * 100) / 100).toString()} per ticket |`);
  lines.push(`| Tokens per ticket, median | ${fmtTokens(a.tokensPerTicket.median)} |`);
  lines.push(`| Tokens per ticket, p90 | ${fmtTokens(a.tokensPerTicket.p90)} |`);
  lines.push(`| Tickets without token counts | ${a.ticketsWithoutTokens.length ? a.ticketsWithoutTokens.join(', ') : 'none'} |`);
  lines.push(`| Wall time, median per ticket | ${fmtMs(a.wallTime.medianMs)} |`);
  lines.push(`| Wall time, total | ${fmtMs(a.wallTime.totalMs)} |`, '');

  const stageIds = Object.keys(a.tokensPerStage);
  if (stageIds.length) {
    lines.push('## Tokens per stage', '', '| Stage | Tickets | Median | p90 |', '| --- | --- | --- | --- |');
    for (const id of stageIds) {
      const d = a.tokensPerStage[id]!;
      lines.push(`| ${id} | ${d.n} | ${fmtTokens(d.median)} | ${fmtTokens(d.p90)} |`);
    }
    lines.push('');
  }

  lines.push('## Tickets', '', '| Ticket | Run | Result | Fix attempts (revise / fix / retry) | Tokens | Wall time | Model |', '| --- | --- | --- | --- | --- | --- | --- |');
  for (const t of r.tickets) {
    const f = t.fixAttempts;
    lines.push(
      `| ${t.ticket} | ${t.runId.slice(0, 8)} | ${t.passed ? 'pass' : 'fail'} — ${t.reason} | ${f.total} (${f.revisions} / ${f.fixSteps} / ${f.retries}) | ${t.tokens ? fmtTokens(t.tokens.total) : 'not recorded'} | ${fmtMs(t.wallMs)} | ${t.model ?? '—'} |`,
    );
  }
  lines.push('');

  for (const t of r.tickets) {
    lines.push(`### ${t.ticket} (${t.runId.slice(0, 8)})`, '', '| Stage | Status | Wall time | Attempts | Input | Output | Cached | Total |', '| --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const s of t.stages) {
      lines.push(
        `| ${s.id} | ${s.status ?? '—'} | ${fmtMs(s.wallMs)} | ${s.attempts ?? '—'} | ${fmtTokens(s.tokens?.input)} | ${fmtTokens(s.tokens?.output)} | ${fmtTokens(s.tokens?.cached)} | ${fmtTokens(s.tokens?.total)} |`,
      );
    }
    lines.push('');
  }

  if (r.unsettled.length) {
    lines.push('## Not settled (left out of every number)', '');
    for (const u of r.unsettled) lines.push(`- ${u.ticket} (${u.runId.slice(0, 8)}) — ${u.runStatus}`);
    lines.push('');
  }
  return lines.join('\n');
}

export function writeBaselineReport(r: BaselineReport, dir: string): { json: string; markdown: string } {
  fs.mkdirSync(dir, { recursive: true });
  const json = path.join(dir, 'baseline.json');
  const markdown = path.join(dir, 'baseline.md');
  fs.writeFileSync(json, `${JSON.stringify(r, null, 2)}\n`);
  fs.writeFileSync(markdown, renderBaselineMarkdown(r));
  return { json, markdown };
}

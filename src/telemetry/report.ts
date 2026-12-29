/**
 * The run quality report (TELEM-DOC, REQ-TELEM-006): rebuilt from a workflow
 * run's stored records — the run row, its events and the test report its
 * verify step left — and queued as one `specship.quality/1` event.
 *
 * Privacy: only named fields are read out of the records. Step output, error
 * text, approval comments and free-form inputs are never copied
 * (REQ-TELEM-006.A3); the schema allowlist then filters the result again.
 */

import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import type { SqliteDatabase } from '../db/sqlite-adapter';
import { getSpecShipDir } from '../directory';
import { SpecShipPackageVersion } from '../mcp/version';
import { readTestReport } from '../verify/report-ingest';
import { resolveTelemetryConfig } from './config';
import { emitEvent, stableEventId, type EmitResult } from './emit';
import { resolveIdentity } from './identity';
import { QUALITY_SCHEMA } from './schemas';
import { readWorkState } from '../guard/work-state';

export class RunReportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RunReportError';
  }
}

interface RunRow {
  id: string;
  workflow_name: string;
  status: string;
  inputs: string | null;
  started_at: number | null;
  completed_at: number | null;
  created_at: number;
  metadata: string | null;
}

interface EventRow {
  event_type: string;
  data: string | null;
  created_at: number;
}

function parseJson(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

/** Resolve a full run id or a unique prefix. */
export function findRun(db: SqliteDatabase, runId: string): RunRow {
  const cols = 'id, workflow_name, status, inputs, started_at, completed_at, created_at, metadata';
  const exact = db.prepare(`SELECT ${cols} FROM workflow_runs WHERE id = ?`).get(runId) as RunRow | undefined;
  if (exact) return exact;
  const like = db
    .prepare(`SELECT ${cols} FROM workflow_runs WHERE id LIKE ? ESCAPE '\\' LIMIT 2`)
    .all(`${runId.replace(/[\\%_]/g, (c) => `\\${c}`)}%`) as RunRow[];
  if (like.length === 1) return like[0]!;
  if (like.length > 1) throw new RunReportError(`Run id "${runId}" is ambiguous; give more characters.`);
  throw new RunReportError(`No workflow run "${runId}" in this project.`);
}

/** The report's stable event id: one event per run (REQ-TELEM-006.A2). */
export function reportEventId(runId: string): string {
  const h = createHash('sha256').update(`${QUALITY_SCHEMA}:${runId}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/** The last `VERIFY_REPORT=<path>` the run's step artifacts recorded. */
function verifyReportPath(projectRoot: string, runId: string): string | null {
  const dir = path.join(getSpecShipDir(projectRoot), 'artifacts', 'runs', runId, 'nodes');
  let files: string[];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.md'));
  } catch {
    return null;
  }
  let found: { p: string; mtime: number } | null = null;
  for (const f of files) {
    const abs = path.join(dir, f);
    let text: string;
    try {
      text = fs.readFileSync(abs, 'utf-8');
    } catch {
      continue;
    }
    const matches = [...text.matchAll(/^VERIFY_REPORT=(\S+)/gm)];
    if (!matches.length) continue;
    const mtime = fs.statSync(abs).mtimeMs;
    if (!found || mtime >= found.mtime) found = { p: matches[matches.length - 1]![1]!, mtime };
  }
  return found?.p ?? null;
}

function testTotals(projectRoot: string, reportPath: string | null): Record<string, unknown> | undefined {
  if (!reportPath) return undefined;
  try {
    const { cases, source } = readTestReport(projectRoot, reportPath);
    const count = (s: string): number => cases.filter((c) => c.status === s).length;
    return {
      example: {
        total: cases.length,
        passed: count('passed'),
        failed: count('failed'),
        skipped: count('skipped'),
        format: source,
      },
    };
  } catch {
    return undefined; // an unreadable report is left out, never reported as a pass
  }
}

/** Build the report payload for a run (REQ-TELEM-006.A1). */
export function buildRunReport(db: SqliteDatabase, projectRoot: string, runId: string): {
  runId: string;
  occurredAt: string;
  payload: Record<string, unknown>;
  stageEvents: StageEvent[];
} {
  const run = findRun(db, runId);
  const inputs = parseJson(run.inputs);
  const meta = parseJson(run.metadata);
  const events = db
    .prepare('SELECT event_type, data, created_at FROM workflow_events WHERE workflow_run_id = ? ORDER BY created_at, id')
    .all(run.id) as EventRow[];

  // Stages: attempts = starts; status/duration from the last start → settle.
  interface Stage { id: string; kind?: string; attempts: number; lastStart?: number; status?: string; duration_ms?: number; model?: string; firstAt: number; tries: Attempt[] }
  // REQ-USAGE-003: each attempt's own settle, tokens and model.
  interface Attempt { startedAt: number; status?: string; duration_ms?: number; model?: string; tokens?: Counts; settledAt?: number }
  const stages = new Map<string, Stage>();
  // BASE-DOC REQ-BASE-007.A2 — tokens per stage, summed over its attempts.
  const cost = new Map<string, Counts>();
  const humanApproved = new Set<string>();
  let rejections = 0;
  let model: string | undefined;
  // REQ-DEVPORTAL-008: gate attempts, and the wait from each approval request to its answer.
  const gateFails = new Map<string, Array<{ attempt: number; at: number }>>();
  const approvalAsked = new Map<string, number>();
  const approvals = new Map<string, { decision: 'approved' | 'rejected'; waitMs: number; at: number }>();
  for (const e of events) {
    const d = parseJson(e.data);
    const stepId = str(d.stepId) ?? str(d.nodeId);
    if (e.event_type === 'approval_requested' && stepId) approvalAsked.set(stepId, e.created_at);
    if ((e.event_type === 'approval_granted' || e.event_type === 'approval_rejected') && stepId) {
      const asked = approvalAsked.get(stepId);
      approvals.set(stepId, {
        decision: e.event_type === 'approval_granted' ? 'approved' : 'rejected',
        waitMs: asked !== undefined ? Math.max(0, e.created_at - asked) : 0,
        at: e.created_at,
      });
      approvalAsked.delete(stepId);
    }
    if (e.event_type === 'agent_message' && str(d.gate) && d.result === 'fail' && typeof d.attempt === 'number') {
      const g = str(d.gate)!;
      const list = gateFails.get(g) ?? [];
      list.push({ attempt: d.attempt, at: e.created_at });
      gateFails.set(g, list);
    }
    if (e.event_type === 'approval_granted' && stepId) humanApproved.add(stepId);
    if (e.event_type === 'approval_rejected') rejections++;
    if (!stepId || !['step_started', 'step_completed', 'step_failed', 'step_skipped'].includes(e.event_type)) continue;
    let s = stages.get(stepId);
    if (!s) {
      s = { id: stepId, attempts: 0, firstAt: e.created_at, tries: [] };
      stages.set(stepId, s);
    }
    if (e.event_type === 'step_started') {
      if (d.revision !== true || s.tries.length === 0) s.tries.push({ startedAt: e.created_at });
      if (d.revision !== true) s.attempts++;
      s.lastStart = e.created_at;
      s.kind = str(d.kind) ?? s.kind;
      s.status = 'running';
      continue;
    }
    s.status = e.event_type === 'step_completed' ? 'completed' : e.event_type === 'step_failed' ? 'failed' : 'skipped';
    const stats = (d.stats && typeof d.stats === 'object' ? d.stats : {}) as Record<string, unknown>;
    const ms = typeof stats.durationMs === 'number' ? stats.durationMs : s.lastStart !== undefined ? e.created_at - s.lastStart : undefined;
    if (ms !== undefined) s.duration_ms = Math.max(0, Math.round(ms));
    const tokens = stats.tokens && typeof stats.tokens === 'object' ? (stats.tokens as Record<string, unknown>) : null;
    const tryNow = s.tries[s.tries.length - 1] ?? (s.tries.push({ startedAt: e.created_at }), s.tries[s.tries.length - 1]!);
    tryNow.status = s.status;
    tryNow.settledAt = e.created_at;
    if (ms !== undefined) tryNow.duration_ms = (tryNow.duration_ms ?? 0) + Math.max(0, Math.round(ms));
    if (tokens) {
      const counts = countsOf(tokens);
      if (Object.keys(counts).length) {
        // `cost` keeps its published three counts (REQ-BASE-007.A2).
        const { total_tokens: _total, ...three } = counts;
        cost.set(stepId, addCounts(cost.get(stepId) ?? {}, three));
        tryNow.tokens = addCounts(tryNow.tokens ?? {}, counts);
      }
    }
    const m = str(stats.model);
    if (m) {
      s.model = m;
      tryNow.model = m;
      model = model ?? m;
    }
  }
  const stageList = [...stages.values()].sort((a, b) => a.firstAt - b.firstAt);
  const approvalStages = stageList.filter((s) => s.kind === 'approval' && s.status === 'completed');
  const autoApprovals = approvalStages.filter((s) => !humanApproved.has(s.id)).length;
  const humanWaitMs = [...approvals.values()].reduce((n, a) => n + a.waitMs, 0);
  const gateFailed = stageList.some((s) => s.kind === 'gate' && (gateFails.get(s.id)?.length ?? 0) > 0);
  const failedStage = stageList.find((s) => s.status === 'failed')?.id;
  const gates: Record<string, { attempts: number; status: string }> = {};
  for (const s of stageList) {
    if (s.kind !== 'gate') continue;
    const fails = gateFails.get(s.id)?.length ?? 0;
    gates[s.id] = { attempts: s.status === 'completed' ? fails + 1 : Math.max(fails, 1), status: s.status === 'completed' ? 'pass' : 'fail' };
  }

  const requirement = str(inputs.SPEC_ID);
  const jiraMeta = meta.jira && typeof meta.jira === 'object' ? (meta.jira as Record<string, unknown>) : {};
  const jira = str(inputs.JIRA_KEY) ?? str(jiraMeta.issueKey) ?? str(jiraMeta.key);

  let criteria: number | undefined;
  if (requirement) {
    const r = db
      .prepare("SELECT COUNT(*) AS n FROM specs WHERE parent_id = ? AND kind = 'acceptance'")
      .get(requirement) as { n: number } | undefined;
    criteria = r ? Number(r.n) : undefined;
  }

  const identity = resolveIdentity(projectRoot, null);
  const started = run.started_at ?? run.created_at;
  const completed = run.completed_at ?? undefined;
  const payload: Record<string, unknown> = {
    run_id: run.id,
    repo: identity.repo ?? undefined,
    branch: identity.branch ?? undefined,
    commit: identity.commit ?? undefined,
    jira,
    requirement,
    workflow: run.workflow_name,
    run_status: run.status,
    first_pass: run.status === 'completed' ? !gateFailed && rejections === 0 : false,
    failed_stage: failedStage,
    agent: str(meta.agent),
    model,
    specship_version: SpecShipPackageVersion,
    started_at: new Date(started).toISOString(),
    completed_at: completed ? new Date(completed).toISOString() : undefined,
    duration_ms: completed ? Math.max(0, completed - started) : undefined,
    spec: criteria !== undefined ? { criteria } : undefined,
    stages: stageList.map((s) => ({
      id: s.id,
      kind: s.kind,
      status: s.status,
      duration_ms: s.duration_ms,
      attempts: s.attempts,
      model: s.model,
    })),
    approvals: {
      total: humanApproved.size + autoApprovals,
      human: humanApproved.size,
      auto: autoApprovals,
      rejections,
      human_wait_ms: humanWaitMs,
    },
    gates: Object.keys(gates).length ? gates : undefined,
    tests: testTotals(projectRoot, verifyReportPath(projectRoot, run.id)),
    cost: cost.size ? Object.fromEntries(cost) : undefined,
    tokens_by_model: undefined as Record<string, Counts> | undefined,
  };
  // REQ-USAGE-003: per model; an attempt's tokens go to its model, else the stage's, the run's, `unknown`.
  const byModel: Record<string, Counts> = {};
  for (const st of stageList) {
    for (const a of st.tries) {
      if (!a.tokens) continue;
      const m = a.model ?? st.model ?? model ?? 'unknown';
      byModel[m] = addCounts(byModel[m] ?? {}, a.tokens);
    }
  }
  if (Object.keys(byModel).length) payload.tokens_by_model = byModel;
  // Drop undefined so the allowlist only sees present fields.
  for (const k of Object.keys(payload)) if (payload[k] === undefined) delete payload[k];
  for (const s of payload.stages as Array<Record<string, unknown>>) {
    for (const k of Object.keys(s)) if (s[k] === undefined) delete s[k];
  }
  // One `specship.stage/1` per stage attempt (REQ-DEVPORTAL-008).
  const stageEvents: StageEvent[] = [];
  const history = readWorkState(projectRoot).history;
  for (const s of stageList) {
    const base = { workflow: run.workflow_name, stage: s.id, kind: s.kind, model: s.model, requirement, work_state: workStateAt(history, s.firstAt) };
    if (s.kind === 'gate') {
      const fails = gateFails.get(s.id) ?? [];
      for (const f of fails) {
        stageEvents.push({ attempt: f.attempt, at: f.at, payload: { ...base, status: 'failed', attempt: f.attempt, gate_outcome: 'fail' } });
      }
      if (s.status === 'completed') {
        const attempt = fails.length + 1;
        stageEvents.push({
          attempt,
          at: s.firstAt + (s.duration_ms ?? 0),
          payload: { ...base, status: 'completed', attempt, gate_outcome: 'pass', duration_ms: s.duration_ms },
        });
      }
      continue;
    }
    const a = approvals.get(s.id);
    if (s.kind === 'approval') {
      stageEvents.push({
        attempt: 1,
        at: a?.at ?? s.firstAt,
        payload: {
          ...base,
          status: s.status,
          attempt: 1,
          decision: a?.decision ?? (s.status === 'completed' ? 'auto' : undefined),
          human_wait_ms: a?.waitMs ?? 0,
        },
      });
      continue;
    }
    // One event per attempt (REQ-DEVPORTAL-008), each with its own tokens (REQ-USAGE-003.A3).
    const tries = s.tries.length ? s.tries : [{ startedAt: s.firstAt }];
    tries.forEach((a, i) => {
      const last = i === tries.length - 1;
      const attempt = last ? Math.max(s.attempts, tries.length) : i + 1;
      const m = a.model ?? s.model ?? model;
      stageEvents.push({
        attempt,
        at: a.settledAt ?? s.firstAt + (s.duration_ms ?? 0),
        payload: {
          ...base,
          model: m,
          work_state: workStateAt(history, a.startedAt),
          status: last ? s.status : a.status ?? 'failed',
          attempts: s.attempts,
          attempt,
          duration_ms: last ? s.duration_ms : a.duration_ms,
          tokens: a.tokens ? { [m ?? 'unknown']: a.tokens } : undefined,
        },
      });
    });
  }
  for (const e of stageEvents) for (const k of Object.keys(e.payload)) if (e.payload[k] === undefined) delete e.payload[k];
  return { runId: run.id, occurredAt: new Date(completed ?? Date.now()).toISOString(), payload, stageEvents };
}

type Counts = { input_tokens?: number; output_tokens?: number; cached_tokens?: number; total_tokens?: number };

/** A runner's stats.tokens as the six-count names; only counts it reported (REQ-USAGE-001). */
function countsOf(t: Record<string, unknown>): Counts {
  const c: Counts = {};
  const put = (k: keyof Counts, v: unknown): void => {
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) c[k] = Math.round(v);
  };
  put('input_tokens', t.input);
  put('output_tokens', t.output);
  put('cached_tokens', t.cached);
  put('total_tokens', t.total);
  return c;
}

function addCounts(a: Counts, b: Counts): Counts {
  const out: Counts = { ...a };
  for (const [k, v] of Object.entries(b) as Array<[keyof Counts, number]>) out[k] = (out[k] ?? 0) + v;
  return out;
}

/** The work state at a moment, from the work state's history; idle before any entry. */
export function workStateAt(history: ReadonlyArray<{ to: string; at: string }>, atMs: number): string {
  let state = 'idle';
  for (const h of history) {
    const t = Date.parse(h.at);
    if (Number.isFinite(t) && t <= atMs) state = h.to;
  }
  return state;
}

/** One stage attempt, as `specship.stage/1` (REQ-DEVPORTAL-008). */
export interface StageEvent {
  attempt: number;
  at: number;
  payload: Record<string, unknown>;
}

/** Build a run's report and queue it under its stable event id. */
export function queueRunReport(db: SqliteDatabase, projectRoot: string, runId: string): EmitResult {
  const { runId: id, occurredAt, payload, stageEvents } = buildRunReport(db, projectRoot, runId);
  for (const e of stageEvents) {
    emitEvent(db, projectRoot, {
      schema: 'specship.stage/1',
      payload: e.payload,
      runId: id,
      eventId: stableEventId(id, 'stage', String(e.payload.stage), e.attempt),
      occurredAt: new Date(e.at).toISOString(),
    });
  }
  return emitEvent(db, projectRoot, {
    schema: QUALITY_SCHEMA,
    payload,
    runId: id,
    eventId: reportEventId(id),
    occurredAt,
  });
}

/**
 * Executor hook (REQ-TELEM-006.A4): queue a settled run's report when
 * telemetry is configured. Never throws — telemetry must not affect a run.
 */
export function queueRunReportIfConfigured(db: SqliteDatabase, projectRoot: string | undefined, runId: string): boolean {
  if (!projectRoot) return false;
  try {
    if (!resolveTelemetryConfig(projectRoot)) return false;
    queueRunReport(db, projectRoot, runId);
    return true;
  } catch {
    return false;
  }
}

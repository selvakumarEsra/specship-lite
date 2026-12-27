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
import { emitEvent, type EmitResult } from './emit';
import { resolveIdentity } from './identity';
import { QUALITY_SCHEMA } from './schemas';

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
} {
  const run = findRun(db, runId);
  const inputs = parseJson(run.inputs);
  const meta = parseJson(run.metadata);
  const events = db
    .prepare('SELECT event_type, data, created_at FROM workflow_events WHERE workflow_run_id = ? ORDER BY created_at, id')
    .all(run.id) as EventRow[];

  // Stages: attempts = starts; status/duration from the last start → settle.
  interface Stage { id: string; kind?: string; attempts: number; lastStart?: number; status?: string; duration_ms?: number; model?: string; firstAt: number }
  const stages = new Map<string, Stage>();
  // BASE-DOC REQ-BASE-007.A2 — tokens per stage, summed over its attempts.
  const cost = new Map<string, { input_tokens?: number; output_tokens?: number; cached_tokens?: number }>();
  const humanApproved = new Set<string>();
  let rejections = 0;
  let model: string | undefined;
  for (const e of events) {
    const d = parseJson(e.data);
    const stepId = str(d.stepId) ?? str(d.nodeId);
    if (e.event_type === 'approval_granted' && stepId) humanApproved.add(stepId);
    if (e.event_type === 'approval_rejected') rejections++;
    if (!stepId || !['step_started', 'step_completed', 'step_failed', 'step_skipped'].includes(e.event_type)) continue;
    let s = stages.get(stepId);
    if (!s) {
      s = { id: stepId, attempts: 0, firstAt: e.created_at };
      stages.set(stepId, s);
    }
    if (e.event_type === 'step_started') {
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
    if (tokens) {
      const c = cost.get(stepId) ?? {};
      const add = (k: keyof typeof c, v: unknown): void => {
        if (typeof v === 'number' && Number.isFinite(v) && v >= 0) c[k] = (c[k] ?? 0) + Math.round(v);
      };
      add('input_tokens', tokens.input);
      add('output_tokens', tokens.output);
      add('cached_tokens', tokens.cached);
      if (Object.keys(c).length) cost.set(stepId, c);
    }
    const m = str(stats.model);
    if (m) {
      s.model = m;
      model = model ?? m;
    }
  }
  const stageList = [...stages.values()].sort((a, b) => a.firstAt - b.firstAt);
  const approvalStages = stageList.filter((s) => s.kind === 'approval' && s.status === 'completed');
  const autoApprovals = approvalStages.filter((s) => !humanApproved.has(s.id)).length;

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
    },
    tests: testTotals(projectRoot, verifyReportPath(projectRoot, run.id)),
    cost: cost.size ? Object.fromEntries(cost) : undefined,
  };
  // Drop undefined so the allowlist only sees present fields.
  for (const k of Object.keys(payload)) if (payload[k] === undefined) delete payload[k];
  for (const s of payload.stages as Array<Record<string, unknown>>) {
    for (const k of Object.keys(s)) if (s[k] === undefined) delete s[k];
  }
  return { runId: run.id, occurredAt: new Date(completed ?? Date.now()).toISOString(), payload };
}

/** Build a run's report and queue it under its stable event id. */
export function queueRunReport(db: SqliteDatabase, projectRoot: string, runId: string): EmitResult {
  const { runId: id, occurredAt, payload } = buildRunReport(db, projectRoot, runId);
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

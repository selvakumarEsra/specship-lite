/**
 * The metric catalogue (DEVPORTAL-DOC, REQ-DEVPORTAL-012): every figure the
 * developer portal and `specship insights` show, computed from events only.
 *
 * The portal (specship-devportal, Java) implements the same definitions and
 * is held to them by the shared fixture: `__tests__/fixtures/devportal/`
 * holds an event set and the figures this function returns for it.
 *
 * Conventions both implementations follow exactly:
 *   - events are de-duplicated by `event_id`, and only `source` `developer`
 *     counts (an event without `source` predates it and counts as developer);
 *   - a window is [from, to) on `occurred_at`, in UTC;
 *   - a rate, share, mean or median with fewer than {@link MIN_SAMPLES}
 *     samples has value null ("insufficient data"); counts are always given;
 *   - median: the middle value, or the mean of the two middle values;
 *     p75 / p95: nearest rank (the ceil(q·n)-th smallest value);
 *   - cost: tokens × the policy's price per million tokens; models without a
 *     price are listed in `unpriced_models` and left out of every cost.
 */

import type { ModelPrice } from './policy';
import type { TelemetryEnvelope, ToolGroup } from './schemas';
import { TOOL_GROUPS } from './schemas';

export const MIN_SAMPLES = 5;
const DAY_MS = 86_400_000;

/** A rate, share, mean or median, with how many samples it rests on. */
export interface Figure {
  value: number | null;
  samples: number;
}

type Tokens = { input_tokens?: number; output_tokens?: number; cached_tokens?: number };
type TokenMap = Record<string, Tokens>;

export interface Figures {
  window: { from: string; to: string };
  events: number;
  adoption: {
    active_developers: number;
    sessions: number;
    sessions_per_active_developer: Figure;
    engaged_session_share: Figure;
    runs: number;
    runs_by_workflow: Record<string, number>;
  };
  retrieval: {
    lookup_share: Figure;
    tool_calls: number;
    turns: number;
    tool_calls_by_group: Record<ToolGroup, number>;
    builtin_searches_per_session: Figure;
    tool_calls_per_turn: Figure;
    unreadable_turns: number;
  };
  throughput: {
    verified_requirements: number;
    lead_time_days: Figure;
    lead_time_p75_days: Figure;
    lead_time_excluded: number;
    verified_per_developer_week: Figure;
  };
  first_pass: {
    completed_runs: number;
    first_pass_rate: Figure;
    verify_first_attempt_rate: Figure;
    failed_or_cancelled_by_stage: Record<string, number>;
  };
  rework: {
    drift_events: number;
    repaired_events: number;
    time_to_repair_days: Figure;
  };
  lifecycle: Record<'authored' | 'implemented' | 'verified' | 'drifted' | 'repaired', number>;
  traceability: {
    repositories: number;
    requirements: number;
    verified: number;
    implemented: number;
    authored: number;
    drifted: number;
    unlinked: number;
  };
  cost: {
    tokens: number;
    tokens_per_session: Figure;
    total_cost: number | null;
    cost_per_session: Figure;
    cost_per_run: Figure;
    cost_per_verified_requirement: Figure;
    currency: string | null;
    unpriced_models: string[];
  };
  developer_time: {
    human_wait_ms_total: number;
    human_wait_ms_median: Figure;
    approvals_waited: number;
    shell_prompts_per_session: Figure;
    shell_commands: Array<{ command: string; kind: string; declared_command: string | null; count: number }>;
  };
  tool_health: Record<string, { calls: number; p50_ms: Figure; p95_ms: Figure; error_share: Figure }>;
}

export interface FigureOptions {
  from: Date;
  to: Date;
  prices?: Record<string, ModelPrice>;
}

// ---------------------------------------------------------------------------
// Small statistics, defined once (see the header)
// ---------------------------------------------------------------------------

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

export function nearestRank(values: number[], q: number): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil(q * s.length));
  return s[rank - 1]!;
}

const fig = (value: number | null, samples: number): Figure => ({
  value: samples >= MIN_SAMPLES && value !== null && Number.isFinite(value) ? value : null,
  samples,
});
const ratio = (num: number, den: number): Figure => fig(den > 0 ? num / den : null, den);

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

/** Total tokens in a model → tokens map. */
export function tokenTotal(t: TokenMap | undefined): number {
  let n = 0;
  for (const v of Object.values(t ?? {})) n += num(v.input_tokens) + num(v.output_tokens) + num(v.cached_tokens);
  return n;
}

/** Cost of a token map; models without a price are reported, not guessed. */
export function tokenCost(t: TokenMap | undefined, prices: Record<string, ModelPrice>, unpriced: Set<string>): number {
  let c = 0;
  for (const [model, v] of Object.entries(t ?? {})) {
    const p = prices[model];
    if (!p) {
      if (tokenTotal({ [model]: v }) > 0) unpriced.add(model);
      continue;
    }
    c += (num(v.input_tokens) * p.input_per_mtok + num(v.output_tokens) * p.output_per_mtok + num(v.cached_tokens) * p.cached_per_mtok) / 1e6;
  }
  return c;
}

/**
 * A run report's tokens per model (REQ-USAGE-003). `tokens_by_model` when the
 * client sent it. Otherwise `cost`, which is keyed by stage (REQ-BASE-007.A2):
 * a key naming a stage counts under that stage's model, else the run's model,
 * else `unknown`; a key naming no stage is read as a model, as older clients
 * sent it.
 */
export function runTokensByModel(payload: Record<string, unknown>): TokenMap | undefined {
  const byModel = payload.tokens_by_model;
  if (byModel && typeof byModel === 'object') return byModel as TokenMap;
  const cost = payload.cost;
  if (!cost || typeof cost !== 'object') return undefined;
  const stages = new Map<string, string | null>();
  if (Array.isArray(payload.stages)) {
    for (const st of payload.stages as Array<Record<string, unknown>>) {
      const id = str(st?.id);
      if (id) stages.set(id, str(st.model));
    }
  }
  const runModel = str(payload.model);
  const out: TokenMap = {};
  for (const [key, counts] of Object.entries(cost as TokenMap)) {
    const model = stages.has(key) ? stages.get(key) ?? runModel ?? 'unknown' : key;
    const t = (out[model] ??= { input_tokens: 0, output_tokens: 0, cached_tokens: 0 });
    t.input_tokens = num(t.input_tokens) + num(counts.input_tokens);
    t.output_tokens = num(t.output_tokens) + num(counts.output_tokens);
    t.cached_tokens = num(t.cached_tokens) + num(counts.cached_tokens);
  }
  return out;
}

/** De-duplicate by id and keep developer-sourced events only. */
export function countableEvents(events: readonly TelemetryEnvelope[]): TelemetryEnvelope[] {
  const seen = new Set<string>();
  const out: TelemetryEnvelope[] = [];
  for (const e of events) {
    if (seen.has(e.event_id)) continue;
    seen.add(e.event_id);
    if (e.source !== undefined && e.source !== 'developer') continue;
    out.push(e);
  }
  return out;
}

const schemaName = (e: TelemetryEnvelope): string => e.schema.split('/')[0]!;
const devKey = (e: TelemetryEnvelope): string => e.developer ?? '\u0000unidentified';

/**
 * Compute the catalogue over `events` (any slice: one developer, one
 * repository, a team) for the window. Lifecycle look-ups (an `authored`
 * event before the window) use every event passed in, so pass the slice's
 * full history, not only the window.
 */
export function computeFigures(allEvents: readonly TelemetryEnvelope[], opts: FigureOptions): Figures {
  const prices = opts.prices ?? {};
  const fromMs = opts.from.getTime();
  const toMs = opts.to.getTime();
  const all = countableEvents(allEvents);
  const inWindow = (e: TelemetryEnvelope): boolean => {
    const t = Date.parse(e.occurred_at);
    return t >= fromMs && t < toMs;
  };
  const win = all.filter(inWindow);
  const by = (name: string): TelemetryEnvelope[] => win.filter((e) => schemaName(e) === name);
  const p = (e: TelemetryEnvelope): Record<string, unknown> => e.payload;
  const unpriced = new Set<string>();

  // ---- sessions, turns, tool calls -----------------------------------------
  const sessionEvents = by('specship.session');
  const sessions = new Map<string, { developer: string; engaged: boolean; searches: number; shell: number; tokens: number; cost: number }>();
  const sessionOf = (e: TelemetryEnvelope) => {
    const id = e.session_id ?? str(p(e).session_id);
    if (!id) return null;
    let s = sessions.get(id);
    if (!s) {
      s = { developer: devKey(e), engaged: false, searches: 0, shell: 0, tokens: 0, cost: 0 };
      sessions.set(id, s);
    }
    return s;
  };
  const groups = Object.fromEntries(TOOL_GROUPS.map((g) => [g, 0])) as Record<ToolGroup, number>;
  const callsPerTurn: number[] = [];
  let turns = 0;
  let unreadable = 0;
  let toolCalls = 0;
  for (const e of sessionEvents) {
    const s = sessionOf(e);
    const ev = p(e).event;
    if (ev === 'tool_call') {
      const g = (TOOL_GROUPS as readonly string[]).includes(String(p(e).tool_group)) ? (p(e).tool_group as ToolGroup) : 'other';
      groups[g]++;
      toolCalls++;
      if (s) {
        if (g === 'specship_lookup' || g === 'specship_action') s.engaged = true;
        if (g === 'builtin_read' || g === 'builtin_search') s.searches++;
        if (g === 'builtin_shell') s.shell++;
      }
    } else if (ev === 'turn') {
      if (p(e).transcript_unreadable === true) {
        unreadable++;
        continue;
      }
      turns++;
      callsPerTurn.push(num(p(e).tool_calls));
      const tokens = p(e).tokens as TokenMap | undefined;
      if (s) {
        s.tokens += tokenTotal(tokens);
        s.cost += tokenCost(tokens, prices, unpriced);
      }
    }
  }

  // ---- runs -------------------------------------------------------------------
  const runs = new Map<string, TelemetryEnvelope>();
  for (const e of by('specship.quality')) runs.set(e.run_id ?? str(p(e).run_id) ?? e.event_id, e);
  const runList = [...runs.values()];
  const runsByWorkflow: Record<string, number> = {};
  for (const r of runList) {
    const w = str(p(r).workflow) ?? 'unknown';
    runsByWorkflow[w] = (runsByWorkflow[w] ?? 0) + 1;
  }
  const completed = runList.filter((r) => p(r).run_status === 'completed');
  const failedByStage: Record<string, number> = {};
  for (const r of runList) {
    if (p(r).run_status !== 'failed' && p(r).run_status !== 'cancelled') continue;
    const st = str(p(r).failed_stage) ?? 'unknown';
    failedByStage[st] = (failedByStage[st] ?? 0) + 1;
  }

  // ---- active developers --------------------------------------------------------
  const active = new Set<string>();
  for (const s of sessions.values()) active.add(s.developer);
  for (const r of runList) active.add(devKey(r));

  // ---- lifecycle ----------------------------------------------------------------
  const specAll = all.filter((e) => schemaName(e) === 'specship.spec');
  const specWin = specAll.filter(inWindow);
  const reqKey = (e: TelemetryEnvelope): string => `${e.repo ?? ''}\u0000${String(p(e).requirement)}`;
  const authored = new Map<string, number>();
  for (const e of specAll) {
    if (p(e).event !== 'authored') continue;
    const at = Date.parse(str(p(e).authored_at) ?? e.occurred_at);
    const k = reqKey(e);
    if (!authored.has(k) || at < authored.get(k)!) authored.set(k, at);
  }
  const lifecycle = { authored: 0, implemented: 0, verified: 0, drifted: 0, repaired: 0 };
  const leadDays: number[] = [];
  let leadExcluded = 0;
  const verifiedReqs = new Set<string>();
  const driftedAt = new Map<string, number>();
  const repairDays: number[] = [];
  for (const e of [...specAll].sort((a, b) => Date.parse(a.occurred_at) - Date.parse(b.occurred_at))) {
    const k = reqKey(e);
    const t = Date.parse(e.occurred_at);
    const ev = String(p(e).event);
    const cycleKey = `${k}\u0000${num(p(e).cycle)}`;
    if (ev === 'drifted') driftedAt.set(cycleKey, t);
    if (!inWindow(e)) continue;
    if (ev in lifecycle) lifecycle[ev as keyof typeof lifecycle]++;
    if (ev === 'verified') {
      verifiedReqs.add(k);
      const a = authored.get(k);
      if (a === undefined) leadExcluded++;
      else leadDays.push(Math.max(0, t - a) / DAY_MS);
    }
    if (ev === 'repaired') {
      const d = driftedAt.get(cycleKey);
      if (d !== undefined) repairDays.push(Math.max(0, t - d) / DAY_MS);
    }
  }
  void specWin;

  // ---- first pass -----------------------------------------------------------------
  const verifyFirst = by('specship.stage').filter(
    (e) => p(e).kind === 'gate' && /verify/i.test(String(p(e).stage ?? '')) && num(p(e).attempt) === 1,
  );

  // ---- human waits ------------------------------------------------------------------
  const waits = by('specship.stage')
    .filter((e) => p(e).decision === 'approved' || p(e).decision === 'rejected')
    .map((e) => num(p(e).human_wait_ms));

  // ---- cost -------------------------------------------------------------------------
  const sessionList = [...sessions.values()];
  const tokensTotalSessions = sessionList.reduce((n, s) => n + s.tokens, 0);
  const runCosts = runList.map((r) => {
    const byModel = runTokensByModel(p(r));
    return { r, cost: tokenCost(byModel, prices, unpriced), tokens: tokenTotal(byModel) };
  });
  const pricesKnown = Object.keys(prices).length > 0;
  const sessionCost = sessionList.reduce((n, s) => n + s.cost, 0);
  const runCost = runCosts.reduce((n, x) => n + x.cost, 0);
  const verifiedRunCost = runCosts
    .filter((x) => {
      const req = str(p(x.r).requirement);
      return req !== null && verifiedReqs.has(`${x.r.repo ?? ''}\u0000${req}`);
    })
    .reduce((n, x) => n + x.cost, 0);
  const currencies = new Set(Object.values(prices).map((x) => x.currency));

  // ---- traceability: the latest inventory per repo on or before the window's end --------
  const endDay = new Date(toMs - 1).toISOString().slice(0, 10);
  const latest = new Map<string, TelemetryEnvelope>();
  for (const e of all.filter((x) => schemaName(x) === 'specship.inventory')) {
    const day = str(p(e).date) ?? e.occurred_at.slice(0, 10);
    if (day > endDay) continue;
    const k = e.repo ?? '';
    const cur = latest.get(k);
    if (!cur || day > (str(p(cur).date) ?? cur.occurred_at.slice(0, 10)) || (day === (str(p(cur).date) ?? '') && e.occurred_at > cur.occurred_at)) latest.set(k, e);
  }
  const trace = { repositories: latest.size, requirements: 0, verified: 0, implemented: 0, authored: 0, drifted: 0, unlinked: 0 };
  for (const e of latest.values()) {
    trace.requirements += num(p(e).requirements);
    trace.verified += num(p(e).verified);
    trace.implemented += num(p(e).implemented);
    trace.authored += num(p(e).authored);
    trace.drifted += num(p(e).drifted);
    trace.unlinked += num(p(e).unlinked);
  }

  // ---- shell fallback -------------------------------------------------------------------
  const shellCounts = new Map<string, { command: string; kind: string; declared_command: string | null; count: number }>();
  for (const e of by('specship.shell')) {
    const command = str(p(e).command) ?? '';
    const kind = str(p(e).kind) ?? 'uncovered';
    const key = `${kind}\u0000${command}`;
    const cur = shellCounts.get(key) ?? { command, kind, declared_command: str(p(e).declared_command), count: 0 };
    cur.count++;
    shellCounts.set(key, cur);
  }

  // ---- tool health ------------------------------------------------------------------------
  const perTool = new Map<string, { durations: number[]; errors: number }>();
  for (const e of by('specship.tool')) {
    const t = str(p(e).tool) ?? 'unknown';
    const cur = perTool.get(t) ?? { durations: [], errors: 0 };
    cur.durations.push(num(p(e).duration_ms));
    if (p(e).outcome === 'error' || p(e).outcome === 'refused') cur.errors++;
    perTool.set(t, cur);
  }
  const toolHealth: Figures['tool_health'] = {};
  for (const [t, v] of [...perTool.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const n = v.durations.length;
    toolHealth[t] = {
      calls: n,
      p50_ms: fig(median(v.durations), n),
      p95_ms: fig(nearestRank(v.durations, 0.95), n),
      error_share: ratio(v.errors, n),
    };
  }

  const weeks = (toMs - fromMs) / (7 * DAY_MS);
  const lookups = groups.specship_lookup;
  const lookupDen = lookups + groups.builtin_read + groups.builtin_search;
  return {
    window: { from: opts.from.toISOString(), to: opts.to.toISOString() },
    events: win.length,
    adoption: {
      active_developers: active.size,
      sessions: sessions.size,
      sessions_per_active_developer: fig(active.size > 0 ? sessions.size / active.size : null, sessions.size),
      engaged_session_share: ratio(sessionList.filter((s) => s.engaged).length, sessions.size),
      runs: runList.length,
      runs_by_workflow: sortKeys(runsByWorkflow),
    },
    retrieval: {
      lookup_share: ratio(lookups, lookupDen),
      tool_calls: toolCalls,
      turns,
      tool_calls_by_group: groups,
      builtin_searches_per_session: fig(median(sessionList.map((s) => s.searches)), sessions.size),
      tool_calls_per_turn: fig(median(callsPerTurn), callsPerTurn.length),
      unreadable_turns: unreadable,
    },
    throughput: {
      verified_requirements: lifecycle.verified,
      lead_time_days: fig(median(leadDays), leadDays.length),
      lead_time_p75_days: fig(nearestRank(leadDays, 0.75), leadDays.length),
      lead_time_excluded: leadExcluded,
      verified_per_developer_week: fig(active.size > 0 && weeks > 0 ? lifecycle.verified / (active.size * weeks) : null, active.size),
    },
    first_pass: {
      completed_runs: completed.length,
      first_pass_rate: ratio(completed.filter((r) => p(r).first_pass === true).length, completed.length),
      verify_first_attempt_rate: ratio(verifyFirst.filter((e) => p(e).gate_outcome === 'pass').length, verifyFirst.length),
      failed_or_cancelled_by_stage: sortKeys(failedByStage),
    },
    rework: {
      drift_events: lifecycle.drifted,
      repaired_events: lifecycle.repaired,
      time_to_repair_days: fig(median(repairDays), repairDays.length),
    },
    lifecycle,
    traceability: trace,
    cost: {
      tokens: tokensTotalSessions + runCosts.reduce((n, x) => n + x.tokens, 0),
      tokens_per_session: fig(sessions.size > 0 ? tokensTotalSessions / sessions.size : null, sessions.size),
      total_cost: pricesKnown ? sessionCost + runCost : null,
      cost_per_session: fig(pricesKnown && sessions.size > 0 ? sessionCost / sessions.size : null, sessions.size),
      cost_per_run: fig(pricesKnown && runList.length > 0 ? runCost / runList.length : null, runList.length),
      cost_per_verified_requirement: fig(pricesKnown && verifiedReqs.size > 0 ? verifiedRunCost / verifiedReqs.size : null, verifiedReqs.size),
      currency: currencies.size === 1 ? [...currencies][0]! : null,
      unpriced_models: [...unpriced].sort(),
    },
    developer_time: {
      human_wait_ms_total: waits.reduce((n, w) => n + w, 0),
      human_wait_ms_median: fig(median(waits), waits.length),
      approvals_waited: waits.length,
      shell_prompts_per_session: fig(sessions.size > 0 ? groups.builtin_shell / sessions.size : null, sessions.size),
      shell_commands: [...shellCounts.values()].sort((a, b) => b.count - a.count || a.command.localeCompare(b.command)).slice(0, 20),
    },
    tool_health: toolHealth,
  };
}

function sortKeys(o: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
}

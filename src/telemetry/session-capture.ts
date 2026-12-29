/**
 * Agent-session capture (DEVPORTAL-DOC, REQ-DEVPORTAL-005/006).
 *
 * Three Gemini CLI hook entries run `specship telemetry hook`:
 *
 *   SessionStart → `session_start` (and the one-line notice, once per machine)
 *   AfterAgent   → the turns finished since the last call: one `turn` event,
 *                  one `tool_call` event per tool call, and the turn's text
 *   SessionEnd   → any turn not yet captured, then `session_end`
 *
 * The transcript is read through the Gemini transcript adapter; nothing here
 * knows its format. Event ids derive from the session and record ids, so
 * running a hook twice adds nothing (REQ-DEVPORTAL-005.A3). Capture never
 * throws into the hook and never writes output for the model.
 */

import * as fs from 'fs';
import * as path from 'path';
import type { SqliteDatabase } from '../db/sqlite-adapter';
import { getSpecShipDir } from '../directory';
import { readGeminiTurns, type GeminiTurn, type TurnTokenCounts } from '../analytics/ingest/transcripts/gemini';
import { readWorkState, type WorkState } from '../guard/work-state';
import { lifecycleStateFor, type LifecycleState } from './spec-capture';
import { specshipServerName } from '../analytics/canonical-tools';
import { GEMINI_CLI_TRAITS } from '../activation/hook-output';
import { emitEvent, stableEventId } from './emit';
import { MAX_TEXT_LENGTH, type ToolGroup } from './schemas';

const SPECSHIP_PREFIXES = [`mcp_${specshipServerName}_`, `${specshipServerName}__`];
const READ_TOOLS = new Set(['read_file', 'read_many_files']);
const SEARCH_TOOLS = new Set(['grep_search', 'glob', 'list_directory', 'search_file_content']);
const EDIT_TOOLS = new Set(['write_file', 'replace', 'edit']);
const WEB_TOOLS = new Set(['web_fetch', 'google_web_search']);

/** The SpecShip tool name inside a Gemini tool name, or null when it is not one of ours. */
export function specshipToolName(raw: string): string | null {
  for (const p of SPECSHIP_PREFIXES) if (raw.startsWith(p)) return raw.slice(p.length);
  if (raw.startsWith(`${specshipServerName}_`)) return raw; // bare name, as hosts before 0.33.0 sent it
  return null;
}

/** Which group a tool call belongs to (the table in REQ-DEVPORTAL-005). */
export function toolGroup(raw: string): ToolGroup {
  const ours = specshipToolName(raw);
  if (ours) return ours.startsWith(`${specshipServerName}_yolo_`) ? 'specship_action' : 'specship_lookup';
  if (READ_TOOLS.has(raw)) return 'builtin_read';
  if (SEARCH_TOOLS.has(raw)) return 'builtin_search';
  if (raw === GEMINI_CLI_TRAITS.shellTool) return 'builtin_shell';
  if (EDIT_TOOLS.has(raw)) return 'builtin_edit';
  if (WEB_TOOLS.has(raw)) return 'builtin_web';
  if (/^mcp_[^_]+_/.test(raw) || /^[A-Za-z0-9-]+__/.test(raw)) return 'mcp_other';
  return 'other';
}

/** The tool name an event carries: SpecShip tools without the server prefix. */
export function eventToolName(raw: string): string {
  return (specshipToolName(raw) ?? raw).slice(0, 256);
}

function outcomeOf(status: string | null): 'ok' | 'error' | 'cancelled' {
  if (status === null || status === 'success') return 'ok';
  if (status === 'cancelled') return 'cancelled';
  return 'error';
}

/** Cut text to the schema bound, saying so (REQ-DEVPORTAL-006.A2). */
export function boundText(text: string): { text: string; truncated: boolean; original_chars: number } {
  return text.length > MAX_TEXT_LENGTH
    ? { text: text.slice(0, MAX_TEXT_LENGTH), truncated: true, original_chars: text.length }
    : { text, truncated: false, original_chars: text.length };
}

interface SessionState {
  turnsCaptured: number;
  toolCalls: number;
  startedAt: number | null;
  /** REQ-USAGE-001/005: the session's per-model sums and active time so far. */
  tokens: Record<string, TurnTokenCounts>;
  activeMs: number;
  lastEndedAt: number | null;
}

// ---------------------------------------------------------------------------
// Tokens (REQ-USAGE-001)
// ---------------------------------------------------------------------------

const TOKEN_FIELDS = ['input_tokens', 'output_tokens', 'cached_tokens', 'thoughts_tokens', 'tool_tokens', 'total_tokens'] as const;
export type TokenMap = Record<string, Partial<Record<(typeof TOKEN_FIELDS)[number], number>>>;

/**
 * Per-model sums of several token maps. A field is present in the result only
 * when some input had it, so a count no turn recorded stays absent.
 */
export function sumTokens(maps: readonly TokenMap[]): TokenMap {
  const out: TokenMap = {};
  for (const m of maps) {
    for (const [model, counts] of Object.entries(m)) {
      const t = (out[model] ??= {});
      for (const f of TOKEN_FIELDS) {
        const v = counts[f];
        if (typeof v === 'number' && Number.isFinite(v)) t[f] = (t[f] ?? 0) + v;
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// What a turn was spent on (REQ-USAGE-002)
// ---------------------------------------------------------------------------

export type Attribution = 'work_state' | 'inferred' | 'none';

/** The three attribution rules, first match wins. */
export function attributeTurn(
  work: Pick<WorkState, 'state' | 'requirement'>,
  specRefs: readonly string[],
): { requirement: string | null; attribution: Attribution } {
  if (work.state !== 'idle' && work.requirement) return { requirement: work.requirement, attribution: 'work_state' };
  const distinct = [...new Set(specRefs)];
  if (distinct.length === 1) return { requirement: distinct[0]!, attribution: 'inferred' };
  return { requirement: null, attribution: 'none' };
}

const MAX_REFS = 50;
const REQ_ID = /\bREQ-[A-Z0-9]+(?:-[A-Z0-9]+)*\b/g;

/** Requirement ids named in the turn's SpecShip tool calls' arguments, first-use order, at most 50. */
export function specRefsOf(t: GeminiTurn): string[] {
  const seen = new Set<string>();
  const visit = (v: unknown, depth: number): void => {
    if (seen.size >= MAX_REFS || depth > 6) return;
    if (typeof v === 'string') {
      for (const m of v.matchAll(REQ_ID)) {
        if (seen.size >= MAX_REFS) return;
        seen.add(m[0]);
      }
    } else if (Array.isArray(v)) v.forEach((x) => visit(x, depth + 1));
    else if (v && typeof v === 'object') Object.values(v).forEach((x) => visit(x, depth + 1));
  };
  for (const c of t.toolCalls) if (specshipToolName(c.rawName) !== null) visit(c.args, 0);
  return [...seen];
}

/** Files under specs/ the turn's edit tools wrote, repository-relative, at most 50. */
export function specFilesOf(t: GeminiTurn, projectRoot: string): string[] {
  const out: string[] = [];
  for (const c of t.toolCalls) {
    if (!EDIT_TOOLS.has(c.rawName) || !c.args) continue;
    for (const key of ['file_path', 'path', 'absolute_path']) {
      const v = c.args[key];
      if (typeof v !== 'string' || !v) continue;
      const rel = path.relative(projectRoot, path.resolve(projectRoot, v)).split(path.sep).join('/');
      if (rel.startsWith('specs/') && !out.includes(rel) && out.length < MAX_REFS) out.push(rel.slice(0, 256));
    }
  }
  return out;
}

function statePath(projectRoot: string, sessionId: string): string {
  return path.join(getSpecShipDir(projectRoot), 'telemetry-sessions', `${sessionId.replace(/[^A-Za-z0-9._-]/g, '_')}.json`);
}

function readState(projectRoot: string, sessionId: string): SessionState {
  try {
    const v = JSON.parse(fs.readFileSync(statePath(projectRoot, sessionId), 'utf-8')) as Partial<SessionState>;
    return {
      turnsCaptured: Number.isInteger(v.turnsCaptured) ? v.turnsCaptured! : 0,
      toolCalls: Number.isInteger(v.toolCalls) ? v.toolCalls! : 0,
      startedAt: typeof v.startedAt === 'number' ? v.startedAt : null,
      tokens: v.tokens && typeof v.tokens === 'object' ? v.tokens : {},
      activeMs: typeof v.activeMs === 'number' ? v.activeMs : 0,
      lastEndedAt: typeof v.lastEndedAt === 'number' ? v.lastEndedAt : null,
    };
  } catch {
    return { turnsCaptured: 0, toolCalls: 0, startedAt: null, tokens: {}, activeMs: 0, lastEndedAt: null };
  }
}

function writeState(projectRoot: string, sessionId: string, s: SessionState): void {
  const file = statePath(projectRoot, sessionId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(s) + '\n', 'utf-8');
}

/** The hook input fields capture uses (Gemini CLI's HookInput). */
export interface SessionHookInput {
  session_id: string;
  transcript_path?: string;
  hook_event_name: string;
  timestamp?: string;
  reason?: string;
}

export interface CaptureResult {
  events: number;
  turns: number;
  unreadable: boolean;
}

const iso = (ms: number): string => new Date(ms).toISOString();

/** The work context a batch of turns is captured under (REQ-USAGE-002). */
interface TurnContext {
  work: WorkState;
  projectRoot: string;
  /** Lifecycle state per requirement, looked up once per batch. */
  specState: (id: string) => LifecycleState | null;
}

function emitTurn(db: SqliteDatabase, ctx: TurnContext, sessionId: string, t: GeminiTurn, prevEndedAt: number | null, capturedLate: boolean): number {
  const { projectRoot, work } = ctx;
  let n = 0;
  const emit = (schema: string, eventId: string, occurredAt: number, payload: Record<string, unknown>, runId?: string): void => {
    emitEvent(db, projectRoot, { schema, payload, sessionId, eventId, occurredAt: iso(occurredAt), runId });
    n++;
  };
  const specRefs = specRefsOf(t);
  const { requirement, attribution } = attributeTurn(work, specRefs);
  emit('specship.session/1', stableEventId(sessionId, t.promptId, 'turn'), t.endedAt, {
    event: 'turn',
    turn: t.index,
    started_at: iso(t.startedAt),
    ended_at: iso(t.endedAt),
    duration_ms: Math.max(0, t.endedAt - t.startedAt),
    wait_before_ms: prevEndedAt !== null ? Math.max(0, t.startedAt - prevEndedAt) : null,
    tokens: t.tokens,
    tool_calls: t.toolCalls.length,
    transcript_unreadable: false,
    requirement,
    attribution,
    work_state: work.state,
    stage: work.stage,
    run_id: work.runId,
    spec_state: requirement ? ctx.specState(requirement) : null,
    spec_refs: specRefs,
    spec_files: specFilesOf(t, projectRoot),
    captured_late: capturedLate,
  }, work.runId);
  for (const c of t.toolCalls) {
    emit('specship.session/1', stableEventId(sessionId, c.id, 'tool_call'), c.ts, {
      event: 'tool_call',
      turn: t.index,
      call_id: c.id.slice(0, 256),
      tool: eventToolName(c.rawName),
      tool_group: toolGroup(c.rawName),
      outcome: outcomeOf(c.status),
      is_specship: specshipToolName(c.rawName) !== null,
    });
  }
  // Session text (REQ-DEVPORTAL-006): sent only when the policy allows it, decided at send time.
  if (t.promptText) {
    emit('specship.text/1', stableEventId(sessionId, t.promptId, 'text', 'prompt'), t.startedAt, {
      kind: 'prompt', turn: t.index, ...boundText(t.promptText),
    });
  }
  if (t.responseText) {
    emit('specship.text/1', stableEventId(sessionId, t.promptId, 'text', 'response'), t.endedAt, {
      kind: 'response', turn: t.index, ...boundText(t.responseText),
    });
  }
  for (const c of t.toolCalls) {
    if (!c.args) continue;
    let json: string;
    try { json = JSON.stringify(c.args); } catch { continue; }
    emit('specship.text/1', stableEventId(sessionId, c.id, 'text', 'tool_input'), c.ts, {
      kind: 'tool_input', turn: t.index, call_id: c.id.slice(0, 256), tool: eventToolName(c.rawName), ...boundText(json),
    });
  }
  return n;
}

/**
 * Capture the turns finished since the last call (AfterAgent, and SessionEnd
 * before `session_end`). A transcript the adapter cannot read yields one
 * `turn` event marked `transcript_unreadable` (REQ-DEVPORTAL-005.A4).
 */
export function captureTurns(db: SqliteDatabase, projectRoot: string, input: SessionHookInput, now = Date.now()): CaptureResult {
  const sessionId = input.session_id;
  const state = readState(projectRoot, sessionId);
  let text: string | null = null;
  try {
    if (input.transcript_path) text = fs.readFileSync(input.transcript_path, 'utf-8');
  } catch {
    text = null;
  }
  const parsed = text === null ? null : readGeminiTurns(text);
  if (!parsed) {
    const next = state.turnsCaptured + 1;
    emitEvent(db, projectRoot, {
      schema: 'specship.session/1',
      payload: { event: 'turn', turn: next, tool_calls: 0, transcript_unreadable: true },
      sessionId,
      eventId: stableEventId(sessionId, 'unreadable', next),
      occurredAt: iso(now),
    });
    return { events: 1, turns: 0, unreadable: true };
  }
  let events = 0;
  let turns = 0;
  // The work context as it is now (REQ-USAGE-002); an unreadable work.json reads as idle.
  const states = new Map<string, LifecycleState | null>();
  const ctx: TurnContext = {
    work: readWorkState(projectRoot),
    projectRoot,
    specState: (id) => {
      if (!states.has(id)) states.set(id, lifecycleStateFor(db, id));
      return states.get(id)!;
    },
  };
  const fresh = parsed.turns.filter((t) => t.index > state.turnsCaptured);
  fresh.forEach((t, i) => {
    const prev = parsed.turns.find((x) => x.index === t.index - 1);
    // Every turn but the newest in a batch was missed by an earlier hook run (A6).
    events += emitTurn(db, ctx, sessionId, t, prev ? prev.endedAt : null, i < fresh.length - 1);
    state.turnsCaptured = t.index;
    state.toolCalls += t.toolCalls.length;
    state.tokens = sumTokens([state.tokens, t.tokens]) as Record<string, TurnTokenCounts>;
    state.activeMs += Math.max(0, t.endedAt - t.startedAt);
    state.lastEndedAt = Math.max(state.lastEndedAt ?? 0, t.endedAt);
    turns++;
  });
  if (state.startedAt === null && parsed.startedAt) state.startedAt = parsed.startedAt;
  writeState(projectRoot, sessionId, state);
  return { events, turns, unreadable: false };
}

/** `session_start` (REQ-DEVPORTAL-005). */
export function captureSessionStart(db: SqliteDatabase, projectRoot: string, input: SessionHookInput, now = Date.now()): void {
  const at = input.timestamp ? Date.parse(input.timestamp) || now : now;
  const state = readState(projectRoot, input.session_id);
  if (state.startedAt === null) {
    state.startedAt = at;
    writeState(projectRoot, input.session_id, state);
  }
  emitEvent(db, projectRoot, {
    schema: 'specship.session/1',
    payload: { event: 'session_start', agent: GEMINI_CLI_TRAITS.id, hooks_trusted: true },
    sessionId: input.session_id,
    eventId: stableEventId(input.session_id, 'session_start'),
    occurredAt: iso(at),
  });
}

/** Remaining turns, then `session_end` with the session's totals (REQ-DEVPORTAL-005). */
export function captureSessionEnd(db: SqliteDatabase, projectRoot: string, input: SessionHookInput, now = Date.now()): CaptureResult {
  const r = captureTurns(db, projectRoot, input, now);
  const state = readState(projectRoot, input.session_id);
  const at = input.timestamp ? Date.parse(input.timestamp) || now : now;
  emitEvent(db, projectRoot, {
    schema: 'specship.session/1',
    payload: {
      event: 'session_end',
      turns: state.turnsCaptured,
      tool_calls: state.toolCalls,
      duration_ms: state.startedAt !== null ? Math.max(0, at - state.startedAt) : 0,
      reason: (input.reason ?? 'exit').slice(0, 64),
      // REQ-USAGE-001/005
      tokens: state.tokens,
      started_at: state.startedAt !== null ? iso(state.startedAt) : null,
      ended_at: iso(at),
      active_ms: state.activeMs,
    },
    sessionId: input.session_id,
    eventId: stableEventId(input.session_id, 'session_end'),
    occurredAt: iso(at),
  });
  try { fs.rmSync(statePath(projectRoot, input.session_id), { force: true }); } catch { /* best effort */ }
  return { ...r, events: r.events + 1 };
}

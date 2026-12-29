/**
 * How many confirmations the agent's sessions needed (BATCH-DOC, REQ-BATCH-006).
 *
 * Under a no-auto-approve policy every tool call the agent makes is a prompt
 * for the developer, except a call a guard hook denied before the host asked.
 * This report counts them per session from the host's session files, and how
 * many were batches (specship_read, specship_edit, specship_steps), so the
 * developer can compare sessions before and after batching.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { GEMINI_CLI_TRAITS } from '../activation/hook-output';
import { listGeminiTranscriptFiles, readGeminiTurns } from './ingest/transcripts/gemini';

/** Batch tools and the argument that holds their items. */
const BATCH_ITEMS: Readonly<Record<string, string>> = { specship_read: 'files', specship_edit: 'edits', specship_steps: 'steps' };

export interface SessionPrompts {
  session_id: string;
  file: string;
  started_at: string;
  turns: number;
  tool_calls: number;
  /** Calls that needed the developer's confirmation: every call a guard did not deny. */
  confirmations: number;
  denied: number;
  /** Confirmations per tool. */
  by_tool: Record<string, number>;
  batches: number;
  batch_items: number;
}

export interface PromptReport {
  sessions: SessionPrompts[];
  totals: {
    sessions: number;
    turns: number;
    tool_calls: number;
    confirmations: number;
    denied: number;
    batches: number;
    batch_items: number;
    confirmations_per_turn: number | null;
    items_per_batch: number | null;
  };
}

/** A SpecShip tool's own name whatever prefix the host adds; any other tool keeps the host's name. */
export function reportToolName(raw: string): string {
  const at = raw.lastIndexOf('specship_');
  return at >= 0 ? raw.slice(at) : raw;
}

/** A call a guard hook denied before the host asked: no prompt was shown. */
function guardDenied(status: string | null, text: string | null | undefined): boolean {
  if (status === 'success') return false;
  return !!text && /SpecShip guard G\d+|^SpecShip: |SpecShip: (read|edit) files with specship_/m.test(text);
}

/** One session file's counts, or null when it cannot be read as a session. */
export function sessionPrompts(file: string): SessionPrompts | null {
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf-8');
  } catch {
    return null;
  }
  const parsed = readGeminiTurns(raw);
  if (!parsed) return null;
  const s: SessionPrompts = {
    session_id: parsed.sessionId,
    file,
    started_at: new Date(parsed.startedAt).toISOString(),
    turns: parsed.turns.length,
    tool_calls: 0,
    confirmations: 0,
    denied: 0,
    by_tool: {},
    batches: 0,
    batch_items: 0,
  };
  for (const t of parsed.turns) {
    for (const c of t.toolCalls) {
      s.tool_calls++;
      if (guardDenied(c.status, c.resultText)) {
        s.denied++;
        continue;
      }
      const tool = reportToolName(c.rawName);
      s.confirmations++;
      s.by_tool[tool] = (s.by_tool[tool] ?? 0) + 1;
      const key = BATCH_ITEMS[tool];
      if (key) {
        const items = c.args?.[key];
        s.batches++;
        s.batch_items += Array.isArray(items) ? items.length : 0;
      }
    }
  }
  return s;
}

/** The project's newest session files, newest first. */
export function projectSessionFiles(projectRoot: string, limit = 10, home = os.homedir()): string[] {
  const root = path.join(home, GEMINI_CLI_TRAITS.transcriptDir);
  const resolved = path.resolve(projectRoot);
  return listGeminiTranscriptFiles(root, { projectPaths: [resolved] })
    .filter((f) => f.projectPath === resolved)
    .map((f) => ({ f: f.filePath, m: safeMtime(f.filePath) }))
    .sort((a, b) => b.m - a.m)
    .slice(0, Math.max(1, limit))
    .map((x) => x.f);
}

function safeMtime(f: string): number {
  try {
    return fs.statSync(f).mtimeMs;
  } catch {
    return 0;
  }
}

const ratio = (a: number, b: number): number | null => (b > 0 ? Math.round((a / b) * 100) / 100 : null);

/** The report over the given session files (unreadable files are skipped). */
export function promptReport(files: readonly string[]): PromptReport {
  const sessions = files.map(sessionPrompts).filter((s): s is SessionPrompts => s !== null);
  const sum = (k: 'turns' | 'tool_calls' | 'confirmations' | 'denied' | 'batches' | 'batch_items'): number => sessions.reduce((n, s) => n + s[k], 0);
  const turns = sum('turns');
  const confirmations = sum('confirmations');
  const batches = sum('batches');
  const batchItems = sum('batch_items');
  return {
    sessions,
    totals: {
      sessions: sessions.length,
      turns,
      tool_calls: sum('tool_calls'),
      confirmations,
      denied: sum('denied'),
      batches,
      batch_items: batchItems,
      confirmations_per_turn: ratio(confirmations, turns),
      items_per_batch: ratio(batchItems, batches),
    },
  };
}

/** Plain-text rendering for the terminal. */
export function renderPromptReport(r: PromptReport): string {
  if (r.sessions.length === 0) return 'No agent sessions found for this project.';
  const lines = r.sessions.map((s) => {
    const top = Object.entries(s.by_tool).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([t, n]) => `${t} ${n}`).join(', ');
    return `${s.started_at.slice(0, 16).replace('T', ' ')}  ${s.turns} turns · ${s.confirmations} confirmations · ${s.batches} batches · ${s.denied} redirected  (${top})`;
  });
  const t = r.totals;
  lines.push(
    '',
    `${t.sessions} session(s): ${t.confirmations} confirmations over ${t.turns} turns` +
      (t.confirmations_per_turn !== null ? ` (${t.confirmations_per_turn} per turn)` : '') +
      `; ${t.batches} batches` +
      (t.items_per_batch !== null ? ` of ${t.items_per_batch} items on average` : '') +
      `; ${t.denied} single-file calls redirected at no prompt cost.`,
  );
  return lines.join('\n');
}

/**
 * The work state (GATE-DOC, REQ-GATE-002): one small file every guard reads
 * instead of guessing from the prompt's wording.
 *
 *   .specship/session/work.json
 *
 * It holds the state, the branch, the ticket, the active requirement, the run
 * id, the stage, the approvals, the plan's files, edits outside the plan and
 * any bypass. A missing or unreadable file is `idle`.
 */

import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { mainCheckoutOfWorktree } from '../directory';

export const WORK_STATES = ['idle', 'speccing', 'approved', 'building', 'awaiting-final', 'shipped'] as const;
export type WorkStateName = (typeof WORK_STATES)[number];

/** Lifecycle commands that move the state (the stateful property's alphabet). */
export const WORK_COMMANDS = ['start', 'approve-spec', 'build', 'build-small', 'report', 'reject-final', 'ship', 'reset'] as const;
export type WorkCommand = (typeof WORK_COMMANDS)[number];

export interface WorkApproval {
  stage: 1 | 2;
  by: string;
  at: string;
  /** Set when sizing recorded approval 1 without a person (small change). */
  auto?: string;
  comment?: string;
  /** Approval 1: how many values the ticket did not state the developer confirmed (REQ-DEPTH-014). */
  confirmedValues?: number;
}

export interface WorkBypass {
  reason: string;
  at: string;
  by: string;
  /** Set when the pre-commit hook let one commit through on it. */
  consumedAt?: string;
  /** Set when the pre-push hook let the bypassed commit out. */
  pushedAt?: string;
}

export interface WorkState {
  state: WorkStateName;
  branch?: string;
  ticket?: { key?: string; summary?: string; type?: string; text?: string; fetched: boolean; note?: string };
  requirement?: string;
  runId?: string;
  stage?: string;
  approvals: WorkApproval[];
  planFiles: string[];
  scopeExpansion: string[];
  bypasses: WorkBypass[];
  pullRequest?: { id?: number; url: string };
  reportSummary?: string;
  history: Array<{ from: WorkStateName; to: WorkStateName; at: string; command: WorkCommand }>;
  updatedAt?: string;
}

export function emptyWorkState(): WorkState {
  return { state: 'idle', approvals: [], planFiles: [], scopeExpansion: [], bypasses: [], history: [] };
}

/**
 * The transition table (REQ-GATE-002.A2). `null` = refused. `reset` returns
 * every state to `idle`.
 */
const TABLE: Record<WorkStateName, Partial<Record<WorkCommand, WorkStateName>>> = {
  idle: { start: 'speccing' },
  speccing: { start: 'speccing', 'approve-spec': 'approved', 'build-small': 'building' },
  approved: { start: 'speccing', build: 'building' },
  building: { report: 'awaiting-final' },
  'awaiting-final': { 'reject-final': 'building', ship: 'shipped' },
  shipped: { start: 'speccing' },
};

/** The next state for a command, or null when the design allows no move. */
export function applyTransition(state: WorkStateName, command: WorkCommand): WorkStateName | null {
  if (command === 'reset') return 'idle';
  return TABLE[state]?.[command] ?? null;
}

export class WorkStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkStateError';
  }
}

/**
 * The project root that owns the work state. Inside a git worktree (where the
 * build stages run) it is the main checkout — the one holding `.specship/`.
 */
export function resolveWorkRoot(start: string): string {
  // A linked worktree's own `.specship/` (the build's temporary index, or a
  // tracked `.specship/workflows/`) never owns the work state (REQ-GATE-010.A3).
  const linkedMain = mainCheckoutOfWorktree(start);
  if (linkedMain && fs.existsSync(path.join(linkedMain, '.specship'))) return linkedMain;
  if (fs.existsSync(path.join(start, '.specship'))) return start;
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
      cwd: start,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (common) {
      const main = path.dirname(common);
      if (fs.existsSync(path.join(main, '.specship'))) return main;
    }
  } catch {
    /* not a git repo */
  }
  return start;
}

export function workStatePath(projectRoot: string): string {
  return path.join(projectRoot, '.specship', 'session', 'work.json');
}

/** Read the state; a missing or corrupt file reads as `idle` (REQ-GATE-002.A1). */
export function readWorkState(projectRoot: string): WorkState {
  try {
    const raw = JSON.parse(fs.readFileSync(workStatePath(projectRoot), 'utf-8'));
    if (!raw || typeof raw !== 'object' || !(WORK_STATES as readonly string[]).includes(raw.state)) return emptyWorkState();
    const base = emptyWorkState();
    return {
      ...base,
      ...raw,
      approvals: Array.isArray(raw.approvals) ? raw.approvals : [],
      planFiles: Array.isArray(raw.planFiles) ? raw.planFiles : [],
      scopeExpansion: Array.isArray(raw.scopeExpansion) ? raw.scopeExpansion : [],
      bypasses: Array.isArray(raw.bypasses) ? raw.bypasses : [],
      history: Array.isArray(raw.history) ? raw.history : [],
    };
  } catch {
    return emptyWorkState();
  }
}

/** Atomic write: temp file then rename (REQ-GATE-002.A3). */
export function writeWorkState(projectRoot: string, state: WorkState): void {
  const file = workStatePath(projectRoot);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ ...state, updatedAt: new Date().toISOString() }, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

/**
 * Apply a command to the stored state, merging `patch`. Refused commands
 * throw a `WorkStateError` naming both states and leave the file unchanged.
 */
export function transitionWorkState(
  projectRoot: string,
  command: WorkCommand,
  patch: Partial<WorkState> = {},
): WorkState {
  const current = readWorkState(projectRoot);
  const next = applyTransition(current.state, command);
  if (!next) {
    throw new WorkStateError(`Cannot ${command} from "${current.state}": the work state allows no move from "${current.state}" by "${command}".`);
  }
  const updated: WorkState = {
    ...current,
    ...patch,
    state: next,
    history: [...current.history, { from: current.state, to: next, at: new Date().toISOString(), command }].slice(-50),
  };
  if (command === 'reset' || command === 'start') {
    // A new cycle starts clean; history and unconsumed bypasses are kept.
    const fresh = emptyWorkState();
    Object.assign(updated, {
      approvals: fresh.approvals,
      planFiles: fresh.planFiles,
      scopeExpansion: fresh.scopeExpansion,
      pullRequest: undefined,
      reportSummary: undefined,
      runId: undefined,
      requirement: command === 'reset' ? undefined : updated.requirement,
      ...patch,
      state: next,
    });
  }
  writeWorkState(projectRoot, updated);
  return updated;
}

/** Update fields without changing the state. */
export function patchWorkState(projectRoot: string, patch: Partial<WorkState>): WorkState {
  const current = readWorkState(projectRoot);
  const updated = { ...current, ...patch, state: current.state };
  writeWorkState(projectRoot, updated);
  return updated;
}

/** The person recording an approval: git user, then the OS user. */
export function currentPerson(cwd: string): string {
  try {
    const name = execFileSync('git', ['config', 'user.email'], { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (name) return name;
  } catch {
    /* no git identity */
  }
  return process.env.USER ?? process.env.USERNAME ?? 'unknown';
}

export function hasApproval(state: WorkState, stage: 1 | 2): boolean {
  return state.approvals.some((a) => a.stage === stage);
}

/** An unconsumed bypass, if one is recorded. */
export function activeBypass(state: WorkState): WorkBypass | undefined {
  return state.bypasses.find((b) => !b.consumedAt);
}

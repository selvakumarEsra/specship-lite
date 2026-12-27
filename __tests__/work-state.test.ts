/**
 * GATE-DOC REQ-GATE-002 — the work state lives in one file and changes only by
 * the allowed transitions.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  applyTransition,
  readWorkState,
  transitionWorkState,
  workStatePath,
  WorkStateError,
  WORK_COMMANDS,
  WORK_STATES,
  type WorkStateName,
} from '../src/guard/work-state';

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-'));
  fs.mkdirSync(path.join(root, '.specship'));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

function reqGate002A1(): void {
  expect(readWorkState(root)).toMatchObject({ state: 'idle', approvals: [] });
  expect(readWorkState(root).requirement).toBeUndefined();
  fs.mkdirSync(path.dirname(workStatePath(root)), { recursive: true });
  fs.writeFileSync(workStatePath(root), '{ not json');
  expect(readWorkState(root).state).toBe('idle');
  fs.writeFileSync(workStatePath(root), JSON.stringify({ state: 'flying' }));
  expect(readWorkState(root).state).toBe('idle');
}

const ALLOWED: Array<[WorkStateName, string, WorkStateName]> = [
  ['idle', 'start', 'speccing'],
  ['speccing', 'start', 'speccing'],
  ['approved', 'start', 'speccing'],
  ['speccing', 'approve-spec', 'approved'],
  ['speccing', 'build-small', 'building'],
  ['approved', 'build', 'building'],
  ['building', 'report', 'awaiting-final'],
  ['awaiting-final', 'reject-final', 'building'],
  ['awaiting-final', 'ship', 'shipped'],
  ['shipped', 'start', 'speccing'],
];

function reqGate002A2(): void {
  for (const from of WORK_STATES) {
    for (const cmd of WORK_COMMANDS) {
      const expected = cmd === 'reset' ? 'idle' : ALLOWED.find(([f, c]) => f === from && c === cmd)?.[2] ?? null;
      expect(applyTransition(from, cmd), `${from} --${cmd}->`).toBe(expected);
    }
  }
  // A refused move names the state and the command and leaves the file as it was.
  transitionWorkState(root, 'start', { requirement: 'REQ-A-001' });
  const before = fs.readFileSync(workStatePath(root), 'utf-8');
  let err: unknown;
  try {
    transitionWorkState(root, 'ship');
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(WorkStateError);
  expect((err as Error).message).toMatch(/speccing/);
  expect((err as Error).message).toMatch(/ship/);
  expect(fs.readFileSync(workStatePath(root), 'utf-8')).toBe(before);
  // A restart drops approval 1.
  transitionWorkState(root, 'approve-spec', { approvals: [{ stage: 1, by: 'dev', at: 'now' }] });
  expect(transitionWorkState(root, 'start').approvals).toEqual([]);
}

function reqGate002A3(): void {
  transitionWorkState(root, 'start', { requirement: 'REQ-A-001' });
  transitionWorkState(root, 'approve-spec');
  const s = readWorkState(root);
  expect(s.history.map((h) => [h.from, h.to, h.command])).toEqual([
    ['idle', 'speccing', 'start'],
    ['speccing', 'approved', 'approve-spec'],
  ]);
  expect(s.history.every((h) => !Number.isNaN(Date.parse(h.at)))).toBe(true);
  // Atomic write: no temp file is left beside the state file.
  const dir = path.dirname(workStatePath(root));
  expect(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  expect(JSON.parse(fs.readFileSync(workStatePath(root), 'utf-8')).state).toBe('approved');
}

describe('REQ-GATE-002 — the work state', () => {
  it('REQ-GATE-002.A1: no file or a corrupt file reads as idle', reqGate002A1);
  it('REQ-GATE-002.A2: only the allowed transitions; a refused one changes nothing', reqGate002A2);
  it('REQ-GATE-002.A3: atomic writes and a history of moves', reqGate002A3);
});

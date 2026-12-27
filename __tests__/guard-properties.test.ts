/**
 * GATE-DOC REQ-GATE-002.P1 and GUARD-DOC REQ-GUARD-002.P1/P2, REQ-GUARD-003.P1
 * — the work-state machine against a table model, and the write and shell
 * guards over generated inputs. Fixed seeds so a failure reproduces.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import fc from 'fast-check';
import { describe, it } from 'vitest';
import {
  readWorkState,
  transitionWorkState,
  writeWorkState,
  emptyWorkState,
  WORK_COMMANDS,
  WORK_STATES,
  type WorkCommand,
  type WorkStateName,
} from '../src/guard/work-state';
import { decideShell, decideWrite, GUARD_DIR_SEGMENTS, GUARD_FILE_NAMES } from '../src/guard/guardrails';

/** The design's table, written independently of the implementation. */
const MODEL: Record<WorkStateName, Partial<Record<WorkCommand, WorkStateName>>> = {
  idle: { start: 'speccing' },
  speccing: { start: 'speccing', 'approve-spec': 'approved', 'build-small': 'building' },
  approved: { start: 'speccing', build: 'building' },
  building: { report: 'awaiting-final' },
  'awaiting-final': { 'reject-final': 'building', ship: 'shipped' },
  shipped: { start: 'speccing' },
};
function nextState(s: WorkStateName, c: WorkCommand): WorkStateName | null {
  return c === 'reset' ? 'idle' : MODEL[s][c] ?? null;
}

function reqGate002P1(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-prop-'));
  try {
    fc.assert(
      fc.property(fc.constantFrom(...WORK_STATES), fc.array(fc.constantFrom(...WORK_COMMANDS), { maxLength: 40 }), (initial, cmds) => {
        writeWorkState(root, { ...emptyWorkState(), state: initial });
        let model: WorkStateName = initial;
        for (const cmd of cmds) {
          const expected = nextState(model, cmd);
          let accepted = true;
          try {
            transitionWorkState(root, cmd);
          } catch {
            accepted = false;
          }
          const stored = readWorkState(root).state;
          if (accepted !== (expected !== null)) return false;
          if (stored !== (accepted ? expected : model)) return false;
          model = stored;
        }
        return true;
      }),
      { seed: 6101, numRuns: 200 },
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const seg = fc.stringMatching(/^[a-z0-9_-]{1,12}$/);
const guardTail = fc.oneof(
  fc.tuple(fc.constantFrom(...GUARD_DIR_SEGMENTS), fc.array(seg, { maxLength: 2 })).map(([d, rest]) => [d, ...rest, 'f.json'].join('/')),
  fc.constantFrom(...GUARD_FILE_NAMES, 'Jenkinsfile.release', 'org.policy.toml'),
);
const prefix = fc.constantFrom('', './', '/repo/');

function reqGuard002P1(): void {
  fc.assert(
    fc.property(fc.constantFrom(...WORK_STATES), fc.boolean(), prefix, fc.array(seg, { maxLength: 3 }), guardTail, (state, bypass, pre, dirs, tail) => {
      const p = `${pre}${[...dirs, tail].join('/')}`;
      const d = decideWrite({ state, bypass, projectRoot: '/repo' }, p);
      return d.allow === false && d.rule === 'G7';
    }),
    { seed: 6102, numRuns: 1000 },
  );
}

function reqGuard002P2(): void {
  const sourcePath = fc
    .tuple(fc.array(seg, { minLength: 0, maxLength: 3 }), seg, fc.constantFrom('.ts', '.java', '.py', '.go'))
    .filter(([dirs]) => !['specs', 'docs', 'site'].includes(dirs[0] ?? ''))
    .map(([dirs, name, ext]) => [...dirs, `${name}${ext}`].join('/'));
  const specPath = fc.tuple(fc.array(seg, { maxLength: 2 }), seg).map(([dirs, name]) => ['specs', ...dirs, `${name}.md`].join('/'));
  fc.assert(
    fc.property(fc.constantFrom(...WORK_STATES), fc.boolean(), sourcePath, specPath, (state, bypass, src, spec) => {
      const ctx = { state, bypass, projectRoot: '/repo' };
      return decideWrite(ctx, src).allow === (state === 'building' || bypass) && decideWrite(ctx, spec).allow === true;
    }),
    { seed: 6103, numRuns: 1000 },
  );
}

const BENIGN = ['npm test', 'git status', 'ls -la', 'echo hi', 'git add -A', 'git commit -m wip', 'npx tsc --noEmit', 'cat README.md', 'pwd', 'git log --oneline', 'node -v', 'true'];

function reqGuard003P1(): void {
  const spaces = fc.integer({ min: 1, max: 3 }).map((n) => ' '.repeat(n));
  const arg = fc.stringMatching(/^[a-zA-Z0-9_./:-]{1,15}$/);
  const push = fc.tuple(spaces, spaces, fc.array(fc.tuple(spaces, arg), { maxLength: 3 })).map(([s1, s2, args]) => `git${s1}push${s2.slice(1)}${args.map(([s, a]) => `${s}${a}`).join('')}`);
  const sep = fc.constantFrom(' && ', ' ; ', ' || ', ' | ');
  fc.assert(
    fc.property(fc.array(fc.constantFrom(...BENIGN), { maxLength: 3 }), push, fc.array(fc.constantFrom(...BENIGN), { maxLength: 3 }), sep, (before, p, after, s) => {
      const command = [...before, p, ...after].join(s);
      const d = decideShell(command);
      return d.allow === false && d.rule === 'G9';
    }),
    { seed: 6104, numRuns: 1000 },
  );
}

describe('guard and work-state properties', () => {
  it('REQ-GATE-002.P1: the stored state follows the table model; a refused command changes nothing', reqGate002P1, 60_000);
  it('REQ-GUARD-002.P1: a guard file is denied in every state, bypass or not', reqGuard002P1);
  it('REQ-GUARD-002.P2: source is allowed only in building or under a bypass; specs always', reqGuard002P2);
  it('REQ-GUARD-003.P1: a chained git push is always denied as G9', reqGuard003P1);
});

/**
 * REQ-TOOLFIT-013 — fewer tools are listed while a spec is being written
 * (specs/lite-tool-fit.md).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WORK_STATES } from '../src/guard/work-state';
import { getStaticTools, tools } from '../src/mcp/tools';
import { HIDDEN_WHILE_SPECCING, applySpeccingTrim, watchSpeccing } from '../src/mcp/tool-fit';

let proj: string;
const origEnv = { ...process.env };

function setState(state: string): void {
  fs.mkdirSync(path.join(proj, '.specship', 'session'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.specship', 'session', 'work.json'), JSON.stringify({ state, requirement: 'REQ-T-001' }));
}

beforeEach(() => {
  proj = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'speccing-tools-')));
  fs.mkdirSync(path.join(proj, '.specship'), { recursive: true });
  delete process.env.SPECSHIP_FULL_TOOLS;
  delete process.env.SPECSHIP_MCP_TOOLS;
});
afterEach(() => {
  process.env = { ...origEnv };
  fs.rmSync(proj, { recursive: true, force: true });
});

const names = (list: Array<{ name: string }>): string[] => list.map((t) => t.name);

function reqToolfit013A1(): void {
  setState('speccing');
  const listed = names(applySpeccingTrim(tools, proj));
  expect(listed.filter((n) => HIDDEN_WHILE_SPECCING.has(n))).toEqual([]);
  // 35 definitions go: 9 that run a build, 6 that read npm, 14 service tools and 6 that change git history.
  expect(tools.length - listed.length).toBe(35);
  for (const kept of [
    'specship_start', 'specship_edit', 'specship_read', 'specship_lint', 'specship_ready', 'specship_cli_run', 'specship_work', 'specship_help',
    'specship_explore', 'specship_spec', 'specship_files', 'specship_god_git_status', 'specship_god_git_diff', 'specship_god_git_log',
    'specship_god_git_smart_commit', 'specship_god_toolchain', 'specship_god_npm_scripts',
  ]) expect(listed, kept).toContain(kept);
  for (const gone of ['specship_god_node_run', 'specship_god_npx_run', 'specship_god_npm_test', 'specship_god_npm_install', 'specship_god_service_start', 'specship_god_http_request', 'specship_god_git_commit', 'specship_god_git_branch']) {
    expect(listed, gone).not.toContain(gone);
  }
  // The list a session is served is the trimmed one.
  expect(names(getStaticTools(proj)).some((n) => HIDDEN_WHILE_SPECCING.has(n))).toBe(false);
  // More than a third of the definitions' characters are not sent.
  const size = (l: unknown): number => JSON.stringify(l).length;
  expect(size(applySpeccingTrim(tools, proj))).toBeLessThan(size(tools) * 0.67);
}

function reqToolfit013A2(): void {
  for (const state of ['idle', 'approved', 'building', 'awaiting-final', 'shipped']) {
    setState(state);
    expect(applySpeccingTrim(tools, proj), state).toHaveLength(tools.length);
    expect(names(getStaticTools(proj)), state).toContain('specship_god_npm_test');
  }
  // No work state at all, and no project: the whole list.
  fs.rmSync(path.join(proj, '.specship', 'session'), { recursive: true, force: true });
  expect(applySpeccingTrim(tools, proj)).toHaveLength(tools.length);
  expect(applySpeccingTrim(tools, null)).toHaveLength(tools.length);
  // The switch that turns the trim off.
  setState('speccing');
  expect(applySpeccingTrim(tools, proj, { SPECSHIP_FULL_TOOLS: '1' })).toHaveLength(tools.length);
}

async function reqToolfit013A3(): Promise<void> {
  setState('idle');
  let changes = 0;
  const stop = watchSpeccing(proj, () => { changes++; }, 20);
  const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
  /** Wait until the count is reached (the watcher polls the file), at most 5 s. */
  const until = async (n: number): Promise<void> => {
    for (let i = 0; i < 100 && changes < n; i++) await pause(50);
  };
  try {
    await pause(200); // the watcher takes its first look at the file
    setState('speccing');
    await until(1);
    expect(changes).toBe(1);
    // Still speccing: the file changed, the list did not.
    fs.writeFileSync(path.join(proj, '.specship', 'session', 'work.json'), JSON.stringify({ state: 'speccing', requirement: 'REQ-T-002', stage: 'x' }));
    await pause(400);
    expect(changes).toBe(1);
    setState('approved');
    await until(2);
    expect(changes).toBe(2);
  } finally {
    stop();
  }
}

function reqToolfit013P1(): void {
  const all = names(tools);
  fc.assert(
    fc.property(fc.constantFrom(...WORK_STATES), fc.subarray(all), (state, subset) => {
      setState(state);
      const out = names(applySpeccingTrim(subset.map((name) => ({ name })), proj));
      const expected = state === 'speccing' ? subset.filter((n) => !HIDDEN_WHILE_SPECCING.has(n)) : subset;
      expect(out).toEqual(expected);
    }),
    { numRuns: 80 },
  );
}

describe('fewer tools are listed while a spec is being written (REQ-TOOLFIT-013)', () => {
  it('REQ-TOOLFIT-013.A1 REQ-TOOLFIT-013.E1: while speccing 35 build, service and git-write tools are not listed', reqToolfit013A1);
  it('REQ-TOOLFIT-013.A2 REQ-TOOLFIT-013.E2: every other state, and the switch, list everything', reqToolfit013A2);
  it('REQ-TOOLFIT-013.A3 REQ-TOOLFIT-013.E3: entering and leaving speccing announces a changed list', reqToolfit013A3, 20_000);
  it('REQ-TOOLFIT-013.P1: the list is the full one less the hidden tools exactly while speccing', reqToolfit013P1);
});

/**
 * GUARD-DOC REQ-GUARD-013 — the Gemini target registers the guard hooks with
 * the governance tier, and `--no-sdd` / uninstall remove exactly them. HOME and
 * CWD are temp dirs; no real `~/.gemini/` is touched.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { geminiTarget, GEMINI_GUARD_TOOL_MATCHER } from '../src/installer/targets/gemini';

let home: string;
let cwd: string;
let origCwd: string;
const prev: Record<string, string | undefined> = {};
const KEYS = ['HOME', 'USERPROFILE', 'APPDATA', 'XDG_CONFIG_HOME', 'SPECSHIP_GEMINI_VERSION'];

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-inst-home-'));
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-inst-cwd-'));
  origCwd = process.cwd();
  process.chdir(cwd);
  for (const k of KEYS) prev[k] = process.env[k];
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.APPDATA = path.join(home, '.config');
  process.env.XDG_CONFIG_HOME = path.join(home, '.config');
  process.env.SPECSHIP_GEMINI_VERSION = 'none';
});
afterEach(() => {
  process.chdir(origCwd);
  for (const k of KEYS) {
    if (prev[k] === undefined) delete process.env[k];
    else process.env[k] = prev[k];
  }
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(cwd, { recursive: true, force: true });
});

const settingsFile = (): string => path.join(fs.realpathSync(cwd), '.gemini', 'settings.json');
const readHooks = (): Record<string, Array<{ matcher?: string; hooks: Array<{ command: string }> }>> =>
  JSON.parse(fs.readFileSync(settingsFile(), 'utf-8')).hooks ?? {};

function entries(event: string, command: string): Array<{ matcher?: string }> {
  return (readHooks()[event] ?? []).filter((g) => g.hooks.some((h) => h.command === command));
}

function reqGuard013A1(): void {
  geminiTarget.install('local', { sdd: true });
  geminiTarget.install('local', { sdd: true });
  expect(entries('BeforeAgent', 'specship guard prompt')).toHaveLength(1);
  const tool = entries('BeforeTool', 'specship guard tool');
  expect(tool).toHaveLength(1);
  expect(tool[0].matcher).toBe(GEMINI_GUARD_TOOL_MATCHER);
  for (const t of ['write_file', 'replace', 'read_file', 'read_many_files', 'run_shell_command', 'grep_search', 'glob', 'mcp_specship_specship_jira_transition']) {
    expect(new RegExp(`^(?:${GEMINI_GUARD_TOOL_MATCHER})$`).test(t), t).toBe(true);
  }
  const record = entries('AfterTool', 'specship guard record');
  expect(record).toHaveLength(1);
  expect(record[0].matcher).toBe('write_file|replace');
  const count = (cmd: string): number => JSON.stringify(readHooks()).split(cmd).length - 1;
  expect(count('specship guard tool')).toBe(1);
}

function reqGuard013A2(): void {
  const file = settingsFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const userGroup = { matcher: 'write_file', hooks: [{ type: 'command', command: 'my-lint.sh' }] };
  fs.writeFileSync(file, JSON.stringify({ hooks: { BeforeTool: [userGroup] } }, null, 2));
  geminiTarget.install('local', { sdd: true });
  expect(entries('BeforeTool', 'specship guard tool')).toHaveLength(1);
  geminiTarget.install('local', { sdd: false });
  const afterNoSdd = JSON.stringify(readHooks());
  expect(afterNoSdd).not.toContain('specship guard');
  expect(readHooks().BeforeTool).toContainEqual(userGroup);
  geminiTarget.install('local', { sdd: true });
  geminiTarget.uninstall('local');
  const after = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf-8')) : {};
  expect(JSON.stringify(after)).not.toContain('specship guard');
  expect(after.hooks.BeforeTool).toEqual([userGroup]);
}

describe('REQ-GUARD-013 — guard hooks in the Gemini install', () => {
  it('REQ-GUARD-013.A1: governance install writes the three guard hooks once each', reqGuard013A1);
  it('REQ-GUARD-013.A2: --no-sdd and uninstall remove them and keep user hooks', reqGuard013A2);
});

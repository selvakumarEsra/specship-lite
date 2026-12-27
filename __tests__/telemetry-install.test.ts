/**
 * TELEM-DOC — `specship install --with-telemetry` (REQ-TELEM-010). HOME and
 * CWD point at temp dirs; the Gemini version probe is pinned to "none".
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { geminiTarget, TELEMETRY_SERVER_KEY } from '../src/installer/targets/gemini';
import { readAgentRecord, recordInstall } from '../src/installer/agent-record';

let home: string;
let cwd: string;
let prevCwd: string;
const saved: Record<string, string | undefined> = {};
const KEYS = ['HOME', 'USERPROFILE', 'APPDATA', 'XDG_CONFIG_HOME', 'SPECSHIP_GEMINI_VERSION', 'SPECSHIP_INSTALL_DIR'];

beforeEach(() => {
  for (const k of KEYS) saved[k] = process.env[k];
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'telem-inst-home-')));
  cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'telem-inst-cwd-')));
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.APPDATA = path.join(home, '.config');
  process.env.XDG_CONFIG_HOME = path.join(home, '.config');
  process.env.SPECSHIP_GEMINI_VERSION = 'none';
  delete process.env.SPECSHIP_INSTALL_DIR;
  prevCwd = process.cwd();
  process.chdir(cwd);
});
afterEach(() => {
  process.chdir(prevCwd);
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(cwd, { recursive: true, force: true });
});

const settingsFile = (): string => geminiTarget.detect('local').configPath;
const servers = (): Record<string, unknown> => JSON.parse(fs.readFileSync(settingsFile(), 'utf-8')).mcpServers ?? {};

function plantSibling(): void {
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify({ mcpServers: { other: { command: 'x' } } }, null, 2) + '\n');
}

function reqTelem010A1(): void {
  plantSibling();
  geminiTarget.install('local', {});
  expect(servers()[TELEMETRY_SERVER_KEY]).toBeUndefined();
  const first = geminiTarget.install('local', { withTelemetry: true });
  expect(servers()[TELEMETRY_SERVER_KEY]).toEqual({ command: 'specship', args: ['telemetry', 'serve', '--mcp'] });
  expect(servers().other).toEqual({ command: 'x' });
  expect(servers().specship).toBeDefined();
  expect(first.files.some((f) => f.path === settingsFile() && f.action === 'updated')).toBe(true);
  const again = geminiTarget.install('local', { withTelemetry: true });
  expect(again.files.filter((f) => f.path === settingsFile()).every((f) => f.action === 'unchanged')).toBe(true);
}

function reqTelem010A2(): void {
  geminiTarget.install('local', { withTelemetry: true });
  geminiTarget.install('local', {});
  expect(servers()[TELEMETRY_SERVER_KEY]).toBeDefined();
  recordInstall('gemini', 'local', cwd, '0.1.0', process.env, { sdd: true, withTelemetry: true });
  expect(readAgentRecord()!.entries[0]!.choices).toEqual({ sdd: true, withTelemetry: true });
}

function reqTelem010A3(): void {
  plantSibling();
  geminiTarget.install('local', { withTelemetry: true });
  geminiTarget.uninstall('local');
  expect(servers().specship).toBeUndefined();
  expect(servers()[TELEMETRY_SERVER_KEY]).toBeUndefined();
  expect(servers().other).toEqual({ command: 'x' });
}

describe('install --with-telemetry (REQ-TELEM-010)', () => {
  it('REQ-TELEM-010.A1: the flag adds the specship-telemetry entry beside specship, idempotently', reqTelem010A1);
  it('REQ-TELEM-010.A2: a later install without the flag keeps it, and the record remembers it', reqTelem010A2);
  it('REQ-TELEM-010.A3: uninstall removes both entries and keeps other servers', reqTelem010A3);
});

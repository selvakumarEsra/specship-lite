/**
 * Shared code takes every host difference from the agent's profile
 * (REQ-AGENTSWITCH-019, specs/agent-switch.md). HOME is redirected to a tmpdir;
 * real files on disk.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { pickRecentInitializedProject } from '../src/agents/recent-project';
import { resolveInstallTargets } from '../src/installer';
import { allTargets } from '../src/installer/targets/registry';
import { geminiTarget } from '../src/installer/targets/gemini';

const BIN = path.resolve(__dirname, '../dist/bin/specship.js');
const ENV_KEYS = ['HOME', 'USERPROFILE', 'SPECSHIP_INSTALL_DIR'] as const;
let tmp: string;
let home: string;
let prev: Record<string, string | undefined>;

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agnostic-sweep-')));
  home = path.join(tmp, 'home');
  fs.mkdirSync(home, { recursive: true });
  prev = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.SPECSHIP_INSTALL_DIR = path.join(home, '.specship');
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (prev[k] === undefined) delete process.env[k];
    else process.env[k] = prev[k];
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** A Gemini CLI 0.33.0+ registry entry with one session, and nothing else on the machine. */
function geminiOnlyProject(name: string, mtime: Date): string {
  const root = path.join(tmp, name);
  fs.mkdirSync(path.join(root, '.specship'), { recursive: true });
  fs.writeFileSync(path.join(root, '.specship', 'specship.db'), '');
  const gem = path.join(home, '.gemini');
  const reg = path.join(gem, 'projects.json');
  const prior = fs.existsSync(reg) ? JSON.parse(fs.readFileSync(reg, 'utf-8')) : { projects: {} };
  prior.projects[root] = name;
  fs.mkdirSync(gem, { recursive: true });
  fs.writeFileSync(reg, JSON.stringify(prior));
  const chats = path.join(gem, 'tmp', name, 'chats');
  fs.mkdirSync(chats, { recursive: true });
  const s = path.join(chats, 'session-1.jsonl');
  fs.writeFileSync(s, '{}\n');
  fs.utimesSync(s, mtime, mtime);
  return root;
}

describe('shared code takes host differences from the profile (REQ-AGENTSWITCH-019)', () => {
  it('REQ-AGENTSWITCH-019.A1 a Gemini-only project is found from Gemini’s registry', reqAgentswitch019A1);
  async function reqAgentswitch019A1(): Promise<void> {
    geminiOnlyProject('older', new Date('2026-11-01T00:00:00Z'));
    const newer = geminiOnlyProject('newer', new Date('2026-11-05T00:00:00Z'));
    expect(fs.existsSync(path.join(home, '.specship', 'installed-agents.json'))).toBe(false);
    expect(fs.existsSync(path.join(home, '.claude'))).toBe(false);

    expect(await pickRecentInitializedProject()).toBe(newer);
  }

  it('REQ-AGENTSWITCH-019.A3 --print-config prints the Gemini target; claude is rejected', reqAgentswitch019A3);
  function reqAgentswitch019A3(): void {
    const print = (target: string) =>
      spawnSync(process.execPath, [BIN, 'install', '--print-config', '--target', target, '--location', 'global'], {
        encoding: 'utf-8', env: { ...process.env, SPECSHIP_NO_DAEMON: '1' },
      });
    expect(print('gemini').stdout).toBe(geminiTarget.printConfig('global'));
    expect(print('auto').stdout).toBe(geminiTarget.printConfig('global'));
    const claude = print('claude');
    expect(claude.status).not.toBe(0);
    expect(claude.stderr + claude.stdout).toMatch(/gemini/);
  }
});

describe('the installer targets Gemini CLI only (REQ-LITE-006)', () => {
  it('REQ-LITE-006.A1 the registry lists exactly one target, gemini', reqLite006A1);
  function reqLite006A1(): void {
    expect(allTargets().map((t) => t.id)).toEqual(['gemini']);
  }

  it('REQ-LITE-006.A2 --target claude exits non-zero naming gemini as the only target', reqLite006A2);
  function reqLite006A2(): void {
    expect(() => resolveInstallTargets('claude')).toThrow(/gemini/);
    const project = path.join(tmp, 'p');
    fs.mkdirSync(project);
    const r = spawnSync(process.execPath, [BIN, 'install', '--target', 'claude', '--location', 'local', '--yes', '--skip-index'], {
      cwd: project, encoding: 'utf-8', env: { ...process.env, SPECSHIP_NO_DAEMON: '1' },
    });
    expect(r.status).not.toBe(0);
    expect(r.stderr + r.stdout).toMatch(/Gemini CLI only[\s\S]*'gemini'/);
    expect(fs.existsSync(path.join(project, '.claude'))).toBe(false);
    expect(fs.existsSync(path.join(project, '.mcp.json'))).toBe(false);
  }

  it('REQ-LITE-006.A3 install with no --target installs the Gemini target', reqLite006A3);
  function reqLite006A3(): void {
    expect(resolveInstallTargets(undefined).map((t) => t.id)).toEqual(['gemini']);
    expect(resolveInstallTargets('all').map((t) => t.id)).toEqual(['gemini']);
    expect(resolveInstallTargets('none')).toEqual([]);
    const project = path.join(tmp, 'q');
    fs.mkdirSync(project);
    const r = spawnSync(process.execPath, [BIN, 'install', '--location', 'local', '--yes', '--skip-index'], {
      cwd: project, encoding: 'utf-8',
      env: { ...process.env, SPECSHIP_NO_DAEMON: '1', SPECSHIP_GEMINI_VERSION: '0.28.0', GEMINI_CLI: undefined, CLAUDECODE: undefined },
    });
    expect(r.status, r.stderr).toBe(0);
    const settings = JSON.parse(fs.readFileSync(path.join(project, '.gemini', 'settings.json'), 'utf-8'));
    expect(settings.mcpServers.specship).toBeDefined();
    expect(fs.existsSync(path.join(project, '.claude'))).toBe(false);
  }

  it('REQ-LITE-006.A4 the package files list ships no Claude plugin', reqLite006A4);
  function reqLite006A4(): void {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf-8'));
    expect(pkg.files).not.toContain('.claude-plugin');
    expect(pkg.files).not.toContain('hooks');
  }
});

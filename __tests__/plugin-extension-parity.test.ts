/**
 * REQ-AGENTSWITCH-016 (specs/agent-switch.md) — the Gemini CLI extension
 * matches what `specship install` wires. SpecShip-lite ships no Claude Code
 * plugin (REQ-LITE-012.A1).
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync, execFileSync } from 'child_process';

const ROOT = path.resolve(__dirname, '..');
const read = (rel: string) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf-8'));
const pkg = read('package.json');

function geminiAvailable(): boolean {
  try { execFileSync('gemini', ['--version'], { stdio: 'ignore', timeout: 20000 }); return true; } catch { return false; }
}

describe('REQ-AGENTSWITCH-016 — extension parity', () => {
  it('REQ-AGENTSWITCH-016.A3: the built Gemini extension carries the MCP server, commands, skills, agent and context', reqAgentswitch016A3, 120_000);
  function reqAgentswitch016A3(): void {
    const dir = path.join(ROOT, 'gemini-extension');
    expect(fs.existsSync(dir), 'gemini-extension/ missing — run npm run build').toBe(true);
    const manifest = read('gemini-extension/gemini-extension.json');
    expect(manifest).toMatchObject({ name: 'specship', version: pkg.version, contextFileName: 'GEMINI.md' });
    expect(manifest.mcpServers.specship).toMatchObject({ command: 'specship', args: ['serve', '--mcp'] });
    expect(pkg.files).toContain('gemini-extension');
    for (const cmd of ['spec', 'check', 'explore', 'learn', 'day']) {
      expect(fs.existsSync(path.join(dir, 'commands', 'specship', `${cmd}.toml`)), cmd).toBe(true);
    }
    for (const f of ['skills/spec-author/SKILL.md', 'agents/specship-explorer.md', 'GEMINI.md', 'hooks/hooks.json']) {
      expect(fs.existsSync(path.join(dir, f)), f).toBe(true);
    }
    expect(read('gemini-extension/hooks/hooks.json').hooks.BeforeAgent).toBeDefined();
    // Gemini CLI's own validator, when the binary is on PATH (no credentials needed).
    if (geminiAvailable()) {
      const v = spawnSync('gemini', ['extensions', 'validate', dir], { encoding: 'utf-8', env: { ...process.env, GEMINI_API_KEY: process.env.GEMINI_API_KEY || 'placeholder-not-used' }, timeout: 60000 });
      expect(`${v.stdout}${v.stderr}`).toMatch(/successfully validated/);
    }
  }

  it('REQ-LITE-012.A1: no Claude plugin manifest, Claude hook manifest or statusline command ships', reqLite012A1);
  function reqLite012A1(): void {
    expect(fs.existsSync(path.join(ROOT, '.claude-plugin'))).toBe(false);
    expect(fs.existsSync(path.join(ROOT, 'hooks', 'hooks.json'))).toBe(false);
    expect(pkg.files).not.toContain('.claude-plugin');
    const cli = fs.readFileSync(path.join(ROOT, 'src', 'bin', 'specship.ts'), 'utf-8');
    expect(cli).not.toMatch(/\.command\('statusline'\)/);
  }

  it('REQ-LITE-012.A2: the extension ships exactly the spec-author skill', reqLite012A2);
  function reqLite012A2(): void {
    const skills = fs.readdirSync(path.join(ROOT, 'gemini-extension', 'skills'));
    expect(skills).toEqual(['spec-author']);
  }

  it('REQ-LITE-012.A4: no shipped command or skill names a Claude tool prefix, Claude path or designer tool', reqLite012A4);
  function reqLite012A4(): void {
    const dir = path.join(ROOT, 'gemini-extension');
    const files = (fs.readdirSync(dir, { recursive: true }) as string[])
      .map(String)
      .filter((f) => f.startsWith('commands') || f.startsWith('skills'))
      .filter((f) => fs.statSync(path.join(dir, f)).isFile());
    expect(files.length).toBeGreaterThan(5);
    for (const f of files) {
      const body = fs.readFileSync(path.join(dir, f), 'utf-8');
      expect(body, f).not.toMatch(/mcp__specship__/);
      expect(body, f).not.toMatch(/~\/\.claude\b|(^|[\s`(])\.claude\//m);
      expect(body, f).not.toMatch(/\bdesigner_\w+/);
    }
  }
});

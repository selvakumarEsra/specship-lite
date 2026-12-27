/**
 * LITE-CARVE-DOC acceptance — the Gemini-first surfaces and the remaining
 * carve-out criteria (specs/lite-carve-out.md REQ-LITE-007.A2, 008.A2,
 * 010.A1–A5, 012.A3).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import SpecShip from '../src';
import { BashRunner } from '../src/workflows/runners/bash';
import type { BashNode } from '../src/workflows/schemas/workflow';
import { DEFAULT_HOST_TRAITS, deriveHostTraits, hostTraitsFor } from '../src/activation/hook-output';

const ROOT = path.join(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/** Every file named `name` in the repo, skipping deps, build output and fixtures. */
function findNamed(name: string, dir = ROOT): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'dist', '.git', '.specship', 'pocket-libre', 'fixtures', '__fixtures__', 'site'].includes(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...findNamed(name, p));
    else if (e.name === name) out.push(path.relative(ROOT, p));
  }
  return out;
}

async function reqLite007A2(): Promise<void> {
  // The runner spawns through node:child_process with an explicit shell —
  // cmd.exe on Windows, bash elsewhere — so no cross-spawn shim is needed.
  const src = read('src/workflows/runners/bash.ts');
  expect(src).toMatch(/import \{ spawn \} from 'child_process'/);
  expect(src).toMatch(/isWindows \? 'cmd\.exe' : '\/bin\/bash'/);
  expect(src).toMatch(/isWindows \? \['\/c', node\.bash\]/);
  // And it actually runs a step on this platform.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lite-bash-'));
  try {
    const node: BashNode = { id: 'hello', kind: 'bash', bash: 'echo lite-ok' };
    const result = await new BashRunner().run(node, { cwd: dir, artifactsDir: dir, logsDir: dir, runId: 'r', outputs: new Map() });
    expect(result.status).toBe('completed');
    if (result.status === 'completed') expect(result.output?.text).toContain('lite-ok');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function reqLite008A2(): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lite-six-'));
  const samples: Record<string, [string, string]> = {
    'Billing.java': ['class Billing { void javaCharge() {} }\n', 'javaCharge'],
    'ts.ts': ['export function tsCharge(): number { return 1; }\n', 'tsCharge'],
    'view.tsx': ['export function TsxCharge() { return <div />; }\n', 'TsxCharge'],
    'js.js': ['function jsCharge() { return 1; }\nmodule.exports = { jsCharge };\n', 'jsCharge'],
    'view.jsx': ['export function JsxCharge() { return <div />; }\n', 'JsxCharge'],
    'py.py': ['def py_charge():\n    return 1\n', 'py_charge'],
    'go.go': ['package main\n\nfunc goCharge() int { return 1 }\n', 'goCharge'],
  };
  for (const [file, [body]] of Object.entries(samples)) fs.writeFileSync(path.join(dir, file), body);
  const cg = await SpecShip.init(dir);
  try {
    expect((await cg.indexAll()).success).toBe(true);
    for (const [file, [, symbol]] of Object.entries(samples)) {
      const hits = cg.searchNodes(symbol).filter((r) => r.node.name === symbol);
      expect(hits.length, `${symbol} from ${file}`).toBeGreaterThan(0);
    }
  } finally {
    cg.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function reqLite010A1(): void {
  expect(fs.existsSync(path.join(ROOT, 'GEMINI.md'))).toBe(true);
  for (const module of ['__tests__', 'scripts/agent-eval', 'src/installer', 'src/mcp', 'src/resolution']) {
    expect(fs.existsSync(path.join(ROOT, module, 'GEMINI.md')), module).toBe(true);
  }
  expect(read('GEMINI.md')).toMatch(/src\/installer\/GEMINI\.md/); // the router points at the module notes
}

function reqLite010A2(): void {
  expect(findNamed('CLAUDE.md')).toEqual([]);
}

function reqLite010A3(): void {
  const agents = read('AGENTS.md');
  expect(agents).toMatch(/GEMINI\.md/);
  // A pointer, not a second rulebook: no MUST/NEVER rules and only a few lines.
  expect(agents).not.toMatch(/\b(MUST|NEVER|ALWAYS)\b/);
  expect(agents.trim().split('\n').length).toBeLessThanOrEqual(12);
}

function reqLite010A4(): void {
  const guide = read('GEMINI.md');
  expect(guide).toMatch(/Gemini CLI is the only agent target/);
  expect(guide).toMatch(/gemini-3\.8-flash/i);
}

function reqLite010A5(): void {
  expect(DEFAULT_HOST_TRAITS.memoryFile).toBe('GEMINI.md');
  expect(deriveHostTraits({})).toBe(DEFAULT_HOST_TRAITS);
  expect(hostTraitsFor(undefined).memoryFile).toBe('GEMINI.md');
  // A Claude Code payload no longer selects a Claude profile.
  expect(deriveHostTraits({ hook_event_name: 'UserPromptSubmit' }).memoryFile).toBe('GEMINI.md');
}

function reqLite012A3(): void {
  const ext = path.join(ROOT, 'gemini-extension');
  const manifest = JSON.parse(fs.readFileSync(path.join(ext, 'gemini-extension.json'), 'utf8'));
  expect(manifest.mcpServers.specship.args).toEqual(['serve', '--mcp']);
  expect(manifest.contextFileName).toBe('GEMINI.md');
  expect(fs.existsSync(path.join(ext, 'GEMINI.md'))).toBe(true);
  expect(fs.readdirSync(path.join(ext, 'commands', 'specship')).sort()).toEqual(['build.toml', 'check.toml', 'day.toml', 'explore.toml', 'learn.toml', 'spec.toml', 'start.toml', 'status.toml']);
  expect(fs.existsSync(path.join(ext, 'skills', 'spec-author', 'SKILL.md'))).toBe(true);
  expect(fs.existsSync(path.join(ext, 'agents', 'specship-explorer.md'))).toBe(true);
  expect(fs.existsSync(path.join(ext, 'hooks', 'hooks.json'))).toBe(true);
}

describe('LITE-CARVE-DOC — Gemini-first surfaces', () => {
  it('REQ-LITE-007.A2: workflow bash steps spawn through node:child_process with an explicit shell', reqLite007A2);
  it('REQ-LITE-008.A2: all six enterprise languages (and JSX) index with symbols', reqLite008A2, 30_000);
  it('REQ-LITE-010.A1: GEMINI.md is the root router and each module note', reqLite010A1);
  it('REQ-LITE-010.A2: no CLAUDE.md remains outside fixtures', reqLite010A2);
  it('REQ-LITE-010.A3: AGENTS.md only points to GEMINI.md', reqLite010A3);
  it('REQ-LITE-010.A4: the guidance names Gemini CLI and Gemini 3.8 Flash', reqLite010A4);
  it('REQ-LITE-010.A5: with no host signal, SpecShip uses the Gemini profile and GEMINI.md', reqLite010A5);
  it('REQ-LITE-012.A3: the build produces the Gemini extension', reqLite012A3);
});

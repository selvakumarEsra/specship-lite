/**
 * LITE-CARVE-DOC acceptance — what the Phase 1 carve-out removed stays removed
 * (specs/lite-carve-out.md REQ-LITE-002..005, 007, 008).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { createDatabase } from '../src/db/sqlite-adapter';
import { tools } from '../src/mcp/tools';
import SpecShip from '../src';

const ROOT = path.join(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const pkg = JSON.parse(read('package.json')) as {
  engines: { node: string };
  scripts: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

/** Every .ts file under src/, relative to the repo root. */
function srcFiles(dir = 'src'): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...srcFiles(rel));
    else if (e.name.endsWith('.ts')) out.push(rel);
  }
  return out;
}
const SRC = srcFiles().map((f) => ({ f, text: read(f) }));
/** Import/require of a module specifier, ignoring prose in comments. */
const importsOf = (spec: string) => new RegExp(`(?:from\\s+|require\\(|import\\()\\s*['"]${spec.replace(/[/.*]/g, '\\$&')}['"]`);

function reqLite002A1(): void {
  expect(SRC.filter(({ text }) => importsOf('better-sqlite3').test(text)).map(({ f }) => f)).toEqual([]);
}
function reqLite002A2(): void {
  expect(pkg.engines.node).toBe('>=24.0.0 <25.0.0');
}
function reqLite002A4(): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lite-db-'));
  try {
    const { db, backend } = createDatabase(path.join(dir, 'x.db'));
    expect(backend).toBe('node-sqlite');
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  expect(read('src/bin/specship.ts')).toMatch(/node:sqlite \$\{getGlyphs\(\)\.dash\} built-in/);
}

function reqLite003A1(): void {
  expect(fs.existsSync(path.join(ROOT, 'server'))).toBe(false);
  expect(fs.existsSync(path.join(ROOT, 'ui'))).toBe(false);
  expect(pkg.scripts).not.toHaveProperty('build:server');
}
function reqLite003A2(): void {
  const all = { ...pkg.dependencies, ...pkg.devDependencies };
  expect(Object.keys(all).filter((n) => n === 'fastify' || n.startsWith('@fastify/'))).toEqual([]);
  expect(SRC.filter(({ text }) => importsOf('fastify').test(text) || /from\s+['"]@fastify\//.test(text)).map(({ f }) => f)).toEqual([]);
}
function reqLite003A3(): void {
  expect(read('src/bin/specship.ts')).not.toMatch(/\.command\('desktop'\)/);
}

function reqLite004A1(): void {
  for (const gone of ['src/designer', 'src/design-md', 'src/mcp/designer-tools.ts', 'src/workflows/defaults/claude-design-implement.yaml']) {
    expect(fs.existsSync(path.join(ROOT, gone)), gone).toBe(false);
  }
}
function reqLite004A2(): void {
  expect(tools.map((t) => t.name).filter((n) => /design/.test(n))).toEqual([]);
}
function reqLite004A3(): void {
  for (const f of fs.readdirSync(path.join(ROOT, 'commands', 'specship'))) {
    const body = read(path.join('commands', 'specship', f));
    expect(body, f).not.toMatch(/design <URL/);
    expect(body, f).not.toMatch(/designer_/);
  }
}

function reqLite005A1(): void {
  const spawnsGh = /(?:spawn|spawnSync|exec|execFile|execFileSync|shell)\(\s*['"]gh['"]/;
  expect(SRC.filter(({ text }) => spawnsGh.test(text)).map(({ f }) => f)).toEqual([]);
}

function reqLite007A1(): void {
  for (const spec of ['cross-spawn', 'fflate', '@clack/prompts']) {
    expect(SRC.filter(({ text }) => importsOf(spec).test(text)).map(({ f }) => f), spec).toEqual([]);
  }
}
async function reqLite007A3(): Promise<void> {
  const prompts = await import('../src/ui/prompts');
  const wasTTY = process.stdin.isTTY;
  Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true });
  try {
    expect(await prompts.text({ message: 'Base URL?', defaultValue: 'https://jira.example' })).toBe('https://jira.example');
    expect(await prompts.confirm({ message: 'Proceed?', initialValue: false })).toBe(false);
    expect(await prompts.select({ message: 'Where?', options: [{ value: 'local', label: 'Local' }, { value: 'global', label: 'Global' }], initialValue: 'global' })).toBe('global');
    expect(prompts.isCancel(await prompts.password({ message: 'Token?' }))).toBe(true); // never invents a secret
  } finally {
    Object.defineProperty(process.stdin, 'isTTY', { value: wasTTY, configurable: true });
  }
}

function reqLite008A1(): void {
  expect({ ...pkg.dependencies, ...pkg.devDependencies }).not.toHaveProperty('tree-sitter-wasms');
  expect(SRC.filter(({ text }) => /tree-sitter-wasms\/out/.test(text)).map(({ f }) => f)).toEqual([]);
}
async function reqLite008A3(): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lite-langs-'));
  try {
    fs.writeFileSync(path.join(dir, 'Main.java'), 'class Main { void run() { helper(); } void helper() {} }\n');
    fs.writeFileSync(path.join(dir, 'lib.rs'), 'pub fn rusty() -> u32 { 1 }\n');
    fs.writeFileSync(path.join(dir, 'App.cs'), 'class App { void Go() {} }\n');
    const cg = await SpecShip.init(dir);
    try {
      const result = await cg.indexAll();
      expect(result.success).toBe(true);
      const names = cg.searchNodes('', { limit: 100 }).map((r) => r.node.name);
      expect(cg.searchNodes('helper').length).toBeGreaterThan(0); // Java: vendored grammar
      expect(names).not.toContain('rusty'); // Rust: no grammar → no symbols
      expect(cg.searchNodes('rusty')).toEqual([]);
      expect(cg.searchNodes('Go').filter((r) => r.node.filePath.endsWith('.cs'))).toEqual([]);
    } finally {
      cg.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('LITE-CARVE-DOC — Phase 1 removals stay removed', () => {
  it('REQ-LITE-002.A1: nothing under src/ imports better-sqlite3', reqLite002A1);
  it('REQ-LITE-002.A2: engines.node is Node 24 only', reqLite002A2);
  it('REQ-LITE-002.A4: the storage backend is node:sqlite', reqLite002A4);
  it('REQ-LITE-003.A1: server/, ui/ and build:server are gone', reqLite003A1);
  it('REQ-LITE-003.A2: no fastify dependency or import', reqLite003A2);
  it('REQ-LITE-003.A3: the desktop command is not registered', reqLite003A3);
  it('REQ-LITE-004.A1: design import code and its workflow are gone', reqLite004A1);
  it('REQ-LITE-004.A2: no design-named MCP tool is registered', reqLite004A2);
  it('REQ-LITE-004.A3: no command offers the design sub-verb or designer tools', reqLite004A3);
  it('REQ-LITE-005.A1: nothing under src/ spawns gh', reqLite005A1);
  it('REQ-LITE-007.A1: no cross-spawn, fflate or @clack/prompts import', reqLite007A1);
  it('REQ-LITE-007.A3: with no TTY every prompt resolves to its default', reqLite007A3);
  it('REQ-LITE-008.A1: tree-sitter-wasms is gone', reqLite008A1);
  it('REQ-LITE-008.A3: a repo with Rust and C# files indexes; only vendored languages yield symbols', reqLite008A3, 30_000);
});

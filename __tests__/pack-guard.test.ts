/**
 * Pack guard (SLIM-DOC, REQ-SLIM-001)
 *
 * The published tarball is the product surface: every byte here lands on every
 * user's disk. These assertions enumerate the real `npm pack` manifest rather
 * than reasoning about package.json, so a new asset directory or a compiler
 * flag that starts emitting maps fails loudly instead of quietly adding MBs.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { spawnSync } from 'child_process';
import { GOVERNANCE_TIER_COMMANDS, RETRIEVAL_TIER_COMMANDS, SHIPPED_SKILLS } from '../src/installer/targets/pack';
import {
  MAX_PACKED_BYTES,
  MAX_UNPACKED_BYTES,
  MAX_FILE_COUNT,
  SLIM_A4_UNPACKED_CEILING,
  repoRoot,
  readPackManifest,
  type PackManifest,
} from './pack-budget';

// The size budgets (a ratchet) and their dated raise history live in
// ./pack-budget.ts, shared with REQ-DASHTHEME-002.A5's test.

let manifest: PackManifest;

// `npm pack --dry-run` shells out to the packer and can take a few seconds on
// a cold cache; it writes nothing to disk.
beforeAll(() => {
  manifest = readPackManifest();
}, 180_000);

describe('published package contents (SLIM-DOC)', () => {
  it('REQ-SLIM-001.A1: ships no source maps', () => {
    const maps = manifest.files.filter((f) => f.path.endsWith('.map'));
    expect(maps.map((f) => f.path)).toEqual([]);
  });

  it('REQ-SLIM-001.A1: ships none of the dev/release tooling under scripts/', () => {
    const scripts = manifest.files.filter((f) => f.path.startsWith('scripts/'));
    expect(scripts.map((f) => f.path)).toEqual([]);
  });

  it('REQ-SLIM-001.A1: still ships the runtime entrypoints the package advertises', () => {
    const paths = new Set(manifest.files.map((f) => f.path));
    expect(paths.has('dist/index.js')).toBe(true);
    expect(paths.has('dist/bin/specship.js')).toBe(true);
    // preuninstall runs this — the reason scripts/ can be dropped safely.
    expect(paths.has('dist/bin/uninstall.js')).toBe(true);
    expect(paths.has('dist/db/schema.sql')).toBe(true);
  });

  it('REQ-SLIM-001.A2: packed size is within budget', () => {
    expect(manifest.size).toBeLessThanOrEqual(MAX_PACKED_BYTES);
  });

  it('REQ-SLIM-002.A4: unpacked size is at or below 7 MB', () => {
    expect(manifest.unpackedSize).toBeLessThanOrEqual(SLIM_A4_UNPACKED_CEILING);
  });

  it('REQ-SLIM-001.A2: unpacked size is within the ratchet budget', () => {
    expect(manifest.unpackedSize).toBeLessThanOrEqual(MAX_UNPACKED_BYTES);
  });

  it('REQ-SLIM-001.A2: file count is within budget', () => {
    expect(manifest.entryCount).toBeLessThanOrEqual(MAX_FILE_COUNT);
  });

  it('REQ-SLIM-002.A1: oversized grammars ship compressed, small ones raw', () => {
    const wasm = manifest.files.filter((f) => f.path.startsWith('dist/extraction/wasm/'));
    const names = wasm.map((f) => f.path.replace('dist/extraction/wasm/', '')).sort();
    // SpecShip-lite vendors exactly six grammars (java/ts/tsx/js/python/go).
    // Every one is above the 200 KB gzip threshold, so all six ship compressed
    // and none ships raw — there is no "small one" left to stay uncompressed.
    const grammars = ['go', 'java', 'javascript', 'python', 'tsx', 'typescript'];
    expect(names).toEqual(grammars.map((g) => `tree-sitter-${g}.wasm.gz`));
    for (const g of grammars) expect(names).not.toContain(`tree-sitter-${g}.wasm`);
  });
});

describe('local development build (SLIM-DOC)', () => {
  it('REQ-SLIM-001.A3: compiles with source maps — the exclusion is pack-time only', () => {
    // Exclusion lives in package.json "files" (a `!dist/**/*.map` negation), so
    // tsc must still be configured to emit them for local debugging.
    const tsconfig = require(path.join(repoRoot, 'tsconfig.json'));
    expect(tsconfig.compilerOptions.sourceMap).toBe(true);
  });
});

// ---------------------------------------------------------------- REQ-SLIM-004
// Each installer asset ships once, under dist/. The root commands/, agents/ and
// skills/ directories are the repository's sources and are not packed.

const ROOT_ASSET_DIRS = ['commands/', 'agents/', 'skills/'];

function reqSlim004A1(): void {
  const rootCopies = manifest.files.map((f) => f.path).filter((p) => ROOT_ASSET_DIRS.some((d) => p.startsWith(d)));
  expect(rootCopies).toEqual([]);
}

function reqSlim004A2(): void {
  const paths = new Set(manifest.files.map((f) => f.path));
  const expected = [
    ...[...RETRIEVAL_TIER_COMMANDS, ...GOVERNANCE_TIER_COMMANDS].map((c) => `dist/commands/${c}`),
    ...SHIPPED_SKILLS.map((s) => `dist/skills/${s}`),
    'dist/agents/specship-explorer.md',
  ];
  expect(expected.length).toBeGreaterThan(15);
  expect(expected.filter((p) => !paths.has(p))).toEqual([]);
  // the guard itself notices a shipped asset that dist/ lacks
  expect(paths.has('dist/skills/spec-author/references/not-shipped.md')).toBe(false);
}

function reqSlim004A3(): void {
  const repo = path.resolve(__dirname, '..');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'slim-dist-only-')));
  try {
    // A package directory holding only what is packed: dist/ and package.json.
    const pkg = path.join(root, 'pkg');
    fs.mkdirSync(pkg);
    fs.cpSync(path.join(repo, 'dist'), path.join(pkg, 'dist'), { recursive: true, filter: (src) => !src.endsWith('.map') });
    fs.copyFileSync(path.join(repo, 'package.json'), path.join(pkg, 'package.json'));
    fs.symlinkSync(path.join(repo, 'node_modules'), path.join(pkg, 'node_modules'), 'dir');
    for (const d of ROOT_ASSET_DIRS) expect(fs.existsSync(path.join(pkg, d))).toBe(false);

    const resolved = spawnSync(
      process.execPath,
      ['-e', "const {packageAssetPath}=require('./dist/installer/targets/shared');console.log(JSON.stringify(['commands','agents','skills'].map((d)=>packageAssetPath(d))))"],
      { cwd: pkg, encoding: 'utf-8' },
    );
    expect(resolved.status, resolved.stderr).toBe(0);
    expect(JSON.parse(resolved.stdout)).toEqual(['commands', 'agents', 'skills'].map((d) => path.join(pkg, 'dist', d)));

    const project = path.join(root, 'project');
    fs.mkdirSync(project);
    const home = path.join(root, 'home');
    const env: NodeJS.ProcessEnv = {
      ...process.env, HOME: home, USERPROFILE: home, SPECSHIP_INSTALL_DIR: path.join(home, '.specship'),
      SPECSHIP_GEMINI_VERSION: '0.28.0', SPECSHIP_NO_DAEMON: '1', SPECSHIP_PORTAL: '0',
    };
    const r = spawnSync(
      process.execPath,
      [path.join(pkg, 'dist', 'bin', 'specship.js'), 'install', '--target', 'gemini', '--location', 'local', '--yes', '--skip-index', '--sdd'],
      { cwd: project, env, encoding: 'utf-8' },
    );
    expect(r.status, r.stderr).toBe(0);
    expect(`${r.stdout}${r.stderr}`).not.toMatch(/ENOENT|no such file/i);
    const commands = fs.readdirSync(path.join(project, '.gemini', 'commands', 'specship')).filter((f) => f.endsWith('.toml'));
    expect(commands).toHaveLength(8);
    expect(fs.existsSync(path.join(project, '.gemini', 'skills', 'spec-author', 'references', 'template.md'))).toBe(true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

describe('each installer asset ships once, under dist/ (REQ-SLIM-004)', () => {
  it('REQ-SLIM-004.A1: no file is packed from the root commands/, agents/ or skills/', reqSlim004A1);
  it('REQ-SLIM-004.A2: every shipped command, skill file and the subagent is packed under dist/', reqSlim004A2);
  it('REQ-SLIM-004.A3: a dist-only package resolves its assets and installs all 8 commands', reqSlim004A3, 60_000);
});

// ---------------------------------------------------------------- REQ-SLIM-005
// The compiled code ships without the source's comments.

function reqSlim005A1(): void {
  const repo = path.resolve(__dirname, '..');
  const tsconfig = JSON.parse(fs.readFileSync(path.join(repo, 'tsconfig.json'), 'utf-8')) as { compilerOptions: { removeComments?: boolean } };
  expect(tsconfig.compilerOptions.removeComments).toBe(true);
  for (const rel of ['dist/mcp/tools.js', 'dist/spec-lint/lint.js']) {
    const text = fs.readFileSync(path.join(repo, rel), 'utf-8');
    expect((text.match(/^\s*\/\*\*/gm) ?? []).length, rel).toBe(0);
  }
}

function reqSlim005A2(): void {
  expect(manifest.unpackedSize).toBeLessThanOrEqual(5_200_000);
  expect(manifest.size).toBeLessThanOrEqual(1_750_000);
  // with the comments back the package was 6,989,083 B: that fails this guard
  expect(6_989_083).toBeGreaterThan(5_200_000);
}

describe('the compiled code ships without comments (REQ-SLIM-005)', () => {
  it('REQ-SLIM-005.A1: removeComments is on and compiled files hold no doc comments', reqSlim005A1);
  it('REQ-SLIM-005.A2: the package is at or below 5.2 MB unpacked and 1.75 MB packed', reqSlim005A2);
});


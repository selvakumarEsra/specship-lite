/**
 * REQ-SCOPE-004 — the interactive install offers global, this folder and
 * another folder (specs/install-scope.md).
 *
 * Drives the real `runInstallerWithOptions` in temp folders with HOME
 * redirected. Only the prompts are scripted (select / text) and the shimmer
 * progress bar is stubbed, so every assertion is about files on disk.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { execFileSync } from 'child_process';
import fc from 'fast-check';
import { runInstallerWithOptions, resolveInstallFolder } from '../src/installer';

vi.mock('../src/ui/shimmer-progress', () => ({
  createShimmerProgress: () => ({ onProgress: () => {}, stop: async () => {} }),
}));

const real = fs.realpathSync;
const mk = (label: string): string => real(fs.mkdtempSync(path.join(os.tmpdir(), `ss-loc-${label}-`)));

let tmpHome: string;
let invokeDir: string;
let otherDir: string;
let origCwd: string;
let prevEnv: Record<string, string | undefined>;
const ENV_KEYS = ['HOME', 'USERPROFILE', 'APPDATA', 'XDG_CONFIG_HOME', 'SPECSHIP_INSTALL_DIR'] as const;

beforeEach(() => {
  tmpHome = mk('home');
  invokeDir = mk('invoke');
  otherDir = mk('other');
  for (const d of [invokeDir, otherDir]) {
    fs.mkdirSync(path.join(d, 'src'));
    fs.writeFileSync(path.join(d, 'src', 'a.ts'), 'export function a() { return 1; }\n');
  }
  execFileSync('git', ['init', '-q'], { cwd: otherDir });
  origCwd = process.cwd();
  process.chdir(invokeDir);
  prevEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  process.env.HOME = process.env.USERPROFILE = tmpHome;
  process.env.APPDATA = process.env.XDG_CONFIG_HOME = path.join(tmpHome, '.config');
  delete process.env.SPECSHIP_INSTALL_DIR;
});

afterEach(() => {
  vi.restoreAllMocks();
  process.chdir(origCwd);
  for (const k of ENV_KEYS) {
    if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k];
  }
  for (const d of [tmpHome, invokeDir, otherDir]) fs.rmSync(d, { recursive: true, force: true });
});

interface Script { select?: string; texts?: string[] }
interface Run { out: string; selects: Array<{ message: string; options: Array<{ value: unknown; label: string; hint?: string }>; initialValue?: unknown }>; texts: number; exitCode?: number }

/** The location question is the select that offers `global`. */
const isLocation = (o: { options: Array<{ value: unknown }> }): boolean => o.options.some((x) => x.value === 'global');

/** Run the installer with scripted answers; capture output, prompts and any exit. */
async function install(opts: Parameters<typeof runInstallerWithOptions>[0], script: Script = {}, realPrompts = false): Promise<Run> {
  let out = '';
  const capture = (chunk: unknown) => { out += String(chunk); return true; };
  vi.spyOn(process.stdout, 'write').mockImplementation(capture as typeof process.stdout.write);
  vi.spyOn(process.stderr, 'write').mockImplementation(capture as typeof process.stderr.write);
  const run: Run = { out: '', selects: [], texts: 0 };
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    run.exitCode = code ?? 0;
    throw new Error('__exit__');
  }) as typeof process.exit);
  const base = await import('../src/ui/prompts');
  const texts = [...(script.texts ?? [])];
  const clack = realPrompts ? base : {
    ...base,
    select: (async (o: Run['selects'][number]) => {
      run.selects.push(o);
      // The location question is scripted; any other select keeps its default.
      if (isLocation(o) && script.select !== undefined) return script.select;
      return o.initialValue;
    }) as typeof base.select,
    text: (async () => {
      run.texts++;
      return texts.length ? texts.shift()! : base.CANCEL;
    }) as typeof base.text,
  };
  try {
    await runInstallerWithOptions({ target: 'gemini', sdd: true, ...opts }, { clack });
  } catch (e) {
    if ((e as Error).message !== '__exit__') throw e;
  } finally {
    vi.restoreAllMocks();
  }
  run.out = out.replace(/\x1b\[[0-9;]*m/g, '');
  return run;
}

const wired = (dir: string): boolean =>
  fs.existsSync(path.join(dir, '.gemini', 'settings.json')) && fs.existsSync(path.join(dir, 'GEMINI.md'));
const projectFiles = (dir: string): string[] =>
  fs.readdirSync(dir).filter((n) => n !== 'src' && n !== '.git');
const recorded = (): string => {
  const p = path.join(tmpHome, '.specship', 'installed-agents.json');
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
};

async function reqScope004A1(): Promise<void> {
  const run = await install({}, { select: 'local' });
  const loc = run.selects.find(isLocation)!;
  expect(loc).toBeDefined();
  expect(loc.options.map((o) => o.value)).toEqual(['global', 'local', 'custom']);
  expect(loc.initialValue).toBe('local');
  expect(loc.options[1]!.label + (loc.options[1]!.hint ?? '')).toContain(invokeDir);
  expect(loc.options[0]!.label).toMatch(/all projects/i);
  expect(loc.options[2]!.label).toMatch(/another folder/i);
}

async function reqScope004A2(): Promise<void> {
  await install({}, { select: 'global' });
  expect(projectFiles(invokeDir)).toEqual([]);
  expect(fs.existsSync(path.join(tmpHome, '.gemini', 'settings.json'))).toBe(true);
}

async function reqScope004A3(): Promise<void> {
  await install({}, { select: 'local' });
  const viaPrompt = projectFiles(invokeDir).sort();
  for (const n of viaPrompt) fs.rmSync(path.join(invokeDir, n), { recursive: true, force: true });
  const flagRun = await install({ location: 'local' });
  expect(flagRun.selects.filter(isLocation)).toEqual([]);
  expect(projectFiles(invokeDir).sort()).toEqual(viaPrompt);
  expect(wired(invokeDir)).toBe(true);
  expect(fs.existsSync(path.join(invokeDir, '.specship'))).toBe(true);
}

async function reqScope004A4(): Promise<void> {
  const rel = path.relative(invokeDir, otherDir);
  await install({}, { select: 'custom', texts: [rel] });
  expect(wired(otherDir)).toBe(true);
  expect(fs.existsSync(path.join(otherDir, '.specship'))).toBe(true);
  expect(projectFiles(invokeDir)).toEqual([]);
}

async function reqScope004A4Tilde(): Promise<void> {
  const inHome = path.join(tmpHome, 'repo');
  fs.mkdirSync(inHome);
  await install({}, { select: 'custom', texts: ['~/repo'] });
  expect(wired(inHome)).toBe(true);
  expect(projectFiles(invokeDir)).toEqual([]);
}

async function reqScope004A5(): Promise<void> {
  const missing = path.join(invokeDir, 'nope');
  const aFile = path.join(otherDir, 'src', 'a.ts');
  const run = await install({}, { select: 'custom', texts: [missing, aFile, otherDir] });
  expect(run.texts).toBe(3);
  expect(run.out).toContain(missing);
  expect(run.out).toContain(aFile);
  expect(fs.existsSync(missing)).toBe(false);
  expect(wired(otherDir)).toBe(true);
}

async function reqScope004A5Cancel(): Promise<void> {
  for (const answer of [[''], []]) {
    const run = await install({}, { select: 'custom', texts: answer });
    expect(run.exitCode).toBe(0);
    expect(projectFiles(invokeDir)).toEqual([]);
    expect(projectFiles(otherDir)).toEqual([]);
    expect(recorded()).not.toContain(otherDir);
  }
}

async function reqScope004A6(): Promise<void> {
  const plain = mk('plain');
  try {
    const run = await install({}, { select: 'custom', texts: [plain] });
    expect(run.out).toMatch(/not .*git/i);
    expect(wired(plain)).toBe(true);
  } finally {
    fs.rmSync(plain, { recursive: true, force: true });
  }
}

async function reqScope004A7(): Promise<void> {
  // The CLI has already moved into --path; the installer is told a path was given.
  process.chdir(otherDir);
  const run = await install({ pathGiven: true }, { select: 'global' });
  expect(run.selects.filter(isLocation)).toEqual([]);
  expect(wired(otherDir)).toBe(true);
}

async function reqScope004A8(): Promise<void> {
  // stdin is not a TTY under vitest: the real prompts module answers defaults.
  const run = await install({}, {}, true);
  expect(run.exitCode).toBeUndefined();
  expect(wired(invokeDir)).toBe(true);
  await install({ yes: true }, { select: 'global' });
  expect(wired(invokeDir)).toBe(true);
}

async function reqScope004A9(): Promise<void> {
  await install({}, { select: 'custom', texts: [otherDir] });
  expect(fs.existsSync(path.join(otherDir, 'specship.config.json'))).toBe(true);
  expect(fs.existsSync(path.join(invokeDir, 'specship.config.json'))).toBe(false);
  expect(recorded()).toContain(JSON.stringify(otherDir).slice(1, -1));
  expect(real(process.cwd())).toBe(otherDir);
}

const SEG = fc.stringMatching(/^[a-z0-9._-]{1,10}$/).filter((s) => s !== '.' && s !== '..');
const SEGS = fc.array(SEG, { minLength: 1, maxLength: 4 }).map((a) => a.join('/'));
const ABS = fc.array(SEG, { minLength: 1, maxLength: 3 }).map((a) => '/' + a.join('/'));
const PAD = fc.stringMatching(/^ {0,2}$/);

async function reqScope004P1(): Promise<void> {
  fc.assert(
    fc.property(
      fc.oneof(
        fc.constant({ form: 'tilde', rest: '' }),
        SEGS.map((s) => ({ form: 'tilde', rest: s })),
        SEGS.map((s) => ({ form: 'abs', rest: s })),
        SEGS.map((s) => ({ form: 'rel', rest: s })),
      ),
      PAD, PAD, ABS, ABS,
      (input, lead, trail, cwd, home) => {
        const typed = input.form === 'tilde' ? (input.rest ? `~/${input.rest}` : '~')
          : input.form === 'abs' ? `/${input.rest}` : input.rest;
        const base = input.form === 'tilde' ? home : input.form === 'abs' ? '/' : cwd;
        expect(resolveInstallFolder(`${lead}${typed}${trail}`, cwd, home)).toBe(path.resolve(base, input.rest));
      },
    ),
  );
}

const TYPED = fc.oneof(
  fc.constant('~'),
  SEGS.map((s) => `~/${s}`),
  SEGS.map((s) => `/${s}`),
  SEGS,
);

async function reqScope004P2(): Promise<void> {
  fc.assert(
    fc.property(TYPED, PAD, PAD, ABS, ABS, ABS, (typed, lead, trail, cwd, home, cwd2) => {
      const r = resolveInstallFolder(`${lead}${typed}${trail}`, cwd, home);
      expect(resolveInstallFolder(r, cwd2, home)).toBe(r);
    }),
  );
}

async function reqScope004P3(): Promise<void> {
  fc.assert(
    fc.property(fc.string({ maxLength: 40, unit: fc.integer({ min: 0x20, max: 0x7e }).map((c) => String.fromCharCode(c)) }), ABS, ABS, (input, cwd, home) => {
      expect(path.isAbsolute(resolveInstallFolder(input, cwd, home))).toBe(true);
    }),
  );
}

describe('install location prompt (REQ-SCOPE-004)', () => {
  it('REQ-SCOPE-004.A1: one question — all projects, this folder (preselected), another folder', reqScope004A1);
  it('REQ-SCOPE-004.A2: all projects writes only user-level config', reqScope004A2);
  it('REQ-SCOPE-004.A3: this folder matches --location local', reqScope004A3);
  it('REQ-SCOPE-004.A4: another folder wires and indexes that folder (relative path)', reqScope004A4);
  it('REQ-SCOPE-004.A4: a leading ~ expands to the home directory', reqScope004A4Tilde);
  it('REQ-SCOPE-004.A5: a missing path or a file is named and asked again; nothing is created', reqScope004A5);
  it('REQ-SCOPE-004.A5: an empty answer or Ctrl-C cancels with exit 0 and writes nothing', reqScope004A5Cancel);
  it('REQ-SCOPE-004.A6: a folder outside git warns and continues', reqScope004A6);
  it('REQ-SCOPE-004.A7: --path without --location asks no location question', reqScope004A7);
  it('REQ-SCOPE-004.A8: --yes or a non-TTY stdin installs into the current folder', reqScope004A8);
  it('REQ-SCOPE-004.A9: follow-ups and the install record use the chosen folder', reqScope004A9);
  it('REQ-SCOPE-004.P1: a typed folder resolves to one absolute path', reqScope004P1);
  it('REQ-SCOPE-004.P2: resolving an already-resolved folder is a no-op', reqScope004P2);
  it('REQ-SCOPE-004.P3: any typed text resolves to an absolute path without throwing', reqScope004P3);
});

/**
 * REQ-LITE-001 — runtime dependencies stay inside the reviewed Nexus allowlist,
 * and REQ-LITE-009.A3 — the lockfile resolves nothing else at runtime
 * (specs/lite-carve-out.md).
 *
 * The check is a pure function over the manifests so the failure cases can be
 * proven on synthetic input, then applied to the real files.
 */
import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';

const ROOT = path.join(__dirname, '..');
const readJson = <T>(rel: string): T => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8')) as T;

interface Manifest {
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}
interface Allowlist {
  runtime: Record<string, { version: string; why: string }>;
  buildOnly: { packages: string[] };
}
interface Lockfile {
  packages: Record<string, { version?: string; dev?: boolean; optional?: boolean; devOptional?: boolean }>;
}

/** Every reason the manifest breaks the allowlist contract; empty when it holds. */
function allowlistViolations(pkg: Manifest, allow: Allowlist): string[] {
  const out: string[] = [];
  for (const [name, range] of Object.entries(pkg.dependencies ?? {})) {
    const entry = allow.runtime[name];
    if (!entry) out.push(`${name} is not in nexus-allowlist.json`);
    else if (range !== entry.version) out.push(`${name} is declared as ${range}, allowlist pins ${entry.version}`);
  }
  for (const name of Object.keys(pkg.optionalDependencies ?? {})) {
    out.push(`${name} is an optionalDependency — optional packages may download native binaries`);
  }
  for (const name of Object.keys(pkg.devDependencies ?? {})) {
    if (!allow.buildOnly.packages.includes(name)) out.push(`${name} (dev) is not in the allowlist's buildOnly list`);
  }
  return out;
}

/** Lockfile entries that would install at runtime (not dev-only) and are not allowlisted. */
function lockfileRuntimeStrays(lock: Lockfile, allow: Allowlist): string[] {
  const out: string[] = [];
  for (const [key, entry] of Object.entries(lock.packages)) {
    if (key === '' || entry.dev || entry.devOptional) continue;
    const name = key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length);
    const pinned = allow.runtime[name];
    if (!pinned) out.push(`${name}@${entry.version} resolves at runtime but is not allowlisted`);
    else if (entry.version !== pinned.version) out.push(`${name} resolves to ${entry.version}, allowlist pins ${pinned.version}`);
  }
  return out;
}

const allow = readJson<Allowlist>('nexus-allowlist.json');
const pkg = readJson<Manifest>('package.json');

function reqLite001A1(): void {
  expect(allowlistViolations({ dependencies: { 'left-pad': '1.3.0' } }, allow)).toEqual([
    'left-pad is not in nexus-allowlist.json',
  ]);
  expect(allowlistViolations(pkg, allow)).toEqual([]);
}

function reqLite001A2(): void {
  expect(allowlistViolations({ dependencies: { commander: '^14.0.2' } }, allow)).toEqual([
    `commander is declared as ^14.0.2, allowlist pins ${allow.runtime.commander!.version}`,
  ]);
  for (const [name, range] of Object.entries(pkg.dependencies ?? {})) {
    expect(range, name).toBe(allow.runtime[name]!.version);
  }
}

function reqLite001A3(): void {
  expect(allowlistViolations({ optionalDependencies: { 'better-sqlite3': '11.10.0' } }, allow)[0]).toMatch(/optionalDependency/);
  expect(pkg.optionalDependencies ?? {}).toEqual({});
}

function reqLite001A4(): void {
  expect(Object.keys(allow.runtime).sort()).toEqual(['commander', 'ignore', 'picomatch', 'web-tree-sitter', 'yaml']);
  expect(Object.keys(pkg.dependencies ?? {}).sort()).toEqual(Object.keys(allow.runtime).sort());
  for (const removed of ['better-sqlite3', 'fastify', '@fastify/cors', 'cross-spawn', 'fflate', '@clack/prompts', 'tree-sitter-wasms']) {
    expect(pkg.dependencies ?? {}).not.toHaveProperty(removed);
  }
}

function reqLite009A3(): void {
  expect(
    lockfileRuntimeStrays({ packages: { '': {}, 'node_modules/fastify': { version: '4.28.1' } } }, allow),
  ).toEqual(['fastify@4.28.1 resolves at runtime but is not allowlisted']);
  expect(lockfileRuntimeStrays(readJson<Lockfile>('package-lock.json'), allow)).toEqual([]);
}

describe('REQ-LITE-001 — runtime dependencies stay inside the Nexus allowlist', () => {
  it('REQ-LITE-001.A1: a runtime package absent from nexus-allowlist.json fails', reqLite001A1);
  it('REQ-LITE-001.A2: a runtime version that differs from the pinned version fails', reqLite001A2);
  it('REQ-LITE-001.A3: optionalDependencies is empty', reqLite001A3);
  it('REQ-LITE-001.A4: exactly the five allowlisted runtime packages', reqLite001A4);
  it('REQ-LITE-009.A3: the lockfile resolves no runtime package outside the allowlist', reqLite009A3);
});

/**
 * REQ-LITE-009 — CI can build from the curated Nexus registry alone
 * (specs/lite-carve-out.md).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { describe, expect, it } from 'vitest';

const ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'ci', 'nexus-ci.sh');

/** Copy the script into a throwaway repo root so a real run can't touch this checkout. */
function sandbox(): { dir: string; script: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-ci-'));
  fs.mkdirSync(path.join(dir, 'scripts', 'ci'), { recursive: true });
  const script = path.join(dir, 'scripts', 'ci', 'nexus-ci.sh');
  fs.copyFileSync(SCRIPT, script);
  fs.chmodSync(script, 0o755);
  return { dir, script };
}

function reqLite009A1(): void {
  const { dir, script } = sandbox();
  try {
    const env = { ...process.env };
    delete env.NEXUS_NPM_REGISTRY;
    // `npm` is stubbed on PATH to fail fast so nothing is installed; reaching
    // it (exit 7) proves the script went on to build.
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'npm'), '#!/bin/sh\nexit 7\n', { mode: 0o755 });
    const stubbed = { ...env, PATH: `${bin}:${process.env.PATH}` };

    // Nexus is optional: unset, the script warns, writes no .npmrc and builds.
    const r = spawnSync('bash', [script], { env: stubbed, encoding: 'utf8' });
    expect(r.stderr).toMatch(/NEXUS_NPM_REGISTRY is not set — building against this agent's own npm registry/);
    expect(r.status).toBe(7);
    expect(fs.existsSync(path.join(dir, '.npmrc'))).toBe(false);

    // With the registry set, the .npmrc it writes names only Nexus.
    const r2 = spawnSync('bash', [script], {
      env: { ...stubbed, NEXUS_NPM_REGISTRY: 'https://nexus.example/repository/npm-group/' },
      encoding: 'utf8',
    });
    expect(r2.status).toBe(7);
    const npmrc = fs.readFileSync(path.join(dir, '.npmrc'), 'utf8');
    const registries = npmrc.split('\n').filter((l) => /registry\s*=/.test(l));
    expect(registries).toEqual(['registry=https://nexus.example/repository/npm-group/']);
    expect(npmrc).not.toMatch(/registry\.npmjs\.org/);

    // A later run without Nexus removes the .npmrc the script wrote...
    const r3 = spawnSync('bash', [script], { env: stubbed, encoding: 'utf8' });
    expect(r3.status).toBe(7);
    expect(fs.existsSync(path.join(dir, '.npmrc'))).toBe(false);
    // ...but never a hand-written one.
    fs.writeFileSync(path.join(dir, '.npmrc'), 'registry=https://corp.example/npm/\n');
    spawnSync('bash', [script], { env: stubbed, encoding: 'utf8' });
    expect(fs.readFileSync(path.join(dir, '.npmrc'), 'utf8')).toBe('registry=https://corp.example/npm/\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function reqLite009A2(): void {
  const jenkinsfile = fs.readFileSync(path.join(ROOT, 'Jenkinsfile'), 'utf8');
  expect(jenkinsfile).toMatch(/stage\([^)]*nexus[^)]*\)[\s\S]*?sh 'scripts\/ci\/nexus-ci\.sh'/);
  const script = fs.readFileSync(SCRIPT, 'utf8');
  const order = ['npm ci', 'npx tsc --noEmit', 'npx vitest run'].map((s) => script.indexOf(s));
  expect(order.every((i) => i > 0)).toBe(true);
  expect([...order].sort((a, b) => a - b)).toEqual(order);
  expect(script).toMatch(/Node 24 is required/);
}

describe('REQ-LITE-009 — CI builds from the Nexus registry alone', () => {
  it('REQ-LITE-009.A1: with Nexus the .npmrc names only Nexus; without it the script still builds', reqLite009A1);
  it('REQ-LITE-009.A2: the Jenkinsfile runs the script, which type-checks then tests on Node 24', reqLite009A2);
});

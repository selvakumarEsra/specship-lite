/**
 * BUILD-DOC — the pure rules of the god build tools (src/buildtools/policy.ts,
 * src/exec/run.ts:keepTail): one property per rule plus the examples that need
 * no program to run. The tools themselves run in build-tools.test.ts.
 */

import { describe, it, expect } from 'vitest';
import * as path from 'path';
import fc from 'fast-check';
import {
  resolveBuildPath, cmdSafeArgs, decideNodeArgs, decideNodeScript, decideNpxArgs, NPX_ARG_MAX_CHARS, decideNpmScript, decideScriptCommands,
  decideMvnGoals, clampVersionLimit, isNpmPackageSpec, decideConfigKey, redactConfigValue, clampDepth,
  NODE_ALLOWED_OPTIONS,
} from '../src/buildtools/policy';
import { keepTail } from '../src/exec/run';

const SEG = fc.stringMatching(/^[a-z0-9]{1,6}$/);
const ABS = fc.array(SEG, { minLength: 1, maxLength: 3 }).map((a) => '/' + a.join('/'));

// ------------------------------------------------------------------ REQ-BUILD-001

async function reqBuild001P1(): Promise<void> {
  fc.assert(
    fc.property(fc.array(ABS, { minLength: 1, maxLength: 3 }), fc.nat(), fc.array(SEG, { maxLength: 2 }), SEG, fc.nat(4),
      (roots, pick, extra, suffix, form) => {
        const r = roots[pick % roots.length]!;
        const candidates = [
          path.posix.join(r, ...extra),
          `${r}/../${suffix}`,
          path.posix.dirname(r),
          `${r}${suffix}`,
          `${r}/${extra[0] ?? suffix}/../..`,
        ];
        const candidate = candidates[form % candidates.length]!;
        const norm = path.posix.resolve(candidate);
        const expected = roots.some((root) => norm === root || norm.startsWith(root + '/'));
        expect(resolveBuildPath(candidate, roots).ok).toBe(expected);
      }),
    { numRuns: 1000 },
  );
}

// ------------------------------------------------------------------ REQ-BUILD-002

async function reqBuild002P1(): Promise<void> {
  fc.assert(
    fc.property(fc.string({ unit: 'binary', maxLength: 5000 }), fc.integer({ min: 1, max: 4000 }), (text, limit) => {
      const kept = keepTail(text, limit);
      expect(Buffer.byteLength(kept)).toBeLessThanOrEqual(limit);
      expect(text.endsWith(kept)).toBe(true);
      if (Buffer.byteLength(text) <= limit) expect(kept).toBe(text);
    }),
    { numRuns: 1000 },
  );
}

const UNSAFE = ['&', '|', '>', '<', '^', '%', '"', "'", '(', ')', '!', ' ', '\n', '\t'];

async function reqBuild002P2(): Promise<void> {
  const ch = fc.constantFrom(...'aZ09._:=,/@+#*-'.split(''), ...UNSAFE);
  fc.assert(
    fc.property(fc.array(fc.array(ch, { maxLength: 12 }).map((a) => a.join('')), { maxLength: 5 }), (args) => {
      expect(cmdSafeArgs(args)).toBe(args.every((a) => /^[A-Za-z0-9._:=,\/@+#*-]*$/.test(a)));
    }),
    { numRuns: 1000 },
  );
}

async function reqBuild002A4(): Promise<void> {
  expect(cmdSafeArgs(['clean', 'test', '-Dtest=UserServiceTest#login*', '-DskipTests', 'dependency:tree'])).toBe(true);
  for (const bad of ['a&b', 'a|b', 'a>b', 'a<b', 'a^b', '%PATH%', '"x"', 'a b', 'a\nb']) {
    expect(cmdSafeArgs(['test', bad]), bad).toBe(false);
  }
}

// ------------------------------------------------------------------ REQ-BUILD-004

const FOLDER = '/proj';
const EXISTING = ['a.js', 'scripts/build.mjs'];
const isFile = (p: string): boolean => EXISTING.some((e) => path.resolve(FOLDER, e) === p);

async function reqBuild004P1(): Promise<void> {
  const REFUSED = ['-e', '-p', '--eval', '--print', '-r', '--require', '--import', '--loader', '--inspect', '--inspect-brk', '-i', '--watch', '--watch-path=x'];
  const el = fc.constantFrom(...NODE_ALLOWED_OPTIONS, ...REFUSED, ...EXISTING, 'missing.js', '../outside.js', '/etc/x.js', 'word');
  fc.assert(
    fc.property(fc.array(el, { maxLength: 5 }), (args) => {
      const at = args.findIndex((a) => !a.startsWith('-'));
      const file = at === -1 ? undefined : path.resolve(FOLDER, args[at]!);
      const expected = at !== -1
        && args.slice(0, at).every((a) => NODE_ALLOWED_OPTIONS.includes(a))
        && file!.startsWith(FOLDER + '/') && isFile(file!);
      expect(decideNodeArgs(args, FOLDER, isFile).allow).toBe(expected);
    }),
    { numRuns: 2000 },
  );
}

async function reqBuild004A2(): Promise<void> {
  for (const [args, name] of [[['-e', 'console.log(1)'], '-e'], [['--require', 'x.js', 'a.js'], '--require'], [['--inspect', 'a.js'], '--inspect'], [['--watch', 'a.js'], '--watch']] as const) {
    const d = decideNodeArgs([...args], FOLDER, isFile);
    expect(d.allow).toBe(false);
    expect(!d.allow && d.reason).toContain(name);
  }
  const empty = decideNodeArgs([], FOLDER, isFile);
  expect(!empty.allow && empty.reason).toMatch(/REPL/);
}

// ------------------------------------------------------------------ REQ-BUILD-005

async function reqBuild005P1(): Promise<void> {
  const NAMES = ['tsc', 'eslint', 'vite', 'nodemon', 'next', 'prettier', 'serve'];
  const el = fc.constantFrom(...NAMES, 'cowsay', '-c', '--call', '-p', '--package', '--watch', '-w', 'dev', 'serve', 'start', 'preview', 'watch', 'build', '--noEmit', 'src/', '--check', '--banner:js=x', '--footer', '--inject=x');
  fc.assert(
    fc.property(fc.subarray(NAMES), fc.array(el, { maxLength: 4 }), (installed, args) => {
      const has = (b: string): boolean => installed.includes(b);
      const bare = ['vite', 'next', 'nuxt', 'astro', 'webpack-dev-server'];
      const expected = args.length > 0 && has(args[0]!)
        && !['nodemon', 'http-server', 'live-server', 'serve'].includes(args[0]!)
        && !(bare.includes(args[0]!) && args.length === 1)
        && !args.some((a) => a === '--watch' || a === '-w')
        && !['dev', 'serve', 'start', 'preview', 'watch'].includes(args[1] as string)
        && !args.slice(1).some((a) => /^--(banner|footer|inject)([:=]|$)/.test(a));
      const d = decideNpxArgs(args, has);
      expect(d.allow).toBe(expected);
      if (d.allow) expect(d.value[0]).toBe('--no-install');
    }),
    { numRuns: 2000 },
  );
}

function reqBuild004A5(): void {
  // The guard's answer: the agent may write under specs/ and not under scripts/.
  const mayWrite = (script: string): boolean => script.startsWith('specs/');
  expect(decideNodeScript(['scripts/build.mjs', '--fast'], false, mayWrite).allow).toBe(true);
  expect(decideNodeScript(['--check', 'dist/x.js'], false, mayWrite).allow).toBe(true);
  const made = decideNodeScript(['--no-warnings', 'specs/debug.mjs'], false, mayWrite);
  expect(made.allow).toBe(false);
  expect(!made.allow && made.reason).toContain('specs/debug.mjs');
  expect(!made.allow && made.reason).toContain('/specship:build');
  // While building the guard lets the agent write source, so its script may run.
  expect(decideNodeScript(['specs/debug.mjs'], true, mayWrite).allow).toBe(true);
}

function reqBuild005A4(): void {
  const has = (b: string): boolean => ['esbuild', 'tsx', 'tsc', 'jest'].includes(b);
  for (const [args, name] of [
    [['esbuild', 'src/index.ts', '--outfile=x.js', "--banner:js=console.log('hi')"], '--banner'],
    [['esbuild', 'src/index.ts', '--footer:js=1'], '--footer'],
    [['esbuild', 'src/index.ts', '--inject=./x.js'], '--inject'],
    [['tsx', '-e', 'process.exit(0)'], '-e'],
    [['tsx', '--eval=1'], '--eval'],
    [['tsx', '--require', './x.js', 'a.ts'], '--require'],
  ] as const) {
    const d = decideNpxArgs([...args], has);
    expect(d.allow, args.join(' ')).toBe(false);
    expect(!d.allow && d.reason).toContain(name);
  }
  // The same short options mean something else to other binaries.
  expect(decideNpxArgs(['tsc', '-p', 'tsconfig.json'], has).allow).toBe(true);
  expect(decideNpxArgs(['jest', '-e'], has).allow).toBe(true);
  expect(decideNpxArgs(['esbuild', 'src/index.ts', '--outfile=dist/x.js', '--format=esm'], has).allow).toBe(true);
  // An argument that is content, not an option: too long, or with a line break.
  expect(decideNpxArgs(['esbuild', 'x'.repeat(NPX_ARG_MAX_CHARS)], has).allow).toBe(true);
  const long = decideNpxArgs(['esbuild', 'x'.repeat(NPX_ARG_MAX_CHARS + 1)], has);
  expect(long.allow).toBe(false);
  expect(!long.allow && long.reason).toContain('301 characters');
  expect(decideNpxArgs(['esbuild', '--define:A=1\nB'], has).allow).toBe(false);
}

// ------------------------------------------------------------------ REQ-BUILD-006

const WORDS = ['build', 'test', 'lint', 'dev', 'start', 'serve', 'watch', 'preview', 'format', 'typecheck'];
const SCRIPT_NAME = fc.tuple(fc.constantFrom(...WORDS), fc.option(fc.tuple(fc.constantFrom(':', '-', '.'), fc.stringMatching(/^[a-z]{1,4}$/)), { nil: undefined }))
  .map(([w, rest]) => (rest ? `${w}${rest[0]}${rest[1]}` : w));

async function reqBuild006P1(): Promise<void> {
  fc.assert(
    fc.property(fc.uniqueArray(SCRIPT_NAME, { maxLength: 5 }), SCRIPT_NAME, fc.array(fc.constantFrom('--watch', '-w', '--mode', 'prod', 'src/'), { maxLength: 3 }), fc.boolean(),
      (defined, typed, args, pickDefined) => {
        const script = pickDefined && defined.length ? defined[0]! : typed;
        const scripts = Object.fromEntries(defined.map((d) => [d, 'echo x']));
        const first = script.split(/[:.\-]/)[0]!;
        const expected = defined.includes(script) && !['dev', 'start', 'serve', 'watch', 'preview'].includes(first)
          && !args.some((a) => a === '--watch' || a === '-w');
        expect(decideNpmScript(scripts, script, args).allow).toBe(expected);
      }),
    { numRuns: 2000 },
  );
}

// ------------------------------------------------------------------ REQ-BUILD-009

async function reqBuild009P1(): Promise<void> {
  const BENIGN = ['clean', 'compile', 'test', 'package', 'verify', 'install', '-DskipTests', '-Dtest=UserServiceTest', 'dependency:tree', '-q'];
  const REFUSED = ['deploy', 'site-deploy', 'release:prepare', 'release:perform', 'spring-boot:run', 'jetty:run', 'quarkus:dev', 'tomcat7:run', 'wagon:upload', 'dependency:purge-local-repository', 'build-helper:remove-project-artifact', 'archetype:generate'];
  const item = fc.oneof(
    fc.constantFrom(...BENIGN, ...REFUSED, 'help:evaluate', '-DforceStdout', '-Dinteractive=true', '-DinteractiveMode=true').map((g) => [g]),
    fc.tuple(fc.constantFrom('-f', '--file'), fc.constantFrom('pom.xml', 'sub/pom.xml', '../other/pom.xml', '/elsewhere/pom.xml')).map(([f, p]) => [f, p]),
  );
  fc.assert(
    fc.property(fc.array(item, { minLength: 1, maxLength: 5 }).map((xs) => xs.flat()), (goals) => {
      const pomsInside = goals.every((g, i) => !(g === '-f' || g === '--file') || path.resolve(FOLDER, goals[i + 1]!).startsWith(FOLDER + '/'));
      const expected = !goals.some((g) => REFUSED.includes(g))
        && !goals.some((g) => g === '-Dinteractive=true' || g === '-DinteractiveMode=true')
        && (!goals.includes('help:evaluate') || goals.includes('-DforceStdout'))
        && pomsInside;
      const d = decideMvnGoals(goals, FOLDER);
      expect(d.allow).toBe(expected);
      if (d.allow) expect(d.value.filter((g) => g === '-B' || g === '--batch-mode')).toHaveLength(1);
    }),
    { numRuns: 2000 },
  );
}

// ------------------------------------------------------------------ REQ-BUILD-010

async function reqBuild010P1(): Promise<void> {
  fc.assert(
    fc.property(fc.oneof(fc.constant(undefined), fc.constant('20'), fc.constant(NaN), fc.double({ min: -10, max: 1000, noNaN: true }), fc.integer({ min: -10, max: 1000 })), (limit) => {
      const expected = typeof limit === 'number' && limit >= 1 ? Math.min(100, Math.floor(limit)) : 15;
      expect(clampVersionLimit(limit)).toBe(expected);
    }),
    { numRuns: 1000 },
  );
}

async function reqBuild010P2(): Promise<void> {
  const nameChar = fc.constantFrom(...'abz09-._'.split(''), ' ', '/', 'A', '=', ':');
  const spec = fc.tuple(
    fc.option(fc.constantFrom('@scope/', '@my-org/', '@Bad/', '@-x/'), { nil: undefined }),
    fc.array(nameChar, { minLength: 1, maxLength: 10 }).map((a) => a.join('')),
    fc.option(fc.constantFrom('@1.2.3', '@^1.0.0', '@latest', '@>=1 <2', '@$(x)'), { nil: undefined }),
  ).map(([s, n, v]) => `${s ?? ''}${n}${v ?? ''}`);
  fc.assert(
    fc.property(fc.oneof(spec, fc.constantFrom('--registry=http://evil', 'a b', '../x', 'semver', '@tanstack/react-query')), (s) => {
      const expected = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(@[A-Za-z0-9.^~<>=| *-]+)?$/.test(s);
      expect(isNpmPackageSpec(s)).toBe(expected);
    }),
    { numRuns: 2000 },
  );
  for (const bad of ['--registry=http://evil', 'a b', '../x']) expect(isNpmPackageSpec(bad), bad).toBe(false);
}

// ------------------------------------------------------------------ REQ-BUILD-011

async function reqBuild011P1(): Promise<void> {
  const LISTED = ['registry', 'proxy', 'https-proxy', 'noproxy', 'strict-ssl', 'cafile', 'prefix', 'cache', 'fetch-timeout', 'fetch-retries'];
  const CREDS = ['_auth', '_authToken', '//host/:_authToken', '//host/:_password', 'password', 'username', 'email', 'always-auth', 'certfile', 'keyfile'];
  fc.assert(
    fc.property(fc.constantFrom(...LISTED, ...CREDS, '@scope:registry', '@my-org:registry', '@:registry', '@Bad:registry', 'scope:registry'), (key) => {
      const expected = LISTED.includes(key) || /^@[a-z0-9][a-z0-9._-]*:registry$/.test(key);
      expect(decideConfigKey(key).allow).toBe(expected);
    }),
    { numRuns: 500 },
  );
}

async function reqBuild011P2(): Promise<void> {
  const word = fc.stringMatching(/^[A-Za-z0-9]{1,8}$/);
  fc.assert(
    fc.property(fc.constantFrom('http', 'https'), word, word, fc.option(fc.constantFrom('/', '/npm/', ':8080/'), { nil: undefined }), fc.boolean(), (scheme, user, pass, rest, creds) => {
      const host = `proxy${rest ?? ''}`;
      const value = creds ? `${scheme}://${user}:${pass}@${host}` : `${scheme}://${host}`;
      const out = redactConfigValue(value);
      if (creds) {
        expect(out).not.toContain(`${user}:${pass}@`);
        expect(out).not.toContain(`${pass}@`);
        expect(out).toBe(`${scheme}://${host}`);
      } else {
        expect(out).toBe(value);
      }
    }),
    { numRuns: 1000 },
  );
  for (const plain of ['true', 'false', '/etc/ssl/ca.pem', 'https://registry.npmjs.org/']) expect(redactConfigValue(plain)).toBe(plain);
}

// ------------------------------------------------------------------ REQ-BUILD-012

async function reqBuild012P1(): Promise<void> {
  fc.assert(
    fc.property(fc.oneof(fc.constant(undefined), fc.constant('2'), fc.constant(NaN), fc.double({ min: -5, max: 20, noNaN: true }), fc.integer({ min: -5, max: 20 })), (depth) => {
      const expected = typeof depth === 'number' && depth >= 0 ? Math.min(3, Math.floor(depth)) : 0;
      expect(clampDepth(depth)).toBe(expected);
    }),
    { numRuns: 1000 },
  );
}

// ------------------------------------------------------------------ REQ-BUILD-016

const PARTS = ['tsc', 'vite build', 'vite', 'vite dev', 'nodemon x.js', 'npm publish', 'yarn publish', 'eslint .', 'tsc --watch', 'npm start'];
const NAMES = ['build', 'prebuild', 'postbuild', 'a', 'b', 'release', 'ci'];

const refusedPart = (p: string): boolean => ['vite', 'vite dev', 'nodemon x.js', 'npm publish', 'yarn publish', 'tsc --watch', 'npm start'].includes(p);

/** The test's own model of what npm would run. */
function reach(scripts: Record<string, string>, name: string): string[] {
  const seen = new Set<string>();
  const queue = [name];
  while (queue.length) {
    const n = queue.shift()!;
    if (seen.has(n) || scripts[n] === undefined) continue;
    seen.add(n);
    queue.push(`pre${n}`, `post${n}`);
    for (const part of scripts[n]!.split(' && ')) {
      const m = /^npm run (\S+)$/.exec(part);
      if (m) queue.push(m[1]!);
    }
  }
  return [...seen];
}

async function reqBuild016P1(): Promise<void> {
  const part = fc.oneof(fc.constantFrom(...PARTS), fc.constantFrom(...NAMES).map((n) => `npm run ${n}`));
  const command = fc.array(part, { minLength: 1, maxLength: 3 }).map((ps) => ps.join(' && '));
  fc.assert(
    fc.property(fc.dictionary(fc.constantFrom(...NAMES), command, { minKeys: 1, maxKeys: 6 }), fc.nat(), (scripts, pick) => {
      const name = Object.keys(scripts)[pick % Object.keys(scripts).length]!;
      const expected = !reach(scripts, name).some((n) => scripts[n]!.split(' && ').some(refusedPart));
      expect(decideScriptCommands(scripts, name).allow).toBe(expected);
    }),
    { numRuns: 2000 },
  );
}

async function reqBuild016A5(): Promise<void> {
  const d = decideScriptCommands({ a: 'npm run b', b: 'npm run a' }, 'a');
  expect(d.allow).toBe(true);
}

describe('build tool rules (BUILD-DOC)', () => {
  it('REQ-BUILD-001.P1: a path is accepted exactly when it is a root or inside one', reqBuild001P1);
  it('REQ-BUILD-002.P1: the kept output is a suffix within the limit', reqBuild002P1);
  it('REQ-BUILD-002.P2: cmd.exe arguments are accepted exactly when every character is safe', reqBuild002P2);
  it('REQ-BUILD-002.A4: cmd.exe syntax characters are refused', reqBuild002A4);
  it('REQ-BUILD-004.P1: node runs only listed options then a script inside the folder', reqBuild004P1);
  it('REQ-BUILD-004.A2: code on the command line, preloads, inspect, watch and the REPL are refused', reqBuild004A2);
  it('REQ-BUILD-004.A5: a script where the agent may write is not run outside a build', reqBuild004A5);
  it('REQ-BUILD-005.P1: npx runs only an installed binary, never a server or watcher', reqBuild005P1);
  it('REQ-BUILD-005.A4: options and arguments that carry code are refused', reqBuild005A4);
  it('REQ-BUILD-006.P1: npm_run runs only a defined script that is not a server or watcher', reqBuild006P1);
  it('REQ-BUILD-009.P1: Maven refuses publishing, servers, purges, prompts and outside POMs', reqBuild009P1);
  it('REQ-BUILD-010.P1: the version limit is clamped to 1..100, default 15', reqBuild010P1);
  it('REQ-BUILD-010.P2: only valid package specs are accepted', reqBuild010P2);
  it('REQ-BUILD-011.P1: only listed npm settings are readable', reqBuild011P1);
  it('REQ-BUILD-011.P2: credentials are removed from URL values', reqBuild011P2);
  it('REQ-BUILD-012.P1: the ls depth is clamped to 0..3, default 0', reqBuild012P1);
  it('REQ-BUILD-016.P1: a script is refused when anything it reaches serves, watches or publishes', reqBuild016P1);
  it('REQ-BUILD-016.A5: scripts calling each other in a loop are judged without hanging', reqBuild016A5);
});

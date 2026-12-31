/**
 * SHELL-DOC — Gemini uses SpecShip's tools, not the shell, for git, builds and
 * services: the redirect table and the policy rules it renders
 * (REQ-SHELL-001..003), the new tools (REQ-SHELL-004..011) and their trust
 * (REQ-SHELL-012). Git and npm run for real; Gradle runs a fake wrapper.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as net from 'net';
import { execFileSync } from 'child_process';
import { ToolHandler, tools } from '../src/mcp/tools';
import { SHELL_REDIRECTS, PUSH_DENY_MESSAGE, geminiRuleMatches, redirectFor } from '../src/mcp/shell-redirects';
import { SERVER_INSTRUCTIONS, LITE_SERVER_INSTRUCTIONS } from '../src/mcp/server-instructions';
import { renderGeminiPolicyToml, renderGeminiAdminPolicyToml } from '../src/installer/targets/gemini';
import { decideRawArgs } from '../src/git/policy';
import { ReadOnlySpecShipTools } from '../src/mcp/readonly-tools';
import { toolGroup } from '../src/telemetry/session-capture';
import { writeRecords } from '../src/services/manager';

const T = 120_000;
const POSIX = process.platform !== 'win32';
const NEW_TOOLS = [
  'specship_god_git_branch', 'specship_god_git_sync', 'specship_god_git_stash', 'specship_god_git_unstage',
  'specship_god_gradle_run', 'specship_god_npm_install', 'specship_god_toolchain', 'specship_god_port_info',
];

let base: string;
let project: string;
let origCwd: string;
const origEnv = { ...process.env };

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const write = (file: string, body = 'x\n'): void => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, body); };

function mkRepo(dir: string, branch = 'feature/x'): string {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', branch);
  git(dir, 'config', 'user.email', 't@example.com');
  git(dir, 'config', 'user.name', 'T');
  git(dir, 'config', 'commit.gpgsign', 'false');
  write(path.join(dir, 'README.md'), '# r\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'chore: init');
  return fs.realpathSync(dir);
}

beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ss-shell-')));
  project = path.join(base, 'proj');
  fs.mkdirSync(project);
  origCwd = process.cwd();
  process.chdir(project);
});

afterEach(() => {
  process.chdir(origCwd);
  process.env = { ...origEnv };
  fs.rmSync(base, { recursive: true, force: true });
});

async function call(name: string, args: Record<string, unknown> = {}): Promise<{ text: string; isError: boolean; json: () => any }> {
  const res = await new ToolHandler(null).execute(name, args);
  const text = res.content.map((c) => c.text).join('\n');
  return { text, isError: res.isError === true, json: () => JSON.parse(res.content[0]!.text) };
}

// ------------------------------------------------------------------ Gemini's matcher, as a model

/** The tool a command is redirected to, or null. */
const redirectOf = (command: string): string | null => redirectFor(command)?.tool ?? null;
/** Gemini refuses a pattern with a quantified group inside a quantified group (its ReDoS check). */
const NESTED = new RegExp(String.raw`\([^)]*[*+?{][^\n\r\u2028\u2029]*\)[*+?{]`);

// ------------------------------------------------------------------ REQ-SHELL-001

async function reqShell001A1(): Promise<void> {
  const served = new Set(tools.map((t) => t.name));
  for (const r of SHELL_REDIRECTS) {
    expect(served.has(r.tool), `${r.id} → ${r.tool}`).toBe(true);
    expect((r.prefixes?.length ?? 0) + (r.regexes?.length ?? 0), r.id).toBeGreaterThan(0);
    expect(r.hint, r.id).toContain(r.tool);
    for (const re of r.regexes ?? []) {
      expect(() => new RegExp(re), re).not.toThrow();
      expect(NESTED.test(re), `nested quantifier in ${re}`).toBe(false);
      expect(re.length).toBeLessThan(2048);
    }
  }
  expect(new Set(SHELL_REDIRECTS.map((r) => r.id)).size).toBe(SHELL_REDIRECTS.length);
}

async function reqShell001A2(): Promise<void> {
  const covered: Array<[string, string]> = [
    ['git log --oneline -5', 'specship_god_git_log'],
    ['git status', 'specship_god_git_status'],
    ['git checkout -b feature/x', 'specship_god_git_branch'],
    ['git pull', 'specship_god_git_sync'],
    ['git stash', 'specship_god_git_stash'],
    ['git restore --staged src/a.ts', 'specship_god_git_unstage'],
    ['git remote -v', 'specship_god_git_raw'],
    ['mvn clean install', 'specship_god_mvn_run'],
    ['./mvnw test', 'specship_god_mvn_test'], // REQ-BUILD-017.A6
    ['.\\mvnw.cmd -pl staticdata test', 'specship_god_mvn_test'],
    ['mvn test-compile', 'specship_god_mvn_run'],
    ['mvn package -DskipTests', 'specship_god_mvn_run'],
    ['./gradlew test', 'specship_god_gradle_test'], // REQ-BUILD-018.A4
    ['./gradlew build', 'specship_god_gradle_run'],
    ['npm ci', 'specship_god_npm_install'],
    ['npm install', 'specship_god_npm_install'],
    ['npm i --legacy-peer-deps', 'specship_god_npm_install'],
    ['npm run build', 'specship_god_npm_run'],
    ['npm test', 'specship_god_npm_test'],
    ['java -version', 'specship_god_toolchain'],
    ['node -v', 'specship_god_toolchain'],
    ['where java', 'specship_god_toolchain'],
    ['echo %JAVA_HOME%', 'specship_god_toolchain'],
    ['netstat -ano', 'specship_god_port_info'],
    ['curl http://localhost:8080/health', 'specship_god_http_request'],
    ['curl -s http://127.0.0.1:3000/api', 'specship_god_http_request'],
    ['docker ps -a', 'specship_god_docker_status'],
  ];
  for (const [cmd, tool] of covered) expect(redirectOf(cmd), cmd).toBe(tool);
  for (const cmd of [
    'npm install lodash', 'npm i -D typescript', 'git checkout -- src/a.ts', 'git checkout main -- x', 'git restore src/a.ts',
    'git stash drop', 'git stash clear', 'git reset --hard', 'git branch -D x', 'git tag v9', 'git remote add o u',
    'curl https://example.com', 'lsx -la', 'mvnx', 'gitstatus', 'git\\status', 'nodemon app.js', 'npm installx',
  ]) expect(redirectOf(cmd), cmd).toBeNull();
}

// ------------------------------------------------------------------ REQ-SHELL-002

function parseRules(toml: string): Array<Record<string, string>> {
  return toml.split('[[rule]]').slice(1).map((block) => {
    const out: Record<string, string> = {};
    for (const line of block.split('\n')) {
      const m = /^(\w+) = (.*)$/.exec(line.trim());
      if (m) out[m[1]!] = m[2]!;
    }
    return out;
  });
}

async function reqShell002A1(): Promise<void> {
  for (const toml of [renderGeminiPolicyToml(), renderGeminiAdminPolicyToml()]) {
    const shell = parseRules(toml).filter((r) => r.toolName === '"run_shell_command"' && r.denyMessage !== undefined);
    for (const r of shell) {
      expect(r.decision).toBe('"deny"');
      expect(Boolean(r.commandPrefix) !== Boolean(r.commandRegex)).toBe(true);
      const p = Number(r.priority);
      expect(p >= 0 && p <= 999, String(p)).toBe(true);
      expect(r.deny_message).toBe(r.denyMessage);
    }
    for (const entry of SHELL_REDIRECTS) {
      const mine = shell.filter((r) => JSON.parse(r.denyMessage!).includes(entry.hint));
      expect(mine.length, entry.id).toBe((entry.prefixes?.length ? 1 : 0) + (entry.regexes?.length ?? 0));
      for (const r of mine) {
        expect(JSON.parse(r.denyMessage!)).toContain(entry.tool);
        if (r.commandRegex) {
          // A literal string in TOML ('…') or a basic one ("…").
          const re = r.commandRegex.startsWith("'") ? r.commandRegex.slice(1, -1) : JSON.parse(r.commandRegex);
          expect(entry.regexes).toContain(re);
        } else {
          expect(JSON.parse(r.commandPrefix!)).toEqual(entry.prefixes);
        }
      }
    }
  }
}

async function reqShell002A2(): Promise<void> {
  for (const toml of [renderGeminiPolicyToml(), renderGeminiAdminPolicyToml()]) {
    const push = parseRules(toml).find((r) => r.commandPrefix === '"git push"' && r.denyMessage !== undefined);
    expect(push, 'git push rule').toBeDefined();
    expect(push!.decision).toBe('"deny"');
    expect(JSON.parse(push!.denyMessage!)).toBe(PUSH_DENY_MESSAGE);
    expect(PUSH_DENY_MESSAGE).toMatch(/developer/);
    expect(PUSH_DENY_MESSAGE).toMatch(/ship stage/);
  }
}

// ------------------------------------------------------------------ REQ-SHELL-003

async function reqShell003A1(): Promise<void> {
  for (const text of [SERVER_INSTRUCTIONS, LITE_SERVER_INSTRUCTIONS]) {
    expect(text).toContain('## Shell commands — use the SpecShip tool instead');
    for (const t of ['specship_god_mvn_run', 'specship_god_git_status', 'specship_god_toolchain', 'specship_god_service_start']) expect(text).toContain(t);
    expect(text).toMatch(/never retry the same command/);
  }
}

// ------------------------------------------------------------------ REQ-SHELL-004

const branchNow = (repo: string): string => git(repo, 'symbolic-ref', '--short', 'HEAD').trim();

async function reqShell004A1(): Promise<void> {
  const repo = mkRepo(project);
  const c = await call('specship_god_git_branch', { action: 'create', name: 'feature/y' });
  expect(c.isError, c.text).toBe(false);
  expect(branchNow(repo)).toBe('feature/y');
  const list = (await call('specship_god_git_branch', { action: 'list' })).json();
  expect(list.current).toBe('feature/y');
  expect(list.branches.find((b: any) => b.name === 'feature/y').current).toBe(true);
  for (const name of ['main', 'bad..name', 'feature/x', '-x', 'a b']) {
    const r = await call('specship_god_git_branch', { action: 'create', name });
    expect(r.isError, name).toBe(true);
    expect(r.text, name).toMatch(/Refused/);
  }
  expect(branchNow(repo)).toBe('feature/y');
}

async function reqShell004A2(): Promise<void> {
  const remote = mkRepo(path.join(base, 'remote'), 'main');
  git(remote, 'branch', 'only-remote');
  git(base, 'clone', '-q', remote, project);
  const repo = fs.realpathSync(project);
  git(repo, 'config', 'user.email', 't@example.com');
  git(repo, 'config', 'user.name', 'T');
  git(repo, 'branch', 'local-one');
  let r = await call('specship_god_git_branch', { action: 'switch', name: 'local-one' });
  expect(r.isError, r.text).toBe(false);
  expect(branchNow(repo)).toBe('local-one');
  r = await call('specship_god_git_branch', { action: 'switch', name: 'only-remote' });
  expect(r.isError, r.text).toBe(false);
  expect(branchNow(repo)).toBe('only-remote');
  expect(git(repo, 'rev-parse', '--abbrev-ref', 'only-remote@{u}').trim()).toBe('origin/only-remote');
}

async function reqShell004A3(): Promise<void> {
  const repo = mkRepo(project);
  git(repo, 'switch', '-q', '-c', 'other');
  write(path.join(repo, 'README.md'), 'other\n');
  git(repo, 'commit', '-q', '-am', 'chore: other');
  git(repo, 'switch', '-q', 'feature/x');
  write(path.join(repo, 'README.md'), 'my edit\n');
  const r = await call('specship_god_git_branch', { action: 'switch', name: 'other' });
  expect(r.isError).toBe(true);
  expect(r.text).toMatch(/overwritten/);
  expect(r.text).toMatch(/specship_god_git_stash/);
  expect(branchNow(repo)).toBe('feature/x');
  expect(fs.readFileSync(path.join(repo, 'README.md'), 'utf8')).toBe('my edit\n');
}

// ------------------------------------------------------------------ REQ-SHELL-005

/** A bare remote, a clone at `dir`, and a second clone that pushes one commit. */
function remoteWithNewCommit(dir: string): { repo: string; other: string } {
  const seed = mkRepo(path.join(base, `seed-${path.basename(dir)}`), 'main');
  const bare = path.join(base, `bare-${path.basename(dir)}.git`);
  git(base, 'clone', '-q', '--bare', seed, bare);
  git(base, 'clone', '-q', bare, dir);
  const other = path.join(base, `other-${path.basename(dir)}`);
  git(base, 'clone', '-q', bare, other);
  for (const d of [dir, other]) { git(d, 'config', 'user.email', 't@example.com'); git(d, 'config', 'user.name', 'T'); }
  write(path.join(other, 'new.txt'), 'n\n');
  git(other, 'add', '-A');
  git(other, 'commit', '-q', '-m', 'feat: new');
  git(other, 'push', '-q', 'origin', 'main');
  return { repo: fs.realpathSync(dir), other };
}

async function reqShell005A1(): Promise<void> {
  const { repo, other } = remoteWithNewCommit(project);
  const head = git(other, 'rev-parse', 'HEAD').trim();
  let r = await call('specship_god_git_sync', { action: 'fetch' });
  expect(r.isError, r.text).toBe(false);
  expect(git(repo, 'rev-parse', 'origin/main').trim()).toBe(head);
  expect(fs.existsSync(path.join(repo, 'new.txt'))).toBe(false);
  r = await call('specship_god_git_sync', { action: 'pull' });
  expect(r.isError, r.text).toBe(false);
  expect(r.json().updated).toBe(true);
  expect(git(repo, 'rev-parse', 'HEAD').trim()).toBe(head);
}

async function reqShell005A2(): Promise<void> {
  const { repo } = remoteWithNewCommit(project);
  write(path.join(repo, 'mine.txt'), 'm\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'feat: mine');
  const before = git(repo, 'rev-parse', 'HEAD').trim();
  const r = await call('specship_god_git_sync', { action: 'pull' });
  expect(r.isError).toBe(true);
  expect(r.text).toMatch(/diverged/);
  expect(git(repo, 'rev-parse', 'HEAD').trim()).toBe(before);
  expect(git(repo, 'status', '--porcelain').trim()).toBe('');
}

async function reqShell005A3(): Promise<void> {
  remoteWithNewCommit(path.join(project, 'app-service'));
  remoteWithNewCommit(path.join(project, 'gateway-service'));
  const r = await call('specship_god_git_sync', { action: 'pull', allRepos: true });
  expect(r.isError, r.text).toBe(false);
  const out = r.json();
  expect(out.repositories).toHaveLength(2);
  expect(out.repositories.every((e: any) => e.ok && e.updated)).toBe(true);
}

// ------------------------------------------------------------------ REQ-SHELL-006

async function reqShell006A1(): Promise<void> {
  const repo = mkRepo(project);
  write(path.join(repo, 'README.md'), 'changed\n');
  let r = await call('specship_god_git_stash', { action: 'push', message: 'wip login' });
  expect(r.isError, r.text).toBe(false);
  expect(git(repo, 'status', '--porcelain').trim()).toBe('');
  const list = (await call('specship_god_git_stash', { action: 'list' })).json();
  expect(list.stashes).toHaveLength(1);
  expect(list.stashes[0].subject).toMatch(/wip login/);
  r = await call('specship_god_git_stash', { action: 'pop' });
  expect(r.isError, r.text).toBe(false);
  expect(fs.readFileSync(path.join(repo, 'README.md'), 'utf8')).toBe('changed\n');
  expect((await call('specship_god_git_stash', { action: 'list' })).json().stashes).toEqual([]);
  const drop = await call('specship_god_git_stash', { action: 'drop' });
  expect(drop.isError).toBe(true);
  expect(drop.text).toMatch(/Refused/);
}

// ------------------------------------------------------------------ REQ-SHELL-007

const staged = (repo: string): string[] => git(repo, 'diff', '--cached', '--name-only').split('\n').filter(Boolean).sort();

async function reqShell007A1(): Promise<void> {
  const repo = mkRepo(project);
  write(path.join(repo, 'a.txt'), 'a\n');
  write(path.join(repo, 'b.txt'), 'b\n');
  git(repo, 'add', 'a.txt', 'b.txt');
  let r = await call('specship_god_git_unstage', { files: ['a.txt'] });
  expect(r.isError, r.text).toBe(false);
  expect(staged(repo)).toEqual(['b.txt']);
  expect(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('a\n');
  expect(fs.readFileSync(path.join(repo, 'b.txt'), 'utf8')).toBe('b\n');

  const empty = path.join(project, 'fresh');
  fs.mkdirSync(empty);
  git(empty, 'init', '-q', '-b', 'main');
  write(path.join(empty, 'c.txt'), 'c\n');
  write(path.join(empty, 'd.txt'), 'd\n');
  git(empty, 'add', '-A');
  r = await call('specship_god_git_unstage', { files: ['c.txt'], repoPath: 'fresh' });
  expect(r.isError, r.text).toBe(false);
  expect(staged(empty)).toEqual(['d.txt']);
  expect(fs.existsSync(path.join(empty, 'c.txt'))).toBe(true);

  r = await call('specship_god_git_unstage', { files: ['../x'] });
  expect(r.isError).toBe(true);
  expect(r.text).toMatch(/Refused/);
  expect(staged(repo)).toEqual(['b.txt']);
}

// ------------------------------------------------------------------ REQ-SHELL-008

async function reqShell008A1(): Promise<void> {
  const repo = mkRepo(project);
  write(path.join(repo, 'src.ts'), '// TODO: x\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'feat: todo');
  for (const args of [['grep', '-n', 'TODO'], ['reflog', '-5'], ['remote', '-v'], ['tag', '-l'], ['worktree', 'list']]) {
    const r = await call('specship_god_git_raw', { args });
    expect(r.isError, `${args.join(' ')}: ${r.text}`).toBe(false);
  }
  expect((await call('specship_god_git_raw', { args: ['grep', '-n', 'TODO'] })).text).toContain('src.ts:1');
  for (const args of [['grep', '-O', 'x'], ['reflog', 'expire', '--all'], ['remote', 'add', 'x', 'y'], ['tag', 'v9'], ['worktree', 'add', 'x']]) {
    expect(decideRawArgs(args).allow, args.join(' ')).toBe(false);
    const r = await call('specship_god_git_raw', { args });
    expect(r.isError, args.join(' ')).toBe(true);
  }
  expect(git(repo, 'tag').trim()).toBe('');
  expect(git(repo, 'remote').trim()).toBe('');
}

// ------------------------------------------------------------------ REQ-SHELL-009

function fakeGradle(dir: string): void {
  write(path.join(dir, 'build.gradle'), "plugins { id 'java' }\n");
  if (POSIX) {
    write(path.join(dir, 'gradlew'), `#!/bin/sh\necho "gradlew $*"\n`);
    fs.chmodSync(path.join(dir, 'gradlew'), 0o755);
  } else {
    write(path.join(dir, 'gradlew.bat'), '@echo gradlew %*\r\n');
  }
}

async function reqShell009A1(): Promise<void> {
  mkRepo(project);
  fakeGradle(project);
  const r = await call('specship_god_gradle_run', { tasks: ['test'] });
  expect(r.isError, r.text).toBe(false);
  expect(r.text).toContain('gradlew test --console=plain');
}

async function reqShell009A2(): Promise<void> {
  mkRepo(project);
  fakeGradle(project);
  for (const tasks of [['bootRun'], [':api:bootRun'], ['publish'], ['publishToMavenLocal'], ['build', '--continuous'], ['build', '-t'], ['build', '--scan']]) {
    const r = await call('specship_god_gradle_run', { tasks });
    expect(r.isError, tasks.join(' ')).toBe(true);
    expect(r.text, tasks.join(' ')).toMatch(/Refused/);
  }
  fs.mkdirSync(path.join(project, 'plain'));
  const r = await call('specship_god_gradle_run', { tasks: ['build'], projectPath: 'plain' });
  expect(r.isError).toBe(true);
  expect(r.text).toMatch(/no Gradle build/);
}

// ------------------------------------------------------------------ REQ-SHELL-010

async function reqShell010A1(): Promise<void> {
  mkRepo(project);
  const lib = path.join(base, 'lib');
  write(path.join(lib, 'package.json'), JSON.stringify({ name: 'locallib', version: '1.0.0' }));
  write(path.join(lib, 'index.js'), 'module.exports = 1;\n');
  write(path.join(project, 'package.json'), JSON.stringify({ name: 'app', version: '1.0.0', dependencies: { locallib: `file:${lib}` } }));
  fs.writeFileSync(path.join(base, 'user.npmrc'), '');
  process.env.npm_config_userconfig = path.join(base, 'user.npmrc');
  process.env.npm_config_cache = path.join(base, 'npm-cache');
  process.env.npm_config_audit = 'false';
  process.env.npm_config_fund = 'false';
  execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '--package-lock-only', '--no-audit', '--no-fund'], { cwd: project, stdio: 'ignore', shell: process.platform === 'win32' });
  expect(fs.existsSync(path.join(project, 'package-lock.json'))).toBe(true);
  const r = await call('specship_god_npm_install', {});
  expect(r.isError, r.text).toBe(false);
  expect(fs.existsSync(path.join(project, 'node_modules', 'locallib', 'package.json'))).toBe(true);
}

async function reqShell010A2(): Promise<void> {
  mkRepo(project);
  write(path.join(project, 'package.json'), JSON.stringify({ name: 'app', version: '1.0.0' }));
  for (const args of [['lodash'], ['--global'], ['-g'], ['--save', 'x']]) {
    const r = await call('specship_god_npm_install', { mode: 'install', args });
    expect(r.isError, args.join(' ')).toBe(true);
    expect(r.text, args.join(' ')).toMatch(/Refused/);
  }
  const ci = await call('specship_god_npm_install', { mode: 'ci' });
  expect(ci.isError).toBe(true);
  expect(ci.text).toMatch(/lock/);
  expect(fs.existsSync(path.join(project, 'node_modules'))).toBe(false);
}

// ------------------------------------------------------------------ REQ-SHELL-011

async function reqShell011A1(): Promise<void> {
  mkRepo(project);
  process.env.PATH = [path.dirname(process.execPath), ...(origEnv.PATH ?? '').split(path.delimiter)].join(path.delimiter);
  const all = (await call('specship_god_toolchain', {})).json();
  const node = all.tools.find((t: any) => t.tool === 'node');
  expect(node.found).toBe(true);
  expect(node.version).toBe(process.version);
  expect(all.path.length).toBeGreaterThan(0);
  expect(Object.keys(all.env)).toEqual(['JAVA_HOME', 'MAVEN_HOME', 'M2_HOME', 'GRADLE_HOME']);

  process.env.PATH = path.join(base, 'empty-bin');
  const none = (await call('specship_god_toolchain', { tools: ['dotnet'] })).json();
  expect(none.tools).toEqual([{ tool: 'dotnet', found: false }]);

  process.env.PATH = [path.dirname(process.execPath)].join(path.delimiter);
  const only = (await call('specship_god_toolchain', { tools: ['node'] })).json();
  expect(only.tools.map((t: any) => t.tool)).toEqual(['node']);

  const bad = await call('specship_god_toolchain', { tools: ['cobol'] });
  expect(bad.isError).toBe(true);
}

async function freePort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const port = (s.address() as net.AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

async function reqShell011A2(): Promise<void> {
  mkRepo(project);
  const free = await freePort();
  expect((await call('specship_god_port_info', { port: free })).json()).toEqual({ port: free, inUse: false });

  const server = net.createServer();
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as net.AddressInfo).port;
  try {
    let info = (await call('specship_god_port_info', { port })).json();
    expect(info.inUse).toBe(true);
    if (info.pid !== null) expect(info.pid).toBe(process.pid); // null where the system cannot report owners
    expect(info.startedBySpecShip).toBeNull();

    writeRecords(project, [{
      id: 'api', pid: process.pid, port, commandLine: '', command: ['node'], folder: project,
      logFile: path.join(project, 'api.log'), startedAt: new Date().toISOString(), health: '/', kind: 'node',
    }]);
    info = (await call('specship_god_port_info', { port })).json();
    expect(info.startedBySpecShip.id).toBe('api');
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
  const bad = await call('specship_god_port_info', { port: 70000 });
  expect(bad.isError).toBe(true);
}

// ------------------------------------------------------------------ REQ-SHELL-012

async function reqShell012A1(): Promise<void> {
  const allowed = (toml: string) => parseRules(toml)
    .filter((r) => r.mcpName === '"specship"' && r.decision === '"allow"')
    .flatMap((r) => JSON.parse(r.toolName!) as string[]);
  for (const toml of [renderGeminiPolicyToml(), renderGeminiAdminPolicyToml()]) {
    for (const t of NEW_TOOLS) expect(allowed(toml), t).toContain(t);
  }
  const served = new Set(tools.map((t) => t.name));
  for (const t of NEW_TOOLS) expect(served.has(t), t).toBe(true);
  for (const t of ['specship_god_toolchain', 'specship_god_port_info']) expect(ReadOnlySpecShipTools).toContain(t);
  for (const t of NEW_TOOLS.slice(0, 6)) expect(ReadOnlySpecShipTools).not.toContain(t);
}

// ------------------------------------------------------------------ REQ-SHELL-014

const OLD = 'yo' + 'lo'; // the old prefix, spelled so this file holds no old name

function reqShell014A1(): void {
  const names = tools.map((t) => t.name);
  expect(names.filter((n) => n.includes(OLD))).toEqual([]);
  expect(names.filter((n) => n.startsWith('specship_god_')).length).toBeGreaterThanOrEqual(36);
  for (const text of [renderGeminiPolicyToml(), renderGeminiAdminPolicyToml(), SERVER_INSTRUCTIONS, LITE_SERVER_INSTRUCTIONS]) {
    expect(text.toLowerCase()).not.toContain(OLD);
  }
}

async function reqShell014A2(): Promise<void> {
  for (const rest of ['git_status', 'nothing']) {
    const res = await new ToolHandler(null).execute(`specship_${OLD}_${rest}`, {});
    expect(res.isError).toBe(true);
    const text = res.content.map((c) => c.text ?? '').join('\n');
    expect(text).toContain(`specship_god_${rest}`);
    expect(text).toContain('renamed');
  }
}

function reqShell014A3(): void {
  expect(toolGroup('mcp_specship_specship_god_git_status')).toBe('specship_action');
  expect(toolGroup('mcp_specship_specship_explore')).toBe('specship_lookup');
}

// ------------------------------------------------------------------ REQ-SHELL-013

async function reqShell013A1(): Promise<void> {
  write(path.join(project, 'src', 'a.ts'), 'export function a() { return 1; }\n');
  const { default: SpecShip } = await import('../src');
  const cg = await SpecShip.init(project);
  try {
    await cg.indexAll();
    // The declared-command tool is listed only when commands are declared (REQ-CMD-006).
    const god = tools.map((t) => t.name).filter((n) => n.startsWith('specship_god_') && n !== 'specship_god_cmd_run');
    expect(god.length).toBeGreaterThanOrEqual(36);
    for (const model of [undefined, 'claude-haiku-4-5']) {
      if (model) process.env.SPECSHIP_MODEL = model; else delete process.env.SPECSHIP_MODEL;
      const listed = new ToolHandler(cg).getTools().map((t) => t.name);
      for (const t of god) expect(listed, `${t} (${model ?? 'default'})`).toContain(t);
      for (const t of ['specship_callers', 'specship_impact']) expect(listed).not.toContain(t);
    }
  } finally {
    cg.close();
  }
}

describe('SHELL-DOC — redirects, policies and instructions (REQ-SHELL-001..003, 012)', () => {
  it('REQ-SHELL-001.A1: every redirect names a served tool and a valid pattern', reqShell001A1);
  it('REQ-SHELL-001.A2: covered commands match and uncovered ones never do', reqShell001A2);
  it('REQ-SHELL-002.A1: both policies deny each covered command with a message naming the tool', reqShell002A1);
  it('REQ-SHELL-002.A2: both policies deny git push with the G9 message', reqShell002A2);
  it('REQ-SHELL-003.A1: both instruction variants carry the shell section', reqShell003A1);
  it('REQ-SHELL-012.A1: both policies allow the eight new tools', reqShell012A1);
  it('REQ-SHELL-013.A1: small projects and small models still list every god tool', reqShell013A1, T);
  it('REQ-SHELL-014.A1: no served tool, policy or instruction text keeps the old prefix', reqShell014A1);
  it('REQ-SHELL-014.A2: a call to an old name is answered with the new name', reqShell014A2);
  it('REQ-SHELL-014.A3: the god tools are grouped as actions in telemetry', reqShell014A3);
});

describe('SHELL-DOC — the new git tools (REQ-SHELL-004..008)', () => {
  it('REQ-SHELL-004.A1: create, list, and refused names', reqShell004A1, T);
  it('REQ-SHELL-004.A2: switch to a local branch and to a remote-only one', reqShell004A2, T);
  it('REQ-SHELL-004.A3: a switch that would overwrite changes is refused', reqShell004A3, T);
  it('REQ-SHELL-005.A1: fetch, then pull by fast-forward', reqShell005A1, T);
  it('REQ-SHELL-005.A2: a diverged pull changes nothing', reqShell005A2, T);
  it('REQ-SHELL-005.A3: pull across every repository of the project', reqShell005A3, T);
  it('REQ-SHELL-006.A1: stash push, list and pop; never drop', reqShell006A1, T);
  it('REQ-SHELL-007.A1: unstage keeps the working tree, also with no commits', reqShell007A1, T);
  it('REQ-SHELL-008.A1: read-only grep, reflog, remote, tag and worktree', reqShell008A1, T);
});

describe('SHELL-DOC — builds and the machine (REQ-SHELL-009..011)', () => {
  it('REQ-SHELL-009.A1: gradle_run runs the wrapper with plain output', reqShell009A1, T);
  it('REQ-SHELL-009.A2: servers, publishing, continuous builds and scans are refused', reqShell009A2, T);
  it('REQ-SHELL-010.A1: npm_install runs npm ci from the lockfile', reqShell010A1, T);
  it('REQ-SHELL-010.A2: package names and other flags are refused', reqShell010A2, T);
  it('REQ-SHELL-011.A1: toolchain reports found, missing and narrowed tools', reqShell011A1, T);
  it('REQ-SHELL-011.A2: port_info reports free, in-use and SpecShip-started ports', reqShell011A2, T);
});

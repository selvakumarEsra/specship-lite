/**
 * `specship stack test` (REQ-STACK-005) — run the detected stack's test lane,
 * leave its report in the run's artifacts directory, and say what happened in
 * the `VERIFY_RESULT` vocabulary the workflow's verify routing reads:
 *
 *   ran-and-passed | ran-and-failed | skipped | env-failed | build-failed
 *
 * A missing tool or a failed dependency install is `env-failed`, and a compile
 * break is `build-failed`: neither is ever reported as a test result
 * (REQ-STACK-005.A2). A project with no runner is `skipped`, never a pass.
 */
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { detectStack } from './registry';
import { nodeTestRunner, type StackRunner } from './runners';

export type VerifyResult = 'ran-and-passed' | 'ran-and-failed' | 'skipped' | 'env-failed' | 'build-failed';

export interface ExecResult {
  /** Exit code; null when the process could not start. */
  code: number | null;
  stdout: string;
  stderr: string;
  /** The binary was not found on PATH. */
  notFound: boolean;
}

export type Exec = (argv: string[], cwd: string) => ExecResult;

/** Default executor: no shell on POSIX; Windows needs one for `.cmd` shims. */
export const defaultExec: Exec = (argv, cwd) => {
  const r = spawnSync(argv[0]!, argv.slice(1), {
    cwd,
    encoding: 'utf-8',
    maxBuffer: 256 * 1024 * 1024,
    shell: process.platform === 'win32',
    windowsHide: true,
    env: process.env,
  });
  const notFound = (r.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';
  return { code: r.error ? null : r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', notFound };
};

export interface StackTestOptions {
  projectRoot: string;
  /** Where the report goes; defaults to `<root>/.specship/reports`. */
  artifactsDir?: string;
  exec?: Exec;
  /** Echo tool output (default true for the CLI, false in tests). */
  onOutput?: (text: string) => void;
}

export interface StackTestResult {
  result: VerifyResult;
  stack: StackRunner['id'] | 'none';
  /** Absolute path of the report (file or directory), when one was written. */
  reportPath?: string;
  /** Why, for anything but a clean pass. */
  reason?: string;
  /** A runner ran but its report held no test case (REQ-STACK-005.A4); the CLI exits non-zero. */
  noTests?: boolean;
}

/**
 * How many test cases a report holds, or null when it cannot be read (then the
 * exit code alone decides, as before). REQ-STACK-005.A4.
 */
export function countReportedTests(reportPath: string, format: StackRunner['report']['format']): number | null {
  try {
    const st = fs.statSync(reportPath);
    if (format === 'junit-xml') {
      const files = st.isDirectory()
        ? fs.readdirSync(reportPath).filter((f) => /\.xml$/i.test(f)).map((f) => path.join(reportPath, f))
        : [reportPath];
      let n = 0;
      for (const f of files) {
        const xml = fs.readFileSync(f, 'utf8');
        // A suite-level error with no test case is a failure, not "no tests".
        if (/<error\b/.test(xml) || /\b(errors|failures)="[1-9]/.test(xml)) return null;
        n += xml.match(/<testcase\b/g)?.length ?? 0;
      }
      return n;
    }
    const raw = fs.readFileSync(reportPath, 'utf8');
    if (format === 'go-test-json') {
      const tests = new Set<string>();
      for (const line of raw.split('\n')) {
        try {
          const e = JSON.parse(line) as { Test?: unknown; Package?: unknown; Action?: unknown };
          if (typeof e.Test === 'string') tests.add(`${String(e.Package)}/${e.Test}`);
          // A package that fails with no test (TestMain or init panicked) is a failure.
          else if (e.Action === 'fail') return null;
        } catch {
          /* not a JSON line */
        }
      }
      return tests.size;
    }
    // A test file that fails to import counts no test but one failed suite —
    // that is a real failure (the usual fail-first case), so suites count too.
    const j = JSON.parse(raw) as { numTotalTests?: unknown; numTotalTestSuites?: unknown; numRuntimeErrorTestSuites?: unknown };
    if (typeof j.numRuntimeErrorTestSuites === 'number' && j.numRuntimeErrorTestSuites > 0) return null;
    const n = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    const tests = n(j.numTotalTests);
    const suites = n(j.numTotalTestSuites);
    if (tests === null && suites === null) return null;
    return Math.max(tests ?? 0, suites ?? 0);
  } catch {
    return null;
  }
}

function firstAvailable(candidates: string[][], cwd: string, exec: Exec): string[] | null {
  for (const argv of candidates) {
    const r = exec(argv, cwd);
    if (!r.notFound && r.code !== null) return argv.slice(0, argv.length - 1);
  }
  return null;
}

export function runStackTests(options: StackTestOptions): StackTestResult {
  const root = path.resolve(options.projectRoot);
  const exec = options.exec ?? defaultExec;
  const out = options.onOutput ?? (() => undefined);
  const artifacts = path.resolve(options.artifactsDir ?? path.join(root, '.specship', 'reports'));
  const { runner } = detectStack(root);
  if (!runner) {
    return { result: 'skipped', stack: 'none', reason: 'no recognised test stack (maven, go, python, node); tests did NOT run' };
  }
  fs.mkdirSync(artifacts, { recursive: true });
  const reportPath = path.join(artifacts, runner.report.name);
  fs.rmSync(reportPath, { recursive: true, force: true });

  const run = (argv: string[]): ExecResult => {
    const r = exec(argv, root);
    if (r.stderr) out(r.stderr);
    return r;
  };
  const envFailed = (reason: string): StackTestResult => ({ result: 'env-failed', stack: runner.id, reason });
  const buildFailed = (reason: string): StackTestResult => ({ result: 'build-failed', stack: runner.id, reason });

  let testArgv: string[];
  switch (runner.id) {
    case 'maven': {
      const mvn = fs.existsSync(path.join(root, process.platform === 'win32' ? 'mvnw.cmd' : 'mvnw'))
        ? [path.join(root, process.platform === 'win32' ? 'mvnw.cmd' : 'mvnw')]
        : firstAvailable([['mvn', '--version']], root, exec);
      if (!mvn) return envFailed('Maven (mvn) is not installed');
      // `mvn --version` runs without Maven's core container, so a broken
      // install (missing core jar) still prints a version. `validate` binds no
      // plugins: if it fails, Maven itself or the POM is broken — an
      // environment fault, never a compile or test failure.
      const validate = run([...mvn, '-B', '-q', 'validate']);
      if (validate.code !== 0) {
        out(validate.stdout);
        return envFailed('Maven could not start or the POM is invalid (mvn validate failed)');
      }
      const compile = run([...mvn, '-B', '-q', 'test-compile']);
      if (compile.code !== 0) {
        out(compile.stdout);
        return buildFailed('mvn test-compile failed');
      }
      testArgv = [...mvn, '-B', 'test'];
      break;
    }
    case 'go': {
      if (!firstAvailable([['go', 'version']], root, exec)) return envFailed('Go is not installed');
      // Compile every package's tests without running any.
      const compile = run(['go', 'test', '-count=1', '-run', '^$', './...']);
      if (compile.code !== 0) {
        out(compile.stdout);
        return buildFailed('go test compilation failed');
      }
      testArgv = ['go', 'test', '-json', './...'];
      break;
    }
    case 'python': {
      const py = firstAvailable([['python3', '--version'], ['python', '--version']], root, exec);
      if (!py) return envFailed('Python is not installed');
      if (exec([...py, '-c', 'import pytest'], root).code !== 0) return envFailed('pytest is not installed');
      testArgv = [...py, '-m', 'pytest', `--junitxml=${reportPath}`];
      break;
    }
    case 'node': {
      if (!firstAvailable([['npm', '--version']], root, exec)) return envFailed('npm is not installed');
      if (!fs.existsSync(path.join(root, 'node_modules'))) {
        const ci = run(['npm', 'ci', '--no-audit', '--no-fund']);
        if (ci.code !== 0 && run(['npm', 'install', '--no-audit', '--no-fund']).code !== 0) {
          return envFailed('dependency install failed');
        }
      }
      const build = run(['npm', 'run', 'build', '--if-present']);
      if (build.code !== 0) {
        // tsc prints its errors on stdout: without them the fix has nothing to go on (REQ-GUARD-004.A4).
        out(build.stdout);
        return buildFailed('npm run build failed');
      }
      testArgv =
        nodeTestRunner(root) === 'jest'
          ? ['npx', 'jest', '--json', `--outputFile=${reportPath}`]
          : ['npx', 'vitest', 'run', '--reporter=default', '--reporter=json', `--outputFile.json=${reportPath}`];
      break;
    }
  }

  const test = run(testArgv);
  if (test.notFound || test.code === null) return envFailed(`${testArgv[0]} could not be started`);
  if (runner.report.via === 'stdout') {
    fs.writeFileSync(reportPath, test.stdout);
  } else {
    out(test.stdout);
  }
  if (runner.report.via === 'dir') {
    const src = path.join(root, runner.lanes.test.output!);
    if (fs.existsSync(src)) {
      fs.mkdirSync(reportPath, { recursive: true });
      for (const f of fs.readdirSync(src)) {
        if (/\.xml$/i.test(f)) fs.copyFileSync(path.join(src, f), path.join(reportPath, f));
      }
    }
  }
  const wrote =
    fs.existsSync(reportPath) &&
    (fs.statSync(reportPath).isDirectory() ? fs.readdirSync(reportPath).length > 0 : fs.statSync(reportPath).size > 0);
  if (wrote && countReportedTests(reportPath, runner.report.format) === 0) {
    return { result: 'skipped', stack: runner.id, reportPath, noTests: true, reason: 'the test run found no tests' };
  }
  const result: VerifyResult = test.code === 0 ? 'ran-and-passed' : 'ran-and-failed';
  return {
    result,
    stack: runner.id,
    ...(wrote ? { reportPath } : {}),
    ...(result === 'ran-and-failed' ? { reason: `${runner.displayName} tests failed` } : {}),
    ...(!wrote ? { reason: `${result === 'ran-and-failed' ? 'tests failed; ' : ''}the test run wrote no report` } : {}),
  };
}

/** The marker lines the workflow verify routing parses. */
export function verifyMarkers(r: StackTestResult, commit?: string): string[] {
  const lines: string[] = [];
  if (r.reason && r.result !== 'ran-and-passed') lines.push(`${r.stack}: ${r.reason}`);
  if (r.reportPath) {
    const ingest = `specship verify --report ${r.reportPath}${commit ? ` --commit ${commit}` : ''}`;
    lines.push(`VERIFY_REPORT=${r.reportPath} (ingest after merge: ${ingest})`);
  }
  lines.push(`VERIFY_RESULT=${r.result}`);
  return lines;
}

/**
 * Stack runners (STACK-RUN-DOC, REQ-STACK-001).
 *
 * One runner per enterprise stack. A runner is DATA plus a file-only detector:
 * it names the stack, the command behind each lane (lint, test, coverage,
 * mutation), the tier each lane runs in, and the format and location of the
 * test report its test lane leaves. Nothing here runs a tool — `run.ts` does.
 *
 * Tools per stack follow the design's "Tools by language" table.
 */
import * as fs from 'fs';
import * as path from 'path';

export type StackId = 'maven' | 'go' | 'python' | 'node';
export type ReportFormat = 'junit-xml' | 'go-test-json' | 'vitest-json';
export type LaneName = 'lint' | 'test' | 'coverage' | 'mutation';

export interface Lane {
  /** The tool(s) behind the lane, as the design names them. */
  tools: string[];
  /** The command, argv form; `{report}` is replaced with the report path. */
  argv: string[];
  /** Where the lane runs: `lite` (local build run) or `full` (CI on push). */
  tier: 'lite' | 'full';
  /** The project-relative file or directory the lane's output lands in, when it writes one. */
  output?: string;
}

export interface StackRunner {
  id: StackId;
  displayName: string;
  /** Root files whose presence marks the stack (for `stack detect`). */
  markers: string[];
  /** File-only detection: never runs a tool (REQ-STACK-001). */
  detect(root: string): boolean;
  lanes: Record<LaneName, Lane>;
  report: {
    format: ReportFormat;
    /**
     * `file` → the test command writes `{report}` itself; `stdout` → its
     * standard output IS the report; `dir` → it writes into `output` in the
     * project and the reports are copied out.
     */
    via: 'file' | 'stdout' | 'dir';
    /** Report file name (or directory name for `dir`) inside the artifacts dir. */
    name: string;
  };
}

const exists = (root: string, rel: string): boolean => fs.existsSync(path.join(root, rel));

function readJson(file: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf-8')) as unknown;
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Which JS test runner a package.json uses: vitest, jest, or neither. */
export function nodeTestRunner(root: string): 'vitest' | 'jest' | null {
  const pkg = readJson(path.join(root, 'package.json'));
  if (!pkg) return null;
  const deps = { ...(pkg.dependencies as object), ...(pkg.devDependencies as object) } as Record<string, unknown>;
  const testScript = String(((pkg.scripts as Record<string, unknown> | undefined) ?? {}).test ?? '');
  if ('vitest' in deps || /\bvitest\b/.test(testScript)) return 'vitest';
  if ('jest' in deps || /\bjest\b/.test(testScript)) return 'jest';
  return null;
}

export const MAVEN_RUNNER: StackRunner = {
  id: 'maven',
  displayName: 'Java (Maven)',
  markers: ['pom.xml'],
  detect: (root) => exists(root, 'pom.xml'),
  lanes: {
    lint: { tools: ['javac', 'Checkstyle', 'SpotBugs'], argv: ['mvn', '-B', '-q', 'test-compile'], tier: 'lite' },
    test: {
      tools: ['JUnit 5', 'Surefire'],
      argv: ['mvn', '-B', 'test'],
      tier: 'lite',
      output: 'target/surefire-reports',
    },
    coverage: {
      tools: ['JaCoCo'],
      argv: ['mvn', '-B', 'org.jacoco:jacoco-maven-plugin:prepare-agent', 'test', 'org.jacoco:jacoco-maven-plugin:report'],
      tier: 'lite',
      output: 'target/site/jacoco/jacoco.xml',
    },
    mutation: {
      tools: ['PIT'],
      argv: ['mvn', '-B', 'org.pitest:pitest-maven:mutationCoverage', '-DoutputFormats=XML'],
      tier: 'full',
      output: 'target/pit-reports/mutations.xml',
    },
  },
  report: { format: 'junit-xml', via: 'dir', name: 'test-reports' },
};

export const GO_RUNNER: StackRunner = {
  id: 'go',
  displayName: 'Go',
  markers: ['go.mod'],
  detect: (root) => exists(root, 'go.mod'),
  lanes: {
    lint: { tools: ['go vet', 'staticcheck'], argv: ['go', 'vet', './...'], tier: 'lite' },
    test: { tools: ['go test'], argv: ['go', 'test', '-json', './...'], tier: 'lite' },
    coverage: { tools: ['go test -cover'], argv: ['go', 'test', '-coverprofile=coverage.out', './...'], tier: 'lite', output: 'coverage.out' },
    mutation: { tools: ['gremlins'], argv: ['gremlins', 'unleash', '--output', 'gremlins.json'], tier: 'full', output: 'gremlins.json' },
  },
  report: { format: 'go-test-json', via: 'stdout', name: 'test-report.jsonl' },
};

export const PYTHON_RUNNER: StackRunner = {
  id: 'python',
  displayName: 'Python (pytest)',
  markers: ['pyproject.toml', 'setup.cfg', 'requirements.txt'],
  detect: (root) =>
    ['pyproject.toml', 'setup.cfg', 'requirements.txt', 'setup.py'].some((f) => exists(root, f)) &&
    ['tests', 'test', 'pytest.ini', 'conftest.py', 'tox.ini'].some((f) => exists(root, f)),
  lanes: {
    lint: { tools: ['ruff', 'mypy'], argv: ['ruff', 'check', '.'], tier: 'lite' },
    test: { tools: ['pytest'], argv: ['python', '-m', 'pytest', '--junitxml={report}'], tier: 'lite' },
    coverage: {
      tools: ['coverage.py'],
      argv: ['python', '-m', 'pytest', '--cov', '--cov-report=xml'],
      tier: 'lite',
      output: 'coverage.xml',
    },
    mutation: { tools: ['mutmut'], argv: ['mutmut', 'run'], tier: 'full', output: 'mutants' },
  },
  report: { format: 'junit-xml', via: 'file', name: 'test-report.xml' },
};

export const NODE_RUNNER: StackRunner = {
  id: 'node',
  displayName: 'TypeScript / JavaScript (vitest or jest)',
  markers: ['package.json'],
  detect: (root) => nodeTestRunner(root) !== null,
  lanes: {
    lint: { tools: ['tsc', 'ESLint'], argv: ['npx', 'tsc', '--noEmit'], tier: 'lite' },
    test: {
      tools: ['Vitest', 'Jest'],
      argv: ['npx', 'vitest', 'run', '--reporter=default', '--reporter=json', '--outputFile.json={report}'],
      tier: 'lite',
    },
    coverage: { tools: ['V8', 'Istanbul'], argv: ['npx', 'vitest', 'run', '--coverage'], tier: 'lite', output: 'coverage' },
    mutation: { tools: ['StrykerJS'], argv: ['npx', 'stryker', 'run'], tier: 'full', output: 'reports/mutation/mutation.json' },
  },
  report: { format: 'vitest-json', via: 'file', name: 'test-report.json' },
};

/** Detection precedence when several stacks match one root (REQ-STACK-001.A4). */
export const STACK_RUNNERS: readonly StackRunner[] = [MAVEN_RUNNER, GO_RUNNER, PYTHON_RUNNER, NODE_RUNNER];

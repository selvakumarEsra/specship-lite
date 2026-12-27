/**
 * The TypeScript / JavaScript property lane (PEVID-DOC, REQ-PEVID-005.A1).
 *
 * Each fast-check property's test runs alone — its test file, filtered to its
 * test by name — under vitest (or jest) with V8/Istanbul coverage scoped to the
 * target's file, and with the generated recorder as a setup file. One run per
 * property, so the record and the coverage are that property's own.
 */
import * as fs from 'fs';
import * as path from 'path';
import { nodeTestRunner } from '../../stacks/runners';
import { parseIstanbulCoverage } from './coverage';
import { fastCheckSetupSource, vitestEvidenceConfigSource, type SetupProperty } from './fast-check-setup';
import { escapeRegex, recordForProperty, remainingMs, type LaneOptions, type LaneOutcome, type LaneProperty } from './lane';
import { readFastCheckLog, testMatchesProperty } from './runs';
import { propertyTestName } from '../plan';

const VITEST_CONFIGS = ['vitest.config.ts', 'vitest.config.mts', 'vitest.config.js', 'vitest.config.mjs', 'vitest.config.cjs', 'vite.config.ts', 'vite.config.mts', 'vite.config.js', 'vite.config.mjs'];

function resolvable(projectRoot: string, pkg: string): boolean {
  try {
    require.resolve(`${pkg}/package.json`, { paths: [projectRoot] });
    return true;
  } catch {
    return false;
  }
}

interface ReportedAssertion {
  title?: string;
  fullName?: string;
  status?: string;
  failureMessages?: string[];
}

/** The tied test's status and failure text from a vitest or jest JSON report. */
function testOutcome(reportPath: string, prop: LaneProperty): { found: boolean; failed: boolean; message?: string } {
  let report: { testResults?: Array<{ assertionResults?: ReportedAssertion[]; message?: string }> };
  try {
    report = JSON.parse(fs.readFileSync(reportPath, 'utf-8')) as typeof report;
  } catch {
    return { found: false, failed: false };
  }
  const suites = report.testResults ?? [];
  const cases = suites.flatMap((s) => s.assertionResults ?? []).filter((a) => a.status === 'passed' || a.status === 'failed');
  const mine = cases.filter((a) => testMatchesProperty(`${a.fullName ?? ''} ${a.title ?? ''}`, prop.id, prop.framework));
  if (mine.length === 0) {
    const suiteError = suites.map((s) => s.message).find((m) => m && m.trim());
    return suiteError ? { found: false, failed: true, message: suiteError.trim().split('\n')[0] } : { found: false, failed: false };
  }
  const bad = mine.find((a) => a.status === 'failed');
  return bad
    ? { found: true, failed: true, message: (bad.failureMessages ?? []).join('\n').trim().split('\n')[0] || 'failed' }
    : { found: true, failed: false };
}

export function runNodePropertyLane(props: LaneProperty[], opts: LaneOptions): LaneOutcome[] {
  const root = opts.projectRoot;
  const runner = nodeTestRunner(root) ?? 'vitest';
  const work = opts.workDir;
  fs.mkdirSync(work, { recursive: true });

  const setupProps: SetupProperty[] = props.map((p) => ({
    id: p.id,
    names: [p.id, propertyTestName(p.id, 'fast-check')],
    bounds: p.bounds,
  }));
  const logPath = path.join(work, 'fast-check-runs.jsonl');
  const setupPath = path.join(work, runner === 'jest' ? 'fast-check-setup.cjs' : 'fast-check-setup.mjs');
  fs.writeFileSync(setupPath, fastCheckSetupSource({ logPath, tries: opts.tries, seed: opts.seed, properties: setupProps }, runner));
  const projectConfig = VITEST_CONFIGS.map((f) => path.join(root, f)).find((f) => fs.existsSync(f)) ?? null;
  const configPath = path.join(work, 'vitest.evidence.config.mjs');
  if (runner === 'vitest') fs.writeFileSync(configPath, vitestEvidenceConfigSource(setupPath, projectConfig));

  const coverageProvider = resolvable(root, '@vitest/coverage-v8') ? 'v8' : resolvable(root, '@vitest/coverage-istanbul') ? 'istanbul' : null;
  const outcomes: LaneOutcome[] = [];

  for (const prop of props) {
    const started = Date.now();
    const done = (o: Omit<LaneOutcome, 'propertyId' | 'durationMs'>): void => {
      outcomes.push({ propertyId: prop.id, durationMs: Date.now() - started, ...o });
    };
    const left = remainingMs(opts.deadline);
    if (left !== undefined && left <= 0) {
      done({ record: null, unrunReason: 'time limit: the lite tier stopped before this property ran' });
      continue;
    }
    if (!prop.testFile) {
      done({ record: null, unrunReason: `no test names ${prop.id} or ${propertyTestName(prop.id, prop.framework)}` });
      continue;
    }
    const slug = prop.id.replace(/[^A-Za-z0-9]+/g, '-');
    const covDir = path.join(work, `coverage-${slug}`);
    const reportPath = path.join(work, `report-${slug}.json`);
    fs.rmSync(covDir, { recursive: true, force: true });
    fs.rmSync(reportPath, { force: true });
    fs.writeFileSync(logPath, '');

    let argv: string[];
    if (runner === 'jest') {
      argv = [
        'npx', 'jest', prop.testFile, '-t', escapeRegex(prop.testFilter),
        `--setupFilesAfterEnv=${setupPath}`, '--json', `--outputFile=${reportPath}`,
        '--coverage', '--coverageReporters=json', `--coverageDirectory=${covDir}`, `--collectCoverageFrom=${prop.targetFile}`,
      ];
    } else {
      argv = [
        'npx', 'vitest', 'run', prop.testFile, '--config', configPath, '--root', root,
        '-t', escapeRegex(prop.testFilter), '--reporter=json', `--outputFile.json=${reportPath}`,
        ...(coverageProvider
          ? [
              '--coverage.enabled', `--coverage.provider=${coverageProvider}`, '--coverage.reporter=json',
              '--coverage.reportOnFailure', `--coverage.reportsDirectory=${covDir}`, `--coverage.include=${prop.targetFile}`,
            ]
          : []),
      ];
    }
    const r = opts.exec(argv, root, { timeoutMs: left });
    if (r.notFound) {
      done({ record: null, unrunReason: `${argv[0]} could not be started (${runner} not installed)` });
      continue;
    }
    if (r.timedOut) {
      done({ record: null, unrunReason: 'time limit: the property run was stopped' });
      continue;
    }
    let records: ReturnType<typeof readFastCheckLog> = [];
    try {
      records = readFastCheckLog(fs.readFileSync(logPath, 'utf-8'));
    } catch {
      records = [];
    }
    const record = recordForProperty(records, prop.id, prop.framework);
    const outcome = testOutcome(reportPath, prop);
    let coverage: LaneOutcome['coverage'];
    let coverageError: string | undefined;
    const covFile = path.join(covDir, 'coverage-final.json');
    if (runner === 'vitest' && !coverageProvider) coverageError = 'no vitest coverage provider (@vitest/coverage-v8 or -istanbul) is installed';
    else if (fs.existsSync(covFile)) {
      try {
        coverage = parseIstanbulCoverage(fs.readFileSync(covFile, 'utf-8'), root);
      } catch (err) {
        coverageError = `coverage report unreadable: ${err instanceof Error ? err.message : String(err)}`;
      }
    } else coverageError = 'the coverage tool wrote no report';
    if (!record && !outcome.found && !outcome.failed) {
      done({ record: null, unrunReason: `no test tied to ${prop.id} ran in ${prop.testFile}` });
      continue;
    }
    const failure = outcome.failed ? outcome.message : undefined;
    done({
      record,
      ...(failure ? { testFailure: failure } : {}),
      ...(coverage ? { coverage } : {}),
      ...(coverageError ? { coverageError } : {}),
    });
  }
  return outcomes;
}

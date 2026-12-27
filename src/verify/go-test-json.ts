/**
 * `go test -json` stream parsing (REQ-STACK-003).
 *
 * The stream is one JSON event per line (`test2json`). A test's verdict is its
 * `pass` / `fail` / `skip` action; `output` events are kept so a failure
 * carries the lines the test printed. Go reports a package, not a file, so a
 * case is resolved to the `_test.go` file in that package declaring the test.
 */
import type { ReportedTestCase } from './report-ingest';
import { TestReportParseError } from './report-ingest';
import type { ProjectFiles } from './report-files';

interface GoEvent {
  Action?: string;
  Package?: string;
  Test?: string;
  Output?: string;
}

/** Does this text look like a `go test -json` stream? */
export function looksLikeGoTestJson(raw: string): boolean {
  const first = raw.split('\n').find((l) => l.trim().length > 0);
  if (!first) return false;
  try {
    const e = JSON.parse(first) as unknown;
    return typeof e === 'object' && e !== null && !Array.isArray(e) && typeof (e as GoEvent).Action === 'string';
  } catch {
    return false;
  }
}

export function parseGoTestJsonReport(raw: string, files: ProjectFiles, origin = 'report'): ReportedTestCase[] {
  const lines = raw.split('\n').filter((l) => l.trim().length > 0);
  if (lines.length === 0) throw new TestReportParseError(`${origin}: report file is empty`);

  const output = new Map<string, string[]>();
  const verdicts: Array<{ pkg: string; test: string; action: 'pass' | 'fail' | 'skip' }> = [];
  for (let i = 0; i < lines.length; i++) {
    let e: GoEvent;
    try {
      e = JSON.parse(lines[i]!) as GoEvent;
    } catch {
      throw new TestReportParseError(`${origin}: line ${i + 1} is not a go test -json event`);
    }
    if (typeof e !== 'object' || e === null || typeof e.Action !== 'string') {
      throw new TestReportParseError(`${origin}: line ${i + 1} is not a go test -json event`);
    }
    if (!e.Test || !e.Package) continue; // package-level events
    const key = `${e.Package}\u0000${e.Test}`;
    if (e.Action === 'output' && e.Output) {
      const buf = output.get(key) ?? [];
      buf.push(e.Output);
      output.set(key, buf);
    } else if (e.Action === 'pass' || e.Action === 'fail' || e.Action === 'skip') {
      verdicts.push({ pkg: e.Package, test: e.Test, action: e.Action });
    }
  }
  if (verdicts.length === 0) {
    throw new TestReportParseError(`${origin}: no test results in the go test -json stream`);
  }

  const fileCache = new Map<string, string | null>();
  return verdicts.map(({ pkg, test, action }) => {
    const top = test.split('/')[0]!;
    const cacheKey = `${pkg}\u0000${top}`;
    if (!fileCache.has(cacheKey)) fileCache.set(cacheKey, files.fileForGoTest(pkg, top));
    const file = fileCache.get(cacheKey) ?? pkg;
    const status: ReportedTestCase['status'] = action === 'pass' ? 'passed' : action === 'fail' ? 'failed' : 'skipped';
    const out = (output.get(`${pkg}\u0000${test}`) ?? [])
      .filter((l) => !/^\s*(=== RUN|=== PAUSE|=== CONT|--- (PASS|FAIL|SKIP))/.test(l))
      .join('')
      .trim();
    return {
      file,
      title: test,
      fullName: `${pkg}/${test}`,
      status,
      ...(status === 'failed' ? { failureMessage: out || `${test} failed` } : {}),
    };
  });
}

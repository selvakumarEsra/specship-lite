/**
 * Fail-first evidence (PEVID-DOC, REQ-PEVID-006).
 *
 * At the tests-first stage the property test is run against the unimplemented
 * target and must fail. `specship evidence --fail-first` records each
 * property's outcome with a hash of its test file; later runs read the record,
 * and a property that passed before the code existed is `vacuous`. Editing the
 * test changes the hash and discards the record.
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

export interface FailFirstEntry {
  /** True when the property passed (held or vacuous) before the code existed. */
  passed: boolean;
  /** The result the fail-first run reported. */
  result: string;
  testFile: string | null;
  testHash: string | null;
  commit: string | null;
  recordedAt: string;
}

export type FailFirstStore = Record<string, FailFirstEntry>;

export function failFirstPath(projectRoot: string): string {
  return path.join(projectRoot, '.specship', 'property-evidence', 'fail-first.json');
}

export function hashTestFile(projectRoot: string, testFile: string | null): string | null {
  if (!testFile) return null;
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(path.join(projectRoot, testFile))).digest('hex');
  } catch {
    return null;
  }
}

export function loadFailFirst(projectRoot: string): FailFirstStore {
  try {
    const v = JSON.parse(fs.readFileSync(failFirstPath(projectRoot), 'utf-8')) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as FailFirstStore) : {};
  } catch {
    return {};
  }
}

/** Record fail-first outcomes (REQ-PEVID-006.A1); entries for other properties are kept. */
export function recordFailFirst(
  projectRoot: string,
  entries: Array<{ propertyId: string; passed: boolean; result: string; testFile: string | null }>,
  commit: string | null,
): string {
  const store = loadFailFirst(projectRoot);
  const now = new Date().toISOString();
  for (const e of entries) {
    store[e.propertyId] = {
      passed: e.passed,
      result: e.result,
      testFile: e.testFile,
      testHash: hashTestFile(projectRoot, e.testFile),
      commit,
      recordedAt: now,
    };
  }
  const file = failFirstPath(projectRoot);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(store, null, 2)}\n`);
  return file;
}

/**
 * Did the property pass before the code existed? null when there is no record,
 * or the test file changed since it was recorded (REQ-PEVID-006.A2).
 */
export function failFirstFor(projectRoot: string, propertyId: string, testFile: string | null, store?: FailFirstStore): boolean | null {
  const entry = (store ?? loadFailFirst(projectRoot))[propertyId];
  if (!entry) return null;
  if (entry.testFile !== testFile || entry.testHash !== hashTestFile(projectRoot, testFile)) return null;
  return entry.passed;
}

/**
 * REQ-LITE-002 — `node:sqlite` is the only backend, so its adapter must keep
 * better-sqlite3's nested-transaction semantics: an inner `transaction()`
 * becomes a savepoint (found when spec-file pruning failed with "cannot start
 * a transaction within a transaction").
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDatabase, type SqliteDatabase } from '../src/db/sqlite-adapter';

let dir: string;
let db: SqliteDatabase;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tx-'));
  db = createDatabase(path.join(dir, 't.db')).db;
  db.exec('CREATE TABLE t (v INTEGER)');
});
afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const values = (): number[] => db.prepare('SELECT v FROM t ORDER BY v').all().map((r: { v: number }) => r.v);
const insert = (v: number): void => { db.prepare('INSERT INTO t (v) VALUES (?)').run(v); };

describe('node:sqlite adapter transactions (REQ-LITE-002)', () => {
  it('a transaction nested in another commits with the outer one', () => {
    const inner = db.transaction(() => insert(2));
    db.transaction(() => { insert(1); inner(); insert(3); })();
    expect(values()).toEqual([1, 2, 3]);
  });

  it('an inner failure rolls back only the inner work when the outer catches it', () => {
    const inner = db.transaction(() => { insert(2); throw new Error('inner'); });
    db.transaction(() => {
      insert(1);
      expect(() => inner()).toThrow('inner');
      insert(3);
    })();
    expect(values()).toEqual([1, 3]);
  });

  it('an outer failure rolls back everything, inner work included', () => {
    const inner = db.transaction(() => insert(2));
    expect(() => db.transaction(() => { insert(1); inner(); throw new Error('outer'); })()).toThrow('outer');
    expect(values()).toEqual([]);
    // The adapter is usable afterwards (depth reset).
    db.transaction(() => insert(9))();
    expect(values()).toEqual([9]);
  });
});

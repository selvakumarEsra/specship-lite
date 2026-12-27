import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

/**
 * REQ-SURF-001 / REQ-SURF-005 (specs/surface-cleanup.md) — removed surfaces
 * stay removed. These are source scans rather than behavioural tests because
 * the contract is an ABSENCE: the route and the impact engine must not come
 * back, and a regression would otherwise only show up as dead weight nobody
 * notices. (The dashboard server and SPA are not part of SpecShip-lite, so
 * only `src/` is scanned.)
 */

const root = path.resolve(__dirname, '..');
const exists = (rel: string): boolean => fs.existsSync(path.join(root, rel));

describe('REQ-SURF-001 — the dead GET /api/events SSE route is gone', () => {
  it('A1: no source file declares or fetches /api/events', () => {
    const hits = walk(['src'])
      .filter((f) => /\/api\/events\b/.test(fs.readFileSync(f, 'utf8')));
    expect(hits).toEqual([]);
  });
});

describe('REQ-SURF-005 — the unused specship-impact engine is gone', () => {
  it('A1: the ingest module is removed', () => {
    expect(exists('src/analytics/ingest/impact-query.ts')).toBe(false);
  });

  it('A2: nothing imports the removed module (no dangling imports)', () => {
    const hits = walk(['src'])
      .filter((f) => /impact-query/.test(fs.readFileSync(f, 'utf8')));
    expect(hits).toEqual([]);
  });
});

/** Every .ts/.tsx file under the given repo-relative dirs. */
function walk(dirs: string[]): string[] {
  const out: string[] = [];
  const visit = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (/\.tsx?$/.test(entry.name)) out.push(full);
    }
  };
  for (const d of dirs) visit(path.join(root, d));
  return out;
}

/**
 * Coverage readers and reach (PEVID-DOC, REQ-PEVID-002).
 *
 * Reach is the branch coverage of a property's target from the property's test
 * alone. Each stack's coverage tool writes its own format; every reader here
 * turns one into covered/missed points (a branch arm or a statement) per file:
 *
 *   Istanbul / V8  `coverage-final.json` (vitest, jest, nyc, c8)
 *   JaCoCo         `jacoco.xml`
 *   coverage.py    `coverage.xml` (Cobertura)
 *   Go             `go test -coverprofile` (blocks: statements only)
 */
import * as path from 'path';
import { findAll, parseXml } from './xml';

export interface CoveragePoint {
  line: number;
  /** `function`: the function's entry count, where the tool records one. */
  kind: 'branch' | 'statement' | 'function';
  covered: boolean;
}

/** Points per file; keys are project-relative where the tool allows, else as reported. */
export type CoverageReport = Map<string, CoveragePoint[]>;

function norm(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\.\//, '');
}

function relKey(file: string, projectRoot?: string): string {
  const f = norm(file);
  if (projectRoot && path.isAbsolute(file)) {
    const rel = norm(path.relative(projectRoot, file));
    if (!rel.startsWith('../')) return rel;
  }
  return f;
}

function push(report: CoverageReport, file: string, pts: CoveragePoint[]): void {
  const cur = report.get(file);
  if (cur) cur.push(...pts);
  else report.set(file, pts);
}

interface IstanbulLoc {
  start?: { line?: number };
}
interface IstanbulFile {
  path?: string;
  statementMap?: Record<string, IstanbulLoc>;
  s?: Record<string, number>;
  branchMap?: Record<string, { loc?: IstanbulLoc; line?: number; locations?: IstanbulLoc[] }>;
  b?: Record<string, number[]>;
  fnMap?: Record<string, { decl?: IstanbulLoc; loc?: IstanbulLoc; line?: number }>;
  f?: Record<string, number>;
}

/** Istanbul / V8 `coverage-final.json` (REQ-PEVID-002.A1). */
export function parseIstanbulCoverage(raw: string, projectRoot?: string): CoverageReport {
  const data = JSON.parse(raw) as Record<string, IstanbulFile>;
  if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new Error('not an Istanbul coverage map');
  const report: CoverageReport = new Map();
  for (const [key, f] of Object.entries(data)) {
    const file = relKey(f.path ?? key, projectRoot);
    const pts: CoveragePoint[] = [];
    for (const [id, loc] of Object.entries(f.statementMap ?? {})) {
      const line = loc.start?.line;
      if (typeof line === 'number') pts.push({ line, kind: 'statement', covered: (f.s?.[id] ?? 0) > 0 });
    }
    for (const [id, fn] of Object.entries(f.fnMap ?? {})) {
      const line = fn.decl?.start?.line ?? fn.loc?.start?.line ?? fn.line;
      if (typeof line === 'number') pts.push({ line, kind: 'function', covered: (f.f?.[id] ?? 0) > 0 });
    }
    for (const [id, br] of Object.entries(f.branchMap ?? {})) {
      const counts = f.b?.[id] ?? [];
      const locs = br.locations && br.locations.length ? br.locations : [br.loc ?? { start: { line: br.line } }];
      locs.forEach((loc, j) => {
        const line = loc.start?.line ?? br.line ?? br.loc?.start?.line;
        if (typeof line === 'number') pts.push({ line, kind: 'branch', covered: (counts[j] ?? 0) > 0 });
      });
    }
    push(report, file, pts);
  }
  return report;
}

/** JaCoCo XML (REQ-PEVID-002.A1). Keys are `<package>/<sourcefile>` (`com/acme/Billing.java`). */
export function parseJacocoXml(raw: string): CoverageReport {
  const root = parseXml(raw, 'jacoco.xml');
  if (root.name !== 'report') throw new Error('not a JaCoCo XML report');
  const report: CoverageReport = new Map();
  for (const pkg of findAll(root, 'package')) {
    for (const sf of pkg.children.filter((c) => c.name === 'sourcefile')) {
      const file = norm(`${pkg.attrs.name ? `${pkg.attrs.name}/` : ''}${sf.attrs.name ?? ''}`);
      const pts: CoveragePoint[] = [];
      // Method entry counters live under <class><method line=…><counter type="METHOD">.
      for (const cls of pkg.children.filter((c) => c.name === 'class' && c.attrs.sourcefilename === sf.attrs.name)) {
        for (const m of cls.children.filter((c) => c.name === 'method' && c.attrs.line)) {
          const counter = m.children.find((c) => c.name === 'counter' && c.attrs.type === 'METHOD');
          if (counter) pts.push({ line: Number(m.attrs.line), kind: 'function', covered: Number(counter.attrs.covered ?? 0) > 0 });
        }
      }
      for (const l of sf.children.filter((c) => c.name === 'line')) {
        const line = Number(l.attrs.nr);
        if (!Number.isFinite(line)) continue;
        const ci = Number(l.attrs.ci ?? 0);
        const mi = Number(l.attrs.mi ?? 0);
        if (ci + mi > 0) pts.push({ line, kind: 'statement', covered: ci > 0 });
        for (let i = 0; i < Number(l.attrs.cb ?? 0); i++) pts.push({ line, kind: 'branch', covered: true });
        for (let i = 0; i < Number(l.attrs.mb ?? 0); i++) pts.push({ line, kind: 'branch', covered: false });
      }
      push(report, file, pts);
    }
  }
  return report;
}

/** coverage.py Cobertura XML (REQ-PEVID-002.A1). `filename` is relative to `<source>`. */
export function parseCoberturaXml(raw: string, projectRoot?: string): CoverageReport {
  const root = parseXml(raw, 'coverage.xml');
  if (root.name !== 'coverage') throw new Error('not a Cobertura coverage report');
  const sources = findAll(root, 'source').map((s) => s.text.trim()).filter(Boolean);
  const report: CoverageReport = new Map();
  for (const cls of findAll(root, 'class')) {
    const fname = cls.attrs.filename ?? '';
    let file = norm(fname);
    if (projectRoot && sources[0] && !path.isAbsolute(fname)) file = relKey(path.join(sources[0], fname), projectRoot);
    const pts: CoveragePoint[] = [];
    for (const l of findAll(cls, 'line')) {
      const line = Number(l.attrs.number);
      if (!Number.isFinite(line)) continue;
      pts.push({ line, kind: 'statement', covered: Number(l.attrs.hits ?? 0) > 0 });
      const cond = (l.attrs['condition-coverage'] ?? '').match(/\((\d+)\/(\d+)\)/);
      if (l.attrs.branch === 'true' && cond) {
        const c = Number(cond[1]);
        const t = Number(cond[2]);
        for (let i = 0; i < t; i++) pts.push({ line, kind: 'branch', covered: i < c });
      }
    }
    push(report, file, pts);
  }
  return report;
}

/** Go coverprofile (REQ-PEVID-002.A1). Keys are import paths (`example.com/shop/billing/charge.go`). */
export function parseGoCoverprofile(raw: string): CoverageReport {
  const lines = raw.split(/\r?\n/).filter((l) => l.trim());
  if (!lines[0] || !/^mode:\s*(set|count|atomic)\s*$/.test(lines[0].trim())) throw new Error('not a Go coverprofile (no mode: line)');
  // A block may appear once per test binary; it is covered if any run hit it.
  const blocks = new Map<string, { file: string; line: number; stmts: number; covered: boolean }>();
  for (const l of lines.slice(1)) {
    const m = l.match(/^(.+):(\d+)\.\d+,(\d+)\.\d+\s+(\d+)\s+(\d+)\s*$/);
    if (!m) continue;
    const key = `${m[1]}:${m[2]}:${m[3]}:${l.split(/\s+/)[0]}`;
    const prev = blocks.get(key);
    const covered = Number(m[5]) > 0;
    if (prev) prev.covered = prev.covered || covered;
    else blocks.set(key, { file: norm(m[1]!), line: Number(m[2]), stmts: Number(m[4]), covered });
  }
  const report: CoverageReport = new Map();
  for (const b of blocks.values()) {
    push(report, b.file, Array.from({ length: Math.max(1, b.stmts) }, () => ({ line: b.line, kind: 'statement' as const, covered: b.covered })));
  }
  return report;
}

/**
 * The points for a project-relative file. Tools that report package paths
 * (JaCoCo, Go) are matched by path suffix on a `/` boundary.
 */
export function pointsForFile(report: CoverageReport, relPath: string): CoveragePoint[] | null {
  const want = norm(relPath);
  if (report.has(want)) return report.get(want)!;
  for (const [key, pts] of report) {
    if (want.endsWith(`/${key}`) || key.endsWith(`/${want}`)) return pts;
  }
  return null;
}

export interface LineRange {
  start: number;
  end: number;
}

export interface Reach {
  /** 0..1 */
  reach: number;
  basis: 'branch' | 'statement' | 'function' | 'none';
  covered: number;
  total: number;
}

/**
 * Reach of a target (REQ-PEVID-002.A2 / A3): the share of branch arms inside
 * the range that ran; with none, the share of statements; with neither, 0.
 * A target whose own function never ran has reach 0 — a declaration line the
 * module load executed does not count as reaching it.
 */
export function computeReach(points: readonly CoveragePoint[], range: LineRange): Reach {
  const inRange = points.filter((p) => p.line >= range.start && p.line <= range.end);
  const fns = inRange.filter((p) => p.kind === 'function');
  if (fns.length) {
    const first = Math.min(...fns.map((p) => p.line));
    const entry = fns.filter((p) => p.line === first);
    if (!entry.some((p) => p.covered)) return { reach: 0, basis: 'function', covered: 0, total: entry.length };
  }
  const branches = inRange.filter((p) => p.kind === 'branch');
  const basis = branches.length ? branches : inRange.filter((p) => p.kind === 'statement');
  if (basis.length === 0) return { reach: 0, basis: 'none', covered: 0, total: 0 };
  const covered = basis.filter((p) => p.covered).length;
  return { reach: covered / basis.length, basis: branches.length ? 'branch' : 'statement', covered, total: basis.length };
}

/** Pick the reader from the content. */
export function parseCoverageReport(raw: string, projectRoot?: string): CoverageReport {
  const t = raw.replace(/^﻿/, '').trimStart();
  if (t.startsWith('{')) return parseIstanbulCoverage(t, projectRoot);
  if (t.startsWith('mode:')) return parseGoCoverprofile(t);
  if (t.startsWith('<')) {
    const root = parseXml(t, 'coverage');
    if (root.name === 'report') return parseJacocoXml(t);
    if (root.name === 'coverage') return parseCoberturaXml(t, projectRoot);
  }
  throw new Error('unrecognised coverage report format');
}

/**
 * The slice of the code graph the property contract reads (PROP-DOC,
 * REQ-PROP-005 / REQ-PROP-006).
 *
 * The lint is a pure function of a spec file plus, optionally, this view. A
 * view exists only when the project is indexed: target resolution, the
 * two-hop relation and the code signals all need the graph. Without one the
 * lint falls back to checking that a target's file exists.
 */

import * as fs from 'fs';
import * as path from 'path';
import type { Node } from '../types';

export interface CodeSymbol {
  id: string;
  name: string;
  qualifiedName: string;
  filePath: string;
  kind: string;
  startLine: number;
  endLine: number;
  signature?: string;
}

export interface PropertyCodeView {
  /** Every symbol in `filePath` whose qualified name is `qualifiedName` (any separator form). */
  findSymbols(filePath: string, qualifiedName: string): CodeSymbol[];
  /** The symbol's source text. */
  symbolSource(symbol: CodeSymbol): string;
  /** Names of the other symbols declared in the same file (for paired functions). */
  siblingNames(filePath: string): string[];
  /** Direct callers (one hop). */
  callers(symbol: CodeSymbol): CodeSymbol[];
  /** Direct callees (one hop). */
  callees(symbol: CodeSymbol): CodeSymbol[];
}

/** `Class::method` and `Class.method` are the same symbol. */
export function canonicalName(name: string): string {
  return name.replace(/::/g, '.');
}

/** Symbol kinds that can be a property target. */
const TARGET_KINDS = new Set(['function', 'method', 'class', 'struct', 'interface', 'route', 'component', 'variable', 'constant']);

/** Test-file convention across the four stacks. */
export function isTestPath(filePath: string): boolean {
  const p = filePath.replace(/\\/g, '/');
  return (
    /(^|\/)(__tests__|tests?|spec)\//.test(p) ||
    /\.(test|spec)\.[cm]?[jt]sx?$/.test(p) ||
    /_test\.go$/.test(p) ||
    /Tests?\.java$/.test(p) ||
    /(^|\/)test_[^/]+\.py$/.test(p) ||
    /_test\.py$/.test(p)
  );
}

/**
 * True when `to` is within `maxHops` call hops of any of `from`, following
 * `calls` edges in either direction (REQ-PROP-005.A4 / A5).
 */
export function withinCallHops(view: PropertyCodeView, target: CodeSymbol, anchors: CodeSymbol[], maxHops = 2): boolean {
  const goal = new Set(anchors.map((a) => a.id));
  if (goal.has(target.id)) return true;
  let frontier = [target];
  const seen = new Set([target.id]);
  for (let hop = 0; hop < maxHops; hop++) {
    const next: CodeSymbol[] = [];
    for (const s of frontier) {
      for (const n of [...view.callers(s), ...view.callees(s)]) {
        if (goal.has(n.id)) return true;
        if (seen.has(n.id)) continue;
        seen.add(n.id);
        next.push(n);
      }
    }
    frontier = next;
  }
  return false;
}

function toSymbol(n: Node): CodeSymbol {
  return {
    id: n.id,
    name: n.name,
    qualifiedName: n.qualifiedName,
    filePath: n.filePath,
    kind: n.kind,
    startLine: n.startLine,
    endLine: n.endLine,
    signature: n.signature,
  };
}

/** The graph surface `createIndexCodeView` reads — a structural slice of `SpecShip`. */
export interface IndexGraph {
  getProjectRoot(): string;
  getNodesInFile(filePath: string): Node[];
  getCallers(nodeId: string, maxDepth?: number): Array<{ node: Node }>;
  getCallees(nodeId: string, maxDepth?: number): Array<{ node: Node }>;
}

/** A view over an open SpecShip index. */
export function createIndexCodeView(graph: IndexGraph): PropertyCodeView {
  const root = graph.getProjectRoot();
  const fileCache = new Map<string, string[] | null>();
  const fileLines = (rel: string): string[] | null => {
    if (!fileCache.has(rel)) {
      try {
        fileCache.set(rel, fs.readFileSync(path.join(root, rel), 'utf-8').split(/\r?\n/));
      } catch {
        fileCache.set(rel, null);
      }
    }
    return fileCache.get(rel) ?? null;
  };
  const normPath = (p: string) => p.replace(/\\/g, '/').replace(/^\.\//, '');
  return {
    findSymbols(filePath, qualifiedName) {
      const want = canonicalName(qualifiedName);
      return graph
        .getNodesInFile(normPath(filePath))
        .filter((n) => TARGET_KINDS.has(n.kind))
        .filter((n) => {
          const q = canonicalName(n.qualifiedName);
          // Exact, or a package/namespace-prefixed form of it
          // (`com.bank.TransferService::execute` for `TransferService.execute`).
          return q === want || q.endsWith(`.${want}`);
        })
        .map(toSymbol);
    },
    symbolSource(symbol) {
      const lines = fileLines(symbol.filePath);
      if (!lines) return '';
      return lines.slice(Math.max(0, symbol.startLine - 1), symbol.endLine).join('\n');
    },
    siblingNames(filePath) {
      return [...new Set(graph.getNodesInFile(normPath(filePath)).filter((n) => TARGET_KINDS.has(n.kind)).map((n) => n.name))].sort();
    },
    callers(symbol) {
      return graph.getCallers(symbol.id, 1).map((r) => toSymbol(r.node));
    },
    callees(symbol) {
      return graph.getCallees(symbol.id, 1).map((r) => toSymbol(r.node));
    },
  };
}

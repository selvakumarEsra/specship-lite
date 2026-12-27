/**
 * Domain fact enrichment — REQ-DOMAIN-008.
 *
 * A domain fact's governed code is derived from its inherited spec→code links
 * (`SpecLinkResolver.getInheritedLinks`). This drives a real SpecQueries +
 * SpecLinkResolver to prove the derivation:
 *   - a verified inherited link → that link, via the right spec and symbol,
 *   - a drifted inherited link  → that link in state 'drifted',
 *   - an unresolvable dependency → no links, the dependency reported as a gap.
 *
 * Skipped without FTS5 (same pattern as the other DB-backed suites).
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import SpecShip from '../src';
import { Node, NodeKind, Spec } from '../src/types';
import { QueryBuilder } from '../src/db/queries';
import { generateNodeId } from '../src/extraction/tree-sitter-helpers';

// ---------------------------------------------------------------------------
// FTS5 guard + helpers (mirrors domain-gap-seed.test.ts).
// ---------------------------------------------------------------------------
const fts5Available = (() => {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Database = require('better-sqlite3');
    const db = new Database(':memory:');
    try { db.exec('CREATE VIRTUAL TABLE _probe USING fts5(x)'); db.close(); return true; }
    catch { db.close(); }
  } catch { /* fall through */ }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(':memory:');
    try { db.exec('CREATE VIRTUAL TABLE _probe USING fts5(x)'); db.close(); return true; }
    catch { db.close(); }
  } catch { /* fall through */ }
  return false;
})();

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'domain-enrich-'));
}
function clean(d: string): void {
  if (fs.existsSync(d)) fs.rmSync(d, { recursive: true, force: true });
}
function makeNode(
  filePath: string,
  qualifiedName: string,
  kind: NodeKind,
  line: number,
  signature?: string,
): Node {
  const id = generateNodeId(filePath, kind, qualifiedName, line);
  return {
    id,
    kind,
    name: qualifiedName.split('.').pop()!,
    qualifiedName,
    filePath,
    language: 'typescript',
    startLine: line,
    endLine: line + 5,
    startColumn: 0,
    endColumn: 0,
    signature,
    updatedAt: Date.now(),
  };
}

describe.skipIf(!fts5Available)('domain fact enrichment — end-to-end (REQ-DOMAIN-008)', () => {
  let dir: string;
  let cg: SpecShip;

  beforeEach(async () => {
    dir = tempDir();
    cg = await SpecShip.init(dir);
  });

  afterEach(() => {
    cg?.close();
    clean(dir);
  });

  function rawQueries(): QueryBuilder {
    return (cg as unknown as { queries: QueryBuilder }).queries;
  }

  /** Requirement spec + an `implements` link to a node in the given state. */
  function seedReqLinkedTo(
    specId: string,
    node: Node,
    state: 'implemented' | 'verified' | 'drifted',
    now: number,
  ): void {
    const sq = cg.getSpecQueries();
    sq.insertSpec({
      id: specId,
      kind: 'requirement',
      title: specId,
      body: 'b',
      format: 'markdown',
      sourcePath: `specs/${specId}.md`,
      contentHash: 'h',
      createdAt: now,
      updatedAt: now,
    });
    sq.upsertSpecLink({
      specId,
      targetFilePath: node.filePath,
      targetQualifiedName: node.qualifiedName,
      targetNodeKind: node.kind,
      resolvedNodeId: node.id,
      kind: 'implements',
      state,
      driftAxis: state === 'drifted' ? 'code' : null,
      specHashAtLink: 'h',
      nodeSigAtLink: node.signature,
      provenance: 'agent-asserted',
      confidence: 1.0,
      createdAt: now,
      updatedAt: now,
    });
  }

  function insertDomainFact(id: string, dependsOn: string[], now: number): Spec {
    const spec: Spec = {
      id,
      kind: 'domain',
      title: id,
      body: 'A domain fact.',
      format: 'markdown',
      sourcePath: 'specs/domain/fact.md',
      contentHash: 'dh',
      metadata: { type: 'rule', depends_on: dependsOn },
      createdAt: now,
      updatedAt: now,
    };
    cg.getSpecQueries().insertSpec(spec);
    return spec;
  }

  it('a verified inherited link → the link, via its spec and symbol', () => {
    const now = Date.now();
    const node = makeNode('src/pay.ts', 'Payment.charge', 'method', 1, 'charge()');
    rawQueries().insertNode(node);
    seedReqLinkedTo('REQ-PAY-001', node, 'verified', now);
    const fact = insertDomainFact('DOM-PAY-001', ['REQ-PAY-001'], now);

    const inh = cg.getSpecLinkResolver().getInheritedLinks(fact);
    expect(inh.links.map((l) => [l.viaSpecId, l.link.state, l.link.targetQualifiedName])).toEqual([
      ['REQ-PAY-001', 'verified', 'Payment.charge'],
    ]);
  });

  it('a drifted inherited link → the link in state drifted', () => {
    const now = Date.now();
    const node = makeNode('src/pay.ts', 'Payment.charge', 'method', 1, 'charge()');
    rawQueries().insertNode(node);
    seedReqLinkedTo('REQ-PAY-002', node, 'drifted', now);
    const fact = insertDomainFact('DOM-PAY-002', ['REQ-PAY-002'], now);

    const inh = cg.getSpecLinkResolver().getInheritedLinks(fact);
    expect(inh.links.map((l) => [l.viaSpecId, l.link.state])).toEqual([['REQ-PAY-002', 'drifted']]);
  });

  it('an unresolvable dependency → no links, reported as a gap', () => {
    const now = Date.now();
    const fact = insertDomainFact('DOM-MISSING-001', ['REQ-DOES-NOT-EXIST'], now);

    const inh = cg.getSpecLinkResolver().getInheritedLinks(fact);
    expect(inh.links).toHaveLength(0);
    expect(inh.gaps).toContain('REQ-DOES-NOT-EXIST');
  });
});

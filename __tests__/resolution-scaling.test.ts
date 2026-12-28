/**
 * Reference resolution must not grow with references × nodes. A client's
 * 1,220-file Spring repository sat at "Resolving refs 44%" for minutes on
 * Windows: the Spring resolver read every `constant` node from the database
 * for each dotted Java reference, and path proximity split both paths into
 * arrays for every candidate of every reference.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import fc from 'fast-check';
import { SpecShip } from '../src';
import { QueryBuilder } from '../src/db/queries';
import { computePathProximity } from '../src/resolution/name-matcher';

/** The original split-based definition, kept as the oracle. */
function referenceProximity(filePath1: string, filePath2: string): number {
  const dir1 = filePath1.split('/').slice(0, -1);
  const dir2 = filePath2.split('/').slice(0, -1);
  let shared = 0;
  for (let i = 0; i < Math.min(dir1.length, dir2.length); i++) {
    if (dir1[i] === dir2[i]) shared++;
    else break;
  }
  return Math.min(shared * 15, 80);
}

function proximityMatchesTheSplitDefinition(): void {
  // Short segments from a tiny alphabet, so shared prefixes, empty segments
  // ("a//b"), leading slashes and one path being a prefix of the other all
  // come up often.
  const segment = fc.stringMatching(/^[ab]{0,2}$/);
  const filePath = fc.array(segment, { minLength: 1, maxLength: 9 }).map((s) => s.join('/'));
  fc.assert(
    fc.property(filePath, filePath, (a, b) => {
      expect(computePathProximity(a, b)).toBe(referenceProximity(a, b));
    }),
    { numRuns: 5000 },
  );
  expect(computePathProximity('src/a/b/c/d/e/f/g/x.java', 'src/a/b/c/d/e/f/g/y.java')).toBe(80);
  expect(computePathProximity('x.java', 'y.java')).toBe(0);
  expect(computePathProximity('src/ab/x.ts', 'src/a/x.ts')).toBe(15);
}

let tmpDir: string | undefined;
afterEach(() => {
  vi.restoreAllMocks();
  if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  tmpDir = undefined;
});

async function springResolutionReadsEachKindOncePerBatch(): Promise<void> {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-resolve-scaling-'));
  fs.writeFileSync(path.join(tmpDir, 'pom.xml'), '<project><parent><artifactId>spring-boot-starter-parent</artifactId></parent></project>\n');
  const resources = path.join(tmpDir, 'src/main/resources');
  const java = path.join(tmpDir, 'src/main/java/com/example');
  fs.mkdirSync(resources, { recursive: true });
  fs.mkdirSync(java, { recursive: true });
  fs.writeFileSync(path.join(resources, 'application.yml'), 'app:\n  cache:\n    name:\n      user-token: tokens\n  retry-count: 3\n');
  // 40 classes × 25 dotted calls: a thousand references the Spring resolver
  // checks as possible config keys.
  for (let c = 0; c < 40; c++) {
    const calls = Array.from({ length: 25 }, (_, i) => `    helper${c}.step${i}();`).join('\n');
    fs.writeFileSync(path.join(java, `Worker${c}.java`), `package com.example;
import org.springframework.beans.factory.annotation.Value;
public class Worker${c} {
  @Value("\${app.cache.name.user-token}") private String tokenCacheName;
  private Helper${c} helper${c};
  public void run() {
${calls}
  }
}
class Helper${c} {
${Array.from({ length: 25 }, (_, i) => `  public void step${i}() {}`).join('\n')}
}
`);
  }

  const reads = vi.spyOn(QueryBuilder.prototype, 'getNodesByKind');
  const cg = SpecShip.initSync(tmpDir);
  try {
    await cg.indexAll();
    const constantReads = reads.mock.calls.filter(([kind]) => kind === 'constant').length;
    // One read per resolution batch plus a few fixed passes; reading per
    // reference was more than a thousand.
    expect(constantReads).toBeLessThan(20);

    // Behaviour is unchanged: @Value still binds the YAML key.
    reads.mockRestore();
    const constants = cg.getNodesByKind('constant');
    const key = constants.find((n) => n.language === 'yaml' && n.qualifiedName === 'app.cache.name.user-token');
    const binding = constants.find((n) => n.id.startsWith('spring-value:') && n.filePath.endsWith('Worker0.java'));
    expect(key).toBeDefined();
    expect(binding).toBeDefined();
    expect(cg.getOutgoingEdges(binding!.id).some((e) => e.target === key!.id)).toBe(true);
  } finally {
    cg.close();
  }
}

describe('reference resolution scales with the repository', () => {
  it('path proximity matches the split-based definition', proximityMatchesTheSplitDefinition);
  it('the Spring resolver reads constants once per batch, not per reference', springResolutionReadsEachKindOncePerBatch, 60_000);
});

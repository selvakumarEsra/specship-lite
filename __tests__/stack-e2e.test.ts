/**
 * STACK-RUN-DOC REQ-STACK-006 — the Phase 2 exit: in each enterprise language,
 * a requirement's `tests` link reaches `verified` from its own test report with
 * no manual step (`stack test` runs the real tool, `verify --report` ingests
 * what it left), and a failing test turns the link `broken`.
 *
 * Each language runs only where its toolchain works on this machine; otherwise
 * the case is skipped with the reason (REQ-STACK-006.A1).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { describe, expect, it } from 'vitest';
import SpecShip from '../src';
import { runStackTests } from '../src/stacks/run';
import type { SpecLink } from '../src/types';

const ROOT = path.join(__dirname, '..');

interface Sample {
  lang: string;
  /** Files of a passing project. */
  files: Record<string, string>;
  /** The same test edited to fail: [file, body]. */
  failing: [string, string];
  /** The `verifies:` target. */
  verifies: string;
  /** Null when the toolchain works here, else why it can't run. */
  unavailable: () => string | null;
  /** Extra setup after files are written (e.g. node_modules). */
  setup?: (dir: string) => void;
}

const works = (cmd: string, args: string[], cwd?: string): boolean => {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf-8', timeout: 60_000 });
  return !r.error && r.status === 0;
};

const POM = `<project xmlns="http://maven.apache.org/POM/4.0.0"><modelVersion>4.0.0</modelVersion>
<groupId>com.acme</groupId><artifactId>billing</artifactId><version>1.0</version>
<properties><maven.compiler.release>21</maven.compiler.release><project.build.sourceEncoding>UTF-8</project.build.sourceEncoding></properties>
<dependencies><dependency><groupId>org.junit.jupiter</groupId><artifactId>junit-jupiter</artifactId><version>5.12.2</version><scope>test</scope></dependency></dependencies>
</project>
`;

const SAMPLES: Sample[] = [
  {
    lang: 'Java (Maven)',
    files: {
      'pom.xml': POM,
      'src/main/java/com/acme/Billing.java': 'package com.acme;\n\npublic class Billing {\n  public static int fee(int a) { return a + 1; }\n}\n',
      'src/test/java/com/acme/BillingTest.java':
        'package com.acme;\n\nimport org.junit.jupiter.api.Test;\nimport static org.junit.jupiter.api.Assertions.assertEquals;\n\nclass BillingTest {\n  @Test\n  void chargesFee() { assertEquals(5, Billing.fee(4)); }\n}\n',
    },
    failing: [
      'src/test/java/com/acme/BillingTest.java',
      'package com.acme;\n\nimport org.junit.jupiter.api.Test;\nimport static org.junit.jupiter.api.Assertions.assertEquals;\n\nclass BillingTest {\n  @Test\n  void chargesFee() { assertEquals(6, Billing.fee(4)); }\n}\n',
    ],
    verifies: 'src/test/java/com/acme/BillingTest.java:BillingTest.chargesFee',
    unavailable: () => {
      if (!works('mvn', ['--version'])) return 'mvn is not installed';
      // A broken install prints --version but cannot run a build.
      const probe = fs.mkdtempSync(path.join(os.tmpdir(), 'mvn-probe-'));
      fs.writeFileSync(path.join(probe, 'pom.xml'), POM);
      const ok = works('mvn', ['-B', '-q', 'validate'], probe);
      fs.rmSync(probe, { recursive: true, force: true });
      return ok ? null : 'Maven is installed but cannot run a build here (mvn validate failed)';
    },
  },
  {
    lang: 'TypeScript (vitest)',
    files: {
      'package.json': JSON.stringify({ name: 'fee', private: true, type: 'module', devDependencies: { vitest: '*' } }),
      'src/fee.ts': 'export function fee(a: number): number { return a + 1; }\n',
      '__tests__/fee.test.ts':
        "import { expect, it } from 'vitest';\nimport { fee } from '../src/fee';\n\nfunction chargesFee(): void { expect(fee(4)).toBe(5); }\n\nit('chargesFee', chargesFee);\n",
    },
    failing: [
      '__tests__/fee.test.ts',
      "import { expect, it } from 'vitest';\nimport { fee } from '../src/fee';\n\nfunction chargesFee(): void { expect(fee(4)).toBe(6); }\n\nit('chargesFee', chargesFee);\n",
    ],
    verifies: '__tests__/fee.test.ts:chargesFee',
    // Reuse this checkout's vitest instead of installing one.
    setup: (dir) => fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'dir'),
    unavailable: () => (fs.existsSync(path.join(ROOT, 'node_modules', 'vitest')) ? null : 'vitest is not installed in this checkout'),
  },
  {
    lang: 'Python (pytest)',
    files: {
      'pyproject.toml': '[project]\nname = "billing"\nversion = "1.0"\n',
      'billing.py': 'def fee(a):\n    return a + 1\n',
      'tests/__init__.py': '',
      'tests/test_billing.py': 'from billing import fee\n\n\ndef test_charges_fee():\n    assert fee(4) == 5\n',
      'conftest.py': '',
    },
    failing: ['tests/test_billing.py', 'from billing import fee\n\n\ndef test_charges_fee():\n    assert fee(4) == 6\n'],
    verifies: 'tests/test_billing.py:test_charges_fee',
    unavailable: () =>
      works('python3', ['-c', 'import pytest']) || works('python', ['-c', 'import pytest']) ? null : 'pytest is not installed',
  },
  {
    lang: 'Go',
    files: {
      'go.mod': 'module example.com/shop\n\ngo 1.22\n',
      'billing/charge.go': 'package billing\n\nfunc Fee(a int) int { return a + 1 }\n',
      'billing/charge_test.go':
        'package billing\n\nimport "testing"\n\nfunc TestCharge(t *testing.T) {\n\tif Fee(4) != 5 {\n\t\tt.Fatalf("got %d want 5", Fee(4))\n\t}\n}\n',
    },
    failing: [
      'billing/charge_test.go',
      'package billing\n\nimport "testing"\n\nfunc TestCharge(t *testing.T) {\n\tif Fee(4) != 6 {\n\t\tt.Fatalf("got %d want 6", Fee(4))\n\t}\n}\n',
    ],
    verifies: 'billing/charge_test.go:TestCharge',
    unavailable: () => (works('go', ['version']) ? null : 'go is not installed'),
  },
];

const spec = (target: string): string => `---
id: E2E-DOC
title: Stack e2e fixture
---

<!-- id: E2E-DOC -->
# Stack e2e fixture

<!-- id: REQ-E2E-001 -->
## The fee MUST be one more than the amount

verifies:
  - ${target}
`;

async function runSample(sample: Sample, mode: 'pass' | 'fail'): Promise<SpecLink> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stack-e2e-'));
  try {
    for (const [rel, body] of Object.entries(sample.files)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), body);
    }
    if (mode === 'fail') fs.writeFileSync(path.join(dir, sample.failing[0]), sample.failing[1]);
    fs.mkdirSync(path.join(dir, 'specs'));
    fs.writeFileSync(path.join(dir, 'specs', 'e2e.md'), spec(sample.verifies));
    sample.setup?.(dir);

    const cg = await SpecShip.init(dir);
    try {
      await cg.indexAll();
      const testsLink = (): SpecLink | undefined => cg.getSpecQueries().getLinksBySpec('REQ-E2E-001').find((l) => l.kind === 'tests');
      expect(testsLink(), `${sample.lang}: the verifies: link resolved`).toBeDefined();

      const run = runStackTests({ projectRoot: dir, artifactsDir: path.join(dir, '.artifacts') });
      expect(run.result, `${sample.lang}: ${run.reason ?? ''}`).toBe(mode === 'pass' ? 'ran-and-passed' : 'ran-and-failed');
      expect(run.reportPath, `${sample.lang}: a report was left`).toBeDefined();

      cg.verifyFromReport(path.relative(dir, run.reportPath!));
      return testsLink()!;
    } finally {
      cg.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('REQ-STACK-006 — each language reaches verified from its own report', () => {
  for (const sample of SAMPLES) {
    const why = sample.unavailable();
    const label = why ? `${sample.lang} (skipped: ${why})` : sample.lang;
    it.skipIf(why !== null)(`REQ-STACK-006.A1: ${label} — a passing test verifies the link`, async function reqStack006A1() {
      const link = await runSample(sample, 'pass');
      expect(link.state).toBe('verified');
    }, 180_000);
    it.skipIf(why !== null)(`REQ-STACK-006.A2: ${label} — a failing test breaks the link and keeps the message`, async function reqStack006A2() {
      const link = await runSample(sample, 'fail');
      expect(link.state).toBe('broken');
      const v = link.metadata?.verification as { result?: string; reason?: string } | undefined;
      expect(v?.result).toBe('fail');
      expect(v?.reason ?? '').toMatch(/5|6|expected|want/i);
    }, 180_000);
  }
});

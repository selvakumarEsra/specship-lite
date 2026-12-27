/**
 * A small indexed project for the Confluence tests (CONFL-DOC): one spec
 * document with a requirement and two criteria, the implementing function and
 * a test naming the first criterion — so the traceability table has a linked
 * row and a `not linked` row.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import SpecShip from '../../../src';

export const PAY_SPEC = (status?: string): string => `---
id: PAY-DOC
title: Payments fees
owner: payments
version: 1${status ? `\nstatus: ${status}` : ''}
---

<!-- id: PAY-DOC -->
# Payments fees

Fees are charged on every payment. A fee of 1 applies when \`amount < 100 & currency = EUR\`.

<!-- id: REQ-PAY-001 -->
## A charge MUST add the fee

The fee is added once per charge.

implementations:
  - src/fee.ts:fee

## Acceptance
<!-- id: REQ-PAY-001.A1 -->
- a charge adds one.
<!-- id: REQ-PAY-001.A2 -->
- a refund removes one.
`;

export interface ConfluenceProject {
  dir: string;
  cg: SpecShip;
  /** Re-index after editing a file. */
  reindex(): Promise<void>;
  cleanup(): void;
}

export async function makeConfluenceProject(opts: { status?: string } = {}): Promise<ConfluenceProject> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'confl-proj-'));
  fs.mkdirSync(path.join(dir, 'specs'));
  fs.mkdirSync(path.join(dir, 'src'));
  fs.mkdirSync(path.join(dir, '__tests__'));
  fs.writeFileSync(path.join(dir, 'specs', 'pay.md'), PAY_SPEC(opts.status));
  fs.writeFileSync(path.join(dir, 'src', 'fee.ts'), 'export function fee(n: number): number { return n + 1; }\nexport function main(): number { return fee(1); }\n');
  fs.writeFileSync(path.join(dir, '__tests__', 'fee.test.ts'), "import { fee } from '../src/fee';\nit('REQ-PAY-001.A1: a charge adds one', () => { fee(1); });\n");
  const cg = await SpecShip.init(dir);
  await cg.indexAll();
  const project: ConfluenceProject = {
    dir,
    cg,
    reindex: async () => {
      await project.cg.indexAll();
    },
    cleanup: () => {
      try {
        project.cg.close();
      } catch {
        /* already closed */
      }
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
  return project;
}

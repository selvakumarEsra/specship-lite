/**
 * Property block parsing (PROP-DOC, REQ-PROP-001).
 */
import { describe, it, expect } from 'vitest';
import { MarkdownSpecExtractor } from '../src/extraction/specs/markdown-spec-extractor';
import { lintSpecSource } from '../src/spec-lint/lint';
import { doc, goodProp, prop, req } from './helpers/property-fixtures';

const extract = (source: string) => new MarkdownSpecExtractor('specs/pay.md', source).extract();

function reqProp001A1(): void {
  const source = doc(req({ properties: [goodProp()] }));
  const result = extract(source);
  expect(result.errors.filter((e) => e.code === 'spec_missing_id')).toEqual([]);
  // The container yields no node of its own.
  expect(result.specs.some((s) => /^properties$/i.test(s.title))).toBe(false);
  expect(result.specs.map((s) => s.kind).sort()).toEqual(['acceptance', 'document', 'property', 'requirement']);
}

function reqProp001A2(): void {
  const source = doc(
    req({
      criteria: ['A transfer posts its debit.', 'An invalid transfer is rejected with an error.', 'The fee is posted.'],
      properties: [
        prop('REQ-PAY-001.P1', 'For every accepted transfer, total debits equal total credits plus the fee.', {
          kind: 'Conservation',
          target: 'src/main/java/com/bank/pay/TransferService.java:TransferService.execute',
          inputs: 'amount 0.01..1e9 at 2 dp; currency in supported set; two distinct open accounts',
          oracle: 'sum(debits) == sum(credits) + fee',
          covers: 'A1, A3',
          tags: 'business',
        }),
      ],
    })
  );
  const p = extract(source).specs.find((s) => s.id === 'REQ-PAY-001.P1')!;
  expect(p.kind).toBe('property');
  expect(p.parentId).toBe('REQ-PAY-001');
  expect(p.title).toBe('For every accepted transfer, total debits equal total credits plus the fee.');
  expect(p.metadata).toMatchObject({
    kind: 'conservation',
    target: 'src/main/java/com/bank/pay/TransferService.java:TransferService.execute',
    inputs: 'amount 0.01..1e9 at 2 dp; currency in supported set; two distinct open accounts',
    oracle: 'sum(debits) == sum(credits) + fee',
    covers: ['REQ-PAY-001.A1', 'REQ-PAY-001.A3'],
    tags: ['business'],
  });
}

function reqProp001A3(): void {
  const source = doc(req({ properties: [goodProp('REQ-GONE-009.P1')] }));
  const orphan = lintSpecSource('specs/pay.md', source).filter((f) => f.code === 'spec_orphan_acceptance_parent');
  expect(orphan).toHaveLength(1);
  expect(orphan[0]!.severity).toBe('error');
  expect(orphan[0]!.specId).toBe('REQ-GONE-009.P1');
}

function reqProp001A4(): void {
  const source = doc(
    [
      '<!-- id: REQ-PAY-001 -->',
      '## Transfers MUST balance',
      '',
      'verifies:',
      '  - __tests__/pay.test.ts:balances',
      '',
      '## Properties',
      goodProp(),
      '',
    ].join('\n')
  );
  const result = extract(source);
  expect(result.specs.filter((s) => s.kind === 'acceptance')).toEqual([]);
  const bare = lintSpecSource('specs/pay.md', source).filter((f) => f.code === 'spec_requirement_without_acceptance');
  expect(bare.map((f) => f.specId)).toEqual(['REQ-PAY-001']);
}

describe('property block parsing (REQ-PROP-001)', () => {
  it('REQ-PROP-001.A1: `## Properties` is an id-less container that yields no node', reqProp001A1);
  it('REQ-PROP-001.A2: a .P<N> bullet becomes a property node with its fields in metadata', reqProp001A2);
  it('REQ-PROP-001.A3: a .P<N> id naming an undeclared requirement is an orphan error', reqProp001A3);
  it('REQ-PROP-001.A4: a property does not count as an acceptance criterion', reqProp001A4);
});

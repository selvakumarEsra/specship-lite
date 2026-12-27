/**
 * The signal harvest (PROP-DOC, REQ-PROP-006).
 */
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { MarkdownSpecExtractor } from '../src/extraction/specs/markdown-spec-extractor';
import { harvestSignals, requirementSlice, type HarvestContext } from '../src/properties/harvest';
import { runPropertiesCli } from '../src/properties/cli';
import { doc, fakeCodeView, goodProp, req } from './helpers/property-fixtures';

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
function project(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prop-harvest-'));
  tmpDirs.push(dir);
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
  return dir;
}

function harvest(source: string, id = 'REQ-PAY-001', ctx: HarvestContext = {}) {
  const result = new MarkdownSpecExtractor('specs/pay.md', source).extract();
  return harvestSignals(requirementSlice(result, source, id)!, ctx);
}

function reqProp006A1(): void {
  const source = doc(
    req({
      prose: 'A customer MUST only move money between their own accounts.',
      criteria: [
        'A transfer above 10000 EUR is rejected with an error.',
        'At most 5 attempts per minute are accepted; the balance never goes negative.',
      ],
    })
  );
  const s = harvest(source).signals;
  const spec = s.filter((x) => x.source === 'spec').map((x) => [x.location, x.text]);
  expect(spec).toContainEqual(['REQ-PAY-001', 'only']);
  expect(spec).toContainEqual(['REQ-PAY-001.A1', '10000 EUR']);
  expect(spec).toContainEqual(['REQ-PAY-001.A2', 'At most 5 attempts']);
  expect(spec).toContainEqual(['REQ-PAY-001.A2', 'never']);
  // Spec ids are not limits.
  expect(s.some((x) => x.text === '001')).toBe(false);
  expect(s.map((x) => x.id)).toEqual(s.map((_, i) => `S${i + 1}`));
}

const SOURCES: Record<string, string> = {
  java: `@Transactional
@PreAuthorize("hasRole('TELLER')")
public Receipt execute(@NotNull @Size(max = 35) String ref, BigDecimal amount) {
  if (amount.signum() <= 0) throw new InvalidAmountException("amount");
  account.setStatus(AccountStatus.CLOSED);
  return receipts.sort(Comparator.comparing(Receipt::date));
}`,
  ts: `export function transfer(input: { amount: number; ref?: string }): Receipt {
  const parsed = z.string().max(35).parse(input.ref);
  if (input.amount <= 0) throw new Error('amount');
  return upsert(parsed);
}`,
  py: `def transfer(amount: Decimal, ref: constr(max_length=35)) -> Receipt:
    if amount <= 0:
        raise ValueError("amount")
    return Receipt(fee=amount * RATE)`,
  go: `func Transfer(amount int64, ref string) (*Receipt, error) {
	if amount <= 0 {
		return nil, fmt.Errorf("amount %d", amount)
	}
	return &Receipt{State: Posted}, nil
}`,
};

function reqProp006A2(): void {
  const view = fakeCodeView([
    { file: 'src/Pay.java', qname: 'Pay.execute', source: SOURCES.java, signature: 'Receipt execute(String ref, BigDecimal amount)' },
    { file: 'src/Pay.java', qname: 'Pay.encodeReceipt' },
    { file: 'src/Pay.java', qname: 'Pay.decodeReceipt' },
    { file: 'src/pay.ts', qname: 'transfer', source: SOURCES.ts },
    { file: 'src/pay.py', qname: 'transfer', source: SOURCES.py },
    { file: 'pay/pay.go', qname: 'Transfer', source: SOURCES.go },
    { file: 'src/api.ts', qname: 'handler', calls: ['src/pay.ts:transfer'] },
    { file: '__tests__/pay.test.ts', qname: 'balances', calls: ['src/pay.ts:transfer'] },
  ]);
  const impl = ['src/Pay.java:Pay.execute', 'src/Pay.java:Pay.encodeReceipt', 'src/pay.ts:transfer', 'src/pay.py:transfer', 'pay/pay.go:Transfer'];
  const s = harvest(doc(req({ impl })), 'REQ-PAY-001', { codeView: view }).signals;
  const sources = (loc: string) => new Set(s.filter((x) => x.location === loc).map((x) => x.source));
  const java = sources('src/Pay.java:Pay.execute');
  for (const k of ['signature', 'validation', 'state', 'money', 'ordering', 'persistence', 'security']) expect(java.has(k as never), `java ${k}`).toBe(true);
  expect(sources('src/Pay.java:Pay.encodeReceipt').has('paired')).toBe(true);
  const ts = sources('src/pay.ts:transfer');
  for (const k of ['signature', 'validation', 'money', 'persistence', 'callers', 'tests']) expect(ts.has(k as never), `ts ${k}`).toBe(true);
  const py = sources('src/pay.py:transfer');
  for (const k of ['validation', 'money']) expect(py.has(k as never), `py ${k}`).toBe(true);
  const go = sources('pay/pay.go:Transfer');
  for (const k of ['validation', 'state', 'money']) expect(go.has(k as never), `go ${k}`).toBe(true);
  // Without a view there are no code signals at all.
  expect(harvest(doc(req({ impl }))).signals.every((x) => x.source === 'spec')).toBe(true);
}

function reqProp006A3(): void {
  const dir = project({
    'specs/domain/fee-rule.md': '---\nid: DOM-PAY-001\ntitle: A fee is never refunded\ntype: rule\nparent_id: REQ-PAY-001\n---\nThe fee stays.\n',
    'specs/domain/cutoff.md': '---\nid: DOM-PAY-002\ntitle: Cut-off is 17:00\ntype: constraint\ndepends_on: REQ-PAY-001, REQ-X-002\n---\nCut-off.\n',
    'specs/domain/other.md': '---\nid: DOM-OTHER-001\ntitle: Unrelated\ntype: term\nparent_id: REQ-OTHER-001\n---\nx\n',
  });
  const source = doc(req(), 'jira_issue_REQ-PAY-001: PAY-77');
  const s = harvest(source, 'REQ-PAY-001', { projectRoot: dir }).signals;
  expect(s.filter((x) => x.source === 'domain').map((x) => x.key)).toEqual(['domain:DOM-PAY-001', 'domain:DOM-PAY-002']);
  expect(s.filter((x) => x.source === 'jira').map((x) => x.key)).toEqual(['jira:PAY-77']);
}

function reqProp006A4(): void {
  const view = fakeCodeView([{ file: 'src/pay.ts', qname: 'transfer', source: SOURCES.ts }]);
  const source = doc(req({ impl: ['src/pay.ts:transfer'], criteria: ['At most 3 retries; never twice.'], properties: [goodProp()] }));
  const a = harvest(source, 'REQ-PAY-001', { codeView: view });
  const b = harvest(source, 'REQ-PAY-001', { codeView: view });
  expect(b).toEqual(a);
  expect(new Set(a.signals.map((x) => x.key)).size).toBe(a.signals.length);
}

function reqProp006A5(): void {
  const dir = project({ 'specs/pay.md': doc(req()) });
  const missing = runPropertiesCli(['harvest', 'REQ-NOPE-404'], { projectRoot: dir });
  expect(missing.exitCode).not.toBe(0);
  expect(missing.output).toContain('REQ-NOPE-404');
  // A criterion id is not a requirement either.
  expect(runPropertiesCli(['harvest', 'REQ-PAY-001.A1'], { projectRoot: dir }).exitCode).not.toBe(0);
  const ok = runPropertiesCli(['harvest', 'REQ-PAY-001'], { projectRoot: dir });
  expect(ok.exitCode).toBe(0);
  expect(ok.output).toMatch(/^Signals for REQ-PAY-001/);
}

describe('signal harvest (REQ-PROP-006)', () => {
  it('REQ-PROP-006.A1: numbers with units or bounds and narrowing words are spec signals at their criterion', reqProp006A1);
  it('REQ-PROP-006.A2: target source yields the code signal kinds across Java, TypeScript, Python and Go', reqProp006A2);
  it('REQ-PROP-006.A3: linked domain facts and the Jira key are signals', reqProp006A3);
  it('REQ-PROP-006.A4: two harvests of the same inputs are identical', reqProp006A4);
  it('REQ-PROP-006.A5: harvesting an id that is not a requirement fails and names it', reqProp006A5);
});

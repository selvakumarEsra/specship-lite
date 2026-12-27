/**
 * Shared fixtures for the property-contract suites (PROP-DOC): a spec builder
 * and an in-memory PropertyCodeView, so the graph-backed rules can be driven
 * without indexing a project.
 */
import type { CodeSymbol, PropertyCodeView } from '../../src/properties/code-view';

export interface FakeSymbol {
  file: string;
  qname: string;
  source?: string;
  signature?: string;
  calls?: string[]; // `file:qname` of callees
}

export function fakeCodeView(symbols: FakeSymbol[]): PropertyCodeView {
  const syms: CodeSymbol[] = symbols.map((s, i) => ({
    id: `n${i}:${s.file}:${s.qname}`,
    name: s.qname.split('.').pop()!,
    qualifiedName: s.qname,
    filePath: s.file,
    kind: 'function',
    startLine: 1,
    endLine: 1,
    signature: s.signature,
  }));
  const key = (s: { file?: string; filePath?: string; qname?: string; qualifiedName?: string }) =>
    `${s.file ?? s.filePath}:${s.qname ?? s.qualifiedName}`;
  const byKey = new Map(syms.map((s) => [key(s), s]));
  const source = new Map(symbols.map((s, i) => [syms[i]!.id, s.source ?? '']));
  const callees = new Map<string, CodeSymbol[]>();
  const callers = new Map<string, CodeSymbol[]>();
  symbols.forEach((s, i) => {
    for (const c of s.calls ?? []) {
      const to = byKey.get(c);
      if (!to) continue;
      const from = syms[i]!;
      callees.set(from.id, [...(callees.get(from.id) ?? []), to]);
      callers.set(to.id, [...(callers.get(to.id) ?? []), from]);
    }
  });
  return {
    findSymbols: (file, q) => syms.filter((s) => s.filePath === file && s.qualifiedName === q),
    symbolSource: (s) => source.get(s.id) ?? '',
    siblingNames: (file) => syms.filter((s) => s.filePath === file).map((s) => s.name),
    callers: (s) => callers.get(s.id) ?? [],
    callees: (s) => callees.get(s.id) ?? [],
  };
}

export interface PropOpts {
  kind?: string;
  target?: string;
  inputs?: string;
  oracle?: string;
  covers?: string;
  tags?: string;
  model?: string;
  commands?: string;
}

export function prop(id: string, statement: string, f: PropOpts): string {
  const lines = [`<!-- id: ${id} -->`, `- ${statement}`];
  for (const k of ['kind', 'target', 'inputs', 'oracle', 'covers', 'tags', 'model', 'commands'] as const) {
    if (f[k] !== undefined) lines.push(`  ${k}: ${f[k]}`);
  }
  return lines.join('\n');
}

/** A good property for REQ-PAY-001 against src/pay.ts:transfer. */
export function goodProp(id = 'REQ-PAY-001.P1', over: PropOpts = {}): string {
  return prop(id, 'For every accepted transfer, total debits equal total credits plus the fee.', {
    kind: 'conservation',
    target: 'src/pay.ts:transfer',
    inputs: 'amount 0.01..1e9 at 2 dp; two distinct open accounts',
    oracle: 'sum(debits) == sum(credits) + fee',
    covers: 'A1',
    ...over,
  });
}

export interface ReqOpts {
  id?: string;
  title?: string;
  prose?: string;
  impl?: string[];
  criteria?: string[];
  properties?: string[];
}

export function req(o: ReqOpts = {}): string {
  const id = o.id ?? 'REQ-PAY-001';
  const parts = [`<!-- id: ${id} -->`, `## ${o.title ?? 'Transfers MUST balance'}`, ''];
  if (o.prose) parts.push(o.prose, '');
  if (o.impl && o.impl.length) parts.push('implementations:', ...o.impl.map((i) => `  - ${i}`), '');
  parts.push('verifies:', '  - __tests__/pay.test.ts:balances', '');
  parts.push('## Acceptance');
  (o.criteria ?? ['A transfer with an invalid amount is rejected with an error.']).forEach((c, i) => {
    parts.push(`<!-- id: ${id}.A${i + 1} -->`, `- ${c}`);
  });
  if (o.properties && o.properties.length) {
    parts.push('', '## Properties', ...o.properties);
  }
  parts.push('');
  return parts.join('\n');
}

export function doc(body: string, frontmatterExtra = ''): string {
  return `---\nid: PAY-DOC\ntitle: Payments\n${frontmatterExtra ? `${frontmatterExtra}\n` : ''}---\n<!-- id: PAY-DOC -->\n# Payments\n\nNon-goals: none.\n\n${body}`;
}

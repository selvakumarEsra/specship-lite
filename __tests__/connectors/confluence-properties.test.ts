/**
 * CONFL-DOC REQ-CONFL-002.P1 — whatever Markdown a spec holds, the page body
 * is well-formed storage markup. Fixed seed so a failure reproduces.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { markdownToStorage } from '../../src/connectors/confluence';

/**
 * A small well-formedness check for the subset the renderer emits: tags with
 * quoted attributes, the five XML entities, CDATA sections. Any other `<` or
 * `&`, an unbalanced or misnested tag, or an unterminated CDATA fails.
 */
function wellFormed(xml: string): boolean {
  const stack: string[] = [];
  let i = 0;
  while (i < xml.length) {
    const ch = xml[i]!;
    if (ch === '<') {
      if (xml.startsWith('<![CDATA[', i)) {
        const end = xml.indexOf(']]>', i + 9);
        if (end === -1) return false;
        i = end + 3;
        continue;
      }
      const m = /^<(\/?)([A-Za-z][\w:.-]*)((?:\s+[\w:.-]+="[^"<]*")*)\s*(\/?)>/.exec(xml.slice(i));
      if (!m) return false;
      const [whole, closing, name, attrs, selfClosing] = m;
      if (attrs && /&(?!(amp|lt|gt|quot|apos);)/.test(attrs)) return false;
      if (closing) {
        if (stack.pop() !== name) return false;
      } else if (!selfClosing) stack.push(name!);
      i += whole.length;
      continue;
    }
    if (ch === '&') {
      if (!/^&(amp|lt|gt|quot|apos);/.test(xml.slice(i))) return false;
      i = xml.indexOf(';', i) + 1;
      continue;
    }
    if (ch === '>' && xml.slice(Math.max(0, i - 2), i) === ']]') return false;
    i++;
  }
  return stack.length === 0;
}

const word = fc.stringMatching(/^[A-Za-z0-9<>&*`|[\]()#.:_ -]{0,12}$/);
const text = fc.array(fc.oneof(word, fc.constantFrom('<', '>', '&', '**', '*', '`', '|', '[', ']', '](', ']]>', '<!-- id: X -->', '&amp;', '<b>', 'a@b', '"q"')), { maxLength: 6 }).map((xs) => xs.join(' '));
const line = fc.oneof(
  text.map((t) => `## ${t}`),
  text.map((t) => `- ${t}`),
  text.map((t) => `1. ${t}`),
  fc.array(text, { minLength: 1, maxLength: 3 }).map((cells) => `| ${cells.join(' | ')} |`),
  fc.constant('| --- | --- |'),
  fc.constantFrom('```', '```ts', '~~~'),
  fc.constant('<!-- id: REQ-X-001.A1 -->'),
  fc.constant(''),
  text.map((t) => `  ${t}`),
  text,
);
const markdown = fc.array(line, { maxLength: 40 }).map((ls) => ls.join('\n'));

function reqConfl002P1(): void {
  fc.assert(
    fc.property(markdown, (md) => {
      const result = markdownToStorage(md);
      return wellFormed(result);
    }),
    { seed: 20261228, numRuns: 400 },
  );
  // The checker itself rejects what it must.
  expect(wellFormed('<p>a < b</p>')).toBe(false);
  expect(wellFormed('<p><em>x</p></em>')).toBe(false);
  expect(wellFormed('<p>a &amp; b</p>')).toBe(true);
}

describe('CONFL-DOC — storage rendering property', () => {
  it('REQ-CONFL-002.P1: every rendered page body is well-formed markup', reqConfl002P1);
});

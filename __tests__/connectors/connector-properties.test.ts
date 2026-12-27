/**
 * CONN-DOC REQ-CONN-001 properties — the host lock (P1) and token redaction
 * (P2) hold for generated inputs, with fixed seeds so a failure reproduces.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { redactSecret, resolveRequestUrl } from '../../src/connectors/http';

function sameOrigin(a: URL, b: URL): boolean {
  return a.protocol === b.protocol && a.hostname === b.hostname && a.port === b.port;
}

function occurrences(needle: string, hay: string): number {
  let n = 0;
  for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + needle.length)) n++;
  return n;
}

const segment = fc.stringMatching(/^[a-z0-9-]{1,8}$/);
const baseUrl = fc
  .record({
    scheme: fc.constantFrom('http', 'https'),
    host: fc.constantFrom('a.example', 'b.example'),
    port: fc.integer({ min: 1, max: 65535 }),
    ctx: fc.array(segment, { minLength: 0, maxLength: 2 }),
  })
  .map(({ scheme, host, port, ctx }) => `${scheme}://${host}:${port}${ctx.map((c) => `/${c}`).join('')}`);

const pathish = fc.array(fc.oneof(segment, fc.constantFrom('..', '.', '@', '%2e%2e', 'a@b.example', '')), { maxLength: 6 }).map((p) => p.join('/'));
const target = fc.oneof(
  pathish.map((p) => `/${p}`),
  pathish,
  fc.record({ scheme: fc.constantFrom('http', 'https', 'ftp', 'file', 'javascript'), host: fc.constantFrom('a.example', 'b.example', 'evil.example', 'a.example@evil.example'), port: fc.option(fc.integer({ min: 1, max: 65535 })), p: pathish })
    .map(({ scheme, host, port, p }) => `${scheme}://${host}${port ? `:${port}` : ''}/${p}`),
  pathish.map((p) => `//evil.example/${p}`),
  fc.string({ maxLength: 120 }),
);

function reqConn001P1(): void {
  fc.assert(
    fc.property(baseUrl, target, (base, t) => {
      const result = resolveRequestUrl(base, t.slice(0, 120));
      return result.refused || sameOrigin(new URL(result.url), new URL(base));
    }),
    { seed: 6001, numRuns: 2000 },
  );
}

function reqConn001P2(): void {
  const token = fc.string({ minLength: 8, maxLength: 64, unit: fc.integer({ min: 0x20, max: 0x7e }).map((c) => String.fromCharCode(c)) });
  fc.assert(
    fc.property(token, fc.array(fc.string({ maxLength: 60 }), { minLength: 1, maxLength: 4 }), (tok, parts) => {
      const input = parts.join(tok).slice(0, 300 + tok.length * 3);
      const out = redactSecret(input, [tok]);
      return occurrences(tok, out) === 0 && out.length <= input.length + 16 * occurrences(tok, input);
    }),
    { seed: 6002, numRuns: 2000 },
  );
  expect(redactSecret('Bearer abcd1234 failed', ['abcd1234'])).not.toContain('abcd1234');
}

describe('REQ-CONN-001 properties', () => {
  it('REQ-CONN-001.P1: a request goes to the configured origin or is refused', reqConn001P1);
  it('REQ-CONN-001.P2: no output contains the token', reqConn001P2);
});

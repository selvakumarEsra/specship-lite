/**
 * BASE-DOC REQ-BASE-003.P1 — GOPROXY case-escaping of a module path is
 * reversible and leaves no upper-case letter. Fixed seed so a failure
 * reproduces.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { escapeGoModulePath, unescapeGoModulePath } from '../src/nexus/check';

const CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-_~/'.split('');
const modulePath = fc.array(fc.constantFrom(...CHARS), { minLength: 1, maxLength: 60 }).map((cs) => cs.join(''));

function reqBase003P1(): void {
  fc.assert(
    fc.property(modulePath, (p) => {
      const escaped = escapeGoModulePath(p);
      return unescapeGoModulePath(escaped) === p && /^[^A-Z]*$/.test(escaped);
    }),
    { seed: 20261228, numRuns: 500 },
  );
  expect(escapeGoModulePath('github.com/BurntSushi/toml')).toBe('github.com/!burnt!sushi/toml');
}

describe('BASE-DOC — Go module path escaping property', () => {
  it('REQ-BASE-003.P1: escaping a Go module path is reversible and leaves no upper-case letter', reqBase003P1);
});

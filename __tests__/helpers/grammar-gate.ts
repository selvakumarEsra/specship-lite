/**
 * Grammar gate for tests (REQ-LITE-008).
 *
 * SpecShip-lite vendors only six tree-sitter grammars (Java, TypeScript, TSX,
 * JavaScript/JSX, Python, Go). The extractors for every other language stay in
 * `src/extraction/languages/` — re-enabling one is just vendoring its wasm — so
 * their tests are gated rather than deleted: they skip while the grammar is
 * absent and run again automatically once it is vendored.
 */
import { describe, it } from 'vitest';
import { isLanguageSupported } from '../../src/extraction/grammars';
import type { Language } from '../../src/types';

/** True when every listed language has a vendored grammar. */
export function hasGrammar(...langs: Language[]): boolean {
  return langs.every((l) => isLanguageSupported(l));
}

/** `describe` that skips unless every listed language's grammar is vendored. */
export function describeIfGrammar(...langs: Language[]) {
  return describe.skipIf(!hasGrammar(...langs));
}

/** `it` that skips unless every listed language's grammar is vendored. */
export function itIfGrammar(...langs: Language[]) {
  return it.skipIf(!hasGrammar(...langs));
}

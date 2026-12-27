/**
 * Counterexample pins (PEVID-DOC, REQ-PEVID-008.A1 / A2).
 *
 * A falsified property's shrunk input is pinned beside the requirement's
 * ledger, in `specs/ledgers/<REQ-ID>.pins.yaml`, with the snippet that replays
 * it in the property's framework. The property body lives in the user's test,
 * so SpecShip records the pin and hands the snippet to the agent; it does not
 * edit the test.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as YAML from 'yaml';
import type { PropertyFramework } from '../catalog';
import { LEDGER_DIR } from '../ledger';
import { propertyTestName } from '../plan';

export interface Pin {
  property: string;
  framework: PropertyFramework;
  seed: string | null;
  path: string | null;
  counterexample: string;
  commit: string | null;
  snippet: string;
  pinnedAt: string;
}

export function pinsPath(projectRoot: string, requirementId: string): string {
  return path.join(projectRoot, LEDGER_DIR, `${requirementId}.pins.yaml`);
}

/** The arguments inside a Hypothesis `test_x(a=1, b=2)` call. */
function callArgs(call: string): string {
  const open = call.indexOf('(');
  const close = call.lastIndexOf(')');
  return open !== -1 && close > open ? call.slice(open + 1, close).trim() : call;
}

/** The snippet that replays a counterexample in its framework (REQ-PEVID-008.A1). */
export function pinSnippet(
  propertyId: string,
  framework: PropertyFramework,
  run: { seed: string | null; path?: string | null; counterexample: string },
): string {
  const name = propertyTestName(propertyId, framework);
  switch (framework) {
    case 'fast-check':
      return `fc.assert(property, { examples: [${run.counterexample}] }); // replay: { seed: ${run.seed ?? 'unknown'}, path: ${JSON.stringify(run.path ?? '')}, endOnFailure: true }`;
    case 'jqwik':
      return `@Property(seed = "${run.seed ?? ''}") // ${name}, shrunk sample: ${run.counterexample}`;
    case 'Hypothesis':
      return `@example(${callArgs(run.counterexample)})  # on ${name}${run.seed ? `; seed ${run.seed}` : ''}`;
    case 'rapid':
      return `go test -run '^${name}$' -rapid.seed=${run.seed ?? ''}  # draws: ${run.counterexample}`;
    default:
      return `counterexample ${run.counterexample} (seed ${run.seed ?? 'unknown'})`;
  }
}

interface PinsDoc {
  requirement?: string;
  pins?: Pin[];
}

/**
 * Pin a counterexample (REQ-PEVID-008.A1 / A2). The same property and
 * counterexample is kept once; existing entries are never dropped. Returns
 * the file path, and whether a new entry was added.
 */
export function pinCounterexample(
  projectRoot: string,
  requirementId: string,
  pin: Omit<Pin, 'snippet' | 'pinnedAt'> & { pinnedAt?: string },
): { file: string; added: boolean } {
  const file = pinsPath(projectRoot, requirementId);
  let doc: PinsDoc = {};
  if (fs.existsSync(file)) {
    try {
      doc = (YAML.parse(fs.readFileSync(file, 'utf-8')) as PinsDoc | null) ?? {};
    } catch {
      throw new Error(`${path.relative(projectRoot, file)} is not valid YAML; fix it before new pins are added`);
    }
  }
  const pins = Array.isArray(doc.pins) ? doc.pins : [];
  if (pins.some((p) => p.property === pin.property && p.counterexample === pin.counterexample)) return { file, added: false };
  pins.push({
    property: pin.property,
    framework: pin.framework,
    seed: pin.seed,
    path: pin.path,
    counterexample: pin.counterexample,
    commit: pin.commit,
    snippet: pinSnippet(pin.property, pin.framework, pin),
    pinnedAt: pin.pinnedAt ?? new Date().toISOString(),
  });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, YAML.stringify({ ...doc, requirement: requirementId, pins }));
  return { file, added: true };
}

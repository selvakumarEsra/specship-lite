/**
 * Evidence output (PEVID-DOC, REQ-PEVID-005.A3 / REQ-PEVID-008.A3).
 *
 * One line per property with its result and measures, the reasons for any
 * result but `held`, the pinned snippets, the surviving mutants as work for
 * the agent, and the `PROPERTY_EVIDENCE_RESULT=` marker a build run routes on.
 */
import type { EvidenceReport, PropertyEvidence } from './tier';
import type { Mutant } from './mutants';

const pct = (x: number | null | undefined): string => (x === null || x === undefined ? 'n/a' : `${Math.round(x * 1000) / 10}%`);

function describeMutant(m: Mutant): string {
  const change =
    m.original !== undefined && m.replacement !== undefined
      ? `\`${m.original.replace(/\s+/g, ' ')}\` → \`${m.replacement.replace(/\s+/g, ' ')}\``
      : m.replacement !== undefined
        ? `→ \`${m.replacement.replace(/\s+/g, ' ')}\``
        : (m.description ?? 'mutated');
  return `${m.file}:${m.line} ${m.mutator}: ${change} (${m.toolStatus})`;
}

/** The surviving mutants of one property, as work for the agent (REQ-PEVID-008.A3). */
export function survivorWork(p: PropertyEvidence): string[] {
  if (!p.survivors.length) return [];
  return [
    `SURVIVING_MUTANTS_BEGIN ${p.propertyId}`,
    `No test tied to ${p.propertyId} noticed these changes to ${p.target}. For each one, strengthen the oracle, add a property, or pin an example test that kills it:`,
    ...p.survivors.map((m) => `- ${describeMutant(m)}`),
    `SURVIVING_MUTANTS_END ${p.propertyId}`,
  ];
}

function measures(p: PropertyEvidence): string {
  const parts: string[] = [];
  if (p.run) {
    parts.push(`tries ${p.run.tries ?? '?'}`);
    if (p.run.discards !== null) parts.push(`discards ${p.run.discards}`);
    if (p.run.seed !== null) parts.push(`seed ${p.run.seed}`);
  }
  if (p.reach) parts.push(`reach ${pct(p.reach.value)}${p.reach.total ? ` (${p.reach.covered}/${p.reach.total} ${p.reach.basis})` : ''}`);
  if (p.bite) parts.push(`bite ${pct(p.bite.value)} (${p.bite.killed} killed, ${p.bite.survived} survived${p.bite.partial ? `, ${p.bite.partial} partial` : ''})`);
  return parts.join(', ');
}

export function formatEvidence(report: EvidenceReport): string {
  const lines: string[] = [];
  const limit = report.timeLimitMs !== null ? ` of ${Math.round(report.timeLimitMs / 1000)}s` : '';
  lines.push(
    `Property evidence — ${report.tier} tier: ${report.tries} tries, seed ${report.seed}${report.tier === 'nightly' ? ' (random, recorded)' : ' (fixed per commit)'}, stack ${report.stack}, ${(report.elapsedMs / 1000).toFixed(1)}s${limit}${report.failFirst ? ' — fail-first run' : ''}`,
  );
  if (report.mutation) {
    lines.push(report.mutation.error ? `  mutation: ${report.mutation.error}` : `  mutation: ${report.mutation.reportPath ?? 'report read'}`);
  }
  for (const p of report.properties) {
    lines.push(`  ${p.result.toUpperCase().padEnd(9)} ${p.propertyId}  ${measures(p)}`);
    for (const r of p.reasons) lines.push(`            - ${r}`);
    for (const n of p.notes) lines.push(`            · ${n}`);
    if (p.pin) lines.push(`            pinned in ${p.pin.file}: ${p.pin.snippet}`);
  }
  for (const p of report.properties) lines.push(...survivorWork(p));
  if (report.failFirst) lines.push(`PROPERTY_FAIL_FIRST=${report.properties.some((p) => p.passedFirst === true) ? 'vacuous' : 'ok'}`);
  else lines.push(`PROPERTY_EVIDENCE_RESULT=${report.result}`);
  return lines.join('\n');
}

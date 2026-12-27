/**
 * CLI glue for property evidence (PEVID-DOC, REQ-PEVID-005 / 007): opens the
 * index as a code view (for target line ranges) when the caller has none, and
 * runs a tier.
 */
import { openIndexCodeView } from '../open-index';
import type { PropertyCodeView } from '../code-view';
import type { EvidenceTier } from './budgets';
import { runPropertyEvidence, type EvidenceReport } from './tier';

export async function runEvidenceTier(options: {
  projectPath: string;
  tier: EvidenceTier;
  requirementIds?: string[];
  changedFiles?: string[];
  failFirst?: boolean;
  mutationReport?: string;
  codeView?: PropertyCodeView | null;
}): Promise<EvidenceReport> {
  const opened = options.codeView === undefined ? await openIndexCodeView(options.projectPath) : null;
  try {
    return runPropertyEvidence({
      projectRoot: options.projectPath,
      tier: options.tier,
      requirementIds: options.requirementIds,
      changedFiles: options.changedFiles,
      failFirst: options.failFirst,
      mutationReport: options.mutationReport,
      codeView: options.codeView !== undefined ? options.codeView : (opened?.view ?? null),
    });
  } finally {
    opened?.close();
  }
}

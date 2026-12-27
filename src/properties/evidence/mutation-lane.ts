/**
 * The mutation report for the full tier (PEVID-DOC, REQ-PEVID-007.A2 / A3).
 *
 * Mutation never runs on a developer's machine: only the full tier calls this.
 * It reads the report named with `--mutation-report`, or runs the stack's
 * mutation lane (PIT, StrykerJS, mutmut, gremlins) within the tier's time
 * limit and reads the lane's output. A report that cannot be produced or read
 * is an error the scorer turns into `unrun`, never into a pass.
 */
import * as fs from 'fs';
import * as path from 'path';
import type { StackRunner } from '../../stacks/runners';
import type { EvidenceExec } from './lane';
import { parseMutationReportAny, type Mutant } from './mutants';

export interface MutationLoad {
  mutants?: Mutant[];
  error?: string;
  reportPath?: string;
  /** True when the tool was stopped by the time limit. */
  timedOut?: boolean;
}

export function loadMutants(options: {
  projectRoot: string;
  runner: StackRunner | null;
  /** A report already written (project-relative or absolute). */
  report?: string;
  exec: EvidenceExec;
  timeLimitMs: number | null;
}): MutationLoad {
  const root = options.projectRoot;
  let reportPath: string;
  let timedOut = false;
  if (options.report) {
    reportPath = path.resolve(root, options.report);
  } else {
    const lane = options.runner?.lanes.mutation;
    if (!lane || !lane.output) return { error: 'this stack has no mutation lane' };
    reportPath = path.join(root, lane.output);
    fs.rmSync(reportPath, { force: true });
    const r = options.exec(lane.argv, root, options.timeLimitMs !== null ? { timeoutMs: options.timeLimitMs } : {});
    if (r.notFound) return { error: `${lane.argv[0]} could not be started (${lane.tools.join(', ')} not installed)`, reportPath };
    timedOut = r.timedOut;
  }
  if (!fs.existsSync(reportPath) || fs.statSync(reportPath).isDirectory()) {
    return {
      error: `no mutation report at ${path.relative(root, reportPath) || reportPath}${timedOut ? ' (the mutation run hit its time limit)' : ''}` +
        (options.runner?.id === 'python' ? '; convert mutmut results to mutation-testing-elements JSON and pass --mutation-report' : ''),
      reportPath,
      timedOut,
    };
  }
  try {
    return { mutants: parseMutationReportAny(fs.readFileSync(reportPath, 'utf-8')), reportPath, timedOut };
  } catch (err) {
    return { error: `mutation report unreadable: ${err instanceof Error ? err.message : String(err)}`, reportPath, timedOut };
  }
}

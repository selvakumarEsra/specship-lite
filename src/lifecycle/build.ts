/**
 * `specship build <REQ>` (GATE-DOC, REQ-GATE-004.A4, REQ-GATE-005): stages 5
 * to 12. Requires approval 1 (or a small change whose plan stays inside the
 * linked files), moves the work state to `building` and starts the bundled
 * `specship-build` workflow in a worktree. The workflow itself runs the stages;
 * this module owns the state and the sizing decision.
 */

import * as fs from 'fs';
import { assessPlanScope } from '../spec-quality/plan-scope';
import { findRequirement } from '../guard/spec-lookup';
import { currentPerson, hasApproval, readWorkState, transitionWorkState, type WorkState } from '../guard/work-state';

export const BUILD_WORKFLOW = 'specship-build';

export interface BuildStartInput {
  runId: string;
  branchName: string;
  inputs: Record<string, string>;
}

export interface BuildOptions {
  projectRoot: string;
  requirement: string;
  planFile?: string;
  runId: string;
  /** Starts the workflow; resolves with the run's status. */
  startWorkflow: (input: BuildStartInput) => Promise<{ status: string }>;
}

export interface BuildResult {
  ok: boolean;
  state: WorkState;
  status?: string;
  lines: string[];
}

/** Branch name carrying the Jira key, so Jira's development panel links it. */
export function buildBranchName(requirement: string, jiraKey: string | undefined, runId: string): string {
  const req = requirement.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  return `feature/${jiraKey ? `${jiraKey}-` : ''}${req}-${runId.slice(0, 6)}`;
}

/**
 * Change sizing (design "Change sizing"): one requirement, at most three
 * criteria and a plan inside its linked files skips approval 1.
 */
export function smallChangeDecision(projectRoot: string, requirement: string, planText: string): { small: boolean; reasons: string[] } {
  const info = findRequirement(projectRoot, requirement);
  if (!info) return { small: false, reasons: [`${requirement} was not found under specs/`] };
  const r = assessPlanScope({
    planText,
    implementationFiles: [...info.implementationFiles, ...info.testFiles],
    criteriaCount: info.criteria.length,
    optIn: true,
    specFile: info.file,
  });
  return { small: r.autoApprove, reasons: r.reasons };
}

/** A requirement id is a plain token; it reaches the workflow's shell steps as `$INPUT.SPEC_ID`. */
const REQUIREMENT_ID = /^[A-Za-z][A-Za-z0-9_.-]*$/;

export async function runBuild(opts: BuildOptions): Promise<BuildResult> {
  const state = readWorkState(opts.projectRoot);
  if (!REQUIREMENT_ID.test(opts.requirement)) {
    return { ok: false, state, lines: [`"${opts.requirement}" is not a requirement id (e.g. REQ-PAY-001).`] };
  }
  const info = findRequirement(opts.projectRoot, opts.requirement);
  if (!info) {
    return { ok: false, state, lines: [`${opts.requirement} was not found under specs/. Write and approve the spec first (/specship:start).`] };
  }
  let command: 'build' | 'build-small';
  const patch: Partial<WorkState> = {};
  if (state.state === 'approved' && hasApproval(state, 1)) {
    if (state.requirement && state.requirement !== opts.requirement) {
      return { ok: false, state, lines: [`Approval 1 is for ${state.requirement}, not ${opts.requirement}.`] };
    }
    command = 'build';
  } else if (state.state === 'speccing' && opts.planFile) {
    const plan = fs.readFileSync(opts.planFile, 'utf-8');
    const size = smallChangeDecision(opts.projectRoot, opts.requirement, plan);
    if (!size.small) {
      return {
        ok: false,
        state,
        lines: [`This is not a small change, so approval 1 is needed: specship approve --spec ${opts.requirement}`, ...size.reasons.map((r) => `  - ${r}`)],
      };
    }
    command = 'build-small';
    patch.approvals = [
      ...state.approvals.filter((a) => a.stage !== 1),
      { stage: 1, by: currentPerson(opts.projectRoot), at: new Date().toISOString(), auto: `small change: ${size.reasons.join('; ') || 'plan inside the linked files'}` },
    ];
  } else {
    return {
      ok: false,
      state,
      lines: [
        `Cannot build from "${state.state}": approval 1 is required. The developer runs \`specship approve --spec ${opts.requirement}\` in their terminal` +
          ' (or pass --plan-file for a small change).',
      ],
    };
  }

  const jiraKey = info.jiraKey ?? state.ticket?.key;
  const branchName = buildBranchName(opts.requirement, jiraKey, opts.runId);
  const next = transitionWorkState(opts.projectRoot, command, {
    ...patch,
    requirement: opts.requirement,
    runId: opts.runId,
    branch: branchName,
    stage: 'tests-first',
    planFiles: [...new Set([...info.implementationFiles, ...info.testFiles, info.file])],
    scopeExpansion: [],
  });
  const result = await opts.startWorkflow({
    runId: opts.runId,
    branchName,
    inputs: { SPEC_ID: opts.requirement, JIRA_KEY: jiraKey ?? '', SPEC_TITLE: info.title },
  });
  const after = readWorkState(opts.projectRoot);
  const lines = [`Build run ${opts.runId} for ${opts.requirement} on ${branchName}: ${result.status}.`];
  if (result.status === 'paused' && after.state === 'awaiting-final') {
    lines.push('The report is ready. Review the diff and the report, then approve in your terminal: specship approve  (or specship reject --reason "…")');
  } else if (result.status === 'failed') {
    lines.push(`A stage failed; the worktree and artifacts are kept. Inspect with \`specship workflow runs\`, then \`specship workflow resume ${opts.runId}\`.`);
  }
  return { ok: result.status !== 'failed', state: after.state === next.state ? next : after, status: result.status, lines };
}

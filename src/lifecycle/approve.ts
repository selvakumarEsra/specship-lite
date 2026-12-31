/**
 * Approvals and the bypass (GATE-DOC, REQ-GATE-004; GUARD-DOC, REQ-GUARD-007,
 * REQ-GUARD-012). Recorded only by the CLI in the developer's terminal: each
 * refuses when the environment says an agent's shell is running it, and the
 * guard hook denies the same commands on the agent's shell tool (G8).
 */

import { isAgentShell } from '../activation/hook-output';
import { appendGuardEvent } from '../guard/events';
import {
  currentPerson,
  hasApproval,
  patchWorkState,
  readWorkState,
  transitionWorkState,
  type WorkState,
} from '../guard/work-state';

/** Non-null (the refusal) when an agent's shell runs this process (REQ-GATE-004.A3). */
export function refuseInsideAgent(command: string, env: NodeJS.ProcessEnv = process.env): string | null {
  if (!isAgentShell(env)) return null;
  return (
    `specship ${command} refused: it is running inside a coding agent's shell. Approvals, rejections and bypasses are ` +
    `recorded only by the developer running \`specship ${command}\` in their own terminal (SpecShip guard G8).`
  );
}

export interface ReadinessCheck {
  ready: boolean;
  /** Human-readable findings when not ready. */
  findings: string[];
  /** Lines listing what the spec states and the ticket does not (REQ-DEPTH-014). */
  confirm?: string[];
  /** How many values that list holds. Approval 1 needs them acknowledged. */
  confirmCount?: number;
}

export interface ApproveOptions {
  /** The developer has checked the values the ticket does not state (`--confirm-values`). */
  confirmValues?: boolean;
  projectRoot: string;
  spec?: string;
  comment?: string;
  env?: NodeJS.ProcessEnv;
  /** The spec gate (`specship ready`); injected so tests can stub it. */
  readiness: (projectRoot: string, requirement: string) => ReadinessCheck;
}

export type ApproveResult =
  | { ok: true; stage: 1; state: WorkState; lines: string[] }
  | { ok: true; stage: 2; state: WorkState; runId?: string; lines: string[] }
  | { ok: false; lines: string[] };

/** Record approval 1 or 2 depending on the work state (REQ-GATE-004.A1/A2). */
export function recordApproval(opts: ApproveOptions): ApproveResult {
  const env = opts.env ?? process.env;
  const refusal = refuseInsideAgent('approve', env);
  if (refusal) return { ok: false, lines: [refusal] };
  const state = readWorkState(opts.projectRoot);
  const by = currentPerson(opts.projectRoot);
  const at = new Date().toISOString();

  if (state.state === 'speccing') {
    const requirement = opts.spec ?? state.requirement;
    if (!requirement) {
      return { ok: false, lines: ['Approval 1 needs the requirement: specship approve --spec <REQ>.'] };
    }
    const r = opts.readiness(opts.projectRoot, requirement);
    if (!r.ready) {
      return { ok: false, lines: [`${requirement} is not ready, so approval 1 was not recorded:`, ...r.findings.map((f) => `  - ${f}`)] };
    }
    // Whoever wrote the spec chose these values; only a person can say they are right (REQ-DEPTH-014).
    const toConfirm = r.confirmCount ?? 0;
    if (toConfirm > 0 && !opts.confirmValues) {
      return {
        ok: false,
        lines: [
          `${requirement} states ${toConfirm} value(s) that the ticket does not, so approval 1 was not recorded:`,
          ...(r.confirm ?? []),
          `Check each one against what the business wants. To approve with them: specship approve --spec ${requirement} --confirm-values`,
        ],
      };
    }
    const next = transitionWorkState(opts.projectRoot, 'approve-spec', {
      requirement,
      approvals: [
        ...state.approvals.filter((a) => a.stage !== 1),
        { stage: 1, by, at, ...(opts.comment ? { comment: opts.comment } : {}), ...(toConfirm > 0 ? { confirmedValues: toConfirm } : {}) },
      ],
      stage: 'approved',
    });
    return {
      ok: true,
      stage: 1,
      state: next,
      lines: [
        `Approval 1 recorded for ${requirement} by ${by}${toConfirm > 0 ? `, with ${toConfirm} value(s) confirmed that the ticket does not state` : ''}. Next: /specship:build ${requirement}`,
        ...(r.confirm ?? []),
      ],
    };
  }

  if (state.state === 'awaiting-final') {
    const next = patchWorkState(opts.projectRoot, {
      approvals: [...state.approvals.filter((a) => a.stage !== 2), { stage: 2, by, at, ...(opts.comment ? { comment: opts.comment } : {}) }],
    });
    return {
      ok: true,
      stage: 2,
      state: next,
      runId: state.runId,
      lines: [`Approval 2 recorded for ${state.requirement ?? 'the change'} by ${by}. Resuming the build run for stage 12 (pull request).`],
    };
  }

  return {
    ok: false,
    lines: [
      `Nothing to approve: the work state is "${state.state}". Approval 1 is given in "speccing" (after \`specship ready\`), ` +
        'approval 2 in "awaiting-final" (after the report).',
    ],
  };
}

/** Reject at approval 2: back to `building` with the reason. */
export function recordRejection(opts: { projectRoot: string; reason: string; env?: NodeJS.ProcessEnv }): { ok: boolean; runId?: string; lines: string[] } {
  const refusal = refuseInsideAgent('reject', opts.env ?? process.env);
  if (refusal) return { ok: false, lines: [refusal] };
  const state = readWorkState(opts.projectRoot);
  if (state.state !== 'awaiting-final') {
    return { ok: false, lines: [`Nothing to reject: the work state is "${state.state}"; rejection applies at approval 2.`] };
  }
  if (!opts.reason.trim()) return { ok: false, lines: ['A rejection needs a reason: specship reject --reason "…".'] };
  transitionWorkState(opts.projectRoot, 'reject-final', { stage: 'revising' });
  return { ok: true, runId: state.runId, lines: [`Approval 2 rejected: ${opts.reason}. The build run revises with this reason.`] };
}

/** `specship bypass --reason` (REQ-GUARD-012.A4): one commit through layers 2 and 3. */
export function recordBypass(opts: { projectRoot: string; reason: string; env?: NodeJS.ProcessEnv }): { ok: boolean; lines: string[] } {
  const refusal = refuseInsideAgent('bypass', opts.env ?? process.env);
  if (refusal) return { ok: false, lines: [refusal] };
  const reason = opts.reason.trim();
  if (!reason) return { ok: false, lines: ['A bypass needs a reason: specship bypass --reason "hotfix INC-123".'] };
  const state = readWorkState(opts.projectRoot);
  const at = new Date().toISOString();
  patchWorkState(opts.projectRoot, { bypasses: [...state.bypasses, { reason, at, by: currentPerson(opts.projectRoot) }] });
  appendGuardEvent(opts.projectRoot, { type: 'bypass', state: state.state });
  return {
    ok: true,
    lines: [
      `Bypass recorded: "${reason}". One commit may now pass layers 2 and 3; it is listed on the pull request, and Jenkins (layer 4) still runs.`,
    ],
  };
}

export { hasApproval };

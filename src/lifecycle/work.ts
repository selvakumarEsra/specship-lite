/**
 * `specship work` (GATE-DOC, REQ-GATE-007) — the status door: my ticket, its
 * state and stage, approvals, the pull request and its review/build status,
 * edits outside the plan, drifted links and unsent metrics. Also the report
 * step of the build workflow (`specship work report`), which stores the
 * quality report summary for approval 2 and the pull request.
 */

import { readWorkState, transitionWorkState, type WorkState } from '../guard/work-state';

/** The pull request's review and build status, read from Bitbucket. */
export interface PullRequestReview {
  approvals: number;
  state: string;
  builds: { successful: number; failed: number; inProgress: number };
  canMerge?: boolean;
}

export interface WorkStatus {
  state: WorkState['state'];
  stage?: string;
  ticket?: WorkState['ticket'];
  requirement?: string;
  runId?: string;
  branch?: string;
  approvals: WorkState['approvals'];
  scopeExpansion: string[];
  bypasses: WorkState['bypasses'];
  pullRequest?: WorkState['pullRequest'] & { review?: PullRequestReview };
  /** null = no store to count from. */
  driftedLinks: number | null;
  unsentEvents: number | null;
}

export interface WorkStatusInput {
  projectRoot: string;
  driftedLinks: number | null;
  unsentEvents: number | null;
  review?: PullRequestReview;
}

export function buildWorkStatus(input: WorkStatusInput): WorkStatus {
  const s = readWorkState(input.projectRoot);
  return {
    state: s.state,
    stage: s.stage,
    ticket: s.ticket,
    requirement: s.requirement,
    runId: s.runId,
    branch: s.branch,
    approvals: s.approvals,
    scopeExpansion: s.scopeExpansion,
    bypasses: s.bypasses,
    pullRequest: s.pullRequest ? { ...s.pullRequest, ...(input.review ? { review: input.review } : {}) } : undefined,
    driftedLinks: input.driftedLinks,
    unsentEvents: input.unsentEvents,
  };
}

export function formatWorkStatus(w: WorkStatus): string[] {
  const lines: string[] = [];
  const ticket = w.ticket?.key ? `${w.ticket.key}${w.ticket.summary ? ` — ${w.ticket.summary}` : ''}` : w.ticket?.text ? `"${w.ticket.text.slice(0, 80)}"` : 'none';
  lines.push(`Ticket:       ${ticket}`);
  lines.push(`Requirement:  ${w.requirement ?? 'none'}`);
  lines.push(`State:        ${w.state}${w.stage ? ` (stage: ${w.stage})` : ''}`);
  if (w.branch) lines.push(`Branch:       ${w.branch}${w.runId ? ` (run ${w.runId})` : ''}`);
  const approvals = w.approvals.length
    ? w.approvals.map((a) => `approval ${a.stage} by ${a.by}${a.auto ? ` (automatic: ${a.auto})` : ''}`).join('; ')
    : 'none';
  lines.push(`Approvals:    ${approvals}`);
  if (w.pullRequest) {
    const r = w.pullRequest.review;
    lines.push(
      `Pull request: ${w.pullRequest.url}` +
        (r ? ` — ${r.state}, ${r.approvals} approval(s), builds ${r.builds.successful} ok / ${r.builds.failed} failed / ${r.builds.inProgress} running${r.canMerge === undefined ? '' : r.canMerge ? ', mergeable' : ', merge blocked'}` : ''),
    );
  }
  lines.push(`Outside plan: ${w.scopeExpansion.length ? w.scopeExpansion.join(', ') : 'none'}`);
  if (w.bypasses.length) lines.push(`Bypasses:     ${w.bypasses.map((b) => `${b.at}: ${b.reason}`).join('; ')}`);
  lines.push(`Drifted links: ${w.driftedLinks === null ? 'unavailable (no index)' : w.driftedLinks}`);
  lines.push(`Unsent metrics: ${w.unsentEvents === null ? 'unavailable (no store)' : w.unsentEvents}`);
  return lines;
}

/** A short markdown summary of a run's quality report payload. */
export function summarizeReport(payload: Record<string, unknown>, scopeExpansion: string[] = []): string {
  const lines: string[] = [];
  lines.push(`- Run \`${String(payload.run_id ?? '')}\` (${String(payload.workflow ?? '')}): ${String(payload.run_status ?? 'unknown')}`);
  if (payload.requirement) lines.push(`- Requirement: ${String(payload.requirement)}${payload.jira ? ` · Jira ${String(payload.jira)}` : ''}`);
  const stages = Array.isArray(payload.stages) ? (payload.stages as Array<Record<string, unknown>>) : [];
  if (stages.length) {
    lines.push(`- Stages: ${stages.map((s) => `${String(s.id)} ${String(s.status ?? '?')}${Number(s.attempts) > 1 ? ` ×${Number(s.attempts)}` : ''}`).join(', ')}`);
  }
  const a = payload.approvals as Record<string, number> | undefined;
  if (a) lines.push(`- Approvals so far: ${a.human ?? 0} human, ${a.auto ?? 0} automatic, ${a.rejections ?? 0} rejection(s)`);
  const ex = (payload.tests as { example?: Record<string, unknown> } | undefined)?.example;
  lines.push(
    ex
      ? `- Tests: ${Number(ex.passed)}/${Number(ex.total)} passed, ${Number(ex.failed)} failed, ${Number(ex.skipped)} skipped (${String(ex.format)})`
      : '- Tests: no test report was read',
  );
  lines.push(`- Edits outside the plan: ${scopeExpansion.length ? scopeExpansion.map((p) => `\`${p}\``).join(', ') : 'none'}`);
  return lines.join('\n');
}

/** Stage 10: store the summary and move to `awaiting-final` (REQ-GATE-005.A3). */
export function recordReport(projectRoot: string, summary: string): WorkState {
  return transitionWorkState(projectRoot, 'report', { reportSummary: summary, stage: 'approval-2' });
}

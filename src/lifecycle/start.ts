/**
 * `specship start <JIRA-KEY or text>` (GATE-DOC, REQ-GATE-003): stage 1 —
 * intake. Fetches the Jira issue when the argument is a key and Jira is
 * reachable, sizes the change, records the ticket and moves the work state to
 * `speccing`. Drafting the spec (stage 2) is the `spec-author` skill's job in
 * the interactive session; this command only opens the ticket.
 */

import { AUTHORING_STEPS, SPEC_TEMPLATE } from '../spec-depth/template';
import { readWorkState, transitionWorkState, type WorkState } from '../guard/work-state';

export const JIRA_KEY = /^[A-Z][A-Z0-9]+-\d+$/;

export interface StartIssueSource {
  getIssue(key: string): Promise<{ issue: { key: string; summary: string; issueType: string; description?: string } }>;
}

export interface StartOptions {
  projectRoot: string;
  arg: string;
  /** Requirement id when the spec already exists. */
  requirement?: string;
  /** Jira client factory; null/throwing = Jira not configured. */
  jira?: () => StartIssueSource | null;
  branch?: string;
}

export interface StartResult {
  ok: boolean;
  state: WorkState;
  lines: string[];
}

/** A rough size from the issue text: the number of bullet or numbered lines. */
export function sizeFromText(text: string): 'small' | 'large' {
  const items = text.split('\n').filter((l) => /^\s*([-*]|\d+[.)])\s+/.test(l)).length;
  return items <= 3 && text.length < 1500 ? 'small' : 'large';
}

export async function runStart(opts: StartOptions): Promise<StartResult> {
  const current = readWorkState(opts.projectRoot);
  if (current.state === 'building' || current.state === 'awaiting-final') {
    return {
      ok: false,
      state: current,
      lines: [
        `${current.requirement ?? 'A requirement'} is ${current.state === 'building' ? 'being built' : 'waiting for approval 2'} — finish it ` +
          '(or `specship work reset` to abandon it) before starting another ticket.',
      ],
    };
  }

  const arg = opts.arg.trim();
  const lines: string[] = [];
  let ticket: WorkState['ticket'];
  if (JIRA_KEY.test(arg)) {
    let source: StartIssueSource | null = null;
    let why = 'Jira is not configured (run "specship connect jira")';
    try {
      source = opts.jira ? opts.jira() : null;
    } catch (err) {
      why = err instanceof Error ? err.message : String(err);
      source = null;
    }
    if (source) {
      try {
        const { issue } = await source.getIssue(arg);
        ticket = { key: issue.key, summary: issue.summary, type: issue.issueType, text: issue.description ?? '', fetched: true };
        lines.push(`Fetched ${issue.key} (${issue.issueType}): ${issue.summary}`);
      } catch (err) {
        why = err instanceof Error ? err.message : String(err);
      }
    }
    if (!ticket) {
      ticket = { key: arg, fetched: false, note: why };
      lines.push(`Recorded ${arg}; the issue was not fetched: ${why}.`);
    }
  } else {
    ticket = { text: arg, fetched: false, note: 'free text — no Jira key given' };
    lines.push('Recorded the request as free text; no Jira issue was fetched.');
  }

  const size = sizeFromText(`${ticket.summary ?? ''}\n${ticket.text ?? ''}`);
  const state = transitionWorkState(opts.projectRoot, 'start', {
    ticket,
    requirement: opts.requirement,
    stage: 'speccing',
    branch: opts.branch,
  });
  const req = opts.requirement ?? '<REQ>';
  lines.push(
    `State: speccing (size: ${size}${size === 'small' ? ' — a plan inside the linked files may skip approval 1 with `specship build --plan-file`' : ''}).`,
    'Next:',
    `  1. Draft the spec with the spec-author skill under specs/ — intent, rules, data, examples, criteria and properties${ticket.key ? `, with \`jira_issue: ${ticket.key}\` in the frontmatter` : ''}.`,
    `  2. Run the spec gate: specship ready ${req}`,
    `  3. The developer approves in their terminal: specship approve --spec ${req}`,
    `  4. Then: /specship:build ${req}`,
    '',
    AUTHORING_STEPS,
    '',
    'Spec template:',
    SPEC_TEMPLATE,
  );
  return { ok: true, state, lines };
}

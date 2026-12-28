/**
 * Install-time defaults for the questions `specship install` no longer asks
 * (SLIM-DOC, REQ-SLIM-003).
 *
 * An interactive install asks exactly one question — where to write the config.
 * The initial index has a sensible default, so it is applied without prompting
 * and NAMED in the closing summary together with the flag that opts out
 * (REQ-SLIM-003.A2) — nothing may happen invisibly. SpecShip-lite has no
 * status line and no permissions list (Gemini CLI's read-only auto-allow is
 * the `--trust` policy, on by default).
 *
 * Pure on purpose: the policy is unit-tested here, independently of clack and
 * of a TTY.
 */

/** What the install actually did about the project index. */
export type IndexOutcome =
  /** The project was indexed. */
  | 'indexed'
  /** No index was built (`--skip-index`, already indexed, or not a project). */
  | 'skipped';

export interface InstallDefaultsSummaryInput {
  index: IndexOutcome;
  /** False when `--skip-index` decided it — not a default. */
  indexDefaulted: boolean;
}

/**
 * The closing summary lines (REQ-SLIM-003.A2). One line per decision that was
 * both DEFAULTED and observable, each naming its opt-out flag. A decision the
 * user made explicitly with a flag is not echoed — they already know.
 */
export function describeInstallDefaults(input: InstallDefaultsSummaryInput): string[] {
  const lines: string[] = [];

  if (input.indexDefaulted && input.index === 'indexed') {
    lines.push('initial indexing: this project was indexed — skip next time with --skip-index');
  }

  return lines;
}

/**
 * The command that builds a project's index after an install that skipped it.
 * `specship init` indexes by default (its `-i` flag is a deprecated no-op).
 */
export const INDEX_LATER_COMMAND = 'specship init';

/**
 * Lines naming the decisions the USER made explicitly that changed what the
 * install did (REQ-AUDFIX-001.A2). Kept apart from `describeInstallDefaults`
 * on purpose: a `--skip-index` is the user's choice, not a default, so it must
 * never appear under the "Applied by default" heading.
 */
export function describeInstallChoices(input: { indexSkippedByUser: boolean }): string[] {
  const lines: string[] = [];
  if (input.indexSkippedByUser) {
    lines.push('initial indexing: skipped — your choice (--skip-index); no .specship/ index was created');
  }
  return lines;
}

/**
 * The closing hint shown after an install that left the project un-indexed
 * at the user's request (REQ-AUDFIX-001.A2): how to build the index later.
 */
export function describeIndexLaterHint(): string {
  return `Index this project when you're ready: cd into it and run \`${INDEX_LATER_COMMAND}\``;
}

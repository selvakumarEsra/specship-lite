/**
 * Stack detection (REQ-STACK-001.A1, A4): which runner a project root uses.
 */
import { STACK_RUNNERS, type StackRunner } from './runners';

export interface StackDetection {
  /** The winning runner, or null when no enterprise stack matches (`none`). */
  runner: StackRunner | null;
  /** Other stacks that also matched, in precedence order. */
  alsoMatched: StackRunner[];
}

export function detectStack(root: string): StackDetection {
  const matched = STACK_RUNNERS.filter((r) => r.detect(root));
  return { runner: matched[0] ?? null, alsoMatched: matched.slice(1) };
}

export function stackById(id: string): StackRunner | null {
  return STACK_RUNNERS.find((r) => r.id === id) ?? null;
}

/**
 * Agent-step stream parsing (WF-STREAM-DOC / REQ-WFSTREAM-001).
 *
 * Pure tests over the prompt runner's stream-json line handler — no spawn.
 */

import { describe, it, expect } from 'vitest';
import {
  summarizeToolInput,
  newStreamState,
} from '../src/workflows/runners/prompt';
import type { WorkflowEventType } from '../src/types';

function collector() {
  const events: Array<{ type: WorkflowEventType; data?: Record<string, unknown> }> = [];
  return {
    events,
    emit: (type: WorkflowEventType, data?: Record<string, unknown>) => events.push({ type, data }),
  };
}

describe('summarizeToolInput', () => {
  it('picks the salient field and single-lines it', () => {
    expect(summarizeToolInput({ file_path: 'src/x.ts' })).toBe('src/x.ts');
    expect(summarizeToolInput({ command: 'npm  test\n--filter' })).toBe('npm test --filter');
    expect(summarizeToolInput('plain')).toBe('plain');
    expect(summarizeToolInput(null)).toBe('');
  });
  it('truncates long input', () => {
    const out = summarizeToolInput('x'.repeat(300));
    expect(out.length).toBe(141); // 140 + ellipsis
    expect(out.endsWith('…')).toBe(true);
  });
});

// The Claude Code stream-json cases were removed with the Claude adapter
// (REQ-LITE-011); the Gemini stream is covered in workflow-headless-agents.

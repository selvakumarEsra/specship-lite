/**
 * REQ-GIT-011.A4 — git is found on PATH and run without a shell, also on
 * Windows. The spawn call is observed, so this runs on every platform.
 */

import { describe, it, expect, vi } from 'vitest';

const calls: Array<{ cmd: string; args: readonly string[]; opts: Record<string, unknown> }> = [];

vi.mock('child_process', async (importOriginal) => {
  const orig = await importOriginal<typeof import('child_process')>();
  const spawn = ((cmd: string, args: readonly string[], opts: Record<string, unknown>) => {
    calls.push({ cmd, args, opts });
    return orig.spawn(cmd, args as string[], opts);
  }) as typeof orig.spawn;
  return { ...orig, default: { ...orig, spawn }, spawn };
});

async function reqGit011A4(): Promise<void> {
  const { runGit, gitEnv } = await import('../src/git/run');
  await runGit(process.cwd(), ['--version']);
  const call = calls.at(-1)!;
  expect(call.cmd).toBe('git');
  expect(call.args).toEqual(['--no-pager', '--version']);
  expect(call.opts.shell).toBe(false);
  expect(call.opts.windowsHide).toBe(true);
  const env = gitEnv({ PATH: 'x' });
  expect(env.GIT_TERMINAL_PROMPT).toBe('0');
  expect(env.GIT_ASKPASS).toBe('');
  expect(env.GCM_INTERACTIVE).toBe('never');
}

describe('yolo git runner spawn (REQ-GIT-011)', () => {
  it('REQ-GIT-011.A4: git runs from PATH with no shell and no prompts', reqGit011A4);
});

/**
 * Layer 3: pre-commit and pre-push guard hooks (GUARD-DOC, REQ-GUARD-012).
 *
 * Marker-delimited blocks beside the existing sync hooks (`sync/git-hooks.ts`)
 * so install is idempotent and removal keeps user content. The hook calls
 * `specship guard pre-commit|pre-push`; when the CLI is not on PATH it no-ops
 * (layer 4, Jenkins plus the merge check, still runs). `--no-verify` skips
 * layer 3 — which is why the design states its guarantee at layer 4.
 */

import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { appendGuardEvent } from './events';
import { isGuardFile, isSourcePath } from './guardrails';
import { guardAllowGlobs } from './hook';
import { activeBypass, hasApproval, readWorkState, writeWorkState, type WorkState } from './work-state';

const BEGIN = '# >>> specship guard hook >>>';
const END = '# <<< specship guard hook <<<';

export type GuardGitHook = 'pre-commit' | 'pre-push';
export const GUARD_GIT_HOOKS: GuardGitHook[] = ['pre-commit', 'pre-push'];

function git(cwd: string, args: string[], input?: string): string {
  return execFileSync('git', args, { cwd, encoding: 'utf-8', input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'ignore'] }).trim();
}

function hooksDir(projectRoot: string): string | null {
  try {
    const p = git(projectRoot, ['rev-parse', '--path-format=absolute', '--git-path', 'hooks']);
    return p || null;
  } catch {
    return null;
  }
}

function block(hook: GuardGitHook): string {
  return [
    BEGIN,
    '# SpecShip guard (layer 3). Bypass one commit with `specship bypass --reason "…"` in your terminal.',
    'if command -v specship >/dev/null 2>&1; then',
    `  specship guard ${hook} "$@" || exit $?`,
    'fi',
    END,
  ].join('\n');
}

function stripBlock(content: string): string {
  const lines = content.split('\n');
  const out: string[] = [];
  let inBlock = false;
  for (const l of lines) {
    if (l.trim() === BEGIN) { inBlock = true; continue; }
    if (l.trim() === END) { inBlock = false; continue; }
    if (!inBlock) out.push(l);
  }
  return out.join('\n');
}

export function installGuardGitHooks(projectRoot: string): { installed: GuardGitHook[]; hooksDir: string | null; skipped?: string } {
  const dir = hooksDir(projectRoot);
  if (!dir) return { installed: [], hooksDir: null, skipped: 'not a git repository' };
  fs.mkdirSync(dir, { recursive: true });
  const installed: GuardGitHook[] = [];
  for (const hook of GUARD_GIT_HOOKS) {
    const file = path.join(dir, hook);
    let content = fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : '#!/bin/sh\n';
    content = stripBlock(content).replace(/\n+$/, '');
    if (!content.startsWith('#!')) content = `#!/bin/sh\n${content}`;
    content = `${content}\n${block(hook)}\n`;
    fs.writeFileSync(file, content);
    fs.chmodSync(file, 0o755);
    installed.push(hook);
  }
  return { installed, hooksDir: dir };
}

export function removeGuardGitHooks(projectRoot: string): GuardGitHook[] {
  const dir = hooksDir(projectRoot);
  if (!dir) return [];
  const removed: GuardGitHook[] = [];
  for (const hook of GUARD_GIT_HOOKS) {
    const file = path.join(dir, hook);
    if (!fs.existsSync(file)) continue;
    const original = fs.readFileSync(file, 'utf-8');
    if (!original.includes(BEGIN)) continue;
    const rest = stripBlock(original).replace(/\n+$/, '');
    if (rest.trim() === '' || rest.trim() === '#!/bin/sh') fs.rmSync(file);
    else fs.writeFileSync(file, `${rest}\n`);
    removed.push(hook);
  }
  return removed;
}

export interface GitDecision {
  allow: boolean;
  message?: string;
}

/** Source files in a list (spec/doc/allowlisted and guard-file paths excluded). */
export function sourceFilesIn(files: string[], allowGlobs: readonly string[]): string[] {
  return files.filter((f) => isSourcePath(f, undefined, allowGlobs) && !isGuardFile(f));
}

/**
 * Pre-commit (REQ-GUARD-012.A2/A4): a commit staging source files needs the
 * work state in `building` or `awaiting-final`, or consumes one bypass.
 * Returns the updated state when a bypass was consumed.
 */
export function decidePreCommit(state: WorkState, stagedFiles: string[], allowGlobs: readonly string[] = []): GitDecision & { consumeBypass?: boolean } {
  const source = sourceFilesIn(stagedFiles, allowGlobs);
  if (source.length === 0) return { allow: true };
  if (state.state === 'building' || state.state === 'awaiting-final') return { allow: true };
  if (activeBypass(state)) return { allow: true, consumeBypass: true };
  return {
    allow: false,
    message:
      `SpecShip guard (pre-commit): this commit changes source (${source.slice(0, 5).join(', ')}${source.length > 5 ? ', …' : ''}) ` +
      `but the work state is "${state.state}" — no approved requirement is being built. Run /specship:start, or for a hotfix ` +
      '`specship bypass --reason "…"` in your terminal (recorded and shown on the pull request).',
  };
}

/**
 * Pre-push (REQ-GUARD-012.A3): pushing source-changing commits needs approval 2
 * for the active requirement, or a bypassed commit that has not been pushed.
 */
export function decidePrePush(state: WorkState, changedFiles: string[], allowGlobs: readonly string[] = []): GitDecision & { markBypassPushed?: boolean } {
  const source = sourceFilesIn(changedFiles, allowGlobs);
  if (source.length === 0) return { allow: true };
  if (hasApproval(state, 2)) return { allow: true };
  if (state.bypasses.some((b) => b.consumedAt && !b.pushedAt)) return { allow: true, markBypassPushed: true };
  return {
    allow: false,
    message:
      `SpecShip guard (pre-push): these commits change source (${source.slice(0, 5).join(', ')}${source.length > 5 ? ', …' : ''}) ` +
      'without approval 2. Pushes happen in stage 12 of /specship:build after the developer approves the diff and the report.',
  };
}

/** `specship guard pre-commit` — exit code 0 allows the commit. */
export function runPreCommit(cwd: string, workRoot: string): { code: number; message?: string } {
  let staged: string[] = [];
  try {
    staged = git(cwd, ['diff', '--cached', '--name-only', '--diff-filter=ACMRD']).split('\n').filter(Boolean);
  } catch {
    return { code: 0 };
  }
  const state = readWorkState(workRoot);
  const d = decidePreCommit(state, staged, guardAllowGlobs(workRoot));
  if (!d.allow) {
    appendGuardEvent(workRoot, { type: 'deny', rule: 'layer3-pre-commit', state: state.state });
    return { code: 1, message: d.message };
  }
  if (d.consumeBypass) {
    const b = activeBypass(state)!;
    b.consumedAt = new Date().toISOString();
    writeWorkState(workRoot, state);
    appendGuardEvent(workRoot, { type: 'bypass_used', state: state.state });
  }
  return { code: 0 };
}

const ZERO = /^0+$/;

/** `specship guard pre-push` — reads git's ref lines from stdin. */
export function runPrePush(cwd: string, workRoot: string, stdin: string): { code: number; message?: string } {
  const files = new Set<string>();
  for (const line of stdin.split('\n')) {
    const [, localSha, , remoteSha] = line.trim().split(/\s+/);
    if (!localSha || ZERO.test(localSha)) continue; // deletion
    try {
      const out = remoteSha && !ZERO.test(remoteSha)
        ? git(cwd, ['diff', '--name-only', `${remoteSha}..${localSha}`])
        : git(cwd, ['log', '--name-only', '--format=', localSha, '--not', '--remotes']);
      for (const f of out.split('\n')) if (f.trim()) files.add(f.trim());
    } catch {
      /* unknown range: fall through with what we have */
    }
  }
  const state = readWorkState(workRoot);
  const d = decidePrePush(state, [...files], guardAllowGlobs(workRoot));
  if (!d.allow) {
    appendGuardEvent(workRoot, { type: 'deny', rule: 'layer3-pre-push', state: state.state });
    return { code: 1, message: d.message };
  }
  if (d.markBypassPushed) {
    const b = state.bypasses.find((x) => x.consumedAt && !x.pushedAt)!;
    b.pushedAt = new Date().toISOString();
    writeWorkState(workRoot, state);
  }
  return { code: 0 };
}

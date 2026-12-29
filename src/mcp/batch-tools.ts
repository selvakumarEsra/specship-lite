/**
 * Batch tools (BATCH-DOC): one approval covers a whole visible batch.
 *
 * Under a no-auto-approve policy every tool call is a prompt for the
 * developer. These three tools let the agent read many files, edit many files
 * and run many SpecShip steps in one call each:
 *
 *   specship_read   whole files, many per call (REQ-BATCH-001)
 *   specship_edit   edits across files, checked in full, all or none (REQ-BATCH-002)
 *   specship_steps  an ordered list of SpecShip tool calls (REQ-BATCH-003)
 *
 * No shell: a step is a call to a SpecShip tool, never a command line.
 */
import * as fs from 'fs';
import * as path from 'path';
import type { ToolDefinition, ToolResult } from './tools';
import { credentialFilePaths } from '../connectors/config';
import { decideRead, decideWrite, insideProject, recordEdit, WRITE_CONNECTOR_TOOLS } from '../guard/guardrails';
import { guardAllowGlobs } from '../guard/hook';
import { activeBypass, patchWorkState, readWorkState } from '../guard/work-state';
import { lineDiff } from '../reflect/apply';

export const READ_MAX_FILES = 30;
export const READ_MAX_LINES = 2_000;
export const READ_MAX_BYTES = 400 * 1024;
export const EDIT_MAX_FILES = 30;
export const STEPS_MAX = 15;
/** Each step's output is cut to its tail so the whole result stays readable. */
const STEP_OUTPUT_TAIL = 4_000;

export const BATCH_TOOL_NAMES = ['specship_read', 'specship_edit', 'specship_steps'] as const;

const text = (t: string): ToolResult => ({ content: [{ type: 'text', text: t }] });
const fail = (t: string): ToolResult => ({ content: [{ type: 'text', text: t }], isError: true });

export const BATCH_TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: 'specship_read',
    description:
      'Read many files in ONE call (one approval): every file the step needs, whole, with line numbers. ' +
      `Up to ${READ_MAX_FILES} files, ${READ_MAX_LINES} lines each, ${READ_MAX_BYTES / 1024} KB in all. ` +
      'Use it instead of reading files one at a time. Give start_line/end_line only for a file longer than 2,000 lines.',
    inputSchema: {
      type: 'object',
      properties: {
        files: {
          type: 'array',
          description: 'The files to read, in order: [{path, start_line?, end_line?}]. Paths are relative to the project root.',
          items: { type: 'object' },
        },
      },
      required: ['files'],
    },
  },
  {
    name: 'specship_edit',
    description:
      'Apply ALL the edits of a step in ONE call (one approval), across files. Each edit is ' +
      '{path, old_string, new_string, replace_all?} (old_string must occur once unless replace_all) or ' +
      '{path, content} (write the whole file, creating it). The batch is checked in full first: if any edit ' +
      `fails, nothing is written. Edits to one file apply in order. Up to ${EDIT_MAX_FILES} files. Returns a diff per file.`,
    inputSchema: {
      type: 'object',
      properties: {
        edits: {
          type: 'array',
          description: 'The edits, in order. Each: {path, old_string, new_string, replace_all?} or {path, content}.',
          items: { type: 'object' },
        },
      },
      required: ['edits'],
    },
  },
  {
    name: 'specship_steps',
    description:
      'Run several SpecShip tool calls in order in ONE call (one approval): e.g. specship_edit, then ' +
      'specship_yolo_npm_run {script: "test"}, then specship_yolo_git_status. Each step keeps its own checks and refusals. ' +
      `Stops at the first failed step unless continue_on_failure is true. Up to ${STEPS_MAX} steps.`,
    inputSchema: {
      type: 'object',
      properties: {
        steps: {
          type: 'array',
          description: 'The steps, in order: [{tool: "specship_…", args: {…}}].',
          items: { type: 'object' },
        },
        continue_on_failure: { type: 'boolean', description: 'Run every step even after one fails (default false).' },
      },
      required: ['steps'],
    },
  },
];

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

// ---------------------------------------------------------------------------
// specship_read (REQ-BATCH-001)
// ---------------------------------------------------------------------------

export function readBatch(projectRoot: string, files: unknown, env: NodeJS.ProcessEnv = process.env): ToolResult {
  if (!Array.isArray(files) || files.length === 0) return fail('specship_read needs files: [{path, start_line?, end_line?}].');
  if (files.length > READ_MAX_FILES) {
    return fail(`specship_read takes at most ${READ_MAX_FILES} files per call; this batch has ${files.length}. Split it into two calls.`);
  }
  const creds = credentialFilePaths(env);
  const parts: string[] = [];
  const problems: string[] = [];
  let used = 0;
  for (const raw of files) {
    const entry = typeof raw === 'string' ? { path: raw } : isObj(raw) ? raw : {};
    const p = typeof entry.path === 'string' ? entry.path : '';
    if (!p) {
      problems.push(`(an entry): refused — no path`);
      continue;
    }
    const rel = insideProject(projectRoot, p);
    if (!rel) {
      problems.push(`${p}: refused — outside the project`);
      continue;
    }
    const abs = path.join(projectRoot, rel);
    const g = decideRead(abs, creds);
    if (!g.allow) {
      problems.push(`${p}: refused — ${g.reason}`);
      continue;
    }
    let buf: Buffer;
    try {
      if (!fs.statSync(abs).isFile()) throw new Error('not a file');
      buf = fs.readFileSync(abs);
    } catch (e) {
      problems.push(`${p}: unreadable — ${(e as NodeJS.ErrnoException).code === 'ENOENT' ? 'no such file' : (e as Error).message}`);
      continue;
    }
    if (buf.subarray(0, 8192).includes(0)) {
      problems.push(`${p}: unreadable — a binary file`);
      continue;
    }
    const lines = buf.toString('utf-8').split('\n');
    if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
    const start = Math.max(1, Number.isInteger(entry.start_line) ? (entry.start_line as number) : 1);
    const wantEnd = Number.isInteger(entry.end_line) ? (entry.end_line as number) : lines.length;
    const end = Math.min(lines.length, wantEnd, start + READ_MAX_LINES - 1);
    const width = String(end).length;
    const body = lines.slice(start - 1, end).map((l, i) => `${String(start + i).padStart(width)}\t${l}`).join('\n');
    const whole = start === 1 && end === lines.length;
    const head = `=== ${rel} (${whole ? `${lines.length} lines` : `lines ${start}–${end} of ${lines.length}`}) ===`;
    let tail = '';
    if (end < Math.min(lines.length, wantEnd)) {
      tail = `\n[cut at ${READ_MAX_LINES} lines: read on with {path: "${rel}", start_line: ${end + 1}}]`;
    }
    const block = `${head}\n${body}${tail}`;
    const size = Buffer.byteLength(block, 'utf-8') + 2;
    if (used + size > READ_MAX_BYTES) {
      problems.push(`${p}: not read: over the batch budget (${READ_MAX_BYTES / 1024} KB) — read it in another call`);
      continue;
    }
    used += size;
    parts.push(block);
  }
  const readCount = parts.length;
  if (problems.length) parts.push(`=== not read ===\n${problems.join('\n')}`);
  return readCount > 0 ? text(parts.join('\n\n')) : fail(parts.join('\n\n'));
}

// ---------------------------------------------------------------------------
// specship_edit (REQ-BATCH-002)
// ---------------------------------------------------------------------------

interface PlannedFile {
  rel: string;
  abs: string;
  existed: boolean;
  before: string;
  after: string;
}

function countOf(hay: string, needle: string): number {
  if (!needle) return 0;
  let n = 0;
  for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + needle.length)) n++;
  return n;
}

export function editBatch(projectRoot: string, edits: unknown): ToolResult {
  if (!Array.isArray(edits) || edits.length === 0) return fail('specship_edit needs edits: [{path, old_string, new_string} | {path, content}].');
  const state = readWorkState(projectRoot);
  const ctx = { state: state.state, bypass: !!activeBypass(state), projectRoot, allowGlobs: guardAllowGlobs(projectRoot) };
  const files = new Map<string, PlannedFile>();
  const errors: string[] = [];

  edits.forEach((raw, i) => {
    const n = i + 1;
    if (!isObj(raw) || typeof raw.path !== 'string' || !raw.path) {
      errors.push(`edit ${n}: needs a path`);
      return;
    }
    const p = raw.path;
    const rel = insideProject(projectRoot, p);
    if (!rel) {
      errors.push(`edit ${n} (${p}): outside the project`);
      return;
    }
    const g = decideWrite(ctx, rel);
    if (!g.allow) {
      errors.push(`edit ${n} (${rel}): ${g.reason}`);
      return;
    }
    let f = files.get(rel);
    if (!f) {
      const abs = path.join(projectRoot, rel);
      let before = '';
      let existed = false;
      try {
        before = fs.readFileSync(abs, 'utf-8');
        existed = true;
      } catch {
        /* a new file */
      }
      f = { rel, abs, existed, before, after: before };
      files.set(rel, f);
    }
    if (typeof raw.content === 'string') {
      f.after = raw.content;
      return;
    }
    if (typeof raw.old_string !== 'string' || typeof raw.new_string !== 'string') {
      errors.push(`edit ${n} (${rel}): needs old_string and new_string, or content`);
      return;
    }
    const count = countOf(f.after, raw.old_string);
    if (count === 0) {
      errors.push(`edit ${n} (${rel}): old_string not found${f.existed || f.after ? '' : ' (the file does not exist)'}`);
      return;
    }
    if (count > 1 && raw.replace_all !== true) {
      errors.push(`edit ${n} (${rel}): old_string occurs ${count} times; make it unique or pass replace_all: true`);
      return;
    }
    f.after = raw.replace_all === true ? f.after.split(raw.old_string).join(raw.new_string) : f.after.replace(raw.old_string, () => raw.new_string as string);
  });

  if (files.size > EDIT_MAX_FILES) errors.push(`the batch touches ${files.size} files; at most ${EDIT_MAX_FILES} per call`);
  if (errors.length) return fail(`specship_edit wrote nothing — the batch failed its checks:\n${errors.join('\n')}`);

  const changed = [...files.values()].filter((f) => !f.existed || f.after !== f.before);
  const written: PlannedFile[] = [];
  try {
    for (const f of changed) {
      fs.mkdirSync(path.dirname(f.abs), { recursive: true });
      fs.writeFileSync(f.abs, f.after);
      written.push(f);
    }
  } catch (e) {
    const restoreErrors: string[] = [];
    for (const f of written) {
      try {
        if (f.existed) fs.writeFileSync(f.abs, f.before);
        else fs.rmSync(f.abs, { force: true });
      } catch {
        restoreErrors.push(f.rel);
      }
    }
    const failed = changed[written.length]?.rel ?? '?';
    return fail(
      `specship_edit failed writing ${failed}: ${(e as Error).message}. ` +
        (restoreErrors.length ? `Could not restore: ${restoreErrors.join(', ')}.` : `The ${written.length} file(s) already written were restored; nothing changed.`),
    );
  }

  // G6: source files outside the build plan are recorded as scope expansion.
  let expansion = state.scopeExpansion;
  let grew = false;
  for (const f of changed) {
    const next = recordEdit({ ...state, scopeExpansion: expansion }, f.rel, projectRoot, ctx.allowGlobs);
    if (next) {
      expansion = next;
      grew = true;
    }
  }
  if (grew) patchWorkState(projectRoot, { scopeExpansion: expansion });

  const diffs = changed.map((f) => `--- ${f.existed ? `a/${f.rel}` : '/dev/null'}\n+++ b/${f.rel}\n${lineDiff(f.before, f.after)}`);
  const unchanged = files.size - changed.length;
  return text(
    `specship_edit wrote ${changed.length} file(s)${unchanged ? ` (${unchanged} unchanged)` : ''}.\n\n${diffs.join('\n\n')}`,
  );
}

// ---------------------------------------------------------------------------
// specship_steps (REQ-BATCH-003)
// ---------------------------------------------------------------------------

export type StepRunner = (tool: string, args: Record<string, unknown>) => Promise<ToolResult>;

/** Why a tool may not be a step, or null when it may. */
export function stepRefusal(tool: string, known: ReadonlySet<string>): string | null {
  if (tool === 'specship_steps') return 'a step batch cannot contain another step batch';
  if (WRITE_CONNECTOR_TOOLS.some((t) => tool === `specship_${t}`)) return 'connector write tools are never batched (G10); call it on its own';
  if (tool.startsWith('designer_')) return 'designer tools are not batched';
  if (!known.has(tool)) return 'no such SpecShip tool';
  return null;
}

function tailOf(s: string): string {
  return s.length <= STEP_OUTPUT_TAIL ? s : `[…cut, last ${STEP_OUTPUT_TAIL} characters]\n${s.slice(-STEP_OUTPUT_TAIL)}`;
}

export async function runSteps(args: Record<string, unknown>, known: ReadonlySet<string>, run: StepRunner): Promise<ToolResult> {
  const steps = args.steps;
  if (!Array.isArray(steps) || steps.length === 0) return fail('specship_steps needs steps: [{tool, args}].');
  if (steps.length > STEPS_MAX) return fail(`specship_steps takes at most ${STEPS_MAX} steps per call; this batch has ${steps.length}. Nothing ran.`);
  const plan: Array<{ tool: string; args: Record<string, unknown> }> = [];
  const refusals: string[] = [];
  steps.forEach((s, i) => {
    const tool = isObj(s) && typeof s.tool === 'string' ? s.tool : '';
    const why = tool ? stepRefusal(tool, known) : 'needs a tool name';
    if (why) refusals.push(`step ${i + 1} (${tool || '?'}): ${why}`);
    plan.push({ tool, args: isObj(s) && isObj(s.args) ? s.args : {} });
  });
  if (refusals.length) return fail(`specship_steps ran nothing — the batch was refused:\n${refusals.join('\n')}`);

  const keepGoing = args.continue_on_failure === true;
  const lines: string[] = [];
  let stopped = false;
  let failures = 0;
  for (let i = 0; i < plan.length; i++) {
    const { tool, args: a } = plan[i]!;
    if (stopped) {
      lines.push(`--- step ${i + 1} ${tool}: skipped`);
      continue;
    }
    const t0 = Date.now();
    let r: ToolResult;
    try {
      r = await run(tool, a);
    } catch (e) {
      r = fail((e as Error).message);
    }
    const out = r.content.map((c) => c.text).join('\n');
    const outcome = !r.isError ? 'ok' : /^\s*(✗\s*)?Refused\b|\brefused\b|SpecShip guard G\d+/i.test(out) ? 'refused' : 'failed';
    if (outcome !== 'ok') {
      failures++;
      if (!keepGoing) stopped = true;
    }
    lines.push(`--- step ${i + 1} ${tool}: ${outcome} (${Date.now() - t0} ms)\n${tailOf(out.trimEnd())}`);
  }
  const head = `specship_steps: ${plan.length} step(s), ${failures} not ok${stopped ? ', stopped at the first' : ''}.`;
  return failures ? fail(`${head}\n\n${lines.join('\n\n')}`) : text(`${head}\n\n${lines.join('\n\n')}`);
}

/** Route one batch tool call. `run` executes a step; `known` names every SpecShip tool. */
export async function handleBatchTool(
  toolName: string,
  args: Record<string, unknown>,
  projectRoot: string,
  run: StepRunner,
  known: ReadonlySet<string>,
): Promise<ToolResult> {
  switch (toolName) {
    case 'specship_read':
      return readBatch(projectRoot, args.files);
    case 'specship_edit':
      return editBatch(projectRoot, args.edits);
    case 'specship_steps':
      return runSteps(args, known, run);
    default:
      return fail(`Unknown batch tool ${toolName}.`);
  }
}

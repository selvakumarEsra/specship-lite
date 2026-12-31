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
import { READ_CALL_BYTES, RESULT_MAX_CHARS, normalizeToolArgs, splitAtLines } from './tool-fit';

export const READ_MAX_FILES = 30;
export const READ_MAX_LINES = 2_000;
/** One call's result, over all its parts: what the host passes to the model whole (REQ-TOOLFIT-004). */
export const READ_MAX_BYTES = READ_CALL_BYTES;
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
      `Up to ${READ_MAX_FILES} files and ${READ_MAX_BYTES / 1024} KB a call; when that is full, the result ends with the one call that reads the rest. ` +
      'Use it instead of reading files one at a time or a few lines at a time. Leave start_line/end_line out to get the whole file.',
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
      'specship_god_npm_run {script: "test"}, then specship_god_git_status. Each step keeps its own checks and refusals. ' +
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
  if (typeof files === 'string') files = [files];
  if (!Array.isArray(files) || files.length === 0) {
    return fail('specship_read needs files. Example: specship_read {files: [{path: "src/a.ts"}, {path: "src/b.ts"}]}.');
  }
  if (files.length > READ_MAX_FILES) {
    return fail(`specship_read takes at most ${READ_MAX_FILES} files per call; this batch has ${files.length}. Split it into two calls.`);
  }
  const creds = credentialFilePaths(env);
  const parts: string[] = [];
  const problems: string[] = [];
  /** Files left for the next call, as the entries to pass. */
  const next: Array<{ path: string; start_line?: number; end_line?: number }> = [];
  // Room kept for the closing notes: a line per file that could be refused or left for the next call.
  const noteReserve = 300 + (files as unknown[]).reduce<number>((n, f) => {
    const name = typeof f === 'string' ? f : isObj(f) && typeof f.path === 'string' ? f.path : '';
    return n + Buffer.byteLength(name, 'utf-8') + 80;
  }, 0);
  let used = 0;
  for (const raw of files) {
    const entry = typeof raw === 'string' ? { path: raw } : isObj(raw) ? raw : {};
    const p = typeof entry.path === 'string' ? entry.path : typeof entry.file_path === 'string' ? entry.file_path : '';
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
    const wantEnd = Math.min(lines.length, Number.isInteger(entry.end_line) ? (entry.end_line as number) : lines.length);
    const more = (from: number): { path: string; start_line: number; end_line?: number } =>
      ({ path: rel, start_line: from, ...(wantEnd < lines.length ? { end_line: wantEnd } : {}) });
    // What is left of this call's size, less room for the heading and the read-on line (REQ-TOOLFIT-004).
    const room = READ_CALL_BYTES - noteReserve - used - 400;
    const width = String(Math.min(wantEnd, start + READ_MAX_LINES - 1)).length;
    const numbered: string[] = [];
    let size = 0;
    let end = start - 1;
    for (let n = start; n <= wantEnd && n < start + READ_MAX_LINES; n++) {
      const line = `${String(n).padStart(width)}\t${lines[n - 1]}`;
      const bytes = Buffer.byteLength(line, 'utf-8') + 1;
      if (size + bytes > room) break;
      numbered.push(line);
      size += bytes;
      end = n;
    }
    if (end < start && start <= wantEnd) {
      if (parts.length > 0) {
        // Nothing of it fits beside what was read: the next call starts with it.
        next.push(start === 1 && wantEnd === lines.length ? { path: rel } : more(start));
        continue;
      }
      // One line longer than a whole call: return what fits of it rather than nothing.
      const line = `${String(start).padStart(width)}\t${lines[start - 1]}`;
      numbered.push(Buffer.from(line, 'utf-8').subarray(0, Math.max(0, room)).toString('utf-8'));
      size = Buffer.byteLength(numbered[0]!, 'utf-8') + 1;
      end = start;
    }
    const whole = start === 1 && end === lines.length;
    const head = `=== ${rel} (${whole ? `${lines.length} lines` : `lines ${start}–${Math.max(end, start - 1)} of ${lines.length}`}) ===`;
    let tail = '';
    if (end < wantEnd) {
      next.push(more(end + 1));
      tail = `\n[${rel} continues at line ${end + 1}: the call that reads on is at the end of this result]`;
    }
    const block = `${head}\n${numbered.join('\n')}${tail}`;
    used += Buffer.byteLength(block, 'utf-8') + 1;
    parts.push(block);
  }
  const readCount = parts.length;
  // One part per file (REQ-TOOLFIT-004); a lone part above the host's one-part limit goes out as two.
  const content = readCount === 1 && parts[0]!.length > RESULT_MAX_CHARS ? splitAtLines(parts[0]!, RESULT_MAX_CHARS) : [...parts];
  const notes: string[] = [];
  if (problems.length) notes.push(`=== not read ===\n${problems.join('\n')}`);
  if (next.length) {
    notes.push(
      `=== more to read ===\nThis result is full (${READ_CALL_BYTES / 1024} KB a call). Read the rest with ONE call:\n` +
        `specship_read ${JSON.stringify({ files: next })}`,
    );
  }
  if (notes.length) content.push(notes.join('\n\n'));
  const result: ToolResult = { content: content.map((t) => ({ type: 'text' as const, text: t })) };
  if (readCount === 0) result.isError = true;
  return result;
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
  if (!Array.isArray(edits) || edits.length === 0) {
    return fail('specship_edit needs edits, each with a path. Example: specship_edit {edits: [{path: "specs/x.md", content: "the whole new file"}, {path: "src/a.ts", old_string: "old", new_string: "new"}]}.');
  }
  const state = readWorkState(projectRoot);
  const ctx = { state: state.state, bypass: !!activeBypass(state), projectRoot, allowGlobs: guardAllowGlobs(projectRoot) };
  const files = new Map<string, PlannedFile>();
  const errors: string[] = [];

  edits.forEach((raw, i) => {
    const n = i + 1;
    if (!isObj(raw) || typeof raw.path !== 'string' || !raw.path) {
      errors.push(`edit ${n}: needs a path, e.g. {path: "specs/x.md", content: "…"}`);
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
    // New text and nothing to replace, for a file that does not exist: the text is the file (REQ-TOOLFIT-001).
    if (raw.old_string === undefined && typeof raw.new_string === 'string' && !f.existed && f.after === '') {
      f.after = raw.new_string;
      return;
    }
    if (typeof raw.old_string !== 'string' || typeof raw.new_string !== 'string') {
      errors.push(`edit ${n} (${rel}): needs old_string and new_string, or content. Example: {path: "${rel}", content: "the whole file"}`);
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

  // A new file is what the caller just sent: echoing it back costs its size again on every later call (REQ-TOOLFIT-003).
  const diffs = changed.map((f) =>
    f.existed
      ? `--- a/${f.rel}\n+++ b/${f.rel}\n${lineDiff(f.before, f.after)}`
      : `--- /dev/null\n+++ b/${f.rel}\n(created, ${f.after.split('\n').length - (f.after.endsWith('\n') ? 1 : 0)} lines: the content you sent)`,
  );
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
      return editBatch(projectRoot, normalizeToolArgs('specship_edit', args).edits);
    case 'specship_steps':
      return runSteps(args, known, run);
    default:
      return fail(`Unknown batch tool ${toolName}.`);
  }
}

/**
 * Tools that fit a small model (TOOLFIT-DOC).
 *
 * Two things a small model gets wrong about a tool, neither of which is the
 * model's task: the name of an argument, and the size of a result the host
 * will pass on whole. Both are handled here, before and after the tool runs.
 */

import * as fs from 'fs';
import type { ToolResult } from './tools';
import { readWorkState, workStatePath } from '../guard/work-state';
import { mainCheckoutOfWorktree } from '../directory';
import { GodBuildReadTools, GodBuildRunTools, GodGitWriteTools, GodServiceReadTools, GodServiceRunTools } from './readonly-tools';

/**
 * What Gemini CLI 0.74.1 passes to the model whole: an MCP result of one text
 * part up to 40,000 characters, and a result of several parts up to 65,536
 * bytes in all. Above either, it saves the result to a file and the model
 * pages through it with `read_file`.
 */
export const HOST_SINGLE_PART_CHARS = 40_000;
export const HOST_TOTAL_BYTES = 64 * 1024;
/** The largest one-part result SpecShip returns (REQ-TOOLFIT-004). */
export const RESULT_MAX_CHARS = 36_000;
/** The largest `specship_read` result, over all its parts (REQ-TOOLFIT-004). */
export const READ_CALL_BYTES = 56 * 1024;

type Args = Record<string, unknown>;

const QUERY = ['terms', 'term', 'symbols', 'names', 'question', 'q'];
const SPEC_ID = ['spec_id', 'spec', 'id', 'requirement', 'req'];

/** Per tool: the schema's name, and the names models send for it (REQ-TOOLFIT-001). */
export const ARG_ALIASES: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = Object.freeze({
  specship_explore: { query: QUERY },
  specship_search: { query: QUERY },
  specship_read: { files: ['paths', 'path', 'file', 'file_path'] },
  specship_lint: { paths: ['path', 'files', 'file', 'spec'] },
  specship_ready: { specId: SPEC_ID },
  specship_postcheck: { specId: SPEC_ID },
  specship_spec: { spec_id: ['specId', 'id'] },
  specship_cli_run: { args: ['options', 'arguments', 'argv', 'subcommandArgs', 'subcommand_args', 'subArgs', 'params', 'parameters'] },
});

/** Schema names that take text, and those that take a list. */
const TEXT_ARGS = new Set(['query']);
const LIST_ARGS = new Set(['files', 'paths', 'args']);

function shaped(name: string, v: unknown): unknown {
  if (TEXT_ARGS.has(name) && Array.isArray(v)) return v.filter((x) => typeof x === 'string').join(' ');
  if (LIST_ARGS.has(name) && typeof v === 'string') return name === 'args' ? v.split(/\s+/).filter(Boolean) : [v];
  return v;
}

/** `specship_cli_run`: a command with spaces, a leading `specship`, or no command (R3). */
function splitCommand(a: Args): Args {
  const args = Array.isArray(a.args) ? [...(a.args as unknown[])] : a.args === undefined ? [] : null;
  if (args === null) return a;
  let words = typeof a.command === 'string' ? a.command.trim().split(/\s+/).filter(Boolean) : [];
  if (words[0] === 'specship' && words.length > 1) words = words.slice(1);
  if (words.length === 0) {
    if (a.command !== undefined && typeof a.command !== 'string') return a;
    if (args[0] === 'specship') args.shift();
    if (typeof args[0] !== 'string' || args[0].startsWith('-')) return a;
    words = (args.shift() as string).trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) return a;
  }
  if (words.length === 1 && words[0] === a.command && a.args !== undefined) return a;
  const out: Args = { ...a, command: words[0], args: [...words.slice(1), ...args] };
  return out;
}

/**
 * The call as the tool's schema names it (REQ-TOOLFIT-001). Unknown names are
 * left alone, and a name the schema already has always wins.
 */
export function normalizeToolArgs(toolName: string, args: Args | undefined): Args {
  let out: Args = { ...(args ?? {}) };
  if (out.projectPath === undefined && out.project_path !== undefined) {
    out.projectPath = out.project_path;
  }
  if ('project_path' in out && out.projectPath !== undefined) delete out.project_path;
  const table = ARG_ALIASES[toolName];
  if (table) {
    for (const [name, aliases] of Object.entries(table)) {
      for (const alias of aliases) {
        if (!(alias in out)) continue;
        if (out[name] === undefined) out[name] = out[alias];
        delete out[alias];
      }
      if (out[name] !== undefined) out[name] = shaped(name, out[name]);
    }
  }
  if (toolName === 'specship_cli_run') out = splitCommand(out);
  if (toolName === 'specship_edit') out = editShape(out);
  return out;
}

const EDIT_KEYS: Readonly<Record<string, readonly string[]>> = {
  path: ['file', 'file_path', 'filePath', 'filename'],
  content: ['newContent', 'new_content', 'fileContent', 'file_content', 'Content', 'text'],
  old_string: ['oldString', 'old', 'old_text', 'oldText'],
  new_string: ['newString', 'new', 'new_text', 'newText'],
};

function editEntry(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const e: Args = { ...(raw as Args) };
  for (const [name, aliases] of Object.entries(EDIT_KEYS)) {
    for (const alias of aliases) {
      if (!(alias in e)) continue;
      if (e[name] === undefined) e[name] = e[alias];
      delete e[alias];
    }
  }
  return e;
}

/** `specship_edit`: one edit given at the top level, and the entry names models send (R6). */
function editShape(a: Args): Args {
  if (Array.isArray(a.edits)) return { ...a, edits: a.edits.map(editEntry) };
  if (a.edits !== undefined) return a;
  const one = editEntry(a) as Args;
  if (typeof one.path !== 'string' || (one.content === undefined && one.new_string === undefined)) return a;
  const { path, content, old_string, new_string, replace_all, ...rest } = one;
  const entry: Args = { path };
  if (content !== undefined) entry.content = content;
  if (old_string !== undefined) entry.old_string = old_string;
  if (new_string !== undefined) entry.new_string = new_string;
  if (replace_all !== undefined) entry.replace_all = replace_all;
  return { ...rest, edits: [entry] };
}

/** Split text into pieces of at most `max` characters, at line breaks where there is one. */
export function splitAtLines(text: string, max: number): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const cut = rest.lastIndexOf('\n', max);
    const at = cut > 0 ? cut : max;
    parts.push(rest.slice(0, at));
    rest = rest.slice(cut > 0 ? at + 1 : at);
  }
  parts.push(rest);
  return parts;
}

/** Of a result that is cut, the characters kept from its start; the rest are its end. */
export const RESULT_HEAD_CHARS = 6_000;

/**
 * A one-part result no longer than the host passes on whole (REQ-TOOLFIT-004
 * R4). Both ends are kept: the start says what ran, the end holds the verdict.
 */
export function fitText(text: string, max = RESULT_MAX_CHARS): string {
  if (text.length <= max) return text;
  const head = Math.min(RESULT_HEAD_CHARS, Math.floor(max / 6));
  const tail = max - head;
  const cut = text.length - max;
  return `${text.slice(0, head)}\n[… ${cut} characters cut here: narrow the call (one file, one requirement) to see them …]\n${text.slice(-tail)}`;
}

/** Apply `fitText` to a result of one text part; results of several parts are sized by their tool. */
export function fitResult(result: ToolResult): ToolResult {
  if (!result || !Array.isArray(result.content) || result.content.length !== 1) return result;
  const part = result.content[0]!;
  if (typeof part.text !== 'string' || part.text.length <= RESULT_MAX_CHARS) return result;
  return { ...result, content: [{ ...part, text: fitText(part.text) }] };
}

// ---------------------------------------------------------------------------
// Fewer tools while a spec is being written (REQ-TOOLFIT-013)
// ---------------------------------------------------------------------------

/**
 * Tools a spec session has no use for: they build, test, install, start
 * services or change git history. Every request carries every listed tool's
 * definition, so while the work state is `speccing` these are left out of the
 * list. They are still served when called, and come back with the state.
 */
export const HIDDEN_WHILE_SPECCING: ReadonlySet<string> = new Set([
  ...GodBuildRunTools,
  ...GodBuildReadTools.filter((t) => t !== 'specship_god_toolchain' && t !== 'specship_god_npm_scripts'),
  ...GodServiceReadTools,
  ...GodServiceRunTools,
  ...GodGitWriteTools.filter((t) => t !== 'specship_god_git_smart_commit'),
]);

/**
 * The folder whose work state decides the list: the main checkout of a linked
 * worktree, else the project itself. Files only — the list is built on every
 * `tools/list`, so no git process is started for it.
 */
function stateRoot(projectRoot: string): string {
  return mainCheckoutOfWorktree(projectRoot) ?? projectRoot;
}

/** True when the project's work state is `speccing`. `SPECSHIP_FULL_TOOLS=1` turns the trim off. */
export function isSpeccing(projectRoot: string | null | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!projectRoot || env.SPECSHIP_FULL_TOOLS === '1') return false;
  try {
    return readWorkState(stateRoot(projectRoot)).state === 'speccing';
  } catch {
    return false;
  }
}

/** The tool list for the project's work state: without `HIDDEN_WHILE_SPECCING` while speccing. */
export function applySpeccingTrim<T extends { name: string }>(list: T[], projectRoot: string | null | undefined, env: NodeJS.ProcessEnv = process.env): T[] {
  return isSpeccing(projectRoot, env) ? list.filter((t) => !HIDDEN_WHILE_SPECCING.has(t.name)) : list;
}

/**
 * Call `onChange` when the project enters or leaves `speccing`, so the session
 * can tell the client its tool list changed. Returns the function that stops the watch.
 */
export function watchSpeccing(projectRoot: string, onChange: () => void, intervalMs = 500): () => void {
  let file: string;
  try {
    file = workStatePath(stateRoot(projectRoot));
  } catch {
    return () => undefined;
  }
  let was = isSpeccing(projectRoot);
  const listener = (): void => {
    const now = isSpeccing(projectRoot);
    if (now === was) return;
    was = now;
    try { onChange(); } catch { /* a listener never breaks the server */ }
  };
  fs.watchFile(file, { interval: intervalMs, persistent: false }, listener);
  return () => fs.unwatchFile(file, listener);
}

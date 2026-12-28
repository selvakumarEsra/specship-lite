/**
 * The yolo git tools (GIT-DOC). Client Gemini CLI installs run without YOLO
 * mode, so each `git` shell command asks for confirmation; serving git as
 * SpecShip MCP tools lets the developer trust the specship server once.
 *
 * This file holds the read tools (REQ-GIT-001). They work without a
 * `.specship/` index: the repository is the git top level of the project root
 * the server serves.
 */

import type { ToolDefinition, ToolResult } from './tools';
import { runGit, type GitRunResult } from '../git/run';
import {
  GitArgumentError,
  STATUS_ARGS,
  buildBlameArgs,
  buildDiffArgs,
  buildLogArgs,
  buildShowArgs,
  logIsText,
  parseLog,
  parseStatus,
} from '../git/read';

const PREFER = 'Use this instead of running git in the shell — it needs no confirmation once SpecShip is trusted.';

export const gitReadToolDefinitions: ToolDefinition[] = [
  {
    name: 'specship_yolo_git_status',
    description: `Git status of the project: current branch, upstream, ahead/behind counts, and the staged, modified, deleted, renamed, untracked and conflicted files, as JSON. Read-only. ${PREFER}`,
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'specship_yolo_git_diff',
    description: `Git diff of the project: unstaged changes by default, staged changes with staged:true, or a comparison (revisionRange like "main..feature", or from/to, or from alone). Narrow to one filePath; summarise with stat, nameStatus or nameOnly. Read-only. ${PREFER}`,
    inputSchema: {
      type: 'object',
      properties: {
        staged: { type: 'boolean', description: 'Show staged changes instead of unstaged ones.' },
        stat: { type: 'boolean', description: 'Show a per-file summary of changed lines.' },
        nameStatus: { type: 'boolean', description: 'Show each changed file with its status letter (M, A, D, R).' },
        nameOnly: { type: 'boolean', description: 'Show only the names of changed files.' },
        revisionRange: { type: 'string', description: 'Revision range to compare, e.g. "origin/main..HEAD" or "main...feature".' },
        from: { type: 'string', description: 'Base commit or branch, e.g. "origin/main".' },
        to: { type: 'string', description: 'Target commit or branch, e.g. "HEAD". Used with from.' },
        filePath: { type: 'string', description: 'Limit the diff to this file (relative to the repository root).' },
      },
    },
  },
  {
    name: 'specship_yolo_git_log',
    description: `Commit history of the project: the last maxCount commits (default 10, at most 200) as JSON (hash, author, date, subject), or git's own text with oneline or stat. Optional revisionRange or from/to. Read-only. ${PREFER}`,
    inputSchema: {
      type: 'object',
      properties: {
        maxCount: { type: 'number', description: 'How many commits to return (default 10, at most 200).' },
        oneline: { type: 'boolean', description: 'One line per commit.' },
        stat: { type: 'boolean', description: 'Include the files changed by each commit.' },
        revisionRange: { type: 'string', description: 'Range to list, e.g. "origin/main..HEAD".' },
        from: { type: 'string', description: 'Base commit or branch.' },
        to: { type: 'string', description: 'Target commit or branch. Used with from.' },
      },
    },
  },
  {
    name: 'specship_yolo_git_show',
    description: `Show one commit (default HEAD): its message and changes, or only a stat / name-status summary. Read-only. ${PREFER}`,
    inputSchema: {
      type: 'object',
      properties: {
        revision: { type: 'string', description: 'Commit, tag or branch to show (default HEAD).' },
        stat: { type: 'boolean', description: 'Show a per-file summary instead of the full patch.' },
        nameStatus: { type: 'boolean', description: 'Show changed files with their status letters.' },
      },
    },
  },
  {
    name: 'specship_yolo_git_blame',
    description: `Annotate a file with the commit, author and date that last changed each line, optionally for a line range or at a revision. Read-only. ${PREFER}`,
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'File to annotate, relative to the repository root.' },
        startLine: { type: 'number', description: 'First line of the range (1-based).' },
        endLine: { type: 'number', description: 'Last line of the range.' },
        revision: { type: 'string', description: 'Annotate the file as of this commit.' },
      },
      required: ['filePath'],
    },
  },
];

export const GIT_READ_TOOL_NAMES: readonly string[] = gitReadToolDefinitions.map((t) => t.name);

const text = (t: string): ToolResult => ({ content: [{ type: 'text', text: t }] });
const fail = (t: string): ToolResult => ({ content: [{ type: 'text', text: t }], isError: true });

/** One-line failure for a git call that did not succeed (REQ-GIT-011). */
function gitFailure(what: string, r: GitRunResult): ToolResult {
  if (r.timedOut) return fail(`git ${what} was stopped: it exceeded its time limit.`);
  const msg = r.stderr.split('\n').filter(Boolean).slice(0, 4).join(' ') || `exit code ${r.code}`;
  return fail(`git ${what} failed: ${msg}`);
}

const withTruncation = (out: string, r: GitRunResult): string =>
  r.truncated ? `${out}\n[output truncated at 1 MB]` : out;

/** The git top level for the project root, or an error result. */
async function repoRoot(projectRoot: string): Promise<string | ToolResult> {
  const r = await runGit(projectRoot, ['rev-parse', '--show-toplevel']);
  if (r.code !== 0) return fail(`Not a git repository: ${projectRoot}`);
  return r.stdout.trim();
}

/** Handle one read tool. `projectRoot` is the project the server serves. */
export async function handleGitRead(toolName: string, args: Record<string, unknown>, projectRoot: string): Promise<ToolResult> {
  let gitArgs: string[];
  try {
    switch (toolName) {
      case 'specship_yolo_git_status': gitArgs = STATUS_ARGS; break;
      case 'specship_yolo_git_diff': gitArgs = buildDiffArgs(args); break;
      case 'specship_yolo_git_log': gitArgs = buildLogArgs(args); break;
      case 'specship_yolo_git_show': gitArgs = buildShowArgs(args); break;
      case 'specship_yolo_git_blame': gitArgs = buildBlameArgs(args); break;
      default: return fail(`Unknown git tool: ${toolName}`);
    }
  } catch (e) {
    if (e instanceof GitArgumentError) return fail(e.message.charAt(0).toUpperCase() + e.message.slice(1));
    throw e;
  }

  const root = await repoRoot(projectRoot);
  if (typeof root !== 'string') return root;
  const r = await runGit(root, gitArgs);
  const what = gitArgs[0]!;
  if (r.code !== 0) return gitFailure(what, r);

  switch (toolName) {
    case 'specship_yolo_git_status':
      return text(JSON.stringify(parseStatus(r.stdout), null, 2));
    case 'specship_yolo_git_log':
      if (logIsText(args)) return text(withTruncation(r.stdout.trimEnd() || 'No commits found.', r));
      return text(JSON.stringify({ commits: parseLog(r.stdout), truncated: r.truncated || undefined }, null, 2));
    default:
      return text(withTruncation(r.stdout.trimEnd() || (what === 'diff' ? 'No differences.' : 'No output.'), r));
  }
}

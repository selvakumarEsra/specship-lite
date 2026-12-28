/**
 * Argument builders and parsers for the yolo git read tools (GIT-DOC,
 * REQ-GIT-001). Pure: no git is run here.
 *
 * Every user-supplied revision or path is checked before it is placed. A value
 * starting with `-` would be read by git as an option (`--output=…`,
 * `--ext-diff`), so it is refused (REQ-GIT-001.A5, P1). Paths always follow a
 * `--` separator.
 */

export class GitArgumentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GitArgumentError';
  }
}

/** Default and maximum commit counts for `git log` (REQ-GIT-001.A3). */
export const LOG_DEFAULT_COUNT = 10;
export const LOG_MAX_COUNT = 200;

/** Check one user-supplied revision or path; return it unchanged. */
export function safeValue(name: string, value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new GitArgumentError(`invalid argument: ${name} must be a string`);
  const v = value.trim();
  if (v === '') return undefined;
  if (v.startsWith('-')) throw new GitArgumentError(`invalid argument: ${name} "${v}" starts with "-"; options cannot be passed this way`);
  if (/[\0\r\n]/.test(v)) throw new GitArgumentError(`invalid argument: ${name} contains a control character`);
  return v;
}

const flag = (on: unknown): boolean => on === true;

export interface DiffInput {
  staged?: unknown;
  stat?: unknown;
  nameStatus?: unknown;
  nameOnly?: unknown;
  revisionRange?: unknown;
  from?: unknown;
  to?: unknown;
  filePath?: unknown;
}

export function buildDiffArgs(input: DiffInput): string[] {
  const range = safeValue('revisionRange', input.revisionRange);
  const from = safeValue('from', input.from);
  const to = safeValue('to', input.to);
  const file = safeValue('filePath', input.filePath);
  const args = ['diff', '--no-color', '--no-ext-diff'];
  if (flag(input.staged)) args.push('--staged');
  if (flag(input.stat)) args.push('--stat');
  if (flag(input.nameStatus)) args.push('--name-status');
  else if (flag(input.nameOnly)) args.push('--name-only');
  if (range) args.push(range);
  else if (from && to) args.push(`${from}..${to}`);
  else if (from) args.push(from);
  if (file) args.push('--', file);
  return args;
}

export interface LogInput {
  maxCount?: unknown;
  oneline?: unknown;
  stat?: unknown;
  revisionRange?: unknown;
  from?: unknown;
  to?: unknown;
}

/** Field and record separators for the structured log format. */
const FS = '\x1f';
const RS = '\x1e';
const LOG_FORMAT = `--format=%H${FS}%h${FS}%an${FS}%ae${FS}%aI${FS}%s${RS}`;

export function logCount(maxCount: unknown): number {
  if (typeof maxCount === 'number' && Number.isFinite(maxCount) && maxCount >= 1) {
    return Math.min(LOG_MAX_COUNT, Math.max(1, Math.floor(maxCount)));
  }
  return LOG_DEFAULT_COUNT;
}

/** True when the log is returned as git's own text rather than parsed commits. */
export function logIsText(input: LogInput): boolean {
  return flag(input.oneline) || flag(input.stat);
}

export function buildLogArgs(input: LogInput): string[] {
  const range = safeValue('revisionRange', input.revisionRange);
  const from = safeValue('from', input.from);
  const to = safeValue('to', input.to);
  const args = ['log', '--no-color', '-n', String(logCount(input.maxCount))];
  if (flag(input.oneline)) args.push('--oneline');
  if (flag(input.stat)) args.push('--stat');
  if (!logIsText(input)) args.push(LOG_FORMAT);
  if (range) args.push(range);
  else if (from && to) args.push(`${from}..${to}`);
  else if (from) args.push(from);
  args.push('--');
  return args;
}

export interface LogCommit {
  hash: string;
  shortHash: string;
  author: string;
  email: string;
  date: string;
  subject: string;
}

export function parseLog(stdout: string): LogCommit[] {
  return stdout
    .split(RS)
    .map((r) => r.replace(/^\s+/, ''))
    .filter(Boolean)
    .map((r) => {
      const [hash = '', shortHash = '', author = '', email = '', date = '', subject = ''] = r.split(FS);
      return { hash, shortHash, author, email, date, subject };
    });
}

export interface ShowInput {
  revision?: unknown;
  stat?: unknown;
  nameStatus?: unknown;
}

export function buildShowArgs(input: ShowInput): string[] {
  const rev = safeValue('revision', input.revision) ?? 'HEAD';
  const args = ['show', '--no-color', '--no-ext-diff'];
  if (flag(input.stat)) args.push('--stat');
  else if (flag(input.nameStatus)) args.push('--name-status');
  args.push(rev, '--');
  return args;
}

export interface BlameInput {
  filePath?: unknown;
  startLine?: unknown;
  endLine?: unknown;
  revision?: unknown;
}

const lineNo = (name: string, v: unknown): number | undefined => {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) {
    throw new GitArgumentError(`invalid argument: ${name} must be a whole number of 1 or more`);
  }
  return v;
};

export function buildBlameArgs(input: BlameInput): string[] {
  const file = safeValue('filePath', input.filePath);
  if (!file) throw new GitArgumentError('invalid argument: filePath is required');
  const rev = safeValue('revision', input.revision);
  const start = lineNo('startLine', input.startLine);
  const end = lineNo('endLine', input.endLine);
  if (start !== undefined && end !== undefined && end < start) {
    throw new GitArgumentError('invalid argument: endLine is before startLine');
  }
  const args = ['blame', '--date=short'];
  if (start !== undefined) args.push('-L', `${start},${end ?? ''}`);
  if (rev) args.push(rev);
  args.push('--', file);
  return args;
}

export const STATUS_ARGS = ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all'];

export interface StatusReport {
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  staged: Array<{ path: string; status: string }>;
  modified: string[];
  deleted: string[];
  renamed: Array<{ from: string; to: string }>;
  untracked: string[];
  conflicted: string[];
  clean: boolean;
}

const STAGE_NAMES: Record<string, string> = { M: 'modified', A: 'added', D: 'deleted', R: 'renamed', C: 'copied', T: 'type-changed' };

/** Parse `git status --porcelain=v2 --branch -z`. */
export function parseStatus(stdout: string): StatusReport {
  const r: StatusReport = {
    branch: null, upstream: null, ahead: 0, behind: 0,
    staged: [], modified: [], deleted: [], renamed: [], untracked: [], conflicted: [], clean: true,
  };
  const entries = stdout.split('\0');
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!;
    if (!e) continue;
    if (e.startsWith('# branch.head ')) {
      const h = e.slice('# branch.head '.length);
      r.branch = h === '(detached)' ? null : h;
    } else if (e.startsWith('# branch.upstream ')) {
      r.upstream = e.slice('# branch.upstream '.length);
    } else if (e.startsWith('# branch.ab ')) {
      const m = /\+(\d+) -(\d+)/.exec(e);
      if (m) { r.ahead = Number(m[1]); r.behind = Number(m[2]); }
    } else if (e.startsWith('1 ') || e.startsWith('2 ')) {
      const ordinary = e.startsWith('1 ');
      const parts = e.split(' ');
      const xy = parts[1] ?? '..';
      const p = parts.slice(ordinary ? 8 : 9).join(' ');
      const x = xy[0]!;
      const y = xy[1]!;
      if (!ordinary) {
        const orig = entries[++i] ?? '';
        r.renamed.push({ from: orig, to: p });
      }
      if (x !== '.') r.staged.push({ path: p, status: STAGE_NAMES[x] ?? x });
      if (y === 'M' || y === 'T') r.modified.push(p);
      if (y === 'D') r.deleted.push(p);
    } else if (e.startsWith('u ')) {
      r.conflicted.push(e.split(' ').slice(10).join(' '));
    } else if (e.startsWith('? ')) {
      r.untracked.push(e.slice(2));
    }
  }
  r.clean = !r.staged.length && !r.modified.length && !r.deleted.length && !r.untracked.length && !r.conflicted.length;
  return r;
}

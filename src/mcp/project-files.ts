/**
 * The project's files as the developer sees them, and a text search over
 * them (TOOLFIT-DOC, REQ-TOOLFIT-011).
 *
 * The code graph holds symbols. A request that names a file, or asks where a
 * word is used, may match no symbol; answering "nothing found" costs the
 * model a second, third and fourth call to get what one call could return.
 */

import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { credentialFilePaths } from '../connectors/config';
import { decideRead } from '../guard/guardrails';

export const LIST_MAX_FILES = 5_000;
export const TEXT_MATCH_MAX_LINES = 60;
export const TEXT_MATCH_LINE_CHARS = 200;
const SEARCH_MAX_FILE_BYTES = 1024 * 1024;
const SKIP_DIRS = new Set(['.git', '.specship', 'node_modules', 'dist', 'build', 'target', 'out', '.gradle', '.idea', '.venv', '__pycache__']);

/**
 * Every file of the project that is not ignored, relative with forward
 * slashes, sorted. Uses git when the project is a repository, so `.gitignore`
 * decides; otherwise walks the folder and skips build and tool folders.
 */
export function listProjectFiles(root: string, max = LIST_MAX_FILES): string[] {
  let out: string[] | null = null;
  try {
    const raw = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], {
      cwd: root, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 32 * 1024 * 1024, timeout: 15_000,
    });
    out = raw.split('\0').filter(Boolean);
  } catch {
    out = null;
  }
  if (out === null) {
    out = [];
    const walk = (dir: string, rel: string): void => {
      if (out!.length >= max) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) {
          if (!SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name), r);
        } else if (e.isFile()) out!.push(r);
      }
    };
    walk(root, '');
  }
  return out
    .filter((f) => !f.startsWith('.specship/') && !f.startsWith('.git/') && fs.existsSync(path.join(root, f)))
    .sort()
    .slice(0, max);
}

const STOP = new Set([
  'the', 'and', 'for', 'with', 'this', 'that', 'from', 'what', 'where', 'when', 'which', 'does', 'how', 'used', 'use', 'uses', 'using',
  'find', 'show', 'list', 'word', 'words', 'file', 'files', 'code', 'project', 'into', 'are', 'was', 'not', 'all', 'any', 'can', 'has', 'have', 'its',
  'work', 'works', 'about', 'there', 'their', 'function', 'functions', 'class', 'method', 'call', 'calls', 'called',
]);

/** The words of a request worth searching for as text. */
export function searchWords(query: string): string[] {
  const seen = new Set<string>();
  for (const w of query.toLowerCase().split(/[^a-z0-9_$.-]+/)) {
    const word = w.replace(/^[.-]+|[.-]+$/g, '');
    if (word.length >= 3 && !STOP.has(word)) seen.add(word);
  }
  return [...seen].slice(0, 8);
}

/** The files a request names: an exact project path, or a file name only one file has. */
export function namedFiles(query: string, files: readonly string[]): string[] {
  const set = new Set(files);
  const byName = new Map<string, string[]>();
  for (const f of files) {
    const b = f.slice(f.lastIndexOf('/') + 1);
    byName.set(b, [...(byName.get(b) ?? []), f]);
  }
  const out: string[] = [];
  for (const raw of query.split(/[\s,;'"`()]+/)) {
    const t = raw.replace(/\\/g, '/').replace(/^\.\//, '').replace(/[.:?!]+$/, '');
    if (!t) continue;
    const hit = set.has(t) ? t : t.includes('.') && byName.get(t)?.length === 1 ? byName.get(t)![0]! : null;
    if (hit && !out.includes(hit)) out.push(hit);
  }
  return out;
}

export interface TextMatch { file: string; line: number; text: string; words: number }

/**
 * Lines that hold any of `words`, ignoring case: the lines holding the most
 * different words first, then by file and line. Binary files, files over
 * 1 MB and credential files are skipped.
 */
export function searchText(root: string, words: readonly string[], files: readonly string[], env: NodeJS.ProcessEnv = process.env): { matches: TextMatch[]; total: number; fileCount: number } {
  const creds = credentialFilePaths(env);
  const all: TextMatch[] = [];
  const hitFiles = new Set<string>();
  if (words.length === 0) return { matches: [], total: 0, fileCount: 0 };
  for (const f of files) {
    const abs = path.join(root, f);
    let buf: Buffer;
    try {
      const st = fs.statSync(abs);
      if (!st.isFile() || st.size > SEARCH_MAX_FILE_BYTES) continue;
      if (!decideRead(abs, creds).allow) continue;
      buf = fs.readFileSync(abs);
    } catch {
      continue;
    }
    if (buf.subarray(0, 8192).includes(0)) continue;
    const lines = buf.toString('utf-8').split('\n');
    for (let i = 0; i < lines.length; i++) {
      const low = lines[i]!.toLowerCase();
      let n = 0;
      for (const w of words) if (low.includes(w)) n++;
      if (n === 0) continue;
      hitFiles.add(f);
      if (all.length < 5_000) all.push({ file: f, line: i + 1, text: lines[i]!.trim().slice(0, TEXT_MATCH_LINE_CHARS), words: n });
    }
  }
  const total = all.length;
  all.sort((a, b) => b.words - a.words || (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
  return { matches: all.slice(0, TEXT_MATCH_MAX_LINES), total, fileCount: hitFiles.size };
}

/** The text-search part of an answer, or null when no line matches. */
export function formatTextMatches(query: string, root: string, files: readonly string[], env: NodeJS.ProcessEnv = process.env): string | null {
  const words = searchWords(query);
  const { matches, total, fileCount } = searchText(root, words, files, env);
  if (matches.length === 0) return null;
  const shown = matches.length < total ? ` (the ${matches.length} best of ${total})` : '';
  return [
    `## Text matches for ${words.map((w) => `"${w}"`).join(', ')}: ${total} line(s) in ${fileCount} file(s)${shown}`,
    '',
    ...matches.map((m) => `${m.file}:${m.line}: ${m.text}`),
    '',
    'This is every place the text appears in the project\'s files. To see a file whole, call specship_read with its path.',
  ].join('\n');
}

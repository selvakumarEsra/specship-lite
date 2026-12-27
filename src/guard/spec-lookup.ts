/**
 * File-based lookup of one requirement in `specs/` — fast enough for a hook
 * (no index), used by the prompt router (criteria) and by `build` (the plan's
 * files: the requirement's `implementations:` and `verifies:` paths).
 */

import * as fs from 'fs';
import * as path from 'path';

export interface RequirementInfo {
  id: string;
  title: string;
  file: string;
  criteria: Array<{ id: string; text: string }>;
  implementationFiles: string[];
  testFiles: string[];
  jiraKey?: string;
}

function walk(dir: string, out: string[], depth = 0): void {
  if (depth > 6) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'ledgers') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out, depth + 1);
    else if (e.name.endsWith('.md')) out.push(p);
  }
}

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function findRequirement(projectRoot: string, reqId: string): RequirementInfo | null {
  const files: string[] = [];
  walk(path.join(projectRoot, 'specs'), files);
  const marker = new RegExp(`<!--\\s*id:\\s*${escape(reqId)}\\s*-->`);
  for (const file of files) {
    let src: string;
    try {
      src = fs.readFileSync(file, 'utf-8');
    } catch {
      continue;
    }
    const m = marker.exec(src);
    if (!m) continue;
    const after = src.slice(m.index + m[0].length);
    // The block ends at the next requirement-level marker (an id without a `.A`/`.P` suffix).
    const next = /<!--\s*id:\s*([A-Z0-9_-]+)\s*-->/g;
    let end = after.length;
    let n: RegExpExecArray | null;
    while ((n = next.exec(after))) {
      if (!n[1]!.includes('.')) {
        end = n.index;
        break;
      }
    }
    const block = after.slice(0, end);
    const title = (/^\s*#+\s*(.+)$/m.exec(block)?.[1] ?? reqId).trim();
    const criteria: Array<{ id: string; text: string }> = [];
    const crit = new RegExp(`<!--\\s*id:\\s*(${escape(reqId)}\\.A\\d+)\\s*-->\\s*\\n\\s*-\\s*(.+)`, 'g');
    let c: RegExpExecArray | null;
    while ((c = crit.exec(block))) criteria.push({ id: c[1]!, text: c[2]!.trim() });
    const bullets = (key: string): string[] => {
      const sec = new RegExp(`^${key}:\\s*\\n((?:\\s+-\\s+.+\\n?)+)`, 'm').exec(block);
      if (!sec) return [];
      return sec[1]!
        .split('\n')
        .map((l) => l.replace(/^\s+-\s+/, '').trim())
        .filter(Boolean)
        .map((b) => {
          const idx = b.indexOf(':');
          return (idx > 0 ? b.slice(0, idx) : b).trim();
        });
    };
    const fm = /^---\n([\s\S]*?)\n---/.exec(src)?.[1] ?? '';
    const jira = new RegExp(`^jira_issue(?:_${escape(reqId)})?:\\s*([A-Z][A-Z0-9]+-\\d+)`, 'm').exec(fm)?.[1];
    return {
      id: reqId,
      title,
      file: path.relative(projectRoot, file).replace(/\\/g, '/'),
      criteria,
      implementationFiles: [...new Set(bullets('implementations'))],
      testFiles: [...new Set(bullets('verifies'))],
      jiraKey: jira,
    };
  }
  return null;
}

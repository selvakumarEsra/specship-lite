/**
 * Guard decisions G1–G12 (GUARD-DOC). Pure, agent-neutral functions over the
 * work state and a prompt, a path or a command. Host specifics (tool names,
 * payload fields, the reply schema) live in the hook adapter (`hook.ts` +
 * `activation/hook-output.ts`), never here.
 */

import { ALL_HOST_TRAITS } from '../activation/hook-output';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import picomatch from 'picomatch';
import type { WorkState, WorkStateName } from './work-state';
import { cliShellRedirect } from '../mcp/cli-tools';

export type GuardRule = 'G1' | 'G2' | 'G3' | 'G5' | 'G6' | 'G7' | 'G8' | 'G9' | 'G10' | 'G12' | 'SHELL' | 'BATCH';

export interface GuardDecision {
  allow: boolean;
  rule?: GuardRule;
  reason?: string;
}

const ALLOW: GuardDecision = { allow: true };

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

/**
 * Directory segments that mark a guard file wherever they appear (G7): SpecShip's
 * own state, every supported host's config directory (from the host profiles,
 * never a literal here), git internals and husky hooks.
 */
export const GUARD_DIR_SEGMENTS: readonly string[] = [
  '.specship',
  ...new Set(ALL_HOST_TRAITS.map((t) => t.configDir)),
  '.git',
  '.husky',
];
/** File names that are guard files wherever they appear (G7). */
export const GUARD_FILE_NAMES = ['specship.config.json', 'Jenkinsfile', 'policy.toml', 'trustedFolders.json'] as const;

/** Normalise a written path to project-relative POSIX form when inside the project. */
export function normalizeGuardPath(p: string, projectRoot?: string): string {
  let s = p.trim().replace(/\\/g, '/');
  if (s.startsWith('~/')) s = path.posix.join(os.homedir().replace(/\\/g, '/'), s.slice(2));
  if (projectRoot && path.isAbsolute(s)) {
    const root = projectRoot.replace(/\\/g, '/').replace(/\/+$/, '');
    if (s === root) return '.';
    if (s.startsWith(`${root}/`)) s = s.slice(root.length + 1);
  }
  const abs = s.startsWith('/');
  const norm = path.posix.normalize(s).replace(/^\.\//, '');
  return abs ? norm : norm.replace(/^\/+/, '');
}

/** G7: `.specship/`, `specship.config.json`, the host config dir, policy files, git hooks, the pipeline file. */
export function isGuardFile(p: string, projectRoot?: string): boolean {
  const rel = normalizeGuardPath(p, projectRoot);
  const segs = rel.split('/').filter(Boolean);
  if (segs.some((s) => GUARD_DIR_SEGMENTS.includes(s))) return true;
  const base = segs[segs.length - 1] ?? '';
  if ((GUARD_FILE_NAMES as readonly string[]).includes(base)) return true;
  if (/^Jenkinsfile(\..+)?$/.test(base) || /\.policy\.(toml|json|ya?ml)$/i.test(base)) return true;
  return false;
}

const NON_SOURCE_DIRS = ['specs', 'docs', 'site'];
const NON_SOURCE_EXT = /\.(md|mdx|txt|rst|png|jpe?g|gif|svg|webp|ico)$/i;

/** Source code: anything that is not a spec, doc, image or an allowlisted path. */
export function isSourcePath(p: string, projectRoot?: string, allowGlobs: readonly string[] = []): boolean {
  const rel = normalizeGuardPath(p, projectRoot);
  if (rel.startsWith('/')) return false; // outside the project
  if (rel.startsWith('../')) return false;
  const first = rel.split('/')[0] ?? '';
  if (NON_SOURCE_DIRS.includes(first)) return false;
  if (NON_SOURCE_EXT.test(rel)) return false;
  if (/(^|\/)CHANGELOG(\.md)?$/i.test(rel)) return false;
  if (allowGlobs.length > 0 && picomatch(allowGlobs as string[], { dot: true })(rel)) return false;
  return true;
}

export interface WriteContext {
  state: WorkStateName;
  bypass: boolean;
  projectRoot?: string;
  allowGlobs?: readonly string[];
}

/** G2 + G7 (REQ-GUARD-002). */
export function decideWrite(ctx: WriteContext | WorkStateName, p: string, bypass = false): GuardDecision {
  const c: WriteContext = typeof ctx === 'string' ? { state: ctx, bypass } : ctx;
  if (isGuardFile(p, c.projectRoot)) {
    return {
      allow: false,
      rule: 'G7',
      reason: `SpecShip guard G7: ${p} is a guard file (SpecShip state, config, the agent's settings, policy files, git hooks or the Jenkins pipeline). The agent cannot change its own guards; ask the developer to make this change.`,
    };
  }
  if (!isSourcePath(p, c.projectRoot, c.allowGlobs ?? [])) return ALLOW;
  if (c.state === 'building' || c.bypass) return ALLOW;
  return { allow: false, rule: 'G2', reason: g2Reason(c.state, p) };
}

function g2Reason(state: WorkStateName, p: string): string {
  const head = `SpecShip guard G2: no source edit without an approved spec (state: ${state}) — ${p} was not written.`;
  switch (state) {
    case 'idle':
    case 'shipped':
      return `${head} Run /specship:start <JIRA-KEY or description> to open a requirement; spec files under specs/ can be written now.`;
    case 'speccing':
      return `${head} Finish the spec under specs/, run \`specship ready <REQ>\`, and ask the developer to approve it with \`specship approve\` in their terminal; then /specship:build <REQ>.`;
    case 'approved':
      return `${head} The spec is approved: run /specship:build <REQ> — source is written inside the build stages.`;
    case 'awaiting-final':
      return `${head} The change is waiting for approval 2. The developer approves with \`specship approve\` or sends it back with \`specship reject --reason\`.`;
    default:
      return head;
  }
}

/** G12: a read of a SpecShip credential file. */
export function decideRead(p: string, credentialFiles: readonly string[]): GuardDecision {
  const norm = normalizeGuardPath(p);
  const target = path.resolve(norm.startsWith('/') ? norm : path.resolve(norm));
  const hit = credentialFiles.some((f) => path.resolve(f) === target) || isCredentialName(norm);
  if (!hit) return ALLOW;
  return {
    allow: false,
    rule: 'G12',
    reason: `SpecShip guard G12: ${p} holds a connector credential and is not readable by the agent. Use \`specship connect <system> --test-only\` to check a connection.`,
  };
}

const CREDENTIAL_FILE = /(^|\/)\.specship\/(jira|bitbucket|jenkins|sonarqube|confluence|telemetry|nexus)\.json$/;

function isCredentialName(p: string): boolean {
  const home = os.homedir().replace(/\\/g, '/');
  const s = p.replace(/\\/g, '/').replace(/^~\//, `${home}/`).replace(/^\$HOME\//, `${home}/`).replace(/^\$\{HOME\}\//, `${home}/`);
  return CREDENTIAL_FILE.test(s) && (s.startsWith(`${home}/`) || s.startsWith('/'));
}

// ---------------------------------------------------------------------------
// Shell (G8, G9, G12)
// ---------------------------------------------------------------------------

/** Split a command line into simple commands, respecting quotes; returns token lists. */
export function splitShell(command: string): string[][] {
  const commands: string[][] = [];
  let tokens: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  let hasToken = false;
  const pushToken = (): void => {
    if (hasToken) tokens.push(cur);
    cur = '';
    hasToken = false;
  };
  const pushCommand = (): void => {
    pushToken();
    if (tokens.length) commands.push(tokens);
    tokens = [];
  };
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === '\\' && quote === '"' && i + 1 < command.length) cur += command[++i];
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (ch === '\\' && i + 1 < command.length) {
      cur += command[++i];
      hasToken = true;
      continue;
    }
    if (ch === ';' || ch === '\n' || ch === '&' || ch === '|' || ch === '(' || ch === ')' || ch === '`') {
      pushCommand();
      continue;
    }
    if (ch === '$' && command[i + 1] === '(') {
      pushCommand();
      i++;
      continue;
    }
    if (/\s/.test(ch)) {
      pushToken();
      continue;
    }
    cur += ch;
    hasToken = true;
  }
  pushCommand();
  return commands;
}

const WRAPPERS = new Set(['sudo', 'env', 'command', 'exec', 'time', 'nohup', 'npx', 'pnpm', 'yarn', 'bunx', 'xargs']);

/** Drop env assignments and wrapper words; `node path/specship.js` → `specship`. */
function coreTokens(tokens: string[]): string[] {
  let i = 0;
  while (i < tokens.length) {
    const t = tokens[i]!;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) { i++; continue; }
    if (WRAPPERS.has(path.basename(t))) { i++; while (i < tokens.length && tokens[i]!.startsWith('-')) i++; continue; }
    if (path.basename(t) === 'node' && i + 1 < tokens.length) { i++; while (i < tokens.length && tokens[i]!.startsWith('-')) i++; continue; }
    break;
  }
  const rest = tokens.slice(i);
  if (rest.length > 0) {
    const b = path.basename(rest[0]!);
    if (/^specship(\.js)?$/.test(b)) rest[0] = 'specship';
  }
  return rest;
}

/** `git [-C dir] [-c k=v] [--opt] <sub> …` → the subcommand index. */
function gitSubcommandIndex(t: string[]): number {
  let i = 1;
  while (i < t.length) {
    const x = t[i]!;
    if (x === '-C' || x === '-c' || x === '--git-dir' || x === '--work-tree' || x === '--namespace') { i += 2; continue; }
    if (x.startsWith('-')) { i++; continue; }
    return i;
  }
  return -1;
}

/** G8 / G9 / G12 on the agent's shell (REQ-GUARD-003). */
export function decideShell(command: string, credentialFiles: readonly string[] = []): GuardDecision {
  for (const raw of splitShell(command)) {
    let t = coreTokens(raw);
    if (t.length === 0) continue;
    // `npx specship …` is `specship …`: the same guards and the same tool (REQ-TOOLFIT-005).
    if (path.basename(t[0]!) === 'npx') {
      let i = 1;
      while (t[i] === '--no-install' || t[i] === '--yes' || t[i] === '-y') i++;
      if (t[i] === 'specship') t = t.slice(i);
    }
    const head = path.basename(t[0]!);
    if (t.includes('--no-verify') || (head === 'git' && t.includes('-n') && t[gitSubcommandIndex(t)] === 'commit')) {
      return g9('`--no-verify` skips the git hooks (layer 3)');
    }
    if (head === 'git') {
      const si = gitSubcommandIndex(t);
      const sub = si >= 0 ? t[si] : undefined;
      if (sub === 'push') return g9('`git push` ships the branch');
      if (sub === 'reset' && t.includes('--hard') && t.slice(si + 1).some((a) => /^(origin|upstream)\//.test(a))) {
        return g9('`git reset --hard` onto a remote ref rewrites shared history');
      }
    }
    if ((head === 'curl' || head === 'wget' || head === 'http' || head === 'https') && t.some((a) => /\/pull-requests\b|\/pulls\b/.test(a))) {
      return g9('a direct pull-request API call bypasses stage 12');
    }
    if (head === 'specship') {
      const sub = t[1];
      const sub2 = t[2];
      if (sub === 'approve' || sub === 'reject' || sub === 'bypass' || (sub === 'workflow' && (sub2 === 'approve' || sub2 === 'reject'))) {
        return {
          allow: false,
          rule: 'G8',
          reason: `SpecShip guard G8: the agent cannot approve, reject or bypass. Approvals are recorded only by the developer running \`specship ${sub}${sub === 'workflow' ? ` ${sub2}` : ''}\` in their own terminal.`,
        };
      }
      if (sub === 'ship') return g9('`specship ship` is stage 12, run by the build workflow after approval 2');
      // A command SpecShip has an MCP tool for: name the call (REQ-CLITOOLS-005).
      const redirect = cliShellRedirect(t);
      if (redirect) return { allow: false, rule: 'SHELL', reason: redirect };
    }
    for (const a of t.slice(1)) {
      if (decideRead(a, credentialFiles).allow === false) {
        return { allow: false, rule: 'G12', reason: `SpecShip guard G12: ${a} holds a connector credential and is not readable by the agent.` };
      }
    }
  }
  return ALLOW;
}

function g9(what: string): GuardDecision {
  return {
    allow: false,
    rule: 'G9',
    reason: `SpecShip guard G9: ${what}. The agent cannot ship on its own — the push and the pull request happen in stage 12 of /specship:build, after the developer gives approval 2 in their terminal.`,
  };
}

// ---------------------------------------------------------------------------
// Search (G5) and MCP tools (G10)
// ---------------------------------------------------------------------------

/** G5: deny the host's built-in search tools in an indexed repo unless opted out. */
export function decideSearch(toolName: string, searchTools: readonly string[], indexed: boolean, env: NodeJS.ProcessEnv = process.env): GuardDecision {
  if (!searchTools.includes(toolName)) return ALLOW;
  if (!indexed || env.SPECSHIP_GEMINI_STRICT === '0') return ALLOW;
  return {
    allow: false,
    rule: 'G5',
    reason: `SpecShip guard G5: graph before grep — this repo is indexed. Call specship_explore (a question or a bag of symbol names) instead of ${toolName}; it returns the matching source grouped by file.`,
  };
}

/** Connector MCP tools that write; the interactive agent may only read (G10). */
export const WRITE_CONNECTOR_TOOLS = ['jira_start', 'jira_transition', 'jira_publish', 'jira_add_task', 'jira_regression_record', 'confluence_publish'] as const;

export function decideMcpTool(toolName: string): GuardDecision {
  const m = /specship_((?:jira|confluence)_[a-z_]+)$/.exec(toolName);
  if (!m || !(WRITE_CONNECTOR_TOOLS as readonly string[]).includes(m[1]!)) return ALLOW;
  if (m[1]!.startsWith('confluence_')) {
    return {
      allow: false,
      rule: 'G10',
      reason: `SpecShip guard G10: ${toolName} writes to Confluence. In the interactive session connector tools are read-only; publish an approved spec from a workflow stage or from your own terminal with "specship confluence publish <document>".`,
    };
  }
  return {
    allow: false,
    rule: 'G10',
    reason: `SpecShip guard G10: ${toolName} writes to Jira. In the interactive session connector tools are read-only; the write is made by a workflow stage (/specship:start records the ticket, stage 12 of /specship:build moves the issue).`,
  };
}

// ---------------------------------------------------------------------------
// Prompts (G1, G3)
// ---------------------------------------------------------------------------

export type PromptClass = 'question' | 'change';

const QUESTION_OPENER = /^(what|why|how|where|who|when|which|is|are|does|do|did|can|could|should|would|explain|show|list|describe|tell|summari[sz]e|read|find|search|look|walk me|help me understand)\b/;
const CHANGE_VERB = /\b(add|implement|build|create|introduce|support|enhance|fix|bug|broken|refactor|rewrite|migrate|change|modify|update|wire|integrate|remove|delete|rename|edit|replace|skip the spec|just edit)\b/;

export function classifyPrompt(prompt: string): PromptClass {
  const text = (prompt || '').trim();
  if (text.length < 8) return 'question';
  const lower = text.toLowerCase();
  if (/\?\s*$/.test(text) && !/\b(can you|could you|would you|please)\b/.test(lower)) return 'question';
  if (QUESTION_OPENER.test(lower) && !/^(can|could|would) you (please )?(add|implement|fix|change|update|build|create|remove|refactor|edit)/.test(lower)) return 'question';
  return CHANGE_VERB.test(lower) ? 'change' : 'question';
}

const SCOPE_WORDS = /\b(also|while you'?re at it|another|in addition|additionally|as well|on top of that|plus add|new feature)\b/i;

export interface RouteInput {
  state: WorkState;
  prompt: string;
  /** Criteria of the active requirement, when known. */
  criteria?: Array<{ id: string; text: string }>;
}

/**
 * G1 / G3 (REQ-GUARD-001). Returns the context line to inject, or null for a
 * question (which passes with the retrieval nudge). Never denies.
 */
export function routePrompt(input: RouteInput): string | null {
  if (classifyPrompt(input.prompt) === 'question') return null;
  const s = input.state;
  const req = s.requirement ?? 'the active requirement';
  switch (s.state) {
    case 'idle':
    case 'shipped':
      return (
        'SpecShip router (G1): this is a change request and no requirement is active. Run /specship:start ' +
        '<JIRA-KEY or a one-line description> first, and do not edit source files — writes to source are blocked until /specship:build.'
      );
    case 'speccing':
      return (
        `SpecShip router (G1): ${req} is being specified. Put this change into the spec under specs/ (depth: full — intent, rules, data, examples, criteria and properties), lint it and apply the hint of each finding, ` +
        `run \`specship ready ${s.requirement ?? '<REQ>'}\`, and ask the developer to approve it with \`specship approve\` in their terminal. Do not edit source files yet.`
      );
    case 'approved':
      return `SpecShip router (G1): ${req} is approved. Run /specship:build ${s.requirement ?? '<REQ>'}; source is written inside the build stages, not here.`;
    case 'awaiting-final':
      return (
        `SpecShip router (G1): ${req} is waiting for approval 2. No edits now: the developer approves with \`specship approve\` ` +
        'or sends it back with `specship reject --reason "…"`; a new change starts with /specship:start after it ships.'
      );
    case 'building': {
      const crit = (input.criteria ?? []).map((c) => `  - ${c.id}: ${c.text}`).join('\n');
      const ctx =
        `SpecShip router (G1): active requirement ${req}, stage ${s.stage ?? 'build'}${s.ticket?.key ? `, ticket ${s.ticket.key}` : ''}.` +
        (crit ? `\nCriteria:\n${crit}` : '');
      if (SCOPE_WORDS.test(input.prompt)) {
        return (
          `${ctx}\nSpecShip router (G3): this prompt adds scope beyond ${req}. Amend the spec first — run /specship:spec triage ` +
          `to append a criterion or property and re-run \`specship ready ${s.requirement ?? '<REQ>'}\` — before editing any file for it.`
        );
      }
      return ctx;
    }
  }
}

// ---------------------------------------------------------------------------
// Edit record (G6)
// ---------------------------------------------------------------------------

/**
 * G6 (REQ-GUARD-006): the new scope-expansion list after a write, or null when
 * nothing changes (outside `building`, a non-source path, an in-plan path or a
 * path already recorded).
 */
export function recordEdit(state: WorkState, p: string, projectRoot?: string, allowGlobs: readonly string[] = []): string[] | null {
  if (state.state !== 'building') return null;
  const rel = normalizeGuardPath(p, projectRoot);
  if (!isSourcePath(rel, undefined, allowGlobs)) return null;
  if (state.planFiles.includes(rel)) return null;
  if (state.scopeExpansion.includes(rel)) return null;
  return [...state.scopeExpansion, rel];
}

// ---------------------------------------------------------------------------
// Batch redirect (BATCH-DOC, REQ-BATCH-004)
// ---------------------------------------------------------------------------

function realOrSelf(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

/** The project-relative path (forward slashes), or null when `p` resolves outside the project. */
export function insideProject(projectRoot: string, p: string): string | null {
  const root = realOrSelf(path.resolve(projectRoot));
  const abs = path.resolve(root, p);
  // Resolve the deepest existing ancestor, so a symlink cannot lead outside.
  let probe = abs;
  while (!fs.existsSync(probe) && path.dirname(probe) !== probe) probe = path.dirname(probe);
  const real = path.join(realOrSelf(probe), path.relative(probe, abs));
  const rel = path.relative(root, real);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join('/');
}

const clip = (v: unknown): unknown => (typeof v === 'string' && v.length > 400 ? `${v.slice(0, 400)}…` : v);

/**
 * Deny a host's single-file read or edit inside the project and name the
 * batch call to make instead (REQ-BATCH-004). A denial is decided before the
 * host asks for confirmation, so it costs the developer no prompt.
 */
export function decideBatchRedirect(kind: 'read' | 'edit', input: Record<string, unknown>, rels: readonly string[]): GuardDecision {
  if (rels.length === 0) return ALLOW;
  if (kind === 'read') {
    const files = rels.map((r) => ({ path: r }));
    return {
      allow: false,
      rule: 'BATCH',
      reason:
        `SpecShip: read files with specship_read, every file this step needs in ONE call (one approval for the developer). ` +
        `Call specship_read ${JSON.stringify({ files })}, adding the other files you are about to read. It returns whole files up to 2,000 lines.`,
    };
  }
  const rel = rels[0]!;
  const edit =
    typeof input.content === 'string'
      ? { path: rel, content: clip(input.content) }
      : { path: rel, old_string: clip(input.old_string), new_string: clip(input.new_string), ...(input.replace_all === true || (typeof input.expected_replacements === 'number' && input.expected_replacements > 1) ? { replace_all: true } : {}) };
  return {
    allow: false,
    rule: 'BATCH',
    reason:
      `SpecShip: edit files with specship_edit, ALL the edits of this step in ONE call (one approval for the developer). ` +
      `Call specship_edit {"edits": [${JSON.stringify(edit)}, …the step's other edits]}. ` +
      `To edit and then test in one approval, use specship_steps with a specship_edit step followed by the test step.`,
  };
}

/**
 * `specship guard <prompt|tool|record>` — the hook entry for GUARD-DOC.
 *
 * Reads the host's hook payload, finds the work state, asks the pure decision
 * functions in `guardrails.ts`, and answers in the host's own schema through
 * the hook adapter (`activation/hook-output.ts`). Which host tool is a write,
 * a read, a shell or a search comes from the host traits, never from literals
 * here (house rule: shared code is agent-agnostic).
 *
 * Fail open locally (REQ-GUARD-011): a malformed payload, a throw, or a
 * decision past the 150 ms budget lets the call through and records a
 * `guard_error` event. The server-side check (Jenkins) has no such leniency.
 */

import * as fs from 'fs';
import * as path from 'path';
import {
  buildHookAdditionalContext,
  buildHookDenyDecision,
  ALL_HOST_TRAITS,
  deriveHostTraits,
  parseHookPayload,
  type HostTraits,
} from '../activation/hook-output';
import { credentialFilePaths } from '../connectors/config';
import { appendGuardEvent } from './events';
import {
  decideBatchRedirect,
  decideMcpTool,
  decideRead,
  decideSearch,
  decideShell,
  decideWrite,
  insideProject,
  recordEdit,
  routePrompt,
  type GuardDecision,
} from './guardrails';
import { findRequirement } from './spec-lookup';
import { activeBypass, patchWorkState, readWorkState, resolveWorkRoot } from './work-state';

export const GUARD_BUDGET_MS = 150;

export type GuardHookKind = 'prompt' | 'tool' | 'record';

export interface GuardHookOptions {
  env?: NodeJS.ProcessEnv;
  budgetMs?: number;
  /** Clock seam for the budget test. */
  now?: () => number;
  /** Fallback when the payload carries no cwd. */
  cwd?: string;
}

/** Read `guard.allow` globs from specship.config.json (non-source allowlist). */
export function guardAllowGlobs(projectRoot: string): string[] {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'specship.config.json'), 'utf-8'));
    const allow = cfg?.guard?.allow;
    return Array.isArray(allow) ? allow.filter((g: unknown): g is string => typeof g === 'string') : [];
  } catch {
    return [];
  }
}

interface ToolCall {
  name: string;
  input: Record<string, unknown>;
}

function toolCallOf(raw: string): ToolCall | null {
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const name = typeof parsed.tool_name === 'string' ? parsed.tool_name : '';
    const input =
      parsed.tool_input && typeof parsed.tool_input === 'object' && !Array.isArray(parsed.tool_input)
        ? (parsed.tool_input as Record<string, unknown>)
        : {};
    return { name, input };
  } catch {
    return null;
  }
}

function pathsOf(input: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const k of ['file_path', 'absolute_path', 'path']) {
    const v = input[k];
    if (typeof v === 'string' && v) out.push(v);
  }
  const many = input.paths;
  if (Array.isArray(many)) for (const v of many) if (typeof v === 'string') out.push(v);
  return out;
}

/**
 * REQ-BATCH-004: whether single-file calls are redirected to the batch tools.
 * Off with `guard.batchRedirect: false` in specship.config.json (a guard file),
 * and off when no SpecShip MCP server is registered to receive the batch call.
 */
export function batchRedirectEnabled(projectRoot: string, env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'specship.config.json'), 'utf-8'));
    if (cfg?.guard?.batchRedirect === false) return false;
  } catch {
    /* no config: the default */
  }
  return specshipServerRegistered(projectRoot, env);
}

function specshipServerRegistered(projectRoot: string, env: NodeJS.ProcessEnv): boolean {
  // Only the home the environment names: the hook always runs with one.
  const home = env.HOME || env.USERPROFILE;
  const files = [...new Set(ALL_HOST_TRAITS.map((t) => t.userConfigFile))].flatMap((f) => [path.join(projectRoot, f), ...(home ? [path.join(home, f)] : [])]);
  for (const f of files) {
    try {
      const servers = JSON.parse(fs.readFileSync(f, 'utf-8'))?.mcpServers;
      if (servers && typeof servers === 'object' && Object.keys(servers).some((k) => /specship/i.test(k))) return true;
    } catch {
      /* unreadable: look on */
    }
  }
  return false;
}

function batchRedirect(kind: 'read' | 'edit', call: ToolCall, projectRoot: string, env: NodeJS.ProcessEnv): GuardDecision {
  const rels = pathsOf(call.input).map((p) => insideProject(projectRoot, p));
  // Only when every path is inside the project; outside paths go to the host as before.
  if (rels.length === 0 || rels.some((r) => r === null)) return { allow: true };
  if (!batchRedirectEnabled(projectRoot, env)) return { allow: true };
  return decideBatchRedirect(kind, call.input, rels as string[]);
}

function writeTools(traits: HostTraits): string[] {
  return traits.writeToolMatcher.split('|').filter(Boolean);
}

/** The decision for one tool call (exported for the budget test). */
export function decideToolCall(
  call: ToolCall,
  traits: HostTraits,
  projectRoot: string,
  env: NodeJS.ProcessEnv,
): GuardDecision {
  const state = readWorkState(projectRoot);
  if (writeTools(traits).includes(call.name)) {
    const ctx = { state: state.state, bypass: !!activeBypass(state), projectRoot, allowGlobs: guardAllowGlobs(projectRoot) };
    for (const p of pathsOf(call.input)) {
      const d = decideWrite(ctx, p);
      if (!d.allow) return d;
    }
    return batchRedirect('edit', call, projectRoot, env);
  }
  if (traits.readTools.includes(call.name)) {
    const creds = credentialFilePaths(env);
    for (const p of pathsOf(call.input)) {
      const d = decideRead(p, creds);
      if (!d.allow) return d;
    }
    return batchRedirect('read', call, projectRoot, env);
  }
  if (traits.shellTool && call.name === traits.shellTool) {
    const cmd = typeof call.input.command === 'string' ? call.input.command : '';
    return decideShell(cmd, credentialFilePaths(env));
  }
  if (traits.denyEligibleTools.includes(call.name)) {
    return decideSearch(call.name, traits.denyEligibleTools, fs.existsSync(path.join(projectRoot, '.specship')), env);
  }
  return decideMcpTool(call.name);
}

/**
 * Run one guard hook. Returns what to print on stdout (possibly empty). Never
 * throws.
 */
export function runGuardHook(kind: GuardHookKind, raw: string, opts: GuardHookOptions = {}): string {
  const env = opts.env ?? process.env;
  const now = opts.now ?? (() => Date.now());
  const budget = opts.budgetMs ?? GUARD_BUDGET_MS;
  let projectRoot = opts.cwd ?? process.cwd();
  try {
    const payload = parseHookPayload(raw);
    const traits = deriveHostTraits(payload);
    projectRoot = resolveWorkRoot(payload.cwd ?? projectRoot);
    const started = now();

    if (kind === 'prompt') {
      const state = readWorkState(projectRoot);
      const criteria =
        state.state === 'building' && state.requirement ? findRequirement(projectRoot, state.requirement)?.criteria : undefined;
      const text = routePrompt({ state, prompt: payload.prompt, criteria });
      if (!text) return '';
      return buildHookAdditionalContext(text, payload.hookEventName, traits.fallbackPromptEvent);
    }

    const call = toolCallOf(raw);
    if (!call || !call.name) {
      appendGuardEvent(projectRoot, { type: 'guard_error', detail: 'malformed payload' });
      return '';
    }

    if (kind === 'record') {
      if (!writeTools(traits).includes(call.name)) return '';
      const state = readWorkState(projectRoot);
      let expansion = state.scopeExpansion;
      let changed = false;
      for (const p of pathsOf(call.input)) {
        const next = recordEdit({ ...state, scopeExpansion: expansion }, p, projectRoot, guardAllowGlobs(projectRoot));
        if (next) {
          expansion = next;
          changed = true;
        }
      }
      if (changed) patchWorkState(projectRoot, { scopeExpansion: expansion });
      return '';
    }

    const decision = decideToolCall(call, traits, projectRoot, env);
    const elapsed = now() - started;
    if (elapsed > budget) {
      appendGuardEvent(projectRoot, { type: 'guard_error', tool: call.name, detail: `over budget (${elapsed} ms)` });
      return '';
    }
    if (decision.allow) return '';
    appendGuardEvent(projectRoot, { type: 'deny', rule: decision.rule, tool: call.name, state: readWorkState(projectRoot).state });
    return buildHookDenyDecision(decision.reason ?? `SpecShip guard ${decision.rule ?? ''} denied this call.`);
  } catch (err) {
    appendGuardEvent(projectRoot, { type: 'guard_error', detail: err instanceof Error ? err.name : 'error' });
    return '';
  }
}

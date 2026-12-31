/**
 * Gemini CLI headless adapter (REQ-AGENTADAPT-007), against the installed
 * 0.28.0 source (DOM-SPECSHIP-008): piped stdin runs Gemini headless, and in
 * that mode every approval-needing tool not in `--allowed-tools` is removed,
 * so each step's tools are translated to Gemini's names. There is no deny or
 * append-system-prompt flag: `denied_tools` is refused, and the appended
 * system prompt leads the stdin prompt.
 */

import { ReadOnlySpecShipTools } from '../../mcp/readonly-tools';
import * as fs from 'fs';
import * as path from 'path';
import { geminiMcpToolName, probeGeminiVersion } from './gemini-version';
import type { PromptNode } from '../schemas/workflow';
import { EmitFn, HeadlessAgent, HeadlessInvocation, StreamParseState, TokenCounts, parseJsonLine, summarizeToolInput } from './types';

/** Claude-form built-in tool names → Gemini CLI 0.28 tool names. */
const BUILTIN_TOOLS: Record<string, string> = {
  Read: 'read_file',
  Write: 'write_file',
  Edit: 'replace',
  MultiEdit: 'replace',
  Bash: 'run_shell_command',
  Glob: 'glob',
  Grep: 'grep_search',
  LS: 'list_directory',
  WebFetch: 'web_fetch',
  WebSearch: 'google_web_search',
};
const MODEL_TIERS = new Set(['haiku', 'sonnet', 'opus']);

/** A bare SpecShip MCP tool name, the bundled workflows' tool vocabulary. */
export const SPECSHIP_SERVER_TOOL = /^specship_\w+$/;

/**
 * The model every SpecShip-lite workflow step runs on unless the step or
 * `workflow.agents.gemini.model` names another (REQ-LITE-011). One capable
 * model; stages differ in effort, not in model.
 */
export const DEFAULT_GEMINI_MODEL = 'gemini-3.8-flash';

/** Translate a step's allowed tools, or name the first one with no Gemini equivalent. */
export function translateGeminiTools(
  tools: string[],
  version: string | null = probeGeminiVersion(),
): { tools: string[] } | { error: string } {
  const out: string[] = [];
  for (const tool of tools) {
    let mapped: string | undefined;
    const mcp = tool.match(/^mcp__([A-Za-z0-9_-]+?)__(.+)$/);
    const shell = tool.match(/^Bash\((.+?)(?::\*)?\)$/);
    if (mcp) mapped = geminiMcpToolName(mcp[1]!, mcp[2]!, version);
    // A bare SpecShip server tool name (the bundled workflows' vocabulary).
    else if (SPECSHIP_SERVER_TOOL.test(tool)) mapped = geminiMcpToolName('specship', tool, version);
    else if (shell) mapped = `run_shell_command(${shell[1]!.trim()})`;
    else mapped = BUILTIN_TOOLS[tool];
    if (!mapped) return { error: `allowed tool "${tool}" has no Gemini CLI equivalent` };
    if (!out.includes(mapped)) out.push(mapped);
  }
  return { tools: out };
}

/**
 * The Gemini model for a step: a Gemini id as-is, a mapped tier alias, else
 * the configured default model, else {@link DEFAULT_GEMINI_MODEL}. A non-Gemini
 * id is never passed to Gemini.
 */
export function geminiModelFor(
  model: string | undefined,
  models: Record<string, string> | undefined,
  fallback: string = DEFAULT_GEMINI_MODEL,
): string {
  if (model && /^gemini/i.test(model)) return model;
  if (model && MODEL_TIERS.has(model) && models?.[model]) return models[model]!;
  return fallback;
}

/** A count as Gemini sent it: a non-negative finite number, else absent (never 0). */
function count(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER ? Math.round(v) : undefined;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function sum(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined && b === undefined) return undefined;
  const s = (a ?? 0) + (b ?? 0);
  return s <= Number.MAX_SAFE_INTEGER ? s : undefined;
}

/** Drop absent fields; undefined when nothing is left. */
function compact<T extends Record<string, unknown>>(o: T): T | undefined {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined) out[k] = v;
  return Object.keys(out).length ? (out as T) : undefined;
}

/**
 * One block of Gemini token stats (BASE-DOC REQ-BASE-006). Two shapes:
 *
 * - stream-json `result.stats` (Gemini CLI 0.28.0 output formatter):
 *   `input_tokens`, `output_tokens`, `total_tokens`, `cached`, `input`.
 * - `--output-format json` SessionMetrics `models[id].tokens`: `prompt`,
 *   `candidates`, `thoughts`, `total`, `cached` — output is candidates +
 *   thoughts. Whether a later CLI sends this inside stream-json is
 *   unconfirmed `[needs review]`, so both are read.
 */
function readTokenBlock(raw: Record<string, unknown>): { input?: number; output?: number; total?: number; cached?: number } | undefined {
  const t = isRecord(raw.tokens) ? raw.tokens : null;
  const input = count(raw.input_tokens) ?? (t ? count(t.prompt) : undefined);
  const output = count(raw.output_tokens) ?? (t ? sum(count(t.candidates), count(t.thoughts)) : undefined);
  const cached = count(raw.cached) ?? (t ? count(t.cached) : undefined);
  const total = count(raw.total_tokens) ?? (t ? count(t.total) : undefined) ?? (input !== undefined && output !== undefined ? sum(input, output) : undefined);
  return compact({ input, output, total, cached });
}

/**
 * Read token counts out of a Gemini `result` event's `stats`, defensively:
 * any value is accepted, nothing throws, and a field that is not a
 * non-negative number is left out (REQ-BASE-006.A3, .P1).
 */
export function readGeminiTokenStats(stats: unknown): TokenCounts | undefined {
  try {
    if (!isRecord(stats)) return undefined;
    const top = readTokenBlock(stats);
    let byModel: TokenCounts['byModel'];
    if (isRecord(stats.models)) {
      for (const [id, m] of Object.entries(stats.models)) {
        if (!isRecord(m)) continue;
        const block = readTokenBlock(m);
        if (!block) continue;
        byModel ??= {};
        byModel[id] = block;
      }
    }
    // No top-level counts but a per-model breakdown: the step's counts are its sum.
    let base = top;
    if (!base && byModel) {
      const ms = Object.values(byModel);
      const add = (k: 'input' | 'output' | 'total' | 'cached'): number | undefined =>
        ms.reduce<number | undefined>((acc, m) => (m[k] === undefined ? acc : sum(acc, m[k])), undefined);
      base = compact({ input: add('input'), output: add('output'), total: add('total'), cached: add('cached') });
    }
    return compact({ ...(base ?? {}), byModel }) as TokenCounts | undefined;
  } catch {
    return undefined;
  }
}

/** Parse one Gemini stream-json event (init / message / tool_use / error / result). */
export function handleGeminiStreamLine(line: string, emit: EmitFn, state: StreamParseState): void {
  const e = parseJsonLine(line);
  if (!e) return;
  // agy keys its events `event`; Gemini CLI keys them `type` (REQ-AGY-003).
  if (typeof e.event === 'string') {
    handleAgyStreamEvent(e, emit, state);
    return;
  }
  switch (e.type) {
    case 'init':
      state.sawStream = true;
      if (typeof e.model === 'string' && e.model) state.model = e.model;
      break;
    case 'message':
      state.sawStream = true;
      if (e.role === 'assistant' && typeof e.content === 'string' && e.content) {
        // Deltas are fragments of one turn; whole messages are separate turns.
        state.assistantText += e.delta === true || !state.assistantText ? e.content : `\n${e.content}`;
        emit('agent_message', { text: e.content });
      }
      break;
    case 'tool_use':
      state.sawStream = true;
      emit('tool_called', { name: e.tool_name, input: summarizeToolInput(e.parameters) });
      break;
    case 'result': {
      state.sawStream = true;
      const stats = e.stats as Record<string, unknown> | undefined;
      if (stats && typeof stats.duration_ms === 'number') state.durationMs = stats.duration_ms;
      const tokens = readGeminiTokenStats(e.stats);
      if (tokens) state.tokens = tokens;
      if (e.status === 'error') {
        const err = e.error as Record<string, unknown> | undefined;
        state.failure = typeof err?.message === 'string' ? err.message : 'Gemini CLI reported an error result';
      }
      break;
    }
    case 'error':
      state.sawStream = true;
      if (e.severity === 'error' && typeof e.message === 'string') state.failure = e.message;
      break;
  }
}

/** The two CLIs that can drive the Gemini agent (AGY-DOC). */
export type GeminiDriver = 'gemini' | 'agy';

/** True when an executable named `name` is on `env.PATH`. */
export function isOnPath(name: string, env: NodeJS.ProcessEnv): boolean {
  const exts = process.platform === 'win32' ? (env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';') : [''];
  for (const dir of (env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      try {
        const p = path.join(dir, name + ext);
        if (fs.statSync(p).isFile()) {
          if (process.platform !== 'win32') fs.accessSync(p, fs.constants.X_OK);
          return true;
        }
      } catch {
        // not here
      }
    }
  }
  return false;
}

/**
 * Which CLI runs a step, and its binary (REQ-AGY-001): an explicit
 * `SPECSHIP_GEMINI_DRIVER`, then an explicit binary override, then `gemini`
 * on PATH (it wins when both are installed — the enterprise CLI), then `agy`
 * on PATH, else `gemini` so the spawn error names the expected binary.
 */
export function resolveGeminiDriver(env: NodeJS.ProcessEnv): { driver: GeminiDriver; bin: string } | { error: string } {
  const geminiBin = env.SPECSHIP_GEMINI_BIN || 'gemini';
  const agyBin = env.SPECSHIP_AGY_BIN || 'agy';
  const explicit = env.SPECSHIP_GEMINI_DRIVER?.trim().toLowerCase();
  if (explicit) {
    if (explicit === 'gemini') return { driver: 'gemini', bin: geminiBin };
    if (explicit === 'agy') return { driver: 'agy', bin: agyBin };
    return { error: `SPECSHIP_GEMINI_DRIVER="${env.SPECSHIP_GEMINI_DRIVER}" is not a known driver (use gemini or agy)` };
  }
  if (env.SPECSHIP_GEMINI_BIN) return { driver: 'gemini', bin: geminiBin };
  if (env.SPECSHIP_AGY_BIN) return { driver: 'agy', bin: agyBin };
  if (isOnPath('gemini', env)) return { driver: 'gemini', bin: geminiBin };
  if (isOnPath('agy', env)) return { driver: 'agy', bin: agyBin };
  return { driver: 'gemini', bin: geminiBin };
}

/**
 * A step's agy invocation (REQ-AGY-002). agy takes the prompt as the
 * `--print` argument and reads nothing from stdin; it has no allowed-tools
 * flag, so an allowlist is reported as unenforced rather than silently dropped.
 */
/** The largest prompt agy can take as its one `--print` argument (REQ-AGY-002.A6). */
export function agyPromptLimit(platform: NodeJS.Platform): number {
  return platform === 'win32' ? 30_000 : 120_000;
}

export function buildAgyInvocation(node: PromptNode, env: NodeJS.ProcessEnv, bin = env.SPECSHIP_AGY_BIN || 'agy'): HeadlessInvocation | { error: string } {
  if (node.denied_tools && node.denied_tools.length > 0) {
    return { error: `denied_tools (${node.denied_tools.join(', ')}) cannot be enforced on agy — it has no deny flag` };
  }
  let prompt = node.systemPromptAppend ? `${node.systemPromptAppend.trimEnd()}\n\n---\n\n${node.prompt}` : node.prompt;
  // agy shows every tool and ends the turn on a denied call, where Gemini CLI
  // hides unlisted tools; so name what this step may call (REQ-AGY-002.A5).
  const listed = node.allowed_tools ?? [];
  if (listed.length > 0) {
    const writers = listed.filter((t) => t.startsWith('specship_') && !ReadOnlySpecShipTools.includes(t));
    prompt +=
      `\n\n---\n\nTool limits for this step: of SpecShip's tools you may call only the read-only ones (${ReadOnlySpecShipTools.join(', ')})` +
      `${writers.length ? ` and ${writers.join(', ')}` : ''}. Calling any other SpecShip tool is denied and ends this step as a failure.`;
  }
  // agy reads the prompt only from this one argument, and the OS caps an
  // argument (Linux 128 KiB per argument, Windows ~32 KiB per command line).
  // Refuse clearly rather than fail the spawn with E2BIG (REQ-AGY-002.A6).
  const limit = agyPromptLimit(process.platform);
  const size = process.platform === 'win32' ? prompt.length : Buffer.byteLength(prompt, 'utf8');
  if (size > limit) {
    return { error: `step ${node.id}'s prompt is ${size} ${process.platform === 'win32' ? 'characters' : 'bytes'}, over the ${limit} agy can take as one argument on this system; run this step on Gemini CLI, which reads the prompt from stdin` };
  }
  const args = ['--print', prompt, '--output-format', 'stream-json', '--mode', 'auto'];
  // Headless agy auto-denies MCP tools without an allow rule (REQ-AGY-002.A4);
  // `--settings` is session-only, so the user's agy settings stay untouched.
  // agy shows the agent every tool and ends the turn on a denial, so the
  // read-only tools are always allowed; only writers must be listed.
  const allowed = listed;
  const mcpRules = allowed.length === 0
    ? ['mcp(specship/*)']
    : [...new Set([...ReadOnlySpecShipTools, ...allowed.filter((t) => t.startsWith('specship_'))])].map((t) => `mcp(specship/${t})`);
  // A linked worktree's `.git` is a pointer file agy refuses to read without a
  // rule, ending the turn; the relative rule names only that one file.
  args.push('--settings', JSON.stringify({ permissions: { allow: [...mcpRules, 'read_file(.git)'] } }));
  const model = env.SPECSHIP_AGY_MODEL?.trim();
  if (model) args.push('--model', model);
  const warnings: string[] = [];
  const builtins = allowed.filter((t) => !t.startsWith('specship_'));
  if (builtins.length > 0) {
    warnings.push(`agy has no flag to restrict its built-in tools, so step ${node.id}'s allowlist (${builtins.join(', ')}) is not enforced; use Gemini CLI where it must be`);
  }
  return { bin, args, stdin: '', ...(warnings.length ? { warnings } : {}) };
}

/** agy `usage` → token counts (REQ-AGY-003.A2); thinking tokens count as output. */
function readAgyUsage(usage: unknown): TokenCounts | undefined {
  if (!isRecord(usage)) return undefined;
  const input = count(usage.input_tokens);
  const out = count(usage.output_tokens);
  const thinking = count(usage.thinking_tokens);
  const output = out === undefined && thinking === undefined ? undefined : sum(out, thinking);
  return compact({ input, output, total: count(usage.total_tokens), cached: count(usage.cache_read_tokens) });
}

/** Fold one agy stream-json event (init / step_update / result) into the step (REQ-AGY-003). */
export function handleAgyStreamEvent(e: Record<string, unknown>, emit: EmitFn, state: StreamParseState): void {
  switch (e.event) {
    case 'init':
      state.sawStream = true;
      break;
    case 'step_update': {
      state.sawStream = true;
      const u = e.step_update;
      if (!isRecord(u)) break;
      if (u.step_type === 'agent_response' && typeof u.text_delta === 'string' && u.text_delta) {
        state.assistantText += u.text_delta;
        if (u.text_delta.trim()) emit('agent_message', { text: u.text_delta });
      } else if (u.step_type === 'tool' && u.state === 'ACTIVE') {
        const info = isRecord(u.tool_info) ? u.tool_info : {};
        // agy capitalises parameter names (`Path`, `CommandLine`); lower them so the summary finds them.
        const params = isRecord(info.parameters)
          ? Object.fromEntries(Object.entries(info.parameters).map(([k, v]) => [k.toLowerCase(), v]))
          : info.parameters;
        emit('tool_called', { name: u.tool_name ?? info.name, input: summarizeToolInput(params) });
      }
      break;
    }
    case 'result': {
      state.sawStream = true;
      const r = e.result;
      if (!isRecord(r)) break;
      if (typeof r.response === 'string' && r.response.trim()) state.resultText = r.response.trim();
      const secs = r.duration_seconds;
      if (typeof secs === 'number' && Number.isFinite(secs) && secs >= 0) state.durationMs = Math.round(secs * 1000);
      const tokens = readAgyUsage(r.usage);
      if (tokens) state.tokens = tokens;
      if (typeof r.status === 'string' && r.status.toUpperCase() !== 'SUCCESS') {
        state.failure = typeof r.error === 'string' && r.error ? r.error : `agy reported status ${r.status}`;
      } else if (!(typeof r.response === 'string' && r.response.trim())) {
        // REQ-AGY-003.A4: an empty SUCCESS is what agy prints after auto-denying a tool.
        const denied = Array.isArray(r.denied_actions)
          ? r.denied_actions.map((d) => (isRecord(d) && typeof d.action === 'string' ? d.action : '')).filter(Boolean)
          : [];
        state.failure = denied.length
          ? `agy finished without a response after denying ${[...new Set(denied)].join(', ')} in headless mode (see the step log)`
          : 'agy finished without a response — most likely a tool was auto-denied in headless mode (see the step log)';
      }
      break;
    }
  }
}

export const geminiHeadlessAgent: HeadlessAgent = {
  id: 'gemini',
  displayName: 'Gemini CLI',
  // Gemini CLI sets GEMINI_CLI=1 for the shell commands it runs.
  launchedFrom: (env) => env.GEMINI_CLI === '1',
  // Read from Gemini CLI 0.28.0's own source on 2026-11-05.
  mcpClientNames: ['gemini-cli-mcp-client'],
  // SessionStart is shared with Claude Code, so it is deliberately absent.
  exclusiveHookEvents: ['BeforeAgent', 'BeforeTool', 'AfterTool'],
  build(node, config, env): HeadlessInvocation | { error: string } {
    const driver = resolveGeminiDriver(env);
    if ('error' in driver) return driver;
    if (driver.driver === 'agy') return buildAgyInvocation(node, env, driver.bin);
    if (node.denied_tools && node.denied_tools.length > 0) {
      return { error: `denied_tools (${node.denied_tools.join(', ')}) cannot be enforced on Gemini CLI — it has no deny flag` };
    }
    const args = ['--output-format', 'stream-json'];
    args.push('--model', geminiModelFor(node.model, config.models, config.model ?? DEFAULT_GEMINI_MODEL));
    if (node.allowed_tools && node.allowed_tools.length > 0) {
      const t = translateGeminiTools(node.allowed_tools);
      if ('error' in t) return t;
      // One flag per tool (REQ-AGENTADAPT-007.A6): Gemini CLI 0.74.1 takes only
      // the first value after the flag and reads the rest as prompt words.
      for (const tool of t.tools) args.push('--allowed-tools', tool);
    }
    const stdin = node.systemPromptAppend
      ? `${node.systemPromptAppend.trimEnd()}\n\n---\n\n${node.prompt}`
      : node.prompt;
    return { bin: driver.bin, args, stdin };
  },
  handleLine: handleGeminiStreamLine,
};

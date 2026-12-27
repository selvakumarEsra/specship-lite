/**
 * Gemini CLI headless adapter (REQ-AGENTADAPT-007), against the installed
 * 0.28.0 source (DOM-SPECSHIP-008): piped stdin runs Gemini headless, and in
 * that mode every approval-needing tool not in `--allowed-tools` is removed,
 * so each step's tools are translated to Gemini's names. There is no deny or
 * append-system-prompt flag: `denied_tools` is refused, and the appended
 * system prompt leads the stdin prompt.
 */

import { geminiMcpToolName, probeGeminiVersion } from './gemini-version';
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
    if (node.denied_tools && node.denied_tools.length > 0) {
      return { error: `denied_tools (${node.denied_tools.join(', ')}) cannot be enforced on Gemini CLI — it has no deny flag` };
    }
    const args = ['--output-format', 'stream-json'];
    args.push('--model', geminiModelFor(node.model, config.models, config.model ?? DEFAULT_GEMINI_MODEL));
    if (node.allowed_tools && node.allowed_tools.length > 0) {
      const t = translateGeminiTools(node.allowed_tools);
      if ('error' in t) return t;
      args.push('--allowed-tools', ...t.tools);
    }
    const stdin = node.systemPromptAppend
      ? `${node.systemPromptAppend.trimEnd()}\n\n---\n\n${node.prompt}`
      : node.prompt;
    return { bin: env.SPECSHIP_GEMINI_BIN ?? 'gemini', args, stdin };
  },
  handleLine: handleGeminiStreamLine,
};

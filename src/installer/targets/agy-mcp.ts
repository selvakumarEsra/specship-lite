/**
 * Register the SpecShip MCP server with agy (AGY-DOC REQ-AGY-004), so a
 * workflow step that runs on agy can call the same SpecShip tools as one on
 * Gemini CLI. agy's own `agy mcp add` owns its config file; SpecShip never
 * edits that file.
 */

import { spawnSync } from 'child_process';
import { isOnPath } from '../../workflows/agents/gemini';

/** The stdio server entry the Gemini target writes. */
export interface McpServerEntry {
  command: string;
  args?: string[];
  env?: Record<string, string>;
}

export type RunAgy = (bin: string, args: string[]) => { status: number | null; stdout?: string; stderr?: string; error?: Error };

const defaultRun: RunAgy = (bin, args) => {
  const r = spawnSync(bin, args, { encoding: 'utf8', timeout: 30_000, windowsHide: true });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, error: r.error };
};

/**
 * The agy registration for a Gemini CLI server entry (REQ-AGY-004.A5): same
 * command, arguments and integrations, minus the Gemini-only host marker
 * `SPECSHIP_HOST=gemini` — under agy it would make the server read Gemini
 * CLI's settings for its model tier.
 */
export function agyEntryFromGemini(gemini: McpServerEntry): McpServerEntry {
  const { SPECSHIP_HOST: _geminiOnly, ...env } = gemini.env ?? {};
  return { command: gemini.command, ...(gemini.args ? { args: [...gemini.args] } : {}), ...(Object.keys(env).length ? { env } : {}) };
}

/** The `agy mcp add` arguments for `entry`: flags first, then name, command and args. */
export function agyMcpAddArgs(name: string, entry: McpServerEntry): string[] {
  const args = ['mcp', 'add'];
  for (const [k, v] of Object.entries(entry.env ?? {})) args.push('--env', `${k}=${v}`);
  args.push(name, '--', entry.command, ...(entry.args ?? []));
  return args;
}

/**
 * Run `agy mcp add` for `entry` when agy is installed. Returns a note for the
 * install summary, or null when nothing was attempted (agy absent, or
 * `SPECSHIP_AGY_MCP=off`). A failure is a note, never a thrown error.
 */
export function registerAgyMcp(entry: McpServerEntry, env: NodeJS.ProcessEnv = process.env, run: RunAgy = defaultRun, name = 'specship'): string | null {
  if ((env.SPECSHIP_AGY_MCP ?? '').trim().toLowerCase() === 'off') return null;
  const bin = env.SPECSHIP_AGY_BIN || (isOnPath('agy', env) ? 'agy' : null);
  if (!bin) return null;
  const r = run(bin, agyMcpAddArgs(name, entry));
  if (r.error || r.status !== 0) {
    const why = (r.error?.message ?? r.stderr ?? r.stdout ?? '').trim().split('\n')[0] || `exit ${r.status}`;
    return `agy: could not register the ${name} MCP server (${why}); run \`agy mcp add ${name} …\` yourself, or set SPECSHIP_AGY_MCP=off`;
  }
  return `agy: registered the ${name} MCP server with \`agy mcp add\`, so workflow steps on agy can use SpecShip's tools`;
}

/**
 * Reverse {@link registerAgyMcp} on uninstall (REQ-AGY-004.A4). Same gates;
 * returns a note, or null when nothing was attempted. Never throws.
 */
export function unregisterAgyMcp(env: NodeJS.ProcessEnv = process.env, run: RunAgy = defaultRun, name = 'specship'): string | null {
  if ((env.SPECSHIP_AGY_MCP ?? '').trim().toLowerCase() === 'off') return null;
  const bin = env.SPECSHIP_AGY_BIN || (isOnPath('agy', env) ? 'agy' : null);
  if (!bin) return null;
  const r = run(bin, ['mcp', 'remove', name]);
  if (r.error || r.status !== 0) {
    const why = (r.error?.message ?? r.stderr ?? r.stdout ?? '').trim().split('\n')[0] || `exit ${r.status}`;
    return `agy: the ${name} MCP server was not removed (${why}); run \`agy mcp remove ${name}\` if it is still listed`;
  }
  return `agy: removed the ${name} MCP server`;
}

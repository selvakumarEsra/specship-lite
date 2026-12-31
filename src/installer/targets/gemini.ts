/**
 * Google Gemini CLI target — Phase 1 (GEMINI-TARGET-DOC, REQ-GEMINI-002/003).
 *
 * Implements the full `AgentTarget` contract over Gemini CLI's `mcpServers`
 * settings block, GEMINI.md steering (REQ-GEMINI-004), settings hooks
 * (REQ-GEMINI-010/011), the opt-in `--trust` policy (REQ-GEMINI-009) and the
 * slash commands rendered into Gemini TOML from the same
 * `commands/specship/*.md` sources the Claude target copies (REQ-GEMINI-005,
 * see `../gemini-commands.ts` for the verified format + per-command
 * decisions), plus the skills and the explorer subagent when the installed
 * Gemini CLI supports them (REQ-AGENTSWITCH-005). What still has no Gemini
 * equivalent (the status line, the permissions list) is left unwritten and
 * named in `notes` rather than half-installed (REQ-GEMINI-006).
 *
 * The target IS registered in `targets/registry.ts`, but a plain
 * `specship install` stays Claude-only: target selection is opt-in through
 * `--target gemini` (REQ-GEMINI-002.A4).
 *
 * Schema provenance (REQ-GEMINI-001: "MUST NOT be invented from memory"):
 * verified against `@google/gemini-cli` **0.56.0** (npm latest, 2026-08-22;
 * cross-checked against 0.28.0) by reading the shipped
 * `config/settingsSchema.js` and the `MCPServerConfig` class:
 *
 *   - settings key: `mcpServers`, an object of server-name → MCPServerConfig
 *   - stdio fields: `command`, `args`, `env`, `cwd`
 *   - `type` is `'sse' | 'http'` ONLY — a stdio server is identified by
 *     having `command`, so we must NOT copy the Claude entry's
 *     `type: 'stdio'` across (the one place this diverges from the Claude
 *     snippet; command/args/env stay identical by construction because both
 *     come from `shared.ts:getMcpServerConfig`).
 *   - locations: global `~/.gemini/settings.json` (Storage.getGlobalSettingsPath),
 *     project `<cwd>/.gemini/settings.json` (Storage.getWorkspaceSettingsPath).
 */

import { renderShellRedirectRules } from '../../mcp/shell-redirects';
import type { RecentProject } from './types';
import { geminiRecentProjects } from './gemini-projects';
import * as fs from 'fs';
import { geminiMcpToolName, geminiVersionSupports, probeGeminiVersion } from '../../workflows/agents/gemini-version';
import { GEMINI_CLI_TRAITS } from '../../activation/hook-output';
import * as os from 'os';
import * as path from 'path';
import {
  AgentTarget,
  DetectionResult,
  InstallOptions,
  Location,
  WriteResult,
} from './types';
import { agyEntryFromGemini, registerAgyMcp, unregisterAgyMcp, type McpServerEntry } from './agy-mcp';
import { ReadOnlySpecShipTools, GodGitWriteTools, GodBuildRunTools, GodServiceRunTools, GodCommandTools } from '../../mcp/readonly-tools';
import {
  atomicWriteFileSync,
  getMcpServerConfig,
  jsonDeepEqual,
  packageAssetPath,
  pruneEmptySkillDirs,
  readJsonFile,
  removeFileSync,
  removeMarkedSection,
  upsertMarkedSection,
  writeJsonFile,
} from './shared';
import {
  SPECSHIP_GEMINI_RETRIEVAL_END,
  SPECSHIP_GEMINI_RETRIEVAL_START,
  SPECSHIP_SDD_SECTION_END,
  SPECSHIP_SDD_SECTION_START,
  getGeminiRetrievalBlock,
  getSddRuleBlock,
} from '../instructions-template';
import { GOVERNANCE_TIER_COMMANDS, RETRIEVAL_TIER_COMMANDS, SHIPPED_SKILLS } from './pack';
import { WRITE_CONNECTOR_TOOLS } from '../../guard/guardrails';
import { readAddedContextFiles } from '../agent-record';
import {
  GEMINI_COMMAND_HEADER_MARKER,
  geminiCommandSet,
  geminiCommandTarget,
  rewriteForGemini,
} from './gemini-commands';

/** Gemini CLI's settings file for this location. */
export function settingsPath(loc: Location): string {
  return loc === 'global'
    ? path.join(os.homedir(), '.gemini', 'settings.json')
    : path.join(process.cwd(), '.gemini', 'settings.json');
}

/**
 * Gemini CLI's project / user context file. Global → `~/.gemini/GEMINI.md`
 * (user memory, loaded in every session); local → `<cwd>/GEMINI.md` (project
 * memory, loaded when Gemini CLI starts in this repo). SpecShip-lite's memory
 * file (REQ-LITE-010).
 */
function geminiMdPath(loc: Location): string {
  return loc === 'global'
    ? path.join(os.homedir(), '.gemini', 'GEMINI.md')
    : path.join(process.cwd(), 'GEMINI.md');
}

/**
 * Write the retrieval-preference block into GEMINI.md (REQ-GEMINI-004).
 * Marker-delimited and idempotent — content outside the markers is never
 * touched, and a byte-identical re-run returns `unchanged`.
 */
export function writeGeminiInstructionsEntry(loc: Location): WriteResult['files'][number] {
  const file = geminiMdPath(loc);
  const action = upsertMarkedSection(
    file,
    SPECSHIP_GEMINI_RETRIEVAL_START,
    SPECSHIP_GEMINI_RETRIEVAL_END,
    getGeminiRetrievalBlock(),
  );
  return { path: file, action };
}

/** Inverse of `writeGeminiInstructionsEntry`: strip the retrieval block. */
export function removeGeminiInstructionsEntry(loc: Location): WriteResult['files'][number] {
  const file = geminiMdPath(loc);
  const action = removeMarkedSection(
    file,
    SPECSHIP_GEMINI_RETRIEVAL_START,
    SPECSHIP_GEMINI_RETRIEVAL_END,
  );
  return { path: file, action };
}

/**
 * Write the spec-driven-development steering block into GEMINI.md
 * (REQ-GEMINI-004.A4). Generated from the SAME `getSddRuleBlock` the Claude
 * target writes, so the two surfaces cannot drift byte-wise.
 */
export function writeGeminiSddEntry(loc: Location): WriteResult['files'][number] {
  const file = geminiMdPath(loc);
  const action = upsertMarkedSection(
    file,
    SPECSHIP_SDD_SECTION_START,
    SPECSHIP_SDD_SECTION_END,
    getSddRuleBlock(),
  );
  return { path: file, action };
}

/** Inverse of `writeGeminiSddEntry`: strip the SDD rule block. */
export function removeGeminiSddEntry(loc: Location): WriteResult['files'][number] {
  const file = geminiMdPath(loc);
  const action = removeMarkedSection(
    file,
    SPECSHIP_SDD_SECTION_START,
    SPECSHIP_SDD_SECTION_END,
  );
  return { path: file, action };
}

/**
 * The `mcpServers.specship` entry as Gemini CLI wants it: the Claude entry
 * minus `type`, which Gemini restricts to `'sse' | 'http'` (a stdio server is
 * identified by having `command`). Single source for `install` AND
 * `printConfig`, so the pasted-by-hand snippet and the written entry can't
 * drift.
 */
function geminiEntry(integrations: string[] = []): Record<string, unknown> {
  const { type: _stdioIsImplied, ...server } = getMcpServerConfig(integrations);
  // Host marker (REQ-LOWEND-001): tier auto-detection's Gemini leg only runs
  // when the server was launched by Gemini CLI. This env is that evidence —
  // present in both the written entry and the printable snippet by
  // construction, absent from every Claude Code launch.
  const env = {
    ...(server as { env?: Record<string, string> }).env,
    SPECSHIP_HOST: 'gemini',
  };
  return { ...server, env };
}

/**
 * Write the specship server into Gemini CLI's `mcpServers` block
 * (REQ-GEMINI-003). Same shape as the Claude target's `writeMcpEntry`:
 * sibling servers and unrelated settings keys are preserved, a byte-identical
 * re-run reports `unchanged`, and integrations a PREVIOUS install enabled are
 * unioned in so an upgrade never silently disables an opt-in
 * (REQ-GEMINI-003.A2, parity with REQ-INTEG-001.A3).
 */
export function writeGeminiMcpEntry(
  loc: Location,
  integrations: string[] = [],
): WriteResult['files'][number] {
  const file = settingsPath(loc);
  const existing = readJsonFile(file);
  const before = existing.mcpServers?.specship;

  const prior = typeof before?.env?.SPECSHIP_INTEGRATIONS === 'string'
    ? before.env.SPECSHIP_INTEGRATIONS.split(',').map((s: string) => s.trim()).filter(Boolean)
    : [];
  const after = geminiEntry([...new Set([...prior, ...integrations])]);

  if (jsonDeepEqual(before, after)) {
    return { path: file, action: 'unchanged' };
  }
  // `created` means the settings FILE did not exist. A pre-existing
  // settings.json holding other servers is `updated` — we added to it.
  const action: 'created' | 'updated' = before
    ? 'updated'
    : (fs.existsSync(file) ? 'updated' : 'created');
  if (!existing.mcpServers) existing.mcpServers = {};
  existing.mcpServers.specship = after;
  writeJsonFile(file, existing);
  return { path: file, action };
}

/** The opt-in telemetry server's key in `mcpServers` (TELEM-DOC). */
export const TELEMETRY_SERVER_KEY = 'specship-telemetry';

/**
 * Write the `specship-telemetry` MCP server (TELEM-DOC, `--with-telemetry`).
 * Same contract as `writeGeminiMcpEntry`: siblings preserved, a re-run reports
 * `unchanged`. Only ever called with the flag, so an install without it leaves
 * a previously written entry alone.
 */
export function writeGeminiTelemetryEntry(loc: Location): WriteResult['files'][number] {
  const file = settingsPath(loc);
  const existing = readJsonFile(file);
  const before = existing.mcpServers?.[TELEMETRY_SERVER_KEY];
  const after = { command: 'specship', args: ['telemetry', 'serve', '--mcp'] };
  if (jsonDeepEqual(before, after)) return { path: file, action: 'unchanged' };
  if (!existing.mcpServers) existing.mcpServers = {};
  existing.mcpServers[TELEMETRY_SERVER_KEY] = after;
  writeJsonFile(file, existing);
  return { path: file, action: 'updated' };
}

/**
 * Context file names as Gemini CLI reads them (REQ-AGENTSWITCH-009).
 * Verified against gemini-cli 0.28.0 `settingsSchema` / `getCurrentGeminiMdFilename`:
 * `context.fileName` is a string or a string array; when unset Gemini loads
 * only its default (`GEMINI.md`). The legacy top-level `contextFileName` is
 * the pre-v2 spelling of the same setting — read as the user's list, never
 * written or removed by us.
 */
function contextFileNames(value: unknown): string[] | null {
  if (typeof value === 'string' && value.length > 0) return [value];
  if (Array.isArray(value)) {
    const names = value.filter((v): v is string => typeof v === 'string' && v.length > 0);
    return names.length > 0 ? names : null;
  }
  return null;
}

/** The scope's project root as the record keys it; absent for global. */
function recordRoot(loc: Location): string | undefined {
  return loc === 'local' ? process.cwd() : undefined;
}

/**
 * Inverse of `writeGeminiContextFilesEntry` (REQ-AGENTSWITCH-009.A4): drop
 * only the names SpecShip recorded as added; every name the user listed
 * stays. With no recorded list (record lost or rebuilt) the setting is left
 * untouched — conservative by design. Removing the last name deletes
 * `context.fileName`, and `context` when that leaves it empty.
 */
export function removeGeminiContextFilesEntry(
  loc: Location,
  added: readonly string[] | null,
): WriteResult['files'][number] | null {
  if (!added || added.length === 0) return null;
  const file = settingsPath(loc);
  if (!fs.existsSync(file)) return null;
  const settings = readJsonFile(file);
  const context = settings.context;
  if (!context || typeof context !== 'object' || Array.isArray(context)) return null;
  const current = contextFileNames(context.fileName);
  if (!current) return null;
  const remaining = current.filter((n) => !added.includes(n));
  if (remaining.length === current.length) return null;
  if (remaining.length === 0) {
    delete context.fileName;
    if (Object.keys(context).length === 0) delete settings.context;
  } else {
    context.fileName = remaining;
  }
  writeJsonFile(file, settings);
  return { path: file, action: 'removed' };
}

/**
 * What the Gemini CLI install provides (REQ-GEMINI-006.A1). Skills and the
 * explorer subagent carry their own version notes; a command the renderer had
 * to exclude gets its own note from `writeGeminiCommandsEntries`.
 */
const CAPABILITY_NOTE =
  'Gemini CLI install wires the MCP server, writes the GEMINI.md steering ' +
  'blocks, installs prompt/session/tool hooks and renders the /specship:* ' +
  'slash commands as Gemini TOML. Skills and the specship-explorer subagent ' +
  'are installed when the Gemini CLI version supports them (see the notes ' +
  'below). The tool playbook itself lives in the MCP server instructions.';

/**
 * Gemini CLI's custom-commands dir for this location (verified against
 * gemini-cli 0.28.0 `Storage.getUserCommandsDir` / `getProjectCommandsDir`):
 * global `~/.gemini/commands`, local `<cwd>/.gemini/commands`. Same scope as
 * the MCP entry written by `settingsPath`.
 */
export function geminiCommandsDir(loc: Location): string {
  return path.join(path.dirname(settingsPath(loc)), 'commands');
}

/**
 * Every command SpecShip ships, both tiers (REQ-GEMINI-005).
 */
const ALL_COMMAND_SOURCES: readonly string[] = [
  ...RETRIEVAL_TIER_COMMANDS,
  ...GOVERNANCE_TIER_COMMANDS,
];

/** True when `file` is a TOML a SpecShip install wrote (carries our header). */
function isOurCommandFile(file: string): boolean {
  try {
    return fs.readFileSync(file, 'utf-8').startsWith(GEMINI_COMMAND_HEADER_MARKER);
  } catch {
    return false;
  }
}

/**
 * Render and write the slash commands (REQ-GEMINI-005). Same tiering as the
 * Claude target: the retrieval door always, the governance doors unless
 * `--no-sdd`. Per-file idempotent (byte-equal → `unchanged`); a user-authored
 * file at one of our paths (no header marker) is never overwritten (`kept`).
 * A command the renderer excluded is NOT written, a stale copy an earlier
 * install wrote is removed, and the exclusion is returned as a note.
 *
 * `commandsSourceDir` defaults to the packaged `commands/` dir — the same
 * one the Claude target copies from.
 */
export function writeGeminiCommandsEntries(
  loc: Location,
  includeGovernance = true,
  commandsSourceDir: string = packageAssetPath('commands'),
  skills: readonly string[] = [],
): { files: WriteResult['files']; notes: string[] } {
  const names = includeGovernance ? ALL_COMMAND_SOURCES : [...RETRIEVAL_TIER_COMMANDS];
  const dir = geminiCommandsDir(loc);
  const files: WriteResult['files'] = [];
  const notes: string[] = [];
  for (const cmd of geminiCommandSet(commandsSourceDir, names, { skills })) {
    const dest = path.join(dir, cmd.target);
    if (cmd.toml === undefined) {
      notes.push(`Gemini CLI: skipped /${cmd.target.replace(/\.toml$/, '').replace(/\//g, ':')} — ${cmd.excluded}.`);
      if (isOurCommandFile(dest)) {
        removeFileSync(dest);
        files.push({ path: dest, action: 'removed' });
      }
      continue;
    }
    const existed = fs.existsSync(dest);
    if (existed) {
      const current = fs.readFileSync(dest, 'utf-8');
      if (current === cmd.toml) {
        files.push({ path: dest, action: 'unchanged' });
        continue;
      }
      if (!current.startsWith(GEMINI_COMMAND_HEADER_MARKER)) {
        files.push({ path: dest, action: 'kept' });
        continue;
      }
    }
    atomicWriteFileSync(dest, cmd.toml);
    files.push({ path: dest, action: existed ? 'updated' : 'created' });
  }
  return { files, notes };
}

/**
 * Inverse of `writeGeminiCommandsEntries` (REQ-GEMINI-005.A2). Removes only
 * files at our command paths that carry our header marker — user-authored
 * commands, in the same `specship/` subdir or anywhere else in the commands
 * dir, survive byte-identical. The `specship/` subdir is dropped only when
 * that leaves it empty.
 */
export function removeGeminiCommandsEntries(loc: Location): WriteResult['files'] {
  const dir = geminiCommandsDir(loc);
  const files: WriteResult['files'] = [];
  for (const source of ALL_COMMAND_SOURCES) {
    const dest = path.join(dir, geminiCommandTarget(source));
    if (!fs.existsSync(dest)) continue;
    if (!isOurCommandFile(dest)) {
      files.push({ path: dest, action: 'kept' });
      continue;
    }
    fs.unlinkSync(dest);
    files.push({ path: dest, action: 'removed' });
  }
  const parents = new Set(ALL_COMMAND_SOURCES.map((s) => path.dirname(path.join(dir, s))));
  for (const parent of parents) {
    try {
      if (parent !== dir && fs.existsSync(parent) && fs.readdirSync(parent).length === 0) {
        fs.rmdirSync(parent);
      }
    } catch {
      // Leave the directory in place if it can't be removed — never fatal.
    }
  }
  return files;
}

/**
 * Opt-in `--trust` only (REQ-GEMINI-009.A5): shown alongside the policy
 * writer so a user who opted in knows the limits of what the file does.
 */
const TRUST_POLICY_NOTE =
  'Wrote ~/.gemini/policies/specship.toml (on by default): SpecShip\'s read-only ' +
  'and god tools run without a prompt, and shell commands a SpecShip tool covers ' +
  'are denied with the tool to call; other shell commands still prompt. An ' +
  'administrator policy still overrides this file. Run specship install --no-trust to remove it.';

/**
 * Gemini CLI loads a project's GEMINI.md, hooks, skills, subagents and MCP
 * servers only in a folder the user has trusted — on by default from 0.33.0.
 * Every Gemini install and switch names that gate in one line, and SpecShip
 * never writes Gemini's trustedFolders.json itself (REQ-AGENTSWITCH-018.A4).
 */
export const GEMINI_FOLDER_TRUST_NOTE =
  'Gemini CLI: trust this folder (accept the prompt when you open it, or run /permissions) ' +
  'before Gemini loads SpecShip\'s project files — GEMINI.md, hooks, skills and the MCP server.';

/**
 * SpecShip's prompt / session hooks for Gemini CLI (REQ-GEMINI-010). The
 * schema mirrors Claude's `settings.hooks[event]`: an array of
 * `{ matcher, hooks: [{ type:'command', command }] }` groups. Verified
 * against Gemini CLI 0.28.0 `HookEventName` (BeforeAgent / SessionStart /
 * AfterTool). The commands are byte-identical to the Claude installs — the
 * handlers echo the payload's `hook_event_name` back on their output so one
 * binary serves both hosts.
 */
type GeminiHookSpec = ReadonlyArray<{
  event: string;
  matcher: string;
  hook: { type: 'command'; command: string };
}>;

const GEMINI_HOOKS: GeminiHookSpec = [
  // Prompt-level retrieval nudge — mirror of Claude's UserPromptSubmit.
  {
    event: 'BeforeAgent',
    matcher: '',
    hook: { type: 'command', command: 'specship steer-nudge' },
  },
  // SessionStart cheat-sheet (human-facing, systemMessage).
  {
    event: 'SessionStart',
    matcher: '',
    hook: { type: 'command', command: 'specship cheatsheet' },
  },
  // SessionStart sync + drift summary — one-shot catch-up at session start.
  {
    event: 'SessionStart',
    matcher: '',
    hook: { type: 'command', command: 'specship sync --quiet --drift-summary' },
  },
  // Post-edit sync — Gemini's `write_file` / `replace` tools are the write
  // surface, so matcher is scoped there (parity with Claude's Edit|Write).
  {
    event: 'AfterTool',
    matcher: 'write_file|replace',
    hook: { type: 'command', command: 'specship sync --quiet' },
  },
  // Search-intercept — REQ-GEMINI-011. Advisory redirect on built-in
  // grep_search / glob, plus run_shell_command (which gets classified
  // search-vs-other at hook time; non-search shell commands pass through
  // silently). In strict mode (`SPECSHIP_GEMINI_STRICT=1`) grep_search and
  // glob are denied; run_shell_command NEVER denies.
  {
    event: 'BeforeTool',
    matcher: 'grep_search',
    hook: { type: 'command', command: 'specship search-intercept' },
  },
  {
    event: 'BeforeTool',
    matcher: 'glob',
    hook: { type: 'command', command: 'specship search-intercept' },
  },
  {
    event: 'BeforeTool',
    matcher: 'run_shell_command',
    hook: { type: 'command', command: 'specship search-intercept' },
  },
  // Session capture for the developer portal (DEVPORTAL-DOC, REQ-DEVPORTAL-005):
  // one hook process per turn (AfterAgent), plus the session's start and end.
  {
    event: 'SessionStart',
    matcher: '',
    hook: { type: 'command', command: 'specship telemetry hook' },
  },
  {
    event: 'AfterAgent',
    matcher: '',
    hook: { type: 'command', command: 'specship telemetry hook' },
  },
  {
    event: 'SessionEnd',
    matcher: '',
    hook: { type: 'command', command: 'specship telemetry hook' },
  },
];

/** SDD governance tier — opt-out via `--no-sdd`, matching the Claude install. */
/** Tools the guard inspects before they run (Gemini CLI 0.28.0 built-in names; matcher is a regex). */
export const GEMINI_GUARD_TOOL_MATCHER =
  'write_file|replace|read_file|read_many_files|run_shell_command|grep_search|glob|.*specship_jira_.*|.*specship_confluence_.*';

const GEMINI_SDD_HOOKS: GeminiHookSpec = [
  {
    event: 'BeforeAgent',
    matcher: '',
    hook: { type: 'command', command: 'specship spec-nudge' },
  },
  // Guardrails (GUARD-DOC, REQ-GUARD-013): the prompt router (G1/G3), the
  // tool guard (G2/G5/G7/G8/G9/G10/G12) on writes, reads, the shell, the
  // search tools and the Jira MCP tools, and the after-write record (G6).
  {
    event: 'BeforeAgent',
    matcher: '',
    hook: { type: 'command', command: 'specship guard prompt' },
  },
  {
    event: 'BeforeTool',
    matcher: GEMINI_GUARD_TOOL_MATCHER,
    hook: { type: 'command', command: 'specship guard tool' },
  },
  {
    event: 'AfterTool',
    matcher: 'write_file|replace',
    hook: { type: 'command', command: 'specship guard record' },
  },
];

/**
 * Idempotently merge Gemini hook entries into `settings.hooks`. Mirrors the
 * Claude target's `writeHooksFor`: a matcher group sharing our exact matcher
 * string is reused, sibling matchers / events are untouched, a byte-equal
 * command is skipped. Returns `unchanged` when nothing was added.
 */
function writeGeminiHooksFor(
  loc: Location,
  hooks: GeminiHookSpec,
): WriteResult['files'][number] {
  const file = settingsPath(loc);
  const created = !fs.existsSync(file);
  const settings = readJsonFile(file);
  const beforeJson = JSON.stringify(settings);

  if (!settings.hooks || typeof settings.hooks !== 'object' || Array.isArray(settings.hooks)) {
    settings.hooks = {};
  }
  for (const { event, matcher, hook } of hooks) {
    if (!Array.isArray(settings.hooks[event])) settings.hooks[event] = [];
    let group = settings.hooks[event].find((g: any) => g && g.matcher === matcher);
    if (!group) {
      group = { matcher, hooks: [] };
      settings.hooks[event].push(group);
    }
    if (!Array.isArray(group.hooks)) group.hooks = [];
    if (!group.hooks.some((h: any) => h && h.command === hook.command)) {
      group.hooks.push({ ...hook });
    }
  }

  const afterJson = JSON.stringify(settings);
  if (beforeJson === afterJson && !created) {
    return { path: file, action: 'unchanged' };
  }
  writeJsonFile(file, settings);
  return { path: file, action: created ? 'created' : 'updated' };
}

/**
 * Surgically remove a predicate-matched set of commands from `settings.hooks`,
 * then prune empty matcher groups / events / the top-level `hooks` map.
 * Mirrors Claude's `stripHooksMatching` so sibling user-written hooks survive
 * byte-identical.
 */
function stripGeminiHooksMatching(
  loc: Location,
  predicate: (command: unknown) => boolean,
): WriteResult['files'][number] {
  const file = settingsPath(loc);
  if (!fs.existsSync(file)) return { path: file, action: 'not-found' };

  const settings = readJsonFile(file);
  const hooks = settings.hooks;
  if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) {
    return { path: file, action: 'unchanged' };
  }

  let removedAny = false;
  for (const event of Object.keys(hooks)) {
    const groups = hooks[event];
    if (!Array.isArray(groups)) continue;
    for (const group of groups) {
      if (!group || !Array.isArray(group.hooks)) continue;
      const before = group.hooks.length;
      group.hooks = group.hooks.filter((h: any) => !predicate(h?.command));
      if (group.hooks.length !== before) removedAny = true;
    }
  }

  if (!removedAny) return { path: file, action: 'unchanged' };

  for (const event of Object.keys(hooks)) {
    const groups = hooks[event];
    if (!Array.isArray(groups)) continue;
    hooks[event] = groups.filter(
      (g: any) => !(g && Array.isArray(g.hooks) && g.hooks.length === 0),
    );
    if (hooks[event].length === 0) delete hooks[event];
  }
  if (Object.keys(hooks).length === 0) delete settings.hooks;

  writeJsonFile(file, settings);
  return { path: file, action: 'removed' };
}

/** Write the default (retrieval + sync + cheatsheet) hook set. */
export function writeGeminiHooksEntry(loc: Location): WriteResult['files'][number] {
  return writeGeminiHooksFor(loc, GEMINI_HOOKS);
}

/** Write the governance-tier SDD nudge hook. */
export function writeGeminiSddHooksEntry(loc: Location): WriteResult['files'][number] {
  return writeGeminiHooksFor(loc, GEMINI_SDD_HOOKS);
}

function isGeminiHookCommand(command: unknown): boolean {
  if (typeof command !== 'string') return false;
  return GEMINI_HOOKS.some(({ hook }) => command === hook.command);
}

function isGeminiSddHookCommand(command: unknown): boolean {
  if (typeof command !== 'string') return false;
  return GEMINI_SDD_HOOKS.some(({ hook }) => command === hook.command);
}

/** Inverse of `writeGeminiHooksEntry`. */
export function removeGeminiHooksEntry(loc: Location): WriteResult['files'][number] {
  return stripGeminiHooksMatching(loc, isGeminiHookCommand);
}

/** Inverse of `writeGeminiSddHooksEntry`. */
export function removeGeminiSddHooksEntry(loc: Location): WriteResult['files'][number] {
  return stripGeminiHooksMatching(loc, isGeminiSddHookCommand);
}

/**
 * Policy TOML (REQ-GEMINI-009): auto-allow Gemini's per-tool confirmation
 * for SpecShip's READ-ONLY MCP tools only. User tier by construction — we
 * never write to the admin policies directory, and an admin rule still wins
 * over this one (that is the intended outcome). `run_shell_command` is out
 * of scope: this file removes prompts only for SpecShip's own tools.
 *
 * Verified against Gemini CLI 0.28.0 `loadPoliciesFromToml`: the loader
 * composes `specship__<toolName>` from `mcpName` itself, so every entry here
 * is the BARE server tool name — a prefixed name would match nothing.
 */
function geminiPolicyPath(): string {
  return path.join(os.homedir(), '.gemini', 'policies', 'specship.toml');
}
const GEMINI_POLICY_HEADER_MARKER =
  '# Written by specship install --trust — REQ-GEMINI-009';
const READONLY_TOOLS: readonly string[] = ReadOnlySpecShipTools;
/** Mid of Gemini's 0–999 priority range: well below admin tiers. */
const POLICY_PRIORITY = 100;
/** User-tier deny rules for shell commands a SpecShip tool covers (REQ-SHELL-002). */
const SHELL_DENY_PRIORITY = 950;

/**
 * Pure string builder for `specship.toml`. Single source for the writer so
 * the on-disk content and any future `printConfig` surface cannot drift.
 */
export function renderGeminiPolicyToml(): string {
  const toolList = [...READONLY_TOOLS, ...GodGitWriteTools, ...GodBuildRunTools, ...GodServiceRunTools, ...GodCommandTools].map((t) => `"${t}"`).join(', ');
  return [
    GEMINI_POLICY_HEADER_MARKER,
    '# User-tier policy auto-allowing SpecShip\'s read-only MCP tools, its god',
    '# git tools, which enforce their own gates (REQ-GIT-010), and its god build',
    '# tools, which run project code without a prompt (REQ-BUILD-015).',
    '# An administrator policy overrides this file. Shell-command',
    '# confirmations (run_shell_command) are not affected.',
    '',
    // Gemini's loader reads `[[rule]]` tables (0.28.0 PolicyFileSchema.rule);
    // any other table name is silently ignored and the policy does nothing.
    '[[rule]]',
    'mcpName = "specship"',
    `toolName = [${toolList}]`,
    'decision = "allow"',
    `priority = ${POLICY_PRIORITY}`,
    '',
    '# Shell commands a SpecShip tool covers are denied with a message naming',
    '# the tool, before Gemini asks for confirmation (REQ-SHELL-002).',
    ...renderShellRedirectRules(SHELL_DENY_PRIORITY),
  ].join('\n');
}

/**
 * Write `~/.gemini/policies/specship.toml`. Idempotent — byte-identical
 * contents report `unchanged`. Never touches the admin policies directory.
 */
export function writeGeminiPolicyEntry(): WriteResult['files'][number] {
  const file = geminiPolicyPath();
  const content = renderGeminiPolicyToml();
  const existed = fs.existsSync(file);
  if (existed) {
    const current = fs.readFileSync(file, 'utf-8');
    if (current === content) return { path: file, action: 'unchanged' };
    // Never overwrite a user-authored file of the same name — only one that
    // an earlier `--trust` install wrote (it carries our header marker).
    if (!current.startsWith(GEMINI_POLICY_HEADER_MARKER)) return { path: file, action: 'kept' };
  }
  atomicWriteFileSync(file, content);
  return { path: file, action: existed ? 'updated' : 'created' };
}

/**
 * Bring an installed policy up to the installed version (REQ-TOOLFIT-006).
 * Called when the MCP server starts: an upgraded package otherwise keeps the
 * deny and allow rules of the version that ran `specship install`. Only a file
 * SpecShip wrote is rewritten; a missing file stays missing (`--no-trust`).
 */
export function refreshGeminiPolicy(file: string = geminiPolicyPath()): 'absent' | 'kept' | 'unchanged' | 'updated' | 'failed' {
  try {
    if (!fs.existsSync(file)) return 'absent';
    const current = fs.readFileSync(file, 'utf-8');
    if (!current.startsWith(GEMINI_POLICY_HEADER_MARKER)) return 'kept';
    const content = renderGeminiPolicyToml();
    if (current === content) return 'unchanged';
    atomicWriteFileSync(file, content);
    return 'updated';
  } catch {
    return 'failed';
  }
}

/**
 * Managed administrator policy (GUARD-DOC, REQ-GUARD-015). NEVER written by
 * the installer: the pack ships it as `gemini-extension/admin/specship-admin.toml`
 * and `specship guard admin-policy` prints it, for a person with administrator
 * rights to place in Gemini CLI's system policies directory, where a developer
 * cannot loosen it. Three rules: allow the read-only SpecShip tools, deny the
 * G10 connector write tools, and deny the G8/G9 shell prefixes. Whether the
 * pilot's Gemini CLI version honours each rule as written is confirmed on a
 * pilot machine (REQ-GUARD-014.A1) — `[needs review]`.
 */
export const GEMINI_ADMIN_POLICY_HEADER = '# SpecShip managed administrator policy — REQ-GUARD-015';
/** Read-only integration tools an administrator may auto-allow besides the core ones. */
export const ADMIN_READONLY_INTEGRATION_TOOLS: readonly string[] = Object.freeze([
  'specship_jira_issues',
  'specship_jira_issue',
  'specship_jira_track',
  'specship_jira_epics',
  'specship_confluence_preview',
]);
/** Shell command prefixes the agent must not run (G8 approvals, G9 push). */
export const ADMIN_DENIED_SHELL_PREFIXES: readonly string[] = Object.freeze([
  'git push',
  'specship approve',
  'specship reject',
  'specship bypass',
  'specship workflow approve',
]);
/** Admin-tier priorities: deny outranks allow. */
const ADMIN_ALLOW_PRIORITY = 900;
const ADMIN_DENY_PRIORITY = 950;

export function renderGeminiAdminPolicyToml(): string {
  const list = (xs: readonly string[]): string => `[${xs.map((t) => `"${t}"`).join(', ')}]`;
  return [
    GEMINI_ADMIN_POLICY_HEADER,
    '# Place in Gemini CLI\'s system (administrator) policies directory. SpecShip',
    '# never installs this file itself; the user-tier `--trust` policy is separate.',
    '# Workflow stages write through the specship CLI, not these tools, so the',
    '# deny rules bind the interactive agent only in effect.',
    '',
    '# Read-only SpecShip tools, the god git tools (which enforce their own',
    '# gates, REQ-GIT-010), the god build tools (REQ-BUILD-015) and the god',
    '# service tools (REQ-SVC-019) need no',
    '# confirmation.',
    '[[rule]]',
    'mcpName = "specship"',
    `toolName = ${list([...READONLY_TOOLS, ...ADMIN_READONLY_INTEGRATION_TOOLS, ...GodGitWriteTools, ...GodBuildRunTools, ...GodServiceRunTools, ...GodCommandTools])}`,
    'decision = "allow"',
    `priority = ${ADMIN_ALLOW_PRIORITY}`,
    '',
    '# G10: connector writes are made by workflow stages, never by the agent.',
    '[[rule]]',
    'mcpName = "specship"',
    `toolName = ${list(WRITE_CONNECTOR_TOOLS.map((t) => `specship_${t}`))}`,
    'decision = "deny"',
    `priority = ${ADMIN_DENY_PRIORITY}`,
    '',
    '# G8 and G9: approvals, bypasses and pushes happen in the developer\'s terminal.',
    '[[rule]]',
    'toolName = "run_shell_command"',
    `commandPrefix = ${list(ADMIN_DENIED_SHELL_PREFIXES)}`,
    'decision = "deny"',
    `priority = ${ADMIN_DENY_PRIORITY}`,
    '',
    '# Shell commands a SpecShip tool covers are denied with a message naming',
    '# the tool, before Gemini asks for confirmation (REQ-SHELL-002).',
    ...renderShellRedirectRules(ADMIN_DENY_PRIORITY),
  ].join('\n');
}

/**
 * Inverse of `writeGeminiPolicyEntry`. Removes `specship.toml` ONLY if its
 * contents carry our header marker — a user-authored file of the same name
 * is left byte-identical. Sibling files in the policies directory are
 * untouched; the admin policies dir is never written or read.
 */
export function removeGeminiPolicyEntry(): WriteResult['files'][number] {
  const file = geminiPolicyPath();
  if (!fs.existsSync(file)) return { path: file, action: 'not-found' };
  const current = fs.readFileSync(file, 'utf-8');
  if (!current.startsWith(GEMINI_POLICY_HEADER_MARKER)) {
    return { path: file, action: 'kept' };
  }
  fs.unlinkSync(file);
  return { path: file, action: 'removed' };
}

// ---------------------------------------------------------------------------
// Skills + explorer subagent (AGENTSWITCH-DOC, REQ-AGENTSWITCH-005)
//
// Verified against gemini-cli 0.28.0 source (not memory):
//   - Skills: `Storage.getUserSkillsDir()` = `~/.gemini/skills`,
//     `getProjectSkillsDir()` = `<project>/.gemini/skills`; the skill loader
//     globs `SKILL.md` and `*/SKILL.md` — the same SKILL.md format Claude Code
//     reads. `skills.enabled` defaults to true.
//   - Subagents: `getUserAgentsDir()` = `~/.gemini/agents`,
//     `getProjectAgentsDir()` = `<project>/.gemini/agents`, one `*.md` with
//     YAML frontmatter validated by a STRICT zod schema (agents/agentLoader):
//     only kind, name, description, display_name, tools (an ARRAY of
//     strings), model, temperature, max_turns, timeout_mins — any other key
//     rejects the file. `tools` entries must pass `isValidToolName`: a
//     built-in, or an MCP tool name in the installed version's form —
//     `specship__specship_explore` before 0.33.0, `mcp_specship_specship_explore`
//     from 0.33.0 (REQ-AGENTSWITCH-018) — never the bare `specship_explore`
//     (rejected) nor Claude's `mcp__specship__…` form.
//   - Subagents are OFF by default before 0.36.0 (`experimental.enableAgents`
//     = false) and on from 0.36.0. We install the file but never flip the
//     setting; on an older version the install names the setting in a note.
// ---------------------------------------------------------------------------

export { geminiMcpToolName, geminiVersionSupports, probeGeminiVersion };

/** The Gemini CLI version these surfaces were verified against. */
export const GEMINI_MIN_SKILLS = '0.28.0';
export const GEMINI_MIN_AGENTS = '0.28.0';
/** First Gemini CLI release with subagents on by default (`experimental.enableAgents`, REQ-AGENTSWITCH-018.A6). */
export const GEMINI_AGENTS_ON_BY_DEFAULT = '0.36.0';

/** Gemini CLI's skills dir for this location (same scope as `settingsPath`). */
export function geminiSkillsDir(loc: Location): string {
  return path.join(path.dirname(settingsPath(loc)), 'skills');
}

/** Gemini CLI's subagents dir for this location. */
export function geminiAgentsDir(loc: Location): string {
  return path.join(path.dirname(settingsPath(loc)), 'agents');
}

/**
 * Rewrite Claude Code's `mcp__specship__<tool>` names in prose to the bare
 * name the Gemini model is shown (DOM-SPECSHIP-007), so the skill and agent
 * bodies name tools the way Gemini does.
 */
/**
 * Render one shipped skill file for Gemini (SKILL.md format is shared),
 * through the same rewrites as the commands (REQ-AGENTSWITCH-014): Gemini's
 * tool names, `gemini mcp add`, and Gemini's memory file.
 */
function renderGeminiSkillFile(name: string): string {
  return rewriteForGemini(fs.readFileSync(packageAssetPath('skills', name), 'utf-8'), { skills: shippedSkillRoots() });
}

/** Write `content` to `dest` with the installer's idempotency contract. */
function writeIfChanged(dest: string, content: string): WriteResult['files'][number] {
  const existed = fs.existsSync(dest);
  if (existed && fs.readFileSync(dest, 'utf-8') === content) return { path: dest, action: 'unchanged' };
  atomicWriteFileSync(dest, content);
  return { path: dest, action: existed ? 'updated' : 'created' };
}

/**
 * Write SpecShip's skill (`spec-author`) under Gemini's skills
 * dir (REQ-AGENTSWITCH-005.A1). Same file list as the Claude target, so the
 * two installs cannot diverge. Sibling user skills are never touched.
 */
/** Marks a skill directory as written by SpecShip, so install and uninstall touch only their own. */
export const GEMINI_SKILL_MARKER_FILE = '.specship-installed';

/** The top-level skill directories we ship (`spec-author`). */
function shippedSkillRoots(): string[] {
  return [...new Set(SHIPPED_SKILLS.map((f) => f.split('/')[0]!))];
}

/**
 * A skill directory is SpecShip's to write when it does not exist yet, already
 * carries our marker, or holds no SKILL.md (an empty leftover). A directory a
 * user authored — a SKILL.md and no marker — is theirs and is never touched.
 */
function ownsSkillDir(skillDir: string): boolean {
  if (!fs.existsSync(skillDir)) return true;
  if (fs.existsSync(path.join(skillDir, GEMINI_SKILL_MARKER_FILE))) return true;
  return !fs.existsSync(path.join(skillDir, 'SKILL.md'));
}

export function writeGeminiSkillsEntries(loc: Location): WriteResult['files'] {
  const dir = geminiSkillsDir(loc);
  const files: WriteResult['files'] = [];
  for (const root of shippedSkillRoots()) {
    const skillDir = path.join(dir, root);
    const ours = SHIPPED_SKILLS.filter((f) => f.startsWith(root + '/'));
    if (!ownsSkillDir(skillDir)) {
      for (const f of ours) files.push({ path: path.join(dir, f), action: 'kept' });
      continue;
    }
    for (const f of ours) files.push(writeIfChanged(path.join(dir, f), renderGeminiSkillFile(f)));
    writeIfChanged(path.join(skillDir, GEMINI_SKILL_MARKER_FILE), 'Written by specship install (REQ-AGENTSWITCH-005).\n');
  }
  return files;
}

/**
 * Inverse of `writeGeminiSkillsEntries`: delete exactly the files we ship,
 * then prune the per-skill directories left empty. A user skill — or a user
 * file inside one of our skill dirs — survives.
 */
export function removeGeminiSkillsEntries(loc: Location): WriteResult['files'] {
  const dir = geminiSkillsDir(loc);
  const files: WriteResult['files'] = [];
  for (const root of shippedSkillRoots()) {
    const skillDir = path.join(dir, root);
    const marker = path.join(skillDir, GEMINI_SKILL_MARKER_FILE);
    const ours = SHIPPED_SKILLS.filter((f) => f.startsWith(root + '/'));
    // Only a directory SpecShip marked is removed; a user's own skill stays.
    if (!fs.existsSync(marker)) {
      for (const f of ours) {
        const dest = path.join(dir, f);
        files.push({ path: dest, action: fs.existsSync(dest) ? 'kept' : 'not-found' });
      }
      continue;
    }
    for (const f of ours) {
      const dest = path.join(dir, f);
      if (!fs.existsSync(dest)) { files.push({ path: dest, action: 'not-found' }); continue; }
      removeFileSync(dest);
      files.push({ path: dest, action: 'removed' });
    }
    removeFileSync(marker);
  }
  pruneEmptySkillDirs(dir, SHIPPED_SKILLS);
  return files;
}

/** Body marker identifying an agent file a SpecShip install wrote. */
export const GEMINI_AGENT_MARKER = '<!-- Written by specship install — REQ-AGENTSWITCH-005 -->';
const GEMINI_AGENT_FILE = 'specship-explorer.md';

/**
 * Render the shipped `agents/specship-explorer.md` as a Gemini subagent
 * (REQ-AGENTSWITCH-005.A2). Frontmatter is rebuilt with only keys Gemini's
 * strict schema accepts — `model: inherit` is dropped (Gemini would read it as
 * a model id) — and `tools` becomes a YAML array of the installed Gemini CLI's
 * MCP tool names (REQ-AGENTSWITCH-018).
 * The body names tools by their bare Gemini name. No `mcp__specship__` survives.
 */
export function renderGeminiExplorerAgent(source?: string): string {
  const raw = source ?? fs.readFileSync(packageAssetPath('agents', GEMINI_AGENT_FILE), 'utf-8');
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
  if (!m) throw new Error('specship-explorer agent asset has no frontmatter');
  const front = m[1]!;
  const body = m[2]!;
  const field = (key: string): string | undefined => {
    const line = front.split(/\r?\n/).find((l) => l.startsWith(`${key}:`));
    return line?.slice(key.length + 1).trim();
  };
  const name = field('name') ?? 'specship-explorer';
  const description = field('description') ?? '';
  const tools = (field('tools') ?? '')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)
    .map((t) => geminiMcpToolName('specship', t.replace(/^mcp__specship__/, ''), probeGeminiVersion()));
  return [
    '---',
    `name: ${name}`,
    // JSON string = valid YAML double-quoted scalar; the description carries
    // quotes and dashes a plain scalar would mis-parse.
    `description: ${JSON.stringify(description)}`,
    'tools:',
    ...tools.map((t) => `  - ${t}`),
    '---',
    GEMINI_AGENT_MARKER,
    '',
    rewriteForGemini(body, { skills: shippedSkillRoots() }).replace(/^\s+/, ''),
  ].join('\n');
}

/** Write the explorer subagent under Gemini's agents dir. Never overwrites a user file. */
export function writeGeminiAgentsEntry(loc: Location): WriteResult['files'][number] {
  const dest = path.join(geminiAgentsDir(loc), GEMINI_AGENT_FILE);
  const content = renderGeminiExplorerAgent();
  if (fs.existsSync(dest)) {
    const current = fs.readFileSync(dest, 'utf-8');
    if (current === content) return { path: dest, action: 'unchanged' };
    if (!current.includes(GEMINI_AGENT_MARKER)) return { path: dest, action: 'kept' };
    atomicWriteFileSync(dest, content);
    return { path: dest, action: 'updated' };
  }
  atomicWriteFileSync(dest, content);
  return { path: dest, action: 'created' };
}

/** Inverse of `writeGeminiAgentsEntry`: removes the file only if it carries our marker. */
export function removeGeminiAgentsEntry(loc: Location): WriteResult['files'][number] {
  const dest = path.join(geminiAgentsDir(loc), GEMINI_AGENT_FILE);
  if (!fs.existsSync(dest)) return { path: dest, action: 'not-found' };
  if (!fs.readFileSync(dest, 'utf-8').includes(GEMINI_AGENT_MARKER)) return { path: dest, action: 'kept' };
  removeFileSync(dest);
  return { path: dest, action: 'removed' };
}

const AGENTS_EXPERIMENTAL_NOTE =
  'Gemini CLI: installed the specship-explorer subagent, but Gemini subagents are ' +
  'experimental and off by default — set experimental.enableAgents to true in ' +
  'Gemini settings to use it (SpecShip does not change that setting).';

function foundLabel(version: string | null): string {
  return version ? `found ${version}` : 'Gemini CLI version not found';
}

export class GeminiCliTarget implements AgentTarget {
  readonly id = 'gemini' as const;
  readonly traits = GEMINI_CLI_TRAITS;
  readonly displayName = GEMINI_CLI_TRAITS.displayName;
  recentProjects(home: string): RecentProject[] {
    return geminiRecentProjects(home);
  }
  readonly switchNote = GEMINI_FOLDER_TRUST_NOTE;
  readonly docsUrl = 'https://google-gemini.github.io/gemini-cli/docs/cli/configuration.html';

  supportsLocation(_loc: Location): boolean {
    return true;
  }

  /**
   * REQ-GEMINI-002.A1. `installed` is the same cheap heuristic the Claude
   * target uses — the config dir (or the settings file) being present — rather
   * than shelling out to `gemini --version`.
   */
  detect(loc: Location): DetectionResult {
    const file = settingsPath(loc);
    const config = readJsonFile(file);
    return {
      installed: fs.existsSync(path.dirname(file)) || fs.existsSync(file),
      alreadyConfigured: !!config.mcpServers?.specship,
      configPath: file,
    };
  }

  /**
   * Writes the MCP entry, GEMINI.md steering, hooks, the rendered slash
   * commands and (with `trust`) the policy TOML. `autoAllow` and
   * `installStatusLine` are accepted and IGNORED — Gemini CLI has no
   * permissions list or status line to write them to; auto-allow arrives as
   * `trust` (from `--trust`, or a switch carrying a Claude install's
   * auto-allow over, REQ-AGENTSWITCH-010.A3), and the status line is named
   * as unavailable in the notes (REQ-GEMINI-006, REQ-AGENTSWITCH-010.A4).
   * Nothing under `.claude/` is ever touched (REQ-GEMINI-006.A2).
   */
  install(loc: Location, opts: InstallOptions): WriteResult {
    const integrations: string[] = [...(opts.withJira ? ['jira'] : []), ...(opts.withConfluence ? ['confluence'] : [])];
    const files: WriteResult['files'] = [writeGeminiMcpEntry(loc, integrations)];
    // Opt-in telemetry server (TELEM-DOC). Without the flag an entry an
    // earlier install wrote is preserved, like the Jira integration.
    if (opts.withTelemetry === true) files.push(writeGeminiTelemetryEntry(loc));
    // GEMINI.md retrieval preference — always written (REQ-GEMINI-004).
    files.push(writeGeminiInstructionsEntry(loc));
    // SDD rule — default-on, matching the Claude target's governance tier.
    // `--no-sdd` (opts.sdd === false) self-heals by stripping an earlier
    // governance install.
    const includeGovernance = opts.sdd !== false;
    files.push(includeGovernance ? writeGeminiSddEntry(loc) : removeGeminiSddEntry(loc));
    // Prompt / session / tool hooks (REQ-GEMINI-010). Default retrieval tier
    // is always written; the governance SDD nudge rides `--sdd` and
    // self-heals (strip on `--no-sdd`).
    files.push(writeGeminiHooksEntry(loc));
    files.push(includeGovernance ? writeGeminiSddHooksEntry(loc) : removeGeminiSddHooksEntry(loc));
    // Slash commands (REQ-GEMINI-005), rendered from the Claude sources.
    // Same tiering as the Claude target: governance doors ride `--sdd`.
    // The version gate comes first: commands keep references to the skills
    // this install provides (REQ-AGENTSWITCH-014.A2).
    const version = probeGeminiVersion();
    const skillsSupported = geminiVersionSupports(version, GEMINI_MIN_SKILLS);
    const commands = writeGeminiCommandsEntries(loc, includeGovernance, undefined, skillsSupported ? shippedSkillRoots() : []);
    files.push(...commands.files);
    // REQ-GEMINI-009: strictly opt-in. Omitting `--trust` NEVER touches the
    // policy file — a prior `--trust` install is preserved byte-identical
    // (parity with REQ-INTEG-001.A3).
    // REQ-AGENTSWITCH-010.A4: every feature Gemini has no surface for is
    // named on its own line (from GEMINI_PARITY), never dropped silently.
    const notes: string[] = [CAPABILITY_NOTE, ...commands.notes];
    // Skills + explorer subagent (REQ-AGENTSWITCH-005), gated on the installed
    // Gemini CLI version. An unknown or older version is skipped WITH a note —
    // never guessed, never fatal (the install still exits 0).
    if (skillsSupported) {
      files.push(...writeGeminiSkillsEntries(loc));
    } else {
      notes.push(
        `Gemini CLI: skipped skill spec-author — needs Gemini CLI >= ${GEMINI_MIN_SKILLS} (${foundLabel(version)}).`,
      );
    }
    if (geminiVersionSupports(version, GEMINI_MIN_AGENTS)) {
      files.push(writeGeminiAgentsEntry(loc));
      if (!geminiVersionSupports(version, GEMINI_AGENTS_ON_BY_DEFAULT)) notes.push(AGENTS_EXPERIMENTAL_NOTE);
    } else {
      notes.push(
        `Gemini CLI: skipped subagent specship-explorer — needs Gemini CLI >= ${GEMINI_MIN_AGENTS} (${foundLabel(version)}).`,
      );
    }
    if (opts.trust === true) {
      files.push(writeGeminiPolicyEntry());
      notes.push(TRUST_POLICY_NOTE);
    } else if (opts.trust === false) {
      // --no-trust (REQ-GEMINI-009.A3): remove only a file SpecShip wrote.
      const removed = removeGeminiPolicyEntry();
      if (removed.action !== 'not-found') files.push(removed);
    }
    notes.push(GEMINI_FOLDER_TRUST_NOTE);
    // agy drives the same agent on machines without Gemini CLI (REQ-AGY-004).
    // Register what was just written, so earlier installs' integrations carry over.
    const written = readJsonFile(settingsPath(loc)).mcpServers?.specship ?? geminiEntry(integrations);
    const agyNote = registerAgyMcp(agyEntryFromGemini(written as McpServerEntry));
    if (agyNote) notes.push(agyNote);
    return { files, notes };
  }

  /**
   * Removes only the `mcpServers.specship` key (REQ-GEMINI-002.A2): sibling
   * servers and every unrelated settings key survive byte-identical, and
   * uninstalling a location that was never installed reports `not-found`
   * rather than throwing.
   */
  uninstall(loc: Location): WriteResult {
    const files: WriteResult['files'] = [];
    const file = settingsPath(loc);
    const config = readJsonFile(file);
    const hadTelemetry = !!config.mcpServers?.[TELEMETRY_SERVER_KEY];
    if (!config.mcpServers?.specship && !hadTelemetry) {
      files.push({ path: file, action: 'not-found' });
    } else {
      delete config.mcpServers.specship;
      // The opt-in telemetry server goes with it (TELEM-DOC).
      delete config.mcpServers[TELEMETRY_SERVER_KEY];
      if (Object.keys(config.mcpServers).length === 0) delete config.mcpServers;
      writeJsonFile(file, config);
      files.push({ path: file, action: 'removed' });
    }
    // REQ-AGENTSWITCH-009.A4: drop only the context file names we added.
    const contextCleanup = removeGeminiContextFilesEntry(
      loc,
      readAddedContextFiles(this.id, loc, recordRoot(loc)),
    );
    if (contextCleanup) files.push(contextCleanup);
    // Hooks (REQ-GEMINI-010.A4) — strip both tiers so uninstall reverses
    // either install path. Each helper is surgical: user-written sibling
    // hooks survive byte-identical.
    const hookCleanup = removeGeminiHooksEntry(loc);
    if (hookCleanup.action === 'removed') files.push(hookCleanup);
    const sddHookCleanup = removeGeminiSddHooksEntry(loc);
    if (sddHookCleanup.action === 'removed') files.push(sddHookCleanup);
    // Strip both GEMINI.md blocks regardless of which tier was selected on
    // install, so uninstall fully reverses either install path
    // (REQ-GEMINI-004.A2). `removeMarkedSection` deletes the file iff
    // removal leaves it empty, so a user-authored GEMINI.md is preserved.
    files.push(removeGeminiInstructionsEntry(loc));
    files.push(removeGeminiSddEntry(loc));
    // Slash commands (REQ-GEMINI-005.A2) — only our marked TOMLs go.
    files.push(...removeGeminiCommandsEntries(loc));
    // REQ-GEMINI-009.A4: strip our policy TOML iff it carries our header
    // marker — a user-authored specship.toml of the same name is left
    // byte-identical. Sibling files in the policies directory survive, and
    // the admin policies dir is never written or read.
    const policyCleanup = removeGeminiPolicyEntry();
    if (policyCleanup.action !== 'not-found') files.push(policyCleanup);
    // REQ-AGENTSWITCH-005: always strip skills + subagent, whatever version is
    // installed now, so uninstall reverses any earlier install.
    files.push(...removeGeminiSkillsEntries(loc).filter((f) => f.action === 'removed'));
    const agentCleanup = removeGeminiAgentsEntry(loc);
    if (agentCleanup.action !== 'not-found') files.push(agentCleanup);
    // REQ-AGY-004.A4: reverse the agy registration the install made.
    const agyNote = unregisterAgyMcp();
    return agyNote ? { files, notes: [agyNote] } : { files };
  }

  /**
   * The snippet, verbatim-pasteable into `mcpServers`. Pure string building —
   * touches nothing on disk (REQ-GEMINI-001.A1).
   */
  printConfig(loc: Location): string {
    const snippet = JSON.stringify({ mcpServers: { specship: geminiEntry() } }, null, 2);
    return `# Add to ${settingsPath(loc)}\n\n${snippet}\n`;
  }

  locationHint(loc: Location): string {
    const first = this.describePaths(loc)[0] ?? '';
    const home = os.homedir();
    return first.startsWith(home + path.sep) ? '~' + first.slice(home.length) : first;
  }

  describePaths(loc: Location): string[] {
    return [settingsPath(loc), geminiMdPath(loc), geminiCommandsDir(loc)];
  }
}

export const geminiTarget = new GeminiCliTarget();

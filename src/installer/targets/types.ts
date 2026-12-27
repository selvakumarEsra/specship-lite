/**
 * Agent target abstraction for the installer.
 *
 * Historically multi-target (Claude Code, Cursor, Codex, opencode, …); the
 * fork is Claude-only now. The interface is preserved so the Claude target's
 * structure (detect/install/uninstall/printConfig/describePaths) stays clean
 * and testable, and so re-adding another agent in the future is one new file
 * + one registry entry. See `targets/registry.ts`.
 */

import type { HostTraits } from '../../activation/hook-output';

export type Location = 'global' | 'local';

/**
 * Stable string ids for supported targets. `gemini` (GEMINI-TARGET-DOC) is
 * declared here from Phase 0 on, but only its `printConfig` is implemented
 * and it is not in `allTargets()` yet — see `targets/gemini.ts`.
 */
export type TargetId = 'gemini';

/**
 * Result of `target.detect(location)`.
 *
 * `installed` is a best-effort heuristic that the agent's CLI / app /
 * config dir is present on this system. `alreadyConfigured` reports
 * whether specship has already been wired in at this location —
 * drives the "Updated"-vs-"Added" log line.
 */
export interface DetectionResult {
  installed: boolean;
  alreadyConfigured: boolean;
  /** Path inspected; surfaced in diagnostic / dry-run output. */
  configPath?: string;
}

/**
 * What `target.install(location)` actually changed on disk. The
 * orchestrator renders one log line per file using `action`.
 *
 * `unchanged` means we touched the file but its contents were already
 * what we'd write — used for byte-identical idempotent re-runs.
 */
export interface WriteResult {
  files: Array<{
    path: string;
    action: 'created' | 'updated' | 'unchanged' | 'removed' | 'not-found' | 'kept';
  }>;
  /** Optional one-line notes the orchestrator surfaces verbatim. */
  notes?: string[];
}

export interface InstallOptions {
  /**
   * Whether to install the GOVERNANCE TIER — the spec / check / learn / day
   * slash commands, the spec-author skill and the spec-driven-development
   * steering (the SDD block in GEMINI.md and the prompt nudge hook). The CLI
   * passes `true` unless `--no-sdd`; absent/false means retrieval-only.
   */
  sdd?: boolean;
  /**
   * Optional integrations tier (INTEG-TIER-DOC, REQ-INTEG-001): `--with-jira`
   * writes `SPECSHIP_INTEGRATIONS` into the MCP server entry's env. An
   * integration a previous install enabled is PRESERVED on upgrade
   * (REQ-INTEG-001.A3) — omitting the flag never disables it.
   */
  withJira?: boolean;
  /** `--with-confluence` (CONFL-DOC): the opt-in Confluence MCP tools, preserved on upgrade like `withJira`. */
  withConfluence?: boolean;
  /**
   * Telemetry (TELEM-DOC): also register the `specship-telemetry` MCP server.
   * Opt-in, and preserved on upgrade like `withJira` — omitting the flag never
   * removes an entry a previous install wrote.
   */
  withTelemetry?: boolean;
  /**
   * Gemini CLI only (REQ-GEMINI-009): write an opt-in, user-tier policy TOML
   * at `~/.gemini/policies/specship.toml` that auto-allows SpecShip's
   * read-only MCP tools. Off by default and never prompted — strictly opt-in
   * via `--trust`. The MCP server entry is NEVER given `trust: true` (that
   * would allow every tool, including the write-capable ones). SpecShip never
   * writes to Gemini's system/admin policy directory; an administrator policy
   * can still override this file, and `run_shell_command` confirmations are
   * unaffected.
   */
  trust?: boolean;
}

/** A project an agent has been used in, as the agent itself recorded it. */
export interface RecentProject {
  root: string;
  /** Epoch ms of the agent's newest activity there; 0 when unknown. */
  lastTouched: number;
}

export interface AgentTarget {
  /** Stable id; matches the `TargetId` union. */
  readonly id: TargetId;
  /** Human-readable name shown in prompts and log lines. */
  readonly displayName: string;
  /** Optional URL for "where do I learn more about this agent." */
  readonly docsUrl?: string;
  /**
   * The agent's host profile (REQ-AGENTSWITCH-001) — the same object the hook
   * I/O layer answers with, so the installer and the hooks read one profile.
   */
  readonly traits: HostTraits;
  /**
   * One line an automatic switch to this agent appends to its notice — a step
   * only the user can take before the agent loads what was written
   * (REQ-AGENTSWITCH-018.A4). Absent when there is none.
   */
  readonly switchNote?: string;
  /** Projects this agent's own files say it was used in (REQ-AGENTSWITCH-019.A1). */
  recentProjects?(home: string): RecentProject[];
  /** Whether this target supports the given install location. */
  supportsLocation(loc: Location): boolean;
  detect(loc: Location): DetectionResult;
  install(loc: Location, opts: InstallOptions): WriteResult;
  /**
   * Inverse of install. Removes only what install would have written;
   * preserves sibling MCP servers, sibling permissions, and unrelated
   * markdown sections. Must be safe to call when nothing was ever
   * installed (returns `not-found` actions).
   */
  uninstall(loc: Location): WriteResult;
  /**
   * Print the MCP-server snippet a user would paste manually. Used by
   * `specship install --print-config` and the README. Must NOT touch
   * the filesystem.
   */
  printConfig(loc: Location): string;
  /** The files an install at `loc` writes first, for the location prompt's hint. */
  locationHint(loc: Location): string;
  /** Filesystem paths this target would write to at this location. */
  describePaths(loc: Location): string[];
}

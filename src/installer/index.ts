/**
 * SpecShip Installer.
 *
 * Wires SpecShip into Gemini CLI — the only agent target in SpecShip-lite
 * (REQ-LITE-006) — at the chosen location (global / local). Uses the built-in
 * prompt module (src/ui/prompts.ts) for the interactive UI;
 * `runInstallerWithOptions` is the non-interactive entry called from the
 * `--target` / `--yes` CLI flags.
 */

import { execSync, execFileSync, spawn } from 'child_process';
import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs';
import {
  describeInstallDefaults,
  describeInstallChoices,
  describeIndexLaterHint,
} from './install-defaults';
import { allTargets, getTarget, listTargetIds } from './targets/registry';
import type { AgentTarget, Location, TargetId } from './targets/types';

import { detectInstallMethod } from '../update/updater';
import { recordInstall, recordUninstall, ensureAgentRecord, type AgentRecordEntry } from './agent-record';
import { planPurge, executePurge, assertSafeToRemove, type PurgeEnv, type PurgeExecDeps } from './purge';
import { getGlyphs } from '../ui/glyphs';
// Lightweight (fs/path only) — safe for the installer's no-native-modules rule.
import { enableGateChecks } from '../enforce/enforce';
// Import the lightweight submodules directly (not the ../sync barrel, which
// re-exports FileWatcher and would transitively pull in ../extraction — the
// installer must stay importable even when native modules can't load).
import { watchDisabledReason } from '../sync/watch-policy';
import { isGitRepo, isSyncHookInstalled, installGitSyncHook } from '../sync/git-hooks';

// Terminal prompts on node:readline (REQ-LITE-007) — replaces @clack/prompts.
const loadPrompts = async (): Promise<typeof import('../ui/prompts')> => import('../ui/prompts');

function formatNumber(n: number): string {
  return n.toLocaleString();
}

function getVersion(): string {
  try {
    const packageJsonPath = path.join(__dirname, '..', '..', 'package.json');
    const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8'));
    return packageJson.version;
  } catch {
    return '0.0.0';
  }
}

export interface RunInstallerOptions {
  /**
   * Which agent target to wire (REQ-LITE-006). absent / `auto` / `all` /
   * `gemini` ⇒ Gemini CLI, `none` ⇒ skip. Anything else (including `claude`)
   * throws, naming `gemini` as the only target.
   */
  target?: string;
  /** Skip the location prompt; use this value directly. */
  location?: Location;
  /**
   * Governance tier — spec/check/learn/day commands + the SDD steering
   * (GEMINI.md rule + nudge hook). Default-ON (INSTALL-WEDGE-DOC v2): the CLI
   * passes `true` unless `--no-sdd` was given, so only an explicit `false`
   * yields a retrieval-only install. Undefined is treated as off here — the
   * caller decides the default (see the `install` command in
   * `src/bin/specship.ts`).
   */
  sdd?: boolean;
  /**
   * Integrations opt-in (INTEG-TIER-DOC): enable the tool groups that talk to
   * external services. Off by default; a prior install's opt-in is preserved
   * on upgrade.
   */
  withJira?: boolean;
  /** Enable the opt-in Confluence tools (CONFL-DOC). */
  withConfluence?: boolean;
  /** Also register the opt-in `specship-telemetry` MCP server (TELEM-DOC). */
  withTelemetry?: boolean;
  /**
   * `--skip-index` (REQ-AUDFIX-001): a project-local install builds no index
   * and creates no `.specship/` database. The summary names the skip as the
   * user's choice and the closing hint says how to index later. Undefined /
   * false ⇒ a local install indexes the project, as before.
   */
  skipIndex?: boolean;
  /**
   * REQ-GEMINI-009: write the opt-in, user-tier policy TOML that auto-allows
   * SpecShip's read-only MCP tools. Off by default and never prompted.
   */
  trust?: boolean;
  /**
   * Skip every confirm and use defaults: location=local. For scripting / CI.
   */
  yes?: boolean;
  /**
   * `--path` was given (REQ-SCOPE-004.A7): the CLI has already moved into that
   * folder, so it answers "where" — a local install there, no location prompt.
   */
  pathGiven?: boolean;
}

/**
 * Resolve a typed install folder to one absolute path (REQ-SCOPE-004.P1):
 * surrounding spaces are trimmed, `~` and `~/x` go under `home`, a relative
 * path goes under `cwd`, and an absolute path is only normalised.
 */
export function resolveInstallFolder(input: string, cwd: string, home: string): string {
  const typed = input.trim();
  if (typed === '~') return path.resolve(home);
  if (typed.startsWith('~/') || typed.startsWith('~\\')) return path.resolve(home, typed.slice(2));
  return path.resolve(cwd, typed);
}

/** The location question's answer: a wiring location, or a folder to install into. */
type LocationChoice = Location | 'custom';

/** Every `--target` spelling that means "the Gemini CLI install". */
const GEMINI_TARGET_ALIASES = new Set(['gemini', 'auto', 'all']);

/**
 * Resolve the `--target` value into the targets to install (REQ-LITE-006).
 * An empty result means "install nothing" (`none`). SpecShip-lite has one
 * target: absent, `auto`, `all` and `gemini` all mean Gemini CLI; any other
 * id — `claude` included — throws a message naming `gemini` (REQ-LITE-006.A2).
 */
export function resolveInstallTargets(target?: string): AgentTarget[] {
  if (target === 'none') return [];
  const ids = target === undefined ? ['gemini'] : target.split(',').map((s) => s.trim()).filter(Boolean);
  const resolved = ids.map((id) => {
    const found = GEMINI_TARGET_ALIASES.has(id) ? getTarget('gemini') : undefined;
    if (!found) {
      throw new Error(
        `Unknown --target value "${id}". SpecShip-lite installs for ${getTarget('gemini')!.displayName} only: ` +
        `use ${listTargetIds().map((t) => `'${t}'`).join(', ')} (or 'auto' / 'all', which mean the same), or 'none'.`,
      );
    }
    return found;
  });
  return [...new Map(resolved.map((t) => [t.id, t])).values()];
}

/**
 * Ask for an existing folder to install into (REQ-SCOPE-004.A4–A6). A path
 * that is missing or not a directory is named and asked again — no folder is
 * ever created. An empty answer or Ctrl-C returns undefined (cancel). A folder
 * outside a git work tree warns and is accepted.
 */
async function askInstallFolder(
  clack: Awaited<ReturnType<typeof loadPrompts>>,
  cwd: string,
): Promise<string | undefined> {
  for (;;) {
    const answer = await clack.text({ message: 'Folder to install into (empty to cancel):' });
    if (clack.isCancel(answer) || answer.trim() === '') return undefined;
    const folder = resolveInstallFolder(answer, cwd, os.homedir());
    if (!fs.existsSync(folder)) {
      clack.log.warn(`${folder} does not exist. Enter an existing folder.`);
      continue;
    }
    if (!fs.statSync(folder).isDirectory()) {
      clack.log.warn(`${folder} is not a directory. Enter a folder.`);
      continue;
    }
    if (!isGitRepo(folder)) {
      clack.log.warn(`${folder} is not inside a git repository; worktree-based workflows need git. Continuing.`);
    }
    return folder;
  }
}

/** Primary config path per target, for the location prompt's hint line. */
function describeFirstPaths(targets: readonly AgentTarget[], loc: Location): string {
  return targets.map((t) => t.locationHint(loc)).filter(Boolean).join(' + ');
}

/**
 * What the run decided about the questions it no longer asks, so the caller
 * can fold them into one closing summary (REQ-SLIM-003.A2). The CLI owns the
 * indexing step, which happens after this function returns.
 */
export interface InstallRunOutcome {
  /**
   * True when a local install already built this project's index (and already
   * named it in the summary), so the CLI's indexing step neither repeats the
   * work nor repeats the line.
   */
  indexed: boolean;
}

/**
 * Interactive entry — `specship install` with no args runs this.
 */
export async function runInstaller(): Promise<InstallRunOutcome | undefined> {
  return runInstallerWithOptions({});
}

export async function runInstallerWithOptions(
  opts: RunInstallerOptions,
  /**
   * Test seam: a pre-loaded prompt module (src/ui/prompts). The production loader
   * (`loadPrompts`) bypasses the CJS transform, which a test runner can't follow.
   */
  deps: { clack?: Awaited<ReturnType<typeof loadPrompts>> } = {},
): Promise<InstallRunOutcome | undefined> {
  const clack = deps.clack ?? await loadPrompts();

  clack.intro(`SpecShip v${getVersion()}`);

  const useDefaults = opts.yes === true;

  // Which agents to wire. `--target=none` is an explicit skip (historical
  // contract); an unknown id throws.
  const selectedTargets = resolveInstallTargets(opts.target);
  if (selectedTargets.length === 0) {
    clack.outro('Skipped — no agent configured.');
    return;
  }

  // Step 1 (INSTALL-SCOPE-DOC, REQ-SCOPE-001): `specship install` is
  // WIRING-ONLY — binary acquisition (npm i -g, or the offline bundle's
  // install.sh) is a separate, prior step, and by definition the binary
  // already exists when this runs. We never invoke a package manager here
  // (offline machines have no npm; a bundle install must not be hijacked
  // onto the npm method). The one thing worth checking is read-only: the
  // MCP entry launches `specship` BY NAME, so warn if PATH can't resolve it.
  try {
    const probe = process.platform === 'win32' ? 'where specship' : 'command -v specship';
    execSync(probe, { stdio: 'pipe', windowsHide: true, shell: process.platform === 'win32' ? undefined : '/bin/sh' });
  } catch {
    clack.log.warn(
      `The \`specship\` command is not on your PATH — ${selectedTargets.map((t) => t.displayName).join(' / ')} launches \`specship serve --mcp\` by name, ` +
      'so the wiring below will not work until it is. Install the CLI first:\n' +
      '    npm i -g @specship/specship          (online)\n' +
      '    ./install.sh from the release bundle (offline — puts it on PATH)\n' +
      'Continuing with the wiring anyway.',
    );
  }

  // Step 2: global vs local. Default is **local** so the SpecShip MCP
  // surface (tool list, server instructions) only appears in Gemini CLI
  // sessions opened against projects that have actually opted in.
  // Global is still supported via `--location global`; pick it when you
  // want the tools advertised in every project regardless.
  //
  // REQ-SCOPE-004: with nothing on the command line answering "where", one
  // question offers all projects, this folder (default) or another folder.
  // `--path` alone means a local install into that folder (the CLI has
  // already moved there), so it asks nothing.
  let location: Location;
  if (opts.location) {
    location = opts.location;
  } else if (useDefaults || opts.pathGiven) {
    location = 'local';
  } else {
    const agents = selectedTargets.map((t) => t.displayName).join(' / ');
    const here = process.cwd();
    const sel = await clack.select<LocationChoice>({
      message: `Where should SpecShip wire ${agents}?`,
      options: [
          { value: 'global', label: 'All projects (global)', hint: describeFirstPaths(selectedTargets, 'global') },
          { value: 'local', label: `This folder (${tildify(here)})`, hint: 'recommended' },
          { value: 'custom', label: 'Another folder (enter a path)' },
        ],
      initialValue: 'local',
    });
    if (clack.isCancel(sel)) {
      clack.cancel('Installation cancelled.');
      process.exit(0);
    }
    if (sel === 'custom') {
      const folder = await askInstallFolder(clack, here);
      if (folder === undefined) {
        clack.cancel('Installation cancelled.');
        process.exit(0);
      }
      process.chdir(folder);
      location = 'local';
    } else {
      location = sel;
    }
  }

  // Step 4: write the agent config. The governance tier is default-ON
  // (INSTALL-WEDGE-DOC v2): a plain `specship install` arrives here with
  // `sdd: true`, so the full surface is provisioned; `--no-sdd` is the opt-out
  // that leaves the retrieval tier alone (see `src/bin/specship.ts`).
  for (const target of selectedTargets) {
    const result = target.install(location, {
      sdd: opts.sdd,
      withJira: opts.withJira,
      withConfluence: opts.withConfluence,
      withTelemetry: opts.withTelemetry,
      trust: opts.trust,
    });
    for (const file of result.files) {
      const verb = file.action === 'unchanged'
        ? 'Unchanged'
        : file.action === 'created' ? 'Created'
          : file.action === 'removed' ? 'Removed'
            // `kept` = we deliberately left something the user owns alone
            // (a user-authored file at one of our paths) — never "Updated".
            : file.action === 'kept' ? 'Kept'
              : 'Updated';
      clack.log.success(`${target.displayName}: ${verb} ${tildify(file.path)}`);
    }
    // A target with unsupported surfaces says so here (REQ-GEMINI-006.A1) —
    // the note is the only place the capability gap is stated at install time.
    for (const note of result.notes ?? []) {
      clack.log.info(`${target.displayName}: ${note}`);
    }
    // REQ-AGENTSWITCH-006.A1: remember what was wired, and where. Best-effort —
    // a record that can't be written never fails the install itself.
    try {
      recordInstall(target.id, location, location === 'local' ? process.cwd() : undefined, getVersion(), process.env, {
        // Booleans only: what this install opted into, so a reinstall repeats it.
        sdd: opts.sdd === true,
        withJira: opts.withJira === true,
        withConfluence: opts.withConfluence === true,
        withTelemetry: opts.withTelemetry === true,
        trust: opts.trust === true,
      });
    } catch { /* record is advisory */ }
  }

  // Step 4b: the gate graduation ramp's install ask (REQ-ENFORCE-004.A3).
  // A user choosing --sdd has opted into spec-driven rigor, so gating the
  // drift + behaviour checks is offered once, recommended on. Local installs
  // only — the config is per-project (specship.config.json at the project
  // root); a global install gets the one-liner instead. `--yes` keeps the
  // advisory-only default.
  if (opts.sdd !== false) {
    if (location === 'local' && !useDefaults) {
      const gate = await clack.confirm({
        message: 'Gate `specship check` on drift & behaviour? (recommended — declining keeps every check advisory)',
        initialValue: true,
      });
      if (clack.isCancel(gate)) {
        clack.cancel('Installation cancelled.');
        process.exit(0);
      }
      if (gate) {
        const enabled = enableGateChecks(process.cwd(), ['drift', 'behaviour']);
        if (enabled.length) {
          clack.log.success(`Gating enabled for ${enabled.join(', ')} (specship.config.json)`);
        } else {
          clack.log.info('Gating for drift & behaviour was already enabled.');
        }
      } else {
        clack.log.info('Advisory-only. Enable later with: specship check --enable-gate drift behaviour');
      }
    } else if (location === 'global') {
      clack.note('specship check --enable-gate drift behaviour', 'Per-project: turn the gate on');
    }
  }

  // Step 5: for local install, initialize the project.
  // `--skip-index` (REQ-AUDFIX-001.A1) means no index and no .specship/
  // database at all — the watch-fallback offer is skipped too, since it only
  // matters for an index that exists.
  let indexed = false;
  const indexSkippedByUser = location === 'local' && opts.skipIndex === true;
  if (location === 'local' && !indexSkippedByUser) {
    indexed = (await initializeLocalProject(clack, useDefaults)) === 'indexed';
  }

  if (location === 'global') {
    clack.note('cd your-project\nspecship init -i', 'Quick start');
  }

  // Step 6: offer integration setup for whatever was just enabled
  // (INSTALL-INTEG-SETUP-DOC). Interactive-only; --yes plans nothing.
  await runEnabledIntegrationSetup(clack, {
    withJira: opts.withJira,
    useDefaults,
  });

  // Step 6b: optional enterprise systems — Nexus, Bitbucket, Jenkins,
  // SonarQube (INSTENT-DOC). Every question is optional; nothing here fails
  // the install.
  {
    const { runEnterpriseSetup } = await import('./enterprise-setup');
    await runEnterpriseSetup(clack, { useDefaults });
  }

  // Step 7: name everything that was decided FOR the user, with its opt-out
  // flag (REQ-SLIM-003.A2) — the price of not asking is saying so.
  const outcome: InstallRunOutcome = { indexed };
  const summary = describeInstallDefaults({
    index: indexed ? 'indexed' : 'skipped',
    indexDefaulted: indexed,
  });
  if (summary.length > 0) {
    clack.note(summary.join('\n'), 'Applied by default');
  }
  // A decision the user made with a flag is named apart from the defaults
  // (REQ-AUDFIX-001.A2), followed by how to undo it.
  const choices = describeInstallChoices({ indexSkippedByUser });
  if (choices.length > 0) {
    clack.note(choices.join('\n'), 'Your choices');
  }
  if (indexSkippedByUser) {
    clack.log.info(describeIndexLaterHint());
  }

  clack.outro(
    `Done! Restart ${selectedTargets.map((t) => t.displayName).join(' / ')} to use SpecShip.`,
  );
  return outcome;
}

/**
 * Build + run the post-install integration-setup plan (INSTALL-INTEG-SETUP-DOC).
 * The planner decides what to offer; the runner prompts + spawns. Both are
 * best-effort — nothing here fails the install.
 */
async function runEnabledIntegrationSetup(
  clack: Awaited<ReturnType<typeof loadPrompts>>,
  input: { withJira?: boolean; useDefaults: boolean },
): Promise<void> {
  if (!input.withJira) return;
  const {
    planIntegrationSetup,
    runIntegrationSetup,
    commandOnPath,
  } = await import('./integration-setup');

  const jiraConfigured = (): boolean => {
    try {
      // Any resolvable base URL (env or ~/.specship/jira.json) counts as
      // configured; resolveJiraCredentials throws when nothing is set.
      const { resolveJiraCredentials } = require('../jira/config') as typeof import('../jira/config');
      resolveJiraCredentials();
      return true;
    } catch {
      return false;
    }
  };

  const plan = planIntegrationSetup(input, { jiraConfigured, commandOnPath });

  const spawnSetup = (command: string, args: string[]): Promise<number> =>
    new Promise((resolve) => {
      const child = spawn(command, args, { stdio: 'inherit' });
      child.on('error', () => resolve(127));
      child.on('exit', (code) => resolve(code ?? 1));
    });

  await runIntegrationSetup(plan, clack as unknown as import('./integration-setup').SetupClack, spawnSetup);
}

export interface RunUninstallerOptions {
  /**
   * Same values as install: `gemini` / `auto` / `all` / `none`. Anything
   * else throws.
   */
  target?: string;
  /** Only meaningful with `keepData`: which wiring location to sweep. */
  location?: Location;
  /** Non-interactive: skip the confirmation prompt. */
  yes?: boolean;
  /**
   * Escape hatch (REQ-UNINSTALL-003): perform ONLY the original wiring-only
   * uninstall — remove the Gemini CLI config, keep the index, `~/.specship`,
   * and the binary. No confirmation, no data loss.
   */
  keepData?: boolean;
  /**
   * Purge environment (from the CLI, which knows the running binary's dir).
   * Omitted → derived from `os.homedir()` + the `SPECSHIP_*` env with the
   * installer module's own `__dirname` as the method-detection anchor.
   */
  purgeEnv?: PurgeEnv;
  /** Test seam: the prompt UI (defaults to src/ui/prompts). */
  clack?: typeof import('../ui/prompts');
  /** Test seam: the purge's filesystem/spawn deps (defaults to the production ones). */
  purgeExecDeps?: PurgeExecDeps;
}

export type UninstallStatus = 'removed' | 'not-configured' | 'unsupported';

/**
 * Per-target outcome of an uninstall sweep. `removed` means we deleted
 * at least one thing; `not-configured` means there was no specship
 * config at this location (nothing to do); `unsupported` is unused by the
 * Gemini target (it supports both locations) but kept for the contract.
 */
export interface UninstallReport {
  id: TargetId;
  displayName: string;
  status: UninstallStatus;
  /** Absolute paths we actually edited/removed. */
  removedPaths: string[];
  /** Verbatim notes from the target (rare for uninstall). */
  notes: string[];
}

/**
 * Pure uninstall sweep — no prompts. Exposed (and unit-tested)
 * separately from the clack UI so the aggregation logic can be
 * asserted directly. Safe to call when nothing was installed (target
 * uninstall returns `not-found` actions).
 */
export function uninstallTargets(
  targets: readonly AgentTarget[],
  location: Location,
): UninstallReport[] {
  return targets.map((target) => {
    if (!target.supportsLocation(location)) {
      const only: Location = location === 'local' ? 'global' : 'local';
      return {
        id: target.id,
        displayName: target.displayName,
        status: 'unsupported' as const,
        removedPaths: [],
        notes: [`no ${location} config — this agent is ${only}-only`],
      };
    }
    const result = target.uninstall(location);
    const removedPaths = result.files
      .filter((f) => f.action === 'removed')
      .map((f) => f.path);
    // REQ-AGENTSWITCH-006.A1: drop the entry whether we removed something or
    // found nothing (a stale entry is cleared too). No write when absent.
    try {
      recordUninstall(target.id, location, location === 'local' ? process.cwd() : undefined);
    } catch { /* record is advisory */ }
    return {
      id: target.id,
      displayName: target.displayName,
      status: removedPaths.length > 0 ? ('removed' as const) : ('not-configured' as const),
      removedPaths,
      notes: result.notes ?? [],
    };
  });
}

/** One line per recorded entry, as `reinstallRecordedAgents` reports it. */
export interface ReinstallReport {
  entry: AgentRecordEntry;
  status: 'reinstalled' | 'skipped' | 'failed';
  detail: string;
}

/**
 * Reinstall SpecShip for every agent in the installed-agents record
 * (REQ-AGENTSWITCH-006.A3) — what `specship update` and the bundle installer
 * run, through the NEW binary, so each agent gets the new version's files.
 *
 * Each entry is reinstalled at its own scope with the choices it was
 * installed with (SDD tier, integrations, trust policy); only an entry rebuilt
 * from config files, whose choices are unknown, gets the defaults of a
 * non-interactive `specship install -y`. Prior opt-ins are also preserved by
 * the target itself. A local
 * entry whose project root no longer exists is skipped and reported.
 */
export function reinstallRecordedAgents(
  opts: { projectRoot?: string; targets?: readonly AgentTarget[] } = {},
): ReinstallReport[] {
  const record = ensureAgentRecord(opts.projectRoot ?? process.cwd());
  const pool = opts.targets ?? allTargets();
  const reports: ReinstallReport[] = [];
  for (const entry of record.entries) {
    const target = pool.find((t) => t.id === entry.agent);
    const where = entry.scope === 'local' ? (entry.projectRoot ?? '') : 'global';
    if (!target) {
      reports.push({ entry, status: 'skipped', detail: `${entry.agent} (${where}): unknown agent — skipped` });
      continue;
    }
    if (entry.scope === 'local' && !(entry.projectRoot && fs.existsSync(entry.projectRoot))) {
      reports.push({ entry, status: 'skipped', detail: `${target.displayName} (${tildify(where)}): project no longer exists — skipped` });
      continue;
    }
    const prevCwd = process.cwd();
    try {
      if (entry.scope === 'local' && entry.projectRoot) process.chdir(entry.projectRoot);
      // Repeat the choices the user installed with. Only an entry rebuilt
      // from config files (choices unknown) falls back to the defaults of a
      // non-interactive install.
      const c = entry.choices;
      const choices = {
        sdd: c?.sdd ?? true,
        ...(c?.withJira ? { withJira: true } : {}),
        ...(c?.withConfluence ? { withConfluence: true } : {}),
        ...(c?.withTelemetry ? { withTelemetry: true } : {}),
        ...(c?.trust ? { trust: true } : {}),
      };
      target.install(entry.scope, choices);
      recordInstall(target.id, entry.scope, entry.projectRoot, getVersion(), process.env, choices);
      reports.push({ entry, status: 'reinstalled', detail: `${target.displayName} (${tildify(where)}): reinstalled` });
    } catch (err) {
      reports.push({
        entry,
        status: 'failed',
        detail: `${target.displayName} (${tildify(where)}): reinstall failed — ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      if (process.cwd() !== prevCwd) process.chdir(prevCwd);
    }
  }
  return reports;
}

/**
 * Uninstaller entry. By default a COMPLETE removal (UNINSTALL-PURGE-DOC): the
 * Gemini CLI wiring at both locations, the current project's `.specship/`
 * index, the user-level `~/.specship/` data, and the binary itself. The
 * `--keep-data` escape hatch runs the original wiring-only behavior instead.
 */
export async function runUninstaller(opts: RunUninstallerOptions): Promise<void> {
  const clack = opts.clack ?? (await loadPrompts());
  clack.intro(`SpecShip v${getVersion()} — uninstall`);

  if (opts.target === 'none') {
    clack.outro('Skipped — nothing to uninstall.');
    return;
  }
  // Same resolution as install, so `--target gemini` sweeps the Gemini wiring
  // instead of being rejected. A purge with no `--target` removes every
  // registered target's wiring — "complete removal" means complete; a named
  // target narrows the wiring sweep (and its messages) to that agent
  // (REQ-AGENTSWITCH-002.A2).
  const selectedTargets = resolveInstallTargets(opts.target);

  if (opts.keepData) {
    await wiringOnlyUninstall(clack, opts, selectedTargets);
    return;
  }
  // No target / `all` / `auto`: sweep every registered target's wiring.
  const sweepsEveryAgent = opts.target === undefined || opts.target === 'all' || opts.target === 'auto';
  await purgeUninstall(clack, opts, sweepsEveryAgent ? null : selectedTargets);
}

/**
 * REQ-UNINSTALL-003 — the original behavior: strip only the agent wiring
 * (Gemini CLI) at the chosen location,
 * leaving the index, `~/.specship`, and the binary.
 */
async function wiringOnlyUninstall(
  clack: typeof import('../ui/prompts'),
  opts: RunUninstallerOptions,
  targets: readonly AgentTarget[],
): Promise<void> {
  let location: Location;
  if (opts.location) {
    location = opts.location;
  } else if (opts.yes === true) {
    location = 'local';
  } else {
    const sel = await clack.select({
      message: 'Remove SpecShip from just this project, or all of them?',
      // Hints name the selected targets' own files (REQ-AGENTSWITCH-002.A2).
      options: [
          { value: 'local'  as const, label: 'Just this project (local)', hint: describeFirstPaths(targets, 'local') },
          { value: 'global' as const, label: 'All projects (global)', hint: describeFirstPaths(targets, 'global') },
        ],
      initialValue: 'local' as const,
    });
    if (clack.isCancel(sel)) {
      clack.cancel('Uninstall cancelled.');
      process.exit(0);
    }
    location = sel;
  }

  const reports = uninstallTargets(targets, location);
  for (const report of reports) {
    const name = report.displayName;
    if (report.status === 'removed') {
      for (const p of report.removedPaths) clack.log.success(`${name}: removed ${tildify(p)}`);
      for (const n of report.notes) clack.log.info(`${name}: ${n}`);
    } else if (report.status === 'not-configured') {
      clack.log.info(`${name}: not configured — nothing to remove`);
      for (const n of report.notes) clack.log.info(`${name}: ${n}`);
    } else {
      clack.log.info(`${name}: skipped — ${report.notes[0] ?? 'unsupported location'}`);
    }
  }
  const removedAny = reports.some((r) => r.status === 'removed');
  const agents = targets.map((t) => t.displayName).join(' / ');

  if (location === 'local' && fs.existsSync(path.join(process.cwd(), '.specship'))) {
    clack.log.info('The .specship/ index for this project is still here. Run `specship uninit` to delete it.');
  }
  clack.log.info('Kept your data and the specship binary (--keep-data). Run `specship uninstall` (no flag) for a complete removal.');

  if (removedAny) {
    clack.outro(`Removed SpecShip from ${agents}. Restart it to apply.`);
  } else {
    clack.outro(`SpecShip was not configured in ${agents} at the ${location} location — nothing to remove.`);
  }
}

/**
 * REQ-UNINSTALL-001/002 — complete removal: the Gemini CLI wiring at BOTH
 * locations, the current project's index, the user-level `~/.specship`, and the
 * binary (by detected install method). Gated by a confirmation that lists
 * exactly what will be deleted; `--yes` skips the prompt.
 */
async function purgeUninstall(
  clack: typeof import('../ui/prompts'),
  opts: RunUninstallerOptions,
  named: readonly AgentTarget[] | null,
): Promise<void> {
  const env = opts.purgeEnv ?? deriveDefaultPurgeEnv();
  const plan = planPurge(env);
  // No `--target`: every registered agent's wiring, described as today.
  const sweep = named ?? allTargets();
  const wiringLabel = sweep.map((t) => t.displayName).join(' / ');

  const targets: string[] = [
    `${wiringLabel} wiring (global + this project)`,
    `This project's index — ${tildify(plan.projectIndex)}`,
    ...plan.dataDirs.map((d) => `User data & config (incl. JIRA credentials) — ${tildify(d)}`),
  ];
  if (plan.symlink) targets.push(`PATH symlink — ${tildify(plan.symlink)}`);
  if (plan.npmRemove) targets.push('The specship program — `npm rm -g @specship/specship`');
  if (plan.method === 'unknown') targets.push('The specship program — manual (install method unknown)');

  clack.log.warn(
    'This permanently removes EVERYTHING SpecShip:\n' +
    targets.map((t) => `  • ${t}`).join('\n') +
    "\n  (Other projects' .specship/ indexes are NOT auto-removed — no registry exists.)",
  );

  if (opts.yes !== true) {
    const proceed = await clack.confirm({ message: 'Remove SpecShip completely?', initialValue: false });
    if (clack.isCancel(proceed) || proceed !== true) {
      clack.cancel('Uninstall cancelled — nothing was removed.');
      return;
    }
  }

  // 1. Every registered target's wiring at BOTH locations — a purge that left
  //    an MCP entry behind wouldn't be a complete removal.
  const restart = new Set<string>();
  for (const location of ['global', 'local'] as Location[]) {
    for (const report of uninstallTargets(sweep, location)) {
      if (report.status === 'removed') {
        restart.add(report.displayName);
        for (const p of report.removedPaths) {
          clack.log.success(`${report.displayName} (${location}): removed ${tildify(p)}`);
        }
      }
    }
  }
  if (named && named.length < allTargets().length) {
    clack.log.warn(
      "Other agents' SpecShip wiring was left in place; it points at the removed program until " +
      'you run `specship uninstall --target <agent>` for each.',
    );
  }

  // 2. Index + user data + binary. Self-affecting removals run LAST inside
  //    executePurge, so nothing loads a new module after the code is gone.
  const result = executePurge(plan, opts.purgeExecDeps ?? productionPurgeDeps(clack, env.homedir));
  for (const note of result.notes) clack.log.warn(note);

  // Name only the agents whose wiring was removed; nothing removed → the
  // named agents, or today's line when none was named.
  const restartNames = restart.size > 0 ? [...restart].join(' / ') : wiringLabel;
  clack.outro(`SpecShip completely removed. Restart ${restartNames} to apply.`);
}

/** Derive the purge env when the CLI didn't pass one (back-compat / tests). */
function deriveDefaultPurgeEnv(): PurgeEnv {
  const installDir = process.env.SPECSHIP_INSTALL_DIR || path.join(os.homedir(), '.specship');
  const binDir = process.env.SPECSHIP_BIN_DIR || path.join(os.homedir(), '.local', 'bin');
  return {
    cwd: process.cwd(),
    homedir: os.homedir(),
    installDir,
    binDir,
    method: detectInstallMethod(__dirname, installDir),
  };
}

/** Production filesystem/spawn deps for `executePurge`, guarded against unsafe paths. */
function productionPurgeDeps(
  clack: typeof import('../ui/prompts'),
  homedir: string,
): PurgeExecDeps {
  return {
    rmDir: (p) => {
      assertSafeToRemove(p, homedir);
      if (!fs.existsSync(p)) return false;
      fs.rmSync(p, { recursive: true, force: true });
      return true;
    },
    rmFile: (p) => {
      try { fs.lstatSync(p); } catch { return false; } // lstat: a broken symlink is still removable
      fs.rmSync(p, { force: true });
      return true;
    },
    runNpmRemove: () => {
      try {
        execFileSync('npm', ['rm', '-g', '@specship/specship'], { stdio: 'ignore' });
        return { ok: true, detail: 'removed @specship/specship (npm global)' };
      } catch (err) {
        return {
          ok: false,
          detail:
            'could not run `npm rm -g @specship/specship` automatically — run it ' +
            `yourself to remove the binary. (${err instanceof Error ? err.message : String(err)})`,
        };
      }
    },
    log: (msg) => clack.log.success(msg),
  };
}

/**
 * Replace home-directory prefix in a path with `~/` for cleaner log
 * lines. Pure cosmetic.
 */
function tildify(p: string): string {
  const home = require('os').homedir();
  if (p.startsWith(home + path.sep)) return '~' + p.substring(home.length);
  return p;
}

/**
 * Initialize SpecShip in the current project (for local installs), then
 * offer the watch fallback when the live watcher won't run here (see
 * offerWatchFallback). Returns whether an index was actually built, so the
 * caller can name it among the defaulted decisions (REQ-SLIM-003.A2).
 */
async function initializeLocalProject(
  clack: typeof import('../ui/prompts'),
  useDefaults = false,
): Promise<'indexed' | 'skipped'> {
  const projectPath = process.cwd();

  let SpecShip: typeof import('../index').default;
  try {
    SpecShip = (await import('../index')).default;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    clack.log.error(`Could not load native modules: ${msg}`);
    clack.log.info('Skipping project initialization. Run "specship init -i" later.');
    return 'skipped';
  }

  // Check if already initialized
  if (SpecShip.isInitialized(projectPath)) {
    clack.log.info('SpecShip already initialized in this project');
    await offerWatchFallback(clack, projectPath, { yes: useDefaults });
    return 'skipped';
  }

  // Initialize
  const cg = await SpecShip.init(projectPath);
  clack.log.success('Created .specship/ directory');

  // Index the project with shimmer progress (worker thread for smooth animation)
  const { createShimmerProgress } = await import('../ui/shimmer-progress');
  process.stdout.write(`\x1b[2m${getGlyphs().rail}\x1b[0m\n`);
  const progress = createShimmerProgress();

  const result = await cg.indexAll({
    onProgress: progress.onProgress,
  });

  await progress.stop();

  if (result.filesErrored > 0) {
    clack.log.success(`Indexed ${formatNumber(result.filesIndexed)} files (${formatNumber(result.filesErrored)} failed, ${formatNumber(result.nodesCreated)} symbols)`);
  } else {
    clack.log.success(`Indexed ${formatNumber(result.filesIndexed)} files (${formatNumber(result.nodesCreated)} symbols)`);
  }

  cg.close();

  await offerWatchFallback(clack, projectPath, { yes: useDefaults });
  return 'indexed';
}

/**
 * When the live file watcher will be disabled for this project (e.g. WSL2
 * /mnt drives, or SPECSHIP_NO_WATCH), the index would silently go stale.
 * Offer to keep it fresh automatically via git hooks instead of manual
 * `specship sync`. No-op on environments where the watcher runs normally.
 */
export async function offerWatchFallback(
  clack: typeof import('../ui/prompts'),
  projectPath: string,
  opts: { yes?: boolean } = {},
): Promise<void> {
  const reason = watchDisabledReason(projectPath);
  if (!reason) return; // Watcher runs normally — nothing to set up.

  clack.log.warn(`Live file watching is disabled here — ${reason}.`);
  clack.log.info('Until you re-sync, the SpecShip index stays frozen — it will not pick up edits on its own.');

  // No git repo → the commit-hook path doesn't apply; point at manual sync.
  if (!isGitRepo(projectPath)) {
    clack.log.info('Run `specship sync` after changing files to refresh the index.');
    return;
  }

  // Already wired up on a previous run — confirm and move on without nagging.
  if (isSyncHookInstalled(projectPath)) {
    clack.log.info('Git sync hooks are already installed — the index refreshes after commit / pull / checkout.');
    return;
  }

  let choice: 'hook' | 'manual';
  if (opts.yes) {
    choice = 'hook';
  } else {
    const sel = await clack.select({
      message: 'How should SpecShip keep its index fresh?',
      options: [
        { value: 'hook' as const, label: 'Sync on git commit / pull / checkout', hint: 'installs git hooks (recommended)' },
        { value: 'manual' as const, label: 'I\'ll run `specship sync` myself', hint: 'fully manual' },
      ],
      initialValue: 'hook' as const,
    });
    if (clack.isCancel(sel)) {
      clack.log.info('Skipped — run `specship sync` after changes to refresh the index.');
      return;
    }
    choice = sel;
  }

  if (choice === 'manual') {
    clack.log.info('Run `specship sync` after changing files to refresh the index.');
    return;
  }

  const result = installGitSyncHook(projectPath);
  if (result.installed.length > 0) {
    clack.log.success(
      `Installed git ${result.installed.join(', ')} hook${result.installed.length > 1 ? 's' : ''} — ` +
      'the index refreshes in the background after each.',
    );
    clack.log.info('Run `specship sync` anytime to refresh immediately.');
  } else {
    clack.log.warn(
      `Could not install git hooks${result.skipped ? ` (${result.skipped})` : ''}. ` +
      'Run `specship sync` after changes instead.',
    );
  }
}

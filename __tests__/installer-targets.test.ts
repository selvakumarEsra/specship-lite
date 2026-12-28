/**
 * Installer tests — Gemini CLI, the only target in SpecShip-lite (REQ-LITE-006).
 *
 * Exercises the Gemini target against the agent-target contract:
 *   - `install` writes the expected files
 *   - re-running `install` is byte-identical (idempotent)
 *   - sibling MCP servers / unrelated config is preserved
 *   - `uninstall` reverses `install`
 *   - `printConfig` returns parseable, non-empty content
 *
 * HOME is redirected to a tmpdir via the env vars `os.homedir()` reads
 * (HOME / USERPROFILE), and CWD via `process.chdir`. No real `~/.gemini/`
 * is ever touched.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fc from 'fast-check';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { allTargets, getTarget } from '../src/installer/targets/registry';
import { resolveInstallTargets, uninstallTargets } from '../src/installer';
import {
  geminiTarget,
  writeGeminiInstructionsEntry,
  removeGeminiInstructionsEntry,
  renderGeminiPolicyToml,
  writeGeminiPolicyEntry,
  removeGeminiPolicyEntry,
  writeGeminiCommandsEntries,
} from '../src/installer/targets/gemini';
import {
  GEMINI_COMMAND_HEADER_MARKER,
  GeminiCommandUnsupported,
  geminiCommandSet,
  renderGeminiCommand,
} from '../src/installer/targets/gemini-commands';
import {
  getGeminiRetrievalBlock,
  getSddRuleBlock,
} from '../src/installer/instructions-template';
import { SERVER_INSTRUCTIONS } from '../src/mcp/server-instructions';
import { describeInstallDefaults } from '../src/installer/install-defaults';
import { decideInstallInit } from '../src/installer/init-offer';

function mkTmpDir(label: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `cg-targets-${label}-`));
}

function setHome(dir: string): { restore: () => void } {
  const prev = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    APPDATA: process.env.APPDATA,
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    SPECSHIP_GEMINI_VERSION: process.env.SPECSHIP_GEMINI_VERSION,
  };
  process.env.HOME = dir;
  // Pin the Gemini version probe to "not found" so these suites don't depend
  // on whether the host has `gemini` on PATH (REQ-AGENTSWITCH-005 gates skills
  // and the subagent on it; that path is covered in gemini-skills-agents.test.ts).
  process.env.SPECSHIP_GEMINI_VERSION = 'none';
  process.env.USERPROFILE = dir;
  process.env.APPDATA = path.join(dir, '.config');
  process.env.XDG_CONFIG_HOME = path.join(dir, '.config');
  return {
    restore() {
      if (prev.HOME === undefined) delete process.env.HOME; else process.env.HOME = prev.HOME;
      if (prev.USERPROFILE === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = prev.USERPROFILE;
      if (prev.APPDATA === undefined) delete process.env.APPDATA; else process.env.APPDATA = prev.APPDATA;
      if (prev.XDG_CONFIG_HOME === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = prev.XDG_CONFIG_HOME;
      if (prev.SPECSHIP_GEMINI_VERSION === undefined) delete process.env.SPECSHIP_GEMINI_VERSION; else process.env.SPECSHIP_GEMINI_VERSION = prev.SPECSHIP_GEMINI_VERSION;
    },
  };
}

// A marker-delimited SpecShip block exactly as a pre-#529 installer
// wrote it. The current installer no longer writes an instructions
// file, but install (self-heal on upgrade) and uninstall still strip a
// block a prior install left, so we plant this to exercise it.
const LEGACY_BLOCK = [
  '<!-- SPECSHIP_START -->',
  '## SpecShip',
  '',
  'Prefer `specship_search` / `specship_callers` over grep.',
  '<!-- SPECSHIP_END -->',
].join('\n');

function listAllFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listAllFiles(full));
    else out.push(full);
  }
  return out;
}

describe('Installer targets — contract', () => {
  let tmpHome: string;
  let tmpCwd: string;
  let origCwd: string;
  let homeRestore: { restore: () => void };

  beforeEach(() => {
    tmpHome = mkTmpDir('home');
    tmpCwd = mkTmpDir('cwd');
    origCwd = process.cwd();
    process.chdir(tmpCwd);
    homeRestore = setHome(tmpHome);
  });

  afterEach(() => {
    homeRestore.restore();
    process.chdir(origCwd);
    fs.rmSync(tmpHome, { recursive: true, force: true });
    fs.rmSync(tmpCwd, { recursive: true, force: true });
  });

  // allTargets() is just [geminiTarget], but the loop is preserved so a
  // future target automatically picks up the contract suite.
  for (const target of allTargets()) {
    describe(target.id, () => {
      const supportedLocations = (['global', 'local'] as const).filter((l) =>
        target.supportsLocation(l),
      );

      for (const location of supportedLocations) {
        describe(`location=${location}`, () => {
          it('install writes files; detect.alreadyConfigured becomes true', () => {
            expect(target.detect(location).alreadyConfigured).toBe(false);

            const result = target.install(location, {});
            expect(result.files.length).toBeGreaterThan(0);
            for (const file of result.files) {
              if (file.action !== 'unchanged') {
                expect(fs.existsSync(file.path)).toBe(true);
              }
            }

            expect(target.detect(location).alreadyConfigured).toBe(true);
          });

          it('re-running install is idempotent (no actions other than unchanged)', () => {
            target.install(location, {});
            const second = target.install(location, {});
            for (const file of second.files) {
              expect(file.action).toBe('unchanged');
            }
          });

          it('install preserves a pre-existing sibling MCP server', () => {
            const paths = target.describePaths(location);
            const jsonPath = paths.find((p) => /\.jsonc?$/.test(p))!;

            fs.mkdirSync(path.dirname(jsonPath), { recursive: true });
            fs.writeFileSync(
              jsonPath,
              JSON.stringify({ mcpServers: { other: { command: 'x' } } }, null, 2) + '\n',
            );

            target.install(location, {});

            const after = JSON.parse(fs.readFileSync(jsonPath, 'utf-8'));
            expect(after.mcpServers.other).toBeDefined();
            expect(after.mcpServers.specship).toBeDefined();
          });

          it('uninstall reverses install (alreadyConfigured returns to false)', () => {
            target.install(location, {});
            expect(target.detect(location).alreadyConfigured).toBe(true);

            target.uninstall(location);
            expect(target.detect(location).alreadyConfigured).toBe(false);
          });

          it('printConfig returns non-empty output without writing anything', () => {
            const before = listAllFiles(tmpHome).concat(listAllFiles(tmpCwd));
            const out = target.printConfig(location);
            expect(out.length).toBeGreaterThan(0);
            const after = listAllFiles(tmpHome).concat(listAllFiles(tmpCwd));
            expect(after.sort()).toEqual(before.sort());
          });
        });
      }
    });
  }
});

describe('Installer targets — registry', () => {
  // `uninstallTargets` below really deletes files under the resolved home, so
  // this block MUST run against a sandbox: without it the suite strips the
  // developer's own ~/.gemini assets (commands, subagent, spec-author skill).
  let tmpHome: string;
  let homeRestore: { restore: () => void };

  beforeEach(() => {
    tmpHome = mkTmpDir('home');
    homeRestore = setHome(tmpHome);
  });

  afterEach(() => {
    homeRestore.restore();
    fs.rmSync(tmpHome, { recursive: true, force: true });
  });

  it('getTarget returns the Gemini target by id; claude is unknown (REQ-LITE-006.A1)', () => {
    expect(getTarget('gemini')?.id).toBe('gemini');
    expect(getTarget('claude')).toBeUndefined();
    expect(getTarget('not-a-real-target')).toBeUndefined();
  });

  it('allTargets() is exactly [gemini] (REQ-LITE-006.A1)', () => {
    expect(allTargets().map((t) => t.id)).toEqual(['gemini']);
  });

  it('resolveInstallTargets: absent/auto/all/gemini → gemini; none → nothing (REQ-LITE-006.A3)', () => {
    for (const value of [undefined, 'gemini', 'auto', 'all', ' gemini , gemini ']) {
      expect(resolveInstallTargets(value).map((t) => t.id)).toEqual(['gemini']);
    }
    expect(resolveInstallTargets('none')).toEqual([]);
  });

  it('resolveInstallTargets rejects claude and unknown ids, naming gemini (REQ-LITE-006.A2)', () => {
    expect(() => resolveInstallTargets('claude')).toThrow(/Unknown --target value "claude"[\s\S]*'gemini'/);
    expect(() => resolveInstallTargets('claude,gemini')).toThrow(/"claude"/);
    expect(() => resolveInstallTargets('cursor')).toThrow(/Unknown --target value "cursor"/);
  });

  it('uninstallTargets reports not-configured when nothing was installed', () => {
    const reports = uninstallTargets([geminiTarget], 'global');
    expect(reports.length).toBe(1);
    expect(reports[0]?.status).toBe('not-configured');
  });
});

/**
 * Gemini CLI target — Phase 0 (GEMINI-TARGET-DOC, REQ-GEMINI-001).
 *
 * `printConfig` stays contracted on its own even now that the target is
 * registered (REQ-GEMINI-002): a Gemini CLI user must be able to print the
 * `mcpServers` snippet and paste it into their settings file by hand, and it
 * must keep touching nothing on disk.
 */
describe('GeminiCliTarget.printConfig', () => {
  let tmpHome: string;
  let tmpCwd: string;
  let origCwd: string;
  let homeRestore: { restore: () => void };

  beforeEach(() => {
    tmpHome = mkTmpDir('gemini-home');
    tmpCwd = mkTmpDir('gemini-cwd');
    origCwd = process.cwd();
    process.chdir(tmpCwd);
    homeRestore = setHome(tmpHome);
  });

  afterEach(() => {
    homeRestore.restore();
    process.chdir(origCwd);
    fs.rmSync(tmpHome, { recursive: true, force: true });
    fs.rmSync(tmpCwd, { recursive: true, force: true });
  });

  /**
   * REQ-GEMINI-001.A1 — printing touches nothing on disk. Asserted against
   * the real (redirected) filesystem rather than fs spies: the node `fs`
   * namespace isn't redefinable under vitest's ESM interop, and a
   * before/after file listing catches a write by ANY route.
   */
  function geminiPrintConfigWritesNothing(): void {
    const snapshot = () => [...listAllFiles(tmpHome), ...listAllFiles(tmpCwd)].sort();
    const before = snapshot();

    expect(geminiTarget.printConfig('global')).toContain('mcpServers');
    expect(geminiTarget.printConfig('local')).toContain('mcpServers');

    expect(snapshot()).toEqual(before);
    expect(fs.existsSync(path.join(tmpHome, '.gemini'))).toBe(false);
    expect(fs.existsSync(path.join(tmpCwd, '.gemini'))).toBe(false);
  }

  /**
   * REQ-GEMINI-001.A2 — the snippet launches `specship serve --mcp`.
   */
  function geminiPrintConfigMatchesClaudeCommand(): void {
    const parse = (out: string) => JSON.parse(out.substring(out.indexOf('{')));
    const gemini = parse(geminiTarget.printConfig('global')).mcpServers.specship;

    expect(gemini.command).toEqual('specship');
    expect(gemini.args).toEqual(['serve', '--mcp']);
    // Gemini's MCPServerConfig `type` is only 'sse' | 'http' — stdio is
    // implied by `command` (verified against @google/gemini-cli 0.56.0).
    expect(gemini.type).toBeUndefined();
  }

  /** REQ-GEMINI-001.A3 — the header names the settings file to paste into. */
  function geminiPrintConfigNamesSettingsPath(): void {
    const global = geminiTarget.printConfig('global');
    const local = geminiTarget.printConfig('local');

    expect(global).toContain(path.join('.gemini', 'settings.json'));
    expect(global).toContain(path.join(os.homedir(), '.gemini', 'settings.json'));
    expect(local).toContain(path.join(process.cwd(), '.gemini', 'settings.json'));
    expect(geminiTarget.describePaths('global')).toEqual([
      path.join(os.homedir(), '.gemini', 'settings.json'),
      path.join(os.homedir(), '.gemini', 'GEMINI.md'),
      path.join(os.homedir(), '.gemini', 'commands'),
    ]);
    expect(geminiTarget.describePaths('local')).toEqual([
      path.join(process.cwd(), '.gemini', 'settings.json'),
      path.join(process.cwd(), 'GEMINI.md'),
      path.join(process.cwd(), '.gemini', 'commands'),
    ]);
  }

  it('touches no files on disk (REQ-GEMINI-001.A1)', geminiPrintConfigWritesNothing);
  it('launches specship serve --mcp (REQ-GEMINI-001.A2)', geminiPrintConfigMatchesClaudeCommand);
  it('names the Gemini settings file for each location (REQ-GEMINI-001.A3)', geminiPrintConfigNamesSettingsPath);

  it('supports both install locations', () => {
    expect(geminiTarget.supportsLocation('global')).toBe(true);
    expect(geminiTarget.supportsLocation('local')).toBe(true);
  });

  it('is registered under its stable id (REQ-GEMINI-002)', () => {
    expect(allTargets().some((t) => t.id === 'gemini')).toBe(true);
    expect(getTarget('gemini')?.id).toBe('gemini');
  });
});

/**
 * Gemini CLI target — Phase 1 specifics (GEMINI-TARGET-DOC, REQ-GEMINI-002/
 * 003/006). The generic install/idempotence/uninstall contract is already
 * covered by the `allTargets()` loop at the top of this file now that the
 * target is registered; what follows is the Gemini-only behaviour.
 */
describe('Gemini target — specifics', () => {
  let tmpHome: string;
  let tmpCwd: string;
  let origCwd: string;
  let homeRestore: { restore: () => void };

  // os.homedir()/process.cwd() rather than tmpHome/tmpCwd: on macOS the tmp
  // dir is reached through the /private symlink, so the target's paths and
  // the raw mkdtemp paths differ as strings while naming the same file.
  const settingsFile = (loc: 'global' | 'local') =>
    path.join(loc === 'global' ? os.homedir() : process.cwd(), '.gemini', 'settings.json');
  const readSettings = (loc: 'global' | 'local') =>
    JSON.parse(fs.readFileSync(settingsFile(loc), 'utf-8'));

  beforeEach(() => {
    tmpHome = mkTmpDir('gemini-home');
    tmpCwd = mkTmpDir('gemini-cwd');
    origCwd = process.cwd();
    process.chdir(tmpCwd);
    homeRestore = setHome(tmpHome);
  });

  afterEach(() => {
    homeRestore.restore();
    process.chdir(origCwd);
    fs.rmSync(tmpHome, { recursive: true, force: true });
    fs.rmSync(tmpCwd, { recursive: true, force: true });
  });

  // Named functions rather than inline arrows so each acceptance criterion has
  // a symbol a spec `verifies:` bullet can point at (a describe/it string is
  // not a linkable symbol).

  /** The entry Gemini accepts: stdio implied by `command`, never `type`. */
  function geminiInstallWritesTypelessStdioEntry(): void {
    geminiTarget.install('global', {});
    const entry = readSettings('global').mcpServers.specship;
    expect(entry.command).toBe('specship');
    expect(entry.args).toEqual(['serve', '--mcp']);
    expect('type' in entry).toBe(false);
  }

  /** REQ-GEMINI-002.A1 — installed follows the config dir, alreadyConfigured the entry. */
  function geminiDetectReportsInstalledAndConfigured(): void {
    expect(geminiTarget.detect('global')).toEqual({
      installed: false,
      alreadyConfigured: false,
      configPath: settingsFile('global'),
    });

    fs.mkdirSync(path.join(tmpHome, '.gemini'), { recursive: true });
    expect(geminiTarget.detect('global').installed).toBe(true);
    expect(geminiTarget.detect('global').alreadyConfigured).toBe(false);

    geminiTarget.install('global', {});
    expect(geminiTarget.detect('global').alreadyConfigured).toBe(true);
  }

  /** REQ-GEMINI-002.A2 / REQ-GEMINI-003.A1 — surgical writes and removals. */
  function geminiPreservesSiblingServersAndKeys(): void {
    const file = settingsFile('local');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const original = {
      theme: 'GitHub',
      mcpServers: { other: { command: 'x', args: ['--y'] } },
    };
    fs.writeFileSync(file, JSON.stringify(original, null, 2) + '\n');

    expect(geminiTarget.install('local', {}).files[0].action).toBe('updated');
    expect(readSettings('local').theme).toBe('GitHub');
    expect(readSettings('local').mcpServers.other).toEqual(original.mcpServers.other);

    expect(geminiTarget.uninstall('local').files[0].action).toBe('removed');
    const after = readSettings('local');
    expect(after.mcpServers.specship).toBeUndefined();
    expect(after.mcpServers.other).toEqual(original.mcpServers.other);
    expect(after.theme).toBe('GitHub');
  }

  /** REQ-GEMINI-002.A2 — uninstalling what was never installed is a no-op. */
  function geminiUninstallOnVirginHomeIsNotFound(): void {
    const result = geminiTarget.uninstall('global');
    // settings.json → not-found; GEMINI.md strips → `kept` (file absent).
    const settingsEntry = result.files.find((f) => f.path === settingsFile('global'));
    expect(settingsEntry?.action).toBe('not-found');
    expect(result.files.every((f) => f.action === 'not-found' || f.action === 'kept')).toBe(true);
    expect(fs.existsSync(settingsFile('global'))).toBe(false);
    expect(fs.existsSync(path.join(tmpHome, '.gemini', 'GEMINI.md'))).toBe(false);
  }

  /** REQ-GEMINI-003.A2 — a prior install's integrations survive an upgrade. */
  function geminiReinstallPreservesIntegrations(): void {
    geminiTarget.install('global', { withJira: true });
    // SPECSHIP_HOST=gemini is the tier-detection host marker (REQ-LOWEND-001).
    expect(readSettings('global').mcpServers.specship.env)
      .toEqual({ SPECSHIP_INTEGRATIONS: 'jira', SPECSHIP_HOST: 'gemini' });

    // A later install that omits --with-jira must not disable it.
    expect(geminiTarget.install('global', {}).files[0].action).toBe('unchanged');
    expect(readSettings('global').mcpServers.specship.env)
      .toEqual({ SPECSHIP_INTEGRATIONS: 'jira', SPECSHIP_HOST: 'gemini' });
  }

  /** REQ-GEMINI-006.A1/A2 — the capability gap is stated, and nothing Claude-shaped is written. */
  function geminiInstallNotesUnsupportedSurfaces(): void {
    const result = geminiTarget.install('local', { sdd: true });

    // Writes the MCP settings entry (with hooks block), the GEMINI.md
    // steering file and the rendered Gemini command TOMLs (REQ-GEMINI-005) —
    // nothing matching Claude's subagent / status line.
    const commandsDir = path.join(process.cwd(), '.gemini', 'commands', 'specship');
    expect(new Set(result.files.map((f) => f.path))).toEqual(
      new Set([
        settingsFile('local'),
        path.join(process.cwd(), 'GEMINI.md'),
        ...['explore', 'spec', 'check', 'learn', 'day', 'start', 'build', 'status'].map((n) => path.join(commandsDir, `${n}.toml`)),
      ]),
    );
    const note = (result.notes ?? []).join('\n');
    // REQ-GEMINI-006.A1: the capability note no longer lists hooks (hooks
    // are installed now, REQ-GEMINI-010) nor slash commands (REQ-GEMINI-005);
    // the still-unsupported surfaces remain called out.
    expect(note).toContain('specship-explorer');
    // SpecShip-lite has no status line at all (REQ-LITE-012.A1).
    expect(note).not.toMatch(/status line/i);
    expect(note).not.toMatch(/no slash commands/i);
    expect(note).not.toMatch(/skipped \/specship/);
    // Every Gemini install carries the folder-trust note (REQ-AGENTSWITCH-018.A4).
    expect(note).toContain('trust this folder');
    // Nothing under .claude/.
    expect(fs.existsSync(path.join(tmpCwd, '.claude'))).toBe(false);
    expect(fs.existsSync(path.join(tmpHome, '.claude'))).toBe(false);
    expect(fs.existsSync(path.join(tmpCwd, 'CLAUDE.md'))).toBe(false);
  }

  /**
   * REQ-AUTHG-007.A1 — nothing Claude-shaped is written for Gemini, and with no
   * skills-capable Gemini CLI found (the probe is pinned to "none" here) no
   * Gemini skill is written either. A supporting version installs them under
   * `.gemini/skills` — REQ-AGENTSWITCH-005.A1, gemini-skills-agents.test.ts.
   */
  function geminiInstallWritesNoSkill(): void {
    geminiTarget.install('local', { sdd: true });
    geminiTarget.install('global', { sdd: true });

    for (const root of [tmpCwd, tmpHome]) {
      expect(fs.existsSync(path.join(root, '.claude', 'skills'))).toBe(false);
      expect(fs.existsSync(path.join(root, '.gemini', 'skills'))).toBe(false);
    }
  }

  /**
   * `src/bin/uninstall.ts` (the npm preuninstall sweep) loops `allTargets()`,
   * so registering Gemini changes what `npm rm -g` cleans up. Asserted
   * explicitly because it's a behaviour change, not just new coverage.
   */
  function geminiEntrySweptByRegistryUninstall(): void {
    geminiTarget.install('global', {});

    const reports = uninstallTargets(allTargets(), 'global');
    const gemini = reports.find((r) => r.id === 'gemini');
    expect(gemini?.status).toBe('removed');
    // Sweeps the MCP settings entry, the GEMINI.md steering file and the
    // rendered command TOMLs (REQ-GEMINI-005).
    expect(new Set(gemini?.removedPaths)).toEqual(
      new Set([
        settingsFile('global'),
        path.join(tmpHome, '.gemini', 'GEMINI.md'),
        ...['explore', 'spec', 'check', 'learn', 'day', 'start', 'build', 'status'].map((n) =>
          path.join(tmpHome, '.gemini', 'commands', 'specship', `${n}.toml`)),
      ]),
    );
    expect(fs.existsSync(path.join(tmpHome, '.gemini', 'commands', 'specship'))).toBe(false);
    expect(geminiTarget.detect('global').alreadyConfigured).toBe(false);
    expect(fs.existsSync(path.join(tmpHome, '.gemini', 'GEMINI.md'))).toBe(false);
  }

  /** REQ-GEMINI-004.A1 — install preserves user content byte-identical outside the markers. */
  function geminiInstallPreservesUserGeminiMdContent(): void {
    const file = path.join(tmpCwd, 'GEMINI.md');
    const userBody = '# My project\n\nTabs, not spaces. Prefer pnpm.\n';
    fs.writeFileSync(file, userBody);

    geminiTarget.install('local', {});

    const after = fs.readFileSync(file, 'utf-8');
    expect(after.startsWith(userBody.trimEnd() + '\n')).toBe(true);
    expect(after).toContain('SPECSHIP_GEMINI_RETRIEVAL_START');
    expect(after).toContain('SPECSHIP_SDD_START');

    // Second install leaves everything byte-identical.
    const before = fs.readFileSync(file, 'utf-8');
    geminiTarget.install('local', {});
    expect(fs.readFileSync(file, 'utf-8')).toBe(before);
  }

  /** REQ-GEMINI-004.A2 — uninstall strips the block; deletes the file iff empty. */
  function geminiUninstallStripsOnlyOurBlock(): void {
    const file = path.join(tmpCwd, 'GEMINI.md');
    const userBody = '# My project\n\nTabs, not spaces.\n';
    fs.writeFileSync(file, userBody);

    geminiTarget.install('local', {});
    expect(fs.readFileSync(file, 'utf-8')).toContain('SPECSHIP_GEMINI_RETRIEVAL_START');

    geminiTarget.uninstall('local');
    const after = fs.readFileSync(file, 'utf-8');
    expect(after).not.toContain('SPECSHIP_');
    expect(after).toContain('Tabs, not spaces.');

    // SpecShip-created GEMINI.md (no user content) is deleted on uninstall.
    const virgin = path.join(tmpHome, '.gemini', 'GEMINI.md');
    geminiTarget.install('global', {});
    expect(fs.existsSync(virgin)).toBe(true);
    geminiTarget.uninstall('global');
    expect(fs.existsSync(virgin)).toBe(false);
  }

  /** REQ-GEMINI-004.A3 — the retrieval block names specship_* first and shares no paragraph with server-instructions. */
  function geminiRetrievalBlockLeadsWithSpecshipAndDoesNotDuplicatePlaybook(): void {
    const block = getGeminiRetrievalBlock();
    const idxSpecship = block.indexOf('specship_');
    expect(idxSpecship).toBeGreaterThan(-1);
    for (const other of ['grep_search', 'glob', 'read_file', 'run_shell_command']) {
      const idx = block.indexOf(other);
      // Each named Gemini surface either doesn't appear or appears after specship_*.
      if (idx !== -1) expect(idx).toBeGreaterThan(idxSpecship);
    }

    // No shared paragraph with the MCP server instructions (the single source
    // of truth that Gemini CLI forwards to the model).
    const paragraphs = (text: string) =>
      text.split(/\n\s*\n/).map((p) => p.trim()).filter((p) => p.length >= 40);
    const blockPara = new Set(paragraphs(block.replace(/<!--.*?-->/g, '')));
    const serverPara = paragraphs(SERVER_INSTRUCTIONS);
    for (const p of serverPara) {
      expect(blockPara.has(p)).toBe(false);
    }
  }

  /** REQ-GEMINI-004.A4 — the SDD rule block is written verbatim; absent on --no-sdd. */
  function geminiSddBlockIsByteIdenticalToClaudeAndOptOutStrips(): void {
    geminiTarget.install('local', {});
    const file = path.join(tmpCwd, 'GEMINI.md');
    const body = fs.readFileSync(file, 'utf-8');
    // The byte-exact SDD block appears inside GEMINI.md.
    expect(body.includes(getSddRuleBlock())).toBe(true);

    // --no-sdd on a subsequent install strips the SDD block, leaves retrieval.
    geminiTarget.install('local', { sdd: false });
    const after = fs.readFileSync(file, 'utf-8');
    expect(after).not.toContain('SPECSHIP_SDD_START');
    expect(after).toContain('SPECSHIP_GEMINI_RETRIEVAL_START');
  }

  /** REQ-GEMINI-004.A5 — identical re-install is unchanged; older block replaced in place. */
  function geminiReinstallIsUnchangedAndReplacesOldBlockInPlace(): void {
    geminiTarget.install('local', {});
    const second = geminiTarget.install('local', {});
    const geminiMdEntries = second.files.filter((f) => f.path.endsWith('GEMINI.md'));
    expect(geminiMdEntries.length).toBeGreaterThan(0);
    expect(geminiMdEntries.every((f) => f.action === 'unchanged')).toBe(true);

    // Simulate a prior-version block by overwriting between the markers.
    const file = path.join(tmpCwd, 'GEMINI.md');
    const body = fs.readFileSync(file, 'utf-8');
    const altered = body.replace(
      /<!-- SPECSHIP_GEMINI_RETRIEVAL_START -->[\s\S]*?<!-- SPECSHIP_GEMINI_RETRIEVAL_END -->/,
      '<!-- SPECSHIP_GEMINI_RETRIEVAL_START -->\nOLD VARIANT\n<!-- SPECSHIP_GEMINI_RETRIEVAL_END -->',
    );
    fs.writeFileSync(file, altered);

    geminiTarget.install('local', {});
    const final = fs.readFileSync(file, 'utf-8');
    expect(final).not.toContain('OLD VARIANT');
    // The block appears exactly once (not duplicated).
    const occurrences = final.match(/SPECSHIP_GEMINI_RETRIEVAL_START/g) ?? [];
    expect(occurrences).toHaveLength(1);
  }

  /** REQ-GEMINI-004 — global location writes `~/.gemini/GEMINI.md`, local writes `<cwd>/GEMINI.md`. */
  function geminiRetrievalBlockHonoursGlobalVsLocalPath(): void {
    writeGeminiInstructionsEntry('global');
    expect(fs.existsSync(path.join(tmpHome, '.gemini', 'GEMINI.md'))).toBe(true);
    expect(fs.existsSync(path.join(tmpCwd, 'GEMINI.md'))).toBe(false);

    writeGeminiInstructionsEntry('local');
    expect(fs.existsSync(path.join(tmpCwd, 'GEMINI.md'))).toBe(true);

    removeGeminiInstructionsEntry('global');
    removeGeminiInstructionsEntry('local');
    expect(fs.existsSync(path.join(tmpHome, '.gemini', 'GEMINI.md'))).toBe(false);
    expect(fs.existsSync(path.join(tmpCwd, 'GEMINI.md'))).toBe(false);
  }

  // ---- REQ-GEMINI-010: prompt / session / tool hooks on Gemini's settings surface ----

  /** REQ-GEMINI-010.A1 — install writes the expected hook events and re-install is unchanged. */
  function geminiInstallWritesHookEntries(): void {
    geminiTarget.install('global', {});
    const hooks = readSettings('global').hooks;
    expect(hooks).toBeDefined();

    const commandsFor = (event: string): string[] => {
      const groups = hooks[event] ?? [];
      return (groups as any[]).flatMap((g) =>
        (g.hooks ?? []).map((h: any) => h.command),
      );
    };
    expect(commandsFor('BeforeAgent')).toEqual(
      expect.arrayContaining(['specship steer-nudge', 'specship spec-nudge']),
    );
    expect(commandsFor('SessionStart')).toEqual(
      expect.arrayContaining([
        'specship cheatsheet',
        'specship sync --quiet --drift-summary',
      ]),
    );
    // The guard's after-write record (GUARD-DOC REQ-GUARD-013) shares the write matcher group.
    expect(commandsFor('AfterTool')).toEqual(['specship sync --quiet', 'specship guard record']);
    // AfterTool matcher is scoped to the write-surface tools, not every tool.
    const afterTool = hooks.AfterTool[0];
    expect(afterTool.matcher).toBe('write_file|replace');
    // REQ-GEMINI-011: BeforeTool search-intercept wired on grep_search, glob,
    // and run_shell_command — each as its own matcher group.
    // The governance tier's guard (GUARD-DOC REQ-GUARD-013) adds one more group,
    // checked in guard-install.test.ts.
    expect(commandsFor('BeforeTool').filter((c) => c !== 'specship guard tool')).toEqual([
      'specship search-intercept',
      'specship search-intercept',
      'specship search-intercept',
    ]);
    const beforeToolMatchers = (hooks.BeforeTool as any[])
      .filter((g) => g.hooks.some((h: any) => h.command === 'specship search-intercept'))
      .map((g) => g.matcher);
    expect(new Set(beforeToolMatchers)).toEqual(
      new Set(['grep_search', 'glob', 'run_shell_command']),
    );
    // Every entry is a command-type hook.
    for (const event of ['BeforeAgent', 'SessionStart', 'AfterTool', 'BeforeTool']) {
      for (const group of hooks[event]) {
        for (const h of group.hooks) expect(h.type).toBe('command');
      }
    }
  }

  /** REQ-GEMINI-010.A1 — a re-run with nothing changed reports settings `unchanged`. */
  function geminiHookInstallIsIdempotent(): void {
    geminiTarget.install('global', {});
    const second = geminiTarget.install('global', {});
    expect(second.files.every((f) => f.action === 'unchanged')).toBe(true);
  }

  /**
   * REQ-GEMINI-010.A2 — the retrieval nudge, driven directly from the shared
   * emitter + `buildSteeringNudge` the CLI command uses, yields a Gemini-shaped
   * payload with the event name echoed back. Spawns no subprocess — dist/ is
   * absent in the worktree and would false-fail the test either way.
   */
  async function geminiBeforeAgentNudgeEmitsAdditionalContext(): Promise<void> {
    // Indexed project (the silence gate).
    fs.mkdirSync(path.join(tmpCwd, '.specship'), { recursive: true });
    const { buildSteeringNudge } = await import('../src/activation/steering');
    const { buildHookAdditionalContext, parseHookPayload, deriveHostTraits } = await import('../src/activation/hook-output');

    const payload = parseHookPayload(
      JSON.stringify({ hook_event_name: 'BeforeAgent', cwd: tmpCwd, prompt: 'how does X reach Y' }),
    );
    const nudge = buildSteeringNudge(payload.cwd ?? tmpCwd, deriveHostTraits(payload), { ...process.env });
    expect(nudge).toBeTruthy();
    const line = buildHookAdditionalContext(nudge as string, payload.hookEventName, 'UserPromptSubmit');
    const out = JSON.parse(line);
    expect(out.hookSpecificOutput.hookEventName).toBe('BeforeAgent');
    expect(out.hookSpecificOutput.additionalContext).toContain('specship_explore');

    // Opt-out: SPECSHIP_NO_STEERING=1 silences the nudge.
    expect(buildSteeringNudge(tmpCwd, deriveHostTraits(payload), { SPECSHIP_NO_STEERING: '1' })).toBeNull();
    // Unindexed cwd: silent.
    expect(buildSteeringNudge(tmpHome, deriveHostTraits(payload), {})).toBeNull();
  }

  /** REQ-GEMINI-010.A3 — SessionStart cheat-sheet emits `systemMessage` only. */
  async function geminiSessionStartCheatsheetEmitsSystemMessage(): Promise<void> {
    const { buildCheatsheetPayload } = await import('../src/activation/cheatsheet');
    const payload = buildCheatsheetPayload({});
    expect(payload).not.toBeNull();
    expect((payload as any).systemMessage).toContain('SpecShip');
    expect((payload as any).additionalContext).toBeUndefined();
    expect(buildCheatsheetPayload({ SPECSHIP_NO_CHEATSHEET: '1' })).toBeNull();
  }

  /** REQ-GEMINI-010.A4 — uninstall strips our hook entries; user-written hooks survive. */
  function geminiUninstallPreservesUserHooks(): void {
    const file = settingsFile('local');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify(
        {
          hooks: {
            BeforeAgent: [
              { matcher: '', hooks: [{ type: 'command', command: 'my-own-hook.sh' }] },
            ],
          },
        },
        null,
        2,
      ) + '\n',
    );

    geminiTarget.install('local', {});
    // Our commands are in alongside the user's — no clobber.
    const afterInstall = readSettings('local').hooks.BeforeAgent[0].hooks.map((h: any) => h.command);
    expect(afterInstall).toContain('my-own-hook.sh');
    expect(afterInstall).toContain('specship steer-nudge');

    geminiTarget.uninstall('local');
    const afterUninstall = readSettings('local');
    const commands = (afterUninstall.hooks?.BeforeAgent ?? []).flatMap(
      (g: any) => g.hooks.map((h: any) => h.command),
    );
    expect(commands).toEqual(['my-own-hook.sh']);
    // The specship commands are gone from every event.
    const all = JSON.stringify(afterUninstall.hooks ?? {});
    for (const forbidden of [
      'specship steer-nudge',
      'specship spec-nudge',
      'specship cheatsheet',
      'specship search-intercept',
    ]) {
      expect(all).not.toContain(forbidden);
    }
  }

  /** REQ-GEMINI-010 — `--no-sdd` writes no `spec-nudge`; a prior governance install self-heals. */
  function geminiNoSddOmitsSpecNudge(): void {
    // First install with governance writes spec-nudge.
    geminiTarget.install('local', { sdd: true });
    const governanceCommands = readSettings('local').hooks.BeforeAgent.flatMap(
      (g: any) => g.hooks.map((h: any) => h.command),
    );
    expect(governanceCommands).toContain('specship spec-nudge');

    // Re-run with --no-sdd strips the spec-nudge entry (self-heal).
    geminiTarget.install('local', { sdd: false });
    const afterNoSdd = readSettings('local').hooks.BeforeAgent.flatMap(
      (g: any) => g.hooks.map((h: any) => h.command),
    );
    expect(afterNoSdd).not.toContain('specship spec-nudge');
    expect(afterNoSdd).toContain('specship steer-nudge');
  }

  it('writes a stdio entry with no `type` key (Gemini allows only sse|http)', geminiInstallWritesTypelessStdioEntry);
  it('install writes BeforeAgent / SessionStart / AfterTool hook entries (REQ-GEMINI-010.A1)', geminiInstallWritesHookEntries);
  it('re-running install reports every file unchanged, hooks included (REQ-GEMINI-010.A1)', geminiHookInstallIsIdempotent);
  it('BeforeAgent nudge echoes hookEventName and names specship_explore (REQ-GEMINI-010.A2)', geminiBeforeAgentNudgeEmitsAdditionalContext);
  it('SessionStart cheat-sheet emits systemMessage, never additionalContext (REQ-GEMINI-010.A3)', geminiSessionStartCheatsheetEmitsSystemMessage);
  it('uninstall preserves user-written sibling hooks byte-identical (REQ-GEMINI-010.A4)', geminiUninstallPreservesUserHooks);
  it('--no-sdd omits spec-nudge and self-heals an earlier governance install (REQ-GEMINI-010)', geminiNoSddOmitsSpecNudge);
  it('detect reports installed once the .gemini dir exists (REQ-GEMINI-002.A1)', geminiDetectReportsInstalledAndConfigured);
  it('preserves sibling servers and unrelated keys across install + uninstall (REQ-GEMINI-002.A2 / 003.A1)', geminiPreservesSiblingServersAndKeys);
  it('uninstall on a virgin home returns not-found without throwing (REQ-GEMINI-002.A2)', geminiUninstallOnVirginHomeIsNotFound);
  it('re-install preserves an integration a previous install enabled (REQ-GEMINI-003.A2)', geminiReinstallPreservesIntegrations);
  it('names every unsupported surface in one note and writes nothing else (REQ-GEMINI-006.A1, REQ-GEMINI-006.A2)', geminiInstallNotesUnsupportedSurfaces);
  it('never installs the spec-author skill without a skills-capable Gemini CLI (REQ-AUTHG-007.A1)', geminiInstallWritesNoSkill);
  it('npm-uninstall sweeps the Gemini entry too (REQ-GEMINI-008)', geminiEntrySweptByRegistryUninstall);
  it('install preserves user content outside the markers (REQ-GEMINI-004.A1)', geminiInstallPreservesUserGeminiMdContent);
  it('uninstall strips only our block, deletes an empty file (REQ-GEMINI-004.A2)', geminiUninstallStripsOnlyOurBlock);
  it('retrieval block names specship_* first and shares no paragraph with server-instructions (REQ-GEMINI-004.A3)', geminiRetrievalBlockLeadsWithSpecshipAndDoesNotDuplicatePlaybook);
  it('SDD portion is byte-identical to Claude; --no-sdd strips it (REQ-GEMINI-004.A4)', geminiSddBlockIsByteIdenticalToClaudeAndOptOutStrips);
  it('re-install reports unchanged; an older block is replaced in place (REQ-GEMINI-004.A5)', geminiReinstallIsUnchangedAndReplacesOldBlockInPlace);
  it('global vs local write ~/.gemini/GEMINI.md and <cwd>/GEMINI.md respectively (REQ-GEMINI-004)', geminiRetrievalBlockHonoursGlobalVsLocalPath);

  // ---- REQ-GEMINI-005: slash commands rendered from the pack sources ----

  const repoCommandsDir = path.resolve(__dirname, '..', 'commands');
  const geminiCmdDir = (loc: 'global' | 'local') =>
    path.join(loc === 'global' ? os.homedir() : process.cwd(), '.gemini', 'commands');
  const SHIPPED = ['explore', 'spec', 'check', 'learn', 'day', 'start', 'build', 'status'];
  /** The prompt body of a rendered TOML (multi-line literal form). */
  const promptOf = (toml: string): string => {
    const m = /prompt = '''\n([\s\S]*)'''\n$/.exec(toml);
    if (!m) throw new Error('rendered prompt is not a multi-line literal');
    return m[1]!;
  };

  /**
   * REQ-GEMINI-005.A1 — the TOMLs derive from the pack's source files: the
   * set is exactly the pack's command set, each TOML is the render of its
   * source, and editing a source command changes the rendered output.
   */
  function geminiCommandsDeriveFromClaudeSource(): void {
    const result = geminiTarget.install('local', {});

    const geminiNames = fs.readdirSync(path.join(geminiCmdDir('local'), 'specship'))
      .map((f) => f.replace(/\.toml$/, '')).sort();
    expect(geminiNames).toEqual([...SHIPPED].sort());
    // No Claude-side copy is written (REQ-LITE-006).
    expect(fs.existsSync(path.join(process.cwd(), '.claude'))).toBe(false);
    expect(result.notes?.join('\n')).not.toMatch(/skipped \//);

    for (const name of SHIPPED) {
      const source = fs.readFileSync(path.join(repoCommandsDir, 'specship', `${name}.md`), 'utf-8');
      // Gemini side: the render of that same source.
      expect(fs.readFileSync(path.join(geminiCmdDir('local'), 'specship', `${name}.toml`), 'utf-8'))
        .toBe(renderGeminiCommand(source, `specship/${name}.md`));
    }

    // Edit a temp copy of the source dir: the rendered output follows.
    const srcCopy = mkTmpDir('gemini-cmd-src');
    try {
      fs.cpSync(repoCommandsDir, srcCopy, { recursive: true });
      const before = geminiCommandSet(srcCopy, ['specship/explore.md'])[0]!.toml!;
      const file = path.join(srcCopy, 'specship', 'explore.md');
      fs.writeFileSync(
        file,
        fs.readFileSync(file, 'utf-8')
          .replace(/^description: .*$/m, 'description: Edited door')
          + '\nEDITED-MARKER: call `mcp__specship__specship_node` on $ARGUMENTS.\n',
      );
      const after = geminiCommandSet(srcCopy, ['specship/explore.md'])[0]!.toml!;
      expect(after).not.toBe(before);
      expect(after).toContain('description = "Edited door"');
      expect(promptOf(after)).toContain('EDITED-MARKER: call `specship_node` on {{args}}.');

      // And the installer writes the edited render (updated in place).
      const written = writeGeminiCommandsEntries('local', true, srcCopy);
      expect(written.files.find((f) => f.path.endsWith(path.join('specship', 'explore.toml')))?.action)
        .toBe('updated');
      expect(fs.readFileSync(path.join(geminiCmdDir('local'), 'specship', 'explore.toml'), 'utf-8')).toBe(after);
    } finally {
      fs.rmSync(srcCopy, { recursive: true, force: true });
    }
  }

  /**
   * REQ-GEMINI-005.A2 — uninstall removes exactly the shipped TOMLs; user
   * commands beside them (in `specship/` or the commands root) and a
   * user-authored file at one of our paths survive byte-identical.
   */
  function geminiUninstallKeepsUserCommands(): void {
    const dir = geminiCmdDir('global');
    const userRoot = path.join(dir, 'mine.toml');
    const userSibling = path.join(dir, 'specship', 'custom.toml');
    const userAtOurPath = path.join(dir, 'specship', 'learn.toml');
    fs.mkdirSync(path.join(dir, 'specship'), { recursive: true });
    fs.writeFileSync(userRoot, 'prompt = "mine"\n');
    fs.writeFileSync(userSibling, 'description = "custom"\nprompt = "custom {{args}}"\n');
    fs.writeFileSync(userAtOurPath, 'prompt = "my own learn"\n');

    const installed = geminiTarget.install('global', {});
    // Never overwrites a user-authored file at one of our paths.
    expect(installed.files.find((f) => f.path === userAtOurPath)?.action).toBe('kept');
    expect(fs.readFileSync(userAtOurPath, 'utf-8')).toBe('prompt = "my own learn"\n');

    const result = geminiTarget.uninstall('global');
    for (const name of SHIPPED.filter((n) => n !== 'learn')) {
      const p = path.join(dir, 'specship', `${name}.toml`);
      expect(fs.existsSync(p)).toBe(false);
      expect(result.files.find((f) => f.path === p)?.action).toBe('removed');
    }
    expect(fs.readFileSync(userRoot, 'utf-8')).toBe('prompt = "mine"\n');
    expect(fs.readFileSync(userSibling, 'utf-8')).toBe('description = "custom"\nprompt = "custom {{args}}"\n');
    expect(fs.readFileSync(userAtOurPath, 'utf-8')).toBe('prompt = "my own learn"\n');

    // With nothing user-authored inside, the specship/ subdir is dropped.
    geminiTarget.install('local', {});
    geminiTarget.uninstall('local');
    expect(fs.existsSync(path.join(geminiCmdDir('local'), 'specship'))).toBe(false);
  }

  /** Byte-identical re-install reports `unchanged`; `--no-sdd` ships only the reads door. */
  function geminiCommandInstallIsIdempotent(): void {
    geminiTarget.install('global', {});
    const second = geminiTarget.install('global', {});
    const cmdEntries = second.files.filter((f) => f.path.startsWith(geminiCmdDir('global')));
    expect(cmdEntries).toHaveLength(SHIPPED.length);
    expect(cmdEntries.every((f) => f.action === 'unchanged')).toBe(true);

    geminiTarget.install('local', { sdd: false });
    expect(fs.readdirSync(path.join(geminiCmdDir('local'), 'specship'))).toEqual(['explore.toml']);
  }

  /** `$ARGUMENTS` → `{{args}}`, `mcp__specship__x` → `x`, Claude tool names → Gemini's; TOML escaping holds. */
  function geminiCommandRendersArgsAndBareToolNames(): void {
    const explore = fs.readFileSync(path.join(repoCommandsDir, 'specship', 'explore.md'), 'utf-8');
    const toml = renderGeminiCommand(explore, 'specship/explore.md');
    expect(toml.startsWith(GEMINI_COMMAND_HEADER_MARKER)).toBe(true);
    const prompt = promptOf(toml);
    expect(prompt).toContain('{{args}}');
    expect(prompt).toContain('`specship_explore`');
    expect(prompt).not.toMatch(/\$ARGUMENTS|mcp__|allowed-tools|^---/m);
    // The description escapes its double quotes as a TOML basic string.
    expect(toml).toMatch(/^description = "Reads door — .*ask \\"what breaks if I change X\\"\."$/m);

    const spec = promptOf(renderGeminiCommand(
      fs.readFileSync(path.join(repoCommandsDir, 'specship', 'spec.md'), 'utf-8'),
    ));
    expect(spec).toContain('`write_file`');
    expect(spec).not.toMatch(/\.claude\/skills|`designer-loop` skill|claude mcp add/);

    // A body containing ''' falls back to an escaped basic multi-line string.
    const tricky = renderGeminiCommand('---\ndescription: d\n---\nuse \'\'\' and """ and \\ here\n');
    expect(tricky).toContain('prompt = """\nuse \'\'\' and \\"\\"\\" and \\\\ here\n"""');
  }

  /** Claude-only machinery the rewrites can't map is excluded with a note — never shipped broken. */
  function geminiCommandExcludesClaudeOnlyMachinery(): void {
    expect(() => renderGeminiCommand('---\ndescription: d\n---\nDispatch the `specship-explorer` subagent.\n'))
      .toThrow(GeminiCommandUnsupported);
    expect(() => renderGeminiCommand('---\ndescription: d\n---\nRun !{git status} first.\n'))
      .toThrow(GeminiCommandUnsupported);

    const srcCopy = mkTmpDir('gemini-cmd-excl');
    try {
      fs.cpSync(repoCommandsDir, srcCopy, { recursive: true });
      geminiTarget.install('local', {});
      const specToml = path.join(geminiCmdDir('local'), 'specship', 'spec.toml');
      expect(fs.existsSync(specToml)).toBe(true);

      fs.appendFileSync(path.join(srcCopy, 'specship', 'spec.md'), '\nDispatch the `specship-explorer` subagent.\n');
      const { files, notes } = writeGeminiCommandsEntries('local', true, srcCopy);
      expect(notes.join('\n')).toMatch(/skipped \/specship:spec — depends on the specship-explorer subagent/);
      // The stale copy an earlier install wrote is removed, not left broken.
      expect(files.find((f) => f.path === specToml)?.action).toBe('removed');
      expect(fs.existsSync(specToml)).toBe(false);
    } finally {
      fs.rmSync(srcCopy, { recursive: true, force: true });
    }
  }

  it('Gemini command set renders from the pack sources; edits flow through (REQ-GEMINI-005.A1)', geminiCommandsDeriveFromClaudeSource);
  it('uninstall removes only shipped command TOMLs; user commands survive (REQ-GEMINI-005.A2)', geminiUninstallKeepsUserCommands);
  it('command install is idempotent and --no-sdd ships only the reads door (REQ-GEMINI-005)', geminiCommandInstallIsIdempotent);
  it('rewrites $ARGUMENTS to {{args}} and mcp__specship__ names to bare names (REQ-GEMINI-005)', geminiCommandRendersArgsAndBareToolNames);
  it('excludes a command with Claude-only machinery and says so (REQ-GEMINI-005)', geminiCommandExcludesClaudeOnlyMachinery);

  // ---- REQ-GEMINI-009: opt-in read-only auto-approval policy TOML ----

  const policyPath = () =>
    path.join(os.homedir(), '.gemini', 'policies', 'specship.toml');

  /** REQ-GEMINI-009.A1 — the written TOML lists exactly the read-only tool set. */
  function geminiTrustWritesReadOnlyPolicyToml(): void {
    const result = geminiTarget.install('global', { trust: true });
    const policyEntry = result.files.find((f) => f.path === policyPath());
    expect(policyEntry?.action).toBe('created');
    expect(fs.existsSync(policyPath())).toBe(true);

    const body = fs.readFileSync(policyPath(), 'utf-8');
    // Gemini's loader reads `[[rule]]` tables (0.28.0 PolicyFileSchema.rule);
    // `[[rules]]` would parse but be ignored, leaving the policy inert.
    expect(body).toMatch(/^\[\[rule\]\]$/m);
    expect(body).not.toContain('[[rules]]');
    expect(body).toContain('mcpName = "specship"');
    expect(body).toContain('decision = "allow"');
    // integer priority in 0–999.
    const priorityMatch = body.match(/^priority = (\d+)\s*$/m);
    expect(priorityMatch).not.toBeNull();
    const priority = Number(priorityMatch![1]);
    expect(Number.isInteger(priority)).toBe(true);
    expect(priority).toBeGreaterThanOrEqual(0);
    expect(priority).toBeLessThanOrEqual(999);

    const expected = [
      'specship_explore',
      'specship_search',
      'specship_node',
      'specship_callers',
      'specship_callees',
      'specship_impact',
      'specship_files',
      'specship_status',
      'specship_health',
      'specship_spec',
      'specship_drifted',
    ];
    for (const tool of expected) {
      // Bare server tool name, never prefixed (Gemini composes `specship__<tool>`
      // from mcpName itself — a prefixed name would match nothing).
      expect(body).toContain(`"${tool}"`);
      expect(body).not.toContain(`"specship__${tool}"`);
    }
    // No write-capable or external-service tool is allowed by this policy.
    for (const forbidden of [
      'specship_link_assert',
      'specship_link_verify',
      'specship_jira_',
      'designer_',
    ]) {
      expect(body).not.toContain(forbidden);
    }
  }

  /** REQ-GEMINI-009.A2 — the settings entry never carries `trust`. */
  function geminiTrustNeverSetsTrustOnServerEntry(): void {
    geminiTarget.install('global', { trust: true });
    const entry = readSettings('global').mcpServers.specship;
    expect('trust' in entry).toBe(false);
    // And a plain install (no --trust) is likewise clean.
    geminiTarget.uninstall('global');
    geminiTarget.install('global', {});
    const entry2 = readSettings('global').mcpServers.specship;
    expect('trust' in entry2).toBe(false);
  }

  /** REQ-GEMINI-009.A3 — a later install without --trust preserves the TOML. */
  function geminiReinstallWithoutTrustPreservesPolicyFile(): void {
    geminiTarget.install('global', { trust: true });
    const before = fs.readFileSync(policyPath(), 'utf-8');

    geminiTarget.install('global', {});
    expect(fs.existsSync(policyPath())).toBe(true);
    expect(fs.readFileSync(policyPath(), 'utf-8')).toBe(before);
  }

  /** REQ-GEMINI-009.A3 — install without --trust writes no policy file. */
  function geminiPlainInstallWritesNoPolicyFile(): void {
    geminiTarget.install('global', {});
    expect(fs.existsSync(policyPath())).toBe(false);
    // Admin dir is never written.
    expect(fs.existsSync('/etc/gemini-cli')).toBe(false);
  }

  /** REQ-GEMINI-009.A4 — uninstall removes only our TOML; siblings survive. */
  function geminiUninstallRemovesOnlyOurPolicyToml(): void {
    geminiTarget.install('global', { trust: true });
    const sibling = path.join(path.dirname(policyPath()), 'other.toml');
    fs.writeFileSync(sibling, '# user authored\n');

    const result = geminiTarget.uninstall('global');
    const policyEntry = result.files.find((f) => f.path === policyPath());
    expect(policyEntry?.action).toBe('removed');
    expect(fs.existsSync(policyPath())).toBe(false);
    expect(fs.existsSync(sibling)).toBe(true);
    expect(fs.readFileSync(sibling, 'utf-8')).toBe('# user authored\n');
    // Admin dir never touched.
    expect(fs.existsSync('/etc/gemini-cli')).toBe(false);
  }

  /**
   * REQ-GEMINI-009 — uninstall never deletes a user-authored specship.toml
   * (file of the same name without our header marker is left byte-identical).
   */
  /** REQ-GEMINI-009.A3 — --no-trust removes our policy file and keeps a user-authored one. */
  function geminiNoTrustRemovesOnlyOurPolicyFile(): void {
    geminiTarget.install('global', { trust: true });
    expect(fs.existsSync(policyPath())).toBe(true);
    const r = geminiTarget.install('global', { trust: false });
    expect(fs.existsSync(policyPath())).toBe(false);
    expect(r.files.find((f) => f.path === policyPath())?.action).toBe('removed');

    const userBody = '# my own policy\n[[rule]]\nmcpName = "other"\n';
    fs.writeFileSync(policyPath(), userBody);
    geminiTarget.install('global', { trust: false });
    expect(fs.readFileSync(policyPath(), 'utf-8')).toBe(userBody);
  }

  function geminiUninstallPreservesUserAuthoredSpecshipToml(): void {
    const file = policyPath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const userBody = '# my own policy\n[[rule]]\nmcpName = "other"\n';
    fs.writeFileSync(file, userBody);

    geminiTarget.uninstall('global');
    expect(fs.existsSync(file)).toBe(true);
    expect(fs.readFileSync(file, 'utf-8')).toBe(userBody);
  }

  /**
   * REQ-GEMINI-009 — `--trust` never overwrites a user-authored specship.toml:
   * only a file carrying our header marker is ours to rewrite.
   */
  function geminiTrustNeverOverwritesUserAuthoredSpecshipToml(): void {
    const file = policyPath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const userBody = '# my own policy\n[[rule]]\nmcpName = "other"\ndecision = "deny"\npriority = 5\n';
    fs.writeFileSync(file, userBody);

    const result = geminiTarget.install('global', { trust: true });
    expect(result.files.find((f) => f.path === file)?.action).toBe('kept');
    expect(fs.readFileSync(file, 'utf-8')).toBe(userBody);
  }

  /** REQ-GEMINI-009.A6 — byte-identical re-run with --trust reports unchanged. */
  function geminiTrustReinstallIsUnchanged(): void {
    geminiTarget.install('global', { trust: true });
    const result = geminiTarget.install('global', { trust: true });
    const policyEntry = result.files.find((f) => f.path === policyPath());
    expect(policyEntry?.action).toBe('unchanged');
  }

  /**
   * REQ-GEMINI-009.A5 — policy file plainly states that an admin policy wins
   * and that shell-command confirmations are unaffected.
   */
  function geminiPolicyTomlDocumentsAdminOverrideAndShellCaveat(): void {
    const body = renderGeminiPolicyToml();
    expect(body.toLowerCase()).toContain('administrator');
    expect(body).toContain('run_shell_command');
  }

  /** Lower-level writer/remover sanity: standalone helpers behave the same. */
  function geminiPolicyHelpersAreStandalone(): void {
    expect(writeGeminiPolicyEntry().action).toBe('created');
    expect(writeGeminiPolicyEntry().action).toBe('unchanged');
    expect(removeGeminiPolicyEntry().action).toBe('removed');
    expect(removeGeminiPolicyEntry().action).toBe('not-found');
  }

  it('--trust writes exactly the read-only tool set as bare server names (REQ-GEMINI-009.A1)', geminiTrustWritesReadOnlyPolicyToml);
  it('settings entry never carries `trust`, with or without --trust (REQ-GEMINI-009.A2)', geminiTrustNeverSetsTrustOnServerEntry);
  it('install without --trust preserves a TOML a previous --trust install wrote (REQ-GEMINI-009.A3)', geminiReinstallWithoutTrustPreservesPolicyFile);
  it('an installer call with no trust choice writes no policy file (REQ-GEMINI-009.A3)', geminiPlainInstallWritesNoPolicyFile);
  it('--no-trust removes our policy file and keeps a user-authored one (REQ-GEMINI-009.A3)', geminiNoTrustRemovesOnlyOurPolicyFile);
  it('uninstall removes only specship.toml; sibling policies survive (REQ-GEMINI-009.A4)', geminiUninstallRemovesOnlyOurPolicyToml);
  it('uninstall preserves a user-authored specship.toml without our marker (REQ-GEMINI-009)', geminiUninstallPreservesUserAuthoredSpecshipToml);
  it('byte-identical --trust re-run reports unchanged (REQ-GEMINI-009)', geminiTrustReinstallIsUnchanged);
  it('--trust never overwrites a user-authored specship.toml (REQ-GEMINI-009)', geminiTrustNeverOverwritesUserAuthoredSpecshipToml);
  it('policy TOML states admin override + run_shell_command caveat (REQ-GEMINI-009.A5)', geminiPolicyTomlDocumentsAdminOverrideAndShellCaveat);
  it('writeGeminiPolicyEntry / removeGeminiPolicyEntry round-trip cleanly (REQ-GEMINI-009)', geminiPolicyHelpersAreStandalone);
});

/**
 * Status-line opt-in (SHIP-STATUSLINE-DOC, REQ-STATUSLINE-006/007). The segment
 * is wired only when the caller opts in, and NEVER clobbers a status line the
 * user already configured.
 */
describe('REQ-SLIM-003 — interactive install asks at most one question', () => {
  let tmpHome: string;
  let tmpCwd: string;
  let origCwd: string;
  let homeRestore: { restore: () => void };


  beforeEach(() => {
    tmpHome = mkTmpDir('home');
    tmpCwd = mkTmpDir('cwd');
    origCwd = process.cwd();
    process.chdir(tmpCwd);
    homeRestore = setHome(tmpHome);
  });
  afterEach(() => {
    homeRestore.restore();
    process.chdir(origCwd);
    fs.rmSync(tmpHome, { recursive: true, force: true });
    fs.rmSync(tmpCwd, { recursive: true, force: true });
  });

  describe('initial indexing (REQ-SLIM-003.A1)', () => {
    it('indexes an un-indexed git repo without asking, in either mode', () => {
      expect(decideInstallInit({ isGitRepo: true, isInitialized: false, yes: false, skipIndex: false }))
        .toBe('auto-index');
      expect(decideInstallInit({ isGitRepo: true, isInitialized: false, yes: true, skipIndex: false }))
        .toBe('auto-index');
    });

    it('REQ-SLIM-003.A3: --skip-index still opts out', () => {
      expect(decideInstallInit({ isGitRepo: true, isInitialized: false, yes: false, skipIndex: true }))
        .toBe('skip');
    });

    it('still does nothing for an already-indexed project or a non-project', () => {
      expect(decideInstallInit({ isGitRepo: true, isInitialized: true, yes: false, skipIndex: false }))
        .toBe('skip');
      expect(decideInstallInit({ isGitRepo: false, isInitialized: false, yes: false, skipIndex: false }))
        .toBe('skip');
    });
  });

  describe('the summary names every defaulted decision (REQ-SLIM-003.A2)', () => {
    it('names the defaulted index with its opt-out flag', () => {
      const lines = describeInstallDefaults({ index: 'indexed', indexDefaulted: true });
      expect(lines).toHaveLength(1);
      expect(lines.join('\n')).toContain('--skip-index');
    });

    it('does not echo a decision the user made with a flag', () => {
      expect(describeInstallDefaults({ index: 'skipped', indexDefaulted: false })).toEqual([]);
    });
  });

  describe('the removed prompts are gone from the flow', () => {
    const installerSrc = fs.readFileSync(
      path.join(__dirname, '..', 'src', 'installer', 'index.ts'),
      'utf-8',
    );
    const cliSrc = fs.readFileSync(
      path.join(__dirname, '..', 'src', 'bin', 'specship.ts'),
      'utf-8',
    );

    it('the location question is still asked', () => {
      expect(installerSrc).toContain("Where should SpecShip wire ${agents}?");
    });

    it('REQ-SLIM-003.A1: no status-line question remains', () => {
      expect(installerSrc).not.toContain('Add a SpecShip status-line segment?');
    });

    it('REQ-SLIM-003.A1: no auto-allow question remains', () => {
      expect(installerSrc).not.toContain('Auto-allow SpecShip commands?');
    });

    it('REQ-SLIM-003.A1: no indexing question remains', () => {
      expect(cliSrc).not.toContain('now, so Claude can explore it?');
    });
  });

  // OPEN CONFLICT: REQ-SLIM-003.A1 ("asks only the install-location question")
  // and REQ-ENFORCE-004.A3 ("the --sdd install asks once whether to gate the
  // drift and behaviour checks") cannot both hold. The gate ask is left in
  // place — silently enabling gating would break a ratified requirement and
  // change `specship check`'s exit code — pending a product decision on which
  // requirement gives way.
  it.todo('REQ-SLIM-003.A1: the gate question is defaulted too (blocked on REQ-ENFORCE-004.A3)');
});

// ---------------------------------------------------------------------------
// REQ-AGENTSWITCH-002.A2 — `specship uninstall --target gemini` speaks Gemini.
// ---------------------------------------------------------------------------

describe('uninstall --target gemini reports only Gemini paths (REQ-AGENTSWITCH-002)', () => {
  type Mode = 'keep-data' | 'keep-data-prompt' | 'purge';
  type Prior = { geminiGlobal: boolean; geminiLocal: boolean };

  /** A clack stand-in that records every string the uninstaller shows. */
  function recordingClack(shown: string[], pick: 'global' | 'local'): typeof import('../src/ui/prompts') {
    const say = (m: unknown): void => { shown.push(String(m ?? '')); };
    return {
      intro: say,
      outro: say,
      cancel: say,
      isCancel: () => false,
      log: { success: say, info: say, warn: say, error: say, message: say, step: say },
      select: async (o: { message: string; options: Array<{ label: string; hint?: string }> }) => {
        say(o.message);
        for (const opt of o.options) { say(opt.label); say(opt.hint); }
        return pick;
      },
      confirm: async (o: { message: string }) => { say(o.message); return true; },
    } as unknown as typeof import('../src/ui/prompts');
  }

  const CLAUDE_TEXT = [/\.claude\b/, /\.mcp\.json/, /CLAUDE\.md/, /Claude Code/];

  async function uninstallGeminiOnce(location: 'global' | 'local', prior: Prior, mode: Mode): Promise<void> {
    const home = mkTmpDir('a2-home');
    const cwd = mkTmpDir('a2-cwd');
    const prevCwd = process.cwd();
    process.chdir(cwd);
    const home$ = setHome(home);
    try {
      if (prior.geminiGlobal) geminiTarget.install('global', { sdd: true });
      if (prior.geminiLocal) geminiTarget.install('local', { sdd: true });

      const shown: string[] = [];
      const { runUninstaller } = await import('../src/installer');
      await runUninstaller({
        target: 'gemini',
        keepData: mode !== 'purge',
        location: mode === 'keep-data' ? location : undefined,
        yes: mode !== 'keep-data-prompt',
        clack: recordingClack(shown, location),
        purgeEnv: {
          cwd: process.cwd(),
          homedir: os.homedir(),
          installDir: path.join(os.homedir(), '.specship'),
          binDir: path.join(os.homedir(), '.local', 'bin'),
          method: 'unknown',
        },
        purgeExecDeps: { rmDir: () => false, rmFile: () => false, runNpmRemove: () => ({ ok: true, detail: '' }), log: () => {} },
      });

      const text = shown.join('\n');
      for (const re of CLAUDE_TEXT) expect(text, `uninstall output matched ${re}`).not.toMatch(re);
      // Every reported removal is a Gemini path.
      const removed = shown.flatMap((l) => {
        const m = /^[^:\n]+: removed (.+)$/.exec(l);
        return m ? [m[1]!] : [];
      });
      for (const p of removed) expect(p).toMatch(/(^|\/)(\.gemini\/|GEMINI\.md$)/);
      if (prior.geminiGlobal || prior.geminiLocal) {
        if (mode === 'purge') expect(removed.length).toBeGreaterThan(0);
      }
    } finally {
      home$.restore();
      process.chdir(prevCwd);
      fs.rmSync(home, { recursive: true, force: true });
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  }

  async function reqAgentswitch002A2(): Promise<void> {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<'global' | 'local'>('global', 'local'),
        fc.record({ geminiGlobal: fc.boolean(), geminiLocal: fc.boolean() }),
        fc.constantFrom<Mode>('keep-data', 'keep-data-prompt', 'purge'),
        (location, prior, mode) => uninstallGeminiOnce(location, prior, mode),
      ),
      { numRuns: 30 },
    );
  }

  it('REQ-AGENTSWITCH-002.A2: uninstall --target gemini never reports a Claude path', reqAgentswitch002A2, 60_000);

  /** A purge with --target all/auto is complete: it clears every agent's wiring (REQ-UNINSTALL). */
  async function purgeAllSweepsEveryAgent(): Promise<void> {
    for (const target of ['all', 'auto'] as const) {
      const home = mkTmpDir('purge-all-home');
      const cwd = mkTmpDir('purge-all-cwd');
      const prevCwd = process.cwd();
      process.chdir(cwd);
      const home$ = setHome(home);
      try {
        geminiTarget.install('global', { sdd: true });
        expect(geminiTarget.detect('global').alreadyConfigured).toBe(true);
        const { runUninstaller } = await import('../src/installer');
        await runUninstaller({
          target,
          keepData: false,
          yes: true,
          clack: recordingClack([], 'global'),
          purgeEnv: {
            cwd: process.cwd(),
            homedir: os.homedir(),
            installDir: path.join(os.homedir(), '.specship'),
            binDir: path.join(os.homedir(), '.local', 'bin'),
            method: 'unknown',
          },
          purgeExecDeps: { rmDir: () => false, rmFile: () => false, runNpmRemove: () => ({ ok: true, detail: '' }), log: () => {} },
        });
        expect(geminiTarget.detect('global').alreadyConfigured, `--target ${target}`).toBe(false);
      } finally {
        home$.restore();
        process.chdir(prevCwd);
        fs.rmSync(home, { recursive: true, force: true });
        fs.rmSync(cwd, { recursive: true, force: true });
      }
    }
  }
  it('REQ-AGENTSWITCH-002.A2: a purge with --target all or auto removes every agent\'s wiring', purgeAllSweepsEveryAgent);
});

/**
 * GUARD-DOC REQ-GUARD-015 (the managed administrator policy ships with the
 * pack) and REQ-GUARD-017 (the GEMINI.md steering block states G1 to G13).
 * HOME and CWD are temp dirs; no real agent config is touched. The built
 * extension and the CLI come from dist/ (`npm run build`).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { geminiTarget, renderGeminiAdminPolicyToml, ADMIN_DENIED_SHELL_PREFIXES, ADMIN_READONLY_INTEGRATION_TOOLS } from '../src/installer/targets/gemini';
import { WRITE_CONNECTOR_TOOLS } from '../src/guard/guardrails';
import { GUARDRAIL_RULES, getSddRuleBlock, SPECSHIP_SDD_SECTION_END, SPECSHIP_SDD_SECTION_START } from '../src/installer/instructions-template';
import { SERVER_INSTRUCTIONS } from '../src/mcp/server-instructions';

const ROOT = path.join(__dirname, '..');
const BIN = path.join(ROOT, 'dist', 'bin', 'specship.js');

let home: string;
let cwd: string;
let origCwd: string;
const prev: Record<string, string | undefined> = {};
const KEYS = ['HOME', 'USERPROFILE', 'APPDATA', 'XDG_CONFIG_HOME', 'SPECSHIP_GEMINI_VERSION'];

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-pol-home-'));
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-pol-cwd-'));
  origCwd = process.cwd();
  process.chdir(cwd);
  for (const k of KEYS) prev[k] = process.env[k];
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.APPDATA = path.join(home, '.config');
  process.env.XDG_CONFIG_HOME = path.join(home, '.config');
  process.env.SPECSHIP_GEMINI_VERSION = 'none';
});
afterEach(() => {
  process.chdir(origCwd);
  for (const k of KEYS) {
    if (prev[k] === undefined) delete process.env[k];
    else process.env[k] = prev[k];
  }
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(cwd, { recursive: true, force: true });
});

/** The `[[rule]]` tables of a policy file, as key → raw value. */
function rules(toml: string): Array<Record<string, string>> {
  return toml
    .split('[[rule]]')
    .slice(1)
    .map((block) => {
      const out: Record<string, string> = {};
      for (const line of block.split('\n')) {
        const m = /^(\w+) = (.*)$/.exec(line.trim());
        if (m) out[m[1]!] = m[2]!;
      }
      return out;
    });
}

const listOf = (raw: string): string[] => JSON.parse(raw) as string[];

function walk(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return (fs.readdirSync(dir, { recursive: true }) as string[]).map((f) => path.join(dir, f));
}

function reqGuard015A1(): void {
  const all = rules(renderGeminiAdminPolicyToml());
  // The first three rules; the rest redirect covered shell commands to tools (REQ-SHELL-002).
  const r = all.slice(0, 3);
  for (const extra of all.slice(3)) {
    expect(extra).toMatchObject({ toolName: '"run_shell_command"', decision: '"deny"' });
    expect(extra.denyMessage).toBeDefined();
  }
  const [allow, denyTools, denyShell] = r as [Record<string, string>, Record<string, string>, Record<string, string>];
  expect(allow).toMatchObject({ mcpName: '"specship"', decision: '"allow"' });
  expect(listOf(allow.toolName!)).toEqual(expect.arrayContaining(['specship_explore', 'specship_spec', 'specship_drifted', ...ADMIN_READONLY_INTEGRATION_TOOLS]));
  expect(denyTools).toMatchObject({ mcpName: '"specship"', decision: '"deny"' });
  expect(listOf(denyTools.toolName!)).toEqual(WRITE_CONNECTOR_TOOLS.map((t) => `specship_${t}`));
  // No tool is both allowed and denied.
  expect(listOf(allow.toolName!).filter((t) => listOf(denyTools.toolName!).includes(t))).toEqual([]);
  expect(denyShell).toMatchObject({ toolName: '"run_shell_command"', decision: '"deny"' });
  expect(denyShell.mcpName).toBeUndefined();
  expect(listOf(denyShell.commandPrefix!)).toEqual(['git push', 'specship approve', 'specship reject', 'specship bypass', 'specship workflow approve']);
  expect(listOf(denyShell.commandPrefix!)).toEqual([...ADMIN_DENIED_SHELL_PREFIXES]);
  expect(Number(denyTools.priority)).toBeGreaterThan(Number(allow.priority));
}

function reqGuard015A2(): void {
  const shipped = fs.readFileSync(path.join(ROOT, 'gemini-extension', 'admin', 'specship-admin.toml'), 'utf-8');
  const printed = execFileSync(process.execPath, [BIN, 'guard', 'admin-policy'], { encoding: 'utf-8' });
  expect(printed).toBe(shipped);
  expect(shipped).toBe(renderGeminiAdminPolicyToml());
  // A project install (no --trust) writes no policy file anywhere.
  geminiTarget.install('local', { sdd: true });
  const all = [...walk(home), ...walk(cwd)];
  expect(all.filter((f) => f.split(path.sep).includes('policies'))).toEqual([]);
}

function reqGuard017A1(): void {
  const block = getSddRuleBlock();
  expect(GUARDRAIL_RULES).toHaveLength(13);
  GUARDRAIL_RULES.forEach((rule, i) => expect(rule.startsWith(`G${i + 1}. `), rule).toBe(true));
  const lines = block.split('\n');
  const ruleLines = lines.filter((l) => /^- G\d+\. /.test(l));
  expect(ruleLines.map((l) => Number(/^- G(\d+)\./.exec(l)![1]))).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
  expect(block).toMatch(/FIRST invoke SpecShip's \*\*spec-author\*\*/);
}

function reqGuard017A2(): void {
  geminiTarget.install('local', { sdd: true });
  const gemini = fs.readFileSync(path.join(fs.realpathSync(cwd), 'GEMINI.md'), 'utf-8');
  const start = gemini.indexOf(SPECSHIP_SDD_SECTION_START);
  const end = gemini.indexOf(SPECSHIP_SDD_SECTION_END);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(gemini.slice(start, end + SPECSHIP_SDD_SECTION_END.length)).toBe(getSddRuleBlock());
  expect(fs.readFileSync(path.join(ROOT, 'gemini-extension', 'GEMINI.md'), 'utf-8')).toContain(getSddRuleBlock());
  // An ordering rule, not a copy of the MCP playbook: no paragraph is shared.
  const paragraphs = getSddRuleBlock().split(/\n\s*\n/).map((p) => p.trim()).filter((p) => p.length > 40);
  for (const p of paragraphs) expect(SERVER_INSTRUCTIONS.includes(p), p.slice(0, 60)).toBe(false);
}

describe('GUARD-DOC — managed policy and steering block', () => {
  it('REQ-GUARD-015.A1: the admin policy allows the read-only tools and denies G10 tools and the G8/G9 shell prefixes', reqGuard015A1);
  it('REQ-GUARD-015.A2: the shipped policy equals `specship guard admin-policy`, and an install writes no policy file', reqGuard015A2);
  it('REQ-GUARD-017.A1: the steering block lists G1 to G13 in order and keeps spec-author first', reqGuard017A1);
  it('REQ-GUARD-017.A2: install writes the block between the SDD markers, the extension carries it, and it repeats no MCP instruction', reqGuard017A2);
});

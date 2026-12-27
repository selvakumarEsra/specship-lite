/**
 * REQ-LITE-011 — workflows run on Gemini 3.8 Flash by default
 * (specs/lite-carve-out.md).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveWorkflowAgent, knownWorkflowAgents, UnknownWorkflowAgentError } from '../src/workflows/agents';
import { geminiHeadlessAgent, geminiModelFor, DEFAULT_GEMINI_MODEL } from '../src/workflows/agents/gemini';
import { modelTier } from '../src/mcp/model-context';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lite-wf-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

function reqLite011A1(): void {
  // No flag, no env, no config, launched from a plain shell → gemini.
  expect(resolveWorkflowAgent({ projectRoot: dir, env: {} })).toBe('gemini');
  // Even an env that looks like another agent's shell resolves to gemini.
  expect(resolveWorkflowAgent({ projectRoot: dir, env: { CLAUDECODE: '1' } })).toBe('gemini');
  expect(knownWorkflowAgents()).toEqual(['gemini']);

  // A prompt step that names no model runs on gemini-3.8-flash.
  const built = geminiHeadlessAgent.build(
    { id: 'plan', kind: 'prompt', prompt: 'Plan it.' } as never,
    {},
    {},
  );
  expect('error' in built).toBe(false);
  if (!('error' in built)) {
    expect(built.bin).toBe('gemini');
    const i = built.args.indexOf('--model');
    expect(built.args[i + 1]).toBe('gemini-3.8-flash');
  }
  expect(DEFAULT_GEMINI_MODEL).toBe('gemini-3.8-flash');
  // A Claude alias with no mapping, or a Claude id, never reaches Gemini.
  expect(geminiModelFor('haiku', undefined)).toBe('gemini-3.8-flash');
  expect(geminiModelFor('claude-opus-5-5', undefined)).toBe('gemini-3.8-flash');
  // Config can change the default; an explicit Gemini id wins.
  expect(geminiModelFor(undefined, undefined, 'gemini-3.8-pro')).toBe('gemini-3.8-pro');
  expect(geminiModelFor('gemini-2.5-pro', undefined)).toBe('gemini-2.5-pro');
}

function reqLite011A2(): void {
  expect(() => resolveWorkflowAgent({ projectRoot: dir, flag: 'claude', env: {} })).toThrow(UnknownWorkflowAgentError);
  expect(() => resolveWorkflowAgent({ projectRoot: dir, flag: 'claude', env: {} })).toThrow(/Known agents: gemini$/);
}

function reqLite011A3(): void {
  expect(modelTier('gemini-3.8-flash')).toBe('standard');
  expect(modelTier('Gemini 3.8 Flash')).toBe('standard');
  expect(modelTier('gemini-3.8-flash-preview-12-2026')).toBe('standard');
  // Unchanged: Flash-Lite and older Flash ids stay lite; Pro stays full.
  expect(modelTier('gemini-3.8-flash-lite')).toBe('lite');
  expect(modelTier('gemini-2.5-flash')).toBe('lite');
  expect(modelTier('gemini-2.5-flash-lite')).toBe('lite');
  expect(modelTier('gemini-2.5-pro')).toBe('full');
}

function reqLite011A4(): void {
  const defaults = path.join(__dirname, '..', 'src', 'workflows', 'defaults');
  expect(fs.existsSync(path.join(defaults, 'spec-implement-mixed.yaml'))).toBe(false);
  expect(fs.existsSync(path.join(__dirname, '..', 'src', 'workflows', 'agents', 'claude.ts'))).toBe(false);
}

describe('REQ-LITE-011 — workflows run on Gemini 3.8 Flash by default', () => {
  it('REQ-LITE-011.A1: an unconfigured run uses gemini and gemini-3.8-flash', reqLite011A1);
  it('REQ-LITE-011.A2: --agent claude fails naming gemini as the only agent', reqLite011A2);
  it('REQ-LITE-011.A3: gemini-3.8-flash maps to the standard tier; other Flash ids keep theirs', reqLite011A3);
  it('REQ-LITE-011.A4: the mixed-model workflow and the Claude adapter are not bundled', reqLite011A4);
});

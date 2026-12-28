/**
 * AGY-DOC acceptance — Gemini CLI or agy, whichever is installed
 * (specs/lite-agy-local.md). The agy stream lines are captured from agy 1.6.4.
 */
import { ReadOnlySpecShipTools } from '../src/mcp/readonly-tools';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { agyPromptLimit, buildAgyInvocation, geminiHeadlessAgent, handleGeminiStreamLine, resolveGeminiDriver } from '../src/workflows/agents/gemini';
import { newStreamState } from '../src/workflows/agents/types';
import type { HeadlessInvocation } from '../src/workflows/agents/types';
import type { PromptNode } from '../src/workflows/schemas/workflow';
import { agyEntryFromGemini, agyMcpAddArgs, registerAgyMcp, unregisterAgyMcp, type RunAgy } from '../src/installer/targets/agy-mcp';

const step = (extra: Partial<PromptNode> = {}): PromptNode => ({ id: 'impl', kind: 'prompt', prompt: 'Do the thing.', ...extra }) as PromptNode;

/** A PATH holding fake executables with the given names. */
function withPath(names: string[], fn: (PATH: string) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-path-'));
  try {
    for (const n of names) {
      const p = path.join(dir, n);
      fs.writeFileSync(p, '#!/bin/sh\nexit 0\n');
      fs.chmodSync(p, 0o755);
    }
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function build(env: NodeJS.ProcessEnv, node = step()): HeadlessInvocation {
  const r = geminiHeadlessAgent.build(node, {}, env);
  if ('error' in r) throw new Error(r.error);
  return r;
}

function reqAgy001A1(): void {
  for (const names of [['gemini'], ['gemini', 'agy'], []]) {
    withPath(names, (PATH) => {
      const inv = build({ PATH });
      expect(inv.bin, names.join('+') || 'none').toBe('gemini');
      expect(inv.args.slice(0, 4)).toEqual(['--output-format', 'stream-json', '--model', 'gemini-3.8-flash']);
      expect(inv.stdin).toBe('Do the thing.');
    });
  }
  withPath(['agy'], (PATH) => expect(build({ PATH, SPECSHIP_GEMINI_BIN: '/opt/g/gemini' }).bin).toBe('/opt/g/gemini'));
}

function reqAgy001A2(): void {
  withPath(['agy'], (PATH) => expect(build({ PATH }).bin).toBe('agy'));
  withPath(['gemini', 'agy'], (PATH) => expect(build({ PATH, SPECSHIP_GEMINI_DRIVER: 'agy' }).bin).toBe('agy'));
  withPath([], (PATH) => expect(build({ PATH, SPECSHIP_AGY_BIN: '/opt/a/agy' }).bin).toBe('/opt/a/agy'));
  withPath(['agy'], (PATH) => expect(resolveGeminiDriver({ PATH })).toEqual({ driver: 'agy', bin: 'agy' }));
}

function reqAgy001A3(): void {
  const r = geminiHeadlessAgent.build(step(), {}, { PATH: '', SPECSHIP_GEMINI_DRIVER: 'codex' });
  expect('error' in r && r.error).toMatch(/gemini or agy/);
}

function reqAgy002A1(): void {
  const inv = buildAgyInvocation(step({ systemPromptAppend: 'Be brief.' }), {});
  if ('error' in inv) throw new Error(inv.error);
  expect(inv.args.slice(0, 6)).toEqual(['--print', 'Be brief.\n\n---\n\nDo the thing.', '--output-format', 'stream-json', '--mode', 'auto']);
  expect(inv.args.slice(6, 7)).toEqual(['--settings']);
  expect(inv.stdin).toBe('');
  expect(inv.warnings).toBeUndefined();
}

function reqAgy002A2(): void {
  const plain = buildAgyInvocation(step({ model: 'gemini-3.8-flash' }), {});
  if ('error' in plain) throw new Error(plain.error);
  expect(plain.args).not.toContain('--model');
  expect(plain.args).not.toContain('gemini-3.8-flash');
  const pinned = buildAgyInvocation(step(), { SPECSHIP_AGY_MODEL: 'gemini-helium-medium' });
  if ('error' in pinned) throw new Error(pinned.error);
  expect(pinned.args.slice(-2)).toEqual(['--model', 'gemini-helium-medium']);
}

function reqAgy002A3(): void {
  const inv = buildAgyInvocation(step({ allowed_tools: ['Read', 'Grep'] }), {});
  if ('error' in inv) throw new Error(inv.error);
  expect(inv.warnings?.[0]).toMatch(/agy.*Read, Grep.*not enforced/);
  const mixed = buildAgyInvocation(step({ allowed_tools: ['specship_spec', 'Read'] }), {});
  if ('error' in mixed) throw new Error(mixed.error);
  expect(mixed.warnings?.[0]).toMatch(/\(Read\)/);
  const denied = buildAgyInvocation(step({ denied_tools: ['Bash'] }), {});
  expect('error' in denied && denied.error).toMatch(/denied_tools.*agy/);
}

function settingsOf(args: string[]): unknown {
  const i = args.indexOf('--settings');
  expect(i).toBeGreaterThan(-1);
  return JSON.parse(args[i + 1]!);
}

function reqAgy002A4(): void {
  const open = buildAgyInvocation(step({}), {});
  if ('error' in open) throw new Error(open.error);
  expect(settingsOf(open.args)).toEqual({ permissions: { allow: ['mcp(specship/*)', 'read_file(.git)'] } });
  const narrow = buildAgyInvocation(step({ allowed_tools: ['specship_link_verify', 'Read'] }), {});
  if ('error' in narrow) throw new Error(narrow.error);
  const allow = (settingsOf(narrow.args) as { permissions: { allow: string[] } }).permissions.allow;
  for (const t of ReadOnlySpecShipTools) expect(allow).toContain(`mcp(specship/${t})`);
  expect(allow).toContain('mcp(specship/specship_link_verify)');
  expect(allow).not.toContain('mcp(specship/specship_link_assert)');
  expect(allow).not.toContain('mcp(specship/*)');
  expect(allow).toContain('read_file(.git)');
  expect(allow).toHaveLength(ReadOnlySpecShipTools.length + 2);
}

function reqAgy002A5(): void {
  const limited = buildAgyInvocation(step({ allowed_tools: ['specship_spec', 'specship_link_verify', 'Edit'] }), {});
  if ('error' in limited) throw new Error(limited.error);
  const text = limited.args[1]!;
  expect(text.startsWith('Do the thing.')).toBe(true);
  expect(text).toMatch(/Tool limits for this step:.*specship_explore.*and specship_link_verify\. Calling any other SpecShip tool is denied/s);
  expect(text).not.toMatch(/specship_link_assert/);
  const open = buildAgyInvocation(step(), {});
  if ('error' in open) throw new Error(open.error);
  expect(open.args[1]).toBe('Do the thing.');
}

function reqAgy002A6(): void {
  expect(agyPromptLimit('linux')).toBe(120_000);
  expect(agyPromptLimit('win32')).toBe(30_000);
  const huge = buildAgyInvocation(step({ prompt: 'x'.repeat(agyPromptLimit(process.platform) + 1) }), {});
  expect('error' in huge && huge.error).toMatch(/over the \d+ agy can take as one argument.*Gemini CLI/);
  const fits = buildAgyInvocation(step({ prompt: 'x'.repeat(1000) }), {});
  expect('error' in fits).toBe(false);
}

const AGY_TOOL_RUN = [
  '{"event":"init","conversation_id":"c1","init":{"cwd":"/w","tools":["read_file"],"permission_mode":"request-review"}}',
  '{"event":"step_update","step_update":{"conversation_id":"c1","step_index":0,"state":"DONE","step_type":"user_input"}}',
  '{"event":"step_update","step_update":{"conversation_id":"c1","step_index":2,"state":"ACTIVE","step_type":"tool","tool_name":"read_file","tool_info":{"name":"read_file","parameters":{"Path":"/w/a.txt"}}}}',
  '{"event":"step_update","step_update":{"conversation_id":"c1","step_index":2,"state":"DONE","step_type":"tool","tool_name":"read_file","duration_seconds":0.42,"tool_info":{"name":"read_file","parameters":{"Path":"/w/a.txt"},"output":"1 lines, 6 bytes"}}}',
  '{"event":"step_update","step_update":{"conversation_id":"c1","step_index":3,"state":"ACTIVE","step_type":"agent_response","text_delta":"hello"}}',
  '{"event":"step_update","step_update":{"conversation_id":"c1","step_index":3,"state":"DONE","step_type":"agent_response","text_delta":"\\n","duration_seconds":2.53,"usage":{"input_tokens":2510,"output_tokens":21,"thinking_tokens":19,"cache_read_tokens":18540,"total_tokens":2531}}}',
  '{"event":"result","result":{"conversation_id":"c1","status":"SUCCESS","response":"hello\\n","duration_seconds":5.599602,"num_turns":1,"usage":{"input_tokens":23256,"output_tokens":294,"thinking_tokens":206,"cache_read_tokens":18540,"total_tokens":23550}}}',
];

function parse(lines: string[]) {
  const events: Array<[string, Record<string, unknown> | undefined]> = [];
  const state = newStreamState();
  for (const l of lines) handleGeminiStreamLine(l, (t, d) => events.push([t, d]), state);
  return { events, state };
}

function reqAgy003A1(): void {
  const { events, state } = parse(AGY_TOOL_RUN);
  expect(state.sawStream).toBe(true);
  expect(state.assistantText).toBe('hello\n');
  expect(state.resultText).toBe('hello');
  const tools = events.filter(([t]) => t === 'tool_called');
  expect(tools).toEqual([['tool_called', { name: 'read_file', input: '/w/a.txt' }]]);
  expect(events.filter(([t]) => t === 'agent_message')).toEqual([['agent_message', { text: 'hello' }]]);
}

function reqAgy003A2(): void {
  const { state } = parse(AGY_TOOL_RUN);
  expect(state.tokens).toEqual({ input: 23256, output: 500, total: 23550, cached: 18540 });
  expect(state.durationMs).toBe(5600);
  expect(state.failure).toBeUndefined();
}

function reqAgy003A3(): void {
  const { state } = parse([
    '{"event":"result","result":{"conversation_id":"","status":"ERROR","response":"","error":"Error: empty prompt. Usage: agy --print \\"your prompt here\\"","duration_seconds":0.000015667,"num_turns":0,"usage":{"input_tokens":0,"output_tokens":0,"thinking_tokens":0,"cache_read_tokens":0,"total_tokens":0}}}',
  ]);
  expect(state.failure).toMatch(/empty prompt/);
  expect(state.resultText).toBeNull();
}

function reqAgy003A4(): void {
  // Captured from agy 1.6.4 after it auto-denied an MCP call in headless mode.
  const { state } = parse([
    '{"event":"result","result":{"conversation_id":"c2","status":"SUCCESS","response":"","duration_seconds":3.2,"num_turns":1,"usage":{"input_tokens":22182,"output_tokens":407,"thinking_tokens":199,"cache_read_tokens":0,"total_tokens":22589}}}',
  ]);
  expect(state.failure).toMatch(/without a response.*auto-denied/);
  expect(parse(AGY_TOOL_RUN).state.failure).toBeFalsy();
  const named = parse(['{"event":"result","result":{"status":"SUCCESS","response":"","denied_actions":[{"action":"mcp","display_name":"McpTool"}]}}']);
  expect(named.state.failure).toMatch(/after denying mcp/);
}

const ENTRY = { command: '/usr/bin/node', args: ['/x/specship.js', 'serve', '--mcp'], env: { SPECSHIP_HOST: 'gemini' } };

function recorder(status = 0, stderr = ''): { run: RunAgy; calls: Array<[string, string[]]> } {
  const calls: Array<[string, string[]]> = [];
  return { calls, run: (bin, args) => { calls.push([bin, args]); return { status, stderr }; } };
}

function reqAgy004A1(): void {
  expect(agyMcpAddArgs('specship', ENTRY)).toEqual(['mcp', 'add', '--env', 'SPECSHIP_HOST=gemini', 'specship', '--', '/usr/bin/node', '/x/specship.js', 'serve', '--mcp']);
  withPath(['agy'], (PATH) => {
    const r = recorder();
    const note = registerAgyMcp(ENTRY, { PATH }, r.run);
    expect(r.calls).toEqual([['agy', agyMcpAddArgs('specship', ENTRY)]]);
    expect(note).toMatch(/registered the specship MCP server/);
  });
  const r = recorder();
  registerAgyMcp(ENTRY, { PATH: '', SPECSHIP_AGY_BIN: '/opt/a/agy' }, r.run);
  expect(r.calls[0]?.[0]).toBe('/opt/a/agy');
}

function reqAgy004A2(): void {
  withPath([], (PATH) => {
    const r = recorder();
    expect(registerAgyMcp(ENTRY, { PATH }, r.run)).toBeNull();
    expect(r.calls).toEqual([]);
  });
  withPath(['agy'], (PATH) => {
    const r = recorder();
    expect(registerAgyMcp(ENTRY, { PATH, SPECSHIP_AGY_MCP: 'off' }, r.run)).toBeNull();
    expect(r.calls).toEqual([]);
  });
}

function reqAgy004A3(): void {
  withPath(['agy'], (PATH) => {
    const note = registerAgyMcp(ENTRY, { PATH }, recorder(1, 'Error: config is read-only\n').run);
    expect(note).toMatch(/could not register.*config is read-only/);
  });
  const threw: RunAgy = () => ({ status: null, error: new Error('spawn agy ENOENT') });
  expect(registerAgyMcp(ENTRY, { PATH: '', SPECSHIP_AGY_BIN: '/nope/agy' }, threw)).toMatch(/ENOENT/);
}

function reqAgy004A4(): void {
  withPath(['agy'], (PATH) => {
    const r = recorder();
    expect(unregisterAgyMcp({ PATH }, r.run)).toMatch(/removed the specship MCP server/);
    expect(r.calls).toEqual([['agy', ['mcp', 'remove', 'specship']]]);
    const off = recorder();
    expect(unregisterAgyMcp({ PATH, SPECSHIP_AGY_MCP: 'off' }, off.run)).toBeNull();
    expect(off.calls).toEqual([]);
    expect(unregisterAgyMcp({ PATH }, recorder(1, 'server not found').run)).toMatch(/not removed.*server not found/);
  });
  withPath([], (PATH) => expect(unregisterAgyMcp({ PATH }, recorder().run)).toBeNull());
}

function reqAgy004A5(): void {
  const gemini = { command: '/usr/bin/node', args: ['/x/specship.js', 'serve', '--mcp'], env: { SPECSHIP_HOST: 'gemini', SPECSHIP_INTEGRATIONS: 'jira' } };
  const agy = agyEntryFromGemini(gemini);
  expect(agy).toEqual({ command: '/usr/bin/node', args: ['/x/specship.js', 'serve', '--mcp'], env: { SPECSHIP_INTEGRATIONS: 'jira' } });
  expect(agyMcpAddArgs('specship', agy)).not.toContain('SPECSHIP_HOST=gemini');
  expect(agyEntryFromGemini({ command: 'specship', env: { SPECSHIP_HOST: 'gemini' } })).toEqual({ command: 'specship' });
  expect(gemini.env.SPECSHIP_HOST).toBe('gemini');
}

describe('AGY-DOC — Gemini CLI or agy, whichever is installed', () => {
  it('REQ-AGY-004.A5: agy is registered from the written Gemini entry without the Gemini host marker', reqAgy004A5);
  it('REQ-AGY-002.A5: an allowlisted step tells agy which SpecShip tools it may call', reqAgy002A5);
  it('REQ-AGY-002.A6: a prompt over the argument limit is refused before spawning', reqAgy002A6);
  it('REQ-AGY-002.A4: each step passes a session-only allow rule for SpecShip MCP tools', reqAgy002A4);
  it('REQ-AGY-003.A4: an empty SUCCESS fails the step', reqAgy003A4);
  it('REQ-AGY-004.A4: uninstall removes the agy registration; a failure is a note', reqAgy004A4);
  it('REQ-AGY-004.A1: install registers the MCP server with agy when it is present', reqAgy004A1);
  it('REQ-AGY-004.A2: nothing runs when agy is absent or SPECSHIP_AGY_MCP=off', reqAgy004A2);
  it('REQ-AGY-004.A3: an agy failure is a note, not a failed install', reqAgy004A3);
  it('REQ-AGY-001.A1: Gemini CLI runs when installed, or when nothing is found', reqAgy001A1);
  it('REQ-AGY-001.A2: agy runs when it is the one installed or is chosen', reqAgy001A2);
  it('REQ-AGY-001.A3: an unknown driver fails the step', reqAgy001A3);
  it('REQ-AGY-002.A1: agy gets the prompt as an argument, nothing on stdin', reqAgy002A1);
  it('REQ-AGY-002.A2: the model is passed to agy only when SPECSHIP_AGY_MODEL is set', reqAgy002A2);
  it('REQ-AGY-002.A3: an allowlist warns under agy; denied tools are refused', reqAgy002A3);
  it('REQ-AGY-003.A1: assistant text, result text and tool calls are read from agy', reqAgy003A1);
  it('REQ-AGY-003.A2: agy usage and duration become the step tokens and duration', reqAgy003A2);
  it('REQ-AGY-003.A3: an agy ERROR result fails the step', reqAgy003A3);
});

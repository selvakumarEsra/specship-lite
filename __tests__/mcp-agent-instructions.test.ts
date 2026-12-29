/**
 * REQ-AGENTSWITCH-002 — agent-facing text names the active agent's tools and
 * files. SpecShip-lite is Gemini-only (REQ-LITE-010.A5): Gemini CLI, a client
 * that names another agent, and an unknown client all get the Gemini-shaped
 * text — its own read/search tools and `GEMINI.md`, never Claude Code's. The
 * session cheatsheet follows the same rule.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { MCPSession } from '../src/mcp/session';
import type { JsonRpcTransport } from '../src/mcp/transport';
import type { MCPEngine } from '../src/mcp/engine';
import {
  LITE_SERVER_INSTRUCTIONS,
  SERVER_INSTRUCTIONS,
  renderServerInstructions,
  resolveServerInstructions,
} from '../src/mcp/server-instructions';
import { GEMINI_CLI_TRAITS } from '../src/activation/hook-output';
import { CHEATSHEET_TEXT, buildCheatsheetPayload, cheatsheetText } from '../src/activation/cheatsheet';

/** sha256 of the Gemini-shaped default instruction text (SpecShip-lite, REQ-LITE-010.A5). */
const SHIPPED_FULL_SHA = '13f4f1f8b9407af1d6ec49ab3358280cf8b9ca9d0a18b82e2978657b8a2c9527';
const SHIPPED_LITE_SHA = '5c425c851fe48a5927ac8a05d8dfb13b2af8398ee0e016d0ecfa7a1b839aee3a';
const sha = (s: string): string => createHash('sha256').update(s).digest('hex');

function fakeTransport() {
  let handler: ((m: unknown) => Promise<void> | void) | null = null;
  const results: Array<{ instructions?: string }> = [];
  const t: JsonRpcTransport = {
    start: (h) => { handler = h as typeof handler; },
    stop: () => {},
    send: () => {},
    notify: () => {},
    request: async () => ({}),
    sendResult: (_id, r) => { results.push(r as { instructions?: string }); },
    sendError: () => {},
  };
  return { t, results, deliver: async (m: unknown) => { await handler!(m); } };
}

const fakeEngine = {
  getToolHandler: () => ({ addTierChangeListener: () => () => {} }),
  ensureInitialized: async () => {},
} as unknown as MCPEngine;

describe('MCP instructions follow the connecting client (REQ-AGENTSWITCH-002)', () => {
  let tmpHome: string;
  let tmpRoot: string;
  let prevHome: string | undefined;

  beforeEach(() => {
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-instr-home-'));
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-instr-root-'));
    prevHome = process.env.HOME;
    process.env.HOME = tmpHome;
  });

  afterEach(() => {
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    fs.rmSync(tmpHome, { recursive: true, force: true });
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  async function instructionsFor(clientInfo: unknown): Promise<string> {
    const { t, results, deliver } = fakeTransport();
    const session = new MCPSession(t, fakeEngine);
    session.start();
    await deliver({
      jsonrpc: '2.0',
      id: 0,
      method: 'initialize',
      params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo, rootUri: pathToFileURL(tmpRoot).href },
    });
    session.stop();
    return results[0]?.instructions ?? '';
  }

  const CLAUDE_WORDING = /Read\/Grep|Grep\/Glob\/Read|Read-ing|CLAUDE\.md|Claude Code/;

  async function reqAgentswitch002A1(): Promise<void> {
    // Gemini CLI: its own read/search tools and memory file; none of Claude's.
    const gemini = await instructionsFor({ name: 'gemini-cli-mcp-client', version: '0.28.0' });
    for (const name of ['read_file', 'grep_search', 'glob', 'GEMINI.md', 'Gemini CLI']) {
      expect(gemini).toContain(name);
    }
    expect(gemini).not.toMatch(CLAUDE_WORDING);
    expect(gemini).toBe(SERVER_INSTRUCTIONS);

    // Any other client — even one naming Claude Code — and no client at all
    // get the same Gemini-shaped default text (Gemini is the only host).
    expect(await instructionsFor({ name: 'claude-code', version: '2.1.0' })).toBe(SERVER_INSTRUCTIONS);
    expect(await instructionsFor({ name: 'some-other-client' })).toBe(SERVER_INSTRUCTIONS);
    expect(await instructionsFor(undefined)).toBe(SERVER_INSTRUCTIONS);
    expect(sha(SERVER_INSTRUCTIONS)).toBe(SHIPPED_FULL_SHA);
    expect(sha(LITE_SERVER_INSTRUCTIONS)).toBe(SHIPPED_LITE_SHA);

    // Every tier: the default host is Gemini, and its text names Gemini's tools.
    expect(renderServerInstructions('lite')).toBe(LITE_SERVER_INSTRUCTIONS);
    expect(renderServerInstructions('lite', GEMINI_CLI_TRAITS)).toBe(LITE_SERVER_INSTRUCTIONS);
    expect(renderServerInstructions('full', GEMINI_CLI_TRAITS)).toBe(SERVER_INSTRUCTIONS);
    expect(LITE_SERVER_INSTRUCTIONS).toContain('`grep_search`/`glob`/`read_file`');
    expect(LITE_SERVER_INSTRUCTIONS).toContain('GEMINI.md');
    expect(LITE_SERVER_INSTRUCTIONS).not.toMatch(CLAUDE_WORDING);

    // The proxy's handshake path resolves through the same function.
    expect(resolveServerInstructions(null, 'gemini')).toBe(SERVER_INSTRUCTIONS);
    expect(resolveServerInstructions(null, 'claude')).toBe(SERVER_INSTRUCTIONS);
    expect(resolveServerInstructions(null)).toBe(SERVER_INSTRUCTIONS);
  }

  it('REQ-AGENTSWITCH-002.A1: Gemini, any other client and an unknown client all get Gemini\'s tools and GEMINI.md', reqAgentswitch002A1);

  function cheatsheetFollowsHost(): void {
    expect(cheatsheetText()).toBe(CHEATSHEET_TEXT);
    expect(cheatsheetText(GEMINI_CLI_TRAITS)).toBe(CHEATSHEET_TEXT);
    expect(buildCheatsheetPayload({}, {})?.systemMessage).toBe(CHEATSHEET_TEXT);
    const gemini = buildCheatsheetPayload({}, {}, GEMINI_CLI_TRAITS)?.systemMessage ?? '';
    expect(gemini).toContain('Explore before you read_file/grep_search:');
    expect(gemini).not.toContain('Read/Grep');
    expect(CHEATSHEET_TEXT).not.toContain('Read/Grep');
  }

  it('REQ-AGENTSWITCH-002: the cheatsheet names Gemini\'s tools, with or without a host', cheatsheetFollowsHost);
});

/**
 * TELEM-DOC — the `specship-telemetry` MCP server (REQ-TELEM-007). A1 drives
 * the real `specship telemetry serve --mcp` process over stdio; the rest drive
 * the session through an in-memory transport.
 */
import { spawn } from 'child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { JsonRpcResponse, JsonRpcTransport, MessageHandler } from '../src/mcp/transport';
import { TelemetryMcpSession } from '../src/telemetry/mcp-server';
import { emitEvent } from '../src/telemetry/emit';
import { allEvents, outboxCounts } from '../src/telemetry/outbox';
import { saveTelemetryConfig } from '../src/telemetry/config';
import { reportEventId } from '../src/telemetry/report';
import {
  BIN,
  acceptingHandler,
  cliEnv,
  isolateTelemetryEnv,
  makeProject,
  seedRun,
  startStub,
  type Stub,
} from './helpers/telemetry-fixtures';

let project: ReturnType<typeof makeProject>;
let env: ReturnType<typeof isolateTelemetryEnv>;
const stubs: Stub[] = [];
beforeEach(() => {
  env = isolateTelemetryEnv();
  project = makeProject();
});
afterEach(async () => {
  while (stubs.length) await stubs.pop()!.close();
  project.cleanup();
  env.restore();
});

const TOKEN = 'tok-mcp-SECRET-987';

/** In-memory JSON-RPC transport for driving a session. */
class MemoryTransport implements JsonRpcTransport {
  handler: MessageHandler | null = null;
  responses: JsonRpcResponse[] = [];
  start(h: MessageHandler): void {
    this.handler = h;
  }
  stop(): void {}
  send(r: JsonRpcResponse): void {
    this.responses.push(r);
  }
  notify(): void {}
  request(): Promise<unknown> {
    return Promise.resolve(undefined);
  }
  sendResult(id: string | number, result: unknown): void {
    this.send({ jsonrpc: '2.0', id, result });
  }
  sendError(id: string | number | null, code: number, message: string): void {
    this.send({ jsonrpc: '2.0', id, error: { code, message } });
  }
}

let nextId = 1;
async function call(t: MemoryTransport, method: string, params?: unknown): Promise<JsonRpcResponse> {
  const id = nextId++;
  await t.handler!({ jsonrpc: '2.0', id, method, params });
  return t.responses.find((r) => r.id === id)!;
}

async function tool(t: MemoryTransport, name: string, args: Record<string, unknown> = {}): Promise<{ text: string; isError?: boolean }> {
  const r = await call(t, 'tools/call', { name, arguments: args });
  const res = r.result as { content: Array<{ text: string }>; isError?: boolean };
  return { text: res.content.map((c) => c.text).join('\n'), isError: res.isError };
}

function session(): MemoryTransport {
  const t = new MemoryTransport();
  new TelemetryMcpSession(t, { projectPath: project.dir, drainMs: 0 }).start();
  return t;
}

async function reqTelem007A1(): Promise<void> {
  const child = spawn(process.execPath, [BIN, 'telemetry', 'serve', '--mcp', '-p', project.dir], {
    env: cliEnv({ SPECSHIP_TELEMETRY_CONFIG: env.configPath, SPECSHIP_TELEMETRY_DRAIN_MS: '0' }),
  });
  const lines: Array<Record<string, unknown>> = [];
  let buf = '';
  const waitFor = (id: number) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no response ${id}`)), 15_000);
      const check = (): void => {
        const hit = lines.find((l) => l.id === id);
        if (hit) {
          clearTimeout(timer);
          resolve(hit);
        } else setTimeout(check, 20);
      };
      check();
    });
  child.stdout.on('data', (d: Buffer) => {
    buf += d.toString();
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) lines.push(JSON.parse(line));
    }
  });
  try {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { capabilities: {} } }) + '\n');
    const init = (await waitFor(1)).result as { serverInfo: { name: string } };
    expect(init.serverInfo.name).toBe('specship-telemetry');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
    const list = (await waitFor(2)).result as { tools: Array<{ name: string }> };
    expect(list.tools.map((t) => t.name).sort()).toEqual(['telemetry_flush', 'telemetry_preview', 'telemetry_report', 'telemetry_status']);
    expect(list.tools.some((t) => /emit/.test(t.name))).toBe(false);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'telemetry_emit', arguments: {} } }) + '\n');
    expect((await waitFor(3)).error).toBeDefined();
  } finally {
    child.kill();
  }
}

async function reqTelem007A2(): Promise<void> {
  const s = await startStub(acceptingHandler({ level: 'team' }));
  stubs.push(s);
  saveTelemetryConfig({ endpoint: s.url, token: TOKEN });
  const t = session();
  emitEvent(project.conn.getDb(), project.dir, { schema: 'specship.stage/1', payload: { stage: 'a' } });
  let status = JSON.parse((await tool(t, 'telemetry_status')).text);
  expect(status).toMatchObject({
    configured: true,
    endpoint_host: new URL(s.url).host,
    queue: { pending: 1, sent: 0, rejected: 0, withheld: 0 },
    last_success_at: null,
    level: 'unknown',
  });
  await tool(t, 'telemetry_flush');
  const raw = (await tool(t, 'telemetry_status')).text;
  status = JSON.parse(raw);
  expect(status.queue).toMatchObject({ pending: 0, sent: 1 });
  expect(status.level).toBe('team');
  expect(typeof status.last_success_at).toBe('string');
  expect(raw).not.toContain(TOKEN);
}

async function reqTelem007A3(): Promise<void> {
  const s = await startStub(acceptingHandler({ level: 'individual', developer_id: 'pseudonymised', salt: 's' }));
  stubs.push(s);
  saveTelemetryConfig({ endpoint: s.url, token: TOKEN, team: 'payments', developer: 'sso|bob' });
  seedRun(project.conn, project.dir, { runId: 'run-preview' });
  emitEvent(project.conn.getDb(), project.dir, { schema: 'specship.stage/1', payload: { stage: 'other' }, runId: 'run-other' });
  const t = session();
  await tool(t, 'telemetry_report', { run_id: 'run-preview' });
  const preview = (await tool(t, 'telemetry_preview', { run_id: 'run-preview' })).text.split('\n').filter((l) => l.startsWith('{'));
  // the run's quality report plus its stage events (REQ-DEVPORTAL-008)
  expect(preview.filter((l) => JSON.parse(l).schema === 'specship.quality/1')).toHaveLength(1);
  expect(preview.every((l) => JSON.parse(l).run_id === 'run-preview')).toBe(true);
  expect(s.requests.filter((r) => r.method === 'POST')).toHaveLength(0); // preview sends nothing
  await tool(t, 'telemetry_flush');
  const sentLines = s.requests.filter((r) => r.method === 'POST').flatMap((r) => r.body.split('\n').filter(Boolean));
  const sentForRun = sentLines.filter((l) => JSON.parse(l).run_id === 'run-preview');
  expect(sentForRun).toEqual(preview);
}

async function reqTelem007A4(): Promise<void> {
  const s = await startStub(acceptingHandler());
  stubs.push(s);
  saveTelemetryConfig({ endpoint: s.url, token: TOKEN });
  seedRun(project.conn, project.dir, { runId: 'run-mcp' });
  const t = session();
  const rep = JSON.parse((await tool(t, 'telemetry_report', { run_id: 'run-mcp' })).text);
  expect(rep.event.event_id).toBe(reportEventId('run-mcp'));
  const queued = allEvents(project.conn.getDb());
  expect(queued.filter((e) => e.envelope.schema === 'specship.quality/1').map((e) => e.eventId)).toEqual([reportEventId('run-mcp')]);
  expect(queued.every((e) => e.runId === 'run-mcp')).toBe(true);
  const fl = JSON.parse((await tool(t, 'telemetry_flush')).text);
  expect(fl).toMatchObject({ ok: true, sent: queued.length });
  expect(outboxCounts(project.conn.getDb()).sent).toBe(queued.length);

  // Failures are error results; the session keeps serving.
  const missing = await tool(t, 'telemetry_report', { run_id: 'nope' });
  expect(missing.isError).toBe(true);
  expect(missing.text).toMatch(/No workflow run/);
  expect((await tool(t, 'telemetry_report', {})).isError).toBe(true);
  saveTelemetryConfig({ endpoint: 'http://metrics.corp.example', token: TOKEN });
  const badCfg = await tool(t, 'telemetry_flush');
  expect(badCfg.isError).toBe(true);
  expect(badCfg.text).not.toContain(TOKEN);
  expect((await call(t, 'ping')).result).toEqual({});
}

describe('specship-telemetry MCP server (REQ-TELEM-007)', () => {
  it('REQ-TELEM-007.A1: the server is specship-telemetry with exactly four tools and no emit', reqTelem007A1, 30_000);
  it('REQ-TELEM-007.A2: telemetry_status reports queue, last send, level and host, never the token', reqTelem007A2);
  it('REQ-TELEM-007.A3: telemetry_preview shows the same lines a flush sends', reqTelem007A3);
  it('REQ-TELEM-007.A4: telemetry_report queues, telemetry_flush sends, failures are error results', reqTelem007A4);
});

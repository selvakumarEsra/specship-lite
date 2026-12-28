/**
 * The `specship-telemetry` MCP server (TELEM-DOC, REQ-TELEM-007).
 *
 * A second MCP server on the same newline-delimited JSON-RPC stdio plumbing as
 * `specship serve --mcp` (`../mcp/transport`). It is the only component that
 * sends telemetry from an agent session: it drains the outbox in the
 * background and gives the agent four tools — status, preview, report, flush.
 * There is deliberately no free-form emit tool, so an agent cannot invent an
 * event.
 */

import * as path from 'path';
import { fileURLToPath } from 'url';
import { ErrorCodes, StdioTransport, type JsonRpcNotification, type JsonRpcRequest, type JsonRpcTransport } from '../mcp/transport';
import { SpecShipPackageVersion } from '../mcp/version';
import { findNearestSpecShipRoot } from '../directory';
import type { SqliteDatabase } from '../db/sqlite-adapter';
import { redactToken, resolveTelemetryConfig, validateEndpoint, type TelemetryConfig } from './config';
import { cachedPolicy, fetchPolicy, flushOutbox, type FlushResult } from './client';
import { openTelemetryStore } from './emit';
import { getState, outboxCounts, pendingEvents } from './outbox';
import { effectivePolicy, parsePolicy, type TelemetryPolicy } from './policy';
import { queueRunReport } from './report';
import { toWireLine } from './wire';

export const TELEMETRY_SERVER_INFO = { name: 'specship-telemetry', version: SpecShipPackageVersion };
const PROTOCOL_VERSION = '2024-11-05';
const DEFAULT_DRAIN_MS = 300_000;

export const TELEMETRY_TOOLS = [
  {
    name: 'telemetry_status',
    description:
      'Telemetry queue depth, withheld and rejected counts, last successful send, the active reporting level and the endpoint host.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'telemetry_preview',
    description:
      'The exact NDJSON lines queued to leave this machine (optionally for one workflow run), after the schema allowlist and the reporting level are applied. Sends nothing.',
    inputSchema: {
      type: 'object',
      properties: { run_id: { type: 'string', description: 'Workflow run id (or unique prefix) to preview' } },
      additionalProperties: false,
    },
  },
  {
    name: 'telemetry_report',
    description: "Rebuild a workflow run's quality report from its stored records and queue it. Sends nothing.",
    inputSchema: {
      type: 'object',
      properties: { run_id: { type: 'string', description: 'Workflow run id (or unique prefix)' } },
      required: ['run_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'telemetry_flush',
    description: 'Send the queued telemetry now.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
] as const;

type ToolResult = { content: Array<{ type: 'text'; text: string }>; isError?: boolean };

export interface TelemetryMcpOptions {
  /** Project root (or a path inside it); default: the process cwd. */
  projectPath?: string | null;
  /** Background drain interval; 0 disables. Default `SPECSHIP_TELEMETRY_DRAIN_MS` or 5 minutes. */
  drainMs?: number;
}

/** Load config without throwing; the error (token-free) is reported instead. */
function loadConfig(projectRoot: string | null): { config: TelemetryConfig | null; error?: string } {
  try {
    return { config: resolveTelemetryConfig(projectRoot) };
  } catch (e) {
    return { config: null, error: e instanceof Error ? e.message : String(e) };
  }
}

export class TelemetryMcpSession {
  private projectPath: string;
  private drainTimer: NodeJS.Timeout | null = null;
  private draining = false;

  constructor(private transport: JsonRpcTransport, private opts: TelemetryMcpOptions = {}) {
    this.projectPath = path.resolve(opts.projectPath ?? process.cwd());
  }

  start(): void {
    this.transport.start(this.handleMessage.bind(this));
    const envMs = Number(process.env.SPECSHIP_TELEMETRY_DRAIN_MS);
    const ms = this.opts.drainMs ?? (Number.isFinite(envMs) && process.env.SPECSHIP_TELEMETRY_DRAIN_MS !== '' && process.env.SPECSHIP_TELEMETRY_DRAIN_MS !== undefined ? envMs : DEFAULT_DRAIN_MS);
    if (ms > 0) {
      this.drainTimer = setInterval(() => void this.drain(), ms);
      this.drainTimer.unref?.();
    }
  }

  stop(): void {
    if (this.drainTimer) clearInterval(this.drainTimer);
    this.drainTimer = null;
    this.transport.stop();
  }

  /** Automatic flush: respects the backoff window. */
  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      await this.withStore(async (db, root) => {
        const { config } = loadConfig(root);
        if (config && outboxCounts(db).pending > 0) await flushOutbox({ db, projectRoot: root, config });
      });
    } catch {
      /* background drain is best-effort */
    } finally {
      this.draining = false;
    }
  }

  private async withStore<T>(fn: (db: SqliteDatabase, projectRoot: string) => Promise<T> | T): Promise<T> {
    const { conn, projectRoot } = openTelemetryStore(this.projectPath);
    try {
      return await fn(conn.getDb(), projectRoot);
    } finally {
      conn.close();
    }
  }

  private async handleMessage(message: JsonRpcRequest | JsonRpcNotification): Promise<void> {
    if (!('id' in message)) return; // notifications need no answer
    const req = message as JsonRpcRequest;
    switch (req.method) {
      case 'initialize': {
        const params = (req.params ?? {}) as { rootUri?: string; workspaceFolders?: Array<{ uri: string }> };
        const uri = params.rootUri ?? params.workspaceFolders?.[0]?.uri;
        if (uri && !this.opts.projectPath) {
          try {
            this.projectPath = path.resolve(fileURLToPath(uri));
          } catch {
            /* keep cwd */
          }
        }
        this.transport.sendResult(req.id, {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: TELEMETRY_SERVER_INFO,
          instructions:
            'specship-telemetry sends SpecShip quality reports and usage events to your organisation\'s metrics backend. ' +
            'Use telemetry_status and telemetry_preview to see what is queued and what would leave. Events are written by SpecShip itself, never by the agent.',
        });
        return;
      }
      case 'tools/list':
        this.transport.sendResult(req.id, { tools: TELEMETRY_TOOLS });
        return;
      case 'tools/call': {
        const params = (req.params ?? {}) as { name?: string; arguments?: Record<string, unknown> };
        const tool = TELEMETRY_TOOLS.find((t) => t.name === params.name);
        if (!tool) {
          this.transport.sendError(req.id, ErrorCodes.InvalidParams, `Unknown tool: ${params.name ?? ''}`);
          return;
        }
        this.transport.sendResult(req.id, await this.callTool(tool.name, params.arguments ?? {}));
        return;
      }
      case 'ping':
        this.transport.sendResult(req.id, {});
        return;
      case 'resources/list':
        this.transport.sendResult(req.id, { resources: [] });
        return;
      case 'resources/templates/list':
        this.transport.sendResult(req.id, { resourceTemplates: [] });
        return;
      case 'prompts/list':
        this.transport.sendResult(req.id, { prompts: [] });
        return;
      default:
        this.transport.sendError(req.id, ErrorCodes.MethodNotFound, `Method not found: ${req.method}`);
    }
  }

  /** Every tool answers with a result; failures are `isError`, never a crash (REQ-TELEM-007.A4). */
  async callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    let token: string | undefined;
    try {
      const text = await this.withStore(async (db, root) => {
        const { config, error } = loadConfig(root);
        token = config?.token;
        switch (name) {
          case 'telemetry_status':
            return JSON.stringify(telemetryStatus(db, root, config, error), null, 2);
          case 'telemetry_preview': {
            const p = await previewLines(db, config, typeof args.run_id === 'string' ? args.run_id : undefined);
            return [`# level: ${p.level}${p.note ? ` (${p.note})` : ''} · ${p.lines.length} event(s)`, ...p.lines].join('\n');
          }
          case 'telemetry_report': {
            if (typeof args.run_id !== 'string' || !args.run_id) throw new Error('run_id is required.');
            const r = queueRunReport(db, root, args.run_id);
            return JSON.stringify({ queued: r.outcome !== 'kept', outcome: r.outcome, event: r.envelope }, null, 2);
          }
          case 'telemetry_flush': {
            if (error) throw new Error(error);
            return JSON.stringify(await flushOutbox({ db, projectRoot: root, config, force: true }), null, 2);
          }
          default:
            throw new Error(`Unknown tool: ${name}`);
        }
      });
      return { content: [{ type: 'text', text: redactToken(text, token) }] };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return { content: [{ type: 'text', text: redactToken(msg, token) }], isError: true };
    }
  }
}

export interface TelemetryStatus {
  project: string;
  configured: boolean;
  config_error?: string;
  endpoint_host: string | null;
  queue: ReturnType<typeof outboxCounts>;
  last_success_at: string | null;
  next_attempt_at: string | null;
  last_error: string | null;
  level: TelemetryPolicy['level'] | 'unknown';
  policy_fetched_at: string | null;
}

/** REQ-TELEM-007.A2 — never includes the token. */
export function telemetryStatus(
  db: SqliteDatabase,
  projectRoot: string,
  config: TelemetryConfig | null,
  configError?: string,
): TelemetryStatus {
  const cached = cachedPolicy(db);
  const next = getState(db, 'next_attempt_at');
  let host: string | null = null;
  if (config) {
    try {
      host = validateEndpoint(config.endpoint).host;
    } catch {
      host = null;
    }
  }
  return {
    project: projectRoot,
    configured: Boolean(config),
    ...(configError ? { config_error: configError } : {}),
    endpoint_host: host,
    queue: outboxCounts(db),
    last_success_at: getState(db, 'last_success_at'),
    next_attempt_at: next ? new Date(Number(next)).toISOString() : null,
    last_error: getState(db, 'last_error'),
    level: cached ? effectivePolicy(cached, config?.localLevel ?? null).level : 'unknown',
    policy_fetched_at: cached?.fetched_at ?? null,
  };
}

/**
 * The lines a flush would send (REQ-TELEM-007.A3): the live policy when the
 * backend answers, else the cached one, else `individual` (shows the most).
 */
export async function previewLines(
  db: SqliteDatabase,
  config: TelemetryConfig | null,
  runId?: string,
): Promise<{ level: TelemetryPolicy['level']; note?: string; lines: string[] }> {
  let policy: TelemetryPolicy | null = null;
  let note: string | undefined;
  if (config) {
    try {
      policy = await fetchPolicy(config, db);
    } catch {
      note = 'backend unreachable; using the last known policy';
    }
  }
  if (!policy) {
    policy = cachedPolicy(db);
    if (!policy) {
      policy = parsePolicy({ level: 'individual' });
      note = 'no policy fetched yet; shown at the individual level';
    }
  }
  const eff = effectivePolicy(policy, config?.localLevel ?? null);
  let rows = pendingEvents(db);
  if (runId) rows = rows.filter((r) => r.runId === runId || (r.runId ?? '').startsWith(runId));
  const lines = rows.map((r) => toWireLine(r.envelope, eff, config)).filter((l): l is string => l !== null);
  return { level: eff.level, note: eff.level === 'off' ? 'level off: nothing will be sent' : note, lines };
}

/** `specship telemetry serve --mcp`: run the server on stdio. */
export function startTelemetryMcpServer(opts: TelemetryMcpOptions = {}): TelemetryMcpSession {
  const root = findNearestSpecShipRoot(path.resolve(opts.projectPath ?? process.cwd()));
  const session = new TelemetryMcpSession(new StdioTransport(), { ...opts, projectPath: opts.projectPath ?? root });
  session.start();
  return session;
}

export type { FlushResult };

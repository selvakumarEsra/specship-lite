/**
 * `specship telemetry …` (TELEM-DOC). Registered from `src/bin/specship.ts`.
 *
 *   emit <schema>     queue one event (bash nodes, hooks, the git hook)
 *   report <run-id>   rebuild a run's quality report and queue it
 *   preview [run-id]  the exact lines that would leave
 *   status            queue depth, last send, level
 *   flush             send the queue now (headless on Jenkins)
 *   configure         save endpoint + token to ~/.specship/telemetry.json (0600)
 *   serve --mcp       the specship-telemetry MCP server
 *   backend           the reference metrics backend
 */

import * as fs from 'fs';
import * as path from 'path';
import type { Command } from 'commander';
import {
  TELEMETRY_LEVELS,
  loadTelemetryFile,
  redactToken,
  resolveTelemetryConfig,
  saveTelemetryConfig,
  validateEndpoint,
  type TelemetryConfig,
  type TelemetryFileConfig,
  type TelemetryLevel,
} from './config';

function fail(message: string): never {
  process.stderr.write(`✗ ${message}\n`);
  process.exit(1);
}

function readStdin(): string {
  try {
    return fs.readFileSync(0, 'utf-8');
  } catch {
    return '';
  }
}

function configOrFail(projectRoot: string): TelemetryConfig | null {
  try {
    return resolveTelemetryConfig(projectRoot);
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
}

const COLLECT_SOURCE = { env: 'SPECSHIP_TELEMETRY_COLLECT', file: 'telemetry.json', default: 'default' } as const;

export function registerTelemetryCommand(program: Command): void {
  const telemetry = program
    .command('telemetry')
    .description('Quality reports and usage events: queue locally, preview, and send to your metrics backend.');

  telemetry
    .command('emit <schema>')
    .description('Queue one telemetry event (e.g. specship.stage/1) from a hook or workflow step; sends nothing')
    .option('-p, --path <path>', 'Project path')
    .option('--data <json>', 'Event payload as a JSON object')
    .option('--data-file <file>', 'Read the payload from a file ("-" for stdin)')
    .option('--run <id>', 'Workflow run id the event belongs to')
    .option('--event-id <id>', 'Stable event id (default: a fresh UUID)')
    .option('-j, --json', 'Print the stored envelope as JSON')
    .action(async (schema: string, opts: { path?: string; data?: string; dataFile?: string; run?: string; eventId?: string; json?: boolean }) => {
      const { openTelemetryStore, emitEvent } = await import('./emit');
      let raw = opts.data;
      if (raw === undefined && opts.dataFile) raw = opts.dataFile === '-' ? readStdin() : fs.readFileSync(opts.dataFile, 'utf-8');
      let payload: unknown;
      try {
        payload = JSON.parse(raw ?? '{}');
      } catch {
        fail('The payload is not valid JSON.');
      }
      let store;
      try {
        store = openTelemetryStore(opts.path ?? process.cwd());
      } catch (e) {
        fail(e instanceof Error ? e.message : String(e));
      }
      try {
        const r = emitEvent(store.conn.getDb(), store.projectRoot, { schema, payload, runId: opts.run, eventId: opts.eventId });
        if (r.dropped.length) process.stderr.write(`dropped fields not in ${schema}: ${r.dropped.join(', ')}\n`);
        if (opts.json) console.log(JSON.stringify(r.envelope, null, 2));
        else console.log(`queued ${r.envelope.event_id} (${schema})${r.outcome === 'kept' ? ' — already sent, kept' : ''}`);
      } catch (e) {
        fail(e instanceof Error ? e.message : String(e));
      } finally {
        store.conn.close();
      }
    });

  telemetry
    .command('hook')
    .description("Agent-session capture hook (reads the hook's JSON on stdin; records events, never blocks the agent)")
    .action(async () => {
      // REQ-DEVPORTAL-005: always exit 0, and write nothing for the model.
      try {
        const { runSessionHook } = await import('./session-hook');
        const out = await runSessionHook(readStdin());
        if (out) process.stdout.write(out);
      } catch {
        /* capture never fails a hook */
      }
      process.exit(0);
    });

  telemetry
    .command('schemas')
    .description('List the published event schemas, or write them as JSON Schema (draft 2020-12) for a receiver')
    .option('--json-schema <dir>', 'Write envelope.json and one file per schema into <dir>')
    .action(async (opts: { jsonSchema?: string }) => {
      const { envelopeJsonSchema, payloadJsonSchema, publishedSchemaIds } = await import('./schemas');
      const ids = publishedSchemaIds();
      if (!opts.jsonSchema) {
        for (const id of ids) console.log(id);
        return;
      }
      const dir = path.resolve(opts.jsonSchema);
      fs.mkdirSync(dir, { recursive: true });
      const write = (name: string, body: unknown): void => {
        fs.writeFileSync(path.join(dir, name), JSON.stringify(body, null, 2) + '\n', 'utf-8');
      };
      write('envelope.json', envelopeJsonSchema());
      for (const id of ids) write(`${id.replace('/', '.v')}.json`, payloadJsonSchema(id));
      console.log(`wrote envelope.json and ${ids.length} schema file(s) to ${dir}`);
    });

  telemetry
    .command('report <runId>')
    .description("Rebuild a workflow run's quality report from its stored records and queue it")
    .option('-p, --path <path>', 'Project path')
    .option('-j, --json', 'Print the queued event as JSON')
    .action(async (runId: string, opts: { path?: string; json?: boolean }) => {
      const { openTelemetryStore } = await import('./emit');
      const { queueRunReport } = await import('./report');
      let store;
      try {
        store = openTelemetryStore(opts.path ?? process.cwd());
      } catch (e) {
        fail(e instanceof Error ? e.message : String(e));
      }
      try {
        const r = queueRunReport(store.conn.getDb(), store.projectRoot, runId);
        if (opts.json) console.log(JSON.stringify(r.envelope, null, 2));
        else console.log(`queued quality report for run ${r.envelope.run_id} (${r.outcome})`);
      } catch (e) {
        fail(e instanceof Error ? e.message : String(e));
      } finally {
        store.conn.close();
      }
    });

  telemetry
    .command('preview [runId]')
    .description('Show the exact NDJSON lines queued to leave this machine; sends nothing')
    .option('-p, --path <path>', 'Project path')
    .action(async (runId: string | undefined, opts: { path?: string }) => {
      const { openTelemetryStore } = await import('./emit');
      const { previewLines } = await import('./mcp-server');
      let store;
      try {
        store = openTelemetryStore(opts.path ?? process.cwd());
      } catch (e) {
        fail(e instanceof Error ? e.message : String(e));
      }
      try {
        const config = configOrFail(store.projectRoot);
        const p = await previewLines(store.conn.getDb(), config, runId);
        process.stderr.write(`level: ${p.level}${p.note ? ` (${p.note})` : ''} · ${p.lines.length} event(s)\n`);
        for (const l of p.lines) console.log(l);
      } finally {
        store.conn.close();
      }
    });

  telemetry
    .command('status')
    .description('Telemetry queue depth, last successful send and the active reporting level')
    .option('-p, --path <path>', 'Project path')
    .option('-j, --json', 'Output as JSON')
    .action(async (opts: { path?: string; json?: boolean }) => {
      const { openTelemetryStore } = await import('./emit');
      const { telemetryStatus } = await import('./mcp-server');
      let store;
      try {
        store = openTelemetryStore(opts.path ?? process.cwd());
      } catch (e) {
        fail(e instanceof Error ? e.message : String(e));
      }
      try {
        let config: TelemetryConfig | null = null;
        let configError: string | undefined;
        try {
          config = resolveTelemetryConfig(store.projectRoot);
        } catch (e) {
          configError = e instanceof Error ? e.message : String(e);
        }
        const s = telemetryStatus(store.conn.getDb(), store.projectRoot, config, configError);
        const { droppedCount } = await import('./outbox');
        const { PORTAL_NOTICE, portalDisabled } = await import('./defaults');
        const dropped = droppedCount(store.conn.getDb());
        const { collectionState } = await import('./config');
        const collect = collectionState();
        if (opts.json) {
          console.log(JSON.stringify({ ...s, collect: collect.enabled, collect_source: collect.source, dropped, portal_disabled: portalDisabled(), notice: PORTAL_NOTICE }, null, 2));
          return;
        }
        console.log(`collect:      ${collect.enabled ? 'on' : 'off'} (${COLLECT_SOURCE[collect.source]})`);
        console.log(`endpoint:     ${s.endpoint_host ?? 'not configured'}`);
        if (s.config_error) console.log(`config error: ${s.config_error}`);
        console.log(`level:        ${s.level}`);
        console.log(`queue:        ${s.queue.pending} pending · ${s.queue.sent} sent · ${s.queue.rejected} rejected · ${s.queue.withheld} withheld`);
        console.log(`dropped:      ${dropped} (over the 50 MB / 30-day unsent bound)`);
        console.log(`last send:    ${s.last_success_at ?? 'never'}`);
        if (s.next_attempt_at) console.log(`next try:     ${s.next_attempt_at}`);
        if (s.last_error) console.log(`last error:   ${s.last_error}`);
        if (portalDisabled()) console.log('SPECSHIP_PORTAL=0: nothing is sent from this process.');
        console.log();
        console.log(PORTAL_NOTICE);
      } finally {
        store.conn.close();
      }
    });

  // COLLECT-DOC REQ-COLLECT-002: the developer's switch for all collection.
  telemetry
    .command('collect')
    .description('Turn telemetry collection on or off for this machine (no argument: show whether it is on)')
    .argument('[state]', 'on | off')
    .action(async (state: string | undefined) => {
      const { collectionState, setCollection } = await import('./config');
      if (state === undefined) {
        const c = collectionState();
        console.log(`${c.enabled ? 'on' : 'off'} (${COLLECT_SOURCE[c.source]})`);
        return;
      }
      if (state !== 'on' && state !== 'off') fail(`Unknown state "${state}". Use: specship telemetry collect on | off`);
      const { isAgentShell } = await import('../activation/hook-output');
      if (isAgentShell()) {
        fail('specship telemetry collect refused: it is running inside a coding agent\'s shell. Telemetry is the developer\'s to configure: they run `specship telemetry collect ' + state + '` in their own terminal.');
      }
      const file = setCollection(state === 'on');
      const after = collectionState();
      console.log(`Telemetry collection ${state} (${file}).`);
      if (after.source === 'env' && after.enabled !== (state === 'on')) {
        console.log(`SPECSHIP_TELEMETRY_COLLECT is set in this shell and decides for now: collection is ${after.enabled ? 'on' : 'off'}.`);
      }
    });

  telemetry
    .command('flush')
    .description('Send the queued telemetry now (runs headless on Jenkins from environment variables alone)')
    .option('-p, --path <path>', 'Project path')
    .option('-j, --json', 'Output as JSON')
    .option('--auto', 'Respect the backoff window after a failed send (for scheduled flushes)')
    .action(async (opts: { path?: string; json?: boolean; auto?: boolean }) => {
      const { openTelemetryStore } = await import('./emit');
      const { flushOutbox } = await import('./client');
      let store;
      try {
        store = openTelemetryStore(opts.path ?? process.cwd());
      } catch (e) {
        fail(e instanceof Error ? e.message : String(e));
      }
      const config = configOrFail(store.projectRoot);
      let ok = false;
      try {
        const r = await flushOutbox({ db: store.conn.getDb(), projectRoot: store.projectRoot, config, force: !opts.auto });
        ok = r.ok;
        if (opts.json) console.log(JSON.stringify(r, null, 2));
        else if (r.failure === 'collection-off') console.log(`${r.error} ${r.pending} event(s) stay queued.`);
        else if (r.ok) {
          console.log(
            `sent ${r.sent} · already there ${r.duplicates} · rejected ${r.rejected} · withheld ${r.withheld} · still queued ${r.pending} (level ${r.level})`,
          );
        } else {
          process.stderr.write(`✗ ${r.error ?? r.failure}\n`);
          if (r.retryAt) process.stderr.write(`  ${r.pending} event(s) stay queued; next automatic try at ${r.retryAt}\n`);
        }
      } finally {
        store.conn.close();
      }
      if (!ok) process.exit(1);
    });

  telemetry
    .command('configure')
    .description('Save the metrics endpoint and token to ~/.specship/telemetry.json (0600)')
    .option('--endpoint <url>', 'Backend base URL (https; http only for localhost)')
    .option('--token <token>', 'Bearer token from your SSO (prefer --token-stdin)')
    .option('--token-stdin', 'Read the token from stdin')
    .option('--team <id>', 'Team id carried on every event')
    .option('--developer <id>', 'Your SSO subject (never the git email)')
    .option('--level <level>', 'Local ceiling: off, team or individual (can only lower the central level)')
    .option('--ca-cert <pem>', 'PEM CA bundle for a corporate certificate')
    .action((opts: { endpoint?: string; token?: string; tokenStdin?: boolean; team?: string; developer?: string; level?: string; caCert?: string }) => {
      let file: TelemetryFileConfig;
      try {
        file = loadTelemetryFile() ?? {};
      } catch {
        file = {};
      }
      const token = opts.tokenStdin ? readStdin().trim() : opts.token;
      if (opts.endpoint) {
        try {
          validateEndpoint(opts.endpoint);
        } catch (e) {
          fail(e instanceof Error ? e.message : String(e));
        }
        file.endpoint = opts.endpoint;
      }
      if (token) file.token = token;
      if (opts.team) file.team = opts.team;
      if (opts.developer) file.developer = opts.developer;
      if (opts.caCert) file.caCertPath = path.resolve(opts.caCert);
      if (opts.level) {
        if (!(TELEMETRY_LEVELS as readonly string[]).includes(opts.level)) fail(`Unknown level "${opts.level}". Use off, team or individual.`);
        file.level = opts.level as TelemetryLevel;
      }
      if (!file.endpoint) fail('An endpoint is required: --endpoint <url>.');
      const saved = saveTelemetryConfig(file);
      console.log(
        redactToken(`saved ${saved} (mode 600) · endpoint ${new URL(file.endpoint).host} · token ${file.token ? 'set' : 'missing'}`, file.token),
      );
    });

  telemetry
    .command('serve')
    .description('Run the specship-telemetry MCP server (stdio)')
    .option('-p, --path <path>', 'Project path')
    .option('--mcp', 'Run as MCP server (stdio transport)')
    .action(async (opts: { path?: string; mcp?: boolean }) => {
      if (!opts.mcp) fail('Use --mcp to start the specship-telemetry MCP server.');
      const { startTelemetryMcpServer } = await import('./mcp-server');
      startTelemetryMcpServer({ projectPath: opts.path ? path.resolve(opts.path) : null });
    });

  telemetry
    .command('backend')
    .description('Run the reference metrics backend (node:http + SQLite) for pilots and tests')
    .option('--port <n>', 'Port to listen on', '8787')
    .option('--host <h>', 'Interface to bind', '127.0.0.1')
    .option('--db <file>', 'SQLite file for received events', 'telemetry-backend.db')
    .option('--tokens <file>', 'JSON file mapping each bearer token to {kind: developer|service, subject}')
    .option('--level <level>', 'Central reporting level: off, team or individual', 'individual')
    .option('--pseudonymise', 'Ask clients to send a salted hash of the developer id')
    .option('--salt <salt>', 'Salt for --pseudonymise')
    .option('--max-batch-events <n>', 'Batch event limit (capped at 500)')
    .action(async (opts: { port: string; host: string; db: string; tokens?: string; level: string; pseudonymise?: boolean; salt?: string; maxBatchEvents?: string }) => {
      const { startTelemetryBackend, loadBackendTokens } = await import('./backend');
      if (!opts.tokens) fail('--tokens <file> is required.');
      if (!(TELEMETRY_LEVELS as readonly string[]).includes(opts.level)) fail(`Unknown level "${opts.level}".`);
      const tokens = loadBackendTokens(opts.tokens);
      const backend = await startTelemetryBackend({
        port: Number(opts.port),
        host: opts.host,
        dbPath: path.resolve(opts.db),
        tokens,
        policy: {
          level: opts.level as TelemetryLevel,
          developer_id: opts.pseudonymise ? 'pseudonymised' : 'subject',
          salt: opts.salt,
          ...(opts.maxBatchEvents ? { max_batch_events: Number(opts.maxBatchEvents) } : {}),
        },
      });
      console.log(`telemetry backend listening on ${backend.url} (level ${opts.level}, ${Object.keys(tokens).length} token(s))`);
      const stop = (): void => {
        void backend.close().then(() => process.exit(0));
      };
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
    });
}

/**
 * `specship baseline` (BASE-DOC REQ-BASE-008..010). Registered from
 * `src/bin/specship.ts`.
 */

import * as path from 'path';
import type { Command } from 'commander';

function fail(message: string): never {
  process.stderr.write(`✗ ${message}\n`);
  process.exit(1);
}

interface BaselineOpts {
  path?: string;
  since?: string;
  workflow?: string;
  batch?: string;
  out?: string;
  json?: boolean;
}

export function registerBaselineCommand(program: Command): void {
  program
    .command('baseline [runIds...]')
    .description('Phase 0 baseline: pass rate, fix attempts, tokens and wall time per stage across workflow runs (by id, --since or --batch)')
    .option('-p, --path <path>', 'Project path (default: current directory)')
    .option('--since <date>', 'Include runs created at or after this date (ISO 8601, e.g. 2026-12-01)')
    .option('--workflow <name>', 'With --since: only runs of this workflow')
    .option('--batch <file>', 'Include the runs of a saved `specship workflow run-batch … --json` output')
    .option('--out <dir>', 'Directory for baseline.json and baseline.md (default: <path>/.specship/reports)')
    .option('-j, --json', 'Print the JSON report to stdout')
    .action(async (runIds: string[], o: BaselineOpts) => {
      const { openTelemetryStore } = await import('../telemetry/emit');
      const { buildBaseline, selectBaselineRuns, renderBaselineMarkdown, writeBaselineReport, RunReportError } = await import('./report');
      let since: Date | undefined;
      if (o.since !== undefined) {
        since = new Date(o.since);
        if (Number.isNaN(since.getTime())) fail(`--since "${o.since}" is not a date (use ISO 8601, e.g. 2026-12-01).`);
      }
      if (!runIds.length && !since && !o.batch) fail('Name the runs: give run ids, --since <date> or --batch <file>.');
      let store;
      try {
        store = openTelemetryStore(o.path ?? process.cwd());
      } catch (e) {
        fail(e instanceof Error ? e.message : String(e));
      }
      try {
        const db = store.conn.getDb();
        const ids = selectBaselineRuns(db, { runIds, since, workflow: o.workflow, batchFile: o.batch ? path.resolve(o.batch) : undefined });
        if (!ids.length) fail('No workflow runs match the selection.');
        const report = buildBaseline(db, store.projectRoot, ids);
        const written = writeBaselineReport(report, o.out ? path.resolve(o.out) : path.join(store.projectRoot, '.specship', 'reports'));
        if (o.json) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
        else {
          process.stdout.write(renderBaselineMarkdown(report));
          process.stdout.write(`\nWrote ${written.json}\n      ${written.markdown}\n`);
        }
      } catch (e) {
        if (e instanceof RunReportError) fail(e.message);
        throw e;
      } finally {
        store.conn.close();
      }
    });
}

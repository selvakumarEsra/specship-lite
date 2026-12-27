/**
 * `specship nexus …` (BASE-DOC REQ-BASE-004, REQ-BASE-005). Registered from
 * `src/bin/specship.ts`.
 *
 *   connect   save the Nexus base URL, repositories and credential (0600)
 *   audit     check the lockfile and the test tooling against Nexus
 */

import * as path from 'path';
import type { Command } from 'commander';

function fail(message: string): never {
  process.stderr.write(`✗ ${message}\n`);
  process.exit(1);
}

interface ConnectOpts {
  baseUrl?: string;
  user?: string;
  token?: string;
  npm?: string;
  maven?: string;
  pypi?: string;
  go?: string;
  caCert?: string;
  insecureTls?: boolean;
  timeoutMs?: string;
}

interface AuditOpts {
  path?: string;
  lockfile?: string;
  tooling?: string;
  out?: string;
  json?: boolean;
  failOnGaps?: boolean;
  concurrency?: string;
}

export function registerNexusCommand(program: Command): void {
  const nexus = program
    .command('nexus')
    .description('Phase 0 Nexus audit: check every package the build needs, and each language\'s test tooling, against the curated Nexus.');

  nexus
    .command('connect')
    .description('Save the Nexus base URL, repositories and credential to ~/.specship/nexus.json (mode 0600)')
    .option('--base-url <url>', 'Nexus base URL, e.g. https://nexus.example.com')
    .option('--user <user>', 'User for HTTP Basic auth (omit to send the token as a Bearer token)')
    .option('--token <token>', 'Password or user token')
    .option('--npm <repo>', 'npm repository: a path under the base URL (repository/npm-group) or a URL on its host')
    .option('--maven <repo>', 'Maven repository')
    .option('--pypi <repo>', 'PyPI repository (its root; the audit reads <repo>/simple/)')
    .option('--go <repo>', 'Go proxy repository')
    .option('--ca-cert <pem>', 'Corporate CA bundle')
    .option('--insecure-tls', 'Skip TLS verification for Nexus requests only')
    .option('--timeout-ms <n>', 'Per-request time limit')
    .action(async (o: ConnectOpts) => {
      const { saveNexusConfig, resolveNexusSettings, NEXUS_ECOSYSTEMS, repositoryUrl } = await import('./config');
      const repositories = { npm: o.npm, maven: o.maven, pypi: o.pypi, go: o.go };
      const file = saveNexusConfig({
        baseUrl: o.baseUrl,
        user: o.user,
        token: o.token,
        repositories,
        caCertPath: o.caCert,
        insecureTls: o.insecureTls ? true : undefined,
        timeoutMs: o.timeoutMs !== undefined ? Number(o.timeoutMs) : undefined,
      });
      const s = resolveNexusSettings();
      process.stdout.write(`✓ Saved ${file} (mode 0600)\n`);
      process.stdout.write(`  base URL: ${s.baseUrl ?? '(none)'}\n  auth: ${s.token ? (s.user ? `basic as ${s.user}` : 'bearer token') : 'anonymous'}\n`);
      for (const eco of NEXUS_ECOSYSTEMS) {
        const r = repositoryUrl(s, eco);
        process.stdout.write(`  ${eco}: ${'url' in r ? r.url : `— ${r.error}`}\n`);
      }
    });

  nexus
    .command('audit')
    .description('Check every package-lock.json entry and the test tooling list against Nexus; report available / missing / unchecked')
    .option('-p, --path <path>', 'Project path (default: current directory)')
    .option('--lockfile <file>', 'Lockfile to read (default: <path>/package-lock.json)')
    .option('--tooling <file>', 'Tooling list (default: the packaged nexus-tooling.json)')
    .option('--out <dir>', 'Directory for nexus-audit.json and nexus-audit.md (default: <path>/.specship/reports)')
    .option('-j, --json', 'Print the JSON report to stdout')
    .option('--fail-on-gaps', 'Exit 1 when any item is missing or unchecked')
    .option('--concurrency <n>', 'Concurrent requests (default 8)')
    .action(async (o: AuditOpts) => {
      const { resolveNexusSettings, NexusConfigError } = await import('./config');
      const { buildInventory, defaultToolingPath, InventoryError } = await import('./inventory');
      const { runNexusAudit, writeNexusAuditReport, renderNexusAuditMarkdown, auditHasGaps } = await import('./audit');
      const root = path.resolve(o.path ?? process.cwd());
      const lockfile = path.resolve(root, o.lockfile ?? 'package-lock.json');
      const tooling = path.resolve(o.tooling ?? defaultToolingPath());
      let settings;
      let items;
      try {
        settings = resolveNexusSettings();
        items = buildInventory(lockfile, tooling);
      } catch (e) {
        if (e instanceof NexusConfigError || e instanceof InventoryError) fail(e.message);
        throw e;
      }
      const concurrency = o.concurrency !== undefined ? Number(o.concurrency) : undefined;
      if (concurrency !== undefined && (!Number.isInteger(concurrency) || concurrency < 1)) fail('--concurrency must be a positive integer');
      const report = await runNexusAudit({ settings, items, lockfile, tooling, concurrency });
      const written = writeNexusAuditReport(report, o.out ? path.resolve(o.out) : path.join(root, '.specship', 'reports'));
      if (o.json) {
        process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      } else {
        process.stdout.write(renderNexusAuditMarkdown(report));
        process.stdout.write(`\nWrote ${written.json}\n      ${written.markdown}\n`);
      }
      if (o.failOnGaps && auditHasGaps(report)) process.exit(1);
    });
}

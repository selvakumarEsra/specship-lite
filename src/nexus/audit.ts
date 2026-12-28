/**
 * `specship nexus audit` (BASE-DOC REQ-BASE-005): check the inventory against
 * the configured Nexus repositories and report each item as available,
 * missing (an onboarding request) or unchecked, with the reason.
 */

import * as fs from 'fs';
import * as path from 'path';
import { ConnectorHttp } from '../connectors/http';
import { ConnectorError } from '../connectors/types';
import { NEXUS_ECOSYSTEMS, nexusAuthHeader, repositoryUrl, type NexusEcosystem, type NexusSettings } from './config';
import { checkItem, type ItemStatus, type NpmMetadataCache } from './check';
import type { AuditItem } from './inventory';

export interface AuditedItem extends AuditItem {
  status: ItemStatus;
  reason?: string;
}

export interface NexusAuditReport {
  schema: 'specship.nexus-audit/1';
  generatedAt: string;
  lockfile: string;
  tooling: string;
  /** The repository URL per ecosystem, or the reason it is not used. Never a credential. */
  repositories: Record<NexusEcosystem, { url?: string; note?: string }>;
  summary: Record<ItemStatus, number> & { total: number; byEcosystem: Record<NexusEcosystem, Record<ItemStatus, number>> };
  items: AuditedItem[];
}

export interface NexusAuditOptions {
  settings: NexusSettings;
  items: AuditItem[];
  lockfile: string;
  tooling: string;
  /** Concurrent requests (default 8). */
  concurrency?: number;
  now?: Date;
}

async function mapPool<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  });
  await Promise.all(workers);
  return out;
}

/** Run the audit. Never throws for a network or HTTP failure: those items are `unchecked`. */
export async function runNexusAudit(opts: NexusAuditOptions): Promise<NexusAuditReport> {
  const { settings } = opts;
  const auth = nexusAuthHeader(settings);
  const secrets = [settings.token, auth?.replace(/^(Basic|Bearer)\s+/, '')].filter((s): s is string => !!s);
  const repositories = {} as NexusAuditReport['repositories'];
  const clients = new Map<NexusEcosystem, ConnectorHttp | { error: string }>();
  for (const eco of NEXUS_ECOSYSTEMS) {
    const r = repositoryUrl(settings, eco);
    if ('error' in r) {
      repositories[eco] = { note: r.error };
      clients.set(eco, r);
      continue;
    }
    repositories[eco] = { url: r.url };
    try {
      clients.set(
        eco,
        new ConnectorHttp({
          system: 'Nexus',
          baseUrl: r.url,
          authHeader: auth ?? '',
          secrets,
          caCertPath: settings.caCertPath,
          insecureTls: settings.insecureTls,
          timeoutMs: settings.timeoutMs,
        }),
      );
    } catch (e) {
      const error = e instanceof ConnectorError || e instanceof Error ? e.message : String(e);
      repositories[eco] = { url: r.url, note: error };
      clients.set(eco, { error });
    }
  }

  const npmCache: NpmMetadataCache = new Map();
  const items = await mapPool(opts.items, opts.concurrency ?? 8, async (item): Promise<AuditedItem> => {
    const client = clients.get(item.ecosystem)!;
    if (!(client instanceof ConnectorHttp)) return { ...item, status: 'unchecked', reason: client.error };
    const outcome = await checkItem(item, client, npmCache);
    return { ...item, ...outcome };
  });

  const empty = (): Record<ItemStatus, number> => ({ available: 0, missing: 0, unchecked: 0 });
  const byEcosystem = Object.fromEntries(NEXUS_ECOSYSTEMS.map((e) => [e, empty()])) as Record<NexusEcosystem, Record<ItemStatus, number>>;
  const totals = empty();
  for (const i of items) {
    totals[i.status]++;
    byEcosystem[i.ecosystem][i.status]++;
  }
  return {
    schema: 'specship.nexus-audit/1',
    generatedAt: (opts.now ?? new Date()).toISOString(),
    lockfile: opts.lockfile,
    tooling: opts.tooling,
    repositories,
    summary: { ...totals, total: items.length, byEcosystem },
    items,
  };
}

function label(i: AuditedItem): string {
  const tags = [i.source === 'tooling' ? `${i.language ?? 'tooling'}${i.tool ? `: ${i.tool}` : ''}` : null, i.dev ? 'dev' : null, i.optional ? 'optional' : null].filter(Boolean);
  return `\`${i.ecosystem} ${i.name}@${i.version}\`${tags.length ? ` (${tags.join(', ')})` : ''}`;
}

/** The Markdown report: counts, onboarding requests, unchecked items. */
export function renderNexusAuditMarkdown(r: NexusAuditReport): string {
  const lines: string[] = [];
  lines.push('# Nexus audit', '');
  lines.push(`Generated ${r.generatedAt} from \`${r.lockfile}\` and \`${r.tooling}\`.`, '');
  // Nexus is optional (REQ-BASE-005.A4): say so plainly when none is set up.
  if (NEXUS_ECOSYSTEMS.every((eco) => !r.repositories[eco].url)) {
    lines.push('**Nexus is not configured, so nothing was checked.** Nexus is optional; set it up with `specship nexus connect` and run the audit again.', '');
  }
  lines.push('| Ecosystem | Repository | Available | Missing | Unchecked |', '| --- | --- | --- | --- | --- |');
  for (const eco of NEXUS_ECOSYSTEMS) {
    const c = r.summary.byEcosystem[eco];
    const repo = r.repositories[eco];
    lines.push(`| ${eco} | ${repo.url ?? `— ${repo.note ?? ''}`} | ${c.available} | ${c.missing} | ${c.unchecked} |`);
  }
  lines.push(`| **all** | | **${r.summary.available}** | **${r.summary.missing}** | **${r.summary.unchecked}** |`, '');

  const missing = r.items.filter((i) => i.status === 'missing');
  lines.push(`## Onboarding requests (${missing.length})`, '');
  if (missing.length === 0) lines.push(r.summary.available > 0 ? 'Nexus holds every checked item.' : 'No item was checked, so there is nothing to request.');
  for (const i of missing) lines.push(`- ${label(i)} — ${i.reason ?? 'missing'}`);
  lines.push('');

  const unchecked = r.items.filter((i) => i.status === 'unchecked');
  lines.push(`## Unchecked (${unchecked.length})`, '');
  if (unchecked.length === 0) lines.push('Every item was checked.');
  else lines.push('Nothing is known about these items; fix the reason and run the audit again.', '');
  for (const i of unchecked) lines.push(`- ${label(i)} — ${i.reason ?? 'unchecked'}`);
  lines.push('');
  return lines.join('\n');
}

/** Write `nexus-audit.json` and `nexus-audit.md` into `dir`. */
export function writeNexusAuditReport(r: NexusAuditReport, dir: string): { json: string; markdown: string } {
  fs.mkdirSync(dir, { recursive: true });
  const json = path.join(dir, 'nexus-audit.json');
  const markdown = path.join(dir, 'nexus-audit.md');
  fs.writeFileSync(json, `${JSON.stringify(r, null, 2)}\n`);
  fs.writeFileSync(markdown, renderNexusAuditMarkdown(r));
  return { json, markdown };
}

/** True when `--fail-on-gaps` should fail: any item missing or unchecked. */
export function auditHasGaps(r: NexusAuditReport): boolean {
  return r.summary.missing > 0 || r.summary.unchecked > 0;
}

/**
 * What the Nexus audit checks (BASE-DOC REQ-BASE-001, REQ-BASE-002): every
 * package entry of `package-lock.json` — runtime and dev, since CI installs
 * both — plus the reviewed per-language test tooling in `nexus-tooling.json`.
 */

import * as fs from 'fs';
import * as path from 'path';
import { NEXUS_ECOSYSTEMS, type NexusEcosystem } from './config';

export interface AuditItem {
  ecosystem: NexusEcosystem;
  /** npm name, Maven `group:artifact`, PyPI project or Go module path. */
  name: string;
  version: string;
  source: 'lockfile' | 'tooling';
  /** Tooling items: the language and the tool's display name. */
  language?: string;
  tool?: string;
  /** Lockfile items: needed only for development / only on some platforms. */
  dev?: boolean;
  optional?: boolean;
}

export class InventoryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InventoryError';
  }
}

/** The packaged tooling list (repo root in a checkout, package root when installed). */
export function defaultToolingPath(): string {
  return path.resolve(__dirname, '..', '..', 'nexus-tooling.json');
}

/** An exact version: no range operator, wildcard, tag or `latest`. */
const EXACT_VERSION = /^v?\d+(\.\d+)*([.-][0-9A-Za-z.+-]+)?$/;

/**
 * Read and validate a tooling file (REQ-BASE-001.A2). An unknown ecosystem, a
 * missing name or version, or a non-exact version is refused naming the entry.
 */
export function loadToolingList(file: string = defaultToolingPath()): AuditItem[] {
  let doc: unknown;
  try {
    doc = JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch (e) {
    throw new InventoryError(`Could not read the tooling list ${file}: ${e instanceof Error ? e.message : String(e)}`);
  }
  const tools = (doc as { tools?: unknown })?.tools;
  if (!Array.isArray(tools)) throw new InventoryError(`The tooling list ${file} has no "tools" array.`);
  return tools.map((raw, i) => {
    const t = (raw ?? {}) as Record<string, unknown>;
    const label = `${file} entry ${i + 1}${typeof t.name === 'string' ? ` (${t.name})` : ''}`;
    if (typeof t.ecosystem !== 'string' || !(NEXUS_ECOSYSTEMS as readonly string[]).includes(t.ecosystem)) {
      throw new InventoryError(`${label}: unknown ecosystem "${String(t.ecosystem)}" — use one of ${NEXUS_ECOSYSTEMS.join(', ')}.`);
    }
    if (typeof t.name !== 'string' || !t.name.trim()) throw new InventoryError(`${label}: missing name.`);
    if (t.ecosystem === 'maven' && !/^[^:\s]+:[^:\s]+$/.test(t.name)) {
      throw new InventoryError(`${label}: a Maven name must be group:artifact.`);
    }
    if (typeof t.version !== 'string' || !t.version.trim()) throw new InventoryError(`${label}: missing version.`);
    if (!EXACT_VERSION.test(t.version.trim()) || /^latest$/i.test(t.version)) {
      throw new InventoryError(`${label}: version "${t.version}" is not an exact version — pin it.`);
    }
    return {
      ecosystem: t.ecosystem as NexusEcosystem,
      name: t.name.trim(),
      version: t.version.trim(),
      source: 'tooling' as const,
      language: typeof t.language === 'string' ? t.language : undefined,
      tool: typeof t.tool === 'string' ? t.tool : undefined,
    };
  });
}

interface LockEntry {
  name?: string;
  version?: string;
  link?: boolean;
  dev?: boolean;
  optional?: boolean;
  devOptional?: boolean;
  dependencies?: Record<string, LockEntry>;
}

/** The package name of a lockfile `packages` key: its last `node_modules/` segment. */
function nameFromPath(key: string): string | null {
  const i = key.lastIndexOf('node_modules/');
  if (i < 0) return null; // the root or a workspace folder, not an installed package
  return key.slice(i + 'node_modules/'.length) || null;
}

/** npm writes an alias's version as `npm:<real>@<version>`. */
function unalias(name: string, version: string): { name: string; version: string } {
  const m = /^npm:(@?[^@]+)@(.+)$/.exec(version);
  return m ? { name: m[1]!, version: m[2]! } : { name, version };
}

/**
 * Every installed package version in a lockfile (REQ-BASE-002.A1/A2),
 * de-duplicated by name and version. The root entry and workspace links are
 * not packages. An entry is dev (or optional) only if every copy of it is.
 */
export function readLockfilePackages(lockfilePath: string): AuditItem[] {
  let lock: { lockfileVersion?: number; packages?: Record<string, LockEntry>; dependencies?: Record<string, LockEntry> };
  try {
    lock = JSON.parse(fs.readFileSync(lockfilePath, 'utf-8'));
  } catch (e) {
    throw new InventoryError(`Could not read the lockfile ${lockfilePath}: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!lock || typeof lock !== 'object' || (!lock.packages && !lock.dependencies)) {
    throw new InventoryError(`${lockfilePath} is not an npm lockfile (no "packages" or "dependencies").`);
  }
  const seen = new Map<string, AuditItem>();
  const add = (rawName: string, entry: LockEntry): void => {
    if (entry.link || typeof entry.version !== 'string' || !entry.version) return;
    const { name, version } = unalias(entry.name ?? rawName, entry.version);
    if (/^(file|link|git\+?|github|https?):/.test(version)) return; // not a registry package
    const key = `${name}@${version}`;
    const dev = Boolean(entry.dev || entry.devOptional);
    const optional = Boolean(entry.optional || entry.devOptional);
    const prior = seen.get(key);
    if (prior) {
      prior.dev = prior.dev && dev;
      prior.optional = prior.optional && optional;
      return;
    }
    seen.set(key, { ecosystem: 'npm', name, version, source: 'lockfile', dev, optional });
  };
  if (lock.packages) {
    for (const [key, entry] of Object.entries(lock.packages)) {
      const name = nameFromPath(key);
      if (name && entry && typeof entry === 'object') add(name, entry);
    }
  } else {
    const walk = (deps: Record<string, LockEntry>): void => {
      for (const [name, entry] of Object.entries(deps)) {
        if (!entry || typeof entry !== 'object') continue;
        add(name, entry);
        if (entry.dependencies) walk(entry.dependencies);
      }
    };
    walk(lock.dependencies!);
  }
  return [...seen.values()].sort((a, b) => (a.name === b.name ? a.version.localeCompare(b.version) : a.name.localeCompare(b.name)));
}

/** The lockfile packages followed by the tooling items (REQ-BASE-002.A3). */
export function buildInventory(lockfilePath: string, toolingPath: string = defaultToolingPath()): AuditItem[] {
  return [...readLockfilePackages(lockfilePath), ...loadToolingList(toolingPath)];
}

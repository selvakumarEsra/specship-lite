/**
 * One availability check per item, with each format's standard API
 * (BASE-DOC REQ-BASE-003):
 *
 *   npm    GET <repo>/<name>                  registry metadata → versions[v]
 *   maven  GET <repo>/<g/r/o/u/p>/<a>/<v>/<a>-<v>.pom
 *   pypi   GET <repo>/simple/<normalized>/    → a file link for that version
 *   go     GET <repo>/<escaped module>/@v/<v>.info
 *
 * 2xx with the version → available; 404 (410 for Go) or a version the
 * metadata lacks → missing; anything else → unchecked, because nothing is
 * known about the package.
 */

import { ConnectorHttp } from '../connectors/http';
import { ConnectorError } from '../connectors/types';
import type { NexusEcosystem } from './config';
import type { AuditItem } from './inventory';

export type ItemStatus = 'available' | 'missing' | 'unchecked';

export interface CheckOutcome {
  status: ItemStatus;
  reason?: string;
}

/** Maven repository layout path of an artifact's POM. */
export function mavenPomPath(coordinates: string, version: string): string {
  const [group, artifact] = coordinates.split(':');
  if (!group || !artifact) throw new Error(`Maven coordinates must be group:artifact (got "${coordinates}")`);
  return `${group.split('.').join('/')}/${artifact}/${version}/${artifact}-${version}.pom`;
}

/** PEP 503 name normalisation. */
export function normalizePypiName(name: string): string {
  return name.toLowerCase().replace(/[-_.]+/g, '-');
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Whether a PEP 503 simple page links a file of `name` at `version`: a wheel
 * (`name-version-…whl`) or a source archive (`name-version.tar.gz`, `.zip`).
 * The project name in a filename may use `-`, `_` or `.` and any case.
 */
export function pypiHasVersion(html: string, name: string, version: string): boolean {
  const namePattern = normalizePypiName(name).split('-').map(escapeRegExp).join('[-_.]+');
  const re = new RegExp(`^${namePattern}-${escapeRegExp(version)}(-.+\\.whl|\\.tar\\.gz|\\.tar\\.bz2|\\.zip|\\.tgz)$`, 'i');
  for (const m of html.matchAll(/<a\b[^>]*>([^<]*)<\/a>/gi)) {
    if (re.test(m[1]!.trim())) return true;
  }
  for (const m of html.matchAll(/href="([^"#]+)/gi)) {
    const file = decodeURIComponent(m[1]!.split('/').pop() ?? '');
    if (re.test(file)) return true;
  }
  return false;
}

/** GOPROXY case-encoding: each upper-case letter becomes `!` + its lower case. */
export function escapeGoModulePath(modulePath: string): string {
  return modulePath.replace(/[A-Z]/g, (c) => `!${c.toLowerCase()}`);
}

/** The inverse of {@link escapeGoModulePath}. */
export function unescapeGoModulePath(escaped: string): string {
  return escaped.replace(/!([a-z])/g, (_m, c: string) => c.toUpperCase());
}

/** An npm name as the registry URL segment: `@scope/name` → `@scope%2fname`. */
export function npmMetadataPath(name: string): string {
  if (!name.startsWith('@')) return encodeURIComponent(name);
  const [scope, pkg] = name.slice(1).split('/');
  // The npm client's own spelling: `@scope%2fname`.
  return `@${encodeURIComponent(scope ?? '')}%2f${encodeURIComponent(pkg ?? '')}`;
}

/** The request target for an item under its repository URL. */
export function itemRequestPath(item: AuditItem): string {
  switch (item.ecosystem) {
    case 'npm':
      return npmMetadataPath(item.name);
    case 'maven':
      return mavenPomPath(item.name, item.version);
    case 'pypi':
      return `simple/${normalizePypiName(item.name)}/`;
    case 'go':
      return `${escapeGoModulePath(item.name)}/@v/${escapeGoModulePath(item.version)}.info`;
  }
}

/** The status of a failed request: absent → missing, anything else → unchecked. */
function fromError(ecosystem: NexusEcosystem, err: unknown, http: ConnectorHttp): CheckOutcome {
  if (err instanceof ConnectorError) {
    if (err.status === 404 || (ecosystem === 'go' && err.status === 410)) {
      return { status: 'missing', reason: `not in the repository (HTTP ${err.status})` };
    }
    const detail = err.kind === 'http' && err.status ? `HTTP ${err.status}` : err.kind;
    return { status: 'unchecked', reason: http.redact(`${detail}: ${err.message}`) };
  }
  const msg = err instanceof Error ? err.message : String(err);
  return { status: 'unchecked', reason: http.redact(`error: ${msg}`) };
}

const ACCEPT: Record<NexusEcosystem, string> = {
  npm: 'application/json',
  maven: '*/*',
  pypi: 'text/html',
  go: 'application/json',
};

/**
 * Per-audit cache of npm metadata: one request serves every version of a
 * name (REQ-BASE-003.A1). Holds the promise so concurrent checks share it.
 */
export type NpmMetadataCache = Map<string, Promise<{ versions: string[]; latest?: string } | CheckOutcome>>;

function semverKey(v: string): number[] {
  return v.replace(/^v/, '').split(/[.+-]/).map((p) => (/^\d+$/.test(p) ? Number(p) : -1));
}

function newest(versions: string[]): string | undefined {
  const stable = versions.filter((v) => /^\d+\.\d+\.\d+$/.test(v));
  const pool = stable.length ? stable : versions;
  return [...pool].sort((a, b) => {
    const ka = semverKey(a);
    const kb = semverKey(b);
    for (let i = 0; i < Math.max(ka.length, kb.length); i++) {
      const d = (ka[i] ?? 0) - (kb[i] ?? 0);
      if (d) return d;
    }
    return 0;
  }).pop();
}

/** Check one item against its repository. Never throws. */
export async function checkItem(
  item: AuditItem,
  http: ConnectorHttp,
  npmCache: NpmMetadataCache = new Map(),
): Promise<CheckOutcome> {
  const target = itemRequestPath(item);
  const headers = { Accept: ACCEPT[item.ecosystem] };
  try {
    if (item.ecosystem === 'npm') {
      let pending = npmCache.get(item.name);
      if (!pending) {
        pending = (async () => {
          try {
            const res = await http.request('GET', target, { headers });
            const doc = http.parseJson<{ versions?: Record<string, unknown>; 'dist-tags'?: Record<string, string> }>(res);
            return { versions: Object.keys(doc.versions ?? {}), latest: doc['dist-tags']?.latest };
          } catch (err) {
            return fromError('npm', err, http);
          }
        })();
        npmCache.set(item.name, pending);
      }
      const meta = await pending;
      if ('status' in meta) return meta;
      if (meta.versions.includes(item.version)) return { status: 'available' };
      const held = meta.latest ?? newest(meta.versions);
      return {
        status: 'missing',
        reason: meta.versions.length
          ? `version ${item.version} not held (newest held: ${held ?? meta.versions[meta.versions.length - 1]})`
          : 'the package is listed but holds no versions',
      };
    }
    const res = await http.request('GET', target, { headers });
    if (item.ecosystem === 'pypi') {
      return pypiHasVersion(res.text, item.name, item.version)
        ? { status: 'available' }
        : { status: 'missing', reason: `version ${item.version} not on the simple index page` };
    }
    return { status: 'available' };
  } catch (err) {
    return fromError(item.ecosystem, err, http);
  }
}

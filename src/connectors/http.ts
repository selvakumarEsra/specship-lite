/**
 * The one guarded transport every connector uses (CONN-DOC, REQ-CONN-001).
 *
 * Copies the hard parts of the Jira client (`src/jira/client.ts`):
 *  - host lock: every request URL is resolved against the configured base URL
 *    and refused unless its scheme, host and port match it;
 *  - redirects are refused, never followed, so the Authorization header is
 *    never replayed to another host;
 *  - corporate TLS: a custom CA bundle or the insecure opt-in, scoped to this
 *    connector's requests only;
 *  - honest failure: every error is a `ConnectorError` with a kind, and no
 *    message carries a credential (`redactSecret`).
 *
 * Built on `node:http` / `node:https` only (REQ-LITE-001), so one transport
 * carries the TLS options and the time limit on every path.
 */

import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import { ConnectorError } from './types';

/** Default per-request time limit. */
export const DEFAULT_TIMEOUT_MS = 20_000;

/**
 * Non-ASCII mask: a printable-ASCII token can never occur inside it or across
 * its edges, so one replacement pass removes every occurrence (REQ-CONN-001.P2).
 */
const MASK = '•••';

/**
 * Remove every occurrence of each secret from `text`. Secrets shorter than
 * four characters are ignored (they would mask ordinary words, and no real
 * token is that short).
 */
export function redactSecret(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const s of secrets) {
    if (!s || s.length < 4) continue;
    out = out.split(s).join(MASK);
  }
  return out;
}

export type ResolvedUrl = { refused: false; url: string } | { refused: true; reason: string };

/**
 * Resolve a request target against the base URL (REQ-CONN-001.A3, .P1).
 *
 * A relative target is appended to the base URL's path (so a context path like
 * `/bitbucket` is kept). An absolute target — a Jenkins `Location` header, a
 * link from a response body — is accepted only when its origin equals the
 * base URL's. The final URL is always re-parsed and its origin compared, so no
 * spelling (`//evil`, `@evil`, backslashes, `..`) can leave the host.
 */
export function resolveRequestUrl(baseUrl: string, target: string): ResolvedUrl {
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    return { refused: true, reason: `invalid base URL` };
  }
  if (base.protocol !== 'http:' && base.protocol !== 'https:') {
    return { refused: true, reason: `unsupported scheme ${base.protocol}` };
  }
  let candidate: string;
  if (/^[a-z][a-z0-9+.-]*:/i.test(target)) {
    candidate = target; // absolute URL: must be same-origin
  } else {
    const root = base.origin + base.pathname.replace(/\/+$/, '');
    candidate = root + (target.startsWith('/') ? target : `/${target}`);
  }
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { refused: true, reason: 'unparseable request URL' };
  }
  if (parsed.origin !== base.origin) {
    return { refused: true, reason: `request to ${parsed.protocol}//${parsed.host} is outside the configured host ${base.host}` };
  }
  return { refused: false, url: parsed.toString() };
}

export interface ConnectorHttpOptions {
  /** Display name used in messages, e.g. `Bitbucket Data Center`. */
  system: string;
  baseUrl: string;
  /** The full Authorization header value; empty for anonymous access. Never logged. */
  authHeader: string;
  /** Raw secrets to scrub from every message (token, basic-auth blob). */
  secrets: readonly string[];
  caCertPath?: string;
  insecureTls?: boolean;
  timeoutMs?: number;
}

export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  text: string;
  json<T = any>(): T;
}

export interface RequestOptions {
  /** JSON body (sets Content-Type). */
  json?: unknown;
  /** Form-encoded body. */
  form?: Record<string, string>;
  headers?: Record<string, string>;
}

export class ConnectorHttp {
  readonly system: string;
  readonly baseUrl: string;
  readonly host: string;
  private readonly authHeader: string;
  private readonly secrets: string[];
  private readonly ca?: Buffer;
  private readonly rejectUnauthorized: boolean;
  private readonly timeoutMs: number;

  constructor(opts: ConnectorHttpOptions) {
    this.system = opts.system;
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    let parsed: URL;
    try {
      parsed = new URL(this.baseUrl);
    } catch {
      throw new ConnectorError('config', `Invalid ${opts.system} base URL: ${opts.baseUrl}`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new ConnectorError('config', `${opts.system} base URL must be http or https`);
    }
    this.host = parsed.host;
    this.authHeader = opts.authHeader;
    // The header itself and its credential part are both scrubbed.
    const headerSecret = opts.authHeader.replace(/^(Bearer|Basic)\s+/i, '');
    this.secrets = [...opts.secrets, headerSecret].filter((s) => !!s);
    if (opts.caCertPath) {
      try {
        this.ca = fs.readFileSync(opts.caCertPath);
      } catch {
        throw new ConnectorError('config', `Could not read the ${opts.system} CA certificate at ${opts.caCertPath}.`);
      }
    }
    this.rejectUnauthorized = !opts.insecureTls;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  /** Scrub this connector's secrets from a message. */
  redact(text: string): string {
    return redactSecret(text, this.secrets);
  }

  async getJson<T = any>(target: string): Promise<T> {
    const res = await this.request('GET', target);
    return this.parseJson<T>(res);
  }

  parseJson<T>(res: HttpResponse): T {
    try {
      return res.json<T>();
    } catch {
      throw new ConnectorError('protocol', `${this.system} at ${this.host} returned a non-JSON response.`, res.status);
    }
  }

  /**
   * The single chokepoint: host lock, redirect refusal, status → kind, time
   * limit. Resolves with the response on 2xx; rejects with a ConnectorError
   * otherwise.
   */
  async request(method: string, target: string, opts: RequestOptions = {}): Promise<HttpResponse> {
    const resolved = resolveRequestUrl(this.baseUrl, target);
    if (resolved.refused) {
      throw new ConnectorError('redirect', `${this.system}: refused — ${resolved.reason}.`);
    }
    const url = new URL(resolved.url);
    const headers: Record<string, string> = {
      // An empty header means anonymous access (BASE-DOC REQ-BASE-004.A2).
      ...(this.authHeader ? { Authorization: this.authHeader } : {}),
      Accept: 'application/json',
      ...(opts.headers ?? {}),
    };
    let body: string | undefined;
    if (opts.json !== undefined) {
      body = JSON.stringify(opts.json);
      headers['Content-Type'] = 'application/json';
    } else if (opts.form) {
      body = new URLSearchParams(opts.form).toString();
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
    }
    if (body !== undefined) headers['Content-Length'] = String(Buffer.byteLength(body));

    const res = await this.send(url, method, headers, body);

    if (res.status >= 300 && res.status < 400) {
      throw new ConnectorError('redirect', `${this.system} at ${this.host} returned a redirect (HTTP ${res.status}); refusing to follow it.`, res.status);
    }
    if (res.status === 401) {
      throw new ConnectorError('auth', `${this.system} rejected the credentials (HTTP 401). Check the token with "specship connect".`, 401);
    }
    if (res.status === 403) {
      throw new ConnectorError('permission', `${this.system} denied the request (HTTP 403): the token lacks a permission this call needs.`, 403);
    }
    if (res.status === 404) {
      throw new ConnectorError('not-found', `${this.system} at ${this.host} has no ${url.pathname} (HTTP 404), or the token cannot see it.`, 404);
    }
    if (res.status === 409) {
      throw new ConnectorError('conflict', this.redact(`${this.system} reported a conflict (HTTP 409).${detailOf(res.text)}`), 409);
    }
    if (res.status < 200 || res.status >= 300) {
      throw new ConnectorError('http', this.redact(`${this.system} at ${this.host} returned HTTP ${res.status}.${detailOf(res.text)}`), res.status);
    }
    return res;
  }

  private send(url: URL, method: string, headers: Record<string, string>, body?: string): Promise<HttpResponse> {
    const mod = url.protocol === 'https:' ? https : http;
    const tlsOpts = url.protocol === 'https:' ? { ca: this.ca, rejectUnauthorized: this.rejectUnauthorized } : {};
    return new Promise((resolve, reject) => {
      let settled = false;
      const fail = (err: ConnectorError): void => {
        if (settled) return;
        settled = true;
        reject(err);
      };
      const req = mod.request(url, { method, headers, ...tlsOpts }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('error', (e) => fail(this.networkError(e)));
        res.on('end', () => {
          if (settled) return;
          settled = true;
          const text = Buffer.concat(chunks).toString('utf-8');
          const hdrs: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers)) {
            if (typeof v === 'string') hdrs[k.toLowerCase()] = v;
            else if (Array.isArray(v)) hdrs[k.toLowerCase()] = v.join(', ');
          }
          resolve({ status: res.statusCode ?? 0, headers: hdrs, text, json: () => JSON.parse(text) });
        });
      });
      req.setTimeout(this.timeoutMs, () => {
        fail(new ConnectorError('timeout', `${this.system} at ${this.host} did not answer within ${this.timeoutMs} ms.`));
        req.destroy();
      });
      req.on('error', (e) => fail(this.networkError(e)));
      if (body !== undefined) req.write(body);
      req.end();
    });
  }

  private networkError(err: Error): ConnectorError {
    const code = (err as NodeJS.ErrnoException).code ?? '';
    const tls = /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|TLS|SSL/i.test(code + err.message);
    const hint = tls
      ? ` A corporate or self-signed certificate: point SPECSHIP_${envKey(this.system)}_CA_CERT at your CA bundle (or "specship connect --ca-cert <pem>").`
      : '';
    return new ConnectorError('network', this.redact(`Could not reach ${this.system} at ${this.host}: ${err.message}${code && !err.message.includes(code) ? ` (${code})` : ''}.${hint}`));
  }
}

function envKey(system: string): string {
  if (/bitbucket/i.test(system)) return 'BITBUCKET';
  if (/jenkins/i.test(system)) return 'JENKINS';
  if (/sonar/i.test(system)) return 'SONARQUBE';
  return system.toUpperCase().replace(/[^A-Z]/g, '_');
}

/** A short, bounded detail from an error body (the system's own message). */
function detailOf(text: string): string {
  if (!text) return '';
  let msg = '';
  try {
    const body = JSON.parse(text);
    const errors = Array.isArray(body?.errors) ? body.errors : [];
    msg = errors
      .map((e: any) => (typeof e?.message === 'string' ? e.message : typeof e?.msg === 'string' ? e.msg : ''))
      .filter(Boolean)
      .join(' | ');
    if (!msg && typeof body?.message === 'string') msg = body.message;
  } catch {
    msg = '';
  }
  if (!msg) return '';
  return ` ${msg.length > 300 ? `${msg.slice(0, 299)}…` : msg}`;
}

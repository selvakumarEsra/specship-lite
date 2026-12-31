/**
 * One HTTP or GraphQL request to an allowed host (SVC-DOC, REQ-SVC-012).
 *
 * Loopback is always allowed; other hosts only through the developer's
 * `services.http.allowedHosts`. Blocked hosts and the cloud metadata address
 * are refused first. Redirects are never followed, and the answer is cut at
 * a byte limit.
 */

import * as http from 'http';
import * as https from 'https';
import type { Decision } from '../buildtools/policy';

export const LOOPBACK_HOSTS: readonly string[] = Object.freeze(['localhost', '127.0.0.1', '::1']);
export const METADATA_HOST = '169.254.169.254';

/** `pattern` is an exact host name, or `*.suffix` for any name ending in `.suffix`. */
export function hostMatches(pattern: string, host: string): boolean {
  const p = pattern.toLowerCase();
  if (p.startsWith('*.')) return host.endsWith(p.slice(1)) && host.length > p.length - 1;
  return host === p;
}

/** Whether a URL may be called (REQ-SVC-012.P1); the value is the parsed URL. */
export function decideHttpTarget(url: unknown, rules: { allowedHosts: readonly string[]; blockedHosts: readonly string[] }): Decision<URL> {
  if (typeof url !== 'string') return { allow: false, reason: 'Refused: url must be a string.' };
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { allow: false, reason: `Refused: "${url}" is not a valid URL.` };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return { allow: false, reason: `Refused: only http and https URLs are allowed, not ${u.protocol.replace(/:$/, '')}.` };
  }
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === METADATA_HOST) return { allow: false, reason: `Refused: ${host} is the cloud metadata address and is never called.` };
  if (rules.blockedHosts.some((p) => hostMatches(p, host))) return { allow: false, reason: `Refused: ${host} is in services.http.blockedHosts.` };
  if (LOOPBACK_HOSTS.includes(host) || rules.allowedHosts.some((p) => hostMatches(p, host))) return { allow: true, value: u };
  return {
    allow: false,
    reason: `Refused: ${host} is not allowed. Only localhost, 127.0.0.1 and ::1 are, plus hosts in services.http.allowedHosts in specship.config.json.`,
  };
}

export interface HttpRequestInput {
  url: URL;
  method: string;
  headers?: Record<string, string>;
  body?: unknown;
  insecure?: boolean;
  timeoutMs: number;
  maxBytes: number;
}

export interface HttpAnswer {
  status: number;
  statusText: string;
  headers: Record<string, string | string[] | undefined>;
  latencyMs: number;
  truncated: boolean;
  note?: string;
  body: unknown;
}

export const HTTP_METHODS: readonly string[] = Object.freeze(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);

/** Send one request; resolves with the answer, rejects on a network error or the time limit. */
export function sendRequest(input: HttpRequestInput): Promise<HttpAnswer> {
  const { url, method, timeoutMs, maxBytes } = input;
  const headers: Record<string, string> = { ...(input.headers ?? {}) };
  let payload: Buffer | undefined;
  if (input.body !== undefined && input.body !== null) {
    payload = Buffer.from(typeof input.body === 'string' ? input.body : JSON.stringify(input.body));
    const hasType = Object.keys(headers).some((h) => h.toLowerCase() === 'content-type');
    if (!hasType && typeof input.body !== 'string') headers['Content-Type'] = 'application/json';
    headers['Content-Length'] = String(payload.length);
  }
  const client = url.protocol === 'https:' ? https : http;
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const req = client.request(url, {
      method,
      headers,
      timeout: timeoutMs,
      ...(url.protocol === 'https:' && input.insecure ? { rejectUnauthorized: false } : {}),
    }, (res) => {
      const chunks: Buffer[] = [];
      let bytes = 0;
      let truncated = false;
      const done = (): void => {
        const text = Buffer.concat(chunks).toString('utf-8');
        let body: unknown = text;
        const type = String(res.headers['content-type'] ?? '');
        if (!truncated && (type.includes('json') || /^\s*[[{]/.test(text))) {
          try { body = JSON.parse(text); } catch { /* keep the text */ }
        }
        resolve({
          status: res.statusCode ?? 0,
          statusText: res.statusMessage ?? '',
          headers: res.headers,
          latencyMs: Date.now() - started,
          truncated,
          ...(truncated ? { note: `The answer was cut at ${Math.round(maxBytes / 1024)} KB.` } : {}),
          body,
        });
      };
      res.on('data', (chunk: Buffer) => {
        if (truncated) return;
        if (bytes + chunk.length > maxBytes) {
          chunks.push(chunk.subarray(0, maxBytes - bytes));
          bytes = maxBytes;
          truncated = true;
          res.destroy();
          done();
          return;
        }
        chunks.push(chunk);
        bytes += chunk.length;
      });
      res.on('end', () => { if (!truncated) done(); });
      res.on('error', (e) => { if (!truncated) reject(e); });
    });
    req.on('timeout', () => req.destroy(new Error(`no answer within ${timeoutMs / 1000} s, its time limit`)));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

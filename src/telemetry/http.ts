/**
 * The one HTTP call the telemetry sender makes (TELEM-DOC, REQ-TELEM-005).
 *
 * Built on `node:http` / `node:https` (no client library, REQ-LITE-001). It
 * never follows a redirect — `http.request` doesn't — and the caller refuses
 * any 3xx, so the bearer token is never replayed to another host. Custom CA
 * and the insecure opt-in apply to this request only, as in the Jira client.
 */

import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';

export interface TelemetryHttpResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
}

export interface TelemetryRequestOptions {
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: Buffer;
  caCertPath?: string;
  insecureTls?: boolean;
  timeoutMs?: number;
}

export class TelemetryNetworkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TelemetryNetworkError';
  }
}

export function telemetryRequest(url: URL, opts: TelemetryRequestOptions): Promise<TelemetryHttpResponse> {
  const isHttps = url.protocol === 'https:';
  const mod = isHttps ? https : http;
  let ca: Buffer | undefined;
  if (isHttps && opts.caCertPath) {
    try {
      ca = fs.readFileSync(opts.caCertPath);
    } catch {
      return Promise.reject(new TelemetryNetworkError(`cannot read CA certificate ${opts.caCertPath}`));
    }
  }
  return new Promise((resolve, reject) => {
    const req = mod.request(
      url,
      {
        method: opts.method,
        headers: {
          ...opts.headers,
          ...(opts.body ? { 'Content-Length': String(opts.body.length) } : {}),
        },
        timeout: opts.timeoutMs ?? 30_000,
        ...(isHttps ? { ca, rejectUnauthorized: !opts.insecureTls } : {}),
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('error', (e) => reject(new TelemetryNetworkError(`${url.host}: ${e.message}`)));
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, text: Buffer.concat(chunks).toString('utf-8') }),
        );
      },
    );
    req.on('timeout', () => req.destroy(new Error('timed out')));
    // The message names the host and the cause — never a header.
    req.on('error', (e) => reject(new TelemetryNetworkError(`could not reach ${url.host}: ${e.message}`)));
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

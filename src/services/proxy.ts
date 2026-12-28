/**
 * Frontend proxy targets against the backend port (SVC-DOC, REQ-SVC-013).
 *
 * Reads the proxy routes of a Vite config or an Angular `proxy.conf.json` as
 * text, so a rewrite changes only the digits of a port and leaves every other
 * character of the file as it was.
 */

import * as fs from 'fs';
import * as path from 'path';

export const VITE_CONFIGS: readonly string[] = Object.freeze(['ts', 'js', 'mjs', 'mts', 'cjs', 'cts'].map((e) => `vite.config.${e}`));
export const ANGULAR_PROXY = 'proxy.conf.json';

/** The proxy configuration file of a frontend folder, or null. */
export function findProxyConfig(folder: string): string | null {
  for (const name of [...VITE_CONFIGS, ANGULAR_PROXY]) {
    const p = path.join(folder, name);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

export interface ProxyTarget {
  route: string;
  target: string;
  host: string;
  /** The explicit port, or null when the URL has none. */
  port: number | null;
  /** Whether the host is localhost or 127.0.0.1. */
  local: boolean;
  /** Start and end offsets of the port digits in the text (both -1 when there is no port). */
  portStart: number;
  portEnd: number;
}

// '/route': 'http://host:port'   or   '/route': { ... target: 'http://host:port' ... }
// in Vite (single or double quotes) and in JSON ("target").
const ENTRY = /(['"])(\^?\/[^'"\n]*)\1\s*:\s*(?:\{[^{}]*?(['"]?)target\3\s*:\s*)?(['"])(https?:\/\/[^'"\s]+)\4/g;
const URL_HOST = /^https?:\/\/(\[[^\]]+\]|[^/:?#]+)(?::(\d+))?/;

/** Every proxy route whose target is an http(s) URL, in file order. */
export function findProxyTargets(text: string): ProxyTarget[] {
  const out: ProxyTarget[] = [];
  for (const m of text.matchAll(ENTRY)) {
    const target = m[5]!;
    const targetAt = m.index! + m[0].length - 1 - target.length;
    const u = URL_HOST.exec(target);
    if (!u) continue;
    const host = u[1]!.toLowerCase();
    const port = u[2] ? Number(u[2]) : null;
    const portStart = u[2] ? targetAt + u[0].length - u[2].length : -1;
    out.push({ route: m[2]!, target, host, port, local: host === 'localhost' || host === '127.0.0.1', portStart, portEnd: portStart === -1 ? -1 : portStart + u[2]!.length });
  }
  return out;
}

/**
 * Set every localhost and 127.0.0.1 target with an explicit port to
 * `targetPort`, changing only those digits (REQ-SVC-013.P1, .P2).
 */
export function alignProxyPorts(text: string, targetPort: number): { text: string; changed: { route: string; from: number; to: number }[] } {
  const mismatched = findProxyTargets(text).filter((t) => t.local && t.port !== null && t.port !== targetPort);
  let out = text;
  for (const t of [...mismatched].reverse()) out = out.slice(0, t.portStart) + String(targetPort) + out.slice(t.portEnd);
  return { text: out, changed: mismatched.map((t) => ({ route: t.route, from: t.port!, to: targetPort })) };
}

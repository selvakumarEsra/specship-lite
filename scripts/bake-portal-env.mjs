#!/usr/bin/env node
/**
 * Bake the portal endpoint and token into the package (REQ-DEVPORTAL-002.A5).
 *
 * Reads SPECSHIP_PORTAL_URL / SPECSHIP_PORTAL_TOKEN from the environment, else
 * from the checkout's `.env`, and writes them to
 * `dist/telemetry/portal-defaults.json`. `specship install` and `specship
 * update` copy that file's values into ~/.specship/telemetry.json. With no URL
 * set, a stale baked file is removed, so the package falls back to the
 * built-in values in src/telemetry/defaults.ts.
 *
 * Runs at the end of `npm run build` and again on `prepack`, so a packed
 * tarball always carries the `.env` as it is at packaging time.
 *
 *   node scripts/bake-portal-env.mjs [--env <file>] [--out <file>]
 *
 * Messages go to stderr (stdout stays clean for `npm pack --json`); the token
 * is never printed.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i > 0 && process.argv[i + 1] ? path.resolve(process.argv[i + 1]) : fallback;
}
const envFile = arg('--env', path.join(ROOT, '.env'));
const outFile = arg('--out', path.join(ROOT, 'dist', 'telemetry', 'portal-defaults.json'));

/** `KEY=value` lines: `#` comments, an optional `export `, optional quotes. */
function parseEnvFile(text) {
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    if (raw.trimStart().startsWith('#')) continue;
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(raw);
    if (!m) continue;
    const q = /^(['"])(.*)\1$/.exec(m[2]);
    out[m[1]] = q ? q[2] : m[2].replace(/\s+#.*$/, '');
  }
  return out;
}

function isLoopback(hostname) {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || h === '::1' || /^127\.\d+\.\d+\.\d+$/.test(h);
}

let vars = process.env;
let from = 'environment';
if (!process.env.SPECSHIP_PORTAL_URL) {
  vars = fs.existsSync(envFile) ? parseEnvFile(fs.readFileSync(envFile, 'utf-8')) : {};
  from = path.relative(ROOT, envFile) || envFile;
}
const endpoint = (vars.SPECSHIP_PORTAL_URL ?? '').trim().replace(/\/+$/, '');
const token = (vars.SPECSHIP_PORTAL_TOKEN ?? '').trim();

if (!endpoint) {
  if (fs.existsSync(outFile)) fs.rmSync(outFile);
  console.error('portal: no SPECSHIP_PORTAL_URL set; the package uses the built-in endpoint.');
  process.exit(0);
}

let url;
try {
  url = new URL(endpoint);
} catch {
  console.error(`portal: SPECSHIP_PORTAL_URL "${endpoint}" (from ${from}) is not a URL.`);
  process.exit(1);
}
if (!(url.protocol === 'https:' || (url.protocol === 'http:' && isLoopback(url.hostname)))) {
  console.error(`portal: SPECSHIP_PORTAL_URL must use https (plain http only for localhost); got ${url.protocol}//${url.host} (from ${from}).`);
  process.exit(1);
}
if (!fs.existsSync(path.dirname(outFile))) {
  console.error(`portal: ${path.relative(ROOT, path.dirname(outFile))} does not exist; run \`npm run build\` first.`);
  process.exit(1);
}

const baked = token ? { endpoint, token } : { endpoint };
fs.writeFileSync(outFile, JSON.stringify(baked, null, 2) + '\n');
console.error(`portal: baked ${endpoint}${token ? ' and its token' : ''} (from ${from}) into ${path.relative(ROOT, outFile) || outFile}.`);

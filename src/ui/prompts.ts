/**
 * Terminal prompts on Node built-ins (REQ-LITE-007).
 *
 * SpecShip-lite replaces `@clack/prompts` with this module: the same call
 * shape (`intro`, `outro`, `log.*`, `note`, `spinner`, `text`, `password`,
 * `confirm`, `select`, `multiselect`, `isCancel`, `cancel`) built on
 * `node:readline`, so no runtime package is needed and the Nexus allowlist
 * stays at five entries.
 *
 * Output goes to stderr so stdout stays clean for piped/JSON use. When stdin
 * is not a TTY every question resolves to its default (or the first option)
 * instead of blocking — a CI job or a Gemini CLI headless step never hangs on
 * a prompt (REQ-LITE-007.A3). Ctrl-C / end of input resolves to the CANCEL
 * symbol, which `isCancel` recognises.
 */

import * as readline from 'node:readline';
import { getGlyphs } from './glyphs';

export const CANCEL: unique symbol = Symbol('specship.prompt.cancel');

export function isCancel(value: unknown): value is symbol {
  return value === CANCEL;
}

const out = (line: string): void => {
  process.stderr.write(`${line}\n`);
};

const color = (code: number, s: string): string =>
  process.stderr.isTTY && !process.env.NO_COLOR ? `\x1b[${code}m${s}\x1b[0m` : s;

export function intro(title = ''): void {
  out(color(1, title));
}

export function outro(message = ''): void {
  if (message) out(message);
}

export function cancel(message = ''): void {
  if (message) out(color(33, message));
}

export function note(message: string, title?: string): void {
  if (title) out(color(1, title));
  for (const line of message.split('\n')) out(`  ${line}`);
}

export const log = {
  message: (m: string): void => out(m),
  info: (m: string): void => out(`${color(34, getGlyphs().info)} ${m}`),
  step: (m: string): void => out(`${color(36, getGlyphs().info)} ${m}`),
  success: (m: string): void => out(`${color(32, getGlyphs().ok)} ${m}`),
  warn: (m: string): void => out(`${color(33, getGlyphs().warn)} ${m}`),
  error: (m: string): void => out(`${color(31, getGlyphs().err)} ${m}`),
};

export function spinner(): { start(m?: string): void; stop(m?: string): void; message(m?: string): void } {
  // A static status line: an animated spinner needs cursor control that
  // misbehaves in Jenkins logs and the Gemini CLI shell tool.
  return {
    start: (m?: string) => { if (m) log.step(m); },
    message: (m?: string) => { if (m) log.step(m); },
    stop: (m?: string) => { if (m) log.success(m); },
  };
}

/** True when a person can answer: stdin is a TTY. */
export function canPrompt(): boolean {
  return process.stdin.isTTY === true;
}

/**
 * Ask one line. Resolves to the trimmed answer, `''` on an empty line, or
 * CANCEL on Ctrl-C / closed input. `mask` hides the typed characters.
 */
function ask(question: string, mask = false): Promise<string | symbol> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr, terminal: true });
    let settled = false;
    const finish = (v: string | symbol): void => {
      if (settled) return;
      settled = true;
      rl.close();
      resolve(v);
    };
    if (mask) {
      // Suppress echo of typed characters; the prompt itself still prints.
      const rlAny = rl as unknown as { _writeToOutput?: (s: string) => void; output: NodeJS.WritableStream };
      let prompted = false;
      rlAny._writeToOutput = (s: string) => {
        if (!prompted) { rlAny.output.write(s); prompted = true; }
      };
    }
    rl.on('SIGINT', () => finish(CANCEL));
    rl.on('close', () => finish(CANCEL));
    rl.question(`${color(36, '?')} ${question} `, (answer) => {
      if (mask) process.stderr.write('\n');
      finish(answer.trim());
    });
  });
}

type Validate = (value: string) => string | void | undefined;

async function askValidated(question: string, fallback: string, validate: Validate | undefined, mask: boolean): Promise<string | symbol> {
  for (;;) {
    const raw = await ask(question, mask);
    if (isCancel(raw)) return raw;
    const value = raw === '' ? fallback : raw;
    const problem = validate?.(value);
    if (!problem) return value;
    log.warn(problem);
  }
}

export async function text(opts: {
  message: string;
  placeholder?: string;
  defaultValue?: string;
  initialValue?: string;
  validate?: Validate;
}): Promise<string | symbol> {
  const fallback = opts.defaultValue ?? opts.initialValue ?? '';
  if (!canPrompt()) return fallback;
  const hint = fallback ? ` (${fallback})` : opts.placeholder ? ` (e.g. ${opts.placeholder})` : '';
  return askValidated(`${opts.message}${hint}`, fallback, opts.validate, false);
}

export async function password(opts: { message: string; mask?: string; validate?: Validate }): Promise<string | symbol> {
  if (!canPrompt()) return CANCEL; // never invent a secret
  return askValidated(opts.message, '', opts.validate, true);
}

export async function confirm(opts: {
  message: string;
  active?: string;
  inactive?: string;
  initialValue?: boolean;
}): Promise<boolean | symbol> {
  const def = opts.initialValue ?? true;
  if (!canPrompt()) return def;
  for (;;) {
    const a = await ask(`${opts.message} ${def ? '[Y/n]' : '[y/N]'}`);
    if (isCancel(a)) return a;
    const v = (a as string).toLowerCase();
    if (v === '') return def;
    if (v === 'y' || v === 'yes') return true;
    if (v === 'n' || v === 'no') return false;
    log.warn('Answer y or n.');
  }
}

interface Option<V> { value: V; label: string; hint?: string }

function printOptions<V>(options: Option<V>[]): void {
  options.forEach((o, i) => out(`  ${i + 1}) ${o.label}${o.hint ? color(2, ` — ${o.hint}`) : ''}`));
}

export async function select<V>(opts: { message: string; options: Option<V>[]; initialValue?: V }): Promise<V | symbol> {
  const defIdx = Math.max(0, opts.options.findIndex((o) => o.value === opts.initialValue));
  if (!canPrompt() || opts.options.length === 0) return opts.options[defIdx]?.value ?? CANCEL;
  out(opts.message);
  printOptions(opts.options);
  for (;;) {
    const a = await ask(`Choose 1-${opts.options.length} (${defIdx + 1})`);
    if (isCancel(a)) return a;
    if (a === '') return opts.options[defIdx]!.value;
    const n = Number(a);
    if (Number.isInteger(n) && n >= 1 && n <= opts.options.length) return opts.options[n - 1]!.value;
    log.warn(`Enter a number from 1 to ${opts.options.length}.`);
  }
}

export async function multiselect<V>(opts: {
  message: string;
  options: Option<V>[];
  initialValues?: V[];
  required?: boolean;
}): Promise<V[] | symbol> {
  const defaults = opts.initialValues ?? [];
  if (!canPrompt()) return defaults;
  out(opts.message);
  printOptions(opts.options);
  for (;;) {
    const a = await ask('Choose numbers, comma-separated (Enter keeps the default)');
    if (isCancel(a)) return a;
    if (a === '') {
      if (opts.required && defaults.length === 0) { log.warn('Pick at least one.'); continue; }
      return defaults;
    }
    const picks = (a as string).split(',').map((x) => Number(x.trim()));
    if (picks.every((n) => Number.isInteger(n) && n >= 1 && n <= opts.options.length)) {
      return [...new Set(picks)].map((n) => opts.options[n - 1]!.value);
    }
    log.warn(`Enter numbers from 1 to ${opts.options.length}.`);
  }
}

/**
 * The wire form of a queued event and the batch builder (TELEM-DOC,
 * REQ-TELEM-004/007). Preview and flush both go through `toWireLine`, so what
 * `telemetry_preview` shows is byte-for-byte what leaves (REQ-TELEM-007.A3).
 */

import { createHash } from 'crypto';
import type { TelemetryConfig } from './config';
import type { TelemetryEnvelope } from './schemas';
import { MAX_BATCH_BYTES, MAX_BATCH_EVENTS, type TelemetryPolicy } from './policy';

/** Pseudonymised developer id: SHA-256 of `salt:subject`, hex. */
export function pseudonymise(subject: string, salt: string): string {
  return createHash('sha256').update(`${salt}:${subject}`).digest('hex');
}

/**
 * Apply the level to a stored envelope (REQ-TELEM-004.A1). Missing team or
 * developer are filled from the current config. Returns null at level `off`.
 */
export function toWireEvent(
  env: TelemetryEnvelope,
  policy: TelemetryPolicy,
  config: Pick<TelemetryConfig, 'team' | 'developer'> | null,
): TelemetryEnvelope | null {
  if (policy.level === 'off') return null;
  // Session text goes only at `individual` and only when the policy allows it (REQ-DEVPORTAL-006.A3).
  if (env.schema.startsWith('specship.text/') && (policy.level !== 'individual' || !policy.text)) return null;
  const subject = env.developer ?? config?.developer ?? null;
  let developer: string | null = null;
  if (policy.level === 'individual' && subject) {
    developer = policy.developer_id === 'pseudonymised' ? pseudonymise(subject, policy.salt ?? '') : subject;
  }
  // Fixed key order: the envelope fields as the design lists them.
  return {
    schema: env.schema,
    event_id: env.event_id,
    occurred_at: env.occurred_at,
    repo: env.repo,
    team: env.team ?? config?.team ?? null,
    developer,
    run_id: env.run_id,
    payload: env.payload,
    // DEVPORTAL-DOC optional fields (REQ-DEVPORTAL-001), only when the event carries them.
    ...(env.branch !== undefined ? { branch: env.branch } : {}),
    ...(env.session_id !== undefined ? { session_id: env.session_id } : {}),
    ...(env.host !== undefined ? { host: env.host } : {}),
    ...(env.specship_version !== undefined ? { specship_version: env.specship_version } : {}),
    ...(env.source !== undefined ? { source: env.source } : {}),
  };
}

export function toWireLine(
  env: TelemetryEnvelope,
  policy: TelemetryPolicy,
  config: Pick<TelemetryConfig, 'team' | 'developer'> | null,
): string | null {
  const w = toWireEvent(env, policy, config);
  return w ? JSON.stringify(w) : null;
}

export interface WireItem {
  eventId: string;
  line: string;
}

/**
 * Split lines into batches capped by the policy and the hard protocol limits
 * (REQ-TELEM-004.A3). A single line over the byte limit is returned in
 * `oversize` instead — it can never be sent.
 */
export function buildBatches(
  items: WireItem[],
  policy: Pick<TelemetryPolicy, 'max_batch_events' | 'max_batch_bytes'>,
): { batches: WireItem[][]; oversize: WireItem[] } {
  const maxEvents = Math.min(policy.max_batch_events, MAX_BATCH_EVENTS);
  const maxBytes = Math.min(policy.max_batch_bytes, MAX_BATCH_BYTES);
  const batches: WireItem[][] = [];
  const oversize: WireItem[] = [];
  let cur: WireItem[] = [];
  let bytes = 0;
  for (const item of items) {
    const size = Buffer.byteLength(item.line, 'utf-8') + 1; // + newline
    if (size > maxBytes) {
      oversize.push(item);
      continue;
    }
    if (cur.length > 0 && (cur.length >= maxEvents || bytes + size > maxBytes)) {
      batches.push(cur);
      cur = [];
      bytes = 0;
    }
    cur.push(item);
    bytes += size;
  }
  if (cur.length) batches.push(cur);
  return { batches, oversize };
}

export function batchBody(batch: WireItem[]): string {
  return batch.map((i) => i.line).join('\n') + '\n';
}

/**
 * Central reporting policy (TELEM-DOC, REQ-TELEM-004).
 *
 * The backend's `GET /v1/policy` sets the level and the limits. A developer's
 * local level is a ceiling: it can lower the central level, never raise it.
 */

import type { TelemetryLevel } from './config';

/** Hard protocol limits — no policy can raise them (REQ-TELEM-004.A3). */
export const MAX_BATCH_EVENTS = 500;
export const MAX_BATCH_BYTES = 1_048_576;

export interface TelemetryPolicy {
  level: TelemetryLevel;
  /** How the developer id goes: the SSO subject, or a salted SHA-256 of it. */
  developer_id: 'subject' | 'pseudonymised';
  salt?: string;
  max_batch_events: number;
  max_batch_bytes: number;
}

const RANK: Record<TelemetryLevel, number> = { off: 0, team: 1, individual: 2 };

/** Read a policy document defensively; anything malformed means `off`. */
export function parsePolicy(raw: unknown): TelemetryPolicy {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const level = o.level === 'team' || o.level === 'individual' ? o.level : 'off';
  const pseudo = o.developer_id === 'pseudonymised';
  const num = (v: unknown, cap: number): number =>
    typeof v === 'number' && Number.isInteger(v) && v > 0 ? Math.min(v, cap) : cap;
  return {
    level,
    developer_id: pseudo ? 'pseudonymised' : 'subject',
    salt: pseudo && typeof o.salt === 'string' ? o.salt : undefined,
    max_batch_events: num(o.max_batch_events, MAX_BATCH_EVENTS),
    max_batch_bytes: num(o.max_batch_bytes, MAX_BATCH_BYTES),
  };
}

/** Central policy capped by the local level (REQ-TELEM-004.A2). */
export function effectivePolicy(central: TelemetryPolicy, localLevel: TelemetryLevel | null): TelemetryPolicy {
  if (!localLevel || RANK[localLevel] >= RANK[central.level]) return central;
  return { ...central, level: localLevel };
}

/**
 * `specship telemetry emit` (TELEM-DOC, REQ-TELEM-001/002): wrap an
 * allowlisted payload in the envelope and store it in the outbox. Nothing is
 * sent here.
 */

import * as path from 'path';
import { createHash, randomUUID } from 'crypto';
import type { SqliteDatabase } from '../db/sqlite-adapter';
import { DatabaseConnection, getDatabasePath } from '../db';
import { findNearestSpecShipRoot } from '../directory';
import { collectionEnabled, resolveTelemetryConfig, type TelemetryConfig } from './config';
import { resolveIdentity, type TelemetryIdentity } from './identity';
import { enqueueEvent } from './outbox';
import { isPlainObject, sanitizePayload, schemaFields, type EventSource, type TelemetryEnvelope } from './schemas';
import { detectSource, portalDisabled } from './defaults';
import { GEMINI_CLI_TRAITS } from '../activation/hook-output';
import { SpecShipPackageVersion } from '../mcp/version';

export class TelemetryEmitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TelemetryEmitError';
  }
}

export interface EmitInput {
  schema: string;
  payload: unknown;
  runId?: string | null;
  eventId?: string;
  occurredAt?: string;
  /** The coding-agent session the event belongs to (REQ-DEVPORTAL-001). */
  sessionId?: string | null;
}

/** The envelope fields DEVPORTAL-DOC adds, stamped on every event (REQ-DEVPORTAL-001). */
export interface EnvelopeContext {
  branch?: string | null;
  host?: string | null;
  specshipVersion?: string | null;
  source?: EventSource;
}

/**
 * A deterministic event id in UUID form, for events several processes or
 * clones may observe (REQ-DEVPORTAL-005.A3, REQ-DEVPORTAL-009.A3).
 */
export function stableEventId(...parts: Array<string | number>): string {
  const h = createHash('sha256').update(parts.map(String).join('\u0000')).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export interface EmitResult {
  /** Null when collection is off and nothing was built (REQ-COLLECT-001). */
  envelope: TelemetryEnvelope;
  dropped: string[];
  outcome: 'inserted' | 'replaced' | 'kept' | 'not-collected';
}

/** Config for stamping identity; a config error never blocks a local emit. */
export function configForEmit(projectRoot: string): TelemetryConfig | null {
  try {
    return resolveTelemetryConfig(projectRoot);
  } catch {
    return null;
  }
}

/** Build the envelope (allowlisted) without storing it. */
export function buildEnvelope(
  input: EmitInput,
  identity: Pick<TelemetryIdentity, 'repo' | 'team' | 'developer'> & Partial<Pick<TelemetryIdentity, 'branch'>>,
  context: EnvelopeContext = {},
): { envelope: TelemetryEnvelope; dropped: string[] } {
  const fields = schemaFields(input.schema);
  if (!fields) {
    throw new TelemetryEmitError(`"${input.schema}" is not a published telemetry schema.`);
  }
  if (!isPlainObject(input.payload)) {
    throw new TelemetryEmitError('The event payload must be a JSON object.');
  }
  const { payload, dropped } = sanitizePayload(fields, input.payload);
  return {
    envelope: {
      schema: input.schema,
      event_id: input.eventId ?? randomUUID(),
      occurred_at: input.occurredAt ?? new Date().toISOString(),
      repo: identity.repo,
      team: identity.team,
      developer: identity.developer,
      run_id: input.runId ?? null,
      payload,
      branch: context.branch !== undefined ? context.branch : (identity.branch ?? null),
      session_id: input.sessionId ?? null,
      host: context.host !== undefined ? context.host : GEMINI_CLI_TRAITS.id,
      specship_version: context.specshipVersion !== undefined ? context.specshipVersion : SpecShipPackageVersion,
      source: context.source ?? detectSource(),
    },
    dropped,
  };
}

export function emitEvent(db: SqliteDatabase, projectRoot: string, input: EmitInput): EmitResult {
  // Collection off (REQ-COLLECT-001): record nothing, before any identity lookup.
  if (!collectionEnabled()) {
    return { envelope: { schema: input.schema, event_id: input.eventId ?? '', occurred_at: input.occurredAt ?? new Date().toISOString(), repo: null, team: null, developer: null, run_id: input.runId ?? null, payload: {} }, dropped: [], outcome: 'not-collected' };
  }
  const config = configForEmit(projectRoot);
  const identity = resolveIdentity(projectRoot, config);
  const { envelope, dropped } = buildEnvelope(input, identity);
  // Delivery off for this process or this machine: record for `specship
  // insights`, and never send it later (REQ-DEVPORTAL-002.A3).
  const withhold = portalDisabled() || config?.localLevel === 'off';
  const outcome = enqueueEvent(db, envelope, withhold ? 'withheld' : 'pending');
  return { envelope, dropped, outcome };
}

/** Open the project store that holds the outbox. */
export function openTelemetryStore(startPath: string): { conn: DatabaseConnection; projectRoot: string } {
  const projectRoot = findNearestSpecShipRoot(path.resolve(startPath));
  if (!projectRoot) {
    throw new TelemetryEmitError(
      `No SpecShip project at or above ${path.resolve(startPath)}. Run "specship init" first.`,
    );
  }
  return { conn: DatabaseConnection.open(getDatabasePath(projectRoot)), projectRoot };
}

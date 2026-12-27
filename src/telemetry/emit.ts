/**
 * `specship telemetry emit` (TELEM-DOC, REQ-TELEM-001/002): wrap an
 * allowlisted payload in the envelope and store it in the outbox. Nothing is
 * sent here.
 */

import * as path from 'path';
import { randomUUID } from 'crypto';
import type { SqliteDatabase } from '../db/sqlite-adapter';
import { DatabaseConnection, getDatabasePath } from '../db';
import { findNearestSpecShipRoot } from '../directory';
import { resolveTelemetryConfig, type TelemetryConfig } from './config';
import { resolveIdentity, type TelemetryIdentity } from './identity';
import { enqueueEvent } from './outbox';
import { isPlainObject, sanitizePayload, schemaFields, type TelemetryEnvelope } from './schemas';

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
}

export interface EmitResult {
  envelope: TelemetryEnvelope;
  dropped: string[];
  outcome: 'inserted' | 'replaced' | 'kept';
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
  identity: Pick<TelemetryIdentity, 'repo' | 'team' | 'developer'>,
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
    },
    dropped,
  };
}

export function emitEvent(db: SqliteDatabase, projectRoot: string, input: EmitInput): EmitResult {
  const identity = resolveIdentity(projectRoot, configForEmit(projectRoot));
  const { envelope, dropped } = buildEnvelope(input, identity);
  const outcome = enqueueEvent(db, envelope);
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

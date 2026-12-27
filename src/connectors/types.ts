/**
 * Shared connector types (CONN-DOC, REQ-CONN-001).
 *
 * Every connector reports failures as a `ConnectorError` with a kind, and a
 * lane that could not reach its system becomes `skipped` with the reason —
 * never a pass. Messages never carry a credential.
 */

export const CONNECTOR_SYSTEMS = ['bitbucket', 'jenkins', 'sonarqube', 'confluence'] as const;
export type ConnectorSystem = (typeof CONNECTOR_SYSTEMS)[number];

export const CONNECTOR_DISPLAY: Record<ConnectorSystem, string> = {
  bitbucket: 'Bitbucket Data Center',
  jenkins: 'Jenkins',
  sonarqube: 'SonarQube',
  confluence: 'Confluence Data Center',
};

export type ConnectorErrorKind =
  | 'config'
  | 'auth'
  | 'permission'
  | 'not-found'
  | 'timeout'
  | 'network'
  | 'redirect'
  | 'http'
  | 'conflict'
  | 'protocol';

export class ConnectorError extends Error {
  readonly kind: ConnectorErrorKind;
  readonly status?: number;
  constructor(kind: ConnectorErrorKind, message: string, status?: number) {
    super(message);
    this.name = 'ConnectorError';
    this.kind = kind;
    this.status = status;
  }
}

export type LaneStatus = 'passed' | 'failed' | 'skipped';

/** One lane's outcome, as the quality report and the CLI print it. */
export interface LaneResult {
  lane: string;
  status: LaneStatus;
  /** Why the lane failed or was skipped. Always set unless `passed`. */
  reason?: string;
  details?: Record<string, unknown>;
}

/**
 * The lane a connector failure turns into (REQ-CONN-001.A4): `skipped` with
 * the failure kind and message — a failure to reach a system is never a pass,
 * and never a fail either (nothing is known about what it would have said).
 */
export function skippedLane(lane: string, err: unknown): LaneResult {
  if (err instanceof ConnectorError) {
    return { lane, status: 'skipped', reason: `${err.kind}: ${err.message}` };
  }
  const msg = err instanceof Error ? err.message : String(err);
  return { lane, status: 'skipped', reason: msg };
}

/**
 * Published telemetry schemas and the client-side allowlist (TELEM-DOC,
 * REQ-TELEM-002).
 *
 * Every event's payload is filtered through its schema before it is stored in
 * the outbox: a field the schema does not name, a value of the wrong type, or
 * an over-long string is dropped. The schemas are metadata only — no field may
 * carry prompt, response, thinking, source or file text (REQ-TELEM-002.A3).
 */

/** A field's declared type. */
export type FieldType =
  | 'string'
  | 'number'
  | 'integer'
  | 'boolean'
  | { enum: readonly string[] }
  | { object: SchemaFields }
  | { array: FieldType }
  | { map: FieldType };

export interface SchemaFields {
  readonly [name: string]: FieldType;
}

/** Longest string value kept (REQ-TELEM-002.A2). */
export const MAX_STRING_LENGTH = 256;

const STAGE_STATUS = { enum: ['completed', 'failed', 'skipped', 'cancelled', 'paused', 'running', 'pending'] } as const;
const TEST_COUNTS: SchemaFields = {
  total: 'integer',
  passed: 'integer',
  failed: 'integer',
  skipped: 'integer',
  duration_ms: 'integer',
};

/** `specship.quality/1` — one workflow run's quality report. */
const QUALITY_V1: SchemaFields = {
  // Identity
  run_id: 'string',
  repo: 'string',
  branch: 'string',
  commit: 'string',
  jira: 'string',
  requirement: 'string',
  workflow: 'string',
  run_status: STAGE_STATUS,
  agent: 'string',
  model: 'string',
  specship_version: 'string',
  started_at: 'string',
  completed_at: 'string',
  duration_ms: 'integer',
  // Spec quality
  spec: {
    object: {
      criteria: 'integer',
      properties: 'integer',
      properties_by_kind: { map: 'integer' },
      waiver: 'boolean',
      lint_errors: 'integer',
      lint_warnings: 'integer',
      readiness_attempts: 'integer',
      questions_asked: 'integer',
    },
  },
  // Pipeline
  stages: {
    array: {
      object: {
        id: 'string',
        kind: 'string',
        status: STAGE_STATUS,
        duration_ms: 'integer',
        attempts: 'integer',
        model: 'string',
      },
    },
  },
  gates: { map: { object: { attempts: 'integer', status: 'string' } } },
  approvals: {
    object: {
      total: 'integer',
      human: 'integer',
      auto: 'integer',
      rejections: 'integer',
    },
  },
  // Tests, per lane
  tests: { map: { object: { ...TEST_COUNTS, format: 'string' } } },
  // Properties (Phase 4 fills these)
  properties: {
    array: {
      object: {
        id: 'string',
        kind: 'string',
        target: 'string',
        framework: 'string',
        tier: 'string',
        tries: 'integer',
        discard_share: 'number',
        seed: 'string',
        result: { enum: ['held', 'falsified', 'vacuous', 'unrun', 'error'] },
        reach: 'number',
        bite: 'number',
        failed_first: 'boolean',
        counterexample_hash: 'string',
      },
    },
  },
  coverage: {
    object: {
      changed_lines: 'number',
      branches: 'number',
      criteria_covered: 'integer',
      criteria_total: 'integer',
    },
  },
  mutation: {
    object: {
      killed: 'integer',
      survived: 'integer',
      equivalent: 'integer',
      not_reached: 'integer',
      score: 'number',
      survivors_closed_by_property: 'integer',
    },
  },
  scanners: {
    object: {
      sonar_gate: 'string',
      new_issues: { map: 'integer' },
    },
  },
  review: {
    object: {
      satisfied: 'integer',
      partial: 'integer',
      unaddressed: 'integer',
      probes_held: 'integer',
      probes_broke: 'integer',
      probes_unrun: 'integer',
      suppressions_added: 'integer',
    },
  },
  outcome: {
    object: {
      pull_request: 'string',
      lines_added: 'integer',
      lines_removed: 'integer',
      files_changed: 'integer',
      time_to_pr_ms: 'integer',
    },
  },
  cost: {
    map: {
      object: { input_tokens: 'integer', output_tokens: 'integer', cached_tokens: 'integer' },
    },
  },
};

/** `specship.stage/1` — one workflow stage as it settles. */
const STAGE_V1: SchemaFields = {
  workflow: 'string',
  stage: 'string',
  kind: 'string',
  status: STAGE_STATUS,
  duration_ms: 'integer',
  attempts: 'integer',
  model: 'string',
};

/** `specship.session/1` — agent session, command and tool-call events. */
const SESSION_V1: SchemaFields = {
  event: { enum: ['session_start', 'session_end', 'prompt', 'command', 'tool_call'] },
  session_id: 'string',
  agent: 'string',
  agent_version: 'string',
  model: 'string',
  command: 'string',
  tool: 'string',
  is_specship: 'boolean',
  duration_ms: 'integer',
  input_tokens: 'integer',
  output_tokens: 'integer',
  cached_tokens: 'integer',
  specship_version: 'string',
  index_fresh: 'boolean',
  hooks_trusted: 'boolean',
};

/** `specship.commit/1` — one commit, from the post-commit hook. */
const COMMIT_V1: SchemaFields = {
  commit: 'string',
  branch: 'string',
  files_changed: 'integer',
  lines_added: 'integer',
  lines_removed: 'integer',
  source_files_changed: 'integer',
  requirements_linked: 'integer',
  spec_less: 'boolean',
};

/**
 * `specship.guard/1` — one guard denial, bypass, bypass used or guard error
 * (GUARD-DOC, REQ-GUARD-016). Counted per rule on the backend. Metadata only:
 * never the path, prompt or command the guard looked at.
 */
const GUARD_V1: SchemaFields = {
  event: { enum: ['deny', 'bypass', 'bypass_used', 'guard_error'] },
  rule: 'string',
  tool: 'string',
  state: { enum: ['idle', 'speccing', 'approved', 'building', 'awaiting-final', 'shipped'] },
  error_class: { enum: ['malformed-payload', 'over-budget', 'exception'] },
};

/**
 * The published schemas: name → current major version → fields. A schema id on
 * the wire is `<name>/<major>`.
 */
export const TELEMETRY_SCHEMAS: Readonly<Record<string, { major: number; fields: SchemaFields }>> = {
  'specship.quality': { major: 1, fields: QUALITY_V1 },
  'specship.stage': { major: 1, fields: STAGE_V1 },
  'specship.session': { major: 1, fields: SESSION_V1 },
  'specship.commit': { major: 1, fields: COMMIT_V1 },
  'specship.guard': { major: 1, fields: GUARD_V1 },
};

export const QUALITY_SCHEMA = 'specship.quality/1';

/** Split `name/major`; null when malformed. */
export function parseSchemaId(id: string): { name: string; major: number } | null {
  const m = /^([a-z][a-z0-9._-]*)\/(\d+)$/.exec(id);
  if (!m) return null;
  return { name: m[1]!, major: Number(m[2]) };
}

/** The fields for a published schema id, or null when it is not published. */
export function schemaFields(id: string): SchemaFields | null {
  const parsed = parseSchemaId(id);
  if (!parsed) return null;
  const s = TELEMETRY_SCHEMAS[parsed.name];
  if (!s || s.major !== parsed.major) return null;
  return s.fields;
}

/**
 * Majors a receiver accepts for a schema whose current major is `current`:
 * the current one and the one before (REQ-TELEM-008.A3).
 */
export function acceptedMajors(current: number): number[] {
  return current > 1 ? [current, current - 1] : [current];
}

export interface SanitizeResult {
  payload: Record<string, unknown>;
  /** Dotted paths of dropped fields — never their values. */
  dropped: string[];
}

/** Drop every field not in `fields`, recursively (REQ-TELEM-002.A1/A2). */
export function sanitizePayload(fields: SchemaFields, payload: Record<string, unknown>): SanitizeResult {
  const dropped: string[] = [];
  const out = sanitizeObject(fields, payload, '', dropped);
  return { payload: out, dropped };
}

const DROP = Symbol('drop');

function sanitizeObject(
  fields: SchemaFields,
  obj: Record<string, unknown>,
  prefix: string,
  dropped: string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    const p = prefix ? `${prefix}.${key}` : key;
    const type = Object.prototype.hasOwnProperty.call(fields, key) ? fields[key] : undefined;
    if (type === undefined) {
      dropped.push(p);
      continue;
    }
    if (value === null || value === undefined) continue;
    const v = sanitizeValue(type, value, p, dropped);
    if (v === DROP) {
      dropped.push(p);
      continue;
    }
    out[key] = v;
  }
  return out;
}

function sanitizeValue(type: FieldType, value: unknown, p: string, dropped: string[]): unknown {
  if (type === 'string') {
    return typeof value === 'string' && value.length <= MAX_STRING_LENGTH ? value : DROP;
  }
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value) ? value : DROP;
  if (type === 'integer') return typeof value === 'number' && Number.isInteger(value) ? value : DROP;
  if (type === 'boolean') return typeof value === 'boolean' ? value : DROP;
  if ('enum' in type) return typeof value === 'string' && type.enum.includes(value) ? value : DROP;
  if ('object' in type) {
    if (!isPlainObject(value)) return DROP;
    return sanitizeObject(type.object, value, p, dropped);
  }
  if ('array' in type) {
    if (!Array.isArray(value)) return DROP;
    const out: unknown[] = [];
    value.forEach((item, i) => {
      const v = sanitizeValue(type.array, item, `${p}[${i}]`, dropped);
      if (v === DROP) dropped.push(`${p}[${i}]`);
      else out.push(v);
    });
    return out;
  }
  // map: free keys (bounded like strings), typed values
  if (!isPlainObject(value)) return DROP;
  const out: Record<string, unknown> = {};
  for (const [k, item] of Object.entries(value)) {
    const kp = `${p}.${k}`;
    if (k.length > 64) {
      dropped.push(kp);
      continue;
    }
    const v = sanitizeValue(type.map, item, kp, dropped);
    if (v === DROP) dropped.push(kp);
    else out[k] = v;
  }
  return out;
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Every field name in a schema tree, for the privacy audit (REQ-TELEM-002.A3). */
export function allFieldNames(fields: SchemaFields): string[] {
  const names: string[] = [];
  const walk = (f: SchemaFields): void => {
    for (const [k, t] of Object.entries(f)) {
      names.push(k);
      visit(t);
    }
  };
  const visit = (t: FieldType): void => {
    if (typeof t === 'string' || 'enum' in t) return;
    if ('object' in t) walk(t.object);
    else if ('array' in t) visit(t.array);
    else visit(t.map);
  };
  walk(fields);
  return names;
}

/** The envelope every event carries on the wire (design, "Backend protocol"). */
export const ENVELOPE_FIELDS = [
  'schema',
  'event_id',
  'occurred_at',
  'repo',
  'team',
  'developer',
  'run_id',
  'payload',
] as const;

export interface TelemetryEnvelope {
  schema: string;
  event_id: string;
  occurred_at: string;
  repo: string | null;
  team: string | null;
  developer: string | null;
  run_id: string | null;
  payload: Record<string, unknown>;
}

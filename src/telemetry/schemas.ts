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
  | { map: FieldType }
  /** Long text, kept up to MAX_TEXT_LENGTH — only `specship.text/1` uses it (REQ-DEVPORTAL-006). */
  | 'text';

export interface SchemaFields {
  readonly [name: string]: FieldType;
}

/** Longest string value kept (REQ-TELEM-002.A2). */
export const MAX_STRING_LENGTH = 256;

/** Longest `text` value kept (REQ-DEVPORTAL-006); longer text is cut at capture. */
export const MAX_TEXT_LENGTH = 32_768;

/** Where a tool call goes (REQ-DEVPORTAL-005). */
export const TOOL_GROUPS = [
  'specship_lookup',
  'specship_action',
  'builtin_read',
  'builtin_search',
  'builtin_shell',
  'builtin_edit',
  'builtin_web',
  'mcp_other',
  'other',
] as const;
export type ToolGroup = (typeof TOOL_GROUPS)[number];

/** One model's token counts (REQ-USAGE-001): a count the host did not record is absent. */
const TOKEN_COUNTS: SchemaFields = {
  input_tokens: 'integer',
  output_tokens: 'integer',
  cached_tokens: 'integer',
  thoughts_tokens: 'integer',
  tool_tokens: 'integer',
  total_tokens: 'integer',
};
const TOKENS: FieldType = { map: { object: TOKEN_COUNTS } };

const WORK_STATES = ['idle', 'speccing', 'approved', 'building', 'awaiting-final', 'shipped'] as const;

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
  first_pass: 'boolean',
  failed_stage: 'string',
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
      human_wait_ms: 'integer',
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
  // Keyed by stage id (REQ-BASE-007.A2).
  cost: TOKENS,
  // Keyed by model (REQ-USAGE-003).
  tokens_by_model: TOKENS,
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
  // REQ-DEVPORTAL-008
  attempt: 'integer',
  gate_outcome: { enum: ['pass', 'fail'] },
  decision: { enum: ['approved', 'rejected', 'auto'] },
  human_wait_ms: 'integer',
  // REQ-USAGE-003
  requirement: 'string',
  work_state: { enum: WORK_STATES },
  tokens: TOKENS,
};

/** `specship.session/1` — agent session, command and tool-call events. */
const SESSION_V1: SchemaFields = {
  event: { enum: ['session_start', 'session_end', 'prompt', 'command', 'tool_call', 'turn'] },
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
  // REQ-DEVPORTAL-005
  turn: 'integer',
  call_id: 'string',
  tool_group: { enum: TOOL_GROUPS },
  outcome: { enum: ['ok', 'error', 'cancelled'] },
  tokens: TOKENS,
  tool_calls: 'integer',
  turns: 'integer',
  reason: 'string',
  transcript_unreadable: 'boolean',
  // REQ-USAGE-002: what the turn was spent on
  requirement: 'string',
  attribution: { enum: ['work_state', 'inferred', 'none'] },
  work_state: { enum: WORK_STATES },
  stage: 'string',
  run_id: 'string',
  spec_state: { enum: ['authored', 'implemented', 'verified', 'drifted'] },
  spec_refs: { array: 'string' },
  spec_files: { array: 'string' },
  captured_late: 'boolean',
  // REQ-USAGE-005: when
  started_at: 'string',
  ended_at: 'string',
  wait_before_ms: 'integer',
  active_ms: 'integer',
};

/** `specship.text/1` — one piece of session text (REQ-DEVPORTAL-006). */
const TEXT_V1: SchemaFields = {
  kind: { enum: ['prompt', 'response', 'tool_input'] },
  turn: 'integer',
  call_id: 'string',
  tool: 'string',
  text: 'text',
  truncated: 'boolean',
  original_chars: 'integer',
};

/** `specship.tool/1` — one MCP tool call, measured by the server (REQ-DEVPORTAL-007). */
const TOOL_V1: SchemaFields = {
  tool: 'string',
  tool_group: { enum: TOOL_GROUPS },
  duration_ms: 'integer',
  outcome: { enum: ['ok', 'error', 'refused'] },
  error_class: 'string',
  response_bytes: 'integer',
  declared_command: 'string',
  transport: { enum: ['inproc', 'daemon'] },
};

const SPEC_STATES = ['none', 'authored', 'implemented', 'verified', 'drifted'] as const;

/** `specship.spec/1` — one requirement state change, from sync (REQ-DEVPORTAL-009). */
const SPEC_V1: SchemaFields = {
  requirement: 'string',
  spec_file: 'string',
  event: { enum: ['authored', 'implemented', 'verified', 'drifted', 'repaired', 'document_authored'] },
  prior_state: { enum: SPEC_STATES },
  cycle: 'integer',
  authored_at: 'string',
  // REQ-USAGE-004
  document: 'string',
  criteria: 'integer',
  requirements: 'integer',
  author: 'string',
};

/** `specship.inventory/1` — requirement counts by state, once per UTC day (REQ-DEVPORTAL-009). */
const INVENTORY_V1: SchemaFields = {
  date: 'string',
  requirements: 'integer',
  verified: 'integer',
  implemented: 'integer',
  authored: 'integer',
  drifted: 'integer',
  unlinked: 'integer',
  // REQ-USAGE-004
  documents: 'integer',
  criteria: 'integer',
  ideas: 'integer',
};

/** `specship.cli/1` — one specship CLI command in a SpecShip project (REQ-USAGE-005). Never its arguments. */
const CLI_V1: SchemaFields = {
  command: 'string',
  started_at: 'string',
  duration_ms: 'integer',
  exit_code: 'integer',
  in_agent: 'boolean',
};

/** `specship.shell/1` — an approved shell command no tool covers (REQ-DEVPORTAL-010). */
const SHELL_V1: SchemaFields = {
  kind: { enum: ['uncovered', 'declared_bypassed'] },
  program: 'string',
  command: 'string',
  declared_command: 'string',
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
  state: { enum: WORK_STATES },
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
  'specship.text': { major: 1, fields: TEXT_V1 },
  'specship.tool': { major: 1, fields: TOOL_V1 },
  'specship.spec': { major: 1, fields: SPEC_V1 },
  'specship.inventory': { major: 1, fields: INVENTORY_V1 },
  'specship.shell': { major: 1, fields: SHELL_V1 },
  'specship.cli': { major: 1, fields: CLI_V1 },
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
  if (type === 'text') {
    return typeof value === 'string' && value.length <= MAX_TEXT_LENGTH ? value : DROP;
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

/** Optional envelope fields added by DEVPORTAL-DOC (REQ-DEVPORTAL-001). */
export const OPTIONAL_ENVELOPE_FIELDS = ['branch', 'session_id', 'host', 'specship_version', 'source'] as const;

export type EventSource = 'developer' | 'ci' | 'test';

export interface TelemetryEnvelope {
  schema: string;
  event_id: string;
  occurred_at: string;
  repo: string | null;
  team: string | null;
  developer: string | null;
  run_id: string | null;
  payload: Record<string, unknown>;
  branch?: string | null;
  session_id?: string | null;
  host?: string | null;
  specship_version?: string | null;
  source?: EventSource;
}

// ---------------------------------------------------------------------------
// JSON Schema export (REQ-DEVPORTAL-001.A3)
// ---------------------------------------------------------------------------

type JsonSchema = Record<string, unknown>;

function fieldToJsonSchema(t: FieldType): JsonSchema {
  if (t === 'string') return { type: 'string', maxLength: MAX_STRING_LENGTH };
  if (t === 'text') return { type: 'string', maxLength: MAX_TEXT_LENGTH };
  if (t === 'number') return { type: 'number' };
  if (t === 'integer') return { type: 'integer' };
  if (t === 'boolean') return { type: 'boolean' };
  if ('enum' in t) return { type: 'string', enum: [...t.enum] };
  if ('object' in t) return objectToJsonSchema(t.object);
  if ('array' in t) return { type: 'array', items: fieldToJsonSchema(t.array) };
  return { type: 'object', propertyNames: { maxLength: 64 }, additionalProperties: fieldToJsonSchema(t.map) };
}

function objectToJsonSchema(fields: SchemaFields): JsonSchema {
  const properties: Record<string, JsonSchema> = {};
  for (const [k, t] of Object.entries(fields)) properties[k] = fieldToJsonSchema(t);
  // A newer minor version may add fields; receivers keep or ignore them (REQ-DEVPORTAL-001.A4).
  return { type: 'object', properties, additionalProperties: true };
}

const nullable = (s: JsonSchema): JsonSchema => ({ anyOf: [s, { type: 'null' }] });

/** The envelope as JSON Schema; `payload` is validated by the per-schema file. */
export function envelopeJsonSchema(): JsonSchema {
  const str = { type: 'string', maxLength: MAX_STRING_LENGTH };
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: 'https://specship.dev/schemas/envelope.json',
    title: 'SpecShip telemetry envelope',
    type: 'object',
    required: [...ENVELOPE_FIELDS],
    properties: {
      schema: { type: 'string', pattern: '^[a-z][a-z0-9._-]*/[0-9]+$' },
      event_id: { type: 'string', minLength: 1, maxLength: 128 },
      occurred_at: { type: 'string', format: 'date-time' },
      repo: nullable(str),
      team: nullable(str),
      developer: nullable(str),
      run_id: nullable(str),
      payload: { type: 'object' },
      branch: nullable(str),
      session_id: nullable(str),
      host: nullable(str),
      specship_version: nullable(str),
      source: { type: 'string', enum: ['developer', 'ci', 'test'] },
    },
    // Receivers ignore fields added by a later minor version (REQ-DEVPORTAL-001.A4).
    additionalProperties: true,
  };
}

/** One published schema's payload as JSON Schema, e.g. `specship.session/1`. */
export function payloadJsonSchema(id: string): JsonSchema | null {
  const fields = schemaFields(id);
  if (!fields) return null;
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: `https://specship.dev/schemas/${id.replace('/', '.v')}.json`,
    title: id,
    ...objectToJsonSchema(fields),
  };
}

/** Every published schema id, current major only. */
export function publishedSchemaIds(): string[] {
  return Object.entries(TELEMETRY_SCHEMAS).map(([name, s]) => `${name}/${s.major}`).sort();
}

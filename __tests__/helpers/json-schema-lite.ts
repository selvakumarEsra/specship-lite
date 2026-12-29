/**
 * A small JSON Schema (2020-12) validator for the keywords SpecShip's
 * telemetry export uses: type, enum, anyOf, properties, required,
 * additionalProperties, items, propertyNames, minLength, maxLength, pattern.
 * `format` is annotation-only, as in the spec's default vocabulary.
 * Tests use it so the exported files are checked without a new dependency.
 */
type Schema = Record<string, unknown>;

function typeOk(t: string, v: unknown): boolean {
  switch (t) {
    case 'null': return v === null;
    case 'boolean': return typeof v === 'boolean';
    case 'string': return typeof v === 'string';
    case 'number': return typeof v === 'number' && Number.isFinite(v);
    case 'integer': return typeof v === 'number' && Number.isInteger(v);
    case 'array': return Array.isArray(v);
    case 'object': return v !== null && typeof v === 'object' && !Array.isArray(v);
    default: return false;
  }
}

export function validate(schema: Schema | boolean, value: unknown, at = '$'): string[] {
  if (schema === true) return [];
  if (schema === false) return [`${at}: not allowed`];
  const errs: string[] = [];
  if (Array.isArray(schema.anyOf)) {
    const ok = (schema.anyOf as Schema[]).some((s) => validate(s, value, at).length === 0);
    if (!ok) errs.push(`${at}: matches no anyOf branch`);
  }
  if (typeof schema.type === 'string' && !typeOk(schema.type, value)) return [...errs, `${at}: expected ${schema.type}`];
  if (Array.isArray(schema.enum) && !(schema.enum as unknown[]).includes(value)) errs.push(`${at}: not in enum`);
  if (typeof value === 'string') {
    if (typeof schema.maxLength === 'number' && [...value].length > schema.maxLength) errs.push(`${at}: longer than ${schema.maxLength}`);
    if (typeof schema.minLength === 'number' && [...value].length < schema.minLength) errs.push(`${at}: shorter than ${schema.minLength}`);
    if (typeof schema.pattern === 'string' && !new RegExp(schema.pattern, 'u').test(value)) errs.push(`${at}: does not match pattern`);
  }
  if (Array.isArray(value) && schema.items !== undefined) {
    value.forEach((v, i) => errs.push(...validate(schema.items as Schema, v, `${at}[${i}]`)));
  }
  if (typeOk('object', value)) {
    const obj = value as Record<string, unknown>;
    const props = (schema.properties ?? {}) as Record<string, Schema>;
    for (const r of (schema.required ?? []) as string[]) if (!(r in obj)) errs.push(`${at}: missing ${r}`);
    for (const [k, v] of Object.entries(obj)) {
      if (schema.propertyNames) errs.push(...validate(schema.propertyNames as Schema, k, `${at}{${k}}`));
      if (k in props) errs.push(...validate(props[k]!, v, `${at}.${k}`));
      else if (schema.additionalProperties !== undefined) errs.push(...validate(schema.additionalProperties as Schema | boolean, v, `${at}.${k}`));
    }
  }
  return errs;
}

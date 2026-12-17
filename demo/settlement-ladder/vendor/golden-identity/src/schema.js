// Minimal JSON-schema subset validator (type, const, enum, required, properties, additionalProperties,
// pattern, minLength, minItems, items). Zero dependencies. Returns a list of error strings.
export function validate(schema, value, path = '$', errs = []) {
  const t = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);
  if ('const' in schema && JSON.stringify(value) !== JSON.stringify(schema.const)) errs.push(path + ': must equal ' + JSON.stringify(schema.const));
  if (schema.enum && !schema.enum.includes(value)) errs.push(path + ': must be one of ' + schema.enum.join(', '));
  if (schema.type) {
    const ok = schema.type === 'number' ? typeof value === 'number' : schema.type === 'integer' ? Number.isInteger(value) : t(value) === schema.type || (schema.type === 'object' && t(value) === 'object');
    if (!ok) { errs.push(path + ': expected ' + schema.type); return errs; }
  }
  if (typeof value === 'string') {
    if (schema.minLength && value.length < schema.minLength) errs.push(path + ': too short');
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) errs.push(path + ': does not match ' + schema.pattern);
  }
  if (Array.isArray(value)) {
    if (schema.minItems && value.length < schema.minItems) errs.push(path + ': needs at least ' + schema.minItems + ' item(s)');
    if (schema.items) value.forEach((v, i) => validate(schema.items, v, path + '[' + i + ']', errs));
  } else if (value && typeof value === 'object') {
    for (const k of schema.required ?? []) if (!(k in value)) errs.push(path + '.' + k + ': required');
    for (const [k, v] of Object.entries(value)) {
      if (schema.properties && k in schema.properties) validate(schema.properties[k], v, path + '.' + k, errs);
      else if (schema.additionalProperties === false) errs.push(path + '.' + k + ': not allowed');
    }
  }
  return errs;
}

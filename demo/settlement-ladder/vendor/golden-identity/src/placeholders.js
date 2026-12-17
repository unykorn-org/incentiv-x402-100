// Refuse-to-emit checks. Every problem is collected so the caller can print the full blocking list.
const MARKER = /(^|[^A-Za-z0-9])(TODO|PLACEHOLDER|PENDING|ABSENT|TBD|FIXME|XXX|CHANGEME|UNSET)([^A-Za-z0-9]|$)/i;
const ANGLE = /<[^<>]*>/;

/** Walk any JSON value; report null, undefined, empty string/array/object, and placeholder markers. */
export function findProblems(value, path = '$', out = []) {
  if (value === null || value === undefined) { out.push({ path, problem: 'missing (null/undefined)' }); return out; }
  if (typeof value === 'string') {
    if (value.trim() === '') out.push({ path, problem: 'empty string' });
    else if (MARKER.test(value)) out.push({ path, problem: 'contains a placeholder marker' });
    else if (ANGLE.test(value)) out.push({ path, problem: 'contains an angle-bracket placeholder' });
    return out;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) out.push({ path, problem: 'empty array' });
    value.forEach((v, i) => findProblems(v, path + '[' + i + ']', out));
    return out;
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value);
    if (keys.length === 0) out.push({ path, problem: 'empty object' });
    for (const k of keys) findProblems(value[k], path + '.' + k, out);
  }
  return out;
}

export class RefusalError extends Error {
  constructor(problems) {
    super('refusing to emit: ' + problems.length + ' blocking problem(s): ' + problems.map((x) => (x.field ?? x.path) + ' ' + x.problem).join('; '));
    this.name = 'RefusalError';
    this.problems = problems;
  }
}

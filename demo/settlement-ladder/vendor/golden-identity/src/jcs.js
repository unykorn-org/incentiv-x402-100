// RFC 8785 JSON Canonicalization Scheme for the value types this project uses:
// null, booleans, strings, safe integers, arrays and plain objects. Floats and undefined are refused.
export function jcs(v) {
  if (v === null) return 'null';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'string') return JSON.stringify(v);
  if (typeof v === 'number') {
    if (!Number.isSafeInteger(v)) throw new Error('jcs: only safe integers are allowed, got ' + v);
    return String(v);
  }
  if (Array.isArray(v)) return '[' + v.map(jcs).join(',') + ']';
  if (typeof v === 'object') {
    const keys = Object.keys(v).sort(); // default sort = UTF-16 code unit order, as RFC 8785 requires
    for (const k of keys) if (v[k] === undefined) throw new Error('jcs: undefined value at key ' + k);
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + jcs(v[k])).join(',') + '}';
  }
  throw new Error('jcs: unsupported type ' + typeof v);
}

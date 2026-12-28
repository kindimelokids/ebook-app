// A small check of an answer against the JSON Schema subset the writer uses (object, array, string, integer, enum).
// Needed for providers whose JSON mode promises valid JSON but not the shape. Returns the first problem, or null.
const TYPES = {
  object: (v) => v !== null && typeof v === 'object' && !Array.isArray(v),
  array: Array.isArray,
  string: (v) => typeof v === 'string',
  integer: Number.isInteger,
  number: (v) => typeof v === 'number' && Number.isFinite(v),
  boolean: (v) => typeof v === 'boolean',
};

export function schemaProblem(value, schema, path = 'the answer') {
  if (schema.type && TYPES[schema.type] && !TYPES[schema.type](value)) return `${path} is not ${schema.type === 'integer' ? 'an' : 'a'} ${schema.type}`;
  if (schema.enum && !schema.enum.includes(value)) return `${path} is not one of ${schema.enum.join(', ')}`;
  if (schema.type === 'array' && schema.items) {
    for (let i = 0; i < value.length; i++) {
      const p = schemaProblem(value[i], schema.items, `${path}[${i}]`);
      if (p) return p;
    }
  }
  if (schema.type === 'object') {
    const props = schema.properties ?? {};
    for (const key of schema.required ?? []) if (!(key in value)) return `${path} is missing ${key}`;
    for (const [key, v] of Object.entries(value)) {
      if (!(key in props)) {
        if (schema.additionalProperties === false) return `${path} has an unexpected ${key}`;
        continue;
      }
      const p = schemaProblem(v, props[key], path === 'the answer' ? key : `${path}.${key}`);
      if (p) return p;
    }
  }
  return null;
}

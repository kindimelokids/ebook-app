import type { JsonSchema } from './types.ts';

const TYPES: Record<string, (v: unknown) => boolean> = {
  object: (v) => v !== null && typeof v === 'object' && !Array.isArray(v),
  array: Array.isArray,
  string: (v) => typeof v === 'string',
  integer: Number.isInteger,
  number: (v) => typeof v === 'number' && Number.isFinite(v),
  boolean: (v) => typeof v === 'boolean',
};

/** The first way `value` breaks `schema`, or null. Covers the keywords the app's schemas use, including those strict mode drops. */
export function schemaProblem(value: unknown, schema: JsonSchema, path = 'the answer'): string | null {
  const s = schema as {
    type?: string; enum?: unknown[]; items?: JsonSchema; properties?: Record<string, JsonSchema>; required?: string[];
    additionalProperties?: boolean; anyOf?: JsonSchema[]; allOf?: JsonSchema[]; minLength?: number; maxLength?: number;
    minItems?: number; maxItems?: number;
  };
  if (s.type && TYPES[s.type] && !TYPES[s.type](value)) return `${path} is not of type ${s.type}`;
  if (s.enum && !s.enum.includes(value)) return `${path} is not one of ${s.enum.join(', ')}`;
  if (s.anyOf && !s.anyOf.some((sub) => schemaProblem(value, sub, path) === null)) return `${path} matches none of the allowed shapes`;
  for (const sub of s.allOf ?? []) {
    const p = schemaProblem(value, sub, path);
    if (p) return p;
  }
  if (typeof value === 'string') {
    if (s.minLength !== undefined && value.length < s.minLength) return `${path} is shorter than ${s.minLength}`;
    if (s.maxLength !== undefined && value.length > s.maxLength) return `${path} is longer than ${s.maxLength}`;
  }
  if (Array.isArray(value)) {
    if (s.minItems !== undefined && value.length < s.minItems) return `${path} has fewer than ${s.minItems} items`;
    if (s.maxItems !== undefined && value.length > s.maxItems) return `${path} has more than ${s.maxItems} items`;
    if (s.items) {
      for (let i = 0; i < value.length; i++) {
        const p = schemaProblem(value[i], s.items, `${path}[${i}]`);
        if (p) return p;
      }
    }
  }
  if (s.type === 'object' && TYPES.object(value)) {
    const object = value as Record<string, unknown>;
    const props = s.properties ?? {};
    for (const key of s.required ?? []) if (!(key in object)) return `${path} is missing ${key}`;
    for (const [key, v] of Object.entries(object)) {
      if (!(key in props)) {
        if (s.additionalProperties === false) return `${path} has an unexpected ${key}`;
        continue;
      }
      const p = schemaProblem(v, props[key], `${path}.${key}`);
      if (p) return p;
    }
  }
  return null;
}

// The keywords DeepSeek strict mode accepts (https://api-docs.deepseek.com/guides/tool_calls, read 2026-12-29).
const STRICT_KEYS = new Set(['type', 'enum', 'items', 'properties', 'required', 'additionalProperties', 'anyOf', 'description']);

/** The schema cut to what strict mode accepts: unknown keywords dropped, `oneOf` as `anyOf`, every property required, no extras. */
export function strictSchema(schema: JsonSchema): JsonSchema {
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (node === null || typeof node !== 'object') return node;
    const source = { ...(node as Record<string, unknown>) };
    if (source.oneOf && !source.anyOf) source.anyOf = source.oneOf;
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(source)) {
      if (!STRICT_KEYS.has(key)) continue;
      out[key] = key === 'properties' ? Object.fromEntries(Object.entries(v as object).map(([k, p]) => [k, walk(p)])) : walk(v);
    }
    if (out.type === 'object' && out.properties) {
      out.required = Object.keys(out.properties as object);
      out.additionalProperties = false;
    }
    return out;
  };
  return walk(schema) as JsonSchema;
}

import type { JsonSchema } from './types.ts';

type Schema = boolean | Record<string, unknown>;
type Node = Record<string, any>;

const TYPES: Record<string, (v: unknown) => boolean> = {
  object: (v) => v !== null && typeof v === 'object' && !Array.isArray(v),
  array: Array.isArray,
  string: (v) => typeof v === 'string',
  integer: Number.isInteger,
  number: (v) => typeof v === 'number' && Number.isFinite(v),
  boolean: (v) => typeof v === 'boolean',
  null: (v) => v === null,
};

/** Keywords that only describe, so a value is never judged by them. */
const NOTES = new Set(['$schema', '$id', '$comment', '$defs', 'title', 'description', 'default', 'examples']);
/** Keywords this check enforces. */
const ENFORCED = new Set([
  '$ref', 'type', 'enum', 'const', 'allOf', 'anyOf', 'oneOf', 'not', 'if', 'then', 'else',
  'properties', 'required', 'additionalProperties', 'minProperties', 'maxProperties',
  'items', 'minItems', 'maxItems', 'uniqueItems', 'contains', 'minContains', 'maxContains',
  'minLength', 'maxLength', 'pattern', 'format', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf',
]);
const FORMATS = new Set(['date-time']);

/** Where a keyword holds a schema (`one`), a list of schemas (`list`) or a map of them (`map`). */
const ONE = ['items', 'additionalProperties', 'contains', 'not', 'if', 'then', 'else'];
const LIST = ['allOf', 'anyOf', 'oneOf'];
const MAP = ['properties', '$defs'];

const isObject = TYPES.object;

const regexes = new Map<string, RegExp>();
const regex = (pattern: string): RegExp => {
  let r = regexes.get(pattern);
  if (!r) regexes.set(pattern, (r = new RegExp(pattern, 'u')));
  return r;
};

/** The name a pointer segment stands for: percent-decoded, then `~1` as `/` and `~0` as `~`; null for a malformed `%` escape. */
function segment(part: string): string | null {
  try {
    return decodeURIComponent(part).replaceAll('~1', '/').replaceAll('~0', '~');
  } catch {
    return null;
  }
}

/** A name as one pointer segment: the reverse of `segment`, without the percent escapes. */
const escapeName = (name: string): string => name.replaceAll('~', '~0').replaceAll('/', '~1');

/** The part of `root` a local reference (`#/$defs/Name`) points at, or undefined. */
function resolve(root: Schema, ref: string): Schema | undefined {
  if (ref === '#') return root;
  if (!ref.startsWith('#/')) return undefined;
  let node: unknown = root;
  for (const part of ref.slice(2).split('/')) {
    const key = segment(part);
    if (key === null || node === null || typeof node !== 'object' || !Object.hasOwn(node, key)) return undefined;
    node = (node as Record<string, unknown>)[key];
  }
  return typeof node === 'boolean' || isObject(node) ? (node as Schema) : undefined;
}

/** The place a local reference names, written the way the walk writes places (`#/$defs/Name`), or null when it is not one. */
function placeOf(ref: string): string | null {
  if (ref === '#') return ref;
  const names = ref.slice(2).split('/').map(segment);
  return names.includes(null) ? null : `#/${names.map((n) => escapeName(n as string)).join('/')}`;
}

/**
 * The first thing in `schema` this check cannot enforce, named with where it is, or null. A keyword that is neither enforced nor
 * a note, a `format` other than `date-time`, a type name that does not exist, a `pattern` that does not compile, a keyword value of
 * the wrong shape, a tuple `items`, a `$ref` that does not resolve to a schema place inside the schema and a `$ref` cycle that never
 * reaches data all count: the check refuses them rather than let a value pass unchecked, or `schemaProblem` fail after a paid call.
 */
export function unsupportedKeyword(schema: JsonSchema): string | null {
  const root = schema as Schema;
  const nodes: [Schema, string][] = [];
  const places = new Set<string>(['#']);
  const loopFree = new Set<object>();
  const walk = (node: unknown, at: string): string | null => {
    places.add(at);
    if (typeof node === 'boolean') return null;
    if (!isObject(node)) return `${at} is not a schema`;
    const s = node as Node;
    nodes.push([s, at]);
    for (const key of Object.keys(s)) {
      if (!ENFORCED.has(key) && !NOTES.has(key)) return `the schema keyword "${key}" at ${at} is not supported`;
    }
    if (s.format !== undefined && !FORMATS.has(s.format)) return `the schema keyword format "${s.format}" at ${at} is not supported`;
    const shape = wrongShape(s, at);
    if (shape) return shape;
    for (const t of [s.type ?? []].flat()) if (!Object.hasOwn(TYPES, t)) return `the schema keyword type "${t}" at ${at} is not supported`;
    if (s.$ref !== undefined && (typeof s.$ref !== 'string' || resolve(root, s.$ref) === undefined)) {
      return `the schema keyword $ref "${s.$ref}" at ${at} does not point inside the schema`;
    }
    if (s.pattern !== undefined) {
      if (typeof s.pattern !== 'string') return `the schema keyword pattern at ${at} must be a string`;
      try {
        regex(s.pattern);
      } catch {
        return `the schema keyword pattern "${s.pattern}" at ${at} is not a valid regular expression`;
      }
    }
    if (Array.isArray(s.items)) return `the schema keyword items at ${at} must be one schema, not a list`;
    for (const key of ONE) {
      if (s[key] === undefined) continue;
      const p = walk(s[key], `${at}/${key}`);
      if (p) return p;
    }
    for (const key of LIST) {
      if (s[key] === undefined) continue;
      if (!Array.isArray(s[key])) return `the schema keyword ${key} at ${at} must be a list`;
      for (const [i, sub] of (s[key] as unknown[]).entries()) {
        const p = walk(sub, `${at}/${key}/${i}`);
        if (p) return p;
      }
    }
    for (const key of MAP) {
      if (s[key] === undefined) continue;
      if (!isObject(s[key])) return `the schema keyword ${key} at ${at} must be a map`;
      for (const [name, sub] of Object.entries(s[key] as Node)) {
        const p = walk(sub, `${at}/${key}/${escapeName(name)}`);
        if (p) return p;
      }
    }
    return null;
  };
  const first = <T>(items: T[], problem: (item: T) => string | null): string | null => items.map(problem).find((p) => p !== null) ?? null;
  return (
    walk(root, '#') ??
    first(nodes, ([node, at]) =>
      typeof (node as Node).$ref !== 'string' || places.has(placeOf((node as Node).$ref) ?? '')
        ? null
        : `the schema keyword $ref "${(node as Node).$ref}" at ${at} points at something that is not a schema in this schema`,
    ) ??
    first(nodes, ([node, at]) => loop(root, node, at, loopFree))
  );
}

const COUNTS = ['minLength', 'maxLength', 'minItems', 'maxItems', 'minProperties', 'maxProperties', 'minContains', 'maxContains'];
const NUMBERS = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf'];

/** The first keyword in `s` whose value has the wrong shape (a text for a number, a boolean `exclusiveMinimum`, ...), or null. */
function wrongShape(s: Node, at: string): string | null {
  const bad = (key: string, wanted: string) => `the schema keyword ${key} at ${at} must be ${wanted}`;
  if (s.enum !== undefined && !(Array.isArray(s.enum) && s.enum.length > 0)) return bad('enum', 'a list with at least one value');
  if (s.type !== undefined && !(Array.isArray(s.type) ? s.type.length > 0 && s.type.every((t: unknown) => typeof t === 'string') : typeof s.type === 'string')) {
    return bad('type', 'a type name or a list of type names');
  }
  for (const key of LIST) if (Array.isArray(s[key]) && s[key].length === 0) return bad(key, 'a list with at least one schema');
  if (s.required !== undefined && !(Array.isArray(s.required) && s.required.every((name: unknown) => typeof name === 'string'))) {
    return bad('required', 'a list of names');
  }
  if (s.uniqueItems !== undefined && typeof s.uniqueItems !== 'boolean') return bad('uniqueItems', 'true or false');
  for (const key of COUNTS) if (s[key] !== undefined && !(Number.isInteger(s[key]) && s[key] >= 0)) return bad(key, 'a whole number, 0 or more');
  for (const key of NUMBERS) if (s[key] !== undefined && !TYPES.number(s[key])) return bad(key, 'a number');
  if (s.multipleOf !== undefined && s.multipleOf <= 0) return bad('multipleOf', 'a number above 0');
  return null;
}

/** The keywords whose subschemas judge the very same value, so a `$ref` back to where they started never reaches any data. */
const SAME_VALUE = ['allOf', 'anyOf', 'oneOf', 'not', 'if', 'then', 'else'];

/** A `$ref` cycle, found from `node`, that never goes down into an item or a property: `schemaProblem` would never end on it. */
function loop(root: Schema, start: Schema, at: string, loopFree: Set<object>): string | null {
  const onPath = new Set<object>();
  const visit = (node: Schema, where: string): string | null => {
    if (typeof node === 'boolean' || loopFree.has(node)) return null;
    if (onPath.has(node)) return `the schema keyword $ref "${where}" leads back to itself without reaching any data`;
    onPath.add(node);
    const s = node as Node;
    let problem: string | null = null;
    if (s.$ref !== undefined) problem = visit(resolve(root, s.$ref) as Schema, s.$ref);
    for (const key of SAME_VALUE) {
      const subs: Schema[] = s[key] === undefined ? [] : Array.isArray(s[key]) ? s[key] : [s[key]];
      for (const [i, sub] of subs.entries()) problem ??= visit(sub, `${where}/${key}${Array.isArray(s[key]) ? `/${i}` : ''}`);
    }
    onPath.delete(node);
    if (problem === null) loopFree.add(node);
    return problem;
  };
  return visit(start, at);
}

/** Same JSON value, whatever the order of an object's keys. */
function same(a: unknown, b: unknown): boolean {
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (isObject(a)) {
    if (!isObject(b)) return false;
    const [x, y] = [a as Node, b as Node];
    const keys = Object.keys(x);
    return keys.length === Object.keys(y).length && keys.every((k) => Object.hasOwn(y, k) && same(x[k], y[k]));
  }
  return a === b;
}

/** RFC 3339 date-time, a date that exists, and a leap second only at 23:59:60 UTC. */
function isDateTime(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|([+-])(\d{2}):(\d{2}))$/.exec(value);
  if (!m) return false;
  const [year, month, day, hour, minute, second, offHour, offMinute] = [...m.slice(1, 7), m[8], m[9]].map((x) => Number(x ?? 0));
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (!(month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth && hour <= 23 && minute <= 59 && second <= 60 && offHour <= 23 && offMinute <= 59)) return false;
  const utcMinute = (((hour * 60 + minute - (m[7] === '-' ? -1 : 1) * (offHour * 60 + offMinute)) % 1440) + 1440) % 1440;
  return second < 60 || utcMinute === 23 * 60 + 59;
}

const show = (v: unknown) => JSON.stringify(v);

/**
 * The first way `value` breaks `schema`, or null. Enforces every keyword `unsupportedKeyword` lets through, those strict mode drops
 * included (`pattern`, `format`, `minimum`, `oneOf`, `$ref`, ...). `schema` is the whole schema: `$ref` is read from it.
 */
export function schemaProblem(value: unknown, schema: JsonSchema): string | null {
  return problemsOf(value, schema, false)[0] ?? null;
}

/**
 * Every way `value` breaks `schema`, in the order they are met, or []. It reads the same keywords as `schemaProblem` and gives it
 * as its first answer; past that it goes on into each further property and item, so a defect in one is not hidden by another.
 * An identical problem (same place, same words) is given once. A node still gives one problem at most (a missing property, or a wrong type, ends that node), and a shape tried as an alternative
 * (`anyOf`, `oneOf`, `not`, `if`, `contains`) is judged whole, as `schemaProblem` judges it.
 */
export function schemaProblems(value: unknown, schema: JsonSchema): string[] {
  return problemsOf(value, schema, true);
}

function problemsOf(value: unknown, schema: JsonSchema, all: boolean): string[] {
  const root = schema as Schema;
  /** While set, a property's or an item's problem is kept here and the walk goes on; null when only the first problem is wanted. */
  let found: string[] | null = all ? [] : null;
  /** Judges `v` by `node` as a whole, as an alternative is: no problem inside it is collected, only whether there is one. */
  const alternative = (v: unknown, node: Schema, path: string): string | null => {
    const saved = found;
    found = null;
    try {
      return check(v, node, path);
    } finally {
      found = saved;
    }
  };
  /**
   * Each answer already given, by shape, value and place, and by whether problems were being collected: `allOf` and `$ref` chains
   * reach one shape many times, which without it doubles the walk with each level. Answering again from it is the same answer, and
   * the problems the first walk collected are already in `found`, where a repeat would be given once anyway.
   */
  const memo = new Map<object, Map<unknown, Map<string, string | null>>>();
  const check = (v: unknown, node: Schema, path: string): string | null => {
    if (node === true) return null;
    if (node === false) return `${path} is not allowed here`;
    let byValue = memo.get(node);
    if (!byValue) memo.set(node, (byValue = new Map()));
    let byPlace = byValue.get(v);
    if (!byPlace) byValue.set(v, (byPlace = new Map()));
    const key = `${found ? 'all' : 'first'} ${path}`;
    if (byPlace.has(key)) return byPlace.get(key) as string | null;
    const answer = judge(v, node as Node, path);
    byPlace.set(key, answer);
    return answer;
  };
  const judge = (v: unknown, s: Node, path: string): string | null => {
    if (s.$ref !== undefined) {
      const p = check(v, resolve(root, s.$ref) as Schema, path);
      if (p) return p;
    }
    if (s.type !== undefined) {
      const types: string[] = [s.type].flat();
      if (!types.some((t) => TYPES[t]?.(v))) return `${path} is not of type ${types.join(' or ')}`;
    }
    if (s.enum && !s.enum.some((e: unknown) => same(e, v))) return `${path} is not one of ${s.enum.map(show).join(', ')}`;
    if (s.const !== undefined && !same(s.const, v)) return `${path} must be ${show(s.const)}`;
    for (const sub of s.allOf ?? []) {
      const p = check(v, sub, path);
      if (p) return p;
    }
    if (s.anyOf && !s.anyOf.some((sub: Schema) => alternative(v, sub, path) === null)) return `${path} matches none of the allowed shapes`;
    if (s.oneOf) {
      const matches = s.oneOf.filter((sub: Schema) => alternative(v, sub, path) === null).length;
      if (matches === 0) return `${path} matches none of the allowed shapes`;
      if (matches > 1) return `${path} matches more than one of the shapes, which must be exclusive`;
    }
    if (s.not !== undefined && alternative(v, s.not, path) === null) return `${path} matches a shape it must not match`;
    if (s.if !== undefined) {
      const branch = alternative(v, s.if, path) === null ? s.then : s.else;
      if (branch !== undefined) {
        const p = check(v, branch, path);
        if (p) return p;
      }
    }
    if (typeof v === 'string') {
      const length = [...v].length;
      if (s.minLength !== undefined && length < s.minLength) return `${path} is shorter than ${s.minLength}`;
      if (s.maxLength !== undefined && length > s.maxLength) return `${path} is longer than ${s.maxLength}`;
      if (s.pattern !== undefined && !regex(s.pattern).test(v)) return `${path} does not match the pattern ${s.pattern}`;
      if (s.format === 'date-time' && !isDateTime(v)) return `${path} is not a date-time`;
    }
    if (typeof v === 'number') {
      if (s.minimum !== undefined && v < s.minimum) return `${path} is below the minimum: it must be at least ${s.minimum}`;
      if (s.maximum !== undefined && v > s.maximum) return `${path} is above the maximum: it must be at most ${s.maximum}`;
      if (s.exclusiveMinimum !== undefined && v <= s.exclusiveMinimum) return `${path} must be above ${s.exclusiveMinimum}`;
      if (s.exclusiveMaximum !== undefined && v >= s.exclusiveMaximum) return `${path} must be below ${s.exclusiveMaximum}`;
      if (s.multipleOf !== undefined && !Number.isInteger(v / s.multipleOf)) return `${path} is not a multiple of ${s.multipleOf}`;
    }
    if (Array.isArray(v)) {
      if (s.minItems !== undefined && v.length < s.minItems) return `${path} has fewer than ${s.minItems} items`;
      if (s.maxItems !== undefined && v.length > s.maxItems) return `${path} has more than ${s.maxItems} items`;
      if (s.uniqueItems === true && v.some((x, i) => v.findIndex((y) => same(x, y)) !== i)) return `${path} repeats an item`;
      if (s.items !== undefined) {
        for (let i = 0; i < v.length; i++) {
          const p = check(v[i], s.items, `${path}[${i}]`);
          if (p) {
            if (!found) return p;
            found.push(p);
          }
        }
      }
      if (s.contains !== undefined) {
        const found = v.filter((x) => alternative(x, s.contains, path) === null).length;
        const least = s.minContains ?? 1;
        if (found < least) return `${path} must contain at least ${least} matching item${least === 1 ? '' : 's'}, it has ${found}`;
        if (s.maxContains !== undefined && found > s.maxContains) return `${path} may contain at most ${s.maxContains} matching items, it has ${found}`;
      }
    }
    if (isObject(v)) {
      const object = v as Node;
      const keys = Object.keys(object);
      if (s.minProperties !== undefined && keys.length < s.minProperties) return `${path} must have at least ${s.minProperties} properties`;
      if (s.maxProperties !== undefined && keys.length > s.maxProperties) return `${path} must have at most ${s.maxProperties} properties`;
      for (const key of s.required ?? []) if (!Object.hasOwn(object, key)) return `${path} is missing ${key}`;
      const props: Node = s.properties ?? {};
      for (const key of keys) {
        const sub: Schema | undefined = Object.hasOwn(props, key) ? props[key] : s.additionalProperties;
        if (sub === undefined) continue;
        if (!Object.hasOwn(props, key) && sub === false) return `${path} has an unexpected ${key}`;
        const p = check(object[key], sub, `${path}.${key}`);
        if (p) {
          if (!found) return p;
          found.push(p);
        }
      }
    }
    return null;
  };
  const last = check(value, root, 'the answer');
  // Two shapes of one schema can refuse the same place in the same words (a body that is not an object): that problem is given once.
  return [...new Set([...(found ?? []), ...(last ? [last] : [])])];
}

// The keywords DeepSeek strict mode accepts (https://api-docs.deepseek.com/guides/tool_calls, read 2026-12-29).
const STRICT_KEYS = new Set(['type', 'enum', 'items', 'properties', 'required', 'additionalProperties', 'anyOf', 'description']);

/**
 * The schema cut to what strict mode accepts: unknown keywords dropped, `oneOf` as `anyOf`, a `const` as a one-value `enum`, a `$ref`
 * replaced by the shape it points to (strict mode reads neither `$ref` nor `$defs` as the book schema writes them), every property
 * required, no extras. A `$ref` that leads back to itself cannot be sent this way and is refused by name.
 */
export function strictSchema(schema: JsonSchema): JsonSchema {
  const following: string[] = [];
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (node === null || typeof node !== 'object') return node;
    const source = { ...(node as Record<string, unknown>) };
    if (typeof source.$ref === 'string') {
      const ref = source.$ref;
      if (following.includes(ref)) throw new Error(`strict mode cannot send a recursive schema ($ref ${ref}).`);
      const target = resolve(schema as Schema, ref);
      delete source.$ref;
      following.push(ref);
      try {
        return walk({ ...(isObject(target) ? (target as Record<string, unknown>) : {}), ...source });
      } finally {
        following.pop();
      }
    }
    if (source.oneOf && !source.anyOf) source.anyOf = source.oneOf;
    if (source.const !== undefined && !source.enum) source.enum = [source.const];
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

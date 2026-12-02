import { isPlainObject } from "./event.ts";

export type FieldTypeName =
  | "string"
  | "number"
  | "boolean"
  | "object"
  | "array"
  | "null"
  | "undefined";

export interface FieldOperators {
  $eq?: unknown;
  $ne?: unknown;
  $gt?: number | string;
  $gte?: number | string;
  $lt?: number | string;
  $lte?: number | string;
  $in?: readonly unknown[];
  $nin?: readonly unknown[];
  $contains?: unknown;
  $len?: number | Pick<FieldOperators, "$eq" | "$ne" | "$gt" | "$gte" | "$lt" | "$lte">;
  $exists?: boolean;
  $type?: FieldTypeName | readonly FieldTypeName[];
  $regex?: string;
  $not?: FieldCondition;
}

export type FieldCondition = unknown | FieldOperators;

export interface QueryFilter {
  $and?: readonly QueryFilter[];
  $or?: readonly QueryFilter[];
  $not?: QueryFilter;
  [field: string]: unknown;
}

const KNOWN_FIELD_OPS = new Set([
  "$eq",
  "$ne",
  "$gt",
  "$gte",
  "$lt",
  "$lte",
  "$in",
  "$nin",
  "$contains",
  "$len",
  "$exists",
  "$type",
  "$regex",
  "$not",
]);

const KNOWN_TOP_OPS = new Set(["$and", "$or", "$not"]);
const FORBIDDEN_PATH_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);

const MAX_QUERY_DEPTH = 16;
const MAX_REGEX_LEN = 256;
const MAX_REGEX_INPUT_LEN = 4096;

/**
 * Rejects common ReDoS patterns (nested quantifiers, backreferences, overly long patterns).
 */
export function isSafeRegexPattern(pattern: string): boolean {
  if (typeof pattern !== "string" || pattern.length === 0 || pattern.length > MAX_REGEX_LEN) {
    return false;
  }
  // Reject backreferences like \1, \2
  if (/\\[1-9]/.test(pattern)) return false;
  // Reject nested quantifiers such as (a+)+, (a*)*, (a+)*, (.+){2,}, (a|aa)+
  if (/\([^)]*[+*][^)]*\)[+*{]/.test(pattern)) return false;
  if (/\([^)]*\|[^)]*\)[+*{]/.test(pattern)) return false;
  // Reject adjacent quantifiers like a++ or a**
  if (/[+*?}\]]\s*[+*]/.test(pattern)) return false;
  try {
    new RegExp(pattern);
    return true;
  } catch {
    return false;
  }
}

export function validateQueryStructure(
  query: unknown,
  depth = 0,
): { ok: true } | { ok: false; reason: string } {
  if (depth > MAX_QUERY_DEPTH) {
    return { ok: false, reason: "query exceeds maximum nesting depth" };
  }
  if (!isPlainObject(query)) {
    return { ok: false, reason: "query must be a plain object" };
  }

  for (const [key, val] of Object.entries(query)) {
    if (key.startsWith("$")) {
      if (!KNOWN_TOP_OPS.has(key)) {
        return { ok: false, reason: `unknown top-level operator: ${key}` };
      }
      if (key === "$and" || key === "$or") {
        if (!Array.isArray(val) || val.length === 0) {
          return { ok: false, reason: `${key} must be a non-empty array` };
        }
        for (const sub of val) {
          const r = validateQueryStructure(sub, depth + 1);
          if (!r.ok) return r;
        }
      } else if (key === "$not") {
        const r = validateQueryStructure(val, depth + 1);
        if (!r.ok) return r;
      }
      continue;
    }

    const segments = key.split(".");
    for (const seg of segments) {
      if (FORBIDDEN_PATH_SEGMENTS.has(seg)) {
        return { ok: false, reason: `forbidden field path segment: ${seg}` };
      }
    }

    const condCheck = validateFieldCondition(val, depth + 1);
    if (!condCheck.ok) return condCheck;
  }

  return { ok: true };
}

function validateFieldCondition(
  cond: unknown,
  depth: number,
): { ok: true } | { ok: false; reason: string } {
  if (depth > MAX_QUERY_DEPTH) {
    return { ok: false, reason: "field condition exceeds maximum nesting depth" };
  }
  if (!isPlainObject(cond)) return { ok: true };

  const keys = Object.keys(cond);
  const hasDollar = keys.some((k) => k.startsWith("$"));
  if (!hasDollar) return { ok: true };

  for (const [op, val] of Object.entries(cond)) {
    if (!KNOWN_FIELD_OPS.has(op)) {
      return { ok: false, reason: `unknown field operator: ${op}` };
    }
    if (op === "$regex") {
      if (typeof val !== "string" || !isSafeRegexPattern(val)) {
        return { ok: false, reason: "unsafe or invalid $regex pattern" };
      }
    } else if (op === "$in" || op === "$nin") {
      if (!Array.isArray(val)) {
        return { ok: false, reason: `${op} expects an array` };
      }
    } else if (op === "$not") {
      const r = validateFieldCondition(val, depth + 1);
      if (!r.ok) return r;
    } else if (op === "$len" && isPlainObject(val)) {
      const r = validateFieldCondition(val, depth + 1);
      if (!r.ok) return r;
    }
  }
  return { ok: true };
}

export function getFieldPath(doc: Record<string, unknown>, path: string): unknown {
  if (!path.includes(".")) {
    return FORBIDDEN_PATH_SEGMENTS.has(path) ? undefined : doc[path];
  }
  const parts = path.split(".");
  let cur: unknown = doc;
  for (const part of parts) {
    if (FORBIDDEN_PATH_SEGMENTS.has(part)) return undefined;
    if (cur === null || cur === undefined || typeof cur !== "object") {
      return undefined;
    }
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (const k of ka) {
      if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
      if (!deepEqual(a[k], b[k])) return false;
    }
    return true;
  }
  return false;
}

function getValueType(value: unknown): FieldTypeName {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (Array.isArray(value)) return "array";
  const t = typeof value;
  if (t === "string" || t === "number" || t === "boolean") return t;
  return "object";
}

function isOperatorObject(cond: unknown): cond is FieldOperators {
  if (!isPlainObject(cond)) return false;
  const keys = Object.keys(cond);
  return keys.length > 0 && keys.every((k) => k.startsWith("$"));
}

function matchesFieldCondition(value: unknown, cond: unknown): boolean {
  if (!isOperatorObject(cond)) {
    // Mongo-style shorthand: if doc field is an array and cond is a scalar, match if array contains scalar
    if (Array.isArray(value) && !Array.isArray(cond)) {
      return value.some((item) => deepEqual(item, cond));
    }
    return deepEqual(value, cond);
  }

  for (const [op, expected] of Object.entries(cond)) {
    switch (op) {
      case "$eq":
        if (!deepEqual(value, expected)) return false;
        break;
      case "$ne":
        if (deepEqual(value, expected)) return false;
        break;
      case "$gt":
        if (!compareComparable(value, expected, (a, b) => a > b)) return false;
        break;
      case "$gte":
        if (!compareComparable(value, expected, (a, b) => a >= b)) return false;
        break;
      case "$lt":
        if (!compareComparable(value, expected, (a, b) => a < b)) return false;
        break;
      case "$lte":
        if (!compareComparable(value, expected, (a, b) => a <= b)) return false;
        break;
      case "$in": {
        if (!Array.isArray(expected)) return false;
        if (Array.isArray(value)) {
          if (!value.some((v) => expected.some((e) => deepEqual(v, e)))) return false;
        } else {
          if (!expected.some((e) => deepEqual(value, e))) return false;
        }
        break;
      }
      case "$nin": {
        if (!Array.isArray(expected)) return false;
        if (Array.isArray(value)) {
          if (value.some((v) => expected.some((e) => deepEqual(v, e)))) return false;
        } else {
          if (expected.some((e) => deepEqual(value, e))) return false;
        }
        break;
      }
      case "$contains": {
        if (typeof value === "string") {
          if (typeof expected !== "string" || !value.includes(expected)) return false;
        } else if (Array.isArray(value)) {
          if (!value.some((item) => deepEqual(item, expected))) return false;
        } else {
          return false;
        }
        break;
      }
      case "$len": {
        const len =
          typeof value === "string" || Array.isArray(value) ? value.length : null;
        if (len === null) return false;
        if (typeof expected === "number") {
          if (len !== expected) return false;
        } else if (isOperatorObject(expected)) {
          if (!matchesFieldCondition(len, expected)) return false;
        } else {
          return false;
        }
        break;
      }
      case "$exists": {
        const exists = value !== undefined;
        if (exists !== Boolean(expected)) return false;
        break;
      }
      case "$type": {
        const actual = getValueType(value);
        if (Array.isArray(expected)) {
          if (!expected.includes(actual)) return false;
        } else if (actual !== expected) {
          return false;
        }
        break;
      }
      case "$regex": {
        if (typeof value !== "string" || typeof expected !== "string") return false;
        if (value.length > MAX_REGEX_INPUT_LEN || !isSafeRegexPattern(expected)) {
          return false;
        }
        if (!new RegExp(expected).test(value)) return false;
        break;
      }
      case "$not": {
        if (matchesFieldCondition(value, expected)) return false;
        break;
      }
      default:
        return false;
    }
  }
  return true;
}

function compareComparable(
  a: unknown,
  b: unknown,
  fn: (x: number | string, y: number | string) => boolean,
): boolean {
  if (typeof a === "number" && typeof b === "number") {
    return !Number.isNaN(a) && !Number.isNaN(b) && fn(a, b);
  }
  if (typeof a === "string" && typeof b === "string") {
    return fn(a, b);
  }
  return false;
}

/**
 * Evaluates a Mongo-style query / stateless validator against a document.
 * Returns `false` safely if the query contains invalid or unsafe operators.
 */
export function matchesQuery(
  doc: Record<string, unknown>,
  query: QueryFilter,
): boolean {
  const check = validateQueryStructure(query);
  if (!check.ok) return false;
  return evalQuery(doc, query);
}

function evalQuery(doc: Record<string, unknown>, query: QueryFilter): boolean {
  for (const [key, cond] of Object.entries(query)) {
    if (key === "$and") {
      const clauses = cond as readonly QueryFilter[];
      if (!clauses.every((sub) => evalQuery(doc, sub))) return false;
    } else if (key === "$or") {
      const clauses = cond as readonly QueryFilter[];
      if (!clauses.some((sub) => evalQuery(doc, sub))) return false;
    } else if (key === "$not") {
      if (evalQuery(doc, cond as QueryFilter)) return false;
    } else {
      const value = getFieldPath(doc, key);
      if (!matchesFieldCondition(value, cond)) return false;
    }
  }
  return true;
}

export interface SortSpec {
  [field: string]: 1 | -1 | "asc" | "desc";
}

export function sortDocuments<T extends Record<string, unknown>>(
  docs: readonly T[],
  sort?: SortSpec,
): T[] {
  const copy = [...docs];
  if (!sort) return copy;
  const entries = Object.entries(sort);
  if (entries.length === 0) return copy;

  copy.sort((a, b) => {
    for (const [field, dir] of entries) {
      const mult = dir === -1 || dir === "desc" ? -1 : 1;
      const va = getFieldPath(a, field);
      const vb = getFieldPath(b, field);
      if (va === vb) continue;
      if (va === undefined || va === null) return 1 * mult;
      if (vb === undefined || vb === null) return -1 * mult;
      if (typeof va === "number" && typeof vb === "number") {
        return (va < vb ? -1 : 1) * mult;
      }
      const sa = String(va);
      const sb = String(vb);
      if (sa !== sb) return (sa < sb ? -1 : 1) * mult;
    }
    return 0;
  });
  return copy;
}

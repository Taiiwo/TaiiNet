import type { OwnershipRule, TaiiEvent } from "./event.ts";
import { isPlainObject } from "./event.ts";
import { getFieldPath, type QueryFilter } from "./query.ts";

export type CollectionMode = "lww" | "set" | "log";

export interface CustomReducerContext<T extends Record<string, unknown>> {
  existing: T | null;
  deleted: boolean;
  event: TaiiEvent;
}

export interface CustomReducerResult<T extends Record<string, unknown>> {
  data: T;
  deleted: boolean;
}

export type CustomReducer<T extends Record<string, unknown>> = (
  ctx: CustomReducerContext<T>,
) => CustomReducerResult<T> | null;

export interface CollectionDefinition<
  T extends Record<string, unknown> = Record<string, unknown>,
> {
  /** Materialized view semantics: mutable LWW entity, idempotent set, or append-only log */
  mode: CollectionMode;
  /** Who can mutate an entityId. Defaults: "author" for lww/set, "any" for log */
  ownership?: OwnershipRule;
  /** Indexed fields for publisher-side topic fan-out */
  indexes?: readonly string[];
  /** Opt-in to emit `idx:<collection>:*` for global collection-wide feeds */
  globalIndex?: boolean;
  /** For `set` mode: tuple of payload/event fields defining set uniqueness */
  uniqueBy?: readonly string[];
  /** Stateless Mongo-style validation predicate enforced on write and ingest */
  validate?: QueryFilter;
  /** Optional custom event-level stateless validator (e.g., binding payload.author === event.pubkey) */
  customValidate?: (event: TaiiEvent) => boolean;
  /** Optional custom reducer escape hatch */
  reduce?: CustomReducer<T>;
  /** Phantom type carrier for TypeScript schema inference */
  readonly _type?: T;
}

export type SchemaCollections = Record<string, CollectionDefinition<any>>;

export interface TaiiSchema<TCollections extends SchemaCollections = SchemaCollections> {
  readonly collections: TCollections;
}

export type CollectionRecord<
  TSchema extends TaiiSchema,
  K extends keyof TSchema["collections"],
> = TSchema["collections"][K] extends CollectionDefinition<infer T>
  ? T
  : Record<string, unknown>;

export function defineCollection<T extends Record<string, unknown>>(
  def: Omit<CollectionDefinition<T>, "_type">,
): CollectionDefinition<T> {
  return def as CollectionDefinition<T>;
}

export function defineSchema<TCollections extends SchemaCollections>(
  collections: TCollections,
): TaiiSchema<TCollections> {
  return { collections };
}

export function resolveOwnership(def: CollectionDefinition<any>): OwnershipRule {
  if (def.ownership) return def.ownership;
  return def.mode === "log" ? "any" : "author";
}

export function formatTopicKey(
  collection: string,
  field: string,
  value: string | number | boolean,
): string {
  return `idx:${collection}:${field}:${encodeURIComponent(String(value))}`;
}

export function formatGlobalTopicKey(collection: string): string {
  return `idx:${collection}:*`;
}

/**
 * Computes deterministic publisher-side index topic keys for a record payload.
 */
export function extractIndexes(
  collectionName: string,
  def: CollectionDefinition<any>,
  payload: Record<string, unknown>,
  meta?: { pubkey?: string; entityId?: string },
): string[] {
  const topics = new Set<string>();
  const fields = def.indexes ?? [];

  for (const field of fields) {
    let val = getFieldPath(payload, field);
    if (val === undefined && (field === "author" || field === "pubkey") && meta?.pubkey) {
      val = meta.pubkey;
    }
    if (val === undefined && field === "entityId" && meta?.entityId) {
      val = meta.entityId;
    }
    if (val === undefined || val === null) continue;

    if (Array.isArray(val)) {
      for (const item of val) {
        if (typeof item === "string" || typeof item === "number" || typeof item === "boolean") {
          if (String(item).length > 0) {
            topics.add(formatTopicKey(collectionName, field, item));
          }
        }
      }
    } else if (
      typeof val === "string" ||
      typeof val === "number" ||
      typeof val === "boolean"
    ) {
      if (String(val).length > 0) {
        topics.add(formatTopicKey(collectionName, field, val));
      }
    }
  }

  if (def.globalIndex) {
    topics.add(formatGlobalTopicKey(collectionName));
  }

  return Array.from(topics).sort();
}

export class UnindexedQueryError extends Error {
  readonly collection: string;
  constructor(collection: string, detail?: string) {
    super(
      `Unindexed network query on collection "${collection}"${detail ? `: ${detail}` : ""}. ` +
        `Add an indexed field to the query, set globalIndex: true on the collection, or pass { localOnly: true }.`,
    );
    this.name = "UnindexedQueryError";
    this.collection = collection;
  }
}

export interface QueryTopicPlan {
  topics: string[];
  localOnly: boolean;
}

/**
 * Extracts deterministic topic keys covering a query, choosing the narrowest
 * indexed constraint available.
 */
export function planQueryTopics(
  collectionName: string,
  def: CollectionDefinition<any>,
  query: QueryFilter,
  opts?: { localOnly?: boolean },
): QueryTopicPlan {
  if (opts?.localOnly) {
    return { topics: [], localOnly: true };
  }

  const indexedSet = new Set(def.indexes ?? []);
  const planned = extractTopicsForQueryNode(collectionName, indexedSet, query);

  if (planned && planned.length > 0) {
    return {
      topics: Array.from(new Set(planned)).sort(),
      localOnly: false,
    };
  }

  if (def.globalIndex) {
    return {
      topics: [formatGlobalTopicKey(collectionName)],
      localOnly: false,
    };
  }

  throw new UnindexedQueryError(collectionName);
}

function extractTopicsForQueryNode(
  collection: string,
  indexedSet: Set<string>,
  query: QueryFilter,
): string[] | null {
  const candidates: string[][] = [];

  if (Array.isArray(query.$and)) {
    for (const clause of query.$and) {
      const sub = extractTopicsForQueryNode(collection, indexedSet, clause);
      if (sub && sub.length > 0) candidates.push(sub);
    }
  }

  if (Array.isArray(query.$or)) {
    const union = new Set<string>();
    let allIndexable = query.$or.length > 0;
    for (const clause of query.$or) {
      const sub = extractTopicsForQueryNode(collection, indexedSet, clause);
      if (!sub || sub.length === 0) {
        allIndexable = false;
        break;
      }
      for (const t of sub) union.add(t);
    }
    if (allIndexable) {
      candidates.push(Array.from(union));
    }
  }

  for (const [field, cond] of Object.entries(query)) {
    if (field.startsWith("$")) continue;
    if (!indexedSet.has(field)) continue;

    const extracted = extractValuesFromCondition(cond);
    if (extracted && extracted.length > 0) {
      candidates.push(
        extracted.map((v) => formatTopicKey(collection, field, v)),
      );
    }
  }

  if (candidates.length === 0) return null;

  // Pick narrowest candidate (fewest topics to join)
  candidates.sort((a, b) => a.length - b.length);
  return candidates[0] ?? null;
}

function extractValuesFromCondition(
  cond: unknown,
): (string | number | boolean)[] | null {
  if (typeof cond === "string" || typeof cond === "number" || typeof cond === "boolean") {
    return [cond];
  }
  if (!isPlainObject(cond)) return null;

  if ("$eq" in cond) {
    const v = cond.$eq;
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      return [v];
    }
  }
  if ("$contains" in cond) {
    const v = cond.$contains;
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      return [v];
    }
  }
  if ("$in" in cond && Array.isArray(cond.$in)) {
    const vals: (string | number | boolean)[] = [];
    for (const item of cond.$in) {
      if (typeof item === "string" || typeof item === "number" || typeof item === "boolean") {
        vals.push(item);
      } else {
        return null;
      }
    }
    return vals.length > 0 ? vals : null;
  }
  return null;
}

/**
 * Parses a `--pin` CLI filter spec into topic key(s).
 * Accepts either:
 *  - raw topic key string: `idx:posts:tags:rust` or `*`
 *  - JSON filter: `{"collection":"posts","tags":"rust"}` or `{"collection":"posts"}`
 */
export function parsePinSpec(spec: string): {
  mode: "all" | "topics";
  topics: string[];
  filter?: { collection: string; query: QueryFilter };
} {
  let trimmed = spec.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith("'") && trimmed.endsWith("'")) ||
      (trimmed.startsWith('"') && trimmed.endsWith('"')))
  ) {
    trimmed = trimmed.slice(1, -1).trim();
  }
  if (trimmed === "*" || trimmed.toLowerCase() === "all") {
    return { mode: "all", topics: ["*"] };
  }
  if (trimmed.startsWith("idx:") || trimmed.startsWith("enc:")) {
    return { mode: "topics", topics: [trimmed] };
  }
  if (trimmed.startsWith("{")) {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    const collection = parsed.collection;
    if (typeof collection !== "string" || collection.length === 0) {
      throw new Error(`Invalid pin JSON: missing "collection" string`);
    }
    const topics: string[] = [];
    const query: QueryFilter = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (k === "collection") continue;
      query[k] = v;
      if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
        topics.push(formatTopicKey(collection, k, v));
      } else if (Array.isArray(v)) {
        for (const item of v) {
          if (typeof item === "string" || typeof item === "number" || typeof item === "boolean") {
            topics.push(formatTopicKey(collection, k, item));
          }
        }
      }
    }
    if (topics.length === 0) {
      topics.push(formatGlobalTopicKey(collection));
    }
    return {
      mode: "topics",
      topics: Array.from(new Set(topics)).sort(),
      filter: { collection, query },
    };
  }
  throw new Error(`Unrecognized pin spec: "${spec}"`);
}

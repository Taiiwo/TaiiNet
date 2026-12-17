import {
  compareEventOrder,
  normalizeIndexes,
  type TaiiEvent,
  verifyEntityOwnership,
} from "./event.ts";
import { getFieldPath, matchesQuery } from "./query.ts";
import { type CollectionDefinition, resolveOwnership } from "./schema.ts";

export interface FieldVersion {
  createdAt: number;
  id: string;
}

export interface MaterializedEntity {
  collection: string;
  entityId: string;
  pubkey: string;
  data: Record<string, unknown>;
  deleted: boolean;
  createdAt: number;
  updatedAt: number;
  lastEventId: string;
  indexes: string[];
  fieldVersions: Record<string, FieldVersion>;
}

export type ReduceResult =
  | { status: "applied"; entity: MaterializedEntity }
  | { status: "ignored"; reason: string };

/**
 * Derives a deterministic, self-certifying entityId for `set` mode collections.
 */
export function deriveSetEntityId(
  pubkey: string,
  uniqueBy: readonly string[],
  payload: Record<string, unknown>,
): string {
  const parts: string[] = [];
  for (const field of uniqueBy) {
    if (field === "pubkey" || field === "author") {
      parts.push(pubkey);
    } else {
      const val = getFieldPath(payload, field);
      if (val === undefined || val === null) {
        throw new Error(`Missing required uniqueBy field "${field}" for set entity`);
      }
      parts.push(encodeURIComponent(String(val)));
    }
  }
  return `${pubkey}:set:${parts.join(":")}`;
}

/**
 * Deterministic, order-independent reducer for materialized views.
 * - Enforces self-certifying ownership (rejects unauthorized patch/delete)
 * - Enforces collection-level stateless validator (omission-based integrity)
 * - Handles out-of-order `delete` before `put` and older `patch` after newer `patch`
 */
export function reduceEvent(
  def: CollectionDefinition<any>,
  existing: MaterializedEntity | null,
  event: TaiiEvent,
): ReduceResult {
  const ownership = resolveOwnership(def);

  if (def.customValidate && !def.customValidate(event)) {
    return { status: "ignored", reason: "event failed custom collection validator" };
  }

  if (def.mode === "log") {
    if (def.validate && !matchesQuery(event.payload, def.validate)) {
      return { status: "ignored", reason: "payload failed collection validator" };
    }
    const entityId = event.entityId ?? event.id;
    if (existing) {
      return { status: "ignored", reason: "log event already exists" };
    }
    return {
      status: "applied",
      entity: {
        collection: event.collection,
        entityId,
        pubkey: event.pubkey,
        data: { ...event.payload },
        deleted: false,
        createdAt: event.createdAt,
        updatedAt: event.createdAt,
        lastEventId: event.id,
        indexes: normalizeIndexes(event.indexes),
        fieldVersions: {},
      },
    };
  }

  if (!verifyEntityOwnership(event, ownership)) {
    return { status: "ignored", reason: "unauthorized entity mutation" };
  }

  const entityId = event.entityId!;

  // Custom reducer escape hatch
  if (def.reduce) {
    if (event.kind !== "delete" && def.validate && !matchesQuery(event.payload, def.validate)) {
      return { status: "ignored", reason: "payload failed collection validator" };
    }
    const res = def.reduce({
      existing: existing?.data ?? null,
      deleted: existing?.deleted ?? false,
      event,
    });
    if (!res) {
      return { status: "ignored", reason: "custom reducer ignored event" };
    }
    return {
      status: "applied",
      entity: {
        collection: event.collection,
        entityId,
        pubkey: event.pubkey,
        data: res.data,
        deleted: res.deleted,
        createdAt: existing ? Math.min(existing.createdAt, event.createdAt) : event.createdAt,
        updatedAt: existing ? Math.max(existing.updatedAt, event.createdAt) : event.createdAt,
        lastEventId: event.id,
        indexes: normalizeIndexes([...(existing?.indexes ?? []), ...event.indexes]),
        fieldVersions: existing?.fieldVersions ?? {},
      },
    };
  }

  // `set` mode: idempotent membership (LWW between put/event and delete)
  if (def.mode === "set") {
    if (def.uniqueBy && def.uniqueBy.length > 0 && event.kind !== "delete") {
      try {
        const expected = deriveSetEntityId(event.pubkey, def.uniqueBy, event.payload);
        if (entityId !== expected) {
          return { status: "ignored", reason: "set entityId mismatch with uniqueBy" };
        }
      } catch {
        return { status: "ignored", reason: "missing uniqueBy fields" };
      }
    }

    if (event.kind !== "delete" && def.validate && !matchesQuery(event.payload, def.validate)) {
      return { status: "ignored", reason: "payload failed collection validator" };
    }

    if (existing) {
      const cmp = compareEventOrder(
        { createdAt: event.createdAt, id: event.id },
        { createdAt: existing.updatedAt, id: existing.lastEventId },
      );
      if (cmp <= 0) {
        return { status: "ignored", reason: "stale set event" };
      }
    }

    return {
      status: "applied",
      entity: {
        collection: event.collection,
        entityId,
        pubkey: event.pubkey,
        data: event.kind === "delete" ? (existing?.data ?? {}) : { ...event.payload },
        deleted: event.kind === "delete",
        createdAt: existing ? Math.min(existing.createdAt, event.createdAt) : event.createdAt,
        updatedAt: event.createdAt,
        lastEventId: event.id,
        indexes: normalizeIndexes([...(existing?.indexes ?? []), ...event.indexes]),
        fieldVersions: {},
      },
    };
  }

  // `lww` mode: per-field LWW-Element-Map with sticky delete tombstone
  const mergedIndexes = normalizeIndexes([
    ...(existing?.indexes ?? []),
    ...event.indexes,
  ]);

  if (event.kind === "delete") {
    const isNewer =
      !existing ||
      compareEventOrder(
        { createdAt: event.createdAt, id: event.id },
        { createdAt: existing.updatedAt, id: existing.lastEventId },
      ) > 0;
    return {
      status: "applied",
      entity: {
        collection: event.collection,
        entityId,
        pubkey: event.pubkey,
        data: existing?.data ?? {},
        deleted: true,
        createdAt: existing ? Math.min(existing.createdAt, event.createdAt) : event.createdAt,
        updatedAt: isNewer ? event.createdAt : existing!.updatedAt,
        lastEventId: isNewer ? event.id : existing!.lastEventId,
        indexes: mergedIndexes,
        fieldVersions: existing?.fieldVersions ?? {},
      },
    };
  }

  // Sticky tombstone: once deleted, older/out-of-order puts or patches never resurrect
  if (existing?.deleted) {
    if (mergedIndexes.length !== existing.indexes.length) {
      return {
        status: "applied",
        entity: {
          ...existing,
          indexes: mergedIndexes,
        },
      };
    }
    return { status: "ignored", reason: "entity is tombstoned" };
  }

  // Merge fields using per-field LWW timestamps `(createdAt, id)`
  const nextData: Record<string, unknown> = existing ? { ...existing.data } : {};
  const nextVersions: Record<string, FieldVersion> = existing
    ? { ...existing.fieldVersions }
    : {};
  let changed = !existing;

  for (const [k, v] of Object.entries(event.payload)) {
    const prevVer = nextVersions[k];
    if (
      !prevVer ||
      compareEventOrder(
        { createdAt: event.createdAt, id: event.id },
        prevVer,
      ) > 0
    ) {
      nextData[k] = v;
      nextVersions[k] = { createdAt: event.createdAt, id: event.id };
      changed = true;
    }
  }

  // Validate resulting document (for `put` always validate; for `patch` validate merged doc when complete or non-empty)
  if (def.validate) {
    const docToValidate = event.kind === "put" ? event.payload : nextData;
    if (!matchesQuery(docToValidate, def.validate)) {
      return { status: "ignored", reason: "payload failed collection validator" };
    }
  }

  if (!changed && mergedIndexes.length === (existing?.indexes.length ?? 0)) {
    return { status: "ignored", reason: "older event superseded by newer fields" };
  }

  const isNewerOverall =
    !existing ||
    compareEventOrder(
      { createdAt: event.createdAt, id: event.id },
      { createdAt: existing.updatedAt, id: existing.lastEventId },
    ) > 0;

  return {
    status: "applied",
    entity: {
      collection: event.collection,
      entityId,
      pubkey: event.pubkey,
      data: nextData,
      deleted: false,
      createdAt: existing ? Math.min(existing.createdAt, event.createdAt) : event.createdAt,
      updatedAt: isNewerOverall ? event.createdAt : existing!.updatedAt,
      lastEventId: isNewerOverall ? event.id : existing!.lastEventId,
      indexes: mergedIndexes,
      fieldVersions: nextVersions,
    },
  };
}

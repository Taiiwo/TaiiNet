import { canonicalBytes, sha256Hex, utf8ToBytes } from "./canonical.ts";
import {
  type Identity,
  isValidHex64,
  isValidHex128,
  randomLocalId,
  signHash,
  verifyHash,
} from "./identity.ts";

export type EventKind = "put" | "patch" | "delete" | "event";
export type OwnershipRule = "author" | "self" | "any";

export interface UnsignedTaiiEvent {
  v: 1;
  pubkey: string;
  createdAt: number;
  collection: string;
  kind: EventKind;
  entityId?: string;
  indexes: string[];
  payload: Record<string, unknown>;
}

export interface TaiiEvent extends UnsignedTaiiEvent {
  id: string;
  sig: string;
}

export interface CreateEventInput {
  collection: string;
  kind: EventKind;
  entityId?: string;
  indexes: string[];
  payload: Record<string, unknown>;
  createdAt?: number;
}

export type EventVerificationResult =
  | { ok: true; event: TaiiEvent }
  | { ok: false; reason: string };

export const DEFAULT_MAX_EVENT_BYTES = 64 * 1024;
const VALID_KINDS = new Set<EventKind>(["put", "patch", "delete", "event"]);

export function normalizeIndexes(indexes: readonly string[]): string[] {
  const set = new Set<string>();
  for (const idx of indexes) {
    if (typeof idx === "string" && idx.length > 0) {
      set.add(idx);
    }
  }
  return Array.from(set).sort();
}

export function computeEventId(unsigned: UnsignedTaiiEvent): string {
  const canonicalPayload: Record<string, unknown> = {
    v: unsigned.v,
    pubkey: unsigned.pubkey,
    createdAt: unsigned.createdAt,
    collection: unsigned.collection,
    kind: unsigned.kind,
    indexes: unsigned.indexes,
    payload: unsigned.payload,
  };
  if (unsigned.entityId !== undefined) {
    canonicalPayload.entityId = unsigned.entityId;
  }
  return sha256Hex(canonicalBytes(canonicalPayload));
}

export function createEvent(
  identity: Identity,
  input: CreateEventInput,
): TaiiEvent {
  const unsigned: UnsignedTaiiEvent = {
    v: 1,
    pubkey: identity.pubkey,
    createdAt: input.createdAt ?? Date.now(),
    collection: input.collection,
    kind: input.kind,
    ...(input.entityId !== undefined ? { entityId: input.entityId } : {}),
    indexes: normalizeIndexes(input.indexes),
    payload: input.payload,
  };
  const id = computeEventId(unsigned);
  const sig = signHash(id, identity.privkey);
  return {
    ...unsigned,
    id,
    sig,
  };
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function estimateEventBytes(event: unknown): number {
  try {
    return utf8ToBytes(JSON.stringify(event)).byteLength;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

export function verifyEvent(
  raw: unknown,
  opts?: { maxBytes?: number },
): EventVerificationResult {
  const maxBytes = opts?.maxBytes ?? DEFAULT_MAX_EVENT_BYTES;

  if (!isPlainObject(raw)) {
    return { ok: false, reason: "event must be a plain object" };
  }

  if (estimateEventBytes(raw) > maxBytes) {
    return { ok: false, reason: `event exceeds max byte size (${maxBytes})` };
  }

  if (raw.v !== 1) {
    return { ok: false, reason: "unsupported event version" };
  }
  if (!isValidHex64(raw.id)) {
    return { ok: false, reason: "invalid event id format" };
  }
  if (!isValidHex64(raw.pubkey)) {
    return { ok: false, reason: "invalid pubkey format" };
  }
  if (!isValidHex128(raw.sig)) {
    return { ok: false, reason: "invalid signature format" };
  }
  if (
    typeof raw.createdAt !== "number" ||
    !Number.isInteger(raw.createdAt) ||
    raw.createdAt < 0
  ) {
    return { ok: false, reason: "invalid createdAt timestamp" };
  }
  if (typeof raw.collection !== "string" || raw.collection.length === 0 || raw.collection.length > 128) {
    return { ok: false, reason: "invalid collection name" };
  }
  if (typeof raw.kind !== "string" || !VALID_KINDS.has(raw.kind as EventKind)) {
    return { ok: false, reason: "invalid event kind" };
  }
  if (raw.entityId !== undefined && (typeof raw.entityId !== "string" || raw.entityId.length === 0 || raw.entityId.length > 256)) {
    return { ok: false, reason: "invalid entityId" };
  }
  if (!Array.isArray(raw.indexes) || raw.indexes.length > 128) {
    return { ok: false, reason: "invalid indexes array" };
  }
  for (const idx of raw.indexes) {
    if (typeof idx !== "string" || idx.length === 0 || idx.length > 256) {
      return { ok: false, reason: "invalid index entry" };
    }
  }
  if (!isPlainObject(raw.payload)) {
    return { ok: false, reason: "payload must be a plain object" };
  }

  const event = raw as unknown as TaiiEvent;
  let expectedId: string;
  try {
    expectedId = computeEventId({
      v: event.v,
      pubkey: event.pubkey,
      createdAt: event.createdAt,
      collection: event.collection,
      kind: event.kind,
      ...(event.entityId !== undefined ? { entityId: event.entityId } : {}),
      indexes: event.indexes,
      payload: event.payload,
    });
  } catch (err) {
    return {
      ok: false,
      reason: `canonicalization failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (expectedId !== event.id) {
    return { ok: false, reason: "event id hash mismatch" };
  }
  if (!verifyHash(event.id, event.sig, event.pubkey)) {
    return { ok: false, reason: "invalid Ed25519 signature" };
  }

  return { ok: true, event };
}

/** Deterministic total ordering: createdAt ascending, tie-break by id ascending. */
export function compareEventOrder(
  a: { createdAt: number; id: string },
  b: { createdAt: number; id: string },
): number {
  if (a.createdAt !== b.createdAt) {
    return a.createdAt < b.createdAt ? -1 : 1;
  }
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

/** Self-certifying entity ID: `<ownerPubkey>:<localId>` */
export function makeEntityId(ownerPubkey: string, localId?: string): string {
  const suffix = localId ?? randomLocalId();
  return `${ownerPubkey}:${suffix}`;
}

export function parseEntityOwner(
  entityId: string,
  ownership: OwnershipRule,
): string | null {
  if (ownership === "self") {
    return isValidHex64(entityId) ? entityId : null;
  }
  if (ownership === "author") {
    const colon = entityId.indexOf(":");
    if (colon !== 64) return null;
    const prefix = entityId.slice(0, 64);
    return isValidHex64(prefix) ? prefix : null;
  }
  return null;
}

export function verifyEntityOwnership(
  event: TaiiEvent,
  ownership: OwnershipRule,
): boolean {
  if (ownership === "any") return true;
  if (!event.entityId) return false;
  const owner = parseEntityOwner(event.entityId, ownership);
  return owner !== null && owner === event.pubkey;
}

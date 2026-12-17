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
  /** Optional causal parent event IDs (hash-chain DAG pointers for omission detection) */
  prev?: string[];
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
  /** Optional causal parent event IDs on the same topic(s) */
  prev?: string[];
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
  if (unsigned.prev && unsigned.prev.length > 0) {
    canonicalPayload.prev = unsigned.prev;
  }
  return sha256Hex(canonicalBytes(canonicalPayload));
}

export function normalizePrevIds(prev?: readonly string[]): string[] | undefined {
  if (!prev || prev.length === 0) return undefined;
  const set = new Set<string>();
  for (const id of prev) {
    if (isValidHex64(id)) set.add(id);
  }
  const sorted = Array.from(set).sort().slice(0, 8);
  return sorted.length > 0 ? sorted : undefined;
}

export function createEvent(
  identity: Identity,
  input: CreateEventInput,
): TaiiEvent {
  const normalizedPrev = normalizePrevIds(input.prev);
  const unsigned: UnsignedTaiiEvent = {
    v: 1,
    pubkey: identity.pubkey,
    createdAt: input.createdAt ?? Date.now(),
    collection: input.collection,
    kind: input.kind,
    ...(input.entityId !== undefined ? { entityId: input.entityId } : {}),
    indexes: normalizeIndexes(input.indexes),
    payload: input.payload,
    ...(normalizedPrev ? { prev: normalizedPrev } : {}),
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
  if (raw.prev !== undefined) {
    if (!Array.isArray(raw.prev) || raw.prev.length > 8) {
      return { ok: false, reason: "invalid prev causal parent array" };
    }
    for (const p of raw.prev) {
      if (!isValidHex64(p)) {
        return { ok: false, reason: "invalid prev event id hash" };
      }
    }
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
      ...(event.prev && event.prev.length > 0 ? { prev: event.prev } : {}),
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

export interface EphemeralSignatureInput {
  id: string;
  topic: string;
  from: string;
  pubkey: string;
  to?: string;
  payload: unknown;
  ts: number;
}

/**
 * Computes canonical SHA-256 digest of an Ephemeral frame for Ed25519 signing.
 */
export function computeEphemeralHash(input: EphemeralSignatureInput): string {
  const canonical: Record<string, unknown> = {
    v: 1,
    kind: "ephemeral",
    id: input.id,
    topic: input.topic,
    from: input.from,
    pubkey: input.pubkey,
    payload: input.payload,
    ts: input.ts,
  };
  if (input.to !== undefined) {
    canonical.to = input.to;
  }
  return sha256Hex(canonicalBytes(canonical));
}

export function signEphemeralFrame(
  input: EphemeralSignatureInput,
  privkeyHex: string,
): string {
  return signHash(computeEphemeralHash(input), privkeyHex);
}

export function verifyEphemeralFrame(
  input: EphemeralSignatureInput & { sig?: string },
  opts?: { maxAgeMs?: number; now?: number },
): boolean {
  if (!input.sig || !isValidHex64(input.pubkey) || !isValidHex128(input.sig)) {
    return false;
  }
  const now = opts?.now ?? Date.now();
  const maxAgeMs = opts?.maxAgeMs ?? 5 * 60_000;
  if (
    typeof input.ts !== "number" ||
    !Number.isFinite(input.ts) ||
    Math.abs(now - input.ts) > maxAgeMs
  ) {
    return false;
  }
  try {
    const hash = computeEphemeralHash(input);
    return verifyHash(hash, input.sig, input.pubkey);
  } catch {
    return false;
  }
}

/**
 * Counts leading zero bits in a 64-char hex SHA-256 hash (for lightweight anti-squatting PoW).
 */
export function countLeadingZeroBits(hexHash: string): number {
  let bits = 0;
  for (let i = 0; i < hexHash.length; i++) {
    const nibble = Number.parseInt(hexHash[i]!, 16);
    if (Number.isNaN(nibble)) return bits;
    if (nibble === 0) {
      bits += 4;
    } else {
      if ((nibble & 0x8) === 0) bits += 1;
      if ((nibble & 0xc) === 0) bits += 1;
      if ((nibble & 0xe) === 0) bits += 1;
      break;
    }
  }
  return bits;
}

/**
 * Computes a lightweight Proof-of-Work nonce binding `(handle, ownerPubkey)` to deter
 * automated handle squatting without any central server.
 */
export function mineHandlePow(
  handle: string,
  ownerPubkey: string,
  difficultyBits = 12,
): string {
  for (let n = 0; n < 2_000_000; n++) {
    const nonce = n.toString(36);
    const h = sha256Hex(
      utf8ToBytes(`taiinet-handle-pow-v1:${handle}:${ownerPubkey}:${nonce}`),
    );
    if (countLeadingZeroBits(h) >= difficultyBits) {
      return nonce;
    }
  }
  return "0";
}

export function verifyHandlePow(
  handle: string,
  ownerPubkey: string,
  nonce: unknown,
  difficultyBits = 12,
): boolean {
  if (typeof nonce !== "string" || nonce.length === 0 || nonce.length > 32) {
    return false;
  }
  const h = sha256Hex(
    utf8ToBytes(`taiinet-handle-pow-v1:${handle}:${ownerPubkey}:${nonce}`),
  );
  return countLeadingZeroBits(h) >= difficultyBits;
}

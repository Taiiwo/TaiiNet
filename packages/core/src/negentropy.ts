import { bytesToHex, hexToBytes, sha256Bytes } from "./canonical.ts";

/**
 * Symmetric Negentropy v1 range-based set reconciliation.
 * Items are ordered by (timestamp ASC, id ASC) where id is a 32-byte SHA-256 hash.
 *
 * Protocol guarantees for any two sets A and B:
 * - Peer A's accumulated `needIds` === exact `B \ A`
 * - Peer B's accumulated `needIds` === exact `A \ B`
 * - Zero false positives, zero missed items, O(log N) rounds and O(Δ + log N) bandwidth.
 */

export const NEGENTROPY_PROTOCOL_VERSION = 0x61;
const ID_SIZE = 32;
const FP_SIZE = 16;
const BUCKETS = 16;
const ID_LIST_THRESHOLD = 16;
const INFINITY_TS = Number.MAX_SAFE_INTEGER;

const RangeMode = {
  Skip: 0,
  Fingerprint: 1,
  /** Full list of sender's IDs in [prevBound, currBound) */
  IdList: 2,
  /** Exact IDs sender has in [prevBound, currBound) that receiver was missing */
  IdListDelta: 3,
} as const;

type RangeMode = (typeof RangeMode)[keyof typeof RangeMode];

export interface NegentropyItem {
  timestamp: number;
  /** 64-char hex SHA-256 event ID */
  id: string;
}

interface InternalItem {
  timestamp: number;
  idBytes: Uint8Array;
  idHex: string;
}

interface Bound {
  timestamp: number;
  idPrefix: Uint8Array;
}

const ZERO_BOUND: Bound = { timestamp: 0, idPrefix: new Uint8Array(0) };
const INF_BOUND: Bound = { timestamp: INFINITY_TS, idPrefix: new Uint8Array(0) };

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const diff = a[i]! - b[i]!;
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  if (a.length === b.length) return 0;
  return a.length < b.length ? -1 : 1;
}

function compareItemToBound(item: InternalItem, bound: Bound): number {
  if (item.timestamp !== bound.timestamp) {
    return item.timestamp < bound.timestamp ? -1 : 1;
  }
  return compareBytes(item.idBytes, bound.idPrefix);
}

function minimalBound(prev: InternalItem, curr: InternalItem): Bound {
  if (curr.timestamp !== prev.timestamp) {
    return { timestamp: curr.timestamp, idPrefix: new Uint8Array(0) };
  }
  let shared = 0;
  while (shared < ID_SIZE && prev.idBytes[shared] === curr.idBytes[shared]) {
    shared++;
  }
  return {
    timestamp: curr.timestamp,
    idPrefix: curr.idBytes.slice(0, Math.min(shared + 1, ID_SIZE)),
  };
}

class ByteWriter {
  private chunks: Uint8Array[] = [];
  private total = 0;

  writeByte(b: number): void {
    this.chunks.push(Uint8Array.of(b & 0xff));
    this.total += 1;
  }

  writeBytes(bytes: Uint8Array): void {
    if (bytes.length === 0) return;
    this.chunks.push(bytes);
    this.total += bytes.length;
  }

  writeVarint(n: number): void {
    if (n < 0 || !Number.isFinite(n)) {
      throw new RangeError(`Invalid varint: ${n}`);
    }
    let v = BigInt(Math.floor(n));
    const bytes: number[] = [];
    do {
      bytes.push(Number(v & 0x7fn));
      v >>= 7n;
    } while (v > 0n);
    bytes.reverse();
    for (let i = 0; i < bytes.length - 1; i++) {
      bytes[i]! |= 0x80;
    }
    this.writeBytes(Uint8Array.from(bytes));
  }

  finish(): Uint8Array {
    const out = new Uint8Array(this.total);
    let offset = 0;
    for (const c of this.chunks) {
      out.set(c, offset);
      offset += c.length;
    }
    return out;
  }
}

class ByteReader {
  offset = 0;
  private readonly buf: Uint8Array;
  constructor(buf: Uint8Array) {
    this.buf = buf;
  }

  get remaining(): number {
    return this.buf.length - this.offset;
  }

  readByte(): number {
    if (this.offset >= this.buf.length) {
      throw new Error("Unexpected EOF reading byte");
    }
    return this.buf[this.offset++]!;
  }

  readBytes(len: number): Uint8Array {
    if (this.offset + len > this.buf.length) {
      throw new Error("Unexpected EOF reading bytes");
    }
    const slice = this.buf.subarray(this.offset, this.offset + len);
    this.offset += len;
    return slice;
  }

  readVarint(): number {
    let result = 0n;
    let count = 0;
    while (true) {
      const b = this.readByte();
      result = (result << 7n) | BigInt(b & 0x7f);
      if (++count > 10) throw new Error("Varint overflow");
      if ((b & 0x80) === 0) break;
    }
    return Number(result);
  }
}

function encodeVarintBytes(n: number): Uint8Array {
  const w = new ByteWriter();
  w.writeVarint(n);
  return w.finish();
}

function computeFingerprint(
  items: readonly InternalItem[],
  lower: number,
  upper: number,
): Uint8Array {
  const acc = new Uint32Array(8);
  for (let i = lower; i < upper; i++) {
    const id = items[i]!.idBytes;
    let carry = 0;
    for (let w = 0; w < 8; w++) {
      const off = w * 4;
      const word =
        (id[off]! |
          (id[off + 1]! << 8) |
          (id[off + 2]! << 16) |
          (id[off + 3]! << 24)) >>>
        0;
      const sum = acc[w]! + word + carry;
      acc[w] = sum >>> 0;
      carry = sum > 0xffffffff ? 1 : 0;
    }
  }
  const countBytes = encodeVarintBytes(upper - lower);
  const preimage = new Uint8Array(ID_SIZE + countBytes.length);
  for (let w = 0; w < 8; w++) {
    const off = w * 4;
    const word = acc[w]!;
    preimage[off] = word & 0xff;
    preimage[off + 1] = (word >>> 8) & 0xff;
    preimage[off + 2] = (word >>> 16) & 0xff;
    preimage[off + 3] = (word >>> 24) & 0xff;
  }
  preimage.set(countBytes, ID_SIZE);
  return sha256Bytes(preimage).slice(0, FP_SIZE);
}

export interface ReconcileStep {
  /** Next binary message to send to peer, or null if no further messages needed */
  nextMessage: Uint8Array | null;
  /** Event IDs we have that the peer is missing */
  haveIds: string[];
  /** Event IDs the peer has that we are missing */
  needIds: string[];
}

export class Negentropy {
  private readonly items: InternalItem[];

  constructor(items: readonly NegentropyItem[], opts?: { sinceTs?: number }) {
    const sinceTs = opts?.sinceTs ?? 0;
    const dedup = new Map<string, InternalItem>();
    for (const item of items) {
      if (item.timestamp < sinceTs) continue;
      if (dedup.has(item.id)) continue;
      dedup.set(item.id, {
        timestamp: item.timestamp,
        idHex: item.id,
        idBytes: hexToBytes(item.id),
      });
    }
    this.items = Array.from(dedup.values()).sort((a, b) => {
      if (a.timestamp !== b.timestamp) return a.timestamp < b.timestamp ? -1 : 1;
      return compareBytes(a.idBytes, b.idBytes);
    });
  }

  get size(): number {
    return this.items.length;
  }

  /**
   * Produces the opening reconciliation message: a single 16-byte fingerprint
   * over `[0, ∞)` so identical sets finish in 1 round-trip (~20 bytes).
   */
  initiate(): Uint8Array {
    const out = new ByteWriter();
    out.writeByte(NEGENTROPY_PROTOCOL_VERSION);
    this.encodeBound(out, INF_BOUND, 0);
    out.writeVarint(RangeMode.Fingerprint);
    out.writeBytes(computeFingerprint(this.items, 0, this.items.length));
    return out.finish();
  }

  /** Processes an incoming binary message and returns next message + exact diff IDs. */
  reconcile(msg: Uint8Array): ReconcileStep {
    const reader = new ByteReader(msg);
    const version = reader.readByte();
    if (version !== NEGENTROPY_PROTOCOL_VERSION) {
      throw new Error(`Unsupported Negentropy protocol version: 0x${version.toString(16)}`);
    }

    const out = new ByteWriter();
    out.writeByte(NEGENTROPY_PROTOCOL_VERSION);

    const haveIds: string[] = [];
    const needIds: string[] = [];

    let prevBound: Bound = ZERO_BOUND;
    let prevIndex = 0;
    let lastInTs = 0;
    let lastOutTs = 0;
    let skipPending = false;
    let hasNonSkipOutput = false;

    const flushSkip = (bound: Bound) => {
      if (!skipPending) return;
      lastOutTs = this.encodeBound(out, bound, lastOutTs);
      out.writeVarint(RangeMode.Skip);
      skipPending = false;
    };

    while (reader.remaining > 0) {
      const { bound: currBound, nextLastTs } = this.decodeBound(reader, lastInTs);
      lastInTs = nextLastTs;
      const mode = reader.readVarint() as RangeMode;

      const lower = prevIndex;
      const upper = this.findUpperBound(lower, currBound);

      if (mode === RangeMode.Skip) {
        skipPending = true;
      } else if (mode === RangeMode.Fingerprint) {
        const theirFp = reader.readBytes(FP_SIZE);
        const ourFp = computeFingerprint(this.items, lower, upper);
        if (compareBytes(theirFp, ourFp) === 0) {
          skipPending = true;
        } else {
          flushSkip(prevBound);
          lastOutTs = this.splitRange(lower, upper, currBound, out, lastOutTs);
          hasNonSkipOutput = true;
        }
      } else if (mode === RangeMode.IdList) {
        const count = reader.readVarint();
        const theirSet = new Set<string>();
        for (let i = 0; i < count; i++) {
          theirSet.add(bytesToHex(reader.readBytes(ID_SIZE)));
        }

        const localOnly: InternalItem[] = [];
        for (let i = lower; i < upper; i++) {
          const item = this.items[i]!;
          if (theirSet.has(item.idHex)) {
            theirSet.delete(item.idHex);
          } else {
            haveIds.push(item.idHex);
            localOnly.push(item);
          }
        }
        for (const id of theirSet) {
          needIds.push(id);
        }

        if (localOnly.length === 0) {
          skipPending = true;
        } else {
          flushSkip(prevBound);
          lastOutTs = this.encodeBound(out, currBound, lastOutTs);
          out.writeVarint(RangeMode.IdListDelta);
          out.writeVarint(localOnly.length);
          for (const item of localOnly) {
            out.writeBytes(item.idBytes);
          }
          hasNonSkipOutput = true;
        }
      } else if (mode === RangeMode.IdListDelta) {
        const count = reader.readVarint();
        for (let i = 0; i < count; i++) {
          needIds.push(bytesToHex(reader.readBytes(ID_SIZE)));
        }
        skipPending = true;
      } else {
        throw new Error(`Unknown Negentropy mode: ${mode}`);
      }

      prevBound = currBound;
      prevIndex = upper;
    }

    if (!hasNonSkipOutput) {
      return {
        nextMessage: null,
        haveIds,
        needIds,
      };
    }

    return {
      nextMessage: out.finish(),
      haveIds,
      needIds,
    };
  }

  private splitRange(
    lower: number,
    upper: number,
    upperBound: Bound,
    out: ByteWriter,
    lastOutTs: number,
  ): number {
    const numElems = upper - lower;
    if (numElems <= ID_LIST_THRESHOLD) {
      lastOutTs = this.encodeBound(out, upperBound, lastOutTs);
      out.writeVarint(RangeMode.IdList);
      out.writeVarint(numElems);
      for (let i = lower; i < upper; i++) {
        out.writeBytes(this.items[i]!.idBytes);
      }
      return lastOutTs;
    }

    const itemsPerBucket = Math.floor(numElems / BUCKETS);
    const bucketsWithExtra = numElems % BUCKETS;
    let curr = lower;

    for (let i = 0; i < BUCKETS; i++) {
      const bucketSize = itemsPerBucket + (i < bucketsWithExtra ? 1 : 0);
      const next = curr + bucketSize;
      const fp = computeFingerprint(this.items, curr, next);
      const bound =
        i === BUCKETS - 1
          ? upperBound
          : minimalBound(this.items[next - 1]!, this.items[next]!);
      lastOutTs = this.encodeBound(out, bound, lastOutTs);
      out.writeVarint(RangeMode.Fingerprint);
      out.writeBytes(fp);
      curr = next;
    }
    return lastOutTs;
  }

  private findUpperBound(startIndex: number, bound: Bound): number {
    if (bound.timestamp === INFINITY_TS) return this.items.length;
    let lo = startIndex;
    let hi = this.items.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (compareItemToBound(this.items[mid]!, bound) < 0) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    return lo;
  }

  private encodeBound(out: ByteWriter, bound: Bound, lastTs: number): number {
    if (bound.timestamp === INFINITY_TS) {
      out.writeVarint(0);
      out.writeVarint(0);
      return lastTs;
    }
    const delta = bound.timestamp - lastTs + 1;
    out.writeVarint(delta);
    out.writeVarint(bound.idPrefix.length);
    out.writeBytes(bound.idPrefix);
    return bound.timestamp;
  }

  private decodeBound(
    reader: ByteReader,
    lastTs: number,
  ): { bound: Bound; nextLastTs: number } {
    const encodedTs = reader.readVarint();
    const idLen = reader.readVarint();
    const idPrefix = idLen > 0 ? reader.readBytes(idLen) : new Uint8Array(0);
    if (encodedTs === 0) {
      return { bound: INF_BOUND, nextLastTs: lastTs };
    }
    const ts = lastTs + (encodedTs - 1);
    return {
      bound: { timestamp: ts, idPrefix },
      nextLastTs: ts,
    };
  }
}

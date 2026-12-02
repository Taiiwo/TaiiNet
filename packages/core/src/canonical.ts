import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils";

/**
 * RFC 8785 (JCS) deterministic canonical JSON serializer.
 * - Object keys sorted lexicographically by UTF-16 code units
 * - Undefined object properties omitted
 * - Rejects NaN / Infinity; normalizes -0 to 0
 */
export function canonicalJson(value: unknown): string {
  if (value === null) return "null";

  const t = typeof value;
  if (t === "boolean") return value ? "true" : "false";
  if (t === "number") {
    if (!Number.isFinite(value as number)) {
      throw new TypeError("Canonical JSON does not allow NaN or Infinity");
    }
    return Object.is(value, -0) ? "0" : JSON.stringify(value);
  }
  if (t === "string") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const parts = new Array<string>(value.length);
    for (let i = 0; i < value.length; i++) {
      const item = value[i];
      parts[i] = item === undefined ? "null" : canonicalJson(item);
    }
    return `[${parts.join(",")}]`;
  }
  if (t === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    const parts: string[] = [];
    for (const k of keys) {
      const v = obj[k];
      if (v === undefined) continue;
      parts.push(`${JSON.stringify(k)}:${canonicalJson(v)}`);
    }
    return `{${parts.join(",")}}`;
  }

  throw new TypeError(`Unsupported value type in canonical JSON: ${t}`);
}

export function canonicalBytes(value: unknown): Uint8Array {
  return utf8ToBytes(canonicalJson(value));
}

export function sha256Bytes(data: Uint8Array | string): Uint8Array {
  const bytes = typeof data === "string" ? utf8ToBytes(data) : data;
  return sha256(bytes);
}

export function sha256Hex(data: Uint8Array | string): string {
  return bytesToHex(sha256Bytes(data));
}

export { bytesToHex, hexToBytes, utf8ToBytes };

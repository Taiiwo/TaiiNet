import { ed25519 } from "@noble/curves/ed25519";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";

export interface Identity {
  /** 32-byte Ed25519 public key encoded as 64 lowercase hex characters */
  pubkey: string;
  /** 32-byte Ed25519 private key encoded as 64 lowercase hex characters */
  privkey: string;
}

const HEX_64_RE = /^[0-9a-f]{64}$/;
const HEX_128_RE = /^[0-9a-f]{128}$/;

export function isValidHex64(value: unknown): value is string {
  return typeof value === "string" && HEX_64_RE.test(value);
}

export function isValidHex128(value: unknown): value is string {
  return typeof value === "string" && HEX_128_RE.test(value);
}

export function generateIdentity(): Identity {
  const privBytes = ed25519.utils.randomPrivateKey();
  const pubBytes = ed25519.getPublicKey(privBytes);
  return {
    pubkey: bytesToHex(pubBytes),
    privkey: bytesToHex(privBytes),
  };
}

export function identityFromPrivateKey(privkeyHex: string): Identity {
  const normalized = privkeyHex.trim().toLowerCase();
  if (!isValidHex64(normalized)) {
    throw new Error("Invalid Ed25519 private key: expected 64 hex characters");
  }
  const pubBytes = ed25519.getPublicKey(hexToBytes(normalized));
  return {
    pubkey: bytesToHex(pubBytes),
    privkey: normalized,
  };
}

export function exportIdentity(identity: Identity): string {
  return `taii1:${identity.privkey}`;
}

export function importIdentity(exported: string): Identity {
  const trimmed = exported.trim();
  const raw = trimmed.startsWith("taii1:") ? trimmed.slice(6) : trimmed;
  return identityFromPrivateKey(raw);
}

export function signHash(hashHex: string, privkeyHex: string): string {
  const sig = ed25519.sign(hexToBytes(hashHex), hexToBytes(privkeyHex));
  return bytesToHex(sig);
}

export function verifyHash(
  hashHex: string,
  sigHex: string,
  pubkeyHex: string,
): boolean {
  if (!isValidHex64(hashHex) || !isValidHex128(sigHex) || !isValidHex64(pubkeyHex)) {
    return false;
  }
  try {
    return ed25519.verify(
      hexToBytes(sigHex),
      hexToBytes(hashHex),
      hexToBytes(pubkeyHex),
    );
  } catch {
    return false;
  }
}

export function randomLocalId(byteLength = 12): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

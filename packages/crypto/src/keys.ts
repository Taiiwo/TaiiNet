import {
  ed25519,
  edwardsToMontgomeryPriv,
  edwardsToMontgomeryPub,
  x25519,
} from "@noble/curves/ed25519";
import { hkdf } from "@noble/hashes/hkdf";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex, hexToBytes, type Identity, utf8ToBytes } from "@taiinet/core";

export interface X25519KeyPair {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
  publicKeyHex: string;
}

export interface PairwiseDmChannel {
  /** Stable opaque topic routed on relays/mesh (reveals zero participants) */
  topicId: string;
  /** 32-byte XChaCha20-Poly1305 symmetric key shared only by the two peers */
  key: Uint8Array;
  /** Hex key for local serialization */
  keyHex: string;
  /** Deterministic sorted pair fingerprint (local use only) */
  pairHash: string;
}

export function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  crypto.getRandomValues(out);
  return out;
}

export function generateSymmetricKey(): Uint8Array {
  return randomBytes(32);
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function base64UrlDecode(str: string): Uint8Array {
  const pad = str.length % 4 === 0 ? "" : "=".repeat(4 - (str.length % 4));
  const b64 = str.replace(/-/g, "+").replace(/_/g, "/") + pad;
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

/**
 * Deterministically converts a TaiiNet Ed25519 identity into an X25519 keypair
 * for ECDH key agreement and sealed-box encryption, with zero changes to existing
 * `taii1:` recovery keys.
 */
export function identityToX25519(identity: Identity): X25519KeyPair {
  const privBytes = hexToBytes(identity.privkey);
  const pubBytes = hexToBytes(identity.pubkey);
  const xPriv = edwardsToMontgomeryPriv(privBytes);
  const xPub = edwardsToMontgomeryPub(pubBytes);
  return {
    publicKey: xPub,
    secretKey: xPriv,
    publicKeyHex: bytesToHex(xPub),
  };
}

/**
 * Converts another peer's 32-byte hex Ed25519 public key into their X25519 public key.
 */
export function ed25519PubkeyToX25519(pubkeyHex: string): Uint8Array {
  return edwardsToMontgomeryPub(hexToBytes(pubkeyHex));
}

/**
 * Derives a deterministic 32-byte shared secret between `myIdentity` and `theirPubkeyHex`.
 * Output is identical whether computed by Alice(Bob) or Bob(Alice).
 */
export function deriveSharedSecret(
  myIdentity: Identity,
  theirPubkeyHex: string,
  info = "taiinet-ecdh-v1",
): Uint8Array {
  const mine = identityToX25519(myIdentity);
  const theirs = ed25519PubkeyToX25519(theirPubkeyHex);
  const shared = x25519.getSharedSecret(mine.secretKey, theirs);
  const sortedPubs = [myIdentity.pubkey, theirPubkeyHex].sort().join(":");
  const salt = sha256(utf8ToBytes(`taiinet-pair:${sortedPubs}`));
  return hkdf(sha256, shared, salt, utf8ToBytes(info), 32);
}

/**
 * Derives an opaque, unlinkable routing topic ID from a secret channel key.
 * Relays & blind seeders route and Negentropy-sync `enc:<hex>` without learning
 * the channel name, space ID, or participants.
 */
export function deriveOpaqueTopicId(
  channelKey: Uint8Array,
  domain = "taiinet-opaque-topic-v1",
): string {
  const digest = hkdf(
    sha256,
    channelKey,
    utf8ToBytes("taiinet-topic-salt"),
    utf8ToBytes(domain),
    16,
  );
  return `enc:${bytesToHex(digest)}`;
}

/**
 * Derives the symmetric key and opaque routing topic for a 1:1 E2EE DM channel.
 * Both Alice and Bob independently derive the exact same `topicId` and `key`.
 */
export function deriveDmChannel(
  myIdentity: Identity,
  theirPubkeyHex: string,
): PairwiseDmChannel {
  const key = deriveSharedSecret(myIdentity, theirPubkeyHex, "taiinet-dm-key-v1");
  const topicId = deriveOpaqueTopicId(key, "taiinet-dm-topic-v1");
  const sorted = [myIdentity.pubkey, theirPubkeyHex].sort().join(":");
  const pairHash = bytesToHex(sha256(utf8ToBytes(sorted))).slice(0, 24);
  return {
    topicId,
    key,
    keyHex: bytesToHex(key),
    pairHash,
  };
}

/**
 * Computes an opaque inbox topic for a recipient's pubkey so senders can drop
 * encrypted DM/group/server invitations without exposing sender identity or contents.
 */
export function deriveInboxTopic(recipientPubkeyHex: string): string {
  const digest = sha256(utf8ToBytes(`taiinet-inbox-v1:${recipientPubkeyHex}`));
  return `idx:envelopes:topic:inbox_${bytesToHex(digest).slice(0, 24)}`;
}

/**
 * Generates an ephemeral X25519 keypair for one-shot sealed boxes.
 */
export function generateEphemeralX25519(): X25519KeyPair {
  const secretKey = x25519.utils.randomPrivateKey();
  const publicKey = x25519.getPublicKey(secretKey);
  return {
    secretKey,
    publicKey,
    publicKeyHex: bytesToHex(publicKey),
  };
}

/**
 * Signs arbitrary bytes using an Ed25519 identity.
 */
export function signBytes(identity: Identity, data: Uint8Array): string {
  return bytesToHex(ed25519.sign(data, hexToBytes(identity.privkey)));
}

/**
 * Verifies an Ed25519 signature over arbitrary bytes.
 */
export function verifyBytes(
  pubkeyHex: string,
  data: Uint8Array,
  sigHex: string,
): boolean {
  try {
    return ed25519.verify(hexToBytes(sigHex), data, hexToBytes(pubkeyHex));
  } catch {
    return false;
  }
}

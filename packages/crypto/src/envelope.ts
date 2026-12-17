import { xchacha20poly1305 } from "@noble/ciphers/chacha";
import { x25519 } from "@noble/curves/ed25519";
import { hkdf } from "@noble/hashes/hkdf";
import { sha256 } from "@noble/hashes/sha256";
import {
  bytesToHex,
  canonicalJson,
  hexToBytes,
  type Identity,
  type TaiiEvent,
  utf8ToBytes,
  verifyEvent,
} from "@taiinet/core";
import {
  base64UrlDecode,
  base64UrlEncode,
  ed25519PubkeyToX25519,
  generateEphemeralX25519,
  generateSymmetricKey,
  identityToX25519,
  randomBytes,
  signBytes,
  verifyBytes,
} from "./keys.ts";

const textDecoder = new TextDecoder();

export interface EncryptedEnvelope {
  v: 1;
  /** Opaque routing topic (e.g. `enc:<hex>`) — bound as AEAD associated data */
  topicId: string;
  /** Group key epoch number — bound as AEAD associated data */
  epoch: number;
  /** 24-byte XChaCha20-Poly1305 nonce (base64url) */
  nonce: string;
  /** AEAD ciphertext + Poly1305 tag (base64url) */
  ciphertext: string;
  /** Coarsened or exact timestamp for Negentropy range ordering */
  createdAt: number;
}

export interface SealedBox {
  v: 1;
  /** Ephemeral X25519 public key (hex) */
  epk: string;
  /** 24-byte nonce (base64url) */
  nonce: string;
  /** XChaCha20-Poly1305 ciphertext containing signed inner payload (base64url) */
  ciphertext: string;
}

export interface EncryptedBlobResult {
  ciphertext: Uint8Array;
  keyB64: string;
  nonceB64: string;
}

export function encryptBytes(
  plaintext: Uint8Array,
  key: Uint8Array,
  aad?: string,
): { nonce: string; ciphertext: string } {
  if (key.byteLength !== 32) {
    throw new Error("XChaCha20-Poly1305 key must be 32 bytes");
  }
  const nonce = randomBytes(24);
  const aadBytes = aad ? utf8ToBytes(aad) : undefined;
  const cipher = xchacha20poly1305(key, nonce, aadBytes);
  const ct = cipher.encrypt(plaintext);
  return {
    nonce: base64UrlEncode(nonce),
    ciphertext: base64UrlEncode(ct),
  };
}

export function decryptBytes(
  nonceB64: string,
  ciphertextB64: string,
  key: Uint8Array,
  aad?: string,
): Uint8Array {
  if (key.byteLength !== 32) {
    throw new Error("XChaCha20-Poly1305 key must be 32 bytes");
  }
  const nonce = base64UrlDecode(nonceB64);
  const ct = base64UrlDecode(ciphertextB64);
  const aadBytes = aad ? utf8ToBytes(aad) : undefined;
  const cipher = xchacha20poly1305(key, nonce, aadBytes);
  return cipher.decrypt(ct);
}

/**
 * Encrypts a signed `TaiiEvent` into a blind-seedable `EncryptedEnvelope`.
 * Relays and blind persistence nodes observe ONLY `topicId`, `epoch`, `createdAt`,
 * and opaque `ciphertext` — zero plaintext message text, author pubkeys, or channel names.
 */
export function sealSignedEvent(
  innerEvent: TaiiEvent,
  channelKey: Uint8Array,
  topicId: string,
  epoch = 0,
  coarsenMs = 0,
): EncryptedEnvelope {
  const aad = `${topicId}:${epoch}`;
  const plaintext = utf8ToBytes(canonicalJson(innerEvent));
  const { nonce, ciphertext } = encryptBytes(plaintext, channelKey, aad);
  const createdAt =
    coarsenMs > 0
      ? Math.floor(innerEvent.createdAt / coarsenMs) * coarsenMs
      : innerEvent.createdAt;
  return {
    v: 1,
    topicId,
    epoch,
    nonce,
    ciphertext,
    createdAt,
  };
}

/**
 * Decrypts an `EncryptedEnvelope` and cryptographically verifies the inner Ed25519
 * `TaiiEvent` signature and content hash. Throws if AEAD tag or Ed25519 signature fails.
 */
export function openSignedEvent(
  envelope: EncryptedEnvelope,
  resolveKey: (epoch: number) => Uint8Array | undefined,
): TaiiEvent {
  const key = resolveKey(envelope.epoch);
  if (!key) {
    throw new Error(`Missing decryption key for epoch ${envelope.epoch}`);
  }
  const aad = `${envelope.topicId}:${envelope.epoch}`;
  const plaintext = decryptBytes(envelope.nonce, envelope.ciphertext, key, aad);
  const parsed = JSON.parse(textDecoder.decode(plaintext)) as TaiiEvent;
  const check = verifyEvent(parsed);
  if (!check.ok) {
    throw new Error(
      `Inner signed TaiiEvent failed Ed25519 verification: ${check.reason}`,
    );
  }
  return check.event;
}

/**
 * Encrypts & signs an arbitrary JSON payload for a specific recipient's Ed25519 pubkey
 * using an ephemeral X25519 key (forward-secret sender anonymity on the wire).
 * Used for DM notifications, Group Chat key grants, Private Server invites, and epoch rotations.
 */
export function sealForRecipient(
  senderIdentity: Identity,
  recipientPubkeyHex: string,
  payload: unknown,
  context = "taiinet-sealed-box-v1",
): SealedBox {
  const eph = generateEphemeralX25519();
  const recipientXPub = ed25519PubkeyToX25519(recipientPubkeyHex);
  const shared = x25519.getSharedSecret(eph.secretKey, recipientXPub);
  const symKey = hkdf(
    sha256,
    shared,
    eph.publicKey,
    utf8ToBytes(`${context}:${recipientPubkeyHex}`),
    32,
  );

  const innerBody = canonicalJson({
    senderPubkey: senderIdentity.pubkey,
    recipientPubkey: recipientPubkeyHex,
    context,
    payload,
  });
  const sig = signBytes(senderIdentity, utf8ToBytes(innerBody));
  const signedBundle = utf8ToBytes(
    JSON.stringify({
      senderPubkey: senderIdentity.pubkey,
      sig,
      payload,
    }),
  );

  const aad = `${context}:${eph.publicKeyHex}:${recipientPubkeyHex}`;
  const { nonce, ciphertext } = encryptBytes(signedBundle, symKey, aad);
  return {
    v: 1,
    epk: eph.publicKeyHex,
    nonce,
    ciphertext,
  };
}

/**
 * Decrypts a `SealedBox` addressed to `recipientIdentity` and verifies the inner
 * Ed25519 sender signature.
 */
export function openFromSender<T = unknown>(
  recipientIdentity: Identity,
  box: SealedBox,
  context = "taiinet-sealed-box-v1",
): { senderPubkey: string; payload: T } {
  const mine = identityToX25519(recipientIdentity);
  const ephPub = hexToBytes(box.epk);
  const shared = x25519.getSharedSecret(mine.secretKey, ephPub);
  const symKey = hkdf(
    sha256,
    shared,
    ephPub,
    utf8ToBytes(`${context}:${recipientIdentity.pubkey}`),
    32,
  );

  const aad = `${context}:${box.epk}:${recipientIdentity.pubkey}`;
  const raw = decryptBytes(box.nonce, box.ciphertext, symKey, aad);
  const parsed = JSON.parse(textDecoder.decode(raw)) as {
    senderPubkey: string;
    sig: string;
    payload: T;
  };

  const expectedBody = canonicalJson({
    senderPubkey: parsed.senderPubkey,
    recipientPubkey: recipientIdentity.pubkey,
    context,
    payload: parsed.payload,
  });

  if (
    !verifyBytes(parsed.senderPubkey, utf8ToBytes(expectedBody), parsed.sig)
  ) {
    throw new Error("SealedBox inner sender signature verification failed");
  }

  return {
    senderPubkey: parsed.senderPubkey,
    payload: parsed.payload,
  };
}

/**
 * Encrypts binary file/image/video bytes with a fresh per-file 32-byte key
 * so encrypted attachments can be blind-seeded over public relays & peers.
 */
export function encryptBlobBytes(
  plaintext: Uint8Array,
  explicitKey?: Uint8Array,
): EncryptedBlobResult {
  const key = explicitKey ?? generateSymmetricKey();
  const nonce = randomBytes(24);
  const cipher = xchacha20poly1305(key, nonce);
  const ciphertext = cipher.encrypt(plaintext);
  return {
    ciphertext,
    keyB64: base64UrlEncode(key),
    nonceB64: base64UrlEncode(nonce),
  };
}

/**
 * Decrypts binary file/image/video bytes using the per-file key + nonce stored
 * inside the encrypted inner message attachment manifest.
 */
export function decryptBlobBytes(
  ciphertext: Uint8Array,
  keyB64: string,
  nonceB64: string,
): Uint8Array {
  const key = base64UrlDecode(keyB64);
  const nonce = base64UrlDecode(nonceB64);
  const cipher = xchacha20poly1305(key, nonce);
  return cipher.decrypt(ciphertext);
}

/**
 * Convenience helper to derive a deterministic hex key ID for debugging/auditing
 * without exposing raw key bytes.
 */
export function keyFingerprint(key: Uint8Array): string {
  return bytesToHex(sha256(key)).slice(0, 12);
}

/**
 * SFrame-style E2EE WebRTC media frame encryption (XChaCha20-Poly1305) so Tier-1
 * daisy-chain audience relays can forward live audio/video tracks without being
 * able to inspect or forge media frames.
 * Wire format: [24-byte nonce][8-byte big-endian counter][ciphertext + 16-byte tag]
 */
export function encryptMediaFrame(
  frameBytes: Uint8Array,
  roomKey: Uint8Array,
  senderPubkey: string,
  frameCounter: number,
): Uint8Array {
  if (roomKey.byteLength !== 32) {
    throw new Error("Media room key must be 32 bytes");
  }
  const nonce = randomBytes(24);
  const aad = utf8ToBytes(`taiinet-sframe-v1:${senderPubkey}:${frameCounter}`);
  const cipher = xchacha20poly1305(roomKey, nonce, aad);
  const ct = cipher.encrypt(frameBytes);

  const out = new Uint8Array(24 + 8 + ct.byteLength);
  out.set(nonce, 0);
  new DataView(out.buffer).setFloat64(24, frameCounter, false);
  out.set(ct, 32);
  return out;
}

/**
 * Decrypts and authenticates an SFrame-style E2EE WebRTC media frame.
 * Throws if the AEAD authentication tag, sender pubkey, or counter does not match.
 */
export function decryptMediaFrame(
  encoded: Uint8Array,
  roomKey: Uint8Array,
  senderPubkey: string,
): { frameBytes: Uint8Array; frameCounter: number } {
  if (roomKey.byteLength !== 32) {
    throw new Error("Media room key must be 32 bytes");
  }
  if (encoded.byteLength < 24 + 8 + 16) {
    throw new Error("Truncated SFrame media payload");
  }
  const nonce = encoded.subarray(0, 24);
  const frameCounter = new DataView(
    encoded.buffer,
    encoded.byteOffset + 24,
    8,
  ).getFloat64(0, false);
  const ct = encoded.subarray(32);
  const aad = utf8ToBytes(`taiinet-sframe-v1:${senderPubkey}:${frameCounter}`);
  const cipher = xchacha20poly1305(roomKey, nonce, aad);
  const frameBytes = cipher.decrypt(ct);
  return { frameBytes, frameCounter };
}

/**
 * Encrypts a JSON vault/identity backup using a user passphrase (HKDF/iterated SHA-256 KDF
 * + XChaCha20-Poly1305) so keys don't have to sit in plaintext on disk/export.
 */
export function encryptVaultWithPassphrase(
  plaintextJson: string,
  passphrase: string,
): string {
  const salt = randomBytes(16);
  const key = derivePassphraseKey(passphrase, salt);
  const { nonce, ciphertext } = encryptBytes(
    utf8ToBytes(plaintextJson),
    key,
    "taiinet-vault-v1",
  );
  return JSON.stringify({
    v: 1,
    kdf: "sha256-iter",
    salt: base64UrlEncode(salt),
    nonce,
    ciphertext,
  });
}

export function decryptVaultWithPassphrase(
  wrappedJson: string,
  passphrase: string,
): string {
  const parsed = JSON.parse(wrappedJson) as {
    v: number;
    salt: string;
    nonce: string;
    ciphertext: string;
  };
  if (parsed.v !== 1 || !parsed.salt || !parsed.nonce || !parsed.ciphertext) {
    throw new Error("Invalid encrypted vault format");
  }
  const salt = base64UrlDecode(parsed.salt);
  const key = derivePassphraseKey(passphrase, salt);
  const plain = decryptBytes(parsed.nonce, parsed.ciphertext, key, "taiinet-vault-v1");
  return textDecoder.decode(plain);
}

function derivePassphraseKey(passphrase: string, salt: Uint8Array): Uint8Array {
  let state: Uint8Array = hkdf(
    sha256,
    utf8ToBytes(passphrase),
    salt,
    utf8ToBytes("taiinet-vault-kdf-v1"),
    32,
  );
  for (let i = 0; i < 20_000; i++) {
    state = sha256(state);
  }
  return state;
}

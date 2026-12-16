---
name: taiinet-security-and-validation
description: Security best practices, omission-based validation, Sybil/spam defense, and metadata privacy patterns for TaiiNet applications. Use when auditing or designing secure decentralized apps on TaiiNet.
---

# TaiiNet Security, Omission Validation & Democratic Architecture

In a traditional backend, one missing auth check exposes the entire database. In TaiiNet, **security rules are segmented and baked into the schema & query validators where data is consumed**.

> **Democratic App Architecture:** Like Bitcoin, "hacking" the network doesn't corrupt honest users — emitting events that violate the rules simply causes every honest peer to omit them, leaving the attacker talking to a brick wall (or their own forked network).

## 1. Core Cryptographic Invariants (Never Bypass)

- **Always verify before storing or forwarding:** Every event must pass `verifyEvent()` (canonical RFC 8785 JSON SHA-256 ID match, Ed25519 signature verification, and byte-size cap `<= 64 KB`).
- **Use self-certifying entity IDs:**
  - `ownership: "self"` -> `entityId === pubkey` (only the keypair holder can edit their profile).
  - `ownership: "author"` -> `entityId === "${pubkey}:${localId}"` (ownership is verified statelessly in `O(1)` even if a `delete` tombstone arrives out-of-order *before* the original `put`!).
- **Content-addressed blobs:** Always verify `verifyBlobChunk(hash, bytes)` on every received chunk and `assembleBlobChunks()` on the full manifest before rendering or downloading.

## 2. Writing Bulletproof Omission Validators

Every collection's `validate` predicate doubles as an omission firewall across all honest clients:

```ts
validate: {
  text: { $type: "string", $len: { $gte: 1, $lte: 280 } },
  handle: { $type: "string", $regex: "^[a-z0-9_]{2,32}$" },
}
```

### Rules for Safe Validators
- **Never allow unbounded fields:** Always set `$type` and `$len: { $lte: ... }` on every user-supplied string or array.
- **Avoid ReDoS regexes:** TaiiNet rejects nested quantifiers like `(a+)+` and backreferences automatically, and caps regex input length. Stick to simple anchored character-class patterns (`^[a-z0-9_]{2,32}$`).
- **Never trust raw `payload.author` without verifying `event.pubkey`:** In custom reducers or strict validators, verify `payload.author === event.pubkey` or rely on `ownership: "author"` so an attacker cannot impersonate another user's `entityId`.
- **Guard against future-dated timestamp attacks:** In earliest-wins or time-sensitive reducers, reject events with `createdAt > Date.now() + 5 * 60_000`.

## 3. Spam & Sybil Defense

Stateless validators stop malformed or forged payloads, while **transport-layer controls** stop flooding:
- Tune `PeerGuard` (`maxMsgsPerSec`, `burst`, `maxBytesPerSec`) on both clients and `TaiiServer` nodes so flooding peers lose reputation and get disconnected automatically without slowing honest peers.
- Never allow unbounded global storage: always configure `RollingWindowPolicy` (`maxEvents`, `maxEventBytes`, `maxBlobBytes`) on public seeders and browser nodes.

## 4. Privacy & Multi-Hop Plausible Deniability

- **Plaintext routing rule:** Any field declared in `indexes` is visible on the wire for routing. Never put confidential user data inside public `indexes` or unencrypted `payload` fields.
- **Private data pattern:** Encrypt private payloads client-side (e.g., XChaCha20-Poly1305) and route under opaque hashed `topicId`s so relays and seeders can **blind-seed** without reading authors or content.
- **Multi-hop ambiguity:** Because gossip and peer-assisted relay frames can arrive either directly from an author or forwarded via randomly chosen intermediate peers, observers cannot trivially prove whether a connected peer originated a message or simply relayed it.

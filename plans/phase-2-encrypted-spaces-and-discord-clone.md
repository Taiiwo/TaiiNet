# Phase 2 Plan: Encrypted Spaces, Blind Seeding & Fully Functioning Discord Clone (`v0.2`)

## 1. Objective

Expand TaiiNet from a public indexed event mesh into a privacy-capable, workspace-oriented reactive database (`v0.2`) with **Spaces, opaque-topic blind seeding, E2EE 1:1 DMs and channels, ephemeral presence streams, chunked blobs, basic owner moderation, and pluggable public discovery** — validated end-to-end by shipping a **fully functioning Discord clone**.

> Note on Phase 2 vs. Phase 3 boundary: Phase 2 ships a complete, daily-usable Discord clone (servers, text channels, 1:1 E2EE DMs, media attachments, presence/typing, search, invites, basic owner moderation, and community pinning). Phase 3 then hardens and stress-tests it with **MLS/epoch-rotated private servers & group DMs, full causal RBAC roles/permissions, forum channels, voice/video calling, and daisy-chained stages & group streaming**.

---

## 2. Scope & Architecture

### 2.1 New TaiiNet Capabilities (`v0.2`)

#### A. Spaces & Channel Partitioning (`packages/core`)
- Introduce first-class **`Space`** primitive (`db.space(spaceId)`):
  - Scopes collections, indexes, invites, and persistence policies to a single community/server.
  - Supports **one-command community pinning**: `taiinet serve --pin-space <spaceId>` (or multiple `--pin-space` flags) so server owners or community members can host durable history for *just* their server.
  - Deterministic invite tokens encoding `(spaceId, bootstrapRelays[], optionalSpaceReadKey, inviteSig)`.

#### B. Encrypted Envelopes & Blind Seeding (`packages/crypto`)
- Built on audited `@noble/curves` (Ed25519 + X25519) and `@noble/ciphers` (XChaCha20-Poly1305) + HKDF-SHA256.
- **Opaque Topic Routing (Blind Seeding):**
  - For encrypted channels and 1:1 DMs, the wire envelope exposes **only** an opaque `topicId` (e.g., `HKDF(channelKey, "taiinet-topic-v1")`), content-addressed `blobId`, `createdAt` (optionally coarsened/bucketed), and `ciphertext`.
  - **Zero plaintext metadata on relays:** Untrusted relays and blind persistence nodes cannot see `author`, `channelName`, `messageText`, or who is talking to whom — yet they can still run Negentropy set reconciliation and store/serve encrypted blobs!
  - **Inner Signed Event:** Decrypting `ciphertext` reveals the full signed `TaiiEvent` (`pubkey`, `payload`, `sig`), which the client verifies before indexing into its local decrypted IndexedDB/SQLite store.
- **1:1 E2EE DMs:**
  - Derived pairwise channel via X25519 ECDH between Alice's and Bob's static/identity encryption keys (or ephemeral handshake wrapped with X25519), routed via opaque DM topic IDs + encrypted inbox notifications so recipients discover new DMs without leaking social-graph edges to relays.
- **Authenticated Search:**
  - Local IndexedDB (or an authenticated personal/guild persistence node holding the read key) builds a full-text inverted index over decrypted messages for instant local search (`Ctrl+K` / channel search).

#### C. Ephemeral / Unpersisted Streams (`packages/mesh`)
- Add `space.ephemeral(topic)` for high-frequency, low-latency state that travels over the WebRTC/WS mesh **without** writing to IndexedDB/SQLite or Negentropy logs:
  - Online/idle/DND presence heartbeats (TTL-based expiry)
  - Typing indicators (`"Alice is typing..."`)
  - Live cursor / lightweight UI signals
- Ephemeral messages are still signed (and encrypted inside private spaces) and strictly rate-limited per peer.

#### D. Chunked Content-Addressed Blobs (`packages/blobs`)
- Large assets (images, avatars, file attachments) do not bloat the event log:
  - Files are split into fixed-size chunks (e.g., 64 KB–256 KB), encrypted with a per-file symmetric key (for private spaces/DMs), and addressed by SHA-256 chunk hashes + a small signed manifest attached to the message event.
  - Chunks transfer peer-to-peer over WebRTC DataChannels (with BitTorrent-like multi-peer parallel chunk fetching) and fall back to any persistence node pinning that space.
  - Configurable max blob size and LRU local cache eviction in IndexedDB.

#### E. Basic Space Ownership & Omission-Based Moderation (`packages/core`)
- Space genesis event establishes the `ownerPubkey`.
- Owner can emit signed governance events:
  - `channel.create` / `channel.update` / `channel.delete`
  - `member.ban` / `member.unban`
  - `message.moderate_delete` (owner/mod tombstone overriding any author's message)
  - `invite.revoke`
- All honest clients fold these into the space's materialized state and omit banned authors / moderated messages automatically. *(Full multi-role causal RBAC + per-channel overrides + kick key-rotation come in Phase 3.)*

#### F. Pluggable Discovery Adapters (`packages/discovery`)
- Abstract `DiscoveryAdapter` interface so apps aren't locked to one bootstrap mechanism:
  - `TaiiRelayAdapter` (default: unified `taiinet serve` nodes)
  - `NostrSignalingAdapter` (optional: exchange WebRTC SDP offers/answers via public Nostr relays for zero-server prototyping)
  - `WebTorrentTrackerAdapter` (optional: public WSS tracker signaling)
- Allows a static site hosted on GitHub Pages / IPFS to bootstrap browser-to-browser meshes even with zero dedicated servers.

#### G. Developer Experience & Packaging (`packages/taiinet`, `packages/react`)
- Clean TypeScript schema inference (`defineSchema`, `defineSpace`).
- Framework-agnostic reactive store + thin React bindings (`useQuery`, `useSpace`, `usePresence`, `useBlob`).
- Package export maps, ESM/CJS builds, and CLI polish (`bunx taiinet serve`) ready for `npm`/`bun` publishing.

### 2.2 Flagship App: Fully Functioning Discord Clone (`apps/discord`)

A real, responsive, Discord-style web client built 100% on TaiiNet v0.2:
- **Server (Space) Management:** Create servers, customize server name/icon, generate/copy/join invite links, switch between servers in left rail.
- **Text Channels:** Create/rename/delete text channels (owner), switch channels with instant local-first rendering, infinite scroll pagination over local + Negentropy-synced history.
- **Rich Messaging:** Markdown & syntax-highlighted code blocks, message editing & author deletion, inline replies with jump-to-message, emoji reactions, unread counters & per-channel read cursors (synced across the user's own devices via an encrypted personal-state topic!).
- **1:1 E2EE DMs:** Start a DM with any user by pubkey/member list; end-to-end encrypted with blind relay seeding.
- **File & Image Attachments:** Drag-and-drop / paste images and files (up to e.g. 25 MB), inline image previews, chunked P2P/seeder download progress.
- **Live Presence & Typing:** Online/offline member list + real-time `"Alice is typing..."` indicators over ephemeral streams.
- **Instant Local Search:** Full-text search across decrypted channel and DM history (`from:`, `in:`, keyword).
- **Basic Moderation:** Owner can delete any message and ban/unban users (immediately hiding their messages and blocking future ones via omission).
- **Community Resilience UI:** "Server Health & Pinning" drawer showing active WebRTC peers, connected persistence nodes, blind-seeding status, and a copyable `bunx taiinet serve --pin-space <id>` command so any community member can back up the server.

---

## 3. Out of Scope for Phase 2 (Deferred to Phase 3)

- Epoch key rotation / MLS forward secrecy & post-compromise security on kick/ban (Phase 3)
- Hidden per-channel access control inside private servers & encrypted Group DMs (Phase 3)
- Full causal RBAC roles, permission bitmasks, role hierarchy & channel overrides (Phase 3)
- Forum channels with lazy thread-body syncing & tag filtering (Phase 3)
- Voice/video calling, screen sharing, Stage channels & daisy-chained group streaming (Phase 3)

---

## 4. Implementation Milestones

1. **M2.1 — Crypto & Blind Seeding (`packages/crypto`, `packages/server`):** X25519 + XChaCha20-Poly1305 envelopes, opaque `topicId` derivation, blind Negentropy sync on `taiinet serve --pin-space`.
2. **M2.2 — Spaces, Ownership & Ephemeral Streams (`packages/core`, `packages/mesh`):** `Space` API, owner governance events, TTL presence & typing ephemeral channels, multi-device personal state sync.
3. **M2.3 — Chunked Encrypted Blobs (`packages/blobs`):** Chunking, encryption, manifest signing, parallel WebRTC + seeder transfer, IndexedDB LRU cache.
4. **M2.4 — Discovery Adapters & React SDK (`packages/discovery`, `packages/react`):** Public Nostr/WebTorrent signaling adapters, typed hooks (`useQuery`, `usePresence`, `useBlob`).
5. **M2.5 — Discord Clone App (`apps/discord`):** Full UI + local full-text search + server pinning drawer.
6. **M2.6 — Verification:** Unit, integration, security/metadata inspection, and Playwright multi-user E2E tests.

---

## 5. Success Criteria

Phase 2 is **complete** only when every criterion below is met:

1. **Full Daily-Usable Discord Clone:** Users can create servers, invite others, chat across multiple channels, send 1:1 E2EE DMs, upload/view images & files, reply, react, edit/delete, search history, see live presence/typing, and moderate as server owner — all with **zero** traditional backend database.
2. **Verified Blind Seeding:** Inspecting the SQLite database and network frames on a `taiinet serve --pin-space` node serving an encrypted channel or 1:1 DM reveals **zero** plaintext message text, **zero** plaintext channel names, and **zero** plaintext sender pubkeys.
3. **Zero-Server Prototyping Works:** Two browser tabs configured with *only* a public discovery adapter (no `taiinet serve` running) discover each other, connect via WebRTC, and chat live in a server and 1:1 DM.
4. **Multi-Seeder Community Pinning:** Two independent community members run `taiinet serve --pin-space <serverId>`; killing one seeder causes zero data loss and zero interruption for newly joining users.
5. **Ephemeral Isolation:** 1,000 typing/presence heartbeats generate **0 bytes** of growth in IndexedDB or SQLite persistence logs.
6. **Chunked Blob Integrity & P2P Offloading:** A 10 MB image/file transfers cleanly with SHA-256 chunk verification; corrupted chunks from a faulty peer are rejected and re-fetched from another peer/seeder.
7. **Multi-Device Sync:** Logging into the same identity keypair on two browser sessions syncs joined servers, 1:1 DMs, and unread read-cursors automatically.
8. **Omission Moderation:** When the server owner bans User B or deletes User B's message, all honest peers immediately hide the content and ignore subsequent messages from User B even if User B bypasses the UI.

---

## 6. Test Cases

### 6.1 Unit Tests (`packages/crypto`, `packages/blobs`, `packages/core`)

| ID | Test Case | Expected Result |
|---|---|---|
| `P2-U1` | XChaCha20-Poly1305 encrypt/decrypt inner signed event; tamper with ciphertext, nonce, or associated data (`topicId`) | Valid decrypt verifies inner Ed25519 signature; any tampering throws AEAD auth error |
| `P2-U2` | Opaque `topicId` derivation for two distinct channels / DM pairs | Produces unlinkable 32-byte IDs; knowing `topicId` reveals nothing about channel name or participants |
| `P2-U3` | X25519 1:1 DM shared secret derivation (Alice->Bob and Bob->Alice) | Both sides derive identical symmetric channel key and opaque DM `topicId` |
| `P2-U4` | Blob chunking & reassembly on 0-byte, 1 KB, and 15 MB files with per-file encryption | Reassembled plaintext matches SHA-256 of original; tampered single chunk fails hash check before decryption |
| `P2-U5` | Owner moderation reducer: owner issues `message.moderate_delete` and `member.ban`; non-owner attempts same | Owner events take effect deterministically; non-owner moderation events are ignored |
| `P2-U6` | Local full-text search index: index 5,000 decrypted messages, query by keyword, `from:`, and `in:` | Returns exact matching messages in `< 50 ms`; deleted/moderated messages are removed from index |

### 6.2 Integration & Privacy Inspection Tests

| ID | Test Case | Expected Result |
|---|---|---|
| `P2-I1` | Blind seeder inspection: send 50 messages in an encrypted channel & 1:1 DM through `taiinet serve --pin-space` | Dumping all SQLite rows and logged WS frames on the server contains 0 occurrences of message text, channel name, or sender pubkeys |
| `P2-I2` | Ephemeral stream persistence check: emit 500 presence + 500 typing events over 30s | Recipients observe live presence/typing updates; IndexedDB and SQLite event counts remain strictly unchanged |
| `P2-I3` | Multi-peer blob transfer with 1 malicious peer injecting corrupted chunk bytes | Receiver rejects bad chunk hash, blacklists faulty peer for that chunk, and completes download cleanly from honest peer/seeder |
| `P2-I4` | Redundant community pinning: Server S1 & S2 both pin Space X; write messages; kill S1; fresh client C3 joins via S2 | C3 receives 100% of message history and blob attachments |
| `P2-I5` | Pluggable discovery adapter test (mocked/public tracker signaling without `taiinet serve`) | Two headless/browser peers exchange SDP, establish WebRTC DataChannel, and sync events directly |

### 6.3 End-to-End Browser Tests (Playwright on `apps/discord`)

| ID | Test Case | Expected Result |
|---|---|---|
| `P2-E1` | Server lifecycle: Alice creates server + 2 channels, generates invite; Bob joins via invite | Bob sees server, both channels, and historical messages immediately |
| `P2-E2` | Full messaging UX: markdown, reply, edit, emoji reactions, author delete, typing indicator, online presence | All state syncs live between Alice and Bob; unread badge clears when Bob focuses channel |
| `P2-E3` | 1:1 E2EE DM: Alice sends encrypted text + 2 MB image to Bob while Bob is offline; Bob opens app later | Bob receives DM notification, decrypts text and image from blind seeder, and finds the message via search |
| `P2-E4` | Owner moderation: Alice bans Bob and deletes Bob's message; Bob attempts to inject new message via test hook | Charlie (3rd user) immediately stops seeing Bob's deleted message and ignores Bob's post-ban injection |
| `P2-E5` | Multi-device sync: Alice imports her keypair in a second browser profile | Second browser loads Alice's joined servers, DMs, and read cursors automatically |
| `P2-E6` | Mesh resilience during live chat: kill `taiinet serve` while Alice, Bob, and Charlie are chatting | Chat, typing indicators, and image transfers continue over WebRTC; restarting seeder catches up missed history |

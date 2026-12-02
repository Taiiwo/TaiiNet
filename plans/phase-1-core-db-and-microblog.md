# Phase 1 Plan: Core Database Engine, Indexed Mesh & Decentralized Microblog (`v0.1`)

## 1. Objective

Build TaiiNet's foundational TypeScript/Bun database engine and hybrid WebRTC/WebSocket mesh from scratch, and prove it end-to-end by shipping a **fully functioning decentralized microblog** with zero central application backend.

By the end of Phase 1, a developer should be able to install `taiinet` in a Bun/browser project, define an indexed collection with validation rules, query reactive materialized views offline or online, and optionally run `taiinet serve --pin ...` to persist all or part of the network.

---

## 2. Scope & Architecture

### 2.1 Workspace Layout

Archive the legacy 2018 files (`TaiiNet.js`, `Swarm.js`, `Subscription.js`, `BacklogSubscription.js`, `EventBase.js`, `signaler.py`, `node_discovery.py`, `demos/`) into `legacy/` (or rely on git history) and establish a Bun workspaces monorepo:

- `packages/core` — Identity, signed event format, canonical hashing, query/validator engine, index fan-out planner, reactive materialized views, Negentropy set reconciliation.
- `packages/storage` — Pluggable persistence adapters:
  - `IndexedDBAdapter` (browser)
  - `SQLiteAdapter` (`bun:sqlite` for Bun/Node seeders & CLI)
  - `MemoryAdapter` (fast deterministic unit/simulation tests)
- `packages/mesh` — WebRTC DataChannel peer mesh, WebSocket relay/fallback client, gossip forwarding with seen-ID deduplication, peer scoring, and transport-level rate limiting / quotas.
- `packages/server` — Unified Bun/Node server + CLI (`taiinet serve`) providing:
  - WebRTC signaling broker
  - WebSocket transport fallback for strict/symmetric NAT browsers
  - Optional query/index-scoped persistence seeding (`--pin`)
- `packages/taiinet` — Public `npm`/`bun` entrypoint tying core, storage, and mesh into a clean developer API.
- `apps/microblog` — Flagship Phase 1 application proving every primitive in real browsers.

### 2.2 Core Technical Specifications

#### A. Identity & Signed Immutable Event Format
- **Keys:** Ed25519 keypairs via `@noble/curves/ed25519` (zero native C++ build dependencies; works identically in browsers, Bun, and Node).
- **Event Envelope (Canonical CBOR or canonical JSON):**
  ```ts
  interface TaiiEvent {
    v: 1;
    id: string;          // SHA-256 / BLAKE3 hash of canonical(v, pubkey, createdAt, collection, kind, refs, payload)
    pubkey: string;      // Hex/base64url Ed25519 public key
    createdAt: number;   // Milliseconds UTC (plus optional HLC counter for tie-breaking)
    collection: string;  // e.g. "posts", "profiles", "reactions"
    kind: "put" | "patch" | "delete" | "event";
    entityId?: string;   // Target record ID for mutable/materialized entities
    indexes: string[];   // Deterministic topic keys derived by publisher from schema indexes
    payload: Record<string, unknown>;
    sig: string;         // Ed25519 signature over `id`
  }
  ```
- **Verification rule:** Every peer verifies `id === hash(...)` and `ed25519.verify(sig, id, pubkey)` before storing, indexing, or forwarding. Invalid events are dropped immediately and penalize the sending peer's reputation score.

#### B. Publisher-Side Index Fan-Out & Query-as-Validator
- **Schema & Indexes:** Developers define collections with explicit indexed fields (e.g., `indexes: ["author", "tags", "replyTo"]`) and stateless validation predicates (e.g., `{ text: { $type: "string", $len: { $lte: 280 } } }`).
- **Routing:**
  - When Bob publishes `{ collection: "posts", author: bobPubkey, tags: ["rust", "p2p"], text: "hello" }`, the publisher computes deterministic topic keys:
    - `idx:posts:author:<bobPubkey>`
    - `idx:posts:tags:rust`
    - `idx:posts:tags:p2p`
    - (and optional coarse feed topic `idx:posts:*` if enabled)
  - Subscribers compute the narrowest index topic(s) covering their query (`{ author: bobPubkey }` -> `idx:posts:author:<bobPubkey>`), join those topic meshes, and apply the full Mongo-style query + stateless validator locally on incoming events.
- **Supported Query / Validator Operators:** `$eq`, `$ne`, `$gt`, `$gte`, `$lt`, `$lte`, `$in`, `$nin`, `$contains`, `$len`, `$exists`, `$type`, `$regex` (bounded/ReDoS-safe), `$and`, `$or`, `$not`.
- **Omission-based Enforcement + Sybil Defense:**
  - Stateless schema/content rules live in the query/validator (invalid records are simply omitted).
  - Transport-layer defenses stop Sybil floods: per-peer message-rate token buckets, max event byte size (e.g., 64 KB for Phase 1 events), per-topic storage quotas on seeders, and optional per-author burst limits with transit-time buffers.

#### C. Reactive Materialized Views
- Local storage stores raw signed events in an append-only log **and** maintains materialized tables/views updated incrementally as events arrive:
  - **Profiles (`put`/`patch`):** Latest valid event signed by `pubkey === entityId` wins (HLC / `(createdAt, id)` deterministic tie-breaker).
  - **Posts (`put`/`delete`):** Only the original author (`pubkey === original.pubkey`) can emit a valid `delete` tombstone or `patch` edit; deletions win deterministically once observed.
  - **Counters / Reactions (`likes`, `reposts`):** Idempotent set keyed by `(targetId, pubkey, kind)` so duplicate events never double-count.
- **Reactive Subscriptions:** `db.collection("posts").watch(query, { sort, limit })` emits immediately from local storage (0 ms local-first render) and streams incremental updates as mesh/seeder events arrive.

#### D. Negentropy Set Reconciliation
- On connecting to a new peer or seeder for a given `topicId`, both sides run a **Negentropy range-fingerprint sync** ordered by `(createdAt, id)`:
  - Exchange compact XOR/fingerprint ranges to pinpoint exact missing sub-ranges in `O(log N)` round-trips and `O(Δ)` bandwidth (where `Δ` is the number of differing events).
  - Fetch only the missing event IDs/payloads; never dump the full history on reconnect.

#### E. Hybrid Browser WebRTC Mesh + Unified Server (`taiinet serve`)
- **Peer Mesh (`packages/mesh`):**
  - Uses native browser `RTCPeerConnection` + `RTCDataChannel` (no `simple-peer`).
  - Maintains bounded active peer degree per topic (e.g., target `D = 4`, min `D_low = 2`, max `D_high = 6`) to prevent `O(N)` connection blowup.
  - Gossip forwarding with bounded LRU seen-event cache (`Set`/`Map`) so messages propagate multi-hop without infinite loops.
  - Peer-assisted signaling once connected (plus relay signaling for bootstrap).
- **NAT Fallback:** If ICE fails or times out (e.g., symmetric NAT / corporate firewall), the client seamlessly falls back to receiving/sending topic traffic and Negentropy sync over its WebSocket connection to any connected `taiinet serve` node.
- **Unified Server (`taiinet serve`):**
  - Flags: `--port`, `--db ./taiinet.sqlite`, `--pin <json-filter-or-topic>` (repeatable; `--pin '*'` pins all seen topics up to `--max-storage-mb`).
  - Supports multi-node server peering (`--peer wss://...`) so multiple independent seeders sync pinned slices with each other.

### 2.3 Flagship App: Decentralized Microblog (`apps/microblog`)

Must be a genuinely usable, polished web app running purely against `packages/taiinet` (static frontend + optional local `taiinet serve` nodes):
- **Identity Management:** Auto-generate Ed25519 keypair in IndexedDB; export/import recovery key; edit profile (`displayName`, `handle`, `bio`).
- **Publishing & Interactions:**
  - Compose posts (<= 280 chars enforced via query validator), `#hashtags`, replies/threads, likes, reposts, and author-signed post deletion.
  - Offline composer: compose while disconnected; queues locally in IndexedDB and propagates automatically on reconnect.
- **Feeds (Proving Orthogonal Indexes):**
  - Global / Latest feed
  - `#hashtag` feed (clicking any hashtag subscribes to `idx:posts:tags:<tag>`)
  - `@user` profile feed (subscribes to `idx:posts:author:<pubkey>`)
  - Following feed (follows list stored as signed events; subscribes to followed authors' index topics)
- **Resilience & Network Inspector HUD:**
  - Live panel showing: peer count (WebRTC direct vs. WebSocket fallback), connected seeders, sync status (`syncing` / `synced`), local IndexedDB event count, and bandwidth saved.
  - One-click "Disconnect Seeders (Mesh-Only Mode)" toggle for demonstrating pure browser-to-browser resilience live.

---

## 3. Out of Scope for Phase 1 (Deferred)

- End-to-end encryption, private Spaces, opaque-topic blind seeding (Phase 2)
- Large binary blob/file chunking (Phase 2)
- Multi-admin RBAC roles/permissions & epoch key rotation (Phase 2–3)
- Discord UI, voice/video calls, stages & streaming (Phase 2–3)
- Public Nostr / WebTorrent tracker discovery adapters (Phase 2)

---

## 4. Implementation Milestones

1. **M1.1 — Monorepo & Core Primitives (`packages/core`):** Bun workspace setup, Ed25519 identity, canonical signed `TaiiEvent`, schema/index extractor, Mongo-style query+validator engine.
2. **M1.2 — Storage & Materialized Views (`packages/storage`, `packages/core`):** Memory, SQLite, and IndexedDB adapters; reactive query engine with LWW edits, author-verified deletes, and idempotent reactions.
3. **M1.3 — Negentropy Sync Engine (`packages/core`):** Deterministic range-fingerprint reconciliation protocol with fuzz tests over arbitrary out-of-order/divergent datasets.
4. **M1.4 — Unified Server & Hybrid Mesh (`packages/server`, `packages/mesh`):** `taiinet serve` (signaling + WS fallback + `--pin` SQLite seeding + server-to-server peering) and browser WebRTC DataChannel gossip mesh with peer quotas.
5. **M1.5 — Public SDK & Microblog App (`packages/taiinet`, `apps/microblog`):** Ergonomic `TaiiNet` client API, complete microblog UI, offline support, and Network Inspector HUD.
6. **M1.6 — Verification & Hardening:** Full automated test suite (unit, multi-node integration, Playwright multi-tab E2E) passing all Phase 1 success criteria.

---

## 5. Success Criteria

Phase 1 is **complete** only when every criterion below is met:

1. **Zero-Backend App Execution:** `apps/microblog` runs as static HTML/JS with **zero** custom REST/GraphQL/SQL backend code; all state flows through `taiinet`.
2. **Seeder-Kill Resilience:** With 3 browser tabs open and 1 `taiinet serve` node running, killing the server does **not** interrupt live posting/liking/replying between the open tabs (traffic continues over WebRTC DataChannels).
3. **Catch-Up & Durability:** Restarting the seeder reconciles missed posts from the active tabs via Negentropy; a 4th browser tab joining later receives the full history even after the original 3 tabs close.
4. **Orthogonal Query Determinism:** Across a 20-peer simulated mesh (max degree 4 per peer) with 50 distinct `#tags` and 20 `@authors`, a post by `@bob` with `#rust` reaches 100% of `@bob` subscribers and 100% of `#rust` subscribers with zero global firehose node.
5. **Negentropy Efficiency:** Reconnecting a peer missing 5 events out of a 10,000-event topic transfers `< 2%` of full-backlog bytes (i.e., `O(Δ + log N)` instead of `O(N)`).
6. **NAT Fallback Transparency:** A browser tab whose WebRTC ICE candidates are deliberately blocked falls back to WebSocket automatically within 5 seconds and sends/receives posts identically to WebRTC peers.
7. **Omission-Based Integrity & Spam Control:** Forged signatures, unauthorized deletes of another user's post, and oversized (`> 280` char) posts are silently rejected by every honest peer and seeder; a flooding peer is rate-limited/disconnected without degrading delivery for honest peers.
8. **Query-Scoped Pinning:** A seeder started with `--pin '{"collection":"posts","tags":"rust"}'` persists `#rust` posts and refuses to store unrelated `#cooking` posts.
9. **Offline-First UX:** Refreshing a tab offline renders the cached feed from IndexedDB in `< 100 ms`; posts written offline automatically publish and reconcile upon reconnecting.

---

## 6. Test Cases

### 6.1 Unit Tests (`packages/core` & `packages/storage`)

| ID | Test Case | Expected Result |
|---|---|---|
| `P1-U1` | Sign valid event, verify `id` and Ed25519 signature; mutate 1 byte of `payload` or `createdAt` | Valid event passes; mutated event fails hash/signature verification |
| `P1-U2` | Query validator tests (`$eq`, `$gt`, `$lt`, `$in`, `$contains`, `$len`, `$and`, `$or`, `$not`) | Accurately matches/rejects edge cases; rejects nested ReDoS/invalid operators safely |
| `P1-U3` | Publisher index extraction on post with `author` + 3 `tags` + `replyTo` | Emits exact deterministic set of 5 index topic keys |
| `P1-U4` | Out-of-order materialized view reduction: receive `delete` before original `put`; receive older `patch` after newer `patch` | Deleted post stays tombstoned; newer `patch` wins deterministically by `(createdAt, id)` |
| `P1-U5` | Unauthorized mutation: User B emits `delete` or `patch` targeting User A's `entityId` | Rejected by materialized view reducer; User A's record remains unchanged |
| `P1-U6` | Idempotent reactions: same `(targetId, pubkey, "like")` delivered 5 times across different peers | Like count increments by exactly 1 |
| `P1-U7` | Negentropy reconciliation across 10,000 events with 0, 1, 50, and 5,000 random diffs (both sides missing disjoint subsets) | Both peers converge to identical event sets; transferred payload count equals exact missing delta |
| `P1-U8` | Storage adapter parity (`MemoryAdapter`, `SQLiteAdapter`, `IndexedDBAdapter` via `fake-indexeddb`) | All 3 pass the exact same CRUD, index-scan, cursor, and Negentropy range-query contract suite |

### 6.2 Integration & Mesh Simulation Tests (`packages/mesh` & `packages/server`)

| ID | Test Case | Expected Result |
|---|---|---|
| `P1-I1` | 20-node mesh (bounded degree 4), orthogonal queries (`@bob` vs `#rust`) with zero firehose node | Bob's `#rust` post reaches 100% of `@bob` and `#rust` subscribers in `< 1s` without flooding unrelated `#cooking` nodes |
| `P1-I2` | Multi-hop gossip deduplication on a cyclic 10-node topology | Each node processes and delivers each event exactly once; forwarding terminates cleanly |
| `P1-I3` | Seeder slice pinning: Node S1 pins `#rust`, Node S2 pins `@alice` | S1 stores only `#rust` events; S2 stores only `@alice` events; both serve Negentropy sync only for their pinned slices |
| `P1-I4` | Server-to-server peering: S1 and S2 both pin `posts:*`; client writes to S1 while S2 is disconnected, then S2 reconnects | S2 reconciles missing events from S1 via Negentropy without client intervention |
| `P1-I5` | Adversarial spammer sends 500 forged/oversized/rapid-fire events per second | Peer rate-limiter throttles and disconnects attacker; honest peers experience `< 5%` latency increase and 0 invalid events stored |
| `P1-I6` | Bandwidth benchmark: reconnect peer missing 5 of 10,000 events | Sync completes in `< 500 ms` and transfers `< 2%` of full dataset size |

### 6.3 End-to-End Browser Tests (Playwright on `apps/microblog`)

| ID | Test Case | Expected Result |
|---|---|---|
| `P1-E1` | Fresh user flow: open 2 tabs, set profiles, publish post with `#taiinet`, reply, like, repost, delete | All actions propagate live between tabs; deleted post disappears cleanly on both |
| `P1-E2` | Seeder-kill resilience: 3 tabs connected to 1 seeder -> kill seeder process -> Tab 1 posts & Tab 2 replies -> verify Tab 3 receives both via WebRTC -> restart seeder -> open Tab 4 | Live updates succeed with seeder dead; after restart, Tab 4 loads all posts made during the outage |
| `P1-E3` | Offline-first reload & write: put Tab 1 offline, reload page, compose 2 posts, restore network | Cached timeline renders immediately offline (`< 100 ms`); queued posts sync to Tab 2 and seeder upon reconnect |
| `P1-E4` | Forced NAT block: block WebRTC ICE/UDP on Tab 2 | Tab 2 automatically falls back to WebSocket relay within 5s and exchanges posts seamlessly with WebRTC-connected Tab 1 |
| `P1-E5` | Omission validation in browser: inject raw `> 280`-char post and forged-author post via DevTools/test hook | Honest tabs and seeder drop both events; UI never renders them |

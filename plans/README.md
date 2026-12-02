# TaiiNet v2 Roadmap & Architecture Plans

This directory contains the phased engineering plans for reviving and rebuilding **TaiiNet** into a production-grade, `npm`/`bun`-installable local-first P2P reactive database with built-in browser mesh distribution, query-scoped community persistence, and end-to-end encrypted Spaces.

## Background & Legacy Repo Disposition

The original ~650-line prototype (`TaiiNet.js`, `Swarm.js`, `Subscription.js`, `BacklogSubscription.js`, `EventBase.js`, `signaler.py`, `node_discovery.py`, `demos/new.html`) served as an early proof of concept, but ~0% of its code is reusable due to dead dependencies (Socket.IO v2, `socketIO_client`, `eventlet`, `simple-peer` 9), broken peer bookkeeping, unimplemented multi-hop forwarding, and naive query-subsumption routing.

TaiiNet v2 preserves the **core vision** (browser-native decentralized mesh networking with database ergonomics and daisy-chained streaming) while rewriting the implementation from scratch in **TypeScript + Bun** with mathematically sound distributed-systems primitives. During Phase 1, the legacy files should be archived (either in git history or under `legacy/`) so the workspace starts clean.

## Core Architectural Pillars

1. **Signed Immutable Event Log + Reactive Materialized Views**
   - Every write is an Ed25519-signed immutable event with a content-addressed ID.
   - Local storage (IndexedDB in browsers, SQLite in Bun/Node) maintains deterministic materialized views (LWW / CRDT / event-sourced reducers) that expose familiar reactive database queries.
2. **Publisher-Side Index Fan-Out + Query-as-Validator**
   - Collections declare indexed fields (like database secondary indexes). Publishers fan out events to deterministic index topics so orthogonal queries (e.g., `@author` vs. `#tag`) deliver deterministically without a global firehose.
   - Rich Mongo-style query predicates double as **stateless validators** (omission-based enforcement: invalid/forged records are ignored rather than relying on a central gatekeeper), paired with transport-layer peer quotas and rate limits to stop Sybil floods.
3. **Efficient Set Reconciliation (Negentropy)**
   - Peers and persistence nodes synchronize missing history via range-based fingerprint reconciliation rather than full-backlog dumps.
4. **Unified Relay + Seeder Server & Hybrid Browser Mesh**
   - A single TypeScript/Bun server binary (`taiinet serve`) acts as WebRTC signaler, optional query/space-scoped persistence seeder, and automatic WebSocket fallback for the ~15–20% of browsers behind strict/symmetric NATs.
   - Open browsers mesh directly over WebRTC DataChannels to offload read/fan-out traffic and survive server outages.
5. **Encrypted Spaces & Blind Seeding**
   - Private workspaces/channels route and store encrypted payloads under **opaque `topicId`s** so untrusted relays and community seeders can persist and forward data without seeing authors, content, or social-graph metadata.
   - Group membership, kick revocation (epoch key rotation), and roles/permissions are driven by verifiable signed state events.
6. **P2P Media & Daisy-Chained Streaming**
   - Voice/video calls signal over the TaiiNet mesh; stages and group streams scale via an uplink-aware, E2EE daisy-chained WebRTC media distribution tree.

## Phase Index

| Phase | Target Version | TaiiNet Capabilities Built | Flagship Validation App | Plan File |
|---|---|---|---|---|
| **Phase 1** | `v0.1` | Signed event log, IndexedDB/SQLite store, publisher-side indexed routing, query-as-validator, reactive views, Negentropy sync, WebRTC/WS mesh, unified `taiinet serve` seeder | **Fully Functioning Decentralized Microblog** | [phase-1-core-db-and-microblog.md](./phase-1-core-db-and-microblog.md) |
| **Phase 2** | `v0.2` | Spaces & channels, E2EE foundation (opaque-topic blind seeding + 1:1 DMs), ephemeral presence/typing streams, chunked content-addressed blobs, basic owner moderation, pluggable discovery adapters, publish-ready SDK | **Fully Functioning Discord Clone** (text, channels, 1:1 E2EE DMs, media, presence, search, community pinning) | [phase-2-encrypted-spaces-and-discord-clone.md](./phase-2-encrypted-spaces-and-discord-clone.md) |
| **Phase 3** | `v0.3` / `v1.0` | Hardened Private Servers & Group DMs (epoch key rotation / MLS), causal RBAC permissions & roles, lazy-synced forum channels, P2P voice/video calling, uplink-aware daisy-chained stages & group streaming, chaos/scale/adversarial harness | **Full-Featured Discord Clone (Final Stress Test)** | [phase-3-full-discord-stresstest-and-media.md](./phase-3-full-discord-stresstest-and-media.md) |

## Dependency Flow

```mermaid
flowchart LR
    P1["Phase 1 (v0.1)<br/>Core DB + Indexed Mesh<br/>+ Microblog"] --> P2["Phase 2 (v0.2)<br/>Spaces + Blind Seeding<br/>+ Discord Clone"]
    P2 --> P3["Phase 3 (v0.3 / v1.0)<br/>MLS Privacy + RBAC + Forums<br/>+ Voice/Video/Stages Stress Test"]
```

Each phase has explicit **Success Criteria** and **Test Cases** that must pass before starting the next phase.

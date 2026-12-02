# TaiiNet (`v0.1` — Phase 1)

**TaiiNet** is a TypeScript local-first P2P reactive database with built-in browser WebRTC mesh offloading, publisher-side indexed routing, rolling-window Negentropy delta sync, native content-addressed files/blobs, and optional community/self-hosted persistence nodes.

> See [plans/README.md](./plans/README.md) for the full 3-phase roadmap (Microblog -> Discord Clone -> Full-Featured E2EE Discord Stress Test).

## Architecture

- **`packages/core` (`@taiinet/core`)**: RFC 8785 canonical JSON + SHA-256 hashing, Ed25519 identity (`@noble/curves`), signed immutable `TaiiEvent`, Mongo-style query-as-validator (ReDoS-safe), `defineSchema()` + publisher-side index fan-out planner, self-certifying LWW/Set/custom reducers, rolling-window-aware binary Negentropy sync (`sinceTs` / `windowFloor`), SHA-256 content-addressed blob chunking, and tagged binary wire framing.
- **`packages/storage` (`@taiinet/storage`)**: Pluggable persistence adapters sharing one parity-tested contract with oldest-first rolling-window eviction and native blob storage: `IndexedDBAdapter` (browser), dual-runtime `SQLiteAdapter` (`bun:sqlite` on Bun & `node:sqlite` on Node 22+), and `MemoryAdapter`.
- **`packages/mesh` (`@taiinet/mesh`)**: Native `RTCPeerConnection` / `RTCDataChannel` gossip mesh with bounded peer degree, automatic WebSocket & HTTP NAT fallback (`HttpRelayLink`), P2P blob chunk transfer, LRU deduplication, Negentropy sync, and per-peer rate limiting & reputation scoring.
- **`packages/server` (`@taiinet/server`)**: Unified Bun & Node 22+ server (`taiinet serve`) combining WebRTC signaling, WebSocket relay fallback, `--pin` / `--pin-identity` SQLite persistence, `--peer` server-to-server peering, and `taiinet setup-systemd` for 24/7 Linux background seeders.
- **`packages/vercel` (`@taiinet/vercel`)**: Vercel-native serverless transport & rolling-window persistence adapter (`createNextRouteHandlers()`). Auto-detects **Upstash Redis / Vercel KV** (`UPSTASH_REDIS_REST_URL` / `KV_REST_API_URL`) and optional **Vercel Blob** (`BLOB_READ_WRITE_TOKEN`) to stay comfortably within free-tier limits while relying on browsers and user-hosted nodes for infinite long-tail archives — or runs with zero external services via an in-memory rolling fallback.
- **`packages/taiinet` (`taiinet`)**: Public reactive database SDK (`createTaiiNet`, `defineSchema`, `defineCollection`, `put`/`patch`/`delete`/`query`/`watch`, `putBlob`/`getBlob`).
- **`apps/microblog`**: Flagship Next.js decentralized microblog with first-claim-wins handle registration, profile pictures & file/image attachments, clean read-only network status, and a dedicated **Hosting & Nodes** manager.

## Deploy to Vercel (Zero-Config + Optional Free Upstash / Blob)

1. Import this repository in Vercel — root [vercel.json](./vercel.json) automatically builds and deploys `apps/microblog` along with its built-in `/api/taiinet/*` serverless signaling and rolling-window cache endpoints.
2. **Optional (Recommended for persistence across cold starts):** Add **Upstash Redis** (free tier: 256 MB / 500k commands) and optionally **Vercel Blob** (free tier: 1 GB for media chunks so binary data stays out of Redis) from the Vercel Marketplace. TaiiNet auto-detects `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` and `BLOB_READ_WRITE_TOKEN` with zero code changes.
3. Optional rolling-window tuning env vars:
   - `TAIINET_MAX_EVENTS` (default: `2500`)
   - `TAIINET_MAX_BLOB_MB` (default: `256` with Vercel Blob, `8` with Upstash, `16` in memory)

## Quick Start (Local Development)

```bash
# Install workspace dependencies
bun install

# Option A: Zero-config Next.js dev server (uses built-in /api/taiinet rolling cache + WebRTC mesh)
bun run dev:microblog

# Option B: Also run a local persistent WebSocket SQLite seeder node
bun run serve -- --port 8787 --db ./taiinet.sqlite --pin all

# Or pin only your identity & specific topics (or install as a Linux systemd service):
bunx taiinet setup-systemd --install --pin-identity <your-ed25519-pubkey> --pin idx:posts:tags:rust
```

## Verification & Tests

```bash
# Unit & integration tests (core, storage, mesh, server, vercel)
bun test packages/

# TypeScript strict typecheck
bun run typecheck

# Production Next.js build
bun run build:microblog

# End-to-end Playwright browser tests (P1-E1..P1-E7)
bun run test:e2e
```

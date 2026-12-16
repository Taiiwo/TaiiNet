---
name: taiinet-deploy-and-seeders
description: Deploy TaiiNet apps on Vercel free tier with Upstash Redis rolling windows, Vercel Blob media offloading, zero-server WebTorrent/PEX bootstrapping, and self-hosted Linux systemd seeder nodes.
---

# Deploying TaiiNet on Free-Tier Serverless & Self-Hosted Seeders

TaiiNet's hybrid deployment model combines **zero-ops free-tier serverless caching** with **permanent user/community-hosted seeders** and **zero-server browser meshing**.

## 1. Vercel One-Click Setup

1. Add root `vercel.json` pointing to your Next.js app and expose `app/api/taiinet/[...path]/route.ts` using `createNextRouteHandlers()` from `@taiinet/vercel`.
2. **Zero external services (dev/demo):** Runs automatically on bounded in-memory rolling storage + public WebTorrent WSS trackers (`DEFAULT_PUBLIC_WEBTORRENT_TRACKERS`) for cross-browser WebRTC discovery and PEX peer-assisted signaling.
3. **Recommended free-tier production setup:**
   - Attach **Upstash Redis** in Vercel Storage (`UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN`). Unifies WebRTC signaling and rolling-window event persistence across all autoscaled Vercel serverless containers (well within Upstash's 256 MB / 500k commands free tier).
   - Attach **Vercel Blob** (`BLOB_READ_WRITE_TOKEN`) to offload binary image/video chunks out of Redis into a rolling object cache (well within 1 GB free tier).

### Environment Tuning Variables
- `TAIINET_MAX_EVENTS` (default `2500`): Oldest events beyond this rolling cap are evicted and `windowFloor` advances so Negentropy sync never re-uploads evicted history back into Upstash.
- `TAIINET_MAX_BLOB_MB` (default `256` on Vercel Blob, `8` on Upstash, `16` in memory): Caps rolling media storage.

## 2. Self-Hosted Persistent Seeder Nodes (`taiinet serve`)

Anyone (app owners, communities, or individual users) can run a persistent SQLite seeder on Bun or Node 22+:

```bash
# Pin everything up to 512 MB events + 512 MB media
bunx taiinet serve --port 8787 --db ./taiinet.sqlite --pin all --max-storage-mb 512 --max-blob-mb 512

# Pin only a specific user's identity & chosen hashtags
bunx taiinet serve --port 8787 --db ./my-node.sqlite --pin-identity <ed25519-pubkey> --pin idx:posts:tags:rust

# Peer two independent seeders for automatic Negentropy replication
bunx taiinet serve --port 8788 --db ./backup.sqlite --pin all --peer wss://primary.example.com
```

## 3. One-Command 24/7 Linux Systemd Service

Generate and install a persistent user-level `systemd` unit tied directly to an identity and its topics:

```bash
bunx taiinet setup-systemd --install --pin-identity <ed25519-pubkey> --pin idx:posts:tags:taiinet
```

## 4. Resilience Best Practices

- Always namespace public WebTorrent trackers by host (`trackerNamespace: "myapp-v1:" + window.location.host`) so localhost dev tabs never mix with production users.
- Keep `DEFAULT_PUBLIC_WEBTORRENT_TRACKERS` enabled alongside `/api/taiinet` so browsers still discover each other and self-heal via PEX even if Vercel/Upstash storage goes completely offline.

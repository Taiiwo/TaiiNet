---
name: taiinet-p2p-asset-distribution
description: Offload image, video, and binary asset bandwidth from CDNs and servers to users using TaiiNet content-addressed blobs, WebRTC-first chunk fetching, and daisy-chained broadcast distribution patterns.
---

# P2P Asset Distribution & Bandwidth Offloading

TaiiNet splits binary assets (avatars, images, video clips, documents) into deterministic **48 KB SHA-256 content-addressed chunks**. Any user viewing an asset caches those verified chunks in IndexedDB and immediately becomes a seeder for every other peer on the mesh.

## 1. Content-Addressed Upload & WebRTC-First Retrieval

```ts
// Upload (splits into 48 KB SHA-256 chunks, caches locally, seeds to peers & optional relays)
const manifest = await db.putBlob(fileBytes, {
  name: file.name,
  mimeType: file.type,
});

// Store ONLY the tiny manifest (~250 bytes) inside your signed TaiiEvent
await db.collection("posts").put({
  author: db.getIdentity().pubkey,
  text: "Watch this clip #video",
  tags: ["video"],
  attachments: [manifest],
});

// Retrieve (checks IndexedDB -> queries WebRTC peers FIRST -> falls back to HTTP/WS relays)
const verifiedBytes = await db.getBlob(manifest);
```

### Key Bandwidth Optimizations
1. **WebRTC-first chunk resolution:** `MeshNode.requestBlobChunk()` queries direct WebRTC peers before touching HTTP/Vercel Blob endpoints. Under viral traffic, 95%+ of image and video egress is served browser-to-browser with zero CDN cost.
2. **Client-side media preprocessing:** Resize avatars to `<= 256x256` WebP (`~5–30 KB`, 1 chunk) and transcode/cap video previews to fast-start WebM/MP4 before calling `putBlob()`.
3. **Deduplication by hash:** Uploading the same file twice across different users produces identical SHA-256 chunk hashes — browsers never re-download or store duplicate bytes.
4. **Auto-retry on peer connect:** Subscribe to `db.onStats()` in media components so any initially unavailable blob automatically re-fetches the instant a peer holding those chunks joins the WebRTC mesh.
5. **Keep blobs out of Redis:** On Vercel deployments, attach **Vercel Blob** (`BLOB_READ_WRITE_TOKEN`) so un-indexable binary chunks offload to cheap object storage with rolling-window eviction instead of consuming Upstash Redis RAM.

## 2. Scaling Broadcasts with Daisy-Chained Trees (Zero-CDN Streaming)

When broadcasting large files or live streams from a single origin client to thousands of viewers:
- **Cap origin fan-out (`D_origin`):** The broadcaster streams directly only to as many peers as its uplink supports (e.g., 3–6 high-uplink peers).
- **Uplink-aware promotion:** Viewers who contribute more upload bandwidth re-relay chunks/streams downstream and earn placement closer to the root (lower latency / fresher stream), creating a self-healing distribution tree that rewards strong seeders.
- **Chunk-level integrity:** Every 48 KB chunk is verified against its `SHA-256` digest on arrival; a malicious or faulty intermediate peer is penalized via `PeerGuard` and bypassed immediately.
- **Rolling browser budgets:** Expose `db.setRollingWindowPolicy({ maxBlobBytes })` so casual visitors cap their local media cache (e.g., 50 MB) while dedicated fans allocate larger budgets or run `taiinet serve --max-blob-mb 2048`.

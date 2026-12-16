---
name: taiinet-build-app
description: Build local-first, peer-to-peer reactive web applications with TaiiNet. Use when designing schemas, indexed collections, reactive materialized views, offline-first writes, and browser WebRTC meshes with `taiinet`.
---

# Building Local-First P2P Apps with TaiiNet

TaiiNet turns every browser tab into a cryptographically verified database node. Data persists locally in IndexedDB (or SQLite on Bun/Node), synchronizes deltas via Negentropy, and streams directly peer-to-peer over WebRTC DataChannels.

## 1. Define a Typed Schema with Deterministic Indexes

Always declare collections upfront with `defineSchema()` and `defineCollection()`. Every network query must hit a declared index (or opt into `globalIndex: true` for bounded feeds) to avoid global firehoses.

```ts
import { defineSchema, defineCollection, createTaiiNet } from "taiinet";

export const appSchema = defineSchema({
  profiles: defineCollection<{ displayName: string; bio: string }>({
    mode: "lww",
    ownership: "self",           // entityId === author pubkey
    indexes: ["displayName"],
    globalIndex: true,
    validate: {
      displayName: { $type: "string", $len: { $gte: 1, $lte: 64 } },
      bio: { $type: "string", $len: { $lte: 200 } },
    },
  }),
  posts: defineCollection<{ author: string; text: string; tags: string[] }>({
    mode: "lww",
    ownership: "author",         // entityId === `${pubkey}:${localId}`
    indexes: ["author", "tags"], // Publisher fans out to idx:posts:author:<pk> & idx:posts:tags:<tag>
    globalIndex: true,
    validate: {
      text: { $type: "string", $len: { $gte: 1, $lte: 280 } },
    },
  }),
  reactions: defineCollection<{ targetId: string; kind: "like" | "repost" }>({
    mode: "set",                 // Idempotent membership keyed by uniqueBy
    ownership: "author",
    uniqueBy: ["targetId", "pubkey", "kind"],
    indexes: ["targetId", "pubkey"],
    globalIndex: true,
  }),
});
```

### Choosing the Right Collection Mode
- **`lww`**: Mutable entities (posts, profiles, documents). Uses per-field LWW-Element-Map `(createdAt, id)` ordering with sticky `delete` tombstones so out-of-order delivery converges deterministically.
- **`set`**: Idempotent toggles/memberships (likes, follows, bookmarks). Requires `uniqueBy` so duplicate deliveries across 5 peers still count as 1.
- **`log`**: Immutable append-only events (audit trails, chat history without edits).
- **`reduce` escape hatch**: Use a custom deterministic reducer for domain-specific state machines such as first-claim-wins handle registries (always order ties by `compareEventOrder`).

## 2. Initialize Client & Subscribe Reactively

```ts
import { createTaiiNet, DEFAULT_PUBLIC_WEBTORRENT_TRACKERS } from "taiinet";

const db = await createTaiiNet({
  schema: appSchema,
  dbName: "my-app-v1",
  relays: ["/api/taiinet"], // optional Vercel rolling cache or ws:// seeder
  publicTrackers: DEFAULT_PUBLIC_WEBTORRENT_TRACKERS,
  trackerNamespace: `myapp-v1:${window.location.host}`,
});

// 0ms local-first render from IndexedDB + live updates from WebRTC & relays
const unsubscribe = db.collection("posts").watch(
  { tags: { $contains: "rust" } },
  { sort: { createdAt: -1 }, limit: 50 },
  (posts) => render(posts),
);
```

## 3. Optimistic Writes & Offline Support

- `put()`, `patch()`, and `delete()` sign with the user's local Ed25519 key, persist to IndexedDB immediately, update watchers in `< 5 ms`, and gossip to peers.
- On `patch()` and `delete()`, TaiiNet automatically unions previous entity indexes with new indexes so tombstones and tag removals reach every previously indexed topic.
- For unindexed local filtering (such as substring search), pass `{ localOnly: true }` to `query()` or `watch()` so TaiiNet never throws `UnindexedQueryError`.

## 4. Testing Patterns

- Use `MemoryAdapter` + `createInMemoryLinkPair()` from `@taiinet/mesh` for fast, deterministic multi-node simulation tests (cyclic gossip, orthogonal indexes, spam resistance).
- Always run a cold-incognito test: write while Tab A is online, close Tab A, open Tab B (empty), reopen Tab A, and assert Tab B converges automatically over WebRTC with zero refreshes.

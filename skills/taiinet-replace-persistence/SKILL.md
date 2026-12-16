---
name: taiinet-replace-persistence
description: Replace traditional central databases (Postgres, Supabase, Firebase, MongoDB) in existing web apps with client-side TaiiNet persistence, rolling-window serverless caches, and optional user-hosted seeders.
---

# Replacing Traditional Persistence with TaiiNet

Use this guide when migrating an existing REST/GraphQL/SQL-backed app (Next.js, React, Vite, Bun) to TaiiNet's zero-central-DB architecture.

## 1. Map Existing Tables to TaiiNet Collections

| Traditional DB Pattern | TaiiNet Equivalent |
|---|---|
| `users` / `profiles` table (1 row per user) | `mode: "lww", ownership: "self"` (`entityId === pubkey`) |
| `posts` / `items` table (user-owned CRUD) | `mode: "lww", ownership: "author"` (`entityId === "${pubkey}:${localId}"`) |
| Join tables (`likes`, `follows`, `stars`) | `mode: "set", uniqueBy: ["targetId", "pubkey", "kind"]` |
| Unique usernames / slugs | `mode: "lww", ownership: "any"` with a deterministic earliest-claim `reduce` |
| Server-side `WHERE` indexes | Publisher-side `indexes: ["author", "category", "tags"]` |
| Auth middleware + JWT sessions | Local Ed25519 keypair in IndexedDB (`exportRecoveryKey` / `importRecoveryKey`) |
| S3 / Cloudinary uploads | `db.putBlob(bytes, meta)` / `db.getBlob(manifest)` content-addressed SHA-256 chunks |

## 2. Drop-In Serverless Rolling Cache (Zero External DB Required)

In a Next.js / Vercel app, add a single 4-line route handler at `app/api/taiinet/[...path]/route.ts`:

```ts
import { createNextRouteHandlers } from "@taiinet/vercel";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const { GET, POST, PUT, OPTIONS } = createNextRouteHandlers();
```

### How Free-Tier Rolling Windows Support Infinite Data
- Attach **Upstash Redis** (256 MB / 500k commands free tier) and optional **Vercel Blob** (1 GB free tier) in Vercel Marketplace — `@taiinet/vercel` auto-detects `UPSTASH_REDIS_REST_URL` and `BLOB_READ_WRITE_TOKEN` with zero code changes.
- Configure `TAIINET_MAX_EVENTS` (default `2500`) so Upstash only keeps a hot rolling window of recent events and advances `windowFloor`.
- During Negentropy sync, peers reconcile `[windowFloor, ∞)` with Vercel/Upstash so evicted history is **never** re-uploaded into Redis — older data lives permanently in users' browsers and community-hosted `taiinet serve` nodes!

## 3. Migration Checklist

1. **Remove API routes for CRUD:** Replace `POST /api/posts`, `DELETE /api/posts/:id`, and `GET /api/posts` with `db.collection("posts").put(...)`, `.delete(...)`, and `.watch(...)`.
2. **Move validation into the schema:** Copy every server-side payload check (string lengths, required types, enums, regexes) into `collection.validate` so every honest peer enforces it via omission.
3. **Never trust client timestamps blindly for global uniqueness:** In custom reducers (like handle claims), reject future timestamps (`event.createdAt > Date.now() + 5 * 60_000`) and tie-break deterministically with `compareEventOrder`.
4. **Offer users a 1-command personal backup node:** Surface `bunx taiinet setup-systemd --install --pin-identity <pubkey>` so enthusiastic users can keep their own slices online 24/7.
5. **Know what does NOT fit yet:** Strict ACID financial ledgers or confidential server-side secrets still belong on a traditional backend until Phase 2/3 encrypted Spaces + causal RBAC are enabled.

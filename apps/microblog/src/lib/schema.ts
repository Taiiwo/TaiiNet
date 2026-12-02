import {
  type BlobManifest,
  compareEventOrder,
  defineCollection,
  defineSchema,
} from "taiinet";

export interface ProfilePayload {
  [key: string]: unknown;
  displayName: string;
  handle: string;
  bio: string;
  avatar?: BlobManifest;
}

export interface HandleClaimPayload {
  [key: string]: unknown;
  handle: string;
  owner: string;
  claimedAt?: number;
  claimEventId?: string;
}

export interface PostPayload {
  [key: string]: unknown;
  author: string;
  text: string;
  tags: string[];
  replyTo?: string;
  repostOf?: string;
  attachments?: BlobManifest[];
}

export interface ReactionPayload {
  [key: string]: unknown;
  targetId: string;
  kind: "like" | "repost";
}

export interface FollowPayload {
  [key: string]: unknown;
  targetPubkey: string;
}

const HANDLE_RE = /^[a-z0-9_]{2,32}$/;

export function normalizeHandle(raw: string): string {
  return raw.trim().replace(/^@+/, "").toLowerCase();
}

export function isValidHandle(handle: string): boolean {
  return HANDLE_RE.test(handle);
}

export const microblogSchema = defineSchema({
  /**
   * First-claim-wins handle registry:
   * - `entityId` is the normalized lowercase handle (e.g. `"alice"`).
   * - Earliest valid `(createdAt, id)` claim wins deterministically across all peers.
   * - Only the current owner can release (`delete`) their handle.
   */
  handles: defineCollection<HandleClaimPayload>({
    mode: "lww",
    ownership: "any",
    indexes: ["owner"],
    globalIndex: true,
    validate: {
      handle: { $type: "string", $regex: "^[a-z0-9_]{2,32}$" },
      owner: { $type: "string", $len: 64 },
    },
    reduce: ({ existing, deleted, event }) => {
      const entityId = event.entityId;
      if (!entityId || !HANDLE_RE.test(entityId)) return null;

      // Guard against absurd future timestamps (> 5 min ahead)
      if (event.createdAt > Date.now() + 5 * 60_000) return null;

      if (event.kind === "delete") {
        // Only the current owner may release a claimed handle
        if (!existing || deleted) return null;
        if (existing.owner !== event.pubkey) return null;
        return { data: existing, deleted: true };
      }

      const handle = String(event.payload.handle ?? "");
      const owner = String(event.payload.owner ?? "");
      if (handle !== entityId || owner !== event.pubkey) return null;

      // No active claim yet -> accept
      if (!existing || deleted) {
        return {
          data: {
            handle,
            owner,
            claimedAt: event.createdAt,
            claimEventId: event.id,
          },
          deleted: false,
        };
      }

      // Already owned by same pubkey -> keep earliest claim timestamp
      if (existing.owner === owner) {
        const cmp = compareEventOrder(
          { createdAt: event.createdAt, id: event.id },
          {
            createdAt: Number(existing.claimedAt ?? event.createdAt),
            id: String(existing.claimEventId ?? event.id),
          },
        );
        return {
          data:
            cmp < 0
              ? { handle, owner, claimedAt: event.createdAt, claimEventId: event.id }
              : existing,
          deleted: false,
        };
      }

      // Collision between two different users: earliest (createdAt, id) wins deterministically
      const existingOrder = {
        createdAt: Number(existing.claimedAt ?? Number.MAX_SAFE_INTEGER),
        id: String(existing.claimEventId ?? ""),
      };
      if (compareEventOrder({ createdAt: event.createdAt, id: event.id }, existingOrder) < 0) {
        return {
          data: {
            handle,
            owner,
            claimedAt: event.createdAt,
            claimEventId: event.id,
          },
          deleted: false,
        };
      }

      // Incoming claim is later -> rejected so existing owner keeps the handle
      return null;
    },
  }),
  profiles: defineCollection<ProfilePayload>({
    mode: "lww",
    ownership: "self",
    indexes: ["handle"],
    globalIndex: true,
    validate: {
      displayName: { $type: "string", $len: { $lte: 64 } },
      handle: { $type: "string", $len: { $lte: 32 } },
      bio: { $type: "string", $len: { $lte: 200 } },
    },
  }),
  posts: defineCollection<PostPayload>({
    mode: "lww",
    ownership: "author",
    indexes: ["author", "tags", "replyTo", "repostOf"],
    globalIndex: true,
    validate: {
      text: { $type: "string", $len: { $gte: 1, $lte: 280 } },
    },
  }),
  reactions: defineCollection<ReactionPayload>({
    mode: "set",
    ownership: "author",
    uniqueBy: ["targetId", "pubkey", "kind"],
    indexes: ["targetId", "pubkey"],
    globalIndex: true,
  }),
  follows: defineCollection<FollowPayload>({
    mode: "set",
    ownership: "author",
    uniqueBy: ["pubkey", "targetPubkey"],
    indexes: ["pubkey", "targetPubkey"],
    globalIndex: true,
  }),
});

export type MicroblogSchema = typeof microblogSchema;

export function extractHashtags(text: string): string[] {
  const matches = text.match(/#([a-zA-Z0-9_-]{1,40})/g) ?? [];
  const tags = new Set<string>();
  for (const m of matches) {
    tags.add(m.slice(1).toLowerCase());
  }
  return Array.from(tags).sort();
}

export function shortKey(pubkey: string): string {
  return `${pubkey.slice(0, 6)}…${pubkey.slice(-4)}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatRelativeTime(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 5) return "just now";
  if (diffSec < 60) return `${diffSec}s`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  return new Date(ts).toLocaleDateString();
}

import {
  type BlobManifest,
  type ChannelViewMode,
  compareEventOrder,
  defineCollection,
  defineSchema,
  type EncryptedEnvelope,
  type GovernanceAction,
  type SealedBox,
  type SpaceVisibility,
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

export interface SpaceDirectoryPayload {
  [key: string]: unknown;
  spaceId: string;
  name: string;
  description: string;
  visibility: SpaceVisibility;
  owner: string;
}

export interface SpaceGovernancePayload {
  [key: string]: unknown;
  spaceId: string;
  action: GovernanceAction["action"];
  data: GovernanceAction;
}

export interface EncryptedBlobRef {
  manifest: BlobManifest;
  keyB64: string;
  nonceB64: string;
}

export interface ChannelMessagePayload {
  [key: string]: unknown;
  spaceId: string;
  channelId: string;
  author: string;
  text: string;
  tags: string[];
  /** Optional title for Forum/Kanban cards */
  title?: string;
  /** Replying to a message automatically anchors a Thread on its root message */
  replyTo?: string;
  threadId?: string;
  /** Multimodal metadata: Kanban column & Filesystem folder path */
  kanbanColumn?: string;
  folderPath?: string;
  attachments?: BlobManifest[];
  encryptedAttachments?: EncryptedBlobRef[];
}

export interface ChannelCardStatePayload {
  [key: string]: unknown;
  spaceId: string;
  channelId: string;
  messageId: string;
  kanbanColumn?: string;
  folderPath?: string;
  tags?: string[];
  pinned?: boolean;
  defaultViewOverride?: ChannelViewMode;
}

export interface EnvelopePayload {
  [key: string]: unknown;
  /** Opaque topic ID (`enc:<hex>` or `inbox_<hex>`) — zero plaintext metadata! */
  topic: string;
  kind: "envelope" | "box";
  envelope?: EncryptedEnvelope;
  box?: SealedBox;
}

export type StageAccessScope = "public" | "followers" | "following" | "invited";

export interface StageAnnouncementPayload {
  [key: string]: unknown;
  stageId: string;
  title: string;
  description: string;
  hostPubkey: string;
  scope: "global" | "space";
  spaceId?: string;
  channelId?: string;
  access: StageAccessScope;
  invitedPubkeys: string[];
  speakerPubkeys: string[];
  allowAudience: boolean;
  status: "live" | "ended";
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
   * First-claim-wins handle registry (Phase 1)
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
      if (event.createdAt > Date.now() + 5 * 60_000) return null;

      if (event.kind === "delete") {
        if (!existing || deleted) return null;
        if (existing.owner !== event.pubkey) return null;
        return { data: existing, deleted: true };
      }

      const handle = String(event.payload.handle ?? "");
      const owner = String(event.payload.owner ?? "");
      if (handle !== entityId || owner !== event.pubkey) return null;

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
              ? {
                  handle,
                  owner,
                  claimedAt: event.createdAt,
                  claimEventId: event.id,
                }
              : existing,
          deleted: false,
        };
      }

      const existingOrder = {
        createdAt: Number(existing.claimedAt ?? Number.MAX_SAFE_INTEGER),
        id: String(existing.claimEventId ?? ""),
      };
      if (
        compareEventOrder(
          { createdAt: event.createdAt, id: event.id },
          existingOrder,
        ) < 0
      ) {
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

  // --- Phase 2: Servers (Spaces), Causal RBAC, Multimodal Channels, E2EE & Stages ---

  spaces: defineCollection<SpaceDirectoryPayload>({
    mode: "lww",
    ownership: "author",
    indexes: ["visibility", "owner"],
    globalIndex: true,
    validate: {
      spaceId: { $type: "string", $len: { $gte: 2, $lte: 80 } },
      name: { $type: "string", $len: { $gte: 1, $lte: 64 } },
    },
  }),
  space_governance: defineCollection<SpaceGovernancePayload>({
    mode: "log",
    ownership: "author",
    indexes: ["spaceId"],
    globalIndex: false,
    validate: {
      spaceId: { $type: "string", $len: { $gte: 2, $lte: 80 } },
      action: { $type: "string", $len: { $gte: 3, $lte: 40 } },
    },
  }),
  channel_messages: defineCollection<ChannelMessagePayload>({
    mode: "lww",
    ownership: "author",
    indexes: ["spaceId", "channelId", "threadId"],
    globalIndex: false,
    validate: {
      spaceId: { $type: "string", $len: { $gte: 2, $lte: 80 } },
      channelId: { $type: "string", $len: { $gte: 1, $lte: 64 } },
      text: { $type: "string", $len: { $gte: 1, $lte: 4000 } },
    },
  }),
  channel_card_state: defineCollection<ChannelCardStatePayload>({
    mode: "lww",
    ownership: "any",
    indexes: ["spaceId", "channelId"],
    globalIndex: false,
    validate: {
      spaceId: { $type: "string", $len: { $gte: 2, $lte: 80 } },
      channelId: { $type: "string", $len: { $gte: 1, $lte: 64 } },
      messageId: { $type: "string", $len: { $gte: 2, $lte: 160 } },
    },
  }),
  envelopes: defineCollection<EnvelopePayload>({
    mode: "log",
    ownership: "author",
    indexes: ["topic"],
    globalIndex: false,
    validate: {
      topic: { $type: "string", $len: { $gte: 4, $lte: 120 } },
    },
  }),
  stages: defineCollection<StageAnnouncementPayload>({
    mode: "lww",
    ownership: "author",
    indexes: ["scope", "spaceId", "hostPubkey", "status"],
    globalIndex: true,
    validate: {
      stageId: { $type: "string", $len: { $gte: 2, $lte: 80 } },
      title: { $type: "string", $len: { $gte: 1, $lte: 100 } },
    },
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

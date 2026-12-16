import type { SerializedEpochKeyRing } from "taiinet";

export type ThreadVisibilityMode = "all" | "joined" | "hidden";

export interface LocalPrivateSpaceRecord {
  spaceId: string;
  name: string;
  keyring: SerializedEpochKeyRing;
  joinedAt: number;
}

export interface LocalGroupChatRecord {
  groupId: string;
  name: string;
  ownerPubkey: string;
  members: string[];
  keyring: SerializedEpochKeyRing;
  includeHistoryForNewMembers: boolean;
  createdAt: number;
}

export interface UserVaultState {
  /** Joined public server IDs shown in left server rail */
  joinedPublicSpaces: string[];
  /** Private encrypted servers held locally with their rotating epoch keyrings */
  privateSpaces: Record<string, LocalPrivateSpaceRecord>;
  /** Active 1:1 E2EE DM peer pubkeys */
  dmPeers: string[];
  /** Active encrypted group chats */
  groupChats: Record<string, LocalGroupChatRecord>;
  /** Server IDs actively pinned by this browser for persistence & redistribution */
  pinnedSpaceIds: string[];
  /** Per-channel (`${spaceId}:${channelId}`) thread visibility mode (default: "all") */
  channelThreadVisibility: Record<string, ThreadVisibilityMode>;
  /** Per-thread (`${spaceId}:${threadId}`) explicit membership toggle */
  threadMembership: Record<string, boolean>;
  /** Timestamp of when the user last read DMs/Groups notifications */
  lastReadMessagesTs?: number;
}

export const DEFAULT_VAULT: UserVaultState = {
  joinedPublicSpaces: [],
  privateSpaces: {},
  dmPeers: [],
  groupChats: {},
  pinnedSpaceIds: [],
  channelThreadVisibility: {},
  threadMembership: {},
};

export function vaultStorageKey(pubkey: string): string {
  return `taiinet:vault:v2:${pubkey}`;
}

export function parseVault(raw: string | null): UserVaultState {
  if (!raw) return { ...DEFAULT_VAULT };
  try {
    const p = JSON.parse(raw) as Partial<UserVaultState>;
    return {
      joinedPublicSpaces: Array.isArray(p.joinedPublicSpaces)
        ? p.joinedPublicSpaces
        : [],
      privateSpaces: p.privateSpaces && typeof p.privateSpaces === "object"
        ? p.privateSpaces
        : {},
      dmPeers: Array.isArray(p.dmPeers) ? p.dmPeers : [],
      groupChats: p.groupChats && typeof p.groupChats === "object"
        ? p.groupChats
        : {},
      pinnedSpaceIds: Array.isArray(p.pinnedSpaceIds) ? p.pinnedSpaceIds : [],
      channelThreadVisibility:
        p.channelThreadVisibility && typeof p.channelThreadVisibility === "object"
          ? p.channelThreadVisibility
          : {},
      threadMembership:
        p.threadMembership && typeof p.threadMembership === "object"
          ? p.threadMembership
          : {},
      lastReadMessagesTs:
        typeof p.lastReadMessagesTs === "number" ? p.lastReadMessagesTs : 0,
    };
  } catch {
    return { ...DEFAULT_VAULT };
  }
}

export interface InboxNoticePayload {
  kind:
    | "dm_ping"
    | "group_invite"
    | "group_epoch_rotate"
    | "space_invite"
    | "space_epoch_rotate";
  group?: LocalGroupChatRecord;
  space?: LocalPrivateSpaceRecord;
  note?: string;
}

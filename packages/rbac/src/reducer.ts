import {
  ALL_PERMISSIONS,
  DEFAULT_EVERYONE_PERMISSIONS,
  hasPermission,
  Permissions,
} from "./permissions.ts";

export type ChannelViewMode = "chat" | "forum" | "kanban" | "files";
export type ChannelKind = "text" | "voice";
export type SpaceVisibility = "public" | "private";

export interface RoleOverride {
  allow: number;
  deny: number;
}

export interface RoleConfig {
  id: string;
  name: string;
  color: string;
  rank: number;
  permissions: number;
}

export interface ChannelConfig {
  id: string;
  name: string;
  kind: ChannelKind;
  /** Default multimodal view for this channel's event stream */
  defaultView: ChannelViewMode;
  /** Minimum seconds between messages per author (0 = disabled) */
  slowModeSeconds: number;
  /** For voice/stage channels: allow non-SPEAK roles to join as rebroadcasting audience */
  allowAudience: boolean;
  /** Optional custom kanban columns (defaults to Backlog, In Progress, Review, Done) */
  kanbanColumns?: string[];
  /** Per-role allow/deny permission overrides */
  overrides: Record<string, RoleOverride>;
  /** Optional opaque topic ID for encrypted private channels */
  opaqueTopicId?: string;
  description?: string;
}

export interface MemberState {
  pubkey: string;
  roleIds: string[];
  joinedAt: number;
  kickedAt?: number;
  banned?: boolean;
}

export interface AuditLogEntry {
  eventId: string;
  actorPubkey: string;
  action: GovernanceAction["action"];
  createdAt: number;
  summary: string;
}

export type GovernanceAction =
  | {
      action: "space.create";
      spaceId: string;
      name: string;
      description?: string;
      visibility: SpaceVisibility;
      opaqueTopicId?: string;
      defaultEveryonePermissions?: number;
    }
  | {
      action: "space.update";
      spaceId: string;
      name?: string;
      description?: string;
      visibility?: SpaceVisibility;
    }
  | {
      action: "role.upsert";
      spaceId: string;
      role: RoleConfig;
    }
  | {
      action: "role.delete";
      spaceId: string;
      roleId: string;
    }
  | {
      action: "channel.upsert";
      spaceId: string;
      channel: ChannelConfig;
    }
  | {
      action: "channel.delete";
      spaceId: string;
      channelId: string;
    }
  | {
      action: "member.join";
      spaceId: string;
      targetPubkey?: string;
    }
  | {
      action: "member.set_roles";
      spaceId: string;
      targetPubkey: string;
      roleIds: string[];
    }
  | {
      action: "member.kick";
      spaceId: string;
      targetPubkey: string;
      reason?: string;
    }
  | {
      action: "member.ban";
      spaceId: string;
      targetPubkey: string;
      reason?: string;
    }
  | {
      action: "member.unban";
      spaceId: string;
      targetPubkey: string;
    }
  | {
      action: "message.moderate_delete";
      spaceId: string;
      messageId: string;
      reason?: string;
    }
  | {
      action: "stage.set_speaker";
      spaceId: string;
      channelId: string;
      targetPubkey: string;
      canSpeak: boolean;
    };

export interface GovernanceEventInput {
  id: string;
  pubkey: string;
  createdAt: number;
  payload: GovernanceAction;
}

export interface SpaceState {
  spaceId: string;
  name: string;
  description: string;
  visibility: SpaceVisibility;
  ownerPubkey: string;
  createdAt: number;
  opaqueTopicId?: string;
  roles: Record<string, RoleConfig>;
  channels: Record<string, ChannelConfig>;
  members: Record<string, MemberState>;
  bannedPubkeys: Set<string>;
  moderatedMessageIds: Set<string>;
  /** Per-stage-channel dynamic speaker overrides granted by Stage Moderators */
  stageSpeakers: Record<string, Record<string, boolean>>;
  auditLog: AuditLogEntry[];
}

export const DEFAULT_KANBAN_COLUMNS = [
  "Backlog",
  "In Progress",
  "Review",
  "Done",
];

const HEX_64_RE = /^[0-9a-f]{64}$/;

/**
 * Creates a self-certifying Server/Space ID (`<ownerPubkey>:<slug>`) so nobody can
 * hijack ownership of a public server with a backdated `space.create` event.
 */
export function makeSpaceId(ownerPubkey: string, slug: string): string {
  const cleanSlug = slug
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 32) || "space";
  return `${ownerPubkey}:${cleanSlug}`;
}

/**
 * Extracts the cryptographically bound owner pubkey from a self-certifying `spaceId`,
 * or returns `null` for legacy/unprefixed IDs.
 */
export function parseSpaceOwner(spaceId: string): string | null {
  const colon = spaceId.indexOf(":");
  if (colon !== 64) return null;
  const prefix = spaceId.slice(0, 64);
  return HEX_64_RE.test(prefix) ? prefix : null;
}

export function getHighestRoleRank(state: SpaceState, pubkey: string): number {
  if (pubkey === state.ownerPubkey) return Number.MAX_SAFE_INTEGER;
  const member = state.members[pubkey];
  if (!member || member.banned || member.kickedAt) return -1;
  let maxRank = state.roles.everyone?.rank ?? 0;
  for (const roleId of member.roleIds) {
    const r = state.roles[roleId];
    if (r && r.rank > maxRank) {
      maxRank = r.rank;
    }
  }
  return maxRank;
}

/**
 * Resolves effective permission bitmask for `pubkey` in `state` (and optional `channelId`)
 * following deterministic Discord-compatible precedence:
 * 1. Owner -> ALL_PERMISSIONS
 * 2. Banned -> 0
 * 3. Private space non-member -> 0
 * 4. Base `@everyone` role OR'd with all assigned roles
 * 5. `ADMINISTRATOR` short-circuit -> ALL_PERMISSIONS
 * 6. Channel `@everyone` deny -> allow -> member roles combined deny -> combined allow
 */
export function resolveMemberPermissions(
  state: SpaceState,
  pubkey: string,
  channelId?: string,
): number {
  if (pubkey === state.ownerPubkey) return ALL_PERMISSIONS;
  if (state.bannedPubkeys.has(pubkey)) return 0;

  const member = state.members[pubkey];
  if (state.visibility === "private" && (!member || member.kickedAt)) {
    return 0;
  }

  let perms = state.roles.everyone?.permissions ?? DEFAULT_EVERYONE_PERMISSIONS;
  const roleIds = member && !member.kickedAt ? member.roleIds : [];

  for (const rId of roleIds) {
    const role = state.roles[rId];
    if (role) {
      perms |= role.permissions;
    }
  }

  if ((perms & Permissions.ADMINISTRATOR) !== 0) {
    return ALL_PERMISSIONS;
  }

  if (channelId) {
    const channel = state.channels[channelId];
    if (channel) {
      const everyoneOv = channel.overrides.everyone;
      if (everyoneOv) {
        perms &= ~everyoneOv.deny;
        perms |= everyoneOv.allow;
      }

      let combinedDeny = 0;
      let combinedAllow = 0;
      for (const rId of roleIds) {
        const ov = channel.overrides[rId];
        if (ov) {
          combinedDeny |= ov.deny;
          combinedAllow |= ov.allow;
        }
      }
      perms &= ~combinedDeny;
      perms |= combinedAllow;

      // Dynamic Stage Moderator speaker promotions/demotions
      const stageOverride = state.stageSpeakers[channelId]?.[pubkey];
      if (stageOverride === true) {
        perms |= Permissions.SPEAK;
      } else if (stageOverride === false) {
        perms &= ~Permissions.SPEAK;
      }
    }
  }

  return perms;
}

/**
 * Deterministic causal reducer over signed governance events for a single Space.
 * Produces identical `SpaceState` across every peer regardless of packet arrival order.
 */
export function reduceSpaceGovernance(
  events: GovernanceEventInput[],
): SpaceState | null {
  if (events.length === 0) return null;

  // Deterministic total order: (createdAt ASC, id ASC) with space.create pinned first
  const sorted = [...events].sort((a, b) => {
    const aCreate = a.payload.action === "space.create" ? 0 : 1;
    const bCreate = b.payload.action === "space.create" ? 0 : 1;
    if (aCreate !== bCreate) return aCreate - bCreate;
    if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const genesis = sorted.find((e) => {
    if (e.payload.action !== "space.create") return false;
    const expectedOwner = parseSpaceOwner(e.payload.spaceId);
    if (expectedOwner && e.pubkey !== expectedOwner) return false;
    return true;
  });
  if (!genesis || genesis.payload.action !== "space.create") return null;

  const g = genesis.payload;
  const state: SpaceState = {
    spaceId: g.spaceId,
    name: g.name,
    description: g.description ?? "",
    visibility: g.visibility,
    ownerPubkey: genesis.pubkey,
    createdAt: genesis.createdAt,
    opaqueTopicId: g.opaqueTopicId,
    roles: {
      everyone: {
        id: "everyone",
        name: "@everyone",
        color: "#a1a1aa",
        rank: 0,
        permissions:
          g.defaultEveryonePermissions ?? DEFAULT_EVERYONE_PERMISSIONS,
      },
    },
    channels: {
      general: {
        id: "general",
        name: "general",
        kind: "text",
        defaultView: "chat",
        slowModeSeconds: 0,
        allowAudience: false,
        kanbanColumns: [...DEFAULT_KANBAN_COLUMNS],
        overrides: {},
        description: "Primary multimodal channel (Chat / Forum / Kanban / Files)",
      },
      lounge: {
        id: "lounge",
        name: "voice-stage",
        kind: "voice",
        defaultView: "chat",
        slowModeSeconds: 0,
        allowAudience: true,
        overrides: {},
        description: "Voice, webcam, screen share & rebroadcasting Stage",
      },
    },
    members: {
      [genesis.pubkey]: {
        pubkey: genesis.pubkey,
        roleIds: [],
        joinedAt: genesis.createdAt,
      },
    },
    bannedPubkeys: new Set(),
    moderatedMessageIds: new Set(),
    stageSpeakers: {},
    auditLog: [
      {
        eventId: genesis.id,
        actorPubkey: genesis.pubkey,
        action: "space.create",
        createdAt: genesis.createdAt,
        summary: `Created ${g.visibility} server "${g.name}"`,
      },
    ],
  };

  for (const ev of sorted) {
    if (ev.id === genesis.id) continue;
    const p = ev.payload;
    if (p.spaceId !== state.spaceId) continue;

    // Banned users cannot execute governance mutations (owner can never be banned)
    if (ev.pubkey !== state.ownerPubkey && state.bannedPubkeys.has(ev.pubkey)) {
      continue;
    }

    const actorPerms = resolveMemberPermissions(state, ev.pubkey);
    const actorRank = getHighestRoleRank(state, ev.pubkey);

    switch (p.action) {
      case "space.create":
        // Ignore duplicate genesis attempts
        break;

      case "space.update": {
        if (!hasPermission(actorPerms, Permissions.MANAGE_SERVER)) break;
        if (typeof p.name === "string" && p.name.trim()) state.name = p.name.trim();
        if (typeof p.description === "string") state.description = p.description;
        if (p.visibility === "public" || p.visibility === "private") {
          state.visibility = p.visibility;
        }
        state.auditLog.push({
          eventId: ev.id,
          actorPubkey: ev.pubkey,
          action: p.action,
          createdAt: ev.createdAt,
          summary: `Updated server settings (${state.name}, ${state.visibility})`,
        });
        break;
      }

      case "role.upsert": {
        if (!hasPermission(actorPerms, Permissions.MANAGE_ROLES)) break;
        const isOwner = ev.pubkey === state.ownerPubkey;
        const existingRole = state.roles[p.role.id];
        // Non-owners cannot create/edit a role at or above their own rank
        if (!isOwner) {
          if (p.role.id !== "everyone" && p.role.rank >= actorRank) break;
          if (existingRole && existingRole.rank >= actorRank && p.role.id !== "everyone") {
            break;
          }
          // Non-owners cannot grant permissions they do not themselves hold
          if ((p.role.permissions & ~actorPerms) !== 0) break;
        }
        state.roles[p.role.id] = {
          ...p.role,
          rank: p.role.id === "everyone" ? 0 : Math.max(1, p.role.rank),
        };
        state.auditLog.push({
          eventId: ev.id,
          actorPubkey: ev.pubkey,
          action: p.action,
          createdAt: ev.createdAt,
          summary: `Updated role "${p.role.name}" (rank ${p.role.rank})`,
        });
        break;
      }

      case "role.delete": {
        if (p.roleId === "everyone") break;
        if (!hasPermission(actorPerms, Permissions.MANAGE_ROLES)) break;
        const existing = state.roles[p.roleId];
        if (!existing) break;
        if (ev.pubkey !== state.ownerPubkey && existing.rank >= actorRank) break;
        delete state.roles[p.roleId];
        for (const m of Object.values(state.members)) {
          m.roleIds = m.roleIds.filter((r) => r !== p.roleId);
        }
        state.auditLog.push({
          eventId: ev.id,
          actorPubkey: ev.pubkey,
          action: p.action,
          createdAt: ev.createdAt,
          summary: `Deleted role "${existing.name}"`,
        });
        break;
      }

      case "channel.upsert": {
        if (!hasPermission(actorPerms, Permissions.MANAGE_CHANNELS)) break;
        state.channels[p.channel.id] = {
          ...p.channel,
          slowModeSeconds: Math.max(0, Math.floor(p.channel.slowModeSeconds || 0)),
          overrides: { ...(p.channel.overrides ?? {}) },
          kanbanColumns:
            p.channel.kanbanColumns && p.channel.kanbanColumns.length > 0
              ? p.channel.kanbanColumns
              : [...DEFAULT_KANBAN_COLUMNS],
        };
        state.auditLog.push({
          eventId: ev.id,
          actorPubkey: ev.pubkey,
          action: p.action,
          createdAt: ev.createdAt,
          summary: `Configured ${p.channel.kind} channel #${p.channel.name} (${p.channel.defaultView}, slow=${p.channel.slowModeSeconds}s)`,
        });
        break;
      }

      case "channel.delete": {
        if (!hasPermission(actorPerms, Permissions.MANAGE_CHANNELS)) break;
        const existing = state.channels[p.channelId];
        if (!existing) break;
        delete state.channels[p.channelId];
        state.auditLog.push({
          eventId: ev.id,
          actorPubkey: ev.pubkey,
          action: p.action,
          createdAt: ev.createdAt,
          summary: `Deleted channel #${existing.name}`,
        });
        break;
      }

      case "member.join": {
        const target = p.targetPubkey ?? ev.pubkey;
        // Self-join is allowed if not banned; inviting/adding another requires CREATE_INVITES
        if (
          target !== ev.pubkey &&
          !hasPermission(actorPerms, Permissions.CREATE_INVITES)
        ) {
          break;
        }
        if (state.bannedPubkeys.has(target)) break;
        const existing = state.members[target];
        if (!existing || existing.kickedAt) {
          state.members[target] = {
            pubkey: target,
            roleIds: existing?.roleIds ?? [],
            joinedAt: ev.createdAt,
          };
        }
        break;
      }

      case "member.set_roles": {
        if (!hasPermission(actorPerms, Permissions.MANAGE_ROLES)) break;
        const targetRank = getHighestRoleRank(state, p.targetPubkey);
        const isOwner = ev.pubkey === state.ownerPubkey;
        if (!isOwner && p.targetPubkey !== ev.pubkey && targetRank >= actorRank) {
          break;
        }
        // Validate every assigned role is below actor's rank
        const validRoleIds = p.roleIds.filter((rId) => {
          const r = state.roles[rId];
          if (!r || rId === "everyone") return false;
          return isOwner || r.rank < actorRank;
        });
        const existing = state.members[p.targetPubkey] ?? {
          pubkey: p.targetPubkey,
          roleIds: [],
          joinedAt: ev.createdAt,
        };
        existing.roleIds = Array.from(new Set(validRoleIds));
        state.members[p.targetPubkey] = existing;
        state.auditLog.push({
          eventId: ev.id,
          actorPubkey: ev.pubkey,
          action: p.action,
          createdAt: ev.createdAt,
          summary: `Assigned roles [${validRoleIds.join(", ") || "none"}] to ${p.targetPubkey.slice(0, 8)}`,
        });
        break;
      }

      case "member.kick": {
        if (p.targetPubkey === state.ownerPubkey) break;
        if (!hasPermission(actorPerms, Permissions.KICK_MEMBERS)) break;
        const targetRank = getHighestRoleRank(state, p.targetPubkey);
        if (ev.pubkey !== state.ownerPubkey && targetRank >= actorRank) break;
        const existing = state.members[p.targetPubkey];
        if (existing) {
          existing.kickedAt = ev.createdAt;
          existing.roleIds = [];
        }
        state.auditLog.push({
          eventId: ev.id,
          actorPubkey: ev.pubkey,
          action: p.action,
          createdAt: ev.createdAt,
          summary: `Kicked ${p.targetPubkey.slice(0, 8)}${p.reason ? ` (${p.reason})` : ""}`,
        });
        break;
      }

      case "member.ban": {
        if (p.targetPubkey === state.ownerPubkey) break;
        if (!hasPermission(actorPerms, Permissions.BAN_MEMBERS)) break;
        const targetRank = getHighestRoleRank(state, p.targetPubkey);
        if (ev.pubkey !== state.ownerPubkey && targetRank >= actorRank) break;
        state.bannedPubkeys.add(p.targetPubkey);
        const existing = state.members[p.targetPubkey];
        if (existing) {
          existing.banned = true;
          existing.roleIds = [];
        }
        state.auditLog.push({
          eventId: ev.id,
          actorPubkey: ev.pubkey,
          action: p.action,
          createdAt: ev.createdAt,
          summary: `Banned ${p.targetPubkey.slice(0, 8)}${p.reason ? ` (${p.reason})` : ""}`,
        });
        break;
      }

      case "member.unban": {
        if (!hasPermission(actorPerms, Permissions.BAN_MEMBERS)) break;
        state.bannedPubkeys.delete(p.targetPubkey);
        const existing = state.members[p.targetPubkey];
        if (existing) existing.banned = false;
        state.auditLog.push({
          eventId: ev.id,
          actorPubkey: ev.pubkey,
          action: p.action,
          createdAt: ev.createdAt,
          summary: `Unbanned ${p.targetPubkey.slice(0, 8)}`,
        });
        break;
      }

      case "message.moderate_delete": {
        if (!hasPermission(actorPerms, Permissions.MANAGE_MESSAGES)) break;
        state.moderatedMessageIds.add(p.messageId);
        state.auditLog.push({
          eventId: ev.id,
          actorPubkey: ev.pubkey,
          action: p.action,
          createdAt: ev.createdAt,
          summary: `Deleted message ${p.messageId.slice(0, 12)}`,
        });
        break;
      }

      case "stage.set_speaker": {
        const channelPerms = resolveMemberPermissions(state, ev.pubkey, p.channelId);
        if (!hasPermission(channelPerms, Permissions.STAGE_MODERATOR)) break;
        if (!state.stageSpeakers[p.channelId]) {
          state.stageSpeakers[p.channelId] = {};
        }
        state.stageSpeakers[p.channelId]![p.targetPubkey] = p.canSpeak;
        state.auditLog.push({
          eventId: ev.id,
          actorPubkey: ev.pubkey,
          action: p.action,
          createdAt: ev.createdAt,
          summary: `${p.canSpeak ? "Promoted" : "Moved to audience"} ${p.targetPubkey.slice(0, 8)} in #${p.channelId}`,
        });
        break;
      }
    }
  }

  return state;
}

export interface ChannelMessageCheckInput {
  entityId: string;
  authorPubkey: string;
  createdAt: number;
  hasAttachments?: boolean;
  isThreadReply?: boolean;
}

/**
 * Deterministic omission validator for messages in a Space channel.
 * Every honest client runs this to omit unauthorized posts, unauthorized image uploads,
 * banned authors, moderated messages, and slow-mode violations!
 */
export function validateChannelMessage(
  state: SpaceState,
  channelId: string,
  msg: ChannelMessageCheckInput,
  prevAuthorAcceptedCreatedAt?: number,
): { ok: boolean; reason?: string } {
  if (state.moderatedMessageIds.has(msg.entityId)) {
    return { ok: false, reason: "Message removed by moderator" };
  }
  if (state.bannedPubkeys.has(msg.authorPubkey)) {
    return { ok: false, reason: "Author is banned from this server" };
  }

  const channel = state.channels[channelId];
  if (!channel) {
    return { ok: false, reason: "Channel does not exist" };
  }

  const perms = resolveMemberPermissions(state, msg.authorPubkey, channelId);
  if (!hasPermission(perms, Permissions.VIEW_CHANNEL)) {
    return { ok: false, reason: "Missing VIEW_CHANNEL permission" };
  }
  if (!hasPermission(perms, Permissions.SEND_MESSAGES)) {
    return { ok: false, reason: "Missing SEND_MESSAGES permission" };
  }
  if (msg.hasAttachments && !hasPermission(perms, Permissions.ATTACH_FILES)) {
    return { ok: false, reason: "Missing ATTACH_FILES permission" };
  }
  if (msg.isThreadReply && !hasPermission(perms, Permissions.CREATE_THREADS)) {
    return { ok: false, reason: "Missing CREATE_THREADS permission" };
  }

  if (
    channel.slowModeSeconds > 0 &&
    prevAuthorAcceptedCreatedAt !== undefined &&
    !hasPermission(perms, Permissions.MANAGE_MESSAGES)
  ) {
    const minDeltaMs = channel.slowModeSeconds * 1000;
    if (msg.createdAt - prevAuthorAcceptedCreatedAt < minDeltaMs) {
      return {
        ok: false,
        reason: `Slow mode active (${channel.slowModeSeconds}s between messages)`,
      };
    }
  }

  return { ok: true };
}

/**
 * Checks whether `viewerPubkey` is allowed to read a message from `messageCreatedAt`
 * inside `channelId` (enforcing `READ_MESSAGE_HISTORY` so non-permitted members only
 * see messages sent after they joined the server).
 */
export function canReadMessageAtTimestamp(
  state: SpaceState,
  viewerPubkey: string,
  channelId: string,
  messageCreatedAt: number,
): boolean {
  const perms = resolveMemberPermissions(state, viewerPubkey, channelId);
  if (!hasPermission(perms, Permissions.VIEW_CHANNEL)) return false;
  if (hasPermission(perms, Permissions.READ_MESSAGE_HISTORY)) return true;

  const member = state.members[viewerPubkey];
  if (!member) return false;
  return messageCreatedAt >= member.joinedAt;
}

/**
 * Filters a sorted channel message stream through omission validation (slow mode,
 * permissions, bans, moderated tombstones) and viewer history-visibility rules.
 */
export function filterChannelMessages<
  T extends {
    entityId: string;
    pubkey: string;
    createdAt: number;
    attachments?: unknown[];
    replyTo?: string;
  },
>(
  state: SpaceState,
  channelId: string,
  messages: T[],
  viewerPubkey: string,
): T[] {
  const chronological = [...messages].sort((a, b) =>
    a.createdAt !== b.createdAt
      ? a.createdAt - b.createdAt
      : a.entityId < b.entityId
        ? -1
        : 1,
  );

  const lastAcceptedByAuthor = new Map<string, number>();
  const accepted: T[] = [];

  for (const m of chronological) {
    const check = validateChannelMessage(
      state,
      channelId,
      {
        entityId: m.entityId,
        authorPubkey: m.pubkey,
        createdAt: m.createdAt,
        hasAttachments: Boolean(m.attachments && m.attachments.length > 0),
        isThreadReply: Boolean(m.replyTo),
      },
      lastAcceptedByAuthor.get(m.pubkey),
    );
    if (!check.ok) continue;
    lastAcceptedByAuthor.set(m.pubkey, m.createdAt);

    if (canReadMessageAtTimestamp(state, viewerPubkey, channelId, m.createdAt)) {
      accepted.push(m);
    }
  }

  return accepted;
}

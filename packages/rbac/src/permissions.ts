export const Permissions = {
  VIEW_CHANNEL: 1 << 0,
  SEND_MESSAGES: 1 << 1,
  ATTACH_FILES: 1 << 2,
  READ_MESSAGE_HISTORY: 1 << 3,
  CREATE_THREADS: 1 << 4,
  ADD_REACTIONS: 1 << 5,
  CONNECT_VOICE: 1 << 6,
  SPEAK: 1 << 7,
  VIDEO_STREAM: 1 << 8,
  STAGE_MODERATOR: 1 << 9,
  MANAGE_MESSAGES: 1 << 10,
  MANAGE_CHANNELS: 1 << 11,
  MANAGE_ROLES: 1 << 12,
  CREATE_INVITES: 1 << 13,
  KICK_MEMBERS: 1 << 14,
  BAN_MEMBERS: 1 << 15,
  MANAGE_SERVER: 1 << 16,
  ADMINISTRATOR: 1 << 17,
} as const;

export type PermissionFlag = (typeof Permissions)[keyof typeof Permissions];

export const ALL_PERMISSIONS = Object.values(Permissions).reduce(
  (acc, bit) => acc | bit,
  0,
);

export const DEFAULT_EVERYONE_PERMISSIONS =
  Permissions.VIEW_CHANNEL |
  Permissions.SEND_MESSAGES |
  Permissions.ATTACH_FILES |
  Permissions.READ_MESSAGE_HISTORY |
  Permissions.CREATE_THREADS |
  Permissions.ADD_REACTIONS |
  Permissions.CONNECT_VOICE |
  Permissions.SPEAK |
  Permissions.VIDEO_STREAM |
  Permissions.CREATE_INVITES;

export const DEFAULT_MODERATOR_PERMISSIONS =
  DEFAULT_EVERYONE_PERMISSIONS |
  Permissions.STAGE_MODERATOR |
  Permissions.MANAGE_MESSAGES |
  Permissions.KICK_MEMBERS |
  Permissions.BAN_MEMBERS;

export interface PermissionMeta {
  key: keyof typeof Permissions;
  bit: number;
  label: string;
  description: string;
  category: "channel" | "voice" | "moderation";
}

export const PERMISSION_LIST: PermissionMeta[] = [
  {
    key: "VIEW_CHANNEL",
    bit: Permissions.VIEW_CHANNEL,
    label: "View Channel",
    description: "See the channel and read live messages.",
    category: "channel",
  },
  {
    key: "SEND_MESSAGES",
    bit: Permissions.SEND_MESSAGES,
    label: "Send Messages",
    description: "Post messages in text, forum, kanban, or file views.",
    category: "channel",
  },
  {
    key: "ATTACH_FILES",
    bit: Permissions.ATTACH_FILES,
    label: "Attach Images & Files",
    description: "Upload images, videos, and files into the channel.",
    category: "channel",
  },
  {
    key: "READ_MESSAGE_HISTORY",
    bit: Permissions.READ_MESSAGE_HISTORY,
    label: "Read Pre-Join History",
    description: "Read messages sent before the member joined the server.",
    category: "channel",
  },
  {
    key: "CREATE_THREADS",
    bit: Permissions.CREATE_THREADS,
    label: "Reply & Create Threads",
    description: "Reply to messages to spawn or participate in threads.",
    category: "channel",
  },
  {
    key: "ADD_REACTIONS",
    bit: Permissions.ADD_REACTIONS,
    label: "Add Reactions",
    description: "React to messages with emoji.",
    category: "channel",
  },
  {
    key: "CONNECT_VOICE",
    bit: Permissions.CONNECT_VOICE,
    label: "Join Voice / Stage",
    description: "Connect to voice channels and stage broadcasts.",
    category: "voice",
  },
  {
    key: "SPEAK",
    bit: Permissions.SPEAK,
    label: "Speak on Voice / Stage",
    description: "Transmit audio as a speaker (others join as audience if enabled).",
    category: "voice",
  },
  {
    key: "VIDEO_STREAM",
    bit: Permissions.VIDEO_STREAM,
    label: "Webcam & Screen Share",
    description: "Broadcast webcam video or screen share over WebRTC.",
    category: "voice",
  },
  {
    key: "STAGE_MODERATOR",
    bit: Permissions.STAGE_MODERATOR,
    label: "Stage Moderator",
    description: "Promote audience members to speakers or move speakers to audience.",
    category: "voice",
  },
  {
    key: "MANAGE_MESSAGES",
    bit: Permissions.MANAGE_MESSAGES,
    label: "Manage Messages",
    description: "Delete any member's messages and bypass channel slow mode.",
    category: "moderation",
  },
  {
    key: "MANAGE_CHANNELS",
    bit: Permissions.MANAGE_CHANNELS,
    label: "Manage Channels",
    description: "Create, edit, configure slow mode, or delete channels.",
    category: "moderation",
  },
  {
    key: "MANAGE_ROLES",
    bit: Permissions.MANAGE_ROLES,
    label: "Manage Roles",
    description: "Create, edit, and assign roles below your highest rank.",
    category: "moderation",
  },
  {
    key: "CREATE_INVITES",
    bit: Permissions.CREATE_INVITES,
    label: "Create Invites",
    description: "Generate signed invite tokens for this server.",
    category: "moderation",
  },
  {
    key: "KICK_MEMBERS",
    bit: Permissions.KICK_MEMBERS,
    label: "Kick Members",
    description: "Remove lower-ranked members and rotate private epoch keys.",
    category: "moderation",
  },
  {
    key: "BAN_MEMBERS",
    bit: Permissions.BAN_MEMBERS,
    label: "Ban Members",
    description: "Permanently omit messages from lower-ranked members.",
    category: "moderation",
  },
  {
    key: "MANAGE_SERVER",
    bit: Permissions.MANAGE_SERVER,
    label: "Manage Server",
    description: "Edit server name, description, and public/private visibility.",
    category: "moderation",
  },
  {
    key: "ADMINISTRATOR",
    bit: Permissions.ADMINISTRATOR,
    label: "Administrator",
    description: "Grants all permissions and bypasses channel deny overrides.",
    category: "moderation",
  },
];

export function hasPermission(mask: number, perm: number): boolean {
  if ((mask & Permissions.ADMINISTRATOR) !== 0) return true;
  return (mask & perm) === perm;
}

export function togglePermission(mask: number, perm: number): number {
  return (mask & perm) === perm ? mask & ~perm : mask | perm;
}

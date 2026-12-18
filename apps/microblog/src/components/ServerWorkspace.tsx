"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  Bell,
  BellOff,
  Check,
  ChevronLeft,
  ChevronRight,
  Columns3,
  Copy,
  Folder,
  HardDrive,
  Hash,
  ImagePlus,
  KeyRound,
  LayoutList,
  Lock,
  MessageSquare,
  Paperclip,
  Plus,
  Radio,
  Search,
  Send,
  Settings,
  Shield,
  ShieldAlert,
  Tag,
  Terminal,
  Trash2,
  UserMinus,
  Volume2,
  X,
} from "lucide-react";
import {
  type BlobManifest,
  type ChannelConfig,
  type ChannelKind,
  type ChannelViewMode,
  createEvent,
  createInviteToken,
  DEFAULT_EVERYONE_PERMISSIONS,
  DEFAULT_KANBAN_COLUMNS,
  deriveInboxTopic,
  EpochKeyRing,
  filterChannelMessages,
  type GovernanceAction,
  type GovernanceEventInput,
  hasPermission,
  makeEntityId,
  type MaterializedDoc,
  openSignedEvent,
  PERMISSION_LIST,
  Permissions,
  randomLocalId,
  reduceSpaceGovernance,
  resolveMemberPermissions,
  type RoleConfig,
  sealForRecipient,
  sealSignedEvent,
  type SpaceState,
  type TaiiEvent,
  type TaiiNetClient,
  togglePermission,
} from "taiinet";
import { AvatarBadge, PostAttachmentItem } from "@/components/BlobMedia";
import { StageRoomPanel } from "@/components/StageRoomPanel";
import { ThreadTree } from "@/components/ThreadTree";
import { extractPastedFiles } from "@/lib/media";
import {
  type ChannelCardStatePayload,
  type ChannelMessagePayload,
  type EnvelopePayload,
  extractHashtags,
  formatBytes,
  formatRelativeTime,
  type MicroblogSchema,
  type ProfilePayload,
  shortKey,
  type SpaceGovernancePayload,
} from "@/lib/schema";
import { buildThreadIndex, type CoreMessageItem } from "@/lib/threads";
import { useAutoScroll } from "@/lib/useAutoScroll";
import type {
  InboxNoticePayload,
  LocalPrivateSpaceRecord,
  ThreadVisibilityMode,
  UserVaultState,
} from "@/lib/vault";

interface ServerWorkspaceProps {
  client: TaiiNetClient<MicroblogSchema>;
  spaceId: string;
  pubkey: string;
  displayName: string;
  vault: UserVaultState;
  onUpdateVault: (updater: (prev: UserVaultState) => UserVaultState) => void;
  profileMap: Map<string, MaterializedDoc<ProfilePayload>>;
  verifiedHandleByPubkey: Map<string, string>;
}

interface UnifiedChannelMessage extends CoreMessageItem {
  spaceId: string;
  channelId: string;
  author: string;
  kanbanColumn?: string;
  folderPath?: string;
}

function normalizeTag(raw: string): string {
  return raw
    .trim()
    .replace(/^#+/, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
}

export function ServerWorkspace({
  client,
  spaceId,
  pubkey,
  displayName,
  vault,
  onUpdateVault,
  profileMap,
  verifiedHandleByPubkey,
}: ServerWorkspaceProps) {
  const privateRecord: LocalPrivateSpaceRecord | undefined =
    vault.privateSpaces[spaceId];
  const isPrivate = Boolean(privateRecord);

  const [govDocs, setGovDocs] = useState<
    MaterializedDoc<SpaceGovernancePayload>[]
  >([]);
  const [msgDocs, setMsgDocs] = useState<
    MaterializedDoc<ChannelMessagePayload>[]
  >([]);
  const [cardStateDocs, setCardStateDocs] = useState<
    MaterializedDoc<ChannelCardStatePayload>[]
  >([]);
  const [rawEnvelopes, setRawEnvelopes] = useState<
    MaterializedDoc<EnvelopePayload>[]
  >([]);

  const [selectedChannelId, setSelectedChannelId] = useState<string>("general");
  const [viewModeOverride, setViewModeOverride] = useState<
    Record<string, ChannelViewMode>
  >({});
  const [openThreadId, setOpenThreadId] = useState<string | null>(null);
  const [threadNestedReplyId, setThreadNestedReplyId] = useState<string | null>(
    null,
  );
  const [showSettings, setShowSettings] = useState(false);
  const [settingsTab, setSettingsTab] = useState<
    "roles" | "channels" | "members" | "invites" | "audit" | "persist"
  >("roles");

  // Create channel modal
  const [showCreateChannel, setShowCreateChannel] = useState(false);
  const [newChName, setNewChName] = useState("");
  const [newChKind, setNewChKind] = useState<ChannelKind>("text");
  const [newChView, setNewChView] = useState<ChannelViewMode>("chat");
  const [newChSlow, setNewChSlow] = useState(0);
  const [newChAudience, setNewChAudience] = useState(true);

  // Composer state
  const [composerTitle, setComposerTitle] = useState("");
  const [composerText, setComposerText] = useState("");
  const [composerColumn, setComposerColumn] = useState("Backlog");
  const [composerFolder, setComposerFolder] = useState("/");
  const [pendingAttachments, setPendingAttachments] = useState<BlobManifest[]>(
    [],
  );
  const [composerError, setComposerError] = useState<string | null>(null);
  const [replyingTo, setReplyingTo] = useState<UnifiedChannelMessage | null>(
    null,
  );
  const [threadReplyText, setThreadReplyText] = useState("");
  const [threadAttachments, setThreadAttachments] = useState<BlobManifest[]>(
    [],
  );
  const [selectedFolderFilter, setSelectedFolderFilter] =
    useState<string>("ALL");
  const fileRef = useRef<HTMLInputElement | null>(null);
  const threadFileRef = useRef<HTMLInputElement | null>(null);

  // Flexible Tagging & Kanban customization state
  const [selectedFilterTags, setSelectedFilterTags] = useState<string[]>([]);
  const [boardSearch, setBoardSearch] = useState("");
  const [kanbanSort, setKanbanSort] = useState<
    "newest" | "oldest" | "replies" | "status"
  >("newest");
  const [collapsedCols, setCollapsedCols] = useState<Record<string, boolean>>(
    {},
  );
  const [showAllColumn, setShowAllColumn] = useState(true);
  const [localCustomCols, setLocalCustomCols] = useState<
    Record<string, string[]>
  >({});
  const [newColName, setNewColName] = useState("");
  const [showAddCol, setShowAddCol] = useState(false);
  const [taggingCardId, setTaggingCardId] = useState<string | null>(null);
  const [tagInputDraft, setTagInputDraft] = useState("");
  const [draggedCardId, setDraggedCardId] = useState<string | null>(null);

  // Typing indicators
  const [typingPeers, setTypingPeers] = useState<Record<string, number>>({});

  // Settings local drafts
  const [newRoleName, setNewRoleName] = useState("");
  const [newRoleRank, setNewRoleRank] = useState(10);
  const [inviteIncludeHistory, setInviteIncludeHistory] = useState(true);
  const [generatedInvite, setGeneratedInvite] = useState<string | null>(null);
  const [copiedText, setCopiedText] = useState<string | null>(null);

  const keyring = useMemo(
    () => (privateRecord ? EpochKeyRing.fromJSON(privateRecord.keyring) : null),
    [privateRecord],
  );

  // Subscribe to Public Server collections OR Private Server opaque envelopes
  useEffect(() => {
    if (isPrivate && keyring) {
      return client
        .collection("envelopes")
        .watch(
          { topic: keyring.topicId },
          { sort: { createdAt: 1 } },
          setRawEnvelopes,
        );
    }

    const u1 = client
      .collection("space_governance")
      .watch({ spaceId }, { sort: { createdAt: 1 } }, setGovDocs);
    const u2 = client
      .collection("channel_messages")
      .watch(
        { spaceId },
        { sort: { createdAt: 1 }, includeDeleted: true },
        setMsgDocs,
      );
    const u3 = client
      .collection("channel_card_state")
      .watch({ spaceId }, { sort: { updatedAt: 1 } }, setCardStateDocs);

    return () => {
      u1();
      u2();
      u3();
    };
  }, [client, spaceId, isPrivate, keyring?.topicId]);

  // Ephemeral typing subscription for active channel
  useEffect(() => {
    const topic = `eph:space:${spaceId}:${selectedChannelId}`;
    client.getMesh().subscribe([topic]);
    const unsub = client.onEphemeral(topic, (msg) => {
      if (msg.pubkey === pubkey) return;
      const p = msg.payload as { typing?: boolean } | null;
      if (p?.typing) {
        setTypingPeers((prev) => ({ ...prev, [msg.pubkey]: Date.now() }));
      }
    });
    return () => {
      unsub();
      client.getMesh().unsubscribe([topic]);
    };
  }, [client, spaceId, selectedChannelId, pubkey]);

  useEffect(() => {
    const id = setInterval(() => {
      const now = Date.now();
      setTypingPeers((prev) => {
        const next: Record<string, number> = {};
        let changed = false;
        for (const [k, ts] of Object.entries(prev)) {
          if (now - ts < 4000) next[k] = ts;
          else changed = true;
        }
        return changed ? next : prev;
      });
    }, 1500);
    return () => clearInterval(id);
  }, []);

  // Decrypt Private Server events OR read Public Server collections
  const { govInputs, allMessages, rawCardOverrides, undecryptableEnvelopes } =
    useMemo(() => {
      if (!isPrivate) {
        const gInputs: GovernanceEventInput[] = govDocs.map((d) => ({
          id: d.entityId,
          pubkey: d.pubkey,
          createdAt: d.createdAt,
          payload: d.data,
        }));
        const msgs: UnifiedChannelMessage[] = msgDocs.map((d) => ({
          entityId: d.entityId,
          pubkey: d.pubkey,
          createdAt: d.createdAt,
          spaceId: d.spaceId,
          channelId: d.channelId,
          // Always trust cryptographically verified Ed25519 event.pubkey, never unverified payload.author
          author: d.pubkey,
          text: d.text,
          tags: d.tags ?? [],
          title: d.title,
          replyTo: d.replyTo,
          threadId: d.threadId,
          kanbanColumn: d.kanbanColumn,
          folderPath: d.folderPath,
          attachments: d.attachments,
          ...(d.deleted ? { deleted: true, deletedReason: "Message deleted" } : {}),
        }));
        const cardMap = new Map<
          string,
          ChannelCardStatePayload & { updatedByPubkey: string; updatedAt: number }
        >();
        for (const c of cardStateDocs) {
          cardMap.set(c.messageId, {
            ...c,
            updatedByPubkey: c.pubkey,
            updatedAt: c.updatedAt,
          });
        }
        return {
          govInputs: gInputs,
          allMessages: msgs,
          rawCardOverrides: cardMap,
          undecryptableEnvelopes: 0,
        };
      }

      const gInputs: GovernanceEventInput[] = [];
      const msgs: UnifiedChannelMessage[] = [];
      const cardMap = new Map<
        string,
        ChannelCardStatePayload & { updatedByPubkey: string; updatedAt: number }
      >();
      let skipped = 0;

      if (keyring) {
        for (const doc of rawEnvelopes) {
          if (doc.kind !== "envelope" || !doc.envelope) continue;
          try {
            const inner: TaiiEvent = openSignedEvent(doc.envelope, (ep) =>
              keyring.getKey(ep),
            );
            if (inner.collection === "space_governance") {
              const p = inner.payload as SpaceGovernancePayload;
              gInputs.push({
                id: inner.id,
                pubkey: inner.pubkey,
                createdAt: inner.createdAt,
                payload: p.data,
              });
            } else if (inner.collection === "channel_messages") {
              const p = inner.payload as ChannelMessagePayload;
              const eid = inner.entityId ?? inner.id;
              if (inner.kind === "delete") {
                const target = msgs.find((m) => m.entityId === eid);
                if (target && target.pubkey === inner.pubkey) {
                  target.deleted = true;
                  target.deletedReason = "Message deleted";
                }
              } else {
                msgs.push({
                  entityId: eid,
                  pubkey: inner.pubkey,
                  createdAt: inner.createdAt,
                  spaceId: p.spaceId,
                  channelId: p.channelId,
                  // Always bind display author to verified inner Ed25519 signer!
                  author: inner.pubkey,
                  text: p.text,
                  tags: p.tags ?? [],
                  title: p.title,
                  replyTo: p.replyTo,
                  threadId: p.threadId,
                  kanbanColumn: p.kanbanColumn,
                  folderPath: p.folderPath,
                  attachments: p.attachments,
                });
              }
            } else if (inner.collection === "channel_card_state") {
              const p = inner.payload as ChannelCardStatePayload;
              const prev = cardMap.get(p.messageId);
              if (!prev || inner.createdAt >= prev.updatedAt) {
                cardMap.set(p.messageId, {
                  ...p,
                  updatedByPubkey: inner.pubkey,
                  updatedAt: inner.createdAt,
                });
              }
            }
          } catch {
            skipped++;
          }
        }
      }

      return {
        govInputs: gInputs,
        allMessages: msgs,
        rawCardOverrides: cardMap,
        undecryptableEnvelopes: skipped,
      };
    }, [isPrivate, govDocs, msgDocs, cardStateDocs, rawEnvelopes, keyring]);

  const spaceState: SpaceState | null = useMemo(
    () => reduceSpaceGovernance(govInputs),
    [govInputs],
  );

  // Enforce RBAC on channel_card_state (Kanban columns/tags/pins):
  // Only accept card updates from non-banned users who either authored the message
  // OR hold SEND_MESSAGES / MANAGE_MESSAGES in that channel!
  const cardOverrides = useMemo(() => {
    const out = new Map<string, ChannelCardStatePayload>();
    if (!spaceState) return out;
    const msgAuthorById = new Map<string, string>();
    for (const m of allMessages) {
      msgAuthorById.set(m.entityId, m.pubkey);
    }
    for (const [msgId, state] of rawCardOverrides.entries()) {
      const actor = state.updatedByPubkey;
      if (spaceState.bannedPubkeys.has(actor)) continue;
      const perms = resolveMemberPermissions(spaceState, actor, state.channelId);
      const isMsgAuthor = msgAuthorById.get(msgId) === actor;
      if (
        isMsgAuthor ||
        hasPermission(perms, Permissions.MANAGE_MESSAGES) ||
        hasPermission(perms, Permissions.SEND_MESSAGES)
      ) {
        out.set(msgId, state);
      }
    }
    return out;
  }, [rawCardOverrides, spaceState, allMessages]);

  const emitGovernance = async (action: GovernanceAction) => {
    const payload: SpaceGovernancePayload = {
      spaceId,
      action: action.action,
      data: action,
    };

    if (isPrivate && keyring) {
      const inner = createEvent(client.getIdentity(), {
        collection: "space_governance",
        kind: "event",
        entityId: makeEntityId(pubkey, `gov-${randomLocalId(6)}`),
        indexes: [keyring.topicId],
        payload,
      });
      const env = sealSignedEvent(
        inner,
        keyring.getCurrentKey(),
        keyring.topicId,
        keyring.getCurrentEpoch(),
      );
      await client.collection("envelopes").put(
        {
          topic: keyring.topicId,
          kind: "envelope",
          envelope: env,
        },
        { anonymousOuter: true },
      );
    } else {
      await client.collection("space_governance").put(payload);
    }
  };

  const autoJoinAttemptedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!spaceState) return;
    if (autoJoinAttemptedRef.current === spaceId) return;
    if (
      !spaceState.members[pubkey] &&
      !spaceState.bannedPubkeys.has(pubkey) &&
      spaceState.ownerPubkey !== pubkey
    ) {
      autoJoinAttemptedRef.current = spaceId;
      void emitGovernance({ action: "member.join", spaceId });
    }
  }, [spaceState, spaceId, pubkey]);

  const channels = useMemo(() => {
    if (!spaceState) return [];
    return Object.values(spaceState.channels).filter((ch) => {
      const perms = resolveMemberPermissions(spaceState, pubkey, ch.id);
      return hasPermission(perms, Permissions.VIEW_CHANNEL);
    });
  }, [spaceState, pubkey]);

  const activeChannel: ChannelConfig | null = useMemo(() => {
    if (channels.length === 0) return null;
    return channels.find((c) => c.id === selectedChannelId) ?? channels[0]!;
  }, [channels, selectedChannelId]);

  const myServerPerms = useMemo(
    () => (spaceState ? resolveMemberPermissions(spaceState, pubkey) : 0),
    [spaceState, pubkey],
  );

  const myChannelPerms = useMemo(
    () =>
      spaceState && activeChannel
        ? resolveMemberPermissions(spaceState, pubkey, activeChannel.id)
        : 0,
    [spaceState, activeChannel, pubkey],
  );

  const activeViewMode: ChannelViewMode = activeChannel
    ? (viewModeOverride[activeChannel.id] ?? activeChannel.defaultView)
    : "chat";

  const kanbanCols = useMemo(() => {
    if (!activeChannel) return DEFAULT_KANBAN_COLUMNS;
    return (
      localCustomCols[activeChannel.id] ??
      (activeChannel.kanbanColumns && activeChannel.kanbanColumns.length > 0
        ? activeChannel.kanbanColumns
        : DEFAULT_KANBAN_COLUMNS)
    );
  }, [activeChannel, localCustomCols]);

  // Channel messages filtered through causal RBAC omission + unified ThreadIndex with tombstones!
  const { channelMessages, channelThreadIndex } = useMemo(() => {
    if (!spaceState || !activeChannel) {
      return {
        channelMessages: [] as UnifiedChannelMessage[],
        channelThreadIndex: buildThreadIndex<UnifiedChannelMessage>([]),
      };
    }
    const forCh = allMessages.filter((m) => m.channelId === activeChannel.id);
    const liveCandidates = forCh.filter(
      (m) => !m.deleted && !spaceState.moderatedMessageIds.has(m.entityId),
    );
    const acceptedLive = filterChannelMessages(
      spaceState,
      activeChannel.id,
      liveCandidates,
      pubkey,
    );
    const acceptedLiveIds = new Set(acceptedLive.map((m) => m.entityId));

    // Preserve tombstones for author-deleted or moderator-deleted messages so any
    // existing replies below them keep their exact causal parent context!
    const withTombstones: UnifiedChannelMessage[] = [];
    for (const m of forCh) {
      if (acceptedLiveIds.has(m.entityId)) {
        withTombstones.push(m);
      } else if (m.deleted || spaceState.moderatedMessageIds.has(m.entityId)) {
        withTombstones.push({
          ...m,
          deleted: true,
          deletedReason: spaceState.moderatedMessageIds.has(m.entityId)
            ? "Message removed by moderator"
            : "Message deleted",
        });
      }
    }

    const idx = buildThreadIndex(withTombstones);
    const visible = withTombstones.filter(
      (m) => !m.deleted || idx.hasLiveDescendants(m.entityId),
    );
    return { channelMessages: visible, channelThreadIndex: idx };
  }, [spaceState, activeChannel, allMessages, pubkey]);

  const getEffectiveColumn = (m: UnifiedChannelMessage): string => {
    const ov = cardOverrides.get(m.entityId);
    const col = ov?.kanbanColumn ?? m.kanbanColumn;
    if (col && kanbanCols.includes(col)) return col;
    return kanbanCols[0] ?? DEFAULT_KANBAN_COLUMNS[0]!;
  };

  const getEffectiveFolder = (m: UnifiedChannelMessage): string => {
    const ov = cardOverrides.get(m.entityId);
    return ov?.folderPath ?? m.folderPath ?? "/";
  };

  const getEffectiveTags = (m: UnifiedChannelMessage): string[] => {
    const ov = cardOverrides.get(m.entityId);
    // If an explicit override tags array exists, treat it as the authoritative merged list;
    // otherwise start from the hashtags parsed from message text.
    if (ov && Array.isArray(ov.tags)) {
      return Array.from(new Set(ov.tags.map(normalizeTag).filter(Boolean)));
    }
    return Array.from(new Set((m.tags ?? []).map(normalizeTag).filter(Boolean)));
  };

  // Thread grouping
  const { rootMessages, repliesByThread, autoJoinedThreads } = useMemo(() => {
    const roots: UnifiedChannelMessage[] = [];
    const byThread = new Map<string, UnifiedChannelMessage[]>();
    const autoJoined = new Set<string>();

    for (const m of channelMessages) {
      if (m.threadId) {
        const list = byThread.get(m.threadId) ?? [];
        list.push(m);
        byThread.set(m.threadId, list);
        if (m.pubkey === pubkey) {
          autoJoined.add(m.threadId);
        }
      } else {
        roots.push(m);
        if (m.pubkey === pubkey) {
          autoJoined.add(m.entityId);
        }
      }
    }
    return {
      rootMessages: roots,
      repliesByThread: byThread,
      autoJoinedThreads: autoJoined,
    };
  }, [channelMessages, pubkey]);

  // All tags discovered across top-level messages + card overrides in this channel
  const channelTagCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const m of rootMessages) {
      for (const t of getEffectiveTags(m)) {
        counts.set(t, (counts.get(t) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  }, [rootMessages, cardOverrides]);

  const toggleFilterTag = (tag: string) => {
    setSelectedFilterTags((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag],
    );
  };

  const matchesActiveTagAndSearch = (m: UnifiedChannelMessage): boolean => {
    if (selectedFilterTags.length > 0) {
      const cardTags = getEffectiveTags(m);
      for (const reqTag of selectedFilterTags) {
        if (!cardTags.includes(reqTag)) return false;
      }
    }
    const q = boardSearch.trim().toLowerCase();
    if (q) {
      const cardTags = getEffectiveTags(m);
      const hay = `${m.title ?? ""} ${m.text} ${cardTags.join(" ")}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  };

  const filteredRootMessages = useMemo(() => {
    const list = rootMessages.filter(matchesActiveTagAndSearch);
    return [...list].sort((a, b) => {
      if (kanbanSort === "oldest") return a.createdAt - b.createdAt;
      if (kanbanSort === "replies") {
        return (
          (repliesByThread.get(b.entityId)?.length ?? 0) -
          (repliesByThread.get(a.entityId)?.length ?? 0)
        );
      }
      if (kanbanSort === "status") {
        const ai = kanbanCols.indexOf(getEffectiveColumn(a));
        const bi = kanbanCols.indexOf(getEffectiveColumn(b));
        if (ai !== bi) return ai - bi;
      }
      return b.createdAt - a.createdAt;
    });
  }, [
    rootMessages,
    selectedFilterTags,
    boardSearch,
    kanbanSort,
    cardOverrides,
    repliesByThread,
    kanbanCols,
  ]);

  const isThreadJoined = (threadId: string): boolean => {
    const key = `${spaceId}:${threadId}`;
    if (vault.threadMembership[key] !== undefined) {
      return vault.threadMembership[key]!;
    }
    return autoJoinedThreads.has(threadId);
  };

  const toggleThreadJoined = (threadId: string) => {
    const key = `${spaceId}:${threadId}`;
    const next = !isThreadJoined(threadId);
    onUpdateVault((prev) => ({
      ...prev,
      threadMembership: { ...prev.threadMembership, [key]: next },
    }));
  };

  const channelVisibilityKey = activeChannel
    ? `${spaceId}:${activeChannel.id}`
    : "";
  const threadVisibility: ThreadVisibilityMode =
    vault.channelThreadVisibility[channelVisibilityKey] ?? "all";

  const setThreadVisibility = (mode: ThreadVisibilityMode) => {
    if (!channelVisibilityKey) return;
    onUpdateVault((prev) => ({
      ...prev,
      channelThreadVisibility: {
        ...prev.channelThreadVisibility,
        [channelVisibilityKey]: mode,
      },
    }));
  };

  const visibleChatStream = useMemo(() => {
    return channelMessages.filter((m) => {
      if (m.threadId) {
        if (threadVisibility === "hidden") return false;
        if (threadVisibility === "joined" && !isThreadJoined(m.threadId)) {
          return false;
        }
      }
      if (selectedFilterTags.length > 0 || boardSearch.trim()) {
        const root = m.threadId
          ? channelMessages.find((r) => r.entityId === m.threadId) ?? m
          : m;
        return matchesActiveTagAndSearch(root);
      }
      return true;
    });
  }, [
    channelMessages,
    threadVisibility,
    vault.threadMembership,
    autoJoinedThreads,
    selectedFilterTags,
    boardSearch,
    cardOverrides,
  ]);

  const openThreadRoot = openThreadId
    ? (channelMessages.find((m) => m.entityId === openThreadId) ?? null)
    : null;
  const openThreadReplies = openThreadId
    ? (repliesByThread.get(openThreadId) ?? [])
    : [];

  // Smart Discord-style Auto-Scroll hooks (must stay above early return!)
  const chatScroll = useAutoScroll(
    `${spaceId}:${activeChannel?.id ?? ""}:${activeViewMode}`,
    visibleChatStream.length,
  );
  const threadScroll = useAutoScroll(
    `${spaceId}:${openThreadId ?? ""}`,
    openThreadReplies.length,
  );

  // Filesystem view files aggregation (must stay above early return!)
  const channelFiles = useMemo(() => {
    const out: {
      folder: string;
      manifest: BlobManifest;
      message: UnifiedChannelMessage;
    }[] = [];
    for (const m of channelMessages) {
      if (!matchesActiveTagAndSearch(m)) continue;
      const folder = getEffectiveFolder(m);
      for (const att of m.attachments ?? []) {
        out.push({ folder, manifest: att, message: m });
      }
    }
    return out;
  }, [channelMessages, cardOverrides, selectedFilterTags, boardSearch]);

  const folderList = useMemo(() => {
    const set = new Set<string>(["/"]);
    for (const f of channelFiles) set.add(f.folder);
    return Array.from(set).sort();
  }, [channelFiles]);

  const slowModeRemainingSec = useMemo(() => {
    if (!activeChannel || activeChannel.slowModeSeconds <= 0) return 0;
    if (hasPermission(myChannelPerms, Permissions.MANAGE_MESSAGES)) return 0;
    const myMsgs = channelMessages.filter((m) => m.pubkey === pubkey);
    const last = myMsgs[myMsgs.length - 1];
    if (!last) return 0;
    const elapsed = (Date.now() - last.createdAt) / 1000;
    return Math.max(0, Math.ceil(activeChannel.slowModeSeconds - elapsed));
  }, [activeChannel, myChannelPerms, channelMessages, pubkey]);

  const uploadFilesToList = async (
    files: File[],
    setter: React.Dispatch<React.SetStateAction<BlobManifest[]>>,
  ) => {
    if (files.length === 0) return;
    if (!hasPermission(myChannelPerms, Permissions.ATTACH_FILES)) {
      setComposerError(
        "You do not have ATTACH_FILES permission in this channel.",
      );
      return;
    }
    setComposerError(null);
    const list: BlobManifest[] = [];
    for (const file of files.slice(0, 4)) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const manifest = await client.putBlob(bytes, {
        name: file.name,
        mimeType: file.type || "application/octet-stream",
      });
      list.push(manifest);
    }
    setter((prev) => [...prev, ...list].slice(0, 4));
  };

  const handleAttachFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    await uploadFilesToList(Array.from(fileList), setPendingAttachments);
    if (fileRef.current) fileRef.current.value = "";
  };

  const handleComposerPaste = (e: React.ClipboardEvent) => {
    const pasted = extractPastedFiles(e.clipboardData);
    if (pasted.length > 0) {
      e.preventDefault();
      void uploadFilesToList(pasted, setPendingAttachments);
    }
  };

  const handleThreadPaste = (e: React.ClipboardEvent) => {
    const pasted = extractPastedFiles(e.clipboardData);
    if (pasted.length > 0) {
      e.preventDefault();
      void uploadFilesToList(pasted, setThreadAttachments);
    }
  };

  const publishChannelMessage = async (opts: {
    text: string;
    title?: string;
    replyTo?: UnifiedChannelMessage | null;
    explicitThreadId?: string;
    kanbanColumn?: string;
    folderPath?: string;
    attachments?: BlobManifest[];
    extraTags?: string[];
  }) => {
    if (!activeChannel || !spaceState) return;
    if (!hasPermission(myChannelPerms, Permissions.SEND_MESSAGES)) {
      setComposerError("You do not have SEND_MESSAGES permission.");
      return;
    }
    if (
      opts.attachments &&
      opts.attachments.length > 0 &&
      !hasPermission(myChannelPerms, Permissions.ATTACH_FILES)
    ) {
      setComposerError("You do not have ATTACH_FILES permission.");
      return;
    }
    if (slowModeRemainingSec > 0) {
      setComposerError(
        `Slow mode active: wait ${slowModeRemainingSec}s before sending another message.`,
      );
      return;
    }

    const threadId =
      opts.explicitThreadId ??
      (opts.replyTo
        ? (opts.replyTo.threadId ?? opts.replyTo.entityId)
        : undefined);

    const tags = Array.from(
      new Set([
        ...extractHashtags(opts.text),
        ...(opts.extraTags ?? []).map(normalizeTag).filter(Boolean),
      ]),
    );

    const payload: ChannelMessagePayload = {
      spaceId,
      channelId: activeChannel.id,
      author: pubkey,
      text: opts.text,
      tags,
      ...(opts.title ? { title: opts.title } : {}),
      ...(opts.replyTo ? { replyTo: opts.replyTo.entityId } : {}),
      ...(threadId ? { threadId } : {}),
      ...(opts.kanbanColumn ? { kanbanColumn: opts.kanbanColumn } : {}),
      ...(opts.folderPath ? { folderPath: opts.folderPath } : {}),
      ...(opts.attachments && opts.attachments.length > 0
        ? { attachments: opts.attachments }
        : {}),
    };

    if (isPrivate && keyring) {
      const inner = createEvent(client.getIdentity(), {
        collection: "channel_messages",
        kind: "put",
        entityId: makeEntityId(pubkey, `cmsg-${randomLocalId(6)}`),
        indexes: [keyring.topicId],
        payload,
      });
      const env = sealSignedEvent(
        inner,
        keyring.getCurrentKey(),
        keyring.topicId,
        keyring.getCurrentEpoch(),
      );
      await client.collection("envelopes").put(
        {
          topic: keyring.topicId,
          kind: "envelope",
          envelope: env,
        },
        { anonymousOuter: true },
      );
    } else {
      await client.collection("channel_messages").put(payload);
    }
  };

  const handleComposerSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = composerText.trim();
    if (!text && pendingAttachments.length === 0) return;
    setComposerError(null);

    const effectiveText =
      text || `Uploaded ${pendingAttachments[0]!.name} to ${composerFolder}`;
    const title = composerTitle.trim() || undefined;
    const replyTarget = replyingTo;
    const attachments = pendingAttachments;

    setComposerText("");
    setComposerTitle("");
    setReplyingTo(null);
    setPendingAttachments([]);

    await publishChannelMessage({
      text: effectiveText,
      title,
      replyTo: replyTarget,
      kanbanColumn: activeViewMode === "kanban" ? composerColumn : undefined,
      folderPath:
        activeViewMode === "files" || attachments.length > 0
          ? composerFolder
          : undefined,
      attachments,
      extraTags: selectedFilterTags,
    });
    chatScroll.scrollToBottom("smooth");
  };

  const handleThreadReplySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!openThreadId) return;
    const text = threadReplyText.trim();
    if (!text && threadAttachments.length === 0) return;
    const effectiveText =
      text || `Attached ${threadAttachments[0]!.name}`;
    const attachments = threadAttachments;
    setThreadReplyText("");
    setThreadAttachments([]);
    const rootMsg =
      channelMessages.find((m) => m.entityId === openThreadId) ?? null;
    await publishChannelMessage({
      text: effectiveText,
      replyTo: rootMsg,
      explicitThreadId: openThreadId,
      attachments,
    });
    threadScroll.scrollToBottom("smooth");
  };

  const handleDeleteChannelMessage = async (msg: UnifiedChannelMessage) => {
    if (msg.pubkey === pubkey) {
      if (isPrivate && keyring) {
        const inner = createEvent(client.getIdentity(), {
          collection: "channel_messages",
          kind: "delete",
          entityId: msg.entityId,
          indexes: [keyring.topicId],
          payload: {},
        });
        const env = sealSignedEvent(
          inner,
          keyring.getCurrentKey(),
          keyring.topicId,
          keyring.getCurrentEpoch(),
        );
        await client.collection("envelopes").put(
          { topic: keyring.topicId, kind: "envelope", envelope: env },
          { anonymousOuter: true },
        );
      } else {
        await client.collection("channel_messages").delete(msg.entityId);
      }
      return;
    }
    if (
      spaceState &&
      activeChannel &&
      hasPermission(
        resolveMemberPermissions(spaceState, pubkey, activeChannel.id),
        Permissions.MANAGE_MESSAGES,
      )
    ) {
      await emitGovernance({
        action: "message.moderate_delete",
        spaceId,
        messageId: msg.entityId,
      });
    }
  };

  const emitCardState = async (
    messageId: string,
    patch: Partial<ChannelCardStatePayload>,
  ) => {
    if (!activeChannel) return;
    const existing = cardOverrides.get(messageId);
    const msg = channelMessages.find((m) => m.entityId === messageId);
    const payload: ChannelCardStatePayload = {
      spaceId,
      channelId: activeChannel.id,
      messageId,
      kanbanColumn:
        patch.kanbanColumn ??
        existing?.kanbanColumn ??
        msg?.kanbanColumn ??
        kanbanCols[0],
      folderPath: patch.folderPath ?? existing?.folderPath ?? msg?.folderPath,
      tags: patch.tags ?? (msg ? getEffectiveTags(msg) : existing?.tags ?? []),
    };

    if (isPrivate && keyring) {
      const inner = createEvent(client.getIdentity(), {
        collection: "channel_card_state",
        kind: "put",
        entityId: `${spaceId}:${activeChannel.id}:${messageId}`,
        indexes: [keyring.topicId],
        payload,
      });
      const env = sealSignedEvent(
        inner,
        keyring.getCurrentKey(),
        keyring.topicId,
        keyring.getCurrentEpoch(),
      );
      await client.collection("envelopes").put(
        {
          topic: keyring.topicId,
          kind: "envelope",
          envelope: env,
        },
        { anonymousOuter: true },
      );
    } else {
      await client.collection("channel_card_state").put(payload, {
        entityId: `${spaceId}:${activeChannel.id}:${messageId}`,
      });
    }
  };

  const handleMoveKanbanCard = async (
    messageId: string,
    nextColumn: string,
  ) => {
    await emitCardState(messageId, { kanbanColumn: nextColumn });
  };

  const handleAddTagToCard = async (msg: UnifiedChannelMessage, rawTag: string) => {
    const clean = normalizeTag(rawTag);
    if (!clean) return;
    const current = getEffectiveTags(msg);
    if (current.includes(clean)) return;
    await emitCardState(msg.entityId, { tags: [...current, clean] });
  };

  const handleRemoveTagFromCard = async (
    msg: UnifiedChannelMessage,
    tagToRemove: string,
  ) => {
    const current = getEffectiveTags(msg);
    await emitCardState(msg.entityId, {
      tags: current.filter((t) => t !== tagToRemove),
    });
  };

  const saveKanbanColumns = async (nextCols: string[]) => {
    if (!activeChannel || nextCols.length === 0) return;
    const deduped = Array.from(new Set(nextCols.map((c) => c.trim()).filter(Boolean)));
    if (deduped.length === 0) return;
    setLocalCustomCols((prev) => ({ ...prev, [activeChannel.id]: deduped }));
    if (hasPermission(myServerPerms, Permissions.MANAGE_CHANNELS)) {
      await emitGovernance({
        action: "channel.upsert",
        spaceId,
        channel: {
          ...activeChannel,
          kanbanColumns: deduped,
        },
      });
    }
  };

  const handleAddKanbanColumn = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newColName.trim();
    if (!clean || kanbanCols.includes(clean)) return;
    setNewColName("");
    setShowAddCol(false);
    await saveKanbanColumns([...kanbanCols, clean]);
  };

  const handleDeleteKanbanColumn = async (colName: string) => {
    if (kanbanCols.length <= 1) return;
    await saveKanbanColumns(kanbanCols.filter((c) => c !== colName));
  };

  const handleCreateChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanId = newChName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "");
    if (!cleanId) return;

    await emitGovernance({
      action: "channel.upsert",
      spaceId,
      channel: {
        id: cleanId,
        name: cleanId,
        kind: newChKind,
        defaultView: newChView,
        slowModeSeconds: newChSlow,
        allowAudience: newChAudience,
        kanbanColumns: [...DEFAULT_KANBAN_COLUMNS],
        overrides: {},
      },
    });
    setNewChName("");
    setNewChSlow(0);
    setShowCreateChannel(false);
    setSelectedChannelId(cleanId);
  };

  const sealGovernanceActionWithRing = async (
    ring: EpochKeyRing,
    action: GovernanceAction,
  ) => {
    const payload: SpaceGovernancePayload = {
      spaceId,
      action: action.action,
      data: action,
    };
    const inner = createEvent(client.getIdentity(), {
      collection: "space_governance",
      kind: "event",
      entityId: makeEntityId(pubkey, `gov-${randomLocalId(6)}`),
      indexes: [ring.topicId],
      payload,
    });
    const env = sealSignedEvent(
      inner,
      ring.getCurrentKey(),
      ring.topicId,
      ring.getCurrentEpoch(),
    );
    await client.collection("envelopes").put(
      {
        topic: ring.topicId,
        kind: "envelope",
        envelope: env,
      },
      { anonymousOuter: true },
    );
  };

  const checkpointGovernanceUnderNewEpoch = async (ring: EpochKeyRing) => {
    if (!spaceState) return;
    await sealGovernanceActionWithRing(ring, {
      action: "space.create",
      spaceId,
      name: spaceState.name,
      description: spaceState.description,
      visibility: "private",
      opaqueTopicId: ring.topicId,
      defaultEveryonePermissions: spaceState.roles.everyone?.permissions,
    });
    for (const role of Object.values(spaceState.roles)) {
      if (role.id === "everyone") continue;
      await sealGovernanceActionWithRing(ring, {
        action: "role.upsert",
        spaceId,
        role,
      });
    }
    for (const ch of Object.values(spaceState.channels)) {
      await sealGovernanceActionWithRing(ring, {
        action: "channel.upsert",
        spaceId,
        channel: ch,
      });
    }
  };

  const handleKickMember = async (targetPk: string) => {
    await emitGovernance({
      action: "member.kick",
      spaceId,
      targetPubkey: targetPk,
    });
    if (isPrivate && keyring && privateRecord && spaceState) {
      keyring.rotate();
      await checkpointGovernanceUnderNewEpoch(keyring);
      const updatedRec: LocalPrivateSpaceRecord = {
        ...privateRecord,
        keyring: keyring.toJSON(),
      };
      onUpdateVault((prev) => ({
        ...prev,
        privateSpaces: { ...prev.privateSpaces, [spaceId]: updatedRec },
      }));

      for (const m of Object.values(spaceState.members)) {
        if (
          m.pubkey === pubkey ||
          m.pubkey === targetPk ||
          m.banned ||
          m.kickedAt
        ) {
          continue;
        }
        const inboxTopic = deriveInboxTopic(m.pubkey).replace(
          /^idx:envelopes:topic:/,
          "",
        );
        const notice: InboxNoticePayload = {
          kind: "space_epoch_rotate",
          space: updatedRec,
        };
        const box = sealForRecipient(client.getIdentity(), m.pubkey, notice);
        await client.collection("envelopes").put(
          {
            topic: inboxTopic,
            kind: "box",
            box,
          },
          { anonymousOuter: true },
        );
      }
    }
  };

  const handleGenerateInvite = async () => {
    if (!spaceState) return;
    let ringSnapshot = keyring?.exportForMember(inviteIncludeHistory);
    if (isPrivate && keyring && !inviteIncludeHistory && privateRecord) {
      keyring.rotate();
      await checkpointGovernanceUnderNewEpoch(keyring);
      const updatedRec: LocalPrivateSpaceRecord = {
        ...privateRecord,
        keyring: keyring.toJSON(),
      };
      onUpdateVault((prev) => ({
        ...prev,
        privateSpaces: { ...prev.privateSpaces, [spaceId]: updatedRec },
      }));
      ringSnapshot = keyring.exportForMember(false);
    }

    const token = createInviteToken(client.getIdentity(), {
      kind: "space",
      targetId: spaceId,
      name: spaceState.name,
      ...(ringSnapshot ? { keyring: ringSnapshot } : {}),
    });
    setGeneratedInvite(token);
  };

  const copyValue = (key: string, value: string) => {
    void navigator.clipboard?.writeText(value).catch(() => {});
    setCopiedText(key);
    setTimeout(() => setCopiedText(null), 1600);
  };

  const isPinnedInBrowser = vault.pinnedSpaceIds.includes(spaceId);
  const togglePinInBrowser = () => {
    onUpdateVault((prev) => ({
      ...prev,
      pinnedSpaceIds: isPinnedInBrowser
        ? prev.pinnedSpaceIds.filter((id) => id !== spaceId)
        : [...prev.pinnedSpaceIds, spaceId],
    }));
  };

  const pinSpecArg =
    isPrivate && keyring ? `${spaceId}:${keyring.topicId}` : spaceId;
  const systemdSpaceCmd = `bunx taiinet setup-systemd --install --pin-space ${pinSpecArg} --max-storage-mb 1024 --max-blob-mb 1024`;
  const quickSpaceCmd = `bunx taiinet serve --port 8787 --db ./taiinet.sqlite --pin-space ${pinSpecArg}`;

  const nameFor = (pk: string) =>
    profileMap.get(pk)?.displayName || `Peer ${shortKey(pk)}`;
  const handleFor = (pk: string) =>
    `@${verifiedHandleByPubkey.get(pk) ?? pk.slice(0, 8)}`;

  if (!spaceState) {
    return (
      <div className="h-[calc(100vh-3.5rem)] w-full flex items-center justify-center bg-[#0e0e11]">
        <div className="font-mono text-xs text-zinc-400">
          Syncing server governance state ({spaceId}) from mesh peers…
        </div>
      </div>
    );
  }

  const textChannels = channels.filter((c) => c.kind === "text");
  const voiceChannels = channels.filter((c) => c.kind === "voice");

  const renderCardTags = (
    msg: UnifiedChannelMessage,
    scope: string,
    showAddButton = true,
  ) => {
    const tags = getEffectiveTags(msg);
    const editKey = `${scope}:${msg.entityId}`;
    const isEditing = taggingCardId === editKey;
    return (
      <div className="flex flex-wrap items-center gap-1">
        {tags.map((tag) => (
          <span
            key={tag}
            className="inline-flex items-center gap-1 border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300"
          >
            <button
              type="button"
              onClick={() => toggleFilterTag(tag)}
              className="hover:underline"
              title={`Filter by #${tag}`}
            >
              #{tag}
            </button>
            <button
              type="button"
              onClick={() => void handleRemoveTagFromCard(msg, tag)}
              className="text-emerald-400/60 hover:text-rose-300"
              title={`Remove #${tag}`}
            >
              ×
            </button>
          </span>
        ))}
        {isEditing ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleAddTagToCard(msg, tagInputDraft);
              setTagInputDraft("");
              setTaggingCardId(null);
            }}
            className="inline-flex items-center gap-1"
          >
            <input
              data-testid="input-card-tag"
              autoFocus
              type="text"
              placeholder="tag..."
              value={tagInputDraft}
              onChange={(e) => setTagInputDraft(e.target.value)}
              onBlur={() => {
                if (tagInputDraft.trim()) {
                  void handleAddTagToCard(msg, tagInputDraft);
                }
                setTagInputDraft("");
                setTaggingCardId(null);
              }}
              className="w-20 border border-zinc-700 bg-[#09090b] px-1.5 py-0.5 font-mono text-[10px] text-zinc-100 focus:border-emerald-400 focus:outline-none"
            />
          </form>
        ) : showAddButton ? (
          <button
            type="button"
            data-testid={`btn-add-tag-${scope}-${msg.entityId}`}
            onClick={() => {
              setTaggingCardId(editKey);
              setTagInputDraft("");
            }}
            className="inline-flex items-center gap-0.5 border border-dashed border-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-zinc-500 hover:border-zinc-600 hover:text-zinc-200"
            title="Add tag (e.g. event, urgent, venue)"
          >
            <Tag className="h-2.5 w-2.5" /> +tag
          </button>
        ) : null}
      </div>
    );
  };

  return (
    <div
      data-testid="server-workspace"
      className="h-[calc(100vh-3.5rem)] w-full flex overflow-hidden bg-[#0e0e11]"
    >
      {/* CHANNEL SIDEBAR — FULL VIEWPORT HEIGHT */}
      <aside className="w-60 shrink-0 h-full border-r border-zinc-800 bg-[#0b0b0e] flex flex-col overflow-hidden">
        {/* Server Header */}
        <div className="shrink-0 border-b border-zinc-800 px-4 py-3 space-y-1.5">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                {isPrivate && (
                  <Lock className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                )}
                <h2
                  data-testid="server-title"
                  className="text-sm font-semibold text-zinc-100 truncate"
                >
                  {spaceState.name}
                </h2>
              </div>
              <div className="font-mono text-[10px] text-zinc-500">
                {isPrivate
                  ? `PRIVATE E2EE · EPOCH ${keyring?.getCurrentEpoch() ?? 0}`
                  : "PUBLIC SERVER · CAUSAL RBAC"}
              </div>
            </div>
            <button
              type="button"
              data-testid="btn-server-settings"
              onClick={() => setShowSettings(true)}
              className="border border-zinc-800 bg-[#09090b] p-1.5 text-zinc-400 hover:border-zinc-600 hover:text-zinc-100 transition"
              title="Server Settings, Roles, Permissions & Persistence"
            >
              <Settings className="h-3.5 w-3.5" />
            </button>
          </div>
          {spaceState.description && (
            <p className="text-[11px] text-zinc-500 line-clamp-2">
              {spaceState.description}
            </p>
          )}
        </div>

        {/* Scrollable Channel List */}
        <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-4">
          <div className="space-y-0.5">
            <div className="flex items-center justify-between px-2 py-1">
              <span className="font-mono text-[10px] uppercase tracking-widest text-zinc-500">
                Channels
              </span>
              {hasPermission(myServerPerms, Permissions.MANAGE_CHANNELS) && (
                <button
                  type="button"
                  data-testid="btn-open-create-channel"
                  onClick={() => setShowCreateChannel((v) => !v)}
                  className="text-zinc-500 hover:text-zinc-100"
                  title="Create Channel"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {textChannels.map((ch) => (
              <button
                key={ch.id}
                type="button"
                data-testid={`channel-item-${ch.id}`}
                onClick={() => {
                  setSelectedChannelId(ch.id);
                  setOpenThreadId(null);
                  setReplyingTo(null);
                  setSelectedFilterTags([]);
                }}
                className={`w-full flex items-center justify-between px-2.5 py-1.5 text-xs transition ${
                  activeChannel?.id === ch.id
                    ? "bg-zinc-900 text-zinc-100 border border-zinc-700"
                    : "text-zinc-400 hover:bg-zinc-900/50 hover:text-zinc-200 border border-transparent"
                }`}
              >
                <span className="inline-flex items-center gap-1.5 truncate">
                  <Hash className="h-3.5 w-3.5 text-zinc-500 shrink-0" />
                  <span className="truncate">{ch.name}</span>
                </span>
                <span className="font-mono text-[9px] uppercase text-zinc-600 shrink-0">
                  {ch.defaultView}
                </span>
              </button>
            ))}
          </div>

          <div className="space-y-0.5">
            <div className="px-2 py-1 font-mono text-[10px] uppercase tracking-widest text-zinc-500">
              Voice &amp; Stages
            </div>
            {voiceChannels.map((ch) => (
              <button
                key={ch.id}
                type="button"
                data-testid={`channel-item-${ch.id}`}
                onClick={() => {
                  setSelectedChannelId(ch.id);
                  setOpenThreadId(null);
                }}
                className={`w-full flex items-center justify-between px-2.5 py-1.5 text-xs transition ${
                  activeChannel?.id === ch.id
                    ? "bg-zinc-900 text-zinc-100 border border-zinc-700"
                    : "text-zinc-400 hover:bg-zinc-900/50 hover:text-zinc-200 border border-transparent"
                }`}
              >
                <span className="inline-flex items-center gap-1.5 truncate">
                  {ch.allowAudience ? (
                    <Radio className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                  ) : (
                    <Volume2 className="h-3.5 w-3.5 text-zinc-400 shrink-0" />
                  )}
                  <span className="truncate">{ch.name}</span>
                </span>
                {ch.allowAudience && (
                  <span className="font-mono text-[9px] text-emerald-400">
                    STAGE
                  </span>
                )}
              </button>
            ))}
          </div>

          {showCreateChannel && (
            <form
              onSubmit={handleCreateChannel}
              data-testid="create-channel-form"
              className="border border-zinc-700 bg-[#09090b] p-3 space-y-2.5"
            >
              <div className="font-mono text-[10px] uppercase tracking-wider text-emerald-400">
                New Channel
              </div>
              <input
                data-testid="input-channel-name"
                type="text"
                placeholder="channel-name"
                value={newChName}
                onChange={(e) => setNewChName(e.target.value)}
                className="w-full border border-zinc-800 bg-[#0e0e11] px-2.5 py-1.5 font-mono text-xs text-zinc-100"
              />
              <div className="grid grid-cols-1 gap-1.5">
                <select
                  data-testid="select-channel-kind"
                  value={newChKind}
                  onChange={(e) => setNewChKind(e.target.value as ChannelKind)}
                  className="border border-zinc-800 bg-[#0e0e11] px-2 py-1.5 font-mono text-[11px] text-zinc-200"
                >
                  <option value="text">Multimodal Text</option>
                  <option value="voice">Voice / Stage</option>
                </select>
                {newChKind === "text" ? (
                  <select
                    data-testid="select-channel-default-view"
                    value={newChView}
                    onChange={(e) =>
                      setNewChView(e.target.value as ChannelViewMode)
                    }
                    className="border border-zinc-800 bg-[#0e0e11] px-2 py-1.5 font-mono text-[11px] text-zinc-200"
                  >
                    <option value="chat">Default: Chat</option>
                    <option value="forum">Default: Forum</option>
                    <option value="kanban">Default: Kanban</option>
                    <option value="files">Default: Files</option>
                  </select>
                ) : (
                  <label className="inline-flex items-center gap-1.5 font-mono text-[10px] text-zinc-300 px-1">
                    <input
                      type="checkbox"
                      checked={newChAudience}
                      onChange={(e) => setNewChAudience(e.target.checked)}
                      className="accent-emerald-400"
                    />
                    Stage Audience Rebroadcast
                  </label>
                )}
              </div>
              {newChKind === "text" && (
                <label className="flex items-center justify-between font-mono text-[11px] text-zinc-400">
                  <span>Slow mode (s):</span>
                  <input
                    data-testid="input-channel-slowmode"
                    type="number"
                    min={0}
                    max={3600}
                    value={newChSlow}
                    onChange={(e) => setNewChSlow(Number(e.target.value))}
                    className="w-16 border border-zinc-800 bg-[#0e0e11] px-2 py-1 text-right text-zinc-100"
                  />
                </label>
              )}
              <div className="flex justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowCreateChannel(false)}
                  className="border border-zinc-700 px-2 py-1 font-mono text-[10px] text-zinc-400"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  data-testid="btn-create-channel-submit"
                  className="bg-zinc-100 px-2.5 py-1 font-mono text-[10px] font-semibold text-zinc-950"
                >
                  Create
                </button>
              </div>
            </form>
          )}
        </div>

        {/* Pinned Persistence Footer */}
        <div className="shrink-0 border-t border-zinc-800 p-2.5 bg-[#09090b]">
          <button
            type="button"
            data-testid="btn-open-server-persist"
            onClick={() => {
              setSettingsTab("persist");
              setShowSettings(true);
            }}
            className="w-full inline-flex items-center justify-center gap-1.5 border border-zinc-800 bg-[#0e0e11] px-2.5 py-1.5 font-mono text-[10px] text-zinc-300 hover:border-zinc-600 transition"
          >
            <HardDrive className="h-3 w-3 text-emerald-400" />
            {isPinnedInBrowser
              ? "Pinning in Browser · Seed 24/7"
              : "Persist & Support Server"}
          </button>
        </div>
      </aside>

      {/* MAIN FULL-VIEWPORT CHANNEL PANE */}
      <main className="flex-1 min-w-0 h-full flex overflow-hidden">
        {!activeChannel ? (
          <div className="flex-1 flex items-center justify-center font-mono text-xs text-zinc-500">
            No accessible channels in this server.
          </div>
        ) : activeChannel.kind === "voice" ? (
          <div className="flex-1 min-w-0 h-full overflow-hidden">
            <StageRoomPanel
              client={client}
              roomId={`space-${spaceId}-${activeChannel.id}`}
              title={`#${activeChannel.name} (${spaceState.name})`}
              subtitle={
                activeChannel.allowAudience
                  ? "Unified Voice & Stage · Non-whitelisted roles tune in as rebroadcasting Audience"
                  : "Voice Channel · Permitted speakers mesh directly over WebRTC"
              }
              pubkey={pubkey}
              displayName={displayName}
              canSpeak={hasPermission(myChannelPerms, Permissions.SPEAK)}
              canSpeakPeer={(pk) =>
                hasPermission(
                  resolveMemberPermissions(spaceState, pk, activeChannel.id),
                  Permissions.SPEAK,
                )
              }
              canVideo={hasPermission(myChannelPerms, Permissions.VIDEO_STREAM)}
              allowAudience={activeChannel.allowAudience}
              isModerator={hasPermission(
                myChannelPerms,
                Permissions.STAGE_MODERATOR,
              )}
              autoJoinRole={
                hasPermission(myChannelPerms, Permissions.SPEAK)
                  ? "speaker"
                  : "audience"
              }
              standalone={false}
              profileMap={profileMap}
              onPromoteSpeaker={(targetPk, speak) =>
                void emitGovernance({
                  action: "stage.set_speaker",
                  spaceId,
                  channelId: activeChannel.id,
                  targetPubkey: targetPk,
                  canSpeak: speak,
                })
              }
            />
          </div>
        ) : (
          <>
            {/* CHANNEL COLUMN (HEADER + FILTER BAR + SCROLLABLE VIEW + PINNED COMPOSER) */}
            <section className="flex-1 min-w-0 h-full flex flex-col overflow-hidden">
              {/* Top Multimodal Channel Bar */}
              <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 px-4 py-2.5 bg-[#0b0b0e]">
                <div className="flex items-center gap-2 min-w-0">
                  <Hash className="h-4 w-4 text-emerald-400 shrink-0" />
                  <h3 className="text-sm font-semibold text-zinc-100 truncate">
                    {activeChannel.name}
                  </h3>
                  {activeChannel.slowModeSeconds > 0 && (
                    <span
                      data-testid="channel-slowmode-badge"
                      className="border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[10px] text-amber-300"
                    >
                      SLOW {activeChannel.slowModeSeconds}s
                    </span>
                  )}
                  {!hasPermission(
                    myChannelPerms,
                    Permissions.READ_MESSAGE_HISTORY,
                  ) && (
                    <span className="border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                      POST-JOIN HISTORY ONLY
                    </span>
                  )}
                </div>

                {/* Multimodal View Mode Switcher */}
                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex border border-zinc-800 bg-[#09090b] p-0.5">
                    {(
                      [
                        {
                          id: "chat",
                          label: "Chat",
                          icon: <MessageSquare className="h-3 w-3" />,
                        },
                        {
                          id: "forum",
                          label: "Forum",
                          icon: <LayoutList className="h-3 w-3" />,
                        },
                        {
                          id: "kanban",
                          label: "Kanban",
                          icon: <Columns3 className="h-3 w-3" />,
                        },
                        {
                          id: "files",
                          label: "Files",
                          icon: <Folder className="h-3 w-3" />,
                        },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        data-testid={`view-mode-${m.id}`}
                        onClick={() =>
                          setViewModeOverride((prev) => ({
                            ...prev,
                            [activeChannel.id]: m.id,
                          }))
                        }
                        className={`inline-flex items-center gap-1 px-2.5 py-1 font-mono text-[11px] transition ${
                          activeViewMode === m.id
                            ? "bg-zinc-100 text-zinc-950 font-semibold"
                            : "text-zinc-400 hover:text-zinc-200"
                        }`}
                      >
                        {m.icon}
                        {m.label}
                      </button>
                    ))}
                  </div>

                  {activeViewMode === "chat" && (
                    <select
                      data-testid="select-thread-visibility"
                      value={threadVisibility}
                      onChange={(e) =>
                        setThreadVisibility(
                          e.target.value as ThreadVisibilityMode,
                        )
                      }
                      className="border border-zinc-800 bg-[#09090b] px-2 py-1 font-mono text-[10px] text-zinc-300"
                      title="Control how thread replies appear in channel history"
                    >
                      <option value="all">Threads: Show All Inline</option>
                      <option value="joined">Threads: Joined Only</option>
                      <option value="hidden">Threads: Hide Inline</option>
                    </select>
                  )}
                </div>
              </div>

              {/* FLEXIBLE TAG FILTER & KANBAN CONTROLS BAR */}
              {(activeViewMode === "kanban" ||
                activeViewMode === "forum" ||
                channelTagCounts.length > 0) && (
                <div
                  data-testid="channel-tag-toolbar"
                  className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 bg-[#09090b] px-4 py-2"
                >
                  <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                    <span className="inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-wider text-zinc-500 mr-1">
                      <Tag className="h-3 w-3 text-emerald-400" />
                      Filter:
                    </span>
                    <button
                      type="button"
                      data-testid="tag-filter-all"
                      onClick={() => setSelectedFilterTags([])}
                      className={`px-2 py-0.5 font-mono text-[10px] border transition ${
                        selectedFilterTags.length === 0
                          ? "bg-zinc-100 text-zinc-950 border-zinc-100 font-semibold"
                          : "bg-[#0e0e11] text-zinc-400 border-zinc-800 hover:text-zinc-200"
                      }`}
                    >
                      All ({rootMessages.length})
                    </button>
                    {channelTagCounts.map(([tag, count]) => {
                      const active = selectedFilterTags.includes(tag);
                      return (
                        <button
                          key={tag}
                          type="button"
                          data-testid={`tag-filter-${tag}`}
                          onClick={() => toggleFilterTag(tag)}
                          className={`px-2 py-0.5 font-mono text-[10px] border transition ${
                            active
                              ? "border-emerald-400 bg-emerald-500/20 text-emerald-300 font-semibold"
                              : "bg-[#0e0e11] text-zinc-400 border-zinc-800 hover:border-zinc-600 hover:text-zinc-200"
                          }`}
                        >
                          #{tag} ({count})
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 h-3 w-3 text-zinc-500" />
                      <input
                        data-testid="input-board-search"
                        type="text"
                        placeholder="Filter cards..."
                        value={boardSearch}
                        onChange={(e) => setBoardSearch(e.target.value)}
                        className="w-36 border border-zinc-800 bg-[#0e0e11] pl-6 pr-2 py-1 font-mono text-[10px] text-zinc-200 placeholder:text-zinc-600 focus:border-zinc-500 focus:outline-none"
                      />
                    </div>

                    {activeViewMode === "kanban" && (
                      <>
                        <select
                          data-testid="select-kanban-sort"
                          value={kanbanSort}
                          onChange={(e) =>
                            setKanbanSort(
                              e.target.value as
                                | "newest"
                                | "oldest"
                                | "replies"
                                | "status",
                            )
                          }
                          className="border border-zinc-800 bg-[#0e0e11] px-2 py-1 font-mono text-[10px] text-zinc-300"
                        >
                          <option value="newest">Sort: Newest</option>
                          <option value="oldest">Sort: Oldest</option>
                          <option value="replies">Sort: Most Active</option>
                          <option value="status">Sort: By Status</option>
                        </select>

                        <button
                          type="button"
                          data-testid="btn-toggle-all-column"
                          onClick={() => setShowAllColumn((v) => !v)}
                          className={`px-2 py-1 font-mono text-[10px] border ${
                            showAllColumn
                              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                              : "border-zinc-800 bg-[#0e0e11] text-zinc-400"
                          }`}
                        >
                          {showAllColumn ? "✓ All Column" : "+ All Column"}
                        </button>

                        {showAddCol ? (
                          <form
                            onSubmit={handleAddKanbanColumn}
                            className="inline-flex items-center gap-1"
                          >
                            <input
                              data-testid="input-new-kanban-col"
                              autoFocus
                              type="text"
                              placeholder="Column name..."
                              value={newColName}
                              onChange={(e) => setNewColName(e.target.value)}
                              className="w-28 border border-zinc-700 bg-[#0e0e11] px-2 py-1 font-mono text-[10px] text-zinc-100 focus:border-emerald-400 focus:outline-none"
                            />
                            <button
                              type="submit"
                              data-testid="btn-save-kanban-col"
                              className="bg-zinc-100 px-2 py-1 font-mono text-[10px] font-semibold text-zinc-950"
                            >
                              Add
                            </button>
                            <button
                              type="button"
                              onClick={() => setShowAddCol(false)}
                              className="p-1 text-zinc-500 hover:text-zinc-200"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </form>
                        ) : (
                          <button
                            type="button"
                            data-testid="btn-add-kanban-col"
                            onClick={() => setShowAddCol(true)}
                            className="inline-flex items-center gap-1 border border-zinc-700 bg-zinc-900 px-2 py-1 font-mono text-[10px] text-zinc-200 hover:border-zinc-500"
                          >
                            <Plus className="h-3 w-3" /> Column
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              )}

              {undecryptableEnvelopes > 0 && (
                <div className="shrink-0 border-b border-zinc-800 bg-[#09090b] px-4 py-1.5 font-mono text-[11px] text-zinc-500">
                  {undecryptableEnvelopes} encrypted envelope(s) from
                  pre-join/rotated epochs omitted (no key).
                </div>
              )}

              {/* VIEW 1: FULL-HEIGHT AUTO-SCROLLING CHAT STREAM */}
              {activeViewMode === "chat" && (
                <div className="relative flex-1 min-h-0 flex flex-col">
                  <div
                    ref={chatScroll.containerRef}
                    onScroll={chatScroll.onScroll}
                    data-testid="channel-chat-view"
                    className="flex-1 min-h-0 overflow-y-auto divide-y divide-zinc-800/70"
                  >
                    {visibleChatStream.length === 0 ? (
                      <div className="h-full flex items-center justify-center p-10 font-mono text-xs text-zinc-500">
                        No messages in #{activeChannel.name} yet.
                      </div>
                    ) : (
                      visibleChatStream.map((msg) => {
                        const threadKey = msg.threadId ?? msg.entityId;
                        const replies = repliesByThread.get(msg.entityId) ?? [];
                        const joined = isThreadJoined(threadKey);
                        const parentPreview = msg.threadId
                          ? channelMessages.find(
                              (p) => p.entityId === msg.threadId,
                            )
                          : null;
                        const canModDelete =
                          msg.pubkey === pubkey ||
                          hasPermission(
                            myChannelPerms,
                            Permissions.MANAGE_MESSAGES,
                          );

                        return (
                          <article
                            key={msg.entityId}
                            data-testid="channel-message-card"
                            data-is-thread-reply={
                              msg.threadId ? "true" : "false"
                            }
                            className={`px-5 py-3 space-y-2 hover:bg-zinc-900/30 transition ${
                              msg.threadId
                                ? "pl-9 border-l-2 border-l-emerald-500/40 bg-[#09090b]/60"
                                : ""
                            }`}
                          >
                            {msg.threadId && (
                              <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-emerald-400">
                                <button
                                  type="button"
                                  onClick={() => setOpenThreadId(msg.threadId!)}
                                  className="truncate hover:underline text-left"
                                >
                                  ↳ Thread:{" "}
                                  {parentPreview
                                    ? parentPreview.title ||
                                      parentPreview.text.slice(0, 60)
                                    : msg.threadId.slice(0, 12)}
                                </button>
                                <button
                                  type="button"
                                  data-testid={`btn-toggle-thread-join-${threadKey}`}
                                  onClick={() => toggleThreadJoined(threadKey)}
                                  className="inline-flex items-center gap-1 text-zinc-500 hover:text-zinc-200 shrink-0"
                                  title="Toggle membership in this thread"
                                >
                                  {joined ? (
                                    <>
                                      <Bell className="h-2.5 w-2.5 text-emerald-400" />{" "}
                                      Member
                                    </>
                                  ) : (
                                    <>
                                      <BellOff className="h-2.5 w-2.5" /> Muted
                                    </>
                                  )}
                                </button>
                              </div>
                            )}

                            <div className="flex items-start justify-between gap-2">
                              <div className="flex items-center gap-2 min-w-0">
                                <AvatarBadge
                                  client={client}
                                  manifest={profileMap.get(msg.author)?.avatar}
                                  name={nameFor(msg.author)}
                                  size="sm"
                                />
                                <span className="text-xs font-semibold text-zinc-100 truncate">
                                  {nameFor(msg.author)}
                                </span>
                                <span className="font-mono text-[10px] text-zinc-500 truncate">
                                  {handleFor(msg.author)}
                                </span>
                                <span className="font-mono text-[10px] text-zinc-600">
                                  {formatRelativeTime(msg.createdAt)}
                                </span>
                              </div>

                              <div className="flex items-center gap-1.5 shrink-0">
                                {!msg.threadId && (
                                  <button
                                    type="button"
                                    data-testid={`btn-header-add-tag-${msg.entityId}`}
                                    onClick={() => {
                                      setTaggingCardId(`chat:${msg.entityId}`);
                                      setTagInputDraft("");
                                    }}
                                    className="inline-flex items-center gap-0.5 font-mono text-[10px] text-zinc-500 hover:text-emerald-400 px-1.5 py-0.5 border border-transparent hover:border-zinc-800"
                                    title="Tag this message/thread"
                                  >
                                    <Tag className="h-2.5 w-2.5" /> +tag
                                  </button>
                                )}
                                <button
                                  type="button"
                                  data-testid="btn-reply-channel-msg"
                                  onClick={() => {
                                    setReplyingTo(msg);
                                    setOpenThreadId(threadKey);
                                  }}
                                  className="font-mono text-[10px] text-zinc-500 hover:text-emerald-400 px-1.5 py-0.5 border border-transparent hover:border-zinc-800"
                                >
                                  Reply / Thread
                                </button>
                                {(canModDelete || msg.pubkey === pubkey) &&
                                  !msg.deleted && (
                                    <button
                                      type="button"
                                      data-testid="btn-mod-delete-msg"
                                      onClick={() =>
                                        void handleDeleteChannelMessage(msg)
                                      }
                                      className="text-zinc-600 hover:text-rose-400 p-0.5"
                                      title="Delete message"
                                    >
                                      <Trash2 className="h-3 w-3" />
                                    </button>
                                  )}
                              </div>
                            </div>

                            {msg.deleted ? (
                              <div
                                data-testid="deleted-tombstone"
                                className="border border-dashed border-zinc-800 bg-[#09090b] px-3 py-2 inline-flex items-center gap-2 font-mono text-[11px] italic text-zinc-500"
                              >
                                <ShieldAlert className="h-3.5 w-3.5 text-zinc-600 shrink-0" />
                                <span>
                                  {msg.deletedReason || "Message deleted"} —
                                  preserved to protect thread context
                                </span>
                              </div>
                            ) : (
                              <>
                                {msg.title && (
                                  <div className="text-xs font-semibold text-zinc-100">
                                    {msg.title}
                                  </div>
                                )}
                                <p className="text-[13.5px] text-zinc-200 whitespace-pre-wrap break-words leading-relaxed">
                                  {msg.text}
                                </p>

                                {msg.attachments && msg.attachments.length > 0 && (
                                  <div className="space-y-2 max-w-2xl">
                                    {msg.attachments.map((att) => (
                                      <PostAttachmentItem
                                        key={att.hash}
                                        client={client}
                                        manifest={att}
                                      />
                                    ))}
                                  </div>
                                )}
                              </>
                            )}

                            {/* Inline tags + thread badge (add button moved next to Reply in header) */}
                            {!msg.threadId &&
                              (replies.length > 0 ||
                                getEffectiveTags(msg).length > 0 ||
                                taggingCardId === `chat:${msg.entityId}`) && (
                                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                                  {replies.length > 0 && (
                                    <button
                                      type="button"
                                      data-testid={`btn-open-thread-${msg.entityId}`}
                                      onClick={() =>
                                        setOpenThreadId(msg.entityId)
                                      }
                                      className="inline-flex items-center gap-1.5 border border-zinc-800 bg-[#09090b] px-2 py-0.5 font-mono text-[10px] text-emerald-400 hover:border-zinc-600"
                                    >
                                      <MessageSquare className="h-3 w-3" />
                                      {replies.length} thread{" "}
                                      {replies.length === 1
                                        ? "reply"
                                        : "replies"}
                                    </button>
                                  )}
                                  {renderCardTags(msg, "chat", false)}
                                </div>
                              )}
                          </article>
                        );
                      })
                    )}
                  </div>

                  {chatScroll.showJumpToBottom && (
                    <button
                      type="button"
                      data-testid="btn-jump-latest"
                      onClick={() => chatScroll.scrollToBottom("smooth")}
                      className="absolute bottom-3 right-5 inline-flex items-center gap-1.5 border border-zinc-700 bg-zinc-900/95 px-3 py-1.5 font-mono text-[11px] text-emerald-400 shadow-lg hover:bg-zinc-800 transition"
                    >
                      <ArrowDown className="h-3 w-3" /> Jump to Latest
                    </button>
                  )}
                </div>
              )}

              {/* VIEW 2: FULL-HEIGHT FORUM VIEW */}
              {activeViewMode === "forum" && (
                <div
                  data-testid="channel-forum-view"
                  className="flex-1 min-h-0 overflow-y-auto p-4 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3 content-start"
                >
                  {filteredRootMessages.length === 0 ? (
                    <div className="col-span-full p-10 text-center font-mono text-xs text-zinc-500">
                      No matching forum topics yet.
                    </div>
                  ) : (
                    filteredRootMessages.map((topic) => {
                      const replies = repliesByThread.get(topic.entityId) ?? [];
                      const lastActivity =
                        replies[replies.length - 1]?.createdAt ??
                        topic.createdAt;
                      return (
                        <div
                          key={topic.entityId}
                          data-testid="forum-topic-card"
                          className="border border-zinc-800 bg-[#09090b] p-4 space-y-2.5 hover:border-zinc-600 transition flex flex-col justify-between"
                        >
                          <button
                            type="button"
                            onClick={() => setOpenThreadId(topic.entityId)}
                            className="text-left space-y-1.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono text-[10px] text-zinc-500">
                                {nameFor(topic.author)} ·{" "}
                                {formatRelativeTime(topic.createdAt)}
                              </span>
                              <span className="border border-zinc-800 bg-[#0e0e11] px-1.5 py-0.5 font-mono text-[9px] text-emerald-400">
                                {getEffectiveColumn(topic)}
                              </span>
                            </div>
                            <h4 className="text-sm font-semibold text-zinc-100 line-clamp-1">
                              {topic.title || topic.text.split("\n")[0]}
                            </h4>
                            <p className="text-xs text-zinc-400 line-clamp-3 leading-relaxed">
                              {topic.text}
                            </p>
                          </button>

                          <div className="space-y-2 pt-2 border-t border-zinc-800/80">
                            {renderCardTags(topic, "forum")}
                            <div className="flex items-center justify-between font-mono text-[10px] text-zinc-500">
                              <span className="inline-flex items-center gap-1 text-emerald-400">
                                <MessageSquare className="h-3 w-3" />
                                {replies.length} replies
                              </span>
                              <span>
                                active {formatRelativeTime(lastActivity)}
                              </span>
                            </div>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              )}

              {/* VIEW 3: FULL-HEIGHT CUSTOMIZABLE + COLLAPSIBLE KANBAN BOARD */}
              {activeViewMode === "kanban" && (
                <div
                  data-testid="channel-kanban-view"
                  className="flex-1 min-h-0 overflow-x-auto overflow-y-hidden p-4 flex gap-3 items-stretch"
                >
                  {/* "ALL" OVERVIEW COLUMN (Collapsible — shows every matching message/thread) */}
                  {showAllColumn &&
                    (() => {
                      const isCollapsed = Boolean(collapsedCols["__ALL__"]);
                      return isCollapsed ? (
                        <button
                          type="button"
                          data-testid="kanban-col-__ALL__-collapsed"
                          onClick={() =>
                            setCollapsedCols((prev) => ({
                              ...prev,
                              __ALL__: false,
                            }))
                          }
                          className="w-10 shrink-0 border border-zinc-800 bg-[#09090b] flex flex-col items-center py-3 gap-3 hover:border-zinc-600 transition"
                          title="Expand All Messages column"
                        >
                          <ChevronRight className="h-3.5 w-3.5 text-zinc-400" />
                          <span className="font-mono text-[10px] text-emerald-400">
                            {filteredRootMessages.length}
                          </span>
                          <span
                            className="font-mono text-[10px] uppercase tracking-widest text-zinc-400"
                            style={{ writingMode: "vertical-rl" }}
                          >
                            All
                          </span>
                        </button>
                      ) : (
                        <div
                          data-testid="kanban-col-All"
                          className="w-72 shrink-0 border border-emerald-500/20 bg-[#09090b] flex flex-col overflow-hidden"
                        >
                          <div className="shrink-0 flex items-center justify-between border-b border-zinc-800 px-3 py-2 bg-[#0b0b0e]">
                            <span className="font-mono text-[10px] uppercase tracking-wider text-emerald-400 font-semibold">
                              All ({filteredRootMessages.length})
                            </span>
                            <button
                              type="button"
                              data-testid="btn-collapse-col-All"
                              onClick={() =>
                                setCollapsedCols((prev) => ({
                                  ...prev,
                                  __ALL__: true,
                                }))
                              }
                              className="p-0.5 text-zinc-500 hover:text-zinc-200"
                              title="Collapse All column"
                            >
                              <ChevronLeft className="h-3.5 w-3.5" />
                            </button>
                          </div>
                          <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-2">
                            {filteredRootMessages.map((card) => {
                              const replies =
                                repliesByThread.get(card.entityId) ?? [];
                              const colName = getEffectiveColumn(card);
                              return (
                                <div
                                  key={`all-${card.entityId}`}
                                  draggable
                                  onDragStart={() =>
                                    setDraggedCardId(card.entityId)
                                  }
                                  onDragEnd={() => setDraggedCardId(null)}
                                  className="border border-zinc-800 bg-[#0e0e11] p-2.5 space-y-2 cursor-grab active:cursor-grabbing hover:border-zinc-700 transition"
                                >
                                  <button
                                    type="button"
                                    onClick={() => setOpenThreadId(card.entityId)}
                                    className="text-left w-full space-y-1"
                                  >
                                    <div className="text-xs font-medium text-zinc-100 line-clamp-2">
                                      {card.title || card.text}
                                    </div>
                                    <div className="font-mono text-[10px] text-zinc-500">
                                      {nameFor(card.author)} · {replies.length}{" "}
                                      replies
                                    </div>
                                  </button>
                                  {renderCardTags(card, "all")}
                                  <div className="flex items-center justify-between pt-1 border-t border-zinc-800/80">
                                    <span className="font-mono text-[9px] text-zinc-500">
                                      STATUS
                                    </span>
                                    <select
                                      value={colName}
                                      onChange={(e) =>
                                        void handleMoveKanbanCard(
                                          card.entityId,
                                          e.target.value,
                                        )
                                      }
                                      className="border border-zinc-800 bg-[#09090b] px-1.5 py-0.5 font-mono text-[10px] text-emerald-300"
                                    >
                                      {kanbanCols.map((c) => (
                                        <option key={c} value={c}>
                                          {c}
                                        </option>
                                      ))}
                                    </select>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })()}

                  {/* CUSTOMIZABLE STATUS COLUMNS (Collapsible + Drag & Drop!) */}
                  {kanbanCols.map((col, colIdx) => {
                    const cards = filteredRootMessages.filter(
                      (m) => getEffectiveColumn(m) === col,
                    );
                    const isCollapsed = Boolean(collapsedCols[col]);

                    if (isCollapsed) {
                      return (
                        <button
                          key={col}
                          type="button"
                          data-testid={`kanban-col-${col}-collapsed`}
                          onClick={() =>
                            setCollapsedCols((prev) => ({
                              ...prev,
                              [col]: false,
                            }))
                          }
                          onDragOver={(e) => e.preventDefault()}
                          onDrop={() => {
                            if (draggedCardId) {
                              void handleMoveKanbanCard(draggedCardId, col);
                              setDraggedCardId(null);
                            }
                          }}
                          className="w-10 shrink-0 border border-zinc-800 bg-[#09090b] flex flex-col items-center py-3 gap-3 hover:border-zinc-600 transition"
                          title={`Expand ${col}`}
                        >
                          <ChevronRight className="h-3.5 w-3.5 text-zinc-400" />
                          <span className="font-mono text-[10px] text-zinc-300">
                            {cards.length}
                          </span>
                          <span
                            className="font-mono text-[10px] uppercase tracking-widest text-zinc-400"
                            style={{ writingMode: "vertical-rl" }}
                          >
                            {col}
                          </span>
                        </button>
                      );
                    }

                    return (
                      <div
                        key={col}
                        data-testid={`kanban-col-${col}`}
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={() => {
                          if (draggedCardId) {
                            void handleMoveKanbanCard(draggedCardId, col);
                            setDraggedCardId(null);
                          }
                        }}
                        className="w-72 shrink-0 border border-zinc-800 bg-[#09090b] flex flex-col overflow-hidden"
                      >
                        <div className="shrink-0 flex items-center justify-between gap-2 border-b border-zinc-800 px-3 py-2 bg-[#0b0b0e]">
                          <span className="font-mono text-[10px] uppercase tracking-wider text-zinc-200 font-semibold truncate">
                            {col}{" "}
                            <span className="text-zinc-500">
                              ({cards.length})
                            </span>
                          </span>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              data-testid={`btn-collapse-col-${col}`}
                              onClick={() =>
                                setCollapsedCols((prev) => ({
                                  ...prev,
                                  [col]: true,
                                }))
                              }
                              className="p-0.5 text-zinc-500 hover:text-zinc-200"
                              title={`Collapse ${col}`}
                            >
                              <ChevronLeft className="h-3.5 w-3.5" />
                            </button>
                            {kanbanCols.length > 1 && (
                              <button
                                type="button"
                                data-testid={`btn-delete-col-${col}`}
                                onClick={() =>
                                  void handleDeleteKanbanColumn(col)
                                }
                                className="p-0.5 text-zinc-600 hover:text-rose-400"
                                title={`Remove column ${col}`}
                              >
                                <X className="h-3 w-3" />
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-2">
                          {cards.map((card) => {
                            const replies =
                              repliesByThread.get(card.entityId) ?? [];
                            return (
                              <div
                                key={card.entityId}
                                data-testid="kanban-card"
                                draggable
                                onDragStart={() =>
                                  setDraggedCardId(card.entityId)
                                }
                                onDragEnd={() => setDraggedCardId(null)}
                                className="border border-zinc-800 bg-[#0e0e11] p-2.5 space-y-2 cursor-grab active:cursor-grabbing hover:border-zinc-700 transition"
                              >
                                <button
                                  type="button"
                                  onClick={() => setOpenThreadId(card.entityId)}
                                  className="text-left w-full space-y-1"
                                >
                                  <div className="text-xs font-medium text-zinc-100 line-clamp-2">
                                    {card.title || card.text}
                                  </div>
                                  <div className="font-mono text-[10px] text-zinc-500">
                                    {nameFor(card.author)} · {replies.length}{" "}
                                    replies
                                  </div>
                                </button>
                                {renderCardTags(card, `col-${col}`)}
                                <div className="flex items-center justify-between pt-1 border-t border-zinc-800/80">
                                  <button
                                    type="button"
                                    disabled={colIdx === 0}
                                    onClick={() =>
                                      void handleMoveKanbanCard(
                                        card.entityId,
                                        kanbanCols[colIdx - 1]!,
                                      )
                                    }
                                    className="p-1 text-zinc-500 hover:text-zinc-100 disabled:opacity-20"
                                    title="Move left"
                                  >
                                    <ArrowLeft className="h-3 w-3" />
                                  </button>
                                  <button
                                    type="button"
                                    data-testid="btn-kanban-move-right"
                                    disabled={colIdx === kanbanCols.length - 1}
                                    onClick={() =>
                                      void handleMoveKanbanCard(
                                        card.entityId,
                                        kanbanCols[colIdx + 1]!,
                                      )
                                    }
                                    className="p-1 text-zinc-500 hover:text-emerald-400 disabled:opacity-20"
                                    title="Move right"
                                  >
                                    <ArrowRight className="h-3 w-3" />
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* VIEW 4: FULL-HEIGHT FILESYSTEM VIEW */}
              {activeViewMode === "files" && (
                <div
                  data-testid="channel-files-view"
                  className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setSelectedFolderFilter("ALL")}
                      className={`px-2.5 py-1 font-mono text-[11px] border ${
                        selectedFolderFilter === "ALL"
                          ? "bg-zinc-100 text-zinc-950 border-zinc-100 font-semibold"
                          : "bg-[#09090b] text-zinc-400 border-zinc-800"
                      }`}
                    >
                      All Folders ({channelFiles.length})
                    </button>
                    {folderList.map((folder) => (
                      <button
                        key={folder}
                        type="button"
                        onClick={() => setSelectedFolderFilter(folder)}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 font-mono text-[11px] border ${
                          selectedFolderFilter === folder
                            ? "bg-zinc-100 text-zinc-950 border-zinc-100 font-semibold"
                            : "bg-[#09090b] text-zinc-400 border-zinc-800"
                        }`}
                      >
                        <Folder className="h-3 w-3" /> {folder}
                      </button>
                    ))}
                  </div>

                  {channelFiles.length === 0 ? (
                    <div className="border border-dashed border-zinc-800 bg-[#09090b] p-10 text-center font-mono text-xs text-zinc-500">
                      No files uploaded to #{activeChannel.name} yet. Paste an
                      image or attach files below to populate this decentralized
                      filesystem.
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                      {channelFiles
                        .filter(
                          (f) =>
                            selectedFolderFilter === "ALL" ||
                            f.folder === selectedFolderFilter,
                        )
                        .map((item) => (
                          <div
                            key={`${item.message.entityId}-${item.manifest.hash}`}
                            data-testid="filesystem-entry"
                            className="border border-zinc-800 bg-[#09090b] p-3 space-y-2"
                          >
                            <div className="flex items-center justify-between font-mono text-[10px] text-zinc-500">
                              <span className="inline-flex items-center gap-1 text-emerald-400">
                                <Folder className="h-3 w-3" /> {item.folder}
                              </span>
                              <span>
                                by {nameFor(item.message.author)} ·{" "}
                                {formatRelativeTime(item.message.createdAt)}
                              </span>
                            </div>
                            <PostAttachmentItem
                              client={client}
                              manifest={item.manifest}
                            />
                          </div>
                        ))}
                    </div>
                  )}
                </div>
              )}

              {/* Typing Indicator */}
              {Object.keys(typingPeers).length > 0 && (
                <div className="shrink-0 px-4 py-1 font-mono text-[10px] text-emerald-400 border-t border-zinc-800/80 bg-[#09090b]">
                  {Object.keys(typingPeers)
                    .map((pk) => nameFor(pk))
                    .join(", ")}{" "}
                  is typing…
                </div>
              )}

              {/* PINNED BOTTOM COMPOSER (with Paste-to-Upload Images!) */}
              <form
                onSubmit={handleComposerSubmit}
                className="shrink-0 border-t border-zinc-800 p-3 space-y-2 bg-[#09090b]"
              >
                {replyingTo && (
                  <div className="flex items-center justify-between border border-zinc-800 bg-[#0e0e11] px-2.5 py-1 font-mono text-[11px] text-zinc-400">
                    <span className="truncate">
                      Replying in thread to {nameFor(replyingTo.author)}: “
                      {replyingTo.text.slice(0, 48)}”
                    </span>
                    <button
                      type="button"
                      onClick={() => setReplyingTo(null)}
                      className="text-zinc-500 hover:text-zinc-200"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                )}

                {(activeViewMode === "forum" ||
                  activeViewMode === "kanban") && (
                  <div className="flex gap-2">
                    <input
                      data-testid="input-channel-card-title"
                      type="text"
                      placeholder={
                        activeViewMode === "forum"
                          ? "Topic title..."
                          : "Task / event title..."
                      }
                      value={composerTitle}
                      onChange={(e) => setComposerTitle(e.target.value)}
                      className="flex-1 border border-zinc-800 bg-[#0e0e11] px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-500 focus:outline-none"
                    />
                    {activeViewMode === "kanban" && (
                      <select
                        value={
                          kanbanCols.includes(composerColumn)
                            ? composerColumn
                            : kanbanCols[0]
                        }
                        onChange={(e) => setComposerColumn(e.target.value)}
                        className="border border-zinc-800 bg-[#0e0e11] px-2 py-1.5 font-mono text-xs text-zinc-200"
                      >
                        {kanbanCols.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                )}

                {activeViewMode === "files" && (
                  <div className="flex items-center gap-2 font-mono text-xs">
                    <span className="text-zinc-500">Folder path:</span>
                    <input
                      type="text"
                      value={composerFolder}
                      onChange={(e) => setComposerFolder(e.target.value)}
                      placeholder="/docs"
                      className="w-40 border border-zinc-800 bg-[#0e0e11] px-2 py-1 text-xs text-emerald-300"
                    />
                  </div>
                )}

                {pendingAttachments.length > 0 && (
                  <div
                    data-testid="channel-pending-attachments"
                    className="flex flex-wrap gap-1.5"
                  >
                    {pendingAttachments.map((att) => (
                      <span
                        key={att.hash}
                        className="inline-flex items-center gap-1 border border-zinc-800 bg-[#0e0e11] px-2 py-0.5 font-mono text-[10px] text-zinc-300"
                      >
                        <Paperclip className="h-2.5 w-2.5 text-emerald-400" />
                        {att.name} ({formatBytes(att.size)})
                        <button
                          type="button"
                          onClick={() =>
                            setPendingAttachments((p) =>
                              p.filter((x) => x.hash !== att.hash),
                            )
                          }
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}

                {composerError && (
                  <div
                    data-testid="channel-composer-error"
                    className="font-mono text-[11px] text-rose-400"
                  >
                    {composerError}
                  </div>
                )}

                <div className="flex items-center gap-2">
                  <input
                    ref={fileRef}
                    data-testid="input-channel-files"
                    type="file"
                    multiple
                    onChange={(e) => void handleAttachFiles(e.target.files)}
                    className="hidden"
                  />
                  <button
                    type="button"
                    data-testid="btn-channel-attach"
                    disabled={
                      !hasPermission(myChannelPerms, Permissions.ATTACH_FILES)
                    }
                    onClick={() => fileRef.current?.click()}
                    className="border border-zinc-700 bg-zinc-900 p-2 text-zinc-300 hover:border-zinc-500 disabled:opacity-30"
                    title={
                      hasPermission(myChannelPerms, Permissions.ATTACH_FILES)
                        ? "Attach image, video, or file (or Ctrl+V paste image)"
                        : "Missing ATTACH_FILES permission"
                    }
                  >
                    <ImagePlus className="h-4 w-4 text-emerald-400" />
                  </button>
                  <input
                    data-testid="input-channel-message"
                    type="text"
                    disabled={
                      !hasPermission(myChannelPerms, Permissions.SEND_MESSAGES)
                    }
                    placeholder={
                      !hasPermission(myChannelPerms, Permissions.SEND_MESSAGES)
                        ? "You do not have permission to post in this channel"
                        : slowModeRemainingSec > 0
                          ? `Slow mode active (${slowModeRemainingSec}s remaining)...`
                          : `Message #${activeChannel.name} (Ctrl+V to paste images, #tags to categorize)...`
                    }
                    value={composerText}
                    onPaste={handleComposerPaste}
                    onChange={(e) => {
                      setComposerText(e.target.value);
                      client.publishEphemeral(
                        `eph:space:${spaceId}:${activeChannel.id}`,
                        { typing: true },
                      );
                    }}
                    className="flex-1 border border-zinc-800 bg-[#0e0e11] px-3 py-2 text-xs sm:text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-500 focus:outline-none disabled:opacity-40"
                  />
                  <button
                    type="submit"
                    data-testid="btn-send-channel-message"
                    disabled={
                      !hasPermission(
                        myChannelPerms,
                        Permissions.SEND_MESSAGES,
                      ) ||
                      slowModeRemainingSec > 0 ||
                      (!composerText.trim() && pendingAttachments.length === 0)
                    }
                    className="inline-flex items-center gap-1.5 bg-zinc-100 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-white disabled:opacity-40"
                  >
                    <Send className="h-3.5 w-3.5" />
                    Send
                  </button>
                </div>
              </form>
            </section>

            {/* FULL-HEIGHT THREAD DRAWER WITH AUTO-SCROLL & IMAGE PASTE */}
            {openThreadRoot && (
              <aside
                data-testid="thread-drawer"
                className="w-full sm:w-[360px] xl:w-[420px] shrink-0 h-full border-l border-zinc-800 bg-[#0b0b0e] flex flex-col overflow-hidden"
              >
                <div className="shrink-0 flex items-center justify-between border-b border-zinc-800 px-4 py-3">
                  <div className="min-w-0">
                    <div className="font-mono text-[10px] uppercase tracking-wider text-emerald-400">
                      Thread
                    </div>
                    <h4 className="text-xs font-semibold text-zinc-100 truncate">
                      {openThreadRoot.title ||
                        openThreadRoot.text.slice(0, 60)}
                    </h4>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      data-testid="btn-drawer-toggle-thread-membership"
                      onClick={() =>
                        toggleThreadJoined(openThreadRoot.entityId)
                      }
                      className={`inline-flex items-center gap-1 border px-2 py-1 font-mono text-[10px] ${
                        isThreadJoined(openThreadRoot.entityId)
                          ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                          : "border-zinc-700 bg-zinc-900 text-zinc-400"
                      }`}
                    >
                      {isThreadJoined(openThreadRoot.entityId) ? (
                        <>
                          <Bell className="h-3 w-3" /> Joined
                        </>
                      ) : (
                        <>
                          <BellOff className="h-3 w-3" /> Muted
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => setOpenThreadId(null)}
                      className="p-1 text-zinc-500 hover:text-zinc-100"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                {/* Root Message + Tags */}
                <div className="shrink-0 p-3.5 border-b border-zinc-800 bg-[#09090b] space-y-2">
                  {openThreadRoot.deleted ? (
                    <div
                      data-testid="deleted-tombstone"
                      className="inline-flex items-center gap-2 font-mono text-[11px] italic text-zinc-500"
                    >
                      <ShieldAlert className="h-3.5 w-3.5 text-zinc-600 shrink-0" />
                      <span>
                        {openThreadRoot.deletedReason || "Message deleted"}
                      </span>
                    </div>
                  ) : (
                    <>
                      <div className="font-mono text-[10px] text-zinc-500">
                        {nameFor(openThreadRoot.pubkey)} ·{" "}
                        {formatRelativeTime(openThreadRoot.createdAt)}
                      </div>
                      <p className="text-xs text-zinc-200 whitespace-pre-wrap">
                        {openThreadRoot.text}
                      </p>
                      {renderCardTags(openThreadRoot, "thread")}
                    </>
                  )}
                </div>

                {/* Auto-Scrolling Threaded Replies (shared recursive ThreadTree engine!) */}
                <div
                  ref={threadScroll.containerRef}
                  onScroll={threadScroll.onScroll}
                  className="flex-1 min-h-0 overflow-y-auto p-3"
                >
                  {(() => {
                    const treeNodes = channelThreadIndex.buildSubtree(
                      openThreadRoot.entityId,
                    );
                    if (treeNodes.length === 0) {
                      return (
                        <div className="p-6 text-center font-mono text-[11px] text-zinc-500">
                          No replies in this thread yet.
                        </div>
                      );
                    }
                    return (
                      <ThreadTree
                        nodes={treeNodes}
                        client={client}
                        myPubkey={pubkey}
                        activeReplyTargetId={threadNestedReplyId}
                        onStartReply={(item) =>
                          setThreadNestedReplyId(item.entityId)
                        }
                        onCancelReply={() => setThreadNestedReplyId(null)}
                        onSubmitReply={async (parent, txt, atts) => {
                          await publishChannelMessage({
                            text: txt,
                            replyTo: parent,
                            explicitThreadId: openThreadRoot.entityId,
                            attachments: atts,
                          });
                          setThreadNestedReplyId(null);
                          threadScroll.scrollToBottom("smooth");
                        }}
                        renderHeader={(item) => (
                          <div className="flex items-center gap-2 font-mono text-[10px] text-zinc-500">
                            <span className="text-zinc-200 font-sans font-semibold text-xs">
                              {nameFor(item.pubkey)}
                            </span>
                            <span>{formatRelativeTime(item.createdAt)}</span>
                          </div>
                        )}
                        renderBody={(item) => item.text}
                        getAuthorLabel={(item) => nameFor(item.pubkey)}
                        maxReplyLength={4000}
                        canDelete={(item) =>
                          item.pubkey === pubkey ||
                          hasPermission(
                            myChannelPerms,
                            Permissions.MANAGE_MESSAGES,
                          )
                        }
                        onDelete={(item) =>
                          void handleDeleteChannelMessage(item)
                        }
                        nodeTestId="thread-drawer-reply"
                      />
                    );
                  })()}
                </div>

                {/* Pinned Thread Reply Composer (with Image Paste!) */}
                <form
                  onSubmit={handleThreadReplySubmit}
                  className="shrink-0 border-t border-zinc-800 p-2.5 space-y-1.5 bg-[#09090b]"
                >
                  {threadAttachments.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {threadAttachments.map((att) => (
                        <span
                          key={att.hash}
                          className="inline-flex items-center gap-1 border border-zinc-800 bg-[#0e0e11] px-2 py-0.5 font-mono text-[10px] text-zinc-300"
                        >
                          <Paperclip className="h-2.5 w-2.5 text-emerald-400" />
                          {att.name}
                          <button
                            type="button"
                            onClick={() =>
                              setThreadAttachments((p) =>
                                p.filter((x) => x.hash !== att.hash),
                              )
                            }
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                  <div className="flex gap-1.5">
                    <input
                      ref={threadFileRef}
                      type="file"
                      multiple
                      onChange={(e) => {
                        if (e.target.files?.length) {
                          void uploadFilesToList(
                            Array.from(e.target.files),
                            setThreadAttachments,
                          );
                          e.target.value = "";
                        }
                      }}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => threadFileRef.current?.click()}
                      className="border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-zinc-300 hover:border-zinc-500"
                      title="Attach or paste image"
                    >
                      <ImagePlus className="h-3.5 w-3.5 text-emerald-400" />
                    </button>
                    <input
                      data-testid="input-thread-reply"
                      type="text"
                      placeholder="Reply in thread (Ctrl+V pastes image)..."
                      value={threadReplyText}
                      onPaste={handleThreadPaste}
                      onChange={(e) => setThreadReplyText(e.target.value)}
                      className="flex-1 border border-zinc-800 bg-[#0e0e11] px-2.5 py-1.5 text-xs text-zinc-100 focus:border-zinc-500 focus:outline-none"
                    />
                    <button
                      type="submit"
                      data-testid="btn-send-thread-reply"
                      disabled={
                        !threadReplyText.trim() &&
                        threadAttachments.length === 0
                      }
                      className="bg-zinc-100 px-3 py-1.5 font-mono text-xs font-semibold text-zinc-950 disabled:opacity-40"
                    >
                      Reply
                    </button>
                  </div>
                </form>
              </aside>
            )}
          </>
        )}
      </main>

      {/* SERVER SETTINGS, ROLES, PERMISSIONS, INVITES & PERSISTENCE MODAL */}
      {showSettings && (
        <div
          data-testid="server-settings-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4"
        >
          <div className="w-full max-w-4xl max-h-[88vh] border border-zinc-700 bg-[#0e0e11] flex flex-col overflow-hidden">
            <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Shield className="h-4 w-4 text-emerald-400" />
                <h3 className="text-sm font-semibold text-zinc-100">
                  {spaceState.name} — Governance, Permissions &amp; Persistence
                </h3>
              </div>
              <button
                type="button"
                data-testid="btn-close-server-settings"
                onClick={() => setShowSettings(false)}
                className="p-1 text-zinc-400 hover:text-zinc-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex flex-wrap border-b border-zinc-800 bg-[#09090b] px-4">
              {(
                [
                  ["roles", "Roles & Permissions"],
                  ["channels", "Channels & Slow Mode"],
                  ["members", "Members & Moderation"],
                  ["invites", "Invites"],
                  ["audit", "Causal Audit Log"],
                  ["persist", "Persist & Support"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  data-testid={`settings-tab-${id}`}
                  onClick={() => setSettingsTab(id)}
                  className={`px-3 py-2.5 font-mono text-[11px] border-b-2 transition ${
                    settingsTab === id
                      ? "border-emerald-400 text-zinc-100"
                      : "border-transparent text-zinc-500 hover:text-zinc-300"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              {settingsTab === "roles" && (
                <div className="space-y-4">
                  {hasPermission(myServerPerms, Permissions.MANAGE_ROLES) && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const rid = newRoleName
                          .trim()
                          .toLowerCase()
                          .replace(/[^a-z0-9_-]+/g, "-");
                        if (!rid) return;
                        void emitGovernance({
                          action: "role.upsert",
                          spaceId,
                          role: {
                            id: rid,
                            name: newRoleName.trim(),
                            color: "#34d399",
                            rank: newRoleRank,
                            permissions: DEFAULT_EVERYONE_PERMISSIONS,
                          },
                        });
                        setNewRoleName("");
                      }}
                      className="flex flex-wrap gap-2 border border-zinc-800 bg-[#09090b] p-3"
                    >
                      <input
                        data-testid="input-new-role-name"
                        type="text"
                        placeholder="New role name (e.g. Moderator)"
                        value={newRoleName}
                        onChange={(e) => setNewRoleName(e.target.value)}
                        className="flex-1 border border-zinc-800 bg-[#0e0e11] px-2.5 py-1.5 text-xs text-zinc-100"
                      />
                      <input
                        type="number"
                        min={1}
                        max={100}
                        value={newRoleRank}
                        onChange={(e) => setNewRoleRank(Number(e.target.value))}
                        className="w-20 border border-zinc-800 bg-[#0e0e11] px-2 py-1.5 font-mono text-xs text-zinc-100"
                        title="Role rank (higher outranks lower)"
                      />
                      <button
                        type="submit"
                        data-testid="btn-create-role"
                        className="bg-zinc-100 px-3 py-1.5 font-mono text-xs font-semibold text-zinc-950"
                      >
                        Add Role
                      </button>
                    </form>
                  )}

                  {Object.values(spaceState.roles)
                    .sort((a, b) => b.rank - a.rank)
                    .map((role: RoleConfig) => (
                      <div
                        key={role.id}
                        data-testid={`role-card-${role.id}`}
                        className="border border-zinc-800 bg-[#09090b] p-4 space-y-3"
                      >
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-semibold text-zinc-100">
                              {role.name}
                            </span>
                            <span className="font-mono text-[10px] text-zinc-500">
                              rank {role.rank}
                            </span>
                          </div>
                          {role.id !== "everyone" &&
                            hasPermission(
                              myServerPerms,
                              Permissions.MANAGE_ROLES,
                            ) && (
                              <button
                                type="button"
                                onClick={() =>
                                  void emitGovernance({
                                    action: "role.delete",
                                    spaceId,
                                    roleId: role.id,
                                  })
                                }
                                className="text-zinc-500 hover:text-rose-400"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                          {PERMISSION_LIST.map((pm) => {
                            const enabled = (role.permissions & pm.bit) !== 0;
                            return (
                              <label
                                key={pm.key}
                                className={`flex items-center gap-2 border px-2.5 py-1.5 text-[11px] cursor-pointer transition ${
                                  enabled
                                    ? "border-emerald-500/30 bg-emerald-500/10 text-zinc-100"
                                    : "border-zinc-800 bg-[#0e0e11] text-zinc-500"
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  data-testid={`perm-${role.id}-${pm.key}`}
                                  disabled={
                                    !hasPermission(
                                      myServerPerms,
                                      Permissions.MANAGE_ROLES,
                                    )
                                  }
                                  checked={enabled}
                                  onChange={() =>
                                    void emitGovernance({
                                      action: "role.upsert",
                                      spaceId,
                                      role: {
                                        ...role,
                                        permissions: togglePermission(
                                          role.permissions,
                                          pm.bit,
                                        ),
                                      },
                                    })
                                  }
                                  className="accent-emerald-400"
                                />
                                <span className="truncate">{pm.label}</span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                </div>
              )}

              {settingsTab === "channels" && (
                <div className="space-y-3">
                  {Object.values(spaceState.channels).map((ch) => (
                    <div
                      key={ch.id}
                      className="border border-zinc-800 bg-[#09090b] p-4 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div>
                        <div className="text-xs font-semibold text-zinc-100">
                          #{ch.name} ({ch.kind})
                        </div>
                        <div className="font-mono text-[10px] text-zinc-500">
                          default view: {ch.defaultView} · slow mode:{" "}
                          {ch.slowModeSeconds}s
                          {ch.kind === "voice"
                            ? ` · audience rebroadcast: ${ch.allowAudience ? "ON" : "OFF"}`
                            : ""}
                        </div>
                      </div>
                      {hasPermission(
                        myServerPerms,
                        Permissions.MANAGE_CHANNELS,
                      ) && (
                        <div className="flex flex-wrap items-center gap-2">
                          {ch.kind === "text" ? (
                            <>
                              <select
                                value={ch.defaultView}
                                onChange={(e) =>
                                  void emitGovernance({
                                    action: "channel.upsert",
                                    spaceId,
                                    channel: {
                                      ...ch,
                                      defaultView: e.target
                                        .value as ChannelViewMode,
                                    },
                                  })
                                }
                                className="border border-zinc-800 bg-[#0e0e11] px-2 py-1 font-mono text-[11px] text-zinc-200"
                              >
                                <option value="chat">Chat</option>
                                <option value="forum">Forum</option>
                                <option value="kanban">Kanban</option>
                                <option value="files">Files</option>
                              </select>
                              <input
                                type="number"
                                min={0}
                                max={3600}
                                value={ch.slowModeSeconds}
                                onChange={(e) =>
                                  void emitGovernance({
                                    action: "channel.upsert",
                                    spaceId,
                                    channel: {
                                      ...ch,
                                      slowModeSeconds: Number(e.target.value),
                                    },
                                  })
                                }
                                className="w-20 border border-zinc-800 bg-[#0e0e11] px-2 py-1 font-mono text-[11px] text-zinc-200"
                                title="Slow mode seconds"
                              />
                            </>
                          ) : (
                            <label className="inline-flex items-center gap-1.5 font-mono text-[11px] text-zinc-300">
                              <input
                                type="checkbox"
                                checked={ch.allowAudience}
                                onChange={(e) =>
                                  void emitGovernance({
                                    action: "channel.upsert",
                                    spaceId,
                                    channel: {
                                      ...ch,
                                      allowAudience: e.target.checked,
                                    },
                                  })
                                }
                                className="accent-emerald-400"
                              />
                              Allow Audience Rebroadcast
                            </label>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {settingsTab === "members" && (
                <div className="space-y-2.5">
                  {Object.values(spaceState.members).map((m) => (
                    <div
                      key={m.pubkey}
                      className="border border-zinc-800 bg-[#09090b] p-3.5 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div>
                        <div className="text-xs font-semibold text-zinc-100">
                          {nameFor(m.pubkey)}{" "}
                          <span className="font-mono text-[10px] text-zinc-500">
                            {handleFor(m.pubkey)}
                          </span>
                          {m.pubkey === spaceState.ownerPubkey && (
                            <span className="ml-2 border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[9px] text-emerald-400">
                              OWNER
                            </span>
                          )}
                          {m.banned && (
                            <span className="ml-2 border border-rose-500/30 bg-rose-500/10 px-1.5 py-0.5 font-mono text-[9px] text-rose-400">
                              BANNED
                            </span>
                          )}
                        </div>
                        <div className="font-mono text-[10px] text-zinc-500">
                          joined {formatRelativeTime(m.joinedAt)} · roles:{" "}
                          {m.roleIds.join(", ") || "@everyone"}
                        </div>
                      </div>

                      {m.pubkey !== spaceState.ownerPubkey && (
                        <div className="flex flex-wrap items-center gap-2">
                          {hasPermission(
                            myServerPerms,
                            Permissions.MANAGE_ROLES,
                          ) &&
                            Object.values(spaceState.roles)
                              .filter((r) => r.id !== "everyone")
                              .map((r) => {
                                const has = m.roleIds.includes(r.id);
                                return (
                                  <button
                                    key={r.id}
                                    type="button"
                                    onClick={() => {
                                      const next = has
                                        ? m.roleIds.filter((x) => x !== r.id)
                                        : [...m.roleIds, r.id];
                                      void emitGovernance({
                                        action: "member.set_roles",
                                        spaceId,
                                        targetPubkey: m.pubkey,
                                        roleIds: next,
                                      });
                                    }}
                                    className={`px-2 py-1 font-mono text-[10px] border ${
                                      has
                                        ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                                        : "border-zinc-800 bg-[#0e0e11] text-zinc-400"
                                    }`}
                                  >
                                    {has ? "✓ " : "+ "}
                                    {r.name}
                                  </button>
                                );
                              })}

                          {hasPermission(
                            myServerPerms,
                            Permissions.KICK_MEMBERS,
                          ) && (
                            <button
                              type="button"
                              onClick={() => void handleKickMember(m.pubkey)}
                              className="inline-flex items-center gap-1 border border-amber-500/40 bg-amber-500/10 px-2 py-1 font-mono text-[10px] text-amber-300"
                            >
                              <UserMinus className="h-3 w-3" /> Kick
                            </button>
                          )}
                          {hasPermission(
                            myServerPerms,
                            Permissions.BAN_MEMBERS,
                          ) && (
                            <button
                              type="button"
                              onClick={() =>
                                void emitGovernance({
                                  action: m.banned
                                    ? "member.unban"
                                    : "member.ban",
                                  spaceId,
                                  targetPubkey: m.pubkey,
                                })
                              }
                              className="border border-rose-500/40 bg-rose-500/10 px-2 py-1 font-mono text-[10px] text-rose-300"
                            >
                              {m.banned ? "Unban" : "Ban"}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {settingsTab === "invites" && (
                <div className="space-y-4">
                  <p className="text-xs text-zinc-400 leading-relaxed">
                    Generate a cryptographically signed{" "}
                    <code className="font-mono text-zinc-200">taii-inv1:</code>{" "}
                    invite token. For Private Servers, unchecking pre-join
                    history rotates to a fresh epoch key so newly invited
                    members cannot decrypt messages sent before they joined.
                  </p>

                  <label className="inline-flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                    <input
                      type="checkbox"
                      data-testid="checkbox-invite-history"
                      checked={inviteIncludeHistory}
                      onChange={(e) =>
                        setInviteIncludeHistory(e.target.checked)
                      }
                      className="accent-emerald-400"
                    />
                    Include historical epoch keys (allow decrypting pre-join
                    messages)
                  </label>

                  <div>
                    <button
                      type="button"
                      data-testid="btn-generate-invite"
                      onClick={() => void handleGenerateInvite()}
                      className="inline-flex items-center gap-1.5 bg-zinc-100 px-4 py-2 font-mono text-xs font-semibold text-zinc-950 hover:bg-white"
                    >
                      <KeyRound className="h-3.5 w-3.5" /> Generate Invite Token
                    </button>
                  </div>

                  {generatedInvite && (
                    <div className="border border-zinc-800 bg-[#09090b] p-3.5 space-y-2">
                      <pre
                        data-testid="generated-invite-token"
                        className="font-mono text-[11px] text-emerald-300 whitespace-pre-wrap break-all"
                      >
                        {generatedInvite}
                      </pre>
                      <button
                        type="button"
                        onClick={() => copyValue("invite", generatedInvite)}
                        className="inline-flex items-center gap-1 border border-zinc-700 bg-zinc-900 px-2.5 py-1 font-mono text-[11px] text-zinc-200"
                      >
                        {copiedText === "invite" ? (
                          <>
                            <Check className="h-3 w-3 text-emerald-400" />{" "}
                            Copied
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" /> Copy Token
                          </>
                        )}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {settingsTab === "audit" && (
                <div data-testid="server-audit-log" className="space-y-1.5">
                  {[...spaceState.auditLog].reverse().map((entry) => (
                    <div
                      key={entry.eventId}
                      className="border border-zinc-800 bg-[#09090b] px-3.5 py-2 flex items-center justify-between gap-3 font-mono text-[11px]"
                    >
                      <div className="min-w-0">
                        <span className="text-emerald-400">
                          {entry.action}
                        </span>{" "}
                        <span className="text-zinc-300">{entry.summary}</span>
                      </div>
                      <span className="text-zinc-500 shrink-0">
                        by {nameFor(entry.actorPubkey)} ·{" "}
                        {formatRelativeTime(entry.createdAt)}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {settingsTab === "persist" && (
                <div data-testid="server-persist-panel" className="space-y-4">
                  <div className="border border-zinc-800 bg-[#09090b] p-4 space-y-2">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <div className="text-xs font-semibold text-zinc-100">
                          Pin This Server in Your Browser
                        </div>
                        <p className="text-xs text-zinc-400">
                          Your browser keeps this server&apos;s topics
                          subscribed and redistributes messages &amp; files to
                          peers over WebRTC — even after Vercel&apos;s free-tier
                          rolling window evicts old history.
                        </p>
                      </div>
                      <button
                        type="button"
                        data-testid="btn-toggle-pin-server"
                        onClick={togglePinInBrowser}
                        className={`px-3 py-1.5 font-mono text-xs border shrink-0 ${
                          isPinnedInBrowser
                            ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                            : "border-zinc-700 bg-zinc-900 text-zinc-200"
                        }`}
                      >
                        {isPinnedInBrowser ? "Pinned in Browser" : "Pin Server"}
                      </button>
                    </div>
                  </div>

                  <div className="border border-zinc-800 bg-[#09090b] p-4 space-y-3">
                    <div className="flex items-center gap-2 font-mono text-xs text-emerald-400">
                      <Terminal className="h-4 w-4" />
                      Run a 24/7 Persistent Seeder Node for {spaceState.name}
                    </div>
                    <p className="text-xs text-zinc-400 leading-relaxed">
                      Paste this command on any Linux VPS, home server, or
                      Raspberry Pi to permanently archive and redistribute this
                      server&apos;s messages and media forever
                      {isPrivate
                        ? " (blind-seeded: your node stores ONLY opaque ciphertext with zero plaintext access!)."
                        : "."}
                    </p>

                    <div className="space-y-2">
                      <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                        Linux systemd Service (24/7)
                      </div>
                      <div className="relative border border-zinc-800 bg-[#0e0e11] p-3">
                        <pre
                          data-testid="server-systemd-command"
                          className="font-mono text-[11px] text-emerald-300 whitespace-pre-wrap break-all pr-16"
                        >
                          {systemdSpaceCmd}
                        </pre>
                        <button
                          type="button"
                          onClick={() =>
                            copyValue("sys-space", systemdSpaceCmd)
                          }
                          className="absolute top-2.5 right-2.5 border border-zinc-700 bg-zinc-900 px-2 py-1 font-mono text-[10px] text-zinc-200"
                        >
                          {copiedText === "sys-space" ? "Copied" : "Copy"}
                        </button>
                      </div>
                    </div>

                    <div className="space-y-2">
                      <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                        Quick Run (Any OS · Bun / Node 22+)
                      </div>
                      <div className="relative border border-zinc-800 bg-[#0e0e11] p-3">
                        <pre className="font-mono text-[11px] text-zinc-300 whitespace-pre-wrap break-all pr-16">
                          {quickSpaceCmd}
                        </pre>
                        <button
                          type="button"
                          onClick={() =>
                            copyValue("quick-space", quickSpaceCmd)
                          }
                          className="absolute top-2.5 right-2.5 border border-zinc-700 bg-zinc-900 px-2 py-1 font-mono text-[10px] text-zinc-200"
                        >
                          {copiedText === "quick-space" ? "Copied" : "Copy"}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

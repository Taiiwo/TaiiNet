"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import {
  Activity,
  ArrowRight,
  BookOpen,
  Camera,
  Check,
  CloudDownload,
  Compass,
  Copy,
  Globe,
  HardDrive,
  Hash,
  Heart,
  ImagePlus,
  KeyRound,
  Layers,
  Lock,
  MessageSquare,
  Paperclip,
  Plus,
  Radio,
  Repeat2,
  Search,
  Send,
  Settings,
  ShieldAlert,
  Terminal,
  Trash2,
  User,
  UserCheck,
  UserPlus,
  Users,
  WifiOff,
  X,
} from "lucide-react";
import {
  type BlobManifest,
  createEvent,
  createTaiiNet,
  DEFAULT_PUBLIC_WEBTORRENT_TRACKERS,
  deriveInboxTopic,
  EpochKeyRing,
  generateIdentity,
  makeEntityId,
  makeSpaceId,
  type MaterializedDoc,
  mineHandlePow,
  openFromSender,
  randomLocalId,
  sealSignedEvent,
  type SpaceVisibility,
  type TaiiNetClient,
  type TaiiNetStats,
  verifyInviteToken,
} from "taiinet";
import { AvatarBadge, PostAttachmentItem } from "@/components/BlobMedia";
import { InlineReplyComposer, ThreadTree } from "@/components/ThreadTree";

const LazyPanelFallback = () => (
  <div className="flex h-40 items-center justify-center font-mono text-xs text-zinc-500">
    Loading module…
  </div>
);

const AppSettingsModal = dynamic(
  () => import("@/components/AppSettingsModal").then((m) => m.AppSettingsModal),
  { ssr: false },
);
const ArchitecturePanel = dynamic(
  () => import("@/components/ArchitecturePanel").then((m) => m.ArchitecturePanel),
  { ssr: false, loading: LazyPanelFallback },
);
const DocsPanel = dynamic(
  () => import("@/components/DocsPanel").then((m) => m.DocsPanel),
  { ssr: false, loading: LazyPanelFallback },
);
const BrowseServersPanel = dynamic(
  () => import("@/components/BrowseServersPanel").then((m) => m.BrowseServersPanel),
  { ssr: false, loading: LazyPanelFallback },
);
const GlobalStagesPanel = dynamic(
  () => import("@/components/GlobalStagesPanel").then((m) => m.GlobalStagesPanel),
  { ssr: false, loading: LazyPanelFallback },
);
const HostingPanel = dynamic(
  () => import("@/components/HostingPanel").then((m) => m.HostingPanel),
  { ssr: false, loading: LazyPanelFallback },
);
const MessagesPanel = dynamic(
  () => import("@/components/MessagesPanel").then((m) => m.MessagesPanel),
  { ssr: false, loading: LazyPanelFallback },
);
const ServerWorkspace = dynamic(
  () => import("@/components/ServerWorkspace").then((m) => m.ServerWorkspace),
  { ssr: false, loading: LazyPanelFallback },
);
const SkillsPanel = dynamic(
  () => import("@/components/SkillsPanel").then((m) => m.SkillsPanel),
  { ssr: false, loading: LazyPanelFallback },
);
const SocialImportModal = dynamic(
  () => import("@/components/SocialImportModal").then((m) => m.SocialImportModal),
  { ssr: false },
);
import { compressAvatarFile, extractPastedFiles } from "@/lib/media";
import {
  type AppPreferences,
  applyAppPreferences,
  DEFAULT_APP_PREFERENCES,
  loadAppPreferences,
  saveAppPreferences,
} from "@/lib/preferences";
import {
  type EnvelopePayload,
  extractHashtags,
  formatBytes,
  formatRelativeTime,
  type FollowPayload,
  type HandleClaimPayload,
  isValidHandle,
  microblogSchema,
  type MicroblogSchema,
  normalizeHandle,
  type PostPayload,
  type ProfilePayload,
  type ReactionPayload,
  shortKey,
  type SpaceDirectoryPayload,
  type SpaceGovernancePayload,
  type StageAnnouncementPayload,
} from "@/lib/schema";
import { buildThreadIndex, type CoreMessageItem } from "@/lib/threads";
import {
  DEFAULT_VAULT,
  type InboxNoticePayload,
  type LocalPrivateSpaceRecord,
  parseVault,
  type UserVaultState,
  vaultStorageKey,
} from "@/lib/vault";

type FeedView =
  | { kind: "global" }
  | { kind: "following" }
  | { kind: "tag"; tag: string }
  | { kind: "user"; pubkey: string }
  | { kind: "hosting" }
  | { kind: "architecture" }
  | { kind: "docs" }
  | { kind: "skills" }
  | {
      kind: "messages";
      initialTarget?:
        | { kind: "dm"; peerPubkey: string }
        | { kind: "group"; groupId: string }
        | null;
    }
  | { kind: "stages" }
  | { kind: "browse" }
  | { kind: "server"; spaceId: string };

const HOSTING_PREFS_KEY = "taiinet:microblog:hosting-prefs:v1";

interface HostingPrefs {
  pinnedTags: string[];
  customSeeders: string[];
  maxEventsBudget: number;
  maxBlobMbBudget: number;
}

declare global {
  interface Window {
    __taiinet?: {
      client: TaiiNetClient<MicroblogSchema>;
      injectRawEvent: (raw: unknown) => Promise<boolean>;
      createForgedAndOversizedEvents: () => {
        oversized: unknown;
        forgedAuthor: unknown;
      };
      getRenderLatencyMs: () => number | null;
    };
  }
}

export function MicroblogApp() {
  const [client, setClient] = useState<TaiiNetClient<MicroblogSchema> | null>(
    null,
  );
  const [stats, setStats] = useState<TaiiNetStats | null>(null);
  const [pubkey, setPubkey] = useState<string>("");
  const [renderLatencyMs, setRenderLatencyMs] = useState<number | null>(null);
  const mountTimeRef = useRef<number>(
    typeof performance !== "undefined" ? performance.now() : 0,
  );
  const firstRenderRecordedRef = useRef(false);

  const [view, setView] = useState<FeedView>({ kind: "global" });
  const [showLandingHero, setShowLandingHero] = useState(true);
  const [posts, setPosts] = useState<MaterializedDoc<PostPayload>[]>([]);
  const [allPostsForCounts, setAllPostsForCounts] = useState<
    MaterializedDoc<PostPayload>[]
  >([]);
  const [profiles, setProfiles] = useState<MaterializedDoc<ProfilePayload>[]>(
    [],
  );
  const [handles, setHandles] = useState<MaterializedDoc<HandleClaimPayload>[]>(
    [],
  );
  const [reactions, setReactions] = useState<
    MaterializedDoc<ReactionPayload>[]
  >([]);
  const [follows, setFollows] = useState<MaterializedDoc<FollowPayload>[]>([]);
  const [publicSpaces, setPublicSpaces] = useState<
    MaterializedDoc<SpaceDirectoryPayload>[]
  >([]);
  const [stages, setStages] = useState<
    MaterializedDoc<StageAnnouncementPayload>[]
  >([]);
  const [vault, setVault] = useState<UserVaultState>(DEFAULT_VAULT);
  const processedInboxIdsRef = useRef<Set<string>>(new Set());

  // Composer state
  const [composerText, setComposerText] = useState("");
  // Expanded thread IDs, nested inline reply target, and reply sort mode (default: likes!)
  const [inlineReplyTargetId, setInlineReplyTargetId] = useState<string | null>(
    null,
  );
  const [expandedThreadIds, setExpandedThreadIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [replySortMode, setReplySortMode] = useState<"likes" | "recent">(
    "likes",
  );
  const [pendingAttachments, setPendingAttachments] = useState<BlobManifest[]>(
    [],
  );
  const [uploadingMedia, setUploadingMedia] = useState(false);
  const [composerError, setComposerError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const avatarInputRef = useRef<HTMLInputElement | null>(null);

  // Profile & Identity modals
  const [editingProfile, setEditingProfile] = useState(false);
  const [displayNameInput, setDisplayNameInput] = useState("");
  const [handleInput, setHandleInput] = useState("");
  const [bioInput, setBioInput] = useState("");
  const [avatarDraft, setAvatarDraft] = useState<BlobManifest | undefined>(
    undefined,
  );
  const [profileError, setProfileError] = useState<string | null>(null);

  const [showKeyModal, setShowKeyModal] = useState(false);
  const [showSocialImport, setShowSocialImport] = useState(false);
  const [showAppSettings, setShowAppSettings] = useState(false);
  const [appPrefs, setAppPrefs] = useState<AppPreferences>(
    DEFAULT_APP_PREFERENCES,
  );
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const viewKindRef = useRef<FeedView["kind"]>("global");
  viewKindRef.current = view.kind;
  const [searchQuery, setSearchQuery] = useState("");
  const [importKeyText, setImportKeyText] = useState("");
  const [keyStatus, setKeyStatus] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);

  // Hosting preferences
  const [pinnedTags, setPinnedTags] = useState<string[]>([]);
  const [customSeeders, setCustomSeeders] = useState<string[]>([]);
  const [maxEventsBudget, setMaxEventsBudget] = useState<number>(2500);
  const [maxBlobMbBudget, setMaxBlobMbBudget] = useState<number>(50);

  const [browserOffline, setBrowserOffline] = useState(false);

  // Load & apply Theme / Font Size / Notification preferences
  useEffect(() => {
    const loaded = loadAppPreferences();
    setAppPrefs(loaded);
    applyAppPreferences(loaded);
  }, []);

  const handleUpdateAppPrefs = (next: AppPreferences) => {
    const privacyChanged = next.privacyMode !== appPrefs.privacyMode;
    setAppPrefs(next);
    saveAppPreferences(next);
    applyAppPreferences(next);
    if (privacyChanged && typeof window !== "undefined") {
      window.location.reload();
    }
  };

  const markAllNotificationsRead = () => {
    setUnreadNotifications(0);
    updateVault((prev) => ({ ...prev, lastReadMessagesTs: Date.now() }));
  };

  // Clear unread badge automatically whenever the user opens DMs & Groups
  useEffect(() => {
    if (view.kind === "messages" && unreadNotifications > 0) {
      markAllNotificationsRead();
    }
  }, [view.kind, unreadNotifications]);

  // Initialize TaiiNet client (auto-connects to `/api/taiinet` on Vercel or `?relay=`)
  useEffect(() => {
    let active = true;
    let instance: TaiiNetClient<MicroblogSchema> | null = null;

    const params = new URLSearchParams(window.location.search);
    const relayParam =
      params.get("relay") ?? process.env.NEXT_PUBLIC_TAIINET_RELAY;
    const dbName = params.get("db") ?? "taiinet-microblog-v1";
    const iceTimeoutMs = params.get("iceTimeoutMs")
      ? Number(params.get("iceTimeoutMs"))
      : 8000;
    const loadedPrefs = loadAppPreferences();
    const privacyMode =
      params.get("privacyMode") === "relay-only"
        ? "relay-only"
        : loadedPrefs.privacyMode;
    const disableWebRTC =
      params.get("disableWebRTC") === "1" || privacyMode === "relay-only";
    const enablePublicTrackers =
      privacyMode !== "relay-only" &&
      (params.get("publicTrackers") === "1" ||
        (!relayParam &&
          !window.location.hostname.startsWith("127.") &&
          window.location.hostname !== "localhost"));

    setBrowserOffline(!navigator.onLine);

    void (async () => {
      const defaultRelays = relayParam
        ? relayParam
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : ["/api/taiinet"];

      const c = await createTaiiNet({
        schema: microblogSchema,
        dbName,
        relays: defaultRelays,
        publicTrackers: enablePublicTrackers
          ? DEFAULT_PUBLIC_WEBTORRENT_TRACKERS
          : [],
        trackerNamespace: `taiinet-v1:${window.location.host}`,
        rollingWindow: {
          maxEvents: 2500,
          maxBlobBytes: 50 * 1024 * 1024,
        },
        iceTimeoutMs,
        disableWebRTC,
        privacyMode,
        reconnectMs: 1000,
      });

      if (!active) {
        await c.close();
        return;
      }

      const savedPrefsRaw = await c.getStorage().getMeta(HOSTING_PREFS_KEY);
      if (savedPrefsRaw) {
        try {
          const prefs = JSON.parse(savedPrefsRaw) as Partial<HostingPrefs>;
          if (Array.isArray(prefs.pinnedTags)) setPinnedTags(prefs.pinnedTags);
          if (Array.isArray(prefs.customSeeders)) {
            setCustomSeeders(prefs.customSeeders);
            for (const url of prefs.customSeeders) {
              c.addRelay(url);
            }
          }
          const evBudget =
            typeof prefs.maxEventsBudget === "number"
              ? prefs.maxEventsBudget
              : 2500;
          const blBudget =
            typeof prefs.maxBlobMbBudget === "number"
              ? prefs.maxBlobMbBudget
              : 50;
          setMaxEventsBudget(evBudget);
          setMaxBlobMbBudget(blBudget);
          await c.setRollingWindowPolicy({
            ...(evBudget > 0 ? { maxEvents: evBudget } : {}),
            maxBlobBytes: blBudget * 1024 * 1024,
          });
        } catch {}
      }

      instance = c;
      setClient(c);
      setPubkey(c.getIdentity().pubkey);

      c.onStats((s) => {
        if (active) setStats(s);
      });

      window.__taiinet = {
        client: c,
        injectRawEvent: async (raw: unknown) => {
          const accepted = await c.ingestUntrustedEvent(raw);
          try {
            c.getMesh().publishEvent(raw as any);
          } catch {}
          return accepted;
        },
        createForgedAndOversizedEvents: () => {
          const attacker = generateIdentity();
          const victimPubkey = c.getIdentity().pubkey;
          const oversized = createEvent(attacker, {
            collection: "posts",
            kind: "put",
            entityId: makeEntityId(attacker.pubkey, "too-long"),
            indexes: ["idx:posts:*"],
            payload: {
              author: attacker.pubkey,
              text: "X".repeat(281),
              tags: [],
            },
          });
          const forgedAuthor = createEvent(attacker, {
            collection: "posts",
            kind: "put",
            entityId: makeEntityId(victimPubkey, "forged-victim"),
            indexes: ["idx:posts:*", `idx:posts:author:${victimPubkey}`],
            payload: {
              author: victimPubkey,
              text: "Forged impersonation post!",
              tags: [],
            },
          });
          return { oversized, forgedAuthor };
        },
        getRenderLatencyMs: () => renderLatencyMs,
      };
    })();

    const onOnline = () => {
      setBrowserOffline(false);
      instance?.setOffline(false);
    };
    const onOffline = () => {
      setBrowserOffline(true);
      instance?.setOffline(true);
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);

    return () => {
      active = false;
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      void instance?.close();
    };
  }, []);

  const saveHostingPrefs = async (next: HostingPrefs) => {
    if (!client) return;
    await client.getStorage().setMeta(HOSTING_PREFS_KEY, JSON.stringify(next));
  };

  // Subscribe to supporting collections + pinned tags
  useEffect(() => {
    if (!client) return;

    const unsubProfiles = client
      .collection("profiles")
      .watch({}, { sort: { updatedAt: -1 } }, setProfiles);

    const unsubHandles = client.collection("handles").watch({}, setHandles);

    const unsubReactions = client
      .collection("reactions")
      .watch({}, setReactions);

    const unsubFollows = client.collection("follows").watch({}, setFollows);

    const unsubSpaces = client
      .collection("spaces")
      .watch({}, { sort: { createdAt: -1 } }, setPublicSpaces);

    const unsubStages = client
      .collection("stages")
      .watch({}, { sort: { createdAt: -1 } }, setStages);

    const unsubAllPosts = client
      .collection("posts")
      .watch({}, { sort: { createdAt: -1 }, includeDeleted: true }, (docs) => {
        setAllPostsForCounts(docs);
        if (!firstRenderRecordedRef.current) {
          firstRenderRecordedRef.current = true;
          const elapsed = Math.round(performance.now() - mountTimeRef.current);
          setRenderLatencyMs(elapsed);
          if (window.__taiinet) {
            window.__taiinet.getRenderLatencyMs = () => elapsed;
          }
        }
      });

    return () => {
      unsubProfiles();
      unsubHandles();
      unsubReactions();
      unsubFollows();
      unsubSpaces();
      unsubStages();
      unsubAllPosts();
    };
  }, [client]);

  // Load local encrypted-keyring & server vault for current identity
  useEffect(() => {
    if (!client || !pubkey) return;
    let active = true;
    void (async () => {
      const raw = await client.getStorage().getMeta(vaultStorageKey(pubkey));
      if (active) setVault(parseVault(raw));
    })();
    return () => {
      active = false;
    };
  }, [client, pubkey]);

  const updateVault = (updater: (prev: UserVaultState) => UserVaultState) => {
    setVault((prev) => {
      const next = updater(prev);
      if (client && pubkey) {
        void client
          .getStorage()
          .setMeta(vaultStorageKey(pubkey), JSON.stringify(next));
      }
      return next;
    });
  };

  // Watch our opaque encrypted inbox for DM pings, Group Chat invites & Epoch Key Rotations!
  useEffect(() => {
    if (!client || !pubkey) return;
    const inboxFull = deriveInboxTopic(pubkey);
    const inboxShort = inboxFull.replace(/^idx:envelopes:topic:/, "");

    const unsub = client
      .collection("envelopes")
      .watch({ topic: inboxShort }, { sort: { createdAt: 1 } }, (docs) => {
        const identity = client.getIdentity();
        for (const doc of docs as MaterializedDoc<EnvelopePayload>[]) {
          if (processedInboxIdsRef.current.has(doc.entityId)) continue;
          processedInboxIdsRef.current.add(doc.entityId);
          if (doc.kind !== "box" || !doc.box) continue;
          try {
            const opened = openFromSender<InboxNoticePayload>(
              identity,
              doc.box,
            );
            const notice = opened.payload;
            const isUnread =
              viewKindRef.current !== "messages" &&
              doc.createdAt > (vault.lastReadMessagesTs ?? 0) &&
              opened.senderPubkey !== pubkey;
            if (isUnread) {
              setUnreadNotifications((c) => c + 1);
            }
            if (notice.kind === "dm_ping") {
              updateVault((prev) =>
                prev.dmPeers.includes(opened.senderPubkey)
                  ? prev
                  : { ...prev, dmPeers: [opened.senderPubkey, ...prev.dmPeers] },
              );
            } else if (
              (notice.kind === "group_invite" ||
                notice.kind === "group_epoch_rotate") &&
              notice.group
            ) {
              const incoming = notice.group;
              updateVault((prev) => {
                const existing = prev.groupChats[incoming.groupId];
                let mergedKeyring = incoming.keyring;
                if (existing) {
                  const ring = EpochKeyRing.fromJSON(existing.keyring);
                  ring.merge(incoming.keyring);
                  mergedKeyring = ring.toJSON();
                }
                return {
                  ...prev,
                  groupChats: {
                    ...prev.groupChats,
                    [incoming.groupId]: { ...incoming, keyring: mergedKeyring },
                  },
                };
              });
            } else if (
              (notice.kind === "space_invite" ||
                notice.kind === "space_epoch_rotate") &&
              notice.space
            ) {
              const incoming = notice.space;
              updateVault((prev) => {
                const existing = prev.privateSpaces[incoming.spaceId];
                let mergedKeyring = incoming.keyring;
                if (existing) {
                  const ring = EpochKeyRing.fromJSON(existing.keyring);
                  ring.merge(incoming.keyring);
                  mergedKeyring = ring.toJSON();
                }
                return {
                  ...prev,
                  privateSpaces: {
                    ...prev.privateSpaces,
                    [incoming.spaceId]: { ...incoming, keyring: mergedKeyring },
                  },
                };
              });
            }
          } catch {
            // Box not addressed to us or invalid signature
          }
        }
      });

    return unsub;
  }, [client, pubkey]);

  // Listen for live zero-storage DM/Group notification pings
  useEffect(() => {
    if (!client || !pubkey) return;
    const topic = `eph:notify:${pubkey}`;
    client.getMesh().subscribe([topic]);
    const unsub = client.onEphemeral(topic, (msg) => {
      if (msg.pubkey === pubkey) return;
      if (viewKindRef.current !== "messages") {
        setUnreadNotifications((c) => c + 1);
      }
    });
    return () => {
      unsub();
      client.getMesh().unsubscribe([topic]);
    };
  }, [client, pubkey]);

  // Keep browser-pinned servers subscribed on the mesh for continuous persistence & P2P redistribution
  useEffect(() => {
    if (!client || vault.pinnedSpaceIds.length === 0) return;
    const topics: string[] = [];
    for (const sid of vault.pinnedSpaceIds) {
      const priv = vault.privateSpaces[sid];
      if (priv) {
        topics.push(`idx:envelopes:topic:${priv.keyring.topicId}`);
      } else {
        topics.push(
          `idx:space_governance:spaceId:${sid}`,
          `idx:channel_messages:spaceId:${sid}`,
          `idx:channel_card_state:spaceId:${sid}`,
        );
      }
    }
    client.getMesh().subscribe(topics);
    return () => {
      client.getMesh().unsubscribe(topics);
    };
  }, [client, vault.pinnedSpaceIds, vault.privateSpaces]);

  useEffect(() => {
    if (!client || pinnedTags.length === 0) return;
    const topics = pinnedTags.map((t) => `idx:posts:tags:${t}`);
    client.getMesh().subscribe(topics);
    return () => {
      client.getMesh().unsubscribe(topics);
    };
  }, [client, pinnedTags]);

  const myFollowingPubkeys = useMemo(() => {
    return follows
      .filter((f) => f.pubkey === pubkey)
      .map((f) => f.targetPubkey);
  }, [follows, pubkey]);

  // Active feed watcher proving orthogonal index routing
  useEffect(() => {
    if (
      !client ||
      view.kind === "hosting" ||
      view.kind === "architecture" ||
      view.kind === "docs" ||
      view.kind === "skills" ||
      view.kind === "messages" ||
      view.kind === "stages" ||
      view.kind === "browse" ||
      view.kind === "server"
    ) {
      return;
    }

    if (view.kind === "global") {
      return client
        .collection("posts")
        .watch({}, { sort: { createdAt: -1 } }, setPosts);
    }

    if (view.kind === "tag") {
      return client
        .collection("posts")
        .watch(
          { tags: { $contains: view.tag } },
          { sort: { createdAt: -1 } },
          setPosts,
        );
    }

    if (view.kind === "user") {
      return client
        .collection("posts")
        .watch({ author: view.pubkey }, { sort: { createdAt: -1 } }, setPosts);
    }

    if (view.kind === "following") {
      const authors = Array.from(
        new Set([pubkey, ...myFollowingPubkeys]),
      ).filter(Boolean);
      if (authors.length === 0) {
        setPosts([]);
        return;
      }
      return client
        .collection("posts")
        .watch(
          { author: { $in: authors } },
          { sort: { createdAt: -1 } },
          setPosts,
        );
    }
  }, [client, view, pubkey, myFollowingPubkeys]);

  const profileMap = useMemo(() => {
    const map = new Map<string, MaterializedDoc<ProfilePayload>>();
    for (const p of profiles) {
      map.set(p.pubkey, p);
    }
    return map;
  }, [profiles]);

  const handleOwnerMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const h of handles) {
      map.set(h.handle, h.owner);
    }
    return map;
  }, [handles]);

  const verifiedHandleByPubkey = useMemo(() => {
    const map = new Map<string, string>();
    for (const h of handles) {
      map.set(h.owner, h.handle);
    }
    return map;
  }, [handles]);

  const myProfile = profileMap.get(pubkey) ?? null;
  const myVerifiedHandle =
    verifiedHandleByPubkey.get(pubkey) ?? myProfile?.handle ?? "";

  useEffect(() => {
    if (myProfile && !editingProfile) {
      setDisplayNameInput(myProfile.displayName);
      setHandleInput(myVerifiedHandle || myProfile.handle);
      setBioInput(myProfile.bio);
      setAvatarDraft(myProfile.avatar);
    }
  }, [myProfile, myVerifiedHandle, editingProfile]);

  const reactionSummary = useMemo(() => {
    const likes = new Map<string, Set<string>>();
    const reposts = new Map<string, Set<string>>();
    for (const r of reactions) {
      const bucket = r.kind === "like" ? likes : reposts;
      let set = bucket.get(r.targetId);
      if (!set) {
        set = new Set();
        bucket.set(r.targetId, set);
      }
      set.add(r.pubkey);
    }
    return { likes, reposts };
  }, [reactions]);

  // Unified causal thread index shared with Server Channels (preserves deleted tombstones!)
  const postThreadIndex = useMemo(() => {
    const items: (MaterializedDoc<PostPayload> & CoreMessageItem)[] =
      allPostsForCounts.map((p) => ({
        ...p,
        tags: p.tags ?? [],
        deletedReason: p.deleted ? "Message deleted" : undefined,
      }));
    return buildThreadIndex(items);
  }, [allPostsForCounts]);

  const toggleThreadExpanded = (entityId: string) => {
    setExpandedThreadIds((prev) => {
      const next = new Set(prev);
      if (next.has(entityId)) next.delete(entityId);
      else next.add(entityId);
      return next;
    });
  };

  const trendingTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of allPostsForCounts) {
      if (p.deleted) continue;
      for (const tag of p.tags ?? []) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10);
  }, [allPostsForCounts]);

  const handleAttachFiles = async (fileList: FileList | null) => {
    if (!client || !fileList || fileList.length === 0) return;
    setUploadingMedia(true);
    setComposerError(null);
    try {
      const uploaded: BlobManifest[] = [];
      for (const file of Array.from(fileList).slice(0, 4)) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const manifest = await client.putBlob(bytes, {
          name: file.name,
          mimeType: file.type || "application/octet-stream",
        });
        uploaded.push(manifest);
      }
      setPendingAttachments((prev) => [...prev, ...uploaded].slice(0, 4));
    } catch (err) {
      setComposerError(
        err instanceof Error ? err.message : "Failed to attach file",
      );
    } finally {
      setUploadingMedia(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleAvatarSelected = async (fileList: FileList | null) => {
    if (!client || !fileList || fileList.length === 0) return;
    setProfileError(null);
    try {
      const file = fileList[0]!;
      const compressed = await compressAvatarFile(file);
      const manifest = await client.putBlob(compressed.bytes, {
        name: compressed.name,
        mimeType: compressed.mimeType,
        maxBytes: 2 * 1024 * 1024,
      });
      setAvatarDraft(manifest);
    } catch (err) {
      setProfileError(
        err instanceof Error ? err.message : "Failed to process avatar",
      );
    } finally {
      if (avatarInputRef.current) avatarInputRef.current.value = "";
    }
  };

  const handlePublish = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!client) return;
    const text = composerText.trim();
    if (!text && pendingAttachments.length === 0) return;
    const effectiveText = text || `Shared ${pendingAttachments[0]!.name}`;
    if (effectiveText.length > 280) {
      setComposerError("Post must be 280 characters or fewer.");
      return;
    }

    setComposerError(null);
    const currentAttachments = pendingAttachments;
    setComposerText("");
    setPendingAttachments([]);

    try {
      const tags = extractHashtags(effectiveText);
      await client.collection("posts").put({
        author: client.getIdentity().pubkey,
        text: effectiveText,
        tags,
        ...(currentAttachments.length > 0
          ? { attachments: currentAttachments }
          : {}),
      });
    } catch (err) {
      setComposerText(text);
      setPendingAttachments(currentAttachments);
      setComposerError(err instanceof Error ? err.message : String(err));
    }
  };

  /** Publishes an inline reply anchored to its exact parent (`replyTo`) and root (`threadId`). */
  const handlePublishInlineReply = async (
    parent: CoreMessageItem,
    text: string,
    attachments: BlobManifest[],
    expandRootId?: string,
  ) => {
    if (!client) return;
    const tags = extractHashtags(text);
    const rootThreadId = postThreadIndex.resolveRootId(parent);
    await client.collection("posts").put({
      author: client.getIdentity().pubkey,
      text,
      tags,
      replyTo: parent.entityId,
      threadId: rootThreadId,
      ...(attachments.length > 0 ? { attachments } : {}),
    });
    setInlineReplyTargetId(null);
    setExpandedThreadIds((prev) => {
      const next = new Set(prev);
      next.add(expandRootId ?? parent.entityId);
      return next;
    });
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!client) return;
    setProfileError(null);

    const rawHandle = handleInput.trim();
    let finalHandle = myVerifiedHandle;

    if (rawHandle.length > 0) {
      const normalized = normalizeHandle(rawHandle);
      if (!isValidHandle(normalized)) {
        setProfileError(
          "Handle must be 2–32 characters using letters, numbers, or underscores.",
        );
        return;
      }

      const existingClaim = await client.collection("handles").get(normalized);
      const ownerInMap = handleOwnerMap.get(normalized);
      const currentOwner = existingClaim?.owner ?? ownerInMap ?? null;

      if (currentOwner && currentOwner !== pubkey) {
        setProfileError(
          `"@${normalized}" is already in use. Please choose a different handle.`,
        );
        return;
      }

      if (myVerifiedHandle && myVerifiedHandle !== normalized) {
        await client
          .collection("handles")
          .delete(myVerifiedHandle)
          .catch(() => {});
      }

      if (currentOwner !== pubkey) {
        const powNonce = mineHandlePow(normalized, pubkey, 12);
        await client
          .collection("handles")
          .put(
            { handle: normalized, owner: pubkey, powNonce },
            { entityId: normalized },
          );
      }
      finalHandle = normalized;
    }

    await client.collection("profiles").put({
      displayName: displayNameInput.trim() || `User ${shortKey(pubkey)}`,
      handle: finalHandle || pubkey.slice(0, 8),
      bio: bioInput.trim(),
      ...(avatarDraft ? { avatar: avatarDraft } : {}),
    });
    setEditingProfile(false);
  };

  const handleToggleReaction = async (
    targetId: string,
    kind: "like" | "repost",
  ) => {
    if (!client) return;
    const bucket =
      kind === "like" ? reactionSummary.likes : reactionSummary.reposts;
    const already = bucket.get(targetId)?.has(pubkey) ?? false;
    const existing = reactions.find(
      (r) => r.targetId === targetId && r.pubkey === pubkey && r.kind === kind,
    );

    if (already && existing) {
      await client.collection("reactions").delete(existing.entityId);
    } else {
      await client.collection("reactions").put({ targetId, kind });
    }
  };

  const handleDeletePost = async (entityId: string) => {
    if (!client) return;
    await client.collection("posts").delete(entityId);
  };

  const handleToggleFollow = async (targetPubkey: string) => {
    if (!client || targetPubkey === pubkey) return;
    const existing = follows.find(
      (f) => f.pubkey === pubkey && f.targetPubkey === targetPubkey,
    );
    if (existing) {
      await client.collection("follows").delete(existing.entityId);
    } else {
      await client.collection("follows").put({ targetPubkey });
    }
  };

  const handleCopyRecoveryKey = async () => {
    if (!client) return;
    await navigator.clipboard
      ?.writeText(client.exportRecoveryKey())
      .catch(() => {});
    setCopiedKey(true);
    setTimeout(() => setCopiedKey(false), 1800);
  };

  const handleImportKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!client) return;
    try {
      const id = await client.importRecoveryKey(importKeyText);
      setPubkey(id.pubkey);
      setImportKeyText("");
      setKeyStatus("Identity imported successfully.");
      setTimeout(() => setKeyStatus(null), 2500);
    } catch (err) {
      setKeyStatus(
        err instanceof Error ? err.message : "Invalid recovery key",
      );
    }
  };

  const handleAddPinnedTag = (tag: string) => {
    if (pinnedTags.includes(tag)) return;
    const next = [...pinnedTags, tag];
    setPinnedTags(next);
    void saveHostingPrefs({
      pinnedTags: next,
      customSeeders,
      maxEventsBudget,
      maxBlobMbBudget,
    });
  };

  const handleRemovePinnedTag = (tag: string) => {
    const next = pinnedTags.filter((t) => t !== tag);
    setPinnedTags(next);
    void saveHostingPrefs({
      pinnedTags: next,
      customSeeders,
      maxEventsBudget,
      maxBlobMbBudget,
    });
  };

  const handleAddCustomSeeder = (url: string) => {
    if (!client || customSeeders.includes(url)) return;
    const next = [...customSeeders, url];
    setCustomSeeders(next);
    client.addRelay(url);
    void saveHostingPrefs({
      pinnedTags,
      customSeeders: next,
      maxEventsBudget,
      maxBlobMbBudget,
    });
  };

  const handleRemoveCustomSeeder = (url: string) => {
    if (!client) return;
    const next = customSeeders.filter((u) => u !== url);
    setCustomSeeders(next);
    client.removeRelay(url);
    void saveHostingPrefs({
      pinnedTags,
      customSeeders: next,
      maxEventsBudget,
      maxBlobMbBudget,
    });
  };

  const handleUpdateBrowserBudget = (maxEvents: number, maxBlobMb: number) => {
    setMaxEventsBudget(maxEvents);
    setMaxBlobMbBudget(maxBlobMb);
    void client?.setRollingWindowPolicy({
      ...(maxEvents > 0 ? { maxEvents } : {}),
      maxBlobBytes: maxBlobMb * 1024 * 1024,
    });
    void saveHostingPrefs({
      pinnedTags,
      customSeeders,
      maxEventsBudget: maxEvents,
      maxBlobMbBudget: maxBlobMb,
    });
  };

  useEffect(() => {
    if (!client) return;
    const q = searchQuery.trim().toLowerCase();
    if (!q) return;
    const extraTopics: string[] = [];
    if (q.startsWith("#") && q.length > 1) {
      extraTopics.push(`idx:posts:tags:${q.slice(1)}`);
    } else if (q.startsWith("@") && q.length > 1) {
      const targetPubkey = handleOwnerMap.get(q.slice(1));
      if (targetPubkey) {
        extraTopics.push(`idx:posts:author:${targetPubkey}`);
      }
    }
    if (extraTopics.length === 0) return;
    client.getMesh().subscribe(extraTopics);
    return () => {
      client.getMesh().unsubscribe(extraTopics);
    };
  }, [client, searchQuery, handleOwnerMap]);

  const normalizedSearch = searchQuery.trim().toLowerCase();

  const matchingProfiles = useMemo(() => {
    if (!normalizedSearch) return [];
    const term = normalizedSearch.replace(/^@/, "");
    return profiles
      .filter((p) => {
        const claimed = verifiedHandleByPubkey.get(p.pubkey) ?? p.handle ?? "";
        return (
          p.displayName.toLowerCase().includes(term) ||
          claimed.toLowerCase().includes(term) ||
          (p.bio ?? "").toLowerCase().includes(term)
        );
      })
      .slice(0, 6);
  }, [normalizedSearch, profiles, verifiedHandleByPubkey]);

  const topLevelPosts = useMemo(() => {
    if (normalizedSearch) {
      const tagTerm = normalizedSearch.startsWith("#")
        ? normalizedSearch.slice(1)
        : null;
      const userTerm = normalizedSearch.startsWith("@")
        ? normalizedSearch.slice(1)
        : null;

      return allPostsForCounts.filter((p) => {
        if (p.deleted) return false;
        const prof = profileMap.get(p.pubkey);
        const handle = (
          verifiedHandleByPubkey.get(p.pubkey) ??
          prof?.handle ??
          ""
        ).toLowerCase();
        const displayName = (prof?.displayName ?? "").toLowerCase();

        if (tagTerm) {
          return (p.tags ?? []).some((t) => t.toLowerCase().includes(tagTerm));
        }
        if (userTerm) {
          return handle.includes(userTerm) || displayName.includes(userTerm);
        }
        return (
          p.text.toLowerCase().includes(normalizedSearch) ||
          (p.tags ?? []).some((t) =>
            t.toLowerCase().includes(normalizedSearch),
          ) ||
          handle.includes(normalizedSearch) ||
          displayName.includes(normalizedSearch)
        );
      });
    }

    // Replies ALSO appear in the feed as quote-style posts (with their parent quoted!)
    // in addition to appearing inside their parent's threaded view on click.
    return posts.filter((p) => !p.deleted);
  }, [
    posts,
    allPostsForCounts,
    normalizedSearch,
    profileMap,
    verifiedHandleByPubkey,
  ]);

  const renderPostText = (text: string) => {
    const parts = text.split(/(#[a-zA-Z0-9_-]{1,40})/g);
    return parts.map((part, idx) => {
      if (part.startsWith("#") && part.length > 1) {
        const tag = part.slice(1).toLowerCase();
        return (
          <button
            key={idx}
            type="button"
            onClick={() => setView({ kind: "tag", tag })}
            className="font-mono text-[13px] text-emerald-400 hover:text-emerald-300 hover:underline"
          >
            {part}
          </button>
        );
      }
      return <React.Fragment key={idx}>{part}</React.Fragment>;
    });
  };

  const renderAuthorHeader = (
    authorPubkey: string,
    createdAt: number,
    small = false,
  ) => {
    const prof = profileMap.get(authorPubkey);
    const name = prof?.displayName || `Peer ${shortKey(authorPubkey)}`;
    const claimedHandle = verifiedHandleByPubkey.get(authorPubkey);
    const handle = claimedHandle
      ? `@${claimedHandle}`
      : `@${authorPubkey.slice(0, 8)}`;

    return (
      <div className="flex items-center gap-2.5 min-w-0">
        <button
          type="button"
          onClick={() => setView({ kind: "user", pubkey: authorPubkey })}
          className="shrink-0"
        >
          <AvatarBadge
            client={client}
            manifest={prof?.avatar}
            name={name}
            size={small ? "sm" : "md"}
          />
        </button>
        <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
          <button
            type="button"
            onClick={() => setView({ kind: "user", pubkey: authorPubkey })}
            className="text-sm font-medium text-zinc-100 hover:text-white truncate"
          >
            {name}
          </button>
          <button
            type="button"
            onClick={() => setView({ kind: "user", pubkey: authorPubkey })}
            className="font-mono text-xs text-zinc-500 hover:text-zinc-300 truncate"
          >
            {handle}
          </button>
          <span className="text-xs text-zinc-700">·</span>
          <span className="font-mono text-[11px] text-zinc-500 whitespace-nowrap">
            {formatRelativeTime(createdAt)}
          </span>
        </div>
      </div>
    );
  };

  const totalConnectedSeeders = (stats?.wsRelays ?? 0) + (stats?.httpRelays ?? 0);
  const isFeedView =
    view.kind === "global" ||
    view.kind === "following" ||
    view.kind === "tag" ||
    view.kind === "user";

  const liveGlobalStagesCount = useMemo(
    () => stages.filter((s) => s.scope === "global" && s.status === "live").length,
    [stages],
  );

  const publicSpaceMap = useMemo(() => {
    const map = new Map<string, MaterializedDoc<SpaceDirectoryPayload>>();
    for (const s of publicSpaces) map.set(s.spaceId, s);
    return map;
  }, [publicSpaces]);

  const handleCreateSpace = async (opts: {
    name: string;
    description: string;
    visibility: SpaceVisibility;
  }) => {
    if (!client || !pubkey) return;
    const spaceId = makeSpaceId(pubkey, `srv-${randomLocalId(6)}`);

    if (opts.visibility === "private") {
      const ring = EpochKeyRing.create(spaceId);
      const govPayload: SpaceGovernancePayload = {
        spaceId,
        action: "space.create",
        data: {
          action: "space.create",
          spaceId,
          name: opts.name,
          description: opts.description,
          visibility: "private",
          opaqueTopicId: ring.topicId,
        },
      };
      const inner = createEvent(client.getIdentity(), {
        collection: "space_governance",
        kind: "event",
        entityId: makeEntityId(pubkey, `gov-${randomLocalId(6)}`),
        indexes: [ring.topicId],
        payload: govPayload,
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

      const rec: LocalPrivateSpaceRecord = {
        spaceId,
        name: opts.name,
        keyring: ring.toJSON(),
        joinedAt: Date.now(),
      };
      updateVault((prev) => ({
        ...prev,
        privateSpaces: { ...prev.privateSpaces, [spaceId]: rec },
        pinnedSpaceIds: Array.from(new Set([...prev.pinnedSpaceIds, spaceId])),
      }));
      setView({ kind: "server", spaceId });
      return;
    }

    // Public Server: publish to directory + emit causal genesis governance event
    await client.collection("spaces").put(
      {
        spaceId,
        name: opts.name,
        description: opts.description,
        visibility: "public",
        owner: pubkey,
      },
      { localId: spaceId },
    );

    await client.collection("space_governance").put({
      spaceId,
      action: "space.create",
      data: {
        action: "space.create",
        spaceId,
        name: opts.name,
        description: opts.description,
        visibility: "public",
      },
    });

    updateVault((prev) => ({
      ...prev,
      joinedPublicSpaces: Array.from(new Set([...prev.joinedPublicSpaces, spaceId])),
      pinnedSpaceIds: Array.from(new Set([...prev.pinnedSpaceIds, spaceId])),
    }));
    setView({ kind: "server", spaceId });
  };

  const handleJoinPublicSpace = async (spaceId: string) => {
    if (!client) return;
    await client.collection("space_governance").put({
      spaceId,
      action: "member.join",
      data: { action: "member.join", spaceId },
    });
    updateVault((prev) => ({
      ...prev,
      joinedPublicSpaces: Array.from(new Set([...prev.joinedPublicSpaces, spaceId])),
    }));
    setView({ kind: "server", spaceId });
  };

  const handleJoinPrivateInvite = async (token: string) => {
    if (!client) return;
    const payload = verifyInviteToken(token);
    if (payload.kind !== "space") {
      throw new Error("Invite token is not a server invite.");
    }
    if (payload.keyring) {
      const rec: LocalPrivateSpaceRecord = {
        spaceId: payload.targetId,
        name: payload.name,
        keyring: payload.keyring,
        joinedAt: Date.now(),
      };
      updateVault((prev) => ({
        ...prev,
        privateSpaces: { ...prev.privateSpaces, [payload.targetId]: rec },
      }));
    } else {
      updateVault((prev) => ({
        ...prev,
        joinedPublicSpaces: Array.from(
          new Set([...prev.joinedPublicSpaces, payload.targetId]),
        ),
      }));
    }
    setView({ kind: "server", spaceId: payload.targetId });
  };

  const myDisplayName =
    myProfile?.displayName || (pubkey ? `Peer ${shortKey(pubkey)}` : "Peer");

  return (
    <div className="min-h-screen bg-[#09090b] text-zinc-100">
      {/* TOP INFRASTRUCTURE NAVIGATION BAR */}
      <header className="sticky top-0 z-30 border-b border-zinc-800 bg-[#09090b]/95 backdrop-blur">
        <div className="w-full px-4 h-14 flex items-center justify-between gap-4">
          {/* Brand Wordmark */}
          <div className="flex items-center gap-5 min-w-0">
            <button
              type="button"
              onClick={() => setView({ kind: "global" })}
              className="flex items-center gap-2.5 shrink-0 group"
            >
              <div className="h-7 w-7 bg-zinc-100 text-zinc-950 flex items-center justify-center">
                <Radio className="h-4 w-4" />
              </div>
              <div className="flex items-baseline gap-2">
                <span className="font-mono text-sm font-bold tracking-[0.14em] text-zinc-100">
                  TAIINET
                </span>
                <span className="hidden sm:inline font-mono text-[10px] text-emerald-400 border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5">
                  v0.2
                </span>
              </div>
            </button>

            {/* Primary Sections */}
            <nav className="flex items-center gap-1 overflow-x-auto">
              <button
                type="button"
                data-testid="nav-live-network"
                onClick={() => setView({ kind: "global" })}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 font-mono text-xs transition whitespace-nowrap ${
                  isFeedView
                    ? "bg-zinc-900 text-zinc-100 border border-zinc-700"
                    : "text-zinc-400 hover:text-zinc-100 border border-transparent"
                }`}
              >
                <Globe className="h-3.5 w-3.5" />
                Live Network
              </button>
              <button
                type="button"
                data-testid="nav-messages"
                onClick={() => {
                  markAllNotificationsRead();
                  setView({ kind: "messages" });
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 font-mono text-xs transition whitespace-nowrap ${
                  view.kind === "messages"
                    ? "bg-zinc-900 text-zinc-100 border border-zinc-700"
                    : "text-zinc-400 hover:text-zinc-100 border border-transparent"
                }`}
              >
                <MessageSquare className="h-3.5 w-3.5" />
                DMs &amp; Groups
                {appPrefs.notificationsEnabled && unreadNotifications > 0 && (
                  <span className="bg-emerald-500/20 text-emerald-300 px-1 text-[10px]">
                    {unreadNotifications}
                  </span>
                )}
              </button>
              <button
                type="button"
                data-testid="nav-stages"
                onClick={() => setView({ kind: "stages" })}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 font-mono text-xs transition whitespace-nowrap ${
                  view.kind === "stages"
                    ? "bg-zinc-900 text-zinc-100 border border-zinc-700"
                    : "text-zinc-400 hover:text-zinc-100 border border-transparent"
                }`}
              >
                <Radio className="h-3.5 w-3.5 text-emerald-400" />
                Stages
                {liveGlobalStagesCount > 0 && (
                  <span className="bg-emerald-500/20 text-emerald-300 px-1 text-[10px]">
                    {liveGlobalStagesCount}
                  </span>
                )}
              </button>
              <button
                type="button"
                data-testid="nav-browse-servers"
                onClick={() => setView({ kind: "browse" })}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 font-mono text-xs transition whitespace-nowrap ${
                  view.kind === "browse"
                    ? "bg-zinc-900 text-zinc-100 border border-zinc-700"
                    : "text-zinc-400 hover:text-zinc-100 border border-transparent"
                }`}
              >
                <Compass className="h-3.5 w-3.5" />
                Servers
              </button>
              <button
                type="button"
                data-testid="nav-architecture"
                onClick={() => setView({ kind: "architecture" })}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 font-mono text-xs transition whitespace-nowrap ${
                  view.kind === "architecture"
                    ? "bg-zinc-900 text-zinc-100 border border-zinc-700"
                    : "text-zinc-400 hover:text-zinc-100 border border-transparent"
                }`}
              >
                <Layers className="h-3.5 w-3.5" />
                Architecture
              </button>
              <button
                type="button"
                data-testid="nav-docs"
                onClick={() => setView({ kind: "docs" })}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 font-mono text-xs transition whitespace-nowrap ${
                  view.kind === "docs"
                    ? "bg-zinc-900 text-zinc-100 border border-zinc-700"
                    : "text-zinc-400 hover:text-zinc-100 border border-transparent"
                }`}
              >
                <BookOpen className="h-3.5 w-3.5" />
                Docs
              </button>
              <button
                type="button"
                data-testid="nav-hosting"
                onClick={() => setView({ kind: "hosting" })}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 font-mono text-xs transition whitespace-nowrap ${
                  view.kind === "hosting"
                    ? "bg-zinc-900 text-zinc-100 border border-zinc-700"
                    : "text-zinc-400 hover:text-zinc-100 border border-transparent"
                }`}
              >
                <HardDrive className="h-3.5 w-3.5" />
                Hosting &amp; Nodes
              </button>
              <button
                type="button"
                data-testid="nav-skills"
                onClick={() => setView({ kind: "skills" })}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 font-mono text-xs transition whitespace-nowrap ${
                  view.kind === "skills"
                    ? "bg-zinc-900 text-zinc-100 border border-zinc-700"
                    : "text-zinc-400 hover:text-zinc-100 border border-transparent"
                }`}
              >
                <Terminal className="h-3.5 w-3.5" />
                Skills
              </button>
            </nav>
          </div>

          {/* Right Live Status + App Settings */}
          <div className="flex items-center gap-2 shrink-0">
            <div className="hidden xl:flex items-center gap-2 border border-zinc-800 bg-[#0e0e11] px-2.5 py-1 font-mono text-[11px] text-zinc-400 tabular-nums">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  (stats?.webrtcPeers ?? 0) > 0 || totalConnectedSeeders > 0
                    ? "bg-emerald-400"
                    : "bg-amber-400"
                }`}
              />
              <span>{stats?.webrtcPeers ?? 0} peers</span>
              <span className="text-zinc-700">/</span>
              <span>{stats?.localEventCount ?? 0} events</span>
            </div>
            <button
              type="button"
              data-testid="btn-app-settings"
              onClick={() => setShowAppSettings(true)}
              className="inline-flex items-center gap-1.5 border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 font-mono text-xs text-zinc-200 hover:border-zinc-500 hover:bg-zinc-800 transition"
              title="Appearance, Theme, Font Size & Settings"
            >
              <Settings className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Settings</span>
            </button>
          </div>
        </div>
      </header>

      {/* MAIN SHELL: DISCORD-STYLE SERVER RAIL + ACTIVE WORKSPACE */}
      <div className="flex min-h-[calc(100vh-3.5rem)]">
        {/* LEFT SERVER & WORKSPACE RAIL */}
        <nav
          data-testid="server-rail"
          className="hidden sm:flex flex-col items-center gap-2 w-14 shrink-0 border-r border-zinc-800 bg-[#070709] py-3"
        >
          <button
            type="button"
            data-testid="rail-home"
            onClick={() => setView({ kind: "global" })}
            title="Home — Public Feed & Following"
            className={`h-10 w-10 flex items-center justify-center border transition ${
              isFeedView
                ? "bg-zinc-100 text-zinc-950 border-zinc-100"
                : "bg-[#0e0e11] text-zinc-400 border-zinc-800 hover:border-zinc-600 hover:text-zinc-100"
            }`}
          >
            <Globe className="h-4 w-4" />
          </button>

          <button
            type="button"
            data-testid="rail-messages"
            onClick={() => {
              markAllNotificationsRead();
              setView({ kind: "messages" });
            }}
            title="Encrypted 1:1 DMs & Group Chats"
            className={`h-10 w-10 flex items-center justify-center border transition relative ${
              view.kind === "messages"
                ? "bg-zinc-100 text-zinc-950 border-zinc-100"
                : "bg-[#0e0e11] text-zinc-400 border-zinc-800 hover:border-zinc-600 hover:text-zinc-100"
            }`}
          >
            <MessageSquare className="h-4 w-4" />
            {appPrefs.notificationsEnabled && unreadNotifications > 0 && (
              <span
                data-testid="rail-messages-unread-badge"
                className="absolute -top-1 -right-1 h-4 min-w-[16px] px-1 bg-emerald-400 text-zinc-950 font-mono text-[9px] font-bold flex items-center justify-center"
              >
                {unreadNotifications > 9 ? "9+" : unreadNotifications}
              </span>
            )}
          </button>

          <button
            type="button"
            data-testid="rail-stages"
            onClick={() => setView({ kind: "stages" })}
            title="Global Stages (Voice, Webcam, Screen Share)"
            className={`h-10 w-10 flex items-center justify-center border transition relative ${
              view.kind === "stages"
                ? "bg-zinc-100 text-zinc-950 border-zinc-100"
                : "bg-[#0e0e11] text-emerald-400 border-zinc-800 hover:border-zinc-600"
            }`}
          >
            <Radio className="h-4 w-4" />
            {liveGlobalStagesCount > 0 && (
              <span className="absolute -top-1 -right-1 h-4 min-w-[16px] px-1 bg-emerald-400 text-zinc-950 font-mono text-[9px] font-bold flex items-center justify-center">
                {liveGlobalStagesCount}
              </span>
            )}
          </button>

          <div className="w-7 h-px bg-zinc-800 my-1" />

          {/* Joined Public Servers */}
          {vault.joinedPublicSpaces.map((sid) => {
            const meta = publicSpaceMap.get(sid);
            const label = meta?.name ?? sid;
            const active = view.kind === "server" && view.spaceId === sid;
            return (
              <button
                key={sid}
                type="button"
                data-testid={`rail-server-${sid}`}
                onClick={() => setView({ kind: "server", spaceId: sid })}
                title={label}
                className={`h-10 w-10 flex items-center justify-center font-mono text-xs font-bold border transition ${
                  active
                    ? "bg-zinc-100 text-zinc-950 border-zinc-100"
                    : "bg-[#0e0e11] text-zinc-200 border-zinc-800 hover:border-zinc-500"
                }`}
              >
                {label.slice(0, 2).toUpperCase()}
              </button>
            );
          })}

          {/* Joined Private E2EE Servers */}
          {Object.values(vault.privateSpaces).map((ps) => {
            const active =
              view.kind === "server" && view.spaceId === ps.spaceId;
            return (
              <button
                key={ps.spaceId}
                type="button"
                data-testid={`rail-server-${ps.spaceId}`}
                onClick={() => setView({ kind: "server", spaceId: ps.spaceId })}
                title={`${ps.name} (Private E2EE)`}
                className={`h-10 w-10 flex items-center justify-center font-mono text-xs font-bold border transition relative ${
                  active
                    ? "bg-zinc-100 text-zinc-950 border-zinc-100"
                    : "bg-[#0e0e11] text-emerald-300 border-emerald-500/30 hover:border-emerald-400"
                }`}
              >
                {ps.name.slice(0, 2).toUpperCase()}
                <Lock className="h-2.5 w-2.5 absolute bottom-0.5 right-0.5 text-emerald-400" />
              </button>
            );
          })}

          <button
            type="button"
            data-testid="rail-browse-servers"
            onClick={() => setView({ kind: "browse" })}
            title="Browse, Create, or Join Servers"
            className={`h-10 w-10 flex items-center justify-center border border-dashed transition ${
              view.kind === "browse"
                ? "bg-zinc-100 text-zinc-950 border-zinc-100"
                : "bg-[#0e0e11] text-zinc-400 border-zinc-700 hover:border-emerald-400 hover:text-emerald-400"
            }`}
          >
            <Plus className="h-4 w-4" />
          </button>
        </nav>

        {/* ACTIVE WORKSPACE CONTENT */}
        <div className="flex-1 min-w-0">
      {/* FULL-WIDTH VIEWS: ARCHITECTURE, DOCS, SKILLS, MESSAGES, STAGES, BROWSE, SERVER */}
      {view.kind === "architecture" ? (
        <div className="mx-auto max-w-6xl px-4 py-6">
          <ArchitecturePanel
            stats={stats}
            onGoToFeed={() => setView({ kind: "global" })}
            onGoToHosting={() => setView({ kind: "hosting" })}
            onGoToSkills={() => setView({ kind: "skills" })}
            onGoToDocs={() => setView({ kind: "docs" })}
          />
        </div>
      ) : view.kind === "docs" ? (
        <div className="mx-auto max-w-6xl px-4 py-6">
          <DocsPanel
            onGoToArchitecture={() => setView({ kind: "architecture" })}
            onGoToSkills={() => setView({ kind: "skills" })}
            onGoToHosting={() => setView({ kind: "hosting" })}
            onGoToFeed={() => setView({ kind: "global" })}
          />
        </div>
      ) : view.kind === "skills" ? (
        <div className="mx-auto max-w-6xl px-4 py-6">
          <SkillsPanel />
        </div>
      ) : view.kind === "messages" && client ? (
        <MessagesPanel
          client={client}
          pubkey={pubkey}
          vault={vault}
          onUpdateVault={updateVault}
          profileMap={profileMap}
          handleOwnerMap={handleOwnerMap}
          verifiedHandleByPubkey={verifiedHandleByPubkey}
          initialTarget={view.initialTarget}
        />
      ) : view.kind === "stages" && client ? (
        <GlobalStagesPanel
          client={client}
          pubkey={pubkey}
          displayName={myDisplayName}
          stages={stages}
          follows={follows}
          profileMap={profileMap}
          handleOwnerMap={handleOwnerMap}
          defaultRebroadcastSlots={appPrefs.defaultRebroadcastSlots}
        />
      ) : view.kind === "browse" ? (
        <div className="w-full px-5 py-5">
          <BrowseServersPanel
            publicSpaces={publicSpaces}
            joinedPublicSpaceIds={vault.joinedPublicSpaces}
            privateSpaceCount={Object.keys(vault.privateSpaces).length}
            onCreateSpace={handleCreateSpace}
            onJoinPublicSpace={handleJoinPublicSpace}
            onOpenSpace={(spaceId) => setView({ kind: "server", spaceId })}
            onJoinPrivateInvite={handleJoinPrivateInvite}
          />
        </div>
      ) : view.kind === "server" && client ? (
        <ServerWorkspace
          client={client}
          spaceId={view.spaceId}
          pubkey={pubkey}
          displayName={myDisplayName}
          vault={vault}
          onUpdateVault={updateVault}
          profileMap={profileMap}
          verifiedHandleByPubkey={verifiedHandleByPubkey}
        />
      ) : (
        <div className="w-full px-5 py-5 space-y-5">
          {/* LIVE GLOBAL STAGE NOTIFICATION BAR ON HOME */}
          {isFeedView && liveGlobalStagesCount > 0 && (
            <div className="border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-mono text-xs text-emerald-300">
                <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
                <span>
                  {liveGlobalStagesCount} LIVE GLOBAL{" "}
                  {liveGlobalStagesCount === 1 ? "STAGE" : "STAGES"} ON AIR
                </span>
              </div>
              <button
                type="button"
                onClick={() => setView({ kind: "stages" })}
                className="bg-zinc-100 px-3 py-1 font-mono text-[11px] font-semibold text-zinc-950 hover:bg-white"
              >
                Tune In Over WebRTC →
              </button>
            </div>
          )}
          {/* LANDING MANIFESTO BANNER (shown on live feed, dismissible) */}
          {isFeedView && showLandingHero && (
            <section
              data-testid="landing-hero"
              className="border border-zinc-800 bg-[#0e0e11]"
            >
              <div className="flex items-start justify-between gap-4 px-5 py-4 border-b border-zinc-800/80">
                <div className="space-y-2 max-w-4xl">
                  <div className="inline-flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.16em] text-emerald-400">
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                    Live Network Demonstration · Zero Central Database
                  </div>
                  <h1 className="text-lg sm:text-xl font-semibold tracking-tight text-zinc-100">
                    This page is the database. Infinite peer distribution without
                    ads, CDNs, or centralized servers.
                  </h1>
                  <p className="text-xs sm:text-[13px] text-zinc-400 leading-relaxed">
                    Every post, image, and video below is signed with Ed25519,
                    verified in your browser, stored in IndexedDB, and replicated
                    peer-to-peer over WebRTC. Viewers pay only by holding what
                    they watch—enabling uncensored single-client broadcasts,
                    multi-hop plausible deniability, and{" "}
                    <span className="text-zinc-200">
                      democratic omission security
                    </span>{" "}
                    that fixes vibe-coded apps by baking rules directly into
                    queries.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => setShowLandingHero(false)}
                  className="p-1.5 text-zinc-500 hover:bg-zinc-900 hover:text-zinc-200 transition shrink-0"
                  title="Dismiss overview"
                  aria-label="Dismiss overview"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-px bg-zinc-800 border-b border-zinc-800">
                <div className="bg-[#09090b] px-4 py-3">
                  <div className="font-mono text-[10px] uppercase tracking-wider text-emerald-400">
                    01 // Post-Ad Broadcast Web
                  </div>
                  <p className="mt-1 text-xs text-zinc-400 leading-relaxed">
                    One client broadcasts to uplink capacity; viewers daisy-chain
                    chunks downstream and climb closer to live as they seed.
                  </p>
                </div>
                <div className="bg-[#09090b] px-4 py-3">
                  <div className="font-mono text-[10px] uppercase tracking-wider text-emerald-400">
                    02 // Democratic App Security
                  </div>
                  <p className="mt-1 text-xs text-zinc-400 leading-relaxed">
                    Like Bitcoin, breaking protocol rules cannot hurt honest
                    nodes—it only forks you into your own ignored network.
                  </p>
                </div>
                <div className="bg-[#09090b] px-4 py-3">
                  <div className="font-mono text-[10px] uppercase tracking-wider text-emerald-400">
                    03 // Drop-In Client Persistence
                  </div>
                  <p className="mt-1 text-xs text-zinc-400 leading-relaxed">
                    Pure client-side JavaScript. Deploy on any static host or
                    Vercel free tier—no Postgres, Supabase, or ad-funded cloud.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 bg-[#0e0e11]">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setView({ kind: "architecture" })}
                    className="inline-flex items-center gap-1.5 bg-zinc-100 px-3 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white transition"
                  >
                    <BookOpen className="h-3.5 w-3.5" />
                    Read Architecture &amp; Vision
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setView({ kind: "skills" })}
                    className="inline-flex items-center gap-1.5 border border-zinc-700 bg-zinc-900 px-3 py-1.5 font-mono text-xs text-zinc-200 hover:border-zinc-500 hover:bg-zinc-800 transition"
                  >
                    <Terminal className="h-3.5 w-3.5 text-emerald-400" />
                    Install Agent Skills
                  </button>
                </div>
                <div className="font-mono text-[11px] text-zinc-500">
                  npx skills add Taiiwo/TaiiNet
                </div>
              </div>
            </section>
          )}

          {/* 3-COLUMN INFRASTRUCTURE WORKSPACE */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* LEFT RAIL: Timeline Filters & Cryptographic Identity */}
            <aside className="lg:col-span-3 space-y-4">
              {/* Feed Navigation */}
              <div className="border border-zinc-800 bg-[#0e0e11]">
                <div className="border-b border-zinc-800 px-4 py-2.5 font-mono text-[10px] uppercase tracking-widest text-zinc-500">
                  Streams
                </div>
                <nav className="p-2 space-y-0.5">
                  <button
                    type="button"
                    data-testid="nav-global"
                    onClick={() => setView({ kind: "global" })}
                    className={`w-full flex items-center justify-between px-3 py-2 text-xs font-medium transition ${
                      view.kind === "global"
                        ? "bg-zinc-900 text-zinc-100 border border-zinc-700"
                        : "text-zinc-400 hover:bg-zinc-900/60 hover:text-zinc-200 border border-transparent"
                    }`}
                  >
                    <span className="inline-flex items-center gap-2">
                      <Globe className="h-3.5 w-3.5" />
                      Global Feed
                    </span>
                    <span className="font-mono text-[10px] text-zinc-500 tabular-nums">
                      {allPostsForCounts.filter((p) => !p.deleted).length}
                    </span>
                  </button>
                  <button
                    type="button"
                    data-testid="nav-following"
                    onClick={() => setView({ kind: "following" })}
                    className={`w-full flex items-center justify-between px-3 py-2 text-xs font-medium transition ${
                      view.kind === "following"
                        ? "bg-zinc-900 text-zinc-100 border border-zinc-700"
                        : "text-zinc-400 hover:bg-zinc-900/60 hover:text-zinc-200 border border-transparent"
                    }`}
                  >
                    <span className="inline-flex items-center gap-2">
                      <Users className="h-3.5 w-3.5" />
                      Following
                    </span>
                    <span className="font-mono text-[10px] text-zinc-500 tabular-nums">
                      {myFollowingPubkeys.length}
                    </span>
                  </button>
                  <button
                    type="button"
                    data-testid="nav-my-profile"
                    onClick={() => pubkey && setView({ kind: "user", pubkey })}
                    className={`w-full flex items-center justify-between px-3 py-2 text-xs font-medium transition ${
                      view.kind === "user" && view.pubkey === pubkey
                        ? "bg-zinc-900 text-zinc-100 border border-zinc-700"
                        : "text-zinc-400 hover:bg-zinc-900/60 hover:text-zinc-200 border border-transparent"
                    }`}
                  >
                    <span className="inline-flex items-center gap-2">
                      <User className="h-3.5 w-3.5" />
                      My Profile
                    </span>
                  </button>
                </nav>
              </div>

              {/* Cryptographic Identity Card */}
              <div className="border border-zinc-800 bg-[#0e0e11]">
                <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-2.5">
                  <span className="font-mono text-[10px] uppercase tracking-widest text-zinc-500">
                    Node Identity
                  </span>
                  <button
                    type="button"
                    data-testid="btn-keys"
                    onClick={() => setShowKeyModal((v) => !v)}
                    className="inline-flex items-center gap-1 font-mono text-[11px] text-zinc-400 hover:text-zinc-100 transition"
                  >
                    <KeyRound className="h-3 w-3" />
                    Keys
                  </button>
                </div>

                <div className="p-4 space-y-3">
                  {!editingProfile ? (
                    <div className="space-y-3">
                      <div className="flex items-center gap-3">
                        <AvatarBadge
                          client={client}
                          manifest={myProfile?.avatar}
                          name={
                            myProfile?.displayName ||
                            (pubkey ? shortKey(pubkey) : "?")
                          }
                          size="lg"
                        />
                        <div className="min-w-0">
                          <div
                            data-testid="profile-display-name"
                            className="text-sm font-semibold text-zinc-100 truncate"
                          >
                            {myProfile?.displayName ||
                              (pubkey ? `Peer ${shortKey(pubkey)}` : "Loading…")}
                          </div>
                          <div
                            data-testid="profile-handle"
                            className="font-mono text-xs text-emerald-400 truncate"
                          >
                            @
                            {myVerifiedHandle ||
                              (pubkey ? pubkey.slice(0, 8) : "...")}
                          </div>
                        </div>
                      </div>
                      {myProfile?.bio && (
                        <p className="text-xs text-zinc-400 leading-relaxed">
                          {myProfile.bio}
                        </p>
                      )}
                      <div
                        data-testid="identity-pubkey"
                        className="border border-zinc-800 bg-[#09090b] px-2.5 py-1.5 font-mono text-[10px] text-zinc-500 truncate"
                        title={pubkey}
                      >
                        {pubkey ? `ed25519:${shortKey(pubkey)}` : "initializing…"}
                      </div>
                      <button
                        type="button"
                        data-testid="btn-edit-profile"
                        onClick={() => {
                          setProfileError(null);
                          setEditingProfile(true);
                        }}
                        className="w-full border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:border-zinc-500 hover:bg-zinc-800 transition"
                      >
                        Edit Profile
                      </button>
                    </div>
                  ) : (
                    <form onSubmit={handleSaveProfile} className="space-y-2.5">
                      <div className="flex items-center gap-3">
                        <AvatarBadge
                          client={client}
                          manifest={avatarDraft}
                          name={displayNameInput || "U"}
                          size="lg"
                        />
                        <div className="space-y-1">
                          <input
                            ref={avatarInputRef}
                            data-testid="input-avatar-file"
                            type="file"
                            accept="image/*"
                            onChange={(e) =>
                              void handleAvatarSelected(e.target.files)
                            }
                            className="hidden"
                          />
                          <button
                            type="button"
                            onClick={() => avatarInputRef.current?.click()}
                            className="inline-flex items-center gap-1.5 border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-800"
                          >
                            <Camera className="h-3.5 w-3.5" />
                            Change Photo
                          </button>
                          {avatarDraft && (
                            <button
                              type="button"
                              onClick={() => setAvatarDraft(undefined)}
                              className="block font-mono text-[10px] text-zinc-500 hover:text-rose-400"
                            >
                              Remove photo
                            </button>
                          )}
                        </div>
                      </div>

                      <input
                        data-testid="input-display-name"
                        type="text"
                        maxLength={64}
                        placeholder="Display name"
                        value={displayNameInput}
                        onChange={(e) => setDisplayNameInput(e.target.value)}
                        className="w-full border border-zinc-800 bg-[#09090b] px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-500 focus:outline-none"
                      />
                      <input
                        data-testid="input-handle"
                        type="text"
                        maxLength={32}
                        placeholder="unique_handle"
                        value={handleInput}
                        onChange={(e) => {
                          setHandleInput(e.target.value);
                          setProfileError(null);
                        }}
                        className="w-full border border-zinc-800 bg-[#09090b] px-2.5 py-1.5 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-500 focus:outline-none"
                      />
                      <textarea
                        data-testid="input-bio"
                        rows={2}
                        maxLength={200}
                        placeholder="Short bio..."
                        value={bioInput}
                        onChange={(e) => setBioInput(e.target.value)}
                        className="w-full border border-zinc-800 bg-[#09090b] px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-500 focus:outline-none"
                      />
                      {profileError && (
                        <div
                          data-testid="profile-error"
                          className="border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-300"
                        >
                          {profileError}
                        </div>
                      )}
                      <div className="flex gap-2">
                        <button
                          type="submit"
                          data-testid="btn-save-profile"
                          className="flex-1 bg-zinc-100 px-3 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white transition"
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingProfile(false);
                            setProfileError(null);
                          }}
                          className="border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800"
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  )}

                  {showKeyModal && client && (
                    <div className="pt-3 border-t border-zinc-800 space-y-2.5">
                      <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                        Ed25519 Recovery Key (IndexedDB)
                      </div>
                      <div className="flex items-center gap-1.5">
                        <code className="flex-1 truncate bg-[#09090b] px-2 py-1.5 font-mono text-[10px] text-amber-300 border border-zinc-800">
                          {client.exportRecoveryKey()}
                        </code>
                        <button
                          type="button"
                          onClick={handleCopyRecoveryKey}
                          className="border border-zinc-700 bg-zinc-900 p-1.5 text-zinc-300 hover:text-white"
                          title="Copy recovery key"
                        >
                          {copiedKey ? (
                            <Check className="h-3.5 w-3.5 text-emerald-400" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>
                      <form onSubmit={handleImportKey} className="space-y-1.5">
                        <input
                          data-testid="input-import-key"
                          type="text"
                          placeholder="Paste taii1:... key to import"
                          value={importKeyText}
                          onChange={(e) => setImportKeyText(e.target.value)}
                          className="w-full border border-zinc-800 bg-[#09090b] px-2.5 py-1.5 text-[11px] font-mono text-zinc-200 placeholder:text-zinc-600 focus:border-zinc-500 focus:outline-none"
                        />
                        <button
                          type="submit"
                          className="w-full border border-zinc-700 bg-zinc-900 py-1.5 font-mono text-[11px] font-medium text-zinc-200 hover:bg-zinc-800 transition"
                        >
                          Import Keypair
                        </button>
                      </form>
                      {keyStatus && (
                        <div className="font-mono text-[11px] text-emerald-400">
                          {keyStatus}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </aside>

            {/* CENTER COLUMN: Live Feed OR Hosting & Nodes */}
            <main className="lg:col-span-6 space-y-4">
              {view.kind === "hosting" && client ? (
                <HostingPanel
                  client={client}
                  pubkey={pubkey}
                  stats={stats}
                  pinnedTags={pinnedTags}
                  pinnedSpaces={vault.pinnedSpaceIds.map((sid) => {
                    const priv = vault.privateSpaces[sid];
                    const pub = publicSpaceMap.get(sid);
                    return {
                      spaceId: sid,
                      name: priv?.name ?? pub?.name ?? sid,
                      spec: priv ? `${sid}:${priv.keyring.topicId}` : sid,
                    };
                  })}
                  onAddPinnedTag={handleAddPinnedTag}
                  onRemovePinnedTag={handleRemovePinnedTag}
                  customSeeders={customSeeders}
                  onAddCustomSeeder={handleAddCustomSeeder}
                  onRemoveCustomSeeder={handleRemoveCustomSeeder}
                  maxEventsBudget={maxEventsBudget}
                  maxBlobMbBudget={maxBlobMbBudget}
                  onUpdateBrowserBudget={handleUpdateBrowserBudget}
                />
              ) : (
                <>
                  {/* Live Search Bar */}
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-zinc-500" />
                    <input
                      data-testid="search-input"
                      type="text"
                      placeholder="Query posts, #topics, or @handles..."
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      className="w-full border border-zinc-800 bg-[#0e0e11] pl-9 pr-9 py-2.5 text-xs sm:text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-500 focus:outline-none"
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        data-testid="btn-clear-search"
                        onClick={() => setSearchQuery("")}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                        title="Clear search"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>

                  {/* Matching Accounts when searching */}
                  {normalizedSearch && matchingProfiles.length > 0 && (
                    <div
                      data-testid="search-matching-users"
                      className="border border-zinc-800 bg-[#0e0e11] p-3.5 space-y-2"
                    >
                      <div className="font-mono text-[10px] uppercase tracking-widest text-zinc-500">
                        Matching Identities
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {matchingProfiles.map((prof) => {
                          const claimed =
                            verifiedHandleByPubkey.get(prof.pubkey) ??
                            prof.pubkey.slice(0, 8);
                          return (
                            <button
                              key={prof.pubkey}
                              type="button"
                              onClick={() => {
                                setSearchQuery("");
                                setView({ kind: "user", pubkey: prof.pubkey });
                              }}
                              className="inline-flex items-center gap-2 border border-zinc-800 bg-[#09090b] px-2.5 py-1.5 text-xs hover:border-zinc-600 transition"
                            >
                              <AvatarBadge
                                client={client}
                                manifest={prof.avatar}
                                name={prof.displayName}
                                size="sm"
                              />
                              <span className="font-medium text-zinc-100">
                                {prof.displayName}
                              </span>
                              <span className="font-mono text-emerald-400">
                                @{claimed}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Active Stream Header */}
                  <div className="flex items-center justify-between border border-zinc-800 bg-[#0e0e11] px-4 py-2.5">
                    <div className="flex items-center gap-2">
                      {view.kind === "global" && (
                        <>
                          <Globe className="h-3.5 w-3.5 text-emerald-400" />
                          <h2 className="font-mono text-xs uppercase tracking-wider text-zinc-200">
                            Global Stream
                          </h2>
                        </>
                      )}
                      {view.kind === "following" && (
                        <>
                          <Users className="h-3.5 w-3.5 text-emerald-400" />
                          <h2 className="font-mono text-xs uppercase tracking-wider text-zinc-200">
                            Following Stream
                          </h2>
                        </>
                      )}
                      {view.kind === "tag" && (
                        <>
                          <Hash className="h-3.5 w-3.5 text-emerald-400" />
                          <h2
                            className="font-mono text-xs font-semibold text-zinc-100"
                            data-testid="active-tag-heading"
                          >
                            #{view.tag}
                          </h2>
                        </>
                      )}
                      {view.kind === "user" && (
                        <div className="flex items-center gap-2.5">
                          <AvatarBadge
                            client={client}
                            manifest={profileMap.get(view.pubkey)?.avatar}
                            name={
                              profileMap.get(view.pubkey)?.displayName ||
                              shortKey(view.pubkey)
                            }
                            size="sm"
                          />
                          <div>
                            <h2 className="text-xs font-semibold text-zinc-100">
                              {profileMap.get(view.pubkey)?.displayName ||
                                `Peer ${shortKey(view.pubkey)}`}
                            </h2>
                            <div className="text-[11px] font-mono text-zinc-500">
                              @
                              {verifiedHandleByPubkey.get(view.pubkey) ??
                                view.pubkey.slice(0, 8)}
                            </div>
                          </div>
                          {view.pubkey !== pubkey && (
                            <div className="ml-2 flex items-center gap-1.5">
                              <button
                                type="button"
                                data-testid="btn-toggle-follow"
                                onClick={() => handleToggleFollow(view.pubkey)}
                                className={`inline-flex items-center gap-1 px-2.5 py-1 font-mono text-[11px] font-medium transition ${
                                  myFollowingPubkeys.includes(view.pubkey)
                                    ? "border border-zinc-700 bg-zinc-900 text-zinc-200 hover:border-rose-500/50 hover:text-rose-300"
                                    : "bg-zinc-100 text-zinc-950 hover:bg-white"
                                }`}
                              >
                                {myFollowingPubkeys.includes(view.pubkey) ? (
                                  <>
                                    <UserCheck className="h-3 w-3" /> Following
                                  </>
                                ) : (
                                  <>
                                    <UserPlus className="h-3 w-3" /> Follow
                                  </>
                                )}
                              </button>
                              <button
                                type="button"
                                data-testid="btn-dm-profile-user"
                                onClick={() => {
                                  updateVault((prev) => ({
                                    ...prev,
                                    dmPeers: Array.from(
                                      new Set([view.pubkey, ...prev.dmPeers]),
                                    ),
                                  }));
                                  setView({
                                    kind: "messages",
                                    initialTarget: {
                                      kind: "dm",
                                      peerPubkey: view.pubkey,
                                    },
                                  });
                                }}
                                className="inline-flex items-center gap-1 border border-zinc-700 bg-zinc-900 px-2.5 py-1 font-mono text-[11px] text-emerald-400 hover:border-zinc-500"
                              >
                                <Lock className="h-3 w-3" /> Message
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      {view.kind === "global" && (
                        <button
                          type="button"
                          data-testid="btn-import-social"
                          disabled={!client}
                          onClick={() => setShowSocialImport(true)}
                          className="inline-flex items-center gap-1.5 border border-zinc-700 bg-zinc-900 px-2.5 py-1 font-mono text-[11px] text-zinc-200 hover:border-zinc-500 hover:bg-zinc-800 transition disabled:opacity-40"
                        >
                          <CloudDownload className="h-3 w-3 text-emerald-400" />
                          Import Posts
                        </button>
                      )}
                      {view.kind !== "global" ? (
                        <button
                          type="button"
                          onClick={() => setView({ kind: "global" })}
                          className="font-mono text-[11px] text-zinc-400 hover:text-zinc-100 transition"
                        >
                          ← Global
                        </button>
                      ) : (
                        <span className="hidden sm:inline font-mono text-[10px] text-zinc-500">
                          IDX:POSTS:*
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Offline Banner */}
                  {(browserOffline || stats?.offline) && (
                    <div
                      data-testid="offline-banner"
                      className="flex items-center gap-2 border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200"
                    >
                      <WifiOff className="h-4 w-4 shrink-0" />
                      <span>
                        Offline mode — reading directly from IndexedDB. New posts
                        queue locally and reconcile via Negentropy on reconnect.
                      </span>
                    </div>
                  )}

                  {/* Signed Event Composer (strictly for new top-level posts; replies happen inline!) */}
                  <form
                    onSubmit={handlePublish}
                    className="border border-zinc-800 bg-[#0e0e11] p-4 space-y-3"
                  >
                    <textarea
                      data-testid="composer-input"
                      rows={3}
                      placeholder="Broadcast a signed event, image, video, or file (Ctrl+V to paste images)... Use #hashtags for deterministic topic routing."
                      value={composerText}
                      onPaste={(e) => {
                        const pasted = extractPastedFiles(e.clipboardData);
                        if (pasted.length > 0 && client) {
                          e.preventDefault();
                          const dt = new DataTransfer();
                          for (const f of pasted) dt.items.add(f);
                          void handleAttachFiles(dt.files);
                        }
                      }}
                      onChange={(e) => setComposerText(e.target.value)}
                      className="w-full resize-none border border-zinc-800 bg-[#09090b] p-3 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-500 focus:outline-none"
                    />

                    {pendingAttachments.length > 0 && (
                      <div className="flex flex-wrap gap-2">
                        {pendingAttachments.map((att) => (
                          <div
                            key={att.hash}
                            className="inline-flex items-center gap-1.5 border border-zinc-800 bg-[#09090b] px-2.5 py-1 font-mono text-[11px] text-zinc-300"
                          >
                            <Paperclip className="h-3 w-3 text-emerald-400" />
                            <span className="max-w-[160px] truncate">
                              {att.name}
                            </span>
                            <span className="text-[10px] text-zinc-500">
                              ({formatBytes(att.size)})
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                setPendingAttachments((prev) =>
                                  prev.filter((a) => a.hash !== att.hash),
                                )
                              }
                              className="text-zinc-500 hover:text-rose-400"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}

                    {composerError && (
                      <div className="font-mono text-xs text-rose-400">
                        {composerError}
                      </div>
                    )}

                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs flex-wrap">
                        <input
                          ref={fileInputRef}
                          data-testid="input-post-files"
                          type="file"
                          multiple
                          onChange={(e) =>
                            void handleAttachFiles(e.target.files)
                          }
                          className="hidden"
                        />
                        <button
                          type="button"
                          data-testid="btn-attach-file"
                          disabled={!client || uploadingMedia}
                          onClick={() => fileInputRef.current?.click()}
                          className="inline-flex items-center gap-1.5 border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 font-mono text-[11px] text-zinc-200 hover:border-zinc-500 hover:bg-zinc-800 disabled:opacity-40 transition"
                        >
                          <ImagePlus className="h-3.5 w-3.5 text-emerald-400" />
                          {uploadingMedia ? "Chunking…" : "Attach"}
                        </button>

                        <span
                          className={`font-mono text-[11px] tabular-nums ${
                            composerText.length > 280
                              ? "text-rose-400 font-semibold"
                              : composerText.length > 240
                                ? "text-amber-400"
                                : "text-zinc-500"
                          }`}
                        >
                          {composerText.length}/280
                        </span>

                        {extractHashtags(composerText).map((tag) => (
                          <span
                            key={tag}
                            className="border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300"
                          >
                            #{tag}
                          </span>
                        ))}
                      </div>
                      <button
                        type="submit"
                        data-testid="composer-submit"
                        disabled={
                          !client ||
                          uploadingMedia ||
                          (!composerText.trim() &&
                            pendingAttachments.length === 0) ||
                          composerText.length > 280
                        }
                        className="inline-flex items-center gap-1.5 bg-zinc-100 px-4 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-white disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        <Send className="h-3.5 w-3.5" />
                        Publish
                      </button>
                    </div>
                  </form>

                  {/* Posts Feed */}
                  <div
                    data-testid="feed-list"
                    className="border border-zinc-800 divide-y divide-zinc-800 bg-[#0e0e11]"
                  >
                    {topLevelPosts.length === 0 ? (
                      <div className="p-10 text-center font-mono text-xs text-zinc-500">
                        No verified events in this stream yet. Broadcast the
                        first event above.
                      </div>
                    ) : (
                      topLevelPosts.map((post) => {
                        const likeSet = reactionSummary.likes.get(
                          post.entityId,
                        );
                        const repostSet = reactionSummary.reposts.get(
                          post.entityId,
                        );
                        const likedByMe = likeSet?.has(pubkey) ?? false;
                        const repostedByMe = repostSet?.has(pubkey) ?? false;
                        const totalReplyCount =
                          postThreadIndex.countLiveDescendants(post.entityId);
                        const isExpanded = expandedThreadIds.has(post.entityId);
                        const threadNodes = isExpanded
                          ? postThreadIndex.buildSubtree(post.entityId)
                          : [];
                        const quotedParent = post.replyTo
                          ? postThreadIndex.byId.get(post.replyTo) ?? null
                          : null;
                        const isMine = post.pubkey === pubkey;

                        const sortThreadNodes = (
                          a: { item: CoreMessageItem },
                          b: { item: CoreMessageItem },
                        ) => {
                          if (replySortMode === "likes") {
                            const likesA =
                              reactionSummary.likes.get(a.item.entityId)
                                ?.size ?? 0;
                            const likesB =
                              reactionSummary.likes.get(b.item.entityId)
                                ?.size ?? 0;
                            if (likesB !== likesA) return likesB - likesA;
                          }
                          return b.item.createdAt - a.item.createdAt;
                        };

                        const postDisplayName =
                          profileMap.get(post.pubkey)?.displayName ||
                          shortKey(post.pubkey);

                        return (
                          <article
                            key={post.entityId}
                            data-testid="post-card"
                            data-entity-id={post.entityId}
                            onClick={() => toggleThreadExpanded(post.entityId)}
                            className="p-4 space-y-3 hover:bg-zinc-900/40 transition cursor-pointer"
                          >
                            {post.replyTo && (
                              <div className="flex items-center gap-1.5 font-mono text-[10px] text-zinc-500">
                                <Repeat2 className="h-3 w-3 text-emerald-400" />
                                <span>
                                  {postDisplayName} replied to{" "}
                                  {quotedParent && !quotedParent.deleted
                                    ? profileMap.get(quotedParent.pubkey)
                                        ?.displayName ||
                                      shortKey(quotedParent.pubkey)
                                    : "a message"}
                                </span>
                              </div>
                            )}

                            <div className="flex items-start justify-between gap-2">
                              <div onClick={(e) => e.stopPropagation()}>
                                {renderAuthorHeader(
                                  post.pubkey,
                                  post.createdAt,
                                )}
                              </div>
                              {isMine && (
                                <button
                                  type="button"
                                  data-testid="btn-delete-post"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleDeletePost(post.entityId);
                                  }}
                                  className="text-zinc-600 hover:text-rose-400 p-1 hover:bg-zinc-900 transition"
                                  title="Delete post"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>

                            <p
                              data-testid="post-text"
                              className="text-[13.5px] text-zinc-200 whitespace-pre-wrap break-words leading-relaxed"
                            >
                              {renderPostText(post.text)}
                            </p>

                            {post.attachments &&
                              post.attachments.length > 0 && (
                                <div
                                  className="space-y-2"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  {post.attachments.map((att) => (
                                    <PostAttachmentItem
                                      key={att.hash}
                                      client={client}
                                      manifest={att}
                                    />
                                  ))}
                                </div>
                              )}

                            {/* Quoted Parent Card when this feed item is a reply */}
                            {post.replyTo && (
                              <div
                                data-testid="quoted-parent"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (quotedParent && !quotedParent.deleted) {
                                    toggleThreadExpanded(quotedParent.entityId);
                                  }
                                }}
                                className="border border-zinc-800 bg-[#09090b] p-3 space-y-1.5 hover:border-zinc-700 transition"
                              >
                                {!quotedParent || quotedParent.deleted ? (
                                  <div
                                    data-testid="deleted-tombstone"
                                    className="inline-flex items-center gap-2 font-mono text-[11px] italic text-zinc-500"
                                  >
                                    <ShieldAlert className="h-3.5 w-3.5 text-zinc-600 shrink-0" />
                                    <span>
                                      Message deleted — original context preserved
                                    </span>
                                  </div>
                                ) : (
                                  <>
                                    {renderAuthorHeader(
                                      quotedParent.pubkey,
                                      quotedParent.createdAt,
                                      true,
                                    )}
                                    <p className="text-xs text-zinc-400 whitespace-pre-wrap break-words line-clamp-3">
                                      {renderPostText(quotedParent.text)}
                                    </p>
                                  </>
                                )}
                              </div>
                            )}

                            <div className="flex items-center gap-5 pt-1 font-mono text-[11px] text-zinc-500">
                              <button
                                type="button"
                                data-testid="btn-reply"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  toggleThreadExpanded(post.entityId);
                                }}
                                title={
                                  isExpanded
                                    ? "Hide replies & reply box"
                                    : "Reply & view thread"
                                }
                                className={`inline-flex items-center gap-1.5 transition ${
                                  isExpanded
                                    ? "text-emerald-400 font-semibold"
                                    : "hover:text-zinc-200"
                                }`}
                              >
                                <MessageSquare className="h-3.5 w-3.5" />
                                <span
                                  data-testid="reply-count"
                                  className="tabular-nums"
                                >
                                  {totalReplyCount}
                                </span>
                              </button>

                              <button
                                type="button"
                                data-testid="btn-like"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleToggleReaction(
                                    post.entityId,
                                    "like",
                                  );
                                }}
                                className={`inline-flex items-center gap-1.5 transition ${
                                  likedByMe
                                    ? "text-rose-400 font-semibold"
                                    : "hover:text-rose-400"
                                }`}
                              >
                                <Heart
                                  className={`h-3.5 w-3.5 ${likedByMe ? "fill-rose-400" : ""}`}
                                />
                                <span
                                  data-testid="like-count"
                                  className="tabular-nums"
                                >
                                  {likeSet?.size ?? 0}
                                </span>
                              </button>

                              <button
                                type="button"
                                data-testid="btn-repost"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleToggleReaction(
                                    post.entityId,
                                    "repost",
                                  );
                                }}
                                className={`inline-flex items-center gap-1.5 transition ${
                                  repostedByMe
                                    ? "text-emerald-400 font-semibold"
                                    : "hover:text-emerald-400"
                                }`}
                              >
                                <Repeat2 className="h-3.5 w-3.5" />
                                <span
                                  data-testid="repost-count"
                                  className="tabular-nums"
                                >
                                  {repostSet?.size ?? 0}
                                </span>
                              </button>
                            </div>

                            {/* Consolidated Expanded Thread: Inline Reply Box + Sorted Paginated Replies */}
                            {isExpanded && (
                              <div
                                data-testid="expanded-thread"
                                onClick={(e) => e.stopPropagation()}
                                className="mt-3 pt-2.5 border-t border-zinc-800/80 space-y-3"
                              >
                                <InlineReplyComposer
                                  client={client}
                                  maxLength={280}
                                  replyingToLabel={postDisplayName}
                                  onCancel={() =>
                                    toggleThreadExpanded(post.entityId)
                                  }
                                  onSubmit={async (txt, atts) => {
                                    await handlePublishInlineReply(
                                      { ...post, tags: post.tags ?? [] },
                                      txt,
                                      atts,
                                      post.entityId,
                                    );
                                  }}
                                />

                                {threadNodes.length > 0 && (
                                  <div className="space-y-2">
                                    <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-zinc-500">
                                      <span>
                                        {totalReplyCount}{" "}
                                        {totalReplyCount === 1
                                          ? "reply"
                                          : "replies"}
                                      </span>
                                      <div className="inline-flex items-center gap-1">
                                        <span className="text-zinc-600">
                                          Sort:
                                        </span>
                                        <button
                                          type="button"
                                          data-testid="btn-sort-replies-likes"
                                          onClick={() =>
                                            setReplySortMode("likes")
                                          }
                                          className={`px-1.5 py-0.5 border transition ${
                                            replySortMode === "likes"
                                              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                                              : "border-zinc-800 bg-[#09090b] text-zinc-400 hover:text-zinc-200"
                                          }`}
                                        >
                                          Top (Likes)
                                        </button>
                                        <button
                                          type="button"
                                          data-testid="btn-sort-replies-recent"
                                          onClick={() =>
                                            setReplySortMode("recent")
                                          }
                                          className={`px-1.5 py-0.5 border transition ${
                                            replySortMode === "recent"
                                              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                                              : "border-zinc-800 bg-[#09090b] text-zinc-400 hover:text-zinc-200"
                                          }`}
                                        >
                                          Recent
                                        </button>
                                      </div>
                                    </div>

                                    <ThreadTree
                                      nodes={threadNodes}
                                      client={client}
                                      myPubkey={pubkey}
                                      activeReplyTargetId={inlineReplyTargetId}
                                      onStartReply={(item) =>
                                        setInlineReplyTargetId(item.entityId)
                                      }
                                      onCancelReply={() =>
                                        setInlineReplyTargetId(null)
                                      }
                                      onSubmitReply={async (
                                        parent,
                                        txt,
                                        atts,
                                      ) => {
                                        await handlePublishInlineReply(
                                          parent,
                                          txt,
                                          atts,
                                          post.entityId,
                                        );
                                      }}
                                      renderHeader={(item) =>
                                        renderAuthorHeader(
                                          item.pubkey,
                                          item.createdAt,
                                          true,
                                        )
                                      }
                                      renderBody={(item) =>
                                        renderPostText(item.text)
                                      }
                                      getAuthorLabel={(item) =>
                                        profileMap.get(item.pubkey)
                                          ?.displayName || shortKey(item.pubkey)
                                      }
                                      pageSize={5}
                                      sortNodes={sortThreadNodes}
                                      reactions={{
                                        getLikeCount: (id) =>
                                          reactionSummary.likes.get(id)?.size ??
                                          0,
                                        isLikedByMe: (id) =>
                                          reactionSummary.likes
                                            .get(id)
                                            ?.has(pubkey) ?? false,
                                        onToggleLike: (id) =>
                                          void handleToggleReaction(id, "like"),
                                        getRepostCount: (id) =>
                                          reactionSummary.reposts.get(id)
                                            ?.size ?? 0,
                                        isRepostedByMe: (id) =>
                                          reactionSummary.reposts
                                            .get(id)
                                            ?.has(pubkey) ?? false,
                                        onToggleRepost: (id) =>
                                          void handleToggleReaction(
                                            id,
                                            "repost",
                                          ),
                                      }}
                                      onDelete={(item) =>
                                        void handleDeletePost(item.entityId)
                                      }
                                    />
                                  </div>
                                )}
                              </div>
                            )}
                          </article>
                        );
                      })
                    )}
                  </div>
                </>
              )}
            </main>

            {/* RIGHT RAIL: Mesh Telemetry HUD & Indexed Topics */}
            <aside className="lg:col-span-3 space-y-4">
              <div
                data-testid="network-hud"
                className="border border-zinc-800 bg-[#0e0e11]"
              >
                <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-2.5">
                  <div className="flex items-center gap-2">
                    <Activity className="h-3.5 w-3.5 text-emerald-400" />
                    <h3 className="font-mono text-[10px] uppercase tracking-widest text-zinc-400">
                      Mesh Telemetry
                    </h3>
                  </div>
                  <span
                    data-testid="hud-sync-status"
                    className={`inline-flex items-center gap-1 border px-1.5 py-0.5 font-mono text-[10px] uppercase ${
                      stats?.syncStatus === "synced"
                        ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-400"
                        : stats?.syncStatus === "syncing"
                          ? "border-zinc-600 bg-zinc-900 text-zinc-200"
                          : stats?.syncStatus === "idle"
                            ? "border-zinc-700 bg-zinc-900 text-zinc-400"
                            : "border-amber-500/30 bg-amber-500/10 text-amber-300"
                    }`}
                  >
                    {stats?.syncStatus ?? "offline"}
                  </span>
                </div>

                {/* 2x2 Hairline Metrics Grid */}
                <div className="grid grid-cols-2 gap-px bg-zinc-800 border-b border-zinc-800">
                  <div className="bg-[#09090b] p-3">
                    <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                      Direct Peers
                    </div>
                    <div
                      data-testid="hud-webrtc-peers"
                      className="mt-0.5 font-mono text-lg font-semibold text-emerald-400 tabular-nums"
                    >
                      {stats?.webrtcPeers ?? 0}
                    </div>
                  </div>
                  <div className="bg-[#09090b] p-3">
                    <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                      Seeders
                    </div>
                    <div
                      data-testid="hud-ws-relays"
                      className="mt-0.5 font-mono text-lg font-semibold text-zinc-100 tabular-nums"
                    >
                      {totalConnectedSeeders}
                    </div>
                  </div>
                  <div className="bg-[#09090b] p-3">
                    <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                      Local Log
                    </div>
                    <div
                      data-testid="hud-local-events"
                      className="mt-0.5 font-mono text-lg font-semibold text-zinc-100 tabular-nums"
                    >
                      {stats?.localEventCount ?? 0}
                    </div>
                  </div>
                  <div className="bg-[#09090b] p-3">
                    <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                      Sync Rounds
                    </div>
                    <div
                      data-testid="hud-neg-syncs"
                      className="mt-0.5 font-mono text-lg font-semibold text-zinc-100 tabular-nums"
                    >
                      {stats?.negentropySyncsCompleted ?? 0}
                    </div>
                  </div>
                </div>

                <div className="p-4 space-y-3">
                  <div className="space-y-1.5 text-[11px] text-zinc-400 font-mono">
                    <div className="flex justify-between">
                      <span className="text-zinc-500">TX / RX</span>
                      <span className="text-zinc-200 tabular-nums">
                        {formatBytes(stats?.bytesSent ?? 0)} /{" "}
                        {formatBytes(stats?.bytesReceived ?? 0)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-zinc-500">Omitted invalid</span>
                      <span
                        data-testid="hud-dropped-invalid"
                        className="text-amber-300 tabular-nums"
                      >
                        {stats?.eventsDroppedInvalid ?? 0}
                      </span>
                    </div>
                    {(stats?.publicTrackers ?? 0) > 0 && (
                      <div className="flex justify-between">
                        <span className="text-zinc-500">P2P discovery</span>
                        <span
                          data-testid="hud-public-trackers"
                          className="text-emerald-400 tabular-nums"
                        >
                          {stats?.publicTrackers} open trackers
                        </span>
                      </div>
                    )}
                    {renderLatencyMs !== null && (
                      <div className="flex justify-between">
                        <span className="text-zinc-500">Cold render</span>
                        <span
                          data-testid="hud-cold-render"
                          className="text-emerald-400 tabular-nums"
                        >
                          {renderLatencyMs} ms
                        </span>
                      </div>
                    )}
                  </div>

                  {stats?.natFallback && (
                    <div
                      data-testid="hud-nat-fallback"
                      className="flex items-center gap-1.5 border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200"
                    >
                      <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                      <span>Using relay fallback (strict network firewall)</span>
                    </div>
                  )}

                  <div className="pt-1 space-y-1.5">
                    <button
                      type="button"
                      data-testid="btn-open-hosting"
                      onClick={() => setView({ kind: "hosting" })}
                      className="w-full inline-flex items-center justify-center gap-2 border border-zinc-700 bg-zinc-900 px-3 py-2 font-mono text-[11px] font-medium text-zinc-200 hover:border-zinc-500 hover:bg-zinc-800 transition"
                    >
                      <HardDrive className="h-3.5 w-3.5 text-emerald-400" />
                      Host Node &amp; Storage Budget
                    </button>
                    <button
                      type="button"
                      onClick={() => setView({ kind: "skills" })}
                      className="w-full inline-flex items-center justify-center gap-2 border border-zinc-800 bg-[#09090b] px-3 py-1.5 font-mono text-[11px] text-zinc-400 hover:border-zinc-600 hover:text-zinc-200 transition"
                    >
                      <Terminal className="h-3 w-3 text-emerald-400" />
                      Build With Agent Skills
                    </button>
                  </div>
                </div>
              </div>

              {/* Indexed Topics */}
              <div className="border border-zinc-800 bg-[#0e0e11]">
                <div className="flex items-center gap-2 border-b border-zinc-800 px-4 py-2.5">
                  <Hash className="h-3.5 w-3.5 text-emerald-400" />
                  <h3 className="font-mono text-[10px] uppercase tracking-widest text-zinc-400">
                    Indexed Topics
                  </h3>
                </div>
                <div className="p-4">
                  {trendingTags.length === 0 ? (
                    <p className="font-mono text-[11px] text-zinc-500">
                      Publish with #hashtags to create deterministic topic
                      indexes.
                    </p>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {trendingTags.map(([tag, count]) => (
                        <button
                          key={tag}
                          type="button"
                          onClick={() => setView({ kind: "tag", tag })}
                          className="inline-flex items-center gap-1.5 border border-zinc-800 bg-[#09090b] px-2.5 py-1 font-mono text-[11px] text-zinc-300 hover:border-zinc-600 hover:text-emerald-400 transition"
                        >
                          #{tag}
                          <span className="text-[10px] text-zinc-600 tabular-nums">
                            {count}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </aside>
          </div>
        </div>
      )}
        </div>
      </div>

      {showSocialImport && client && (
        <SocialImportModal
          client={client}
          onClose={() => setShowSocialImport(false)}
        />
      )}

      {showAppSettings && (
        <AppSettingsModal
          prefs={appPrefs}
          unreadCount={unreadNotifications}
          onChangePrefs={handleUpdateAppPrefs}
          onMarkAllRead={markAllNotificationsRead}
          onClose={() => setShowAppSettings(false)}
        />
      )}
    </div>
  );
}

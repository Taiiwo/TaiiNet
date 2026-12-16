"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Camera,
  Check,
  CloudDownload,
  Copy,
  Globe,
  HardDrive,
  Hash,
  Heart,
  ImagePlus,
  KeyRound,
  MessageSquare,
  Paperclip,
  Radio,
  Repeat2,
  Search,
  Send,
  ShieldAlert,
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
  generateIdentity,
  makeEntityId,
  type MaterializedDoc,
  type TaiiNetClient,
  type TaiiNetStats,
} from "taiinet";
import { AvatarBadge, PostAttachmentItem } from "@/components/BlobMedia";
import { HostingPanel } from "@/components/HostingPanel";
import { SocialImportModal } from "@/components/SocialImportModal";
import { compressAvatarFile } from "@/lib/media";
import {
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
} from "@/lib/schema";

type FeedView =
  | { kind: "global" }
  | { kind: "following" }
  | { kind: "tag"; tag: string }
  | { kind: "user"; pubkey: string }
  | { kind: "hosting" };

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
  const [client, setClient] = useState<TaiiNetClient<MicroblogSchema> | null>(null);
  const [stats, setStats] = useState<TaiiNetStats | null>(null);
  const [pubkey, setPubkey] = useState<string>("");
  const [renderLatencyMs, setRenderLatencyMs] = useState<number | null>(null);
  const mountTimeRef = useRef<number>(
    typeof performance !== "undefined" ? performance.now() : 0,
  );
  const firstRenderRecordedRef = useRef(false);

  const [view, setView] = useState<FeedView>({ kind: "global" });
  const [posts, setPosts] = useState<MaterializedDoc<PostPayload>[]>([]);
  const [allPostsForCounts, setAllPostsForCounts] = useState<
    MaterializedDoc<PostPayload>[]
  >([]);
  const [profiles, setProfiles] = useState<MaterializedDoc<ProfilePayload>[]>([]);
  const [handles, setHandles] = useState<MaterializedDoc<HandleClaimPayload>[]>([]);
  const [reactions, setReactions] = useState<MaterializedDoc<ReactionPayload>[]>([]);
  const [follows, setFollows] = useState<MaterializedDoc<FollowPayload>[]>([]);

  // Composer state
  const [composerText, setComposerText] = useState("");
  const [replyTarget, setReplyTarget] = useState<MaterializedDoc<PostPayload> | null>(
    null,
  );
  const [pendingAttachments, setPendingAttachments] = useState<BlobManifest[]>([]);
  const [uploadingMedia, setUploadingMedia] = useState(false);
  const [composerError, setComposerError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const avatarInputRef = useRef<HTMLInputElement | null>(null);

  // Profile & Identity modals
  const [editingProfile, setEditingProfile] = useState(false);
  const [displayNameInput, setDisplayNameInput] = useState("");
  const [handleInput, setHandleInput] = useState("");
  const [bioInput, setBioInput] = useState("");
  const [avatarDraft, setAvatarDraft] = useState<BlobManifest | undefined>(undefined);
  const [profileError, setProfileError] = useState<string | null>(null);

  const [showKeyModal, setShowKeyModal] = useState(false);
  const [showSocialImport, setShowSocialImport] = useState(false);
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

  // Initialize TaiiNet client (auto-connects to `/api/taiinet` on Vercel or `?relay=`)
  useEffect(() => {
    let active = true;
    let instance: TaiiNetClient<MicroblogSchema> | null = null;

    const params = new URLSearchParams(window.location.search);
    const relayParam = params.get("relay") ?? process.env.NEXT_PUBLIC_TAIINET_RELAY;
    const dbName = params.get("db") ?? "taiinet-microblog-v1";
    const iceTimeoutMs = params.get("iceTimeoutMs")
      ? Number(params.get("iceTimeoutMs"))
      : 8000;
    const disableWebRTC = params.get("disableWebRTC") === "1";
    const enablePublicTrackers =
      params.get("publicTrackers") === "1" ||
      (!relayParam &&
        !window.location.hostname.startsWith("127.") &&
        window.location.hostname !== "localhost");

    setBrowserOffline(!navigator.onLine);

    void (async () => {
      // Zero-config default: use same-origin `/api/taiinet` Vercel rolling cache
      // plus public WebTorrent WSS trackers on live deployments so browsers always
      // discover each other P2P even with zero Vercel storage or during a DB outage!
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
        reconnectMs: 1000,
      });

      if (!active) {
        await c.close();
        return;
      }

      // Restore user hosting preferences from IndexedDB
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
            typeof prefs.maxEventsBudget === "number" ? prefs.maxEventsBudget : 2500;
          const blBudget =
            typeof prefs.maxBlobMbBudget === "number" ? prefs.maxBlobMbBudget : 50;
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

  // Persist hosting preferences whenever changed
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

    const unsubAllPosts = client
      .collection("posts")
      .watch({}, { sort: { createdAt: -1 } }, (docs) => {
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
      unsubAllPosts();
    };
  }, [client]);

  // Keep user-pinned `#hashtags` subscribed on the mesh so browser actively seeds them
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
    if (!client || view.kind === "hosting") return;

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
      const authors = Array.from(new Set([pubkey, ...myFollowingPubkeys])).filter(
        Boolean,
      );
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

  // Map normalized handle -> owning pubkey (first-claim-wins)
  const handleOwnerMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const h of handles) {
      map.set(h.handle, h.owner);
    }
    return map;
  }, [handles]);

  // Map pubkey -> verified claimed handle
  const verifiedHandleByPubkey = useMemo(() => {
    const map = new Map<string, string>();
    for (const h of handles) {
      map.set(h.owner, h.handle);
    }
    return map;
  }, [handles]);

  const myProfile = profileMap.get(pubkey) ?? null;
  const myVerifiedHandle = verifiedHandleByPubkey.get(pubkey) ?? myProfile?.handle ?? "";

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

  const repliesByParent = useMemo(() => {
    const map = new Map<string, MaterializedDoc<PostPayload>[]>();
    for (const p of allPostsForCounts) {
      if (!p.replyTo) continue;
      const list = map.get(p.replyTo) ?? [];
      list.push(p);
      map.set(p.replyTo, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.createdAt - b.createdAt);
    }
    return map;
  }, [allPostsForCounts]);

  const trendingTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of allPostsForCounts) {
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
    const currentReply = replyTarget;
    const currentAttachments = pendingAttachments;
    setComposerText("");
    setReplyTarget(null);
    setPendingAttachments([]);

    try {
      const tags = extractHashtags(effectiveText);
      await client.collection("posts").put({
        author: client.getIdentity().pubkey,
        text: effectiveText,
        tags,
        ...(currentReply ? { replyTo: currentReply.entityId } : {}),
        ...(currentAttachments.length > 0
          ? { attachments: currentAttachments }
          : {}),
      });
    } catch (err) {
      setComposerText(text);
      setReplyTarget(currentReply);
      setPendingAttachments(currentAttachments);
      setComposerError(err instanceof Error ? err.message : String(err));
    }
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

      // First-claim-wins uniqueness check against network handle registry
      const existingClaim = await client.collection("handles").get(normalized);
      const ownerInMap = handleOwnerMap.get(normalized);
      const currentOwner = existingClaim?.owner ?? ownerInMap ?? null;

      if (currentOwner && currentOwner !== pubkey) {
        setProfileError(
          `"@${normalized}" is already in use. Please choose a different handle.`,
        );
        return;
      }

      // Release old handle if switching to a new one
      if (myVerifiedHandle && myVerifiedHandle !== normalized) {
        await client.collection("handles").delete(myVerifiedHandle).catch(() => {});
      }

      if (currentOwner !== pubkey) {
        await client
          .collection("handles")
          .put({ handle: normalized, owner: pubkey }, { entityId: normalized });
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
    await navigator.clipboard?.writeText(client.exportRecoveryKey()).catch(() => {});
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
      setKeyStatus("Identity imported successfully!");
      setTimeout(() => setKeyStatus(null), 2500);
    } catch (err) {
      setKeyStatus(err instanceof Error ? err.message : "Invalid recovery key");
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

  // Automatically subscribe to network index topics when user searches `#tag` or `@handle`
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
        const prof = profileMap.get(p.author);
        const handle = (
          verifiedHandleByPubkey.get(p.author) ??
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
          (p.tags ?? []).some((t) => t.toLowerCase().includes(normalizedSearch)) ||
          handle.includes(normalizedSearch) ||
          displayName.includes(normalizedSearch)
        );
      });
    }

    if (view.kind === "tag" || view.kind === "user") return posts;
    return posts.filter((p) => !p.replyTo);
  }, [
    posts,
    allPostsForCounts,
    view.kind,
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
            className="text-cyan-400 hover:text-cyan-300 hover:underline font-medium"
          >
            {part}
          </button>
        );
      }
      return <React.Fragment key={idx}>{part}</React.Fragment>;
    });
  };

  const renderAuthorHeader = (authorPubkey: string, createdAt: number, small = false) => {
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
            className="font-semibold text-slate-100 hover:text-cyan-300 truncate"
          >
            {name}
          </button>
          <button
            type="button"
            onClick={() => setView({ kind: "user", pubkey: authorPubkey })}
            className="text-xs text-slate-400 hover:text-cyan-400 truncate"
          >
            {handle}
          </button>
          <span className="text-xs text-slate-500">·</span>
          <span className="text-xs text-slate-500 whitespace-nowrap">
            {formatRelativeTime(createdAt)}
          </span>
        </div>
      </div>
    );
  };

  const totalConnectedSeeders = (stats?.wsRelays ?? 0) + (stats?.httpRelays ?? 0);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <div className="mx-auto max-w-7xl px-4 py-5 grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* LEFT RAIL: Brand, Feeds, Profile */}
        <aside className="lg:col-span-3 space-y-4">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
            <div className="flex items-center gap-2.5">
              <div className="h-9 w-9 rounded-xl bg-gradient-to-br from-cyan-400 to-indigo-500 flex items-center justify-center shadow-lg shadow-cyan-500/20">
                <Radio className="h-5 w-5 text-slate-950" />
              </div>
              <div>
                <h1 className="text-lg font-bold tracking-tight">TaiiNet</h1>
                <p className="text-[11px] text-slate-400">
                  Decentralized P2P Microblog
                </p>
              </div>
            </div>

            <nav className="mt-5 space-y-1">
              <button
                type="button"
                data-testid="nav-global"
                onClick={() => setView({ kind: "global" })}
                className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-sm font-medium transition ${
                  view.kind === "global"
                    ? "bg-cyan-500/15 text-cyan-300 border border-cyan-500/30"
                    : "text-slate-300 hover:bg-slate-800"
                }`}
              >
                <Globe className="h-4 w-4" />
                Global Feed
              </button>
              <button
                type="button"
                data-testid="nav-following"
                onClick={() => setView({ kind: "following" })}
                className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-sm font-medium transition ${
                  view.kind === "following"
                    ? "bg-cyan-500/15 text-cyan-300 border border-cyan-500/30"
                    : "text-slate-300 hover:bg-slate-800"
                }`}
              >
                <Users className="h-4 w-4" />
                Following ({myFollowingPubkeys.length})
              </button>
              <button
                type="button"
                data-testid="nav-my-profile"
                onClick={() => pubkey && setView({ kind: "user", pubkey })}
                className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-sm font-medium transition ${
                  view.kind === "user" && view.pubkey === pubkey
                    ? "bg-cyan-500/15 text-cyan-300 border border-cyan-500/30"
                    : "text-slate-300 hover:bg-slate-800"
                }`}
              >
                <User className="h-4 w-4" />
                My Profile
              </button>
              <button
                type="button"
                data-testid="nav-hosting"
                onClick={() => setView({ kind: "hosting" })}
                className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-sm font-medium transition ${
                  view.kind === "hosting"
                    ? "bg-cyan-500/15 text-cyan-300 border border-cyan-500/30"
                    : "text-slate-300 hover:bg-slate-800"
                }`}
              >
                <HardDrive className="h-4 w-4" />
                Hosting & Nodes
              </button>
              <button
                type="button"
                data-testid="btn-import-social"
                disabled={!client}
                onClick={() => setShowSocialImport(true)}
                className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-sm font-medium text-cyan-300 bg-slate-800/60 border border-slate-700/80 hover:bg-slate-800 hover:border-cyan-500/40 transition disabled:opacity-40"
              >
                <CloudDownload className="h-4 w-4" />
                Import Posts
              </button>
            </nav>
          </div>

          {/* Identity & Profile Card */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Your Identity
              </span>
              <button
                type="button"
                data-testid="btn-keys"
                onClick={() => setShowKeyModal((v) => !v)}
                className="inline-flex items-center gap-1 text-xs text-cyan-400 hover:text-cyan-300"
              >
                <KeyRound className="h-3.5 w-3.5" />
                Keys
              </button>
            </div>

            {!editingProfile ? (
              <div className="space-y-2">
                <div className="flex items-center gap-3">
                  <AvatarBadge
                    client={client}
                    manifest={myProfile?.avatar}
                    name={myProfile?.displayName || (pubkey ? shortKey(pubkey) : "?")}
                    size="lg"
                  />
                  <div className="min-w-0">
                    <div
                      data-testid="profile-display-name"
                      className="font-semibold text-slate-100 truncate"
                    >
                      {myProfile?.displayName ||
                        (pubkey ? `Peer ${shortKey(pubkey)}` : "Loading…")}
                    </div>
                    <div
                      data-testid="profile-handle"
                      className="text-xs text-cyan-400 font-mono truncate"
                    >
                      @{myVerifiedHandle || (pubkey ? pubkey.slice(0, 8) : "...")}
                    </div>
                  </div>
                </div>
                {myProfile?.bio && (
                  <p className="text-xs text-slate-300 leading-relaxed">
                    {myProfile.bio}
                  </p>
                )}
                <div
                  data-testid="identity-pubkey"
                  className="text-[11px] font-mono text-slate-500 truncate"
                  title={pubkey}
                >
                  {pubkey ? `ed25519:${shortKey(pubkey)}` : ""}
                </div>
                <button
                  type="button"
                  data-testid="btn-edit-profile"
                  onClick={() => {
                    setProfileError(null);
                    setEditingProfile(true);
                  }}
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
                >
                  Edit Profile
                </button>
              </div>
            ) : (
              <form onSubmit={handleSaveProfile} className="space-y-2.5">
                {/* Avatar Upload */}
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
                      onChange={(e) => void handleAvatarSelected(e.target.files)}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => avatarInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700"
                    >
                      <Camera className="h-3.5 w-3.5" />
                      Change Photo
                    </button>
                    {avatarDraft && (
                      <button
                        type="button"
                        onClick={() => setAvatarDraft(undefined)}
                        className="block text-[11px] text-slate-400 hover:text-rose-400"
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
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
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
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
                />
                <textarea
                  data-testid="input-bio"
                  rows={2}
                  maxLength={200}
                  placeholder="Short bio..."
                  value={bioInput}
                  onChange={(e) => setBioInput(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
                />
                {profileError && (
                  <div
                    data-testid="profile-error"
                    className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-300"
                  >
                    {profileError}
                  </div>
                )}
                <div className="flex gap-2">
                  <button
                    type="submit"
                    data-testid="btn-save-profile"
                    className="flex-1 rounded-lg bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400"
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingProfile(false);
                      setProfileError(null);
                    }}
                    className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}

            {showKeyModal && client && (
              <div className="mt-3 pt-3 border-t border-slate-800 space-y-2">
                <div className="text-[11px] text-slate-400">
                  Recovery key (Ed25519 private key stored locally in IndexedDB):
                </div>
                <div className="flex items-center gap-1.5">
                  <code className="flex-1 truncate rounded bg-slate-950 px-2 py-1 text-[10px] text-amber-300 border border-slate-800">
                    {client.exportRecoveryKey()}
                  </code>
                  <button
                    type="button"
                    onClick={handleCopyRecoveryKey}
                    className="rounded bg-slate-800 p-1.5 text-slate-300 hover:text-white"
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
                    className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] font-mono text-slate-200"
                  />
                  <button
                    type="submit"
                    className="w-full rounded bg-slate-800 py-1 text-[11px] font-medium text-cyan-300 hover:bg-slate-700"
                  >
                    Import Keypair
                  </button>
                </form>
                {keyStatus && (
                  <div className="text-[11px] text-emerald-400">{keyStatus}</div>
                )}
              </div>
            )}
          </div>
        </aside>

        {/* CENTER COLUMN: Timeline OR Hosting & Nodes */}
        <main className="lg:col-span-6 space-y-4">
          {view.kind === "hosting" && client ? (
            <HostingPanel
              client={client}
              pubkey={pubkey}
              stats={stats}
              pinnedTags={pinnedTags}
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
                <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-500" />
                <input
                  data-testid="search-input"
                  type="text"
                  placeholder="Search posts, #hashtags, or @users..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full rounded-2xl border border-slate-800 bg-slate-900/80 pl-10 pr-9 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
                />
                {searchQuery && (
                  <button
                    type="button"
                    data-testid="btn-clear-search"
                    onClick={() => setSearchQuery("")}
                    className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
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
                  className="rounded-2xl border border-slate-800 bg-slate-900/70 p-3.5 space-y-2"
                >
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Matching Accounts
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
                          className="inline-flex items-center gap-2 rounded-xl border border-slate-800 bg-slate-950/80 px-3 py-1.5 text-xs hover:border-cyan-500/40"
                        >
                          <AvatarBadge
                            client={client}
                            manifest={prof.avatar}
                            name={prof.displayName}
                            size="sm"
                          />
                          <span className="font-medium text-slate-100">
                            {prof.displayName}
                          </span>
                          <span className="text-cyan-400 font-mono">
                            @{claimed}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Active View Header */}
              <div className="flex items-center justify-between rounded-2xl border border-slate-800 bg-slate-900/70 px-4 py-3">
                <div className="flex items-center gap-2">
                  {view.kind === "global" && (
                    <>
                      <Globe className="h-4 w-4 text-cyan-400" />
                      <h2 className="font-semibold text-sm">Global Timeline</h2>
                    </>
                  )}
                  {view.kind === "following" && (
                    <>
                      <Users className="h-4 w-4 text-cyan-400" />
                      <h2 className="font-semibold text-sm">
                        Following Timeline
                      </h2>
                    </>
                  )}
                  {view.kind === "tag" && (
                    <>
                      <Hash className="h-4 w-4 text-cyan-400" />
                      <h2
                        className="font-semibold text-sm"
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
                        <h2 className="font-semibold text-sm">
                          {profileMap.get(view.pubkey)?.displayName ||
                            `Peer ${shortKey(view.pubkey)}`}
                        </h2>
                        <div className="text-[11px] font-mono text-slate-400">
                          @
                          {verifiedHandleByPubkey.get(view.pubkey) ??
                            view.pubkey.slice(0, 8)}
                        </div>
                      </div>
                      {view.pubkey !== pubkey && (
                        <button
                          type="button"
                          data-testid="btn-toggle-follow"
                          onClick={() => handleToggleFollow(view.pubkey)}
                          className={`ml-2 inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold transition ${
                            myFollowingPubkeys.includes(view.pubkey)
                              ? "border border-slate-700 bg-slate-800 text-slate-200 hover:border-rose-500/50 hover:text-rose-300"
                              : "bg-cyan-500 text-slate-950 hover:bg-cyan-400"
                          }`}
                        >
                          {myFollowingPubkeys.includes(view.pubkey) ? (
                            <>
                              <UserCheck className="h-3.5 w-3.5" /> Following
                            </>
                          ) : (
                            <>
                              <UserPlus className="h-3.5 w-3.5" /> Follow
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {view.kind !== "global" && (
                  <button
                    type="button"
                    onClick={() => setView({ kind: "global" })}
                    className="text-xs text-slate-400 hover:text-cyan-300"
                  >
                    Back to Global
                  </button>
                )}
              </div>

              {/* Offline Banner */}
              {(browserOffline || stats?.offline) && (
                <div
                  data-testid="offline-banner"
                  className="flex items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200"
                >
                  <WifiOff className="h-4 w-4 shrink-0" />
                  <span>
                    You&apos;re offline — showing posts saved on your device.
                    Anything you post now will sync automatically once you
                    reconnect.
                  </span>
                </div>
              )}

              {/* Composer with File & Image Support */}
              <form
                onSubmit={handlePublish}
                className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 space-y-3"
              >
                {replyTarget && (
                  <div className="flex items-center justify-between rounded-lg bg-slate-950/90 border border-slate-800 px-3 py-1.5 text-xs text-slate-400">
                    <span className="truncate">
                      Replying to{" "}
                      <strong className="text-slate-200">
                        {profileMap.get(replyTarget.author)?.displayName ||
                          shortKey(replyTarget.author)}
                      </strong>
                      : “{replyTarget.text.slice(0, 60)}”
                    </span>
                    <button
                      type="button"
                      onClick={() => setReplyTarget(null)}
                      className="ml-2 text-slate-500 hover:text-slate-200"
                    >
                      ×
                    </button>
                  </div>
                )}

                <textarea
                  data-testid="composer-input"
                  rows={3}
                  placeholder="Share a post, image, or file... Use #hashtags to organize topics."
                  value={composerText}
                  onChange={(e) => setComposerText(e.target.value)}
                  className="w-full resize-none rounded-xl border border-slate-800 bg-slate-950/90 p-3 text-sm text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
                />

                {/* Pending File/Image Attachments */}
                {pendingAttachments.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {pendingAttachments.map((att) => (
                      <div
                        key={att.hash}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-200"
                      >
                        <Paperclip className="h-3 w-3 text-cyan-400" />
                        <span className="max-w-[160px] truncate">{att.name}</span>
                        <span className="text-[10px] text-slate-500">
                          ({formatBytes(att.size)})
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setPendingAttachments((prev) =>
                              prev.filter((a) => a.hash !== att.hash),
                            )
                          }
                          className="text-slate-400 hover:text-rose-400"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {composerError && (
                  <div className="text-xs text-rose-400">{composerError}</div>
                )}

                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs">
                    <input
                      ref={fileInputRef}
                      data-testid="input-post-files"
                      type="file"
                      multiple
                      onChange={(e) => void handleAttachFiles(e.target.files)}
                      className="hidden"
                    />
                    <button
                      type="button"
                      data-testid="btn-attach-file"
                      disabled={!client || uploadingMedia}
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-40"
                    >
                      <ImagePlus className="h-3.5 w-3.5 text-cyan-400" />
                      {uploadingMedia ? "Chunking…" : "Attach"}
                    </button>

                    <span
                      className={
                        composerText.length > 280
                          ? "text-rose-400 font-semibold"
                          : composerText.length > 240
                            ? "text-amber-400"
                            : "text-slate-500"
                      }
                    >
                      {composerText.length} / 280
                    </span>

                    {extractHashtags(composerText).map((tag) => (
                      <span
                        key={tag}
                        className="rounded-full bg-cyan-500/10 border border-cyan-500/20 px-2 py-0.5 text-[11px] text-cyan-300"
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
                      (!composerText.trim() && pendingAttachments.length === 0) ||
                      composerText.length > 280
                    }
                    className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-cyan-400 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <Send className="h-3.5 w-3.5" />
                    {replyTarget ? "Reply" : "Post"}
                  </button>
                </div>
              </form>

              {/* Posts Feed */}
              <div data-testid="feed-list" className="space-y-3">
                {topLevelPosts.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/30 p-10 text-center text-sm text-slate-500">
                    No posts yet here. Write the first post above!
                  </div>
                ) : (
                  topLevelPosts.map((post) => {
                    const likeSet = reactionSummary.likes.get(post.entityId);
                    const repostSet = reactionSummary.reposts.get(post.entityId);
                    const likedByMe = likeSet?.has(pubkey) ?? false;
                    const repostedByMe = repostSet?.has(pubkey) ?? false;
                    const replies = repliesByParent.get(post.entityId) ?? [];
                    const isMine = post.pubkey === pubkey;

                    return (
                      <article
                        key={post.entityId}
                        data-testid="post-card"
                        data-entity-id={post.entityId}
                        className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 space-y-3 transition hover:border-slate-700"
                      >
                        <div className="flex items-start justify-between gap-2">
                          {renderAuthorHeader(post.author, post.createdAt)}
                          {isMine && (
                            <button
                              type="button"
                              data-testid="btn-delete-post"
                              onClick={() => handleDeletePost(post.entityId)}
                              className="text-slate-500 hover:text-rose-400 p-1 rounded-lg hover:bg-slate-800"
                              title="Delete post"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>

                        <p
                          data-testid="post-text"
                          className="text-sm text-slate-200 whitespace-pre-wrap break-words leading-relaxed"
                        >
                          {renderPostText(post.text)}
                        </p>

                        {post.attachments && post.attachments.length > 0 && (
                          <div className="space-y-2">
                            {post.attachments.map((att) => (
                              <PostAttachmentItem
                                key={att.hash}
                                client={client}
                                manifest={att}
                              />
                            ))}
                          </div>
                        )}

                        <div className="flex items-center gap-5 pt-1 text-xs text-slate-400">
                          <button
                            type="button"
                            data-testid="btn-reply"
                            onClick={() => setReplyTarget(post)}
                            className="inline-flex items-center gap-1.5 hover:text-cyan-300 transition"
                          >
                            <MessageSquare className="h-3.5 w-3.5" />
                            <span data-testid="reply-count">
                              {replies.length}
                            </span>
                          </button>

                          <button
                            type="button"
                            data-testid="btn-like"
                            onClick={() =>
                              handleToggleReaction(post.entityId, "like")
                            }
                            className={`inline-flex items-center gap-1.5 transition ${
                              likedByMe
                                ? "text-rose-400 font-semibold"
                                : "hover:text-rose-400"
                            }`}
                          >
                            <Heart
                              className={`h-3.5 w-3.5 ${likedByMe ? "fill-rose-400" : ""}`}
                            />
                            <span data-testid="like-count">
                              {likeSet?.size ?? 0}
                            </span>
                          </button>

                          <button
                            type="button"
                            data-testid="btn-repost"
                            onClick={() =>
                              handleToggleReaction(post.entityId, "repost")
                            }
                            className={`inline-flex items-center gap-1.5 transition ${
                              repostedByMe
                                ? "text-emerald-400 font-semibold"
                                : "hover:text-emerald-400"
                            }`}
                          >
                            <Repeat2 className="h-3.5 w-3.5" />
                            <span data-testid="repost-count">
                              {repostSet?.size ?? 0}
                            </span>
                          </button>
                        </div>

                        {/* Inline Replies */}
                        {replies.length > 0 && (
                          <div className="mt-3 pl-3.5 border-l-2 border-slate-800 space-y-2.5">
                            {replies.map((reply) => (
                              <div
                                key={reply.entityId}
                                data-testid="reply-card"
                                className="rounded-xl bg-slate-950/60 border border-slate-800/80 p-3 space-y-1.5"
                              >
                                <div className="flex items-center justify-between">
                                  {renderAuthorHeader(
                                    reply.author,
                                    reply.createdAt,
                                    true,
                                  )}
                                  {reply.pubkey === pubkey && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        handleDeletePost(reply.entityId)
                                      }
                                      className="text-slate-500 hover:text-rose-400"
                                    >
                                      <Trash2 className="h-3 w-3" />
                                    </button>
                                  )}
                                </div>
                                <p className="text-xs text-slate-300 whitespace-pre-wrap break-words">
                                  {renderPostText(reply.text)}
                                </p>
                              </div>
                            ))}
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

        {/* RIGHT RAIL: Clean Read-Only Network Status & Trending Tags */}
        <aside className="lg:col-span-3 space-y-4">
          <div
            data-testid="network-hud"
            className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 space-y-3.5"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Activity className="h-4 w-4 text-cyan-400" />
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                  Network Status
                </h3>
              </div>
              <span
                data-testid="hud-sync-status"
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                  stats?.syncStatus === "synced"
                    ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                    : stats?.syncStatus === "syncing"
                      ? "bg-cyan-500/15 text-cyan-300 border border-cyan-500/30"
                      : stats?.syncStatus === "idle"
                        ? "bg-indigo-500/15 text-indigo-300 border border-indigo-500/30"
                        : "bg-amber-500/15 text-amber-300 border border-amber-500/30"
                }`}
              >
                {stats?.syncStatus ?? "offline"}
              </span>
            </div>

            <p className="text-[11px] text-slate-400 leading-relaxed">
              This app runs on TaiiNet — your browser stores data locally and
              syncs directly with peers instead of a central database.
            </p>

            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-xl bg-slate-950/80 border border-slate-800 p-2.5">
                <div className="text-[10px] text-slate-400">Direct Peers</div>
                <div
                  data-testid="hud-webrtc-peers"
                  className="text-lg font-bold text-cyan-400"
                >
                  {stats?.webrtcPeers ?? 0}
                </div>
              </div>
              <div className="rounded-xl bg-slate-950/80 border border-slate-800 p-2.5">
                <div className="text-[10px] text-slate-400">Seeder Nodes</div>
                <div
                  data-testid="hud-ws-relays"
                  className="text-lg font-bold text-indigo-400"
                >
                  {totalConnectedSeeders}
                </div>
              </div>
              <div className="rounded-xl bg-slate-950/80 border border-slate-800 p-2.5">
                <div className="text-[10px] text-slate-400">Saved Locally</div>
                <div
                  data-testid="hud-local-events"
                  className="text-lg font-bold text-slate-100"
                >
                  {stats?.localEventCount ?? 0}
                </div>
              </div>
              <div className="rounded-xl bg-slate-950/80 border border-slate-800 p-2.5">
                <div className="text-[10px] text-slate-400">Sync Rounds</div>
                <div
                  data-testid="hud-neg-syncs"
                  className="text-lg font-bold text-emerald-400"
                >
                  {stats?.negentropySyncsCompleted ?? 0}
                </div>
              </div>
            </div>

            <div className="space-y-1 text-[11px] text-slate-400 font-mono">
              <div className="flex justify-between">
                <span>Traffic (TX / RX):</span>
                <span className="text-slate-200">
                  {formatBytes(stats?.bytesSent ?? 0)} /{" "}
                  {formatBytes(stats?.bytesReceived ?? 0)}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Rejected invalid:</span>
                <span
                  data-testid="hud-dropped-invalid"
                  className="text-amber-300"
                >
                  {stats?.eventsDroppedInvalid ?? 0}
                </span>
              </div>
              {(stats?.publicTrackers ?? 0) > 0 && (
                <div className="flex justify-between">
                  <span>P2P discovery:</span>
                  <span
                    data-testid="hud-public-trackers"
                    className="text-cyan-300"
                  >
                    {stats?.publicTrackers} open trackers
                  </span>
                </div>
              )}
              {renderLatencyMs !== null && (
                <div className="flex justify-between">
                  <span>Local cold load:</span>
                  <span
                    data-testid="hud-cold-render"
                    className="text-emerald-300"
                  >
                    {renderLatencyMs} ms
                  </span>
                </div>
              )}
            </div>

            {stats?.natFallback && (
              <div
                data-testid="hud-nat-fallback"
                className="flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200"
              >
                <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                <span>Using relay fallback (strict network firewall)</span>
              </div>
            )}

            <button
              type="button"
              data-testid="btn-open-hosting"
              onClick={() => setView({ kind: "hosting" })}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl border border-slate-700 bg-slate-800/80 px-3 py-2 text-xs font-medium text-cyan-300 hover:bg-slate-800 transition"
            >
              <HardDrive className="h-3.5 w-3.5" />
              Host Your Own Node & Manage Storage
            </button>
          </div>

          {/* Trending Hashtags */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 space-y-2.5">
            <div className="flex items-center gap-2">
              <Hash className="h-4 w-4 text-cyan-400" />
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Active Topics
              </h3>
            </div>
            {trendingTags.length === 0 ? (
              <p className="text-xs text-slate-500">
                Post with #hashtags to create topic feeds.
              </p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {trendingTags.map(([tag, count]) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => setView({ kind: "tag", tag })}
                    className="inline-flex items-center gap-1 rounded-full border border-slate-800 bg-slate-950/80 px-2.5 py-1 text-xs text-cyan-300 hover:border-cyan-500/40"
                  >
                    #{tag}
                    <span className="text-[10px] text-slate-500">{count}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </aside>
      </div>

      {showSocialImport && client && (
        <SocialImportModal
          client={client}
          onClose={() => setShowSocialImport(false)}
        />
      )}
    </div>
  );
}

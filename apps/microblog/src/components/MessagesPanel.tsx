"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  Check,
  Copy,
  ImagePlus,
  KeyRound,
  Lock,
  MessageSquare,
  Plus,
  Send,
  ShieldCheck,
  UserMinus,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import {
  type BlobManifest,
  createEvent,
  decryptBlobBytes,
  deriveDmChannel,
  deriveInboxTopic,
  encryptBlobBytes,
  EpochKeyRing,
  makeEntityId,
  type MaterializedDoc,
  openSignedEvent,
  randomLocalId,
  sealForRecipient,
  sealSignedEvent,
  type TaiiEvent,
  type TaiiNetClient,
} from "taiinet";
import { AvatarBadge } from "@/components/BlobMedia";
import { extractPastedFiles } from "@/lib/media";
import {
  type EncryptedBlobRef,
  type EnvelopePayload,
  formatBytes,
  formatRelativeTime,
  type MicroblogSchema,
  normalizeHandle,
  type ProfilePayload,
  shortKey,
} from "@/lib/schema";
import { useAutoScroll } from "@/lib/useAutoScroll";
import type {
  InboxNoticePayload,
  LocalGroupChatRecord,
  UserVaultState,
} from "@/lib/vault";

interface DecryptedChatMessage {
  id: string;
  pubkey: string;
  createdAt: number;
  epoch: number;
  text: string;
  attachments?: EncryptedBlobRef[];
}

interface MessagesPanelProps {
  client: TaiiNetClient<MicroblogSchema>;
  pubkey: string;
  vault: UserVaultState;
  onUpdateVault: (updater: (prev: UserVaultState) => UserVaultState) => void;
  profileMap: Map<string, MaterializedDoc<ProfilePayload>>;
  handleOwnerMap: Map<string, string>;
  verifiedHandleByPubkey: Map<string, string>;
  initialTarget?: { kind: "dm"; peerPubkey: string } | { kind: "group"; groupId: string } | null;
}

function EncryptedImagePreview({
  client,
  blobRef,
}: {
  client: TaiiNetClient<MicroblogSchema>;
  blobRef: EncryptedBlobRef;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const encBytes = await client.getBlob(blobRef.manifest);
        if (!encBytes || !active) {
          if (active) setFailed(true);
          return;
        }
        const plain = decryptBlobBytes(encBytes, blobRef.keyB64, blobRef.nonceB64);
        const blob = new Blob(
          [
            plain.buffer.slice(
              plain.byteOffset,
              plain.byteOffset + plain.byteLength,
            ) as ArrayBuffer,
          ],
          { type: blobRef.manifest.mimeType || "application/octet-stream" },
        );
        const objUrl = URL.createObjectURL(blob);
        if (active) setUrl(objUrl);
      } catch {
        if (active) setFailed(true);
      }
    })();
    return () => {
      active = false;
    };
  }, [client, blobRef.manifest.hash, blobRef.keyB64, blobRef.nonceB64]);

  const isImg = blobRef.manifest.mimeType.startsWith("image/");

  if (failed) {
    return (
      <div className="border border-zinc-800 bg-[#09090b] px-3 py-2 font-mono text-[11px] text-zinc-500">
        Awaiting encrypted blob {blobRef.manifest.name}…
      </div>
    );
  }
  if (!url) {
    return (
      <div className="border border-zinc-800 bg-[#09090b] px-3 py-2 font-mono text-[11px] text-zinc-400">
        Decrypting {blobRef.manifest.name}…
      </div>
    );
  }
  if (isImg) {
    return (
      <div
        data-testid="dm-encrypted-image"
        className="overflow-hidden border border-zinc-800 bg-[#09090b] max-w-sm"
      >
        <img
          src={url}
          alt={blobRef.manifest.name}
          className="max-h-72 w-full object-contain bg-black"
        />
        <div className="flex items-center justify-between px-2.5 py-1 font-mono text-[10px] text-emerald-400 border-t border-zinc-800">
          <span className="truncate text-zinc-400">{blobRef.manifest.name}</span>
          <span className="inline-flex items-center gap-1 shrink-0">
            <Lock className="h-2.5 w-2.5" /> E2EE ·{" "}
            {formatBytes(blobRef.manifest.size)}
          </span>
        </div>
      </div>
    );
  }
  return (
    <a
      href={url}
      download={blobRef.manifest.name}
      className="inline-flex items-center gap-2 border border-zinc-800 bg-[#09090b] px-3 py-1.5 font-mono text-xs text-emerald-300 hover:border-zinc-600"
    >
      <Lock className="h-3 w-3" />
      {blobRef.manifest.name} ({formatBytes(blobRef.manifest.size)})
    </a>
  );
}

export function MessagesPanel({
  client,
  pubkey,
  vault,
  onUpdateVault,
  profileMap,
  handleOwnerMap,
  verifiedHandleByPubkey,
  initialTarget,
}: MessagesPanelProps) {
  type ActiveConvo =
    | { kind: "dm"; peerPubkey: string }
    | { kind: "group"; groupId: string }
    | null;

  const [active, setActive] = useState<ActiveConvo>(
    initialTarget ??
      (vault.dmPeers[0]
        ? { kind: "dm", peerPubkey: vault.dmPeers[0] }
        : Object.keys(vault.groupChats)[0]
          ? { kind: "group", groupId: Object.keys(vault.groupChats)[0]! }
          : null),
  );

  // Add DM by handle
  const [dmHandleInput, setDmHandleInput] = useState("");
  const [dmError, setDmError] = useState<string | null>(null);

  // Create Group Chat modal
  const [showCreateGroup, setShowCreateGroup] = useState(false);
  const [groupName, setGroupName] = useState("");
  const [groupHandlesInput, setGroupHandlesInput] = useState("");
  const [groupIncludeHistory, setGroupIncludeHistory] = useState(false);

  // Add member to existing group
  const [addMemberInput, setAddMemberInput] = useState("");
  const [showMembersDrawer, setShowMembersDrawer] = useState(false);

  // Messages & typing state
  const [rawEnvelopes, setRawEnvelopes] = useState<
    MaterializedDoc<EnvelopePayload>[]
  >([]);
  const [msgText, setMsgText] = useState("");
  const [pendingBlobs, setPendingBlobs] = useState<EncryptedBlobRef[]>([]);
  const [typingPeers, setTypingPeers] = useState<Record<string, number>>({});
  const [copiedPin, setCopiedPin] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const resolveHandleOrPubkey = (raw: string): string | null => {
    const clean = normalizeHandle(raw);
    if (!clean) return null;
    if (handleOwnerMap.has(clean)) return handleOwnerMap.get(clean)!;
    const rawTrim = raw.trim().toLowerCase();
    if (/^[0-9a-f]{64}$/.test(rawTrim)) return rawTrim;
    return null;
  };

  // Derive active opaque topic + key resolver
  const activeMeta = useMemo(() => {
    if (!active) return null;
    if (active.kind === "dm") {
      const dm = deriveDmChannel(client.getIdentity(), active.peerPubkey);
      return {
        topicId: dm.topicId,
        currentEpoch: 0,
        getEncryptKey: () => dm.key,
        getDecryptKey: (ep: number) => (ep === 0 ? dm.key : undefined),
      };
    }
    const group = vault.groupChats[active.groupId];
    if (!group) return null;
    const ring = EpochKeyRing.fromJSON(group.keyring);
    return {
      topicId: ring.topicId,
      currentEpoch: ring.getCurrentEpoch(),
      getEncryptKey: () => ring.getCurrentKey(),
      getDecryptKey: (ep: number) => ring.getKey(ep),
      group,
    };
  }, [active, client, vault.groupChats]);

  // Watch blind-seeded encrypted envelopes for active DM or Group Chat
  useEffect(() => {
    if (!activeMeta) {
      setRawEnvelopes([]);
      return;
    }
    const unsub = client
      .collection("envelopes")
      .watch(
        { topic: activeMeta.topicId },
        { sort: { createdAt: 1 } },
        setRawEnvelopes,
      );

    // Ephemeral typing indicator subscription
    const ephTopic = `eph:chat:${activeMeta.topicId}`;
    client.getMesh().subscribe([ephTopic]);
    const unsubEph = client.onEphemeral(ephTopic, (msg) => {
      if (msg.pubkey === pubkey) return;
      const p = msg.payload as { typing?: boolean } | null;
      if (p?.typing) {
        setTypingPeers((prev) => ({ ...prev, [msg.pubkey]: Date.now() }));
      }
    });

    return () => {
      unsub();
      unsubEph();
      client.getMesh().unsubscribe([ephTopic]);
    };
  }, [client, activeMeta?.topicId, pubkey]);

  // Expire stale typing indicators
  useEffect(() => {
    const id = setInterval(() => {
      const now = Date.now();
      setTypingPeers((prev) => {
        const next: Record<string, number> = {};
        let changed = false;
        for (const [pk, ts] of Object.entries(prev)) {
          if (now - ts < 4000) next[pk] = ts;
          else changed = true;
        }
        return changed ? next : prev;
      });
    }, 1500);
    return () => clearInterval(id);
  }, []);

  // Decrypt all envelopes for active conversation
  const { messages, undecryptableCount } = useMemo(() => {
    if (!activeMeta) return { messages: [], undecryptableCount: 0 };
    const decoded: DecryptedChatMessage[] = [];
    let skipped = 0;

    for (const doc of rawEnvelopes) {
      if (doc.kind !== "envelope" || !doc.envelope) continue;
      try {
        const inner: TaiiEvent = openSignedEvent(
          doc.envelope,
          activeMeta.getDecryptKey,
        );
        const payload = inner.payload as {
          text?: string;
          attachments?: EncryptedBlobRef[];
        };
        decoded.push({
          id: inner.id,
          pubkey: inner.pubkey,
          createdAt: inner.createdAt,
          epoch: doc.envelope.epoch,
          text: String(payload.text ?? ""),
          attachments: payload.attachments,
        });
      } catch {
        skipped++;
      }
    }

    decoded.sort((a, b) => a.createdAt - b.createdAt);
    return { messages: decoded, undecryptableCount: skipped };
  }, [rawEnvelopes, activeMeta]);

  const sendInboxBox = async (
    recipientPubkey: string,
    notice: InboxNoticePayload,
  ) => {
    const inboxTopic = deriveInboxTopic(recipientPubkey);
    const topicShort = inboxTopic.replace(/^idx:envelopes:topic:/, "");
    const box = sealForRecipient(client.getIdentity(), recipientPubkey, notice);
    await client.collection("envelopes").put(
      {
        topic: topicShort,
        kind: "box",
        box,
      },
      { anonymousOuter: true },
    );
  };

  const handleStartDm = async (e: React.FormEvent) => {
    e.preventDefault();
    setDmError(null);
    const targetPk = resolveHandleOrPubkey(dmHandleInput);
    if (!targetPk) {
      setDmError(`No user found for "${dmHandleInput}".`);
      return;
    }
    if (targetPk === pubkey) {
      setDmError("You cannot DM yourself.");
      return;
    }
    onUpdateVault((prev) => ({
      ...prev,
      dmPeers: Array.from(new Set([targetPk, ...prev.dmPeers])),
    }));
    await sendInboxBox(targetPk, { kind: "dm_ping" });
    setDmHandleInput("");
    setActive({ kind: "dm", peerPubkey: targetPk });
  };

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!groupName.trim()) return;
    const members = new Set<string>([pubkey]);
    for (const raw of groupHandlesInput.split(/[,\s]+/)) {
      const pk = resolveHandleOrPubkey(raw);
      if (pk) members.add(pk);
    }

    const groupId = `grp-${randomLocalId(6)}`;
    const ring = EpochKeyRing.create(groupId);
    const record: LocalGroupChatRecord = {
      groupId,
      name: groupName.trim(),
      ownerPubkey: pubkey,
      members: Array.from(members),
      keyring: ring.toJSON(),
      includeHistoryForNewMembers: groupIncludeHistory,
      createdAt: Date.now(),
    };

    onUpdateVault((prev) => ({
      ...prev,
      groupChats: { ...prev.groupChats, [groupId]: record },
    }));

    // Deliver encrypted group invite + keyring to every invited member's inbox!
    for (const memberPk of record.members) {
      if (memberPk === pubkey) continue;
      await sendInboxBox(memberPk, {
        kind: "group_invite",
        group: {
          ...record,
          keyring: ring.exportForMember(groupIncludeHistory),
        },
      });
    }

    setGroupName("");
    setGroupHandlesInput("");
    setShowCreateGroup(false);
    setActive({ kind: "group", groupId });
  };

  const handleAddGroupMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeMeta?.group) return;
    const targetPk = resolveHandleOrPubkey(addMemberInput);
    if (!targetPk || activeMeta.group.members.includes(targetPk)) return;

    const ring = EpochKeyRing.fromJSON(activeMeta.group.keyring);
    // If pre-join history is hidden, rotate to a fresh epoch BEFORE adding the new member
    // so they cannot decrypt any earlier messages!
    if (!activeMeta.group.includeHistoryForNewMembers) {
      ring.rotate();
    }
    const updated: LocalGroupChatRecord = {
      ...activeMeta.group,
      members: [...activeMeta.group.members, targetPk],
      keyring: ring.toJSON(),
    };

    onUpdateVault((prev) => ({
      ...prev,
      groupChats: { ...prev.groupChats, [updated.groupId]: updated },
    }));

    // Notify existing members of new epoch (if rotated) + invite new member
    for (const memberPk of updated.members) {
      if (memberPk === pubkey) continue;
      const isNew = memberPk === targetPk;
      await sendInboxBox(memberPk, {
        kind: isNew ? "group_invite" : "group_epoch_rotate",
        group: {
          ...updated,
          keyring: ring.exportForMember(
            isNew ? updated.includeHistoryForNewMembers : true,
          ),
        },
      });
    }
    setAddMemberInput("");
  };

  const handleKickGroupMember = async (targetPk: string) => {
    if (!activeMeta?.group) return;
    if (activeMeta.group.ownerPubkey !== pubkey || targetPk === pubkey) return;

    const ring = EpochKeyRing.fromJSON(activeMeta.group.keyring);
    // Cryptographic Kick Revocation: rotate to epoch + 1 and distribute ONLY to survivors!
    ring.rotate();

    const updated: LocalGroupChatRecord = {
      ...activeMeta.group,
      members: activeMeta.group.members.filter((m) => m !== targetPk),
      keyring: ring.toJSON(),
    };

    onUpdateVault((prev) => ({
      ...prev,
      groupChats: { ...prev.groupChats, [updated.groupId]: updated },
    }));

    for (const survivorPk of updated.members) {
      if (survivorPk === pubkey) continue;
      await sendInboxBox(survivorPk, {
        kind: "group_epoch_rotate",
        group: updated,
      });
    }
  };

  const encryptAndAttachFiles = async (files: File[]) => {
    if (files.length === 0) return;
    const refs: EncryptedBlobRef[] = [];
    for (const file of files.slice(0, 3)) {
      const raw = new Uint8Array(await file.arrayBuffer());
      const enc = encryptBlobBytes(raw);
      const manifest: BlobManifest = await client.putBlob(enc.ciphertext, {
        name: file.name,
        mimeType: file.type || "application/octet-stream",
      });
      refs.push({
        manifest,
        keyB64: enc.keyB64,
        nonceB64: enc.nonceB64,
      });
    }
    setPendingBlobs((prev) => [...prev, ...refs].slice(0, 3));
  };

  const handleAttachEncryptedFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    await encryptAndAttachFiles(Array.from(files));
    if (fileRef.current) fileRef.current.value = "";
  };

  const handleDmPaste = (e: React.ClipboardEvent) => {
    const pasted = extractPastedFiles(e.clipboardData);
    if (pasted.length > 0) {
      e.preventDefault();
      void encryptAndAttachFiles(pasted);
    }
  };

  const dmScroll = useAutoScroll(
    activeMeta?.topicId ?? "none",
    messages.length,
  );

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeMeta) return;
    const text = msgText.trim();
    if (!text && pendingBlobs.length === 0) return;

    const inner = createEvent(client.getIdentity(), {
      collection: "envelopes",
      kind: "event",
      entityId: makeEntityId(pubkey, `dm-${randomLocalId(6)}`),
      indexes: [activeMeta.topicId],
      payload: {
        text: text || `Shared ${pendingBlobs[0]!.manifest.name}`,
        ...(pendingBlobs.length > 0 ? { attachments: pendingBlobs } : {}),
      },
    });

    const envelope = sealSignedEvent(
      inner,
      activeMeta.getEncryptKey(),
      activeMeta.topicId,
      activeMeta.currentEpoch,
    );

    setMsgText("");
    setPendingBlobs([]);

    await client.collection("envelopes").put(
      {
        topic: activeMeta.topicId,
        kind: "envelope",
        envelope,
      },
      { anonymousOuter: true },
    );
    dmScroll.scrollToBottom("smooth");

    // If 1:1 DM, ensure recipient has this DM open via inbox ping on first message
    if (active?.kind === "dm" && messages.length === 0) {
      await sendInboxBox(active.peerPubkey, { kind: "dm_ping" });
    }
    // Lightweight zero-storage live notification ping for DM / Group recipients
    if (active?.kind === "dm") {
      client.publishEphemeral(`eph:notify:${active.peerPubkey}`, {
        kind: "dm",
        from: pubkey,
      });
    } else if (active?.kind === "group" && activeMeta.group) {
      for (const mPk of activeMeta.group.members) {
        if (mPk === pubkey) continue;
        client.publishEphemeral(`eph:notify:${mPk}`, {
          kind: "group",
          groupId: activeMeta.group.groupId,
          from: pubkey,
        });
      }
    }
  };

  const nameFor = (pk: string) =>
    profileMap.get(pk)?.displayName || `Peer ${shortKey(pk)}`;
  const handleFor = (pk: string) =>
    `@${verifiedHandleByPubkey.get(pk) ?? pk.slice(0, 8)}`;

  const activeGroups = Object.values(vault.groupChats);

  return (
    <div
      data-testid="messages-panel"
      className="h-[calc(100vh-3.5rem)] w-full flex overflow-hidden bg-[#0e0e11]"
    >
      {/* LEFT SIDEBAR: DMs & Encrypted Group Chats */}
      <aside className="w-72 shrink-0 h-full border-r border-zinc-800 bg-[#0b0b0e] flex flex-col overflow-hidden">
        <div className="p-4 border-b border-zinc-800 space-y-3">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-wider text-zinc-200">
              <Lock className="h-3.5 w-3.5 text-emerald-400" />
              E2EE Messages
            </span>
            <button
              type="button"
              data-testid="btn-open-create-group"
              onClick={() => setShowCreateGroup((v) => !v)}
              className="inline-flex items-center gap-1 border border-zinc-700 bg-zinc-900 px-2 py-1 font-mono text-[10px] text-zinc-200 hover:border-zinc-500"
            >
              <Plus className="h-3 w-3" /> Group Chat
            </button>
          </div>

          {/* Start 1:1 DM by @handle */}
          <form onSubmit={handleStartDm} className="flex gap-1.5">
            <input
              data-testid="input-dm-handle"
              type="text"
              placeholder="DM by @handle or pubkey..."
              value={dmHandleInput}
              onChange={(e) => {
                setDmHandleInput(e.target.value);
                setDmError(null);
              }}
              className="flex-1 border border-zinc-800 bg-[#09090b] px-2.5 py-1.5 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-500 focus:outline-none"
            />
            <button
              type="submit"
              data-testid="btn-start-dm"
              className="bg-zinc-100 px-3 py-1.5 font-mono text-xs font-semibold text-zinc-950 hover:bg-white"
            >
              DM
            </button>
          </form>
          {dmError && (
            <div className="font-mono text-[11px] text-rose-400">{dmError}</div>
          )}

          {/* Create Encrypted Group Chat form */}
          {showCreateGroup && (
            <form
              onSubmit={handleCreateGroup}
              data-testid="create-group-form"
              className="border border-zinc-700 bg-[#09090b] p-3 space-y-2.5"
            >
              <div className="font-mono text-[10px] uppercase tracking-wider text-emerald-400">
                New Encrypted Group Chat
              </div>
              <input
                data-testid="input-group-name"
                type="text"
                placeholder="Group name (e.g. Core Team)"
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
                className="w-full border border-zinc-800 bg-[#0e0e11] px-2.5 py-1.5 text-xs text-zinc-100 focus:border-zinc-500 focus:outline-none"
              />
              <input
                data-testid="input-group-members"
                type="text"
                placeholder="Add @handles (comma separated)"
                value={groupHandlesInput}
                onChange={(e) => setGroupHandlesInput(e.target.value)}
                className="w-full border border-zinc-800 bg-[#0e0e11] px-2.5 py-1.5 font-mono text-xs text-zinc-100 focus:border-zinc-500 focus:outline-none"
              />
              <label className="inline-flex items-center gap-2 text-[11px] text-zinc-400 cursor-pointer">
                <input
                  type="checkbox"
                  checked={groupIncludeHistory}
                  onChange={(e) => setGroupIncludeHistory(e.target.checked)}
                  className="accent-emerald-400"
                />
                Allow newly added members to decrypt past history
              </label>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowCreateGroup(false)}
                  className="border border-zinc-700 px-2.5 py-1 font-mono text-[11px] text-zinc-400"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  data-testid="btn-create-group-submit"
                  className="bg-zinc-100 px-3 py-1 font-mono text-[11px] font-semibold text-zinc-950"
                >
                  Create Group
                </button>
              </div>
            </form>
          )}
        </div>

        {/* Conversation List */}
        <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-zinc-800/80">
          {vault.dmPeers.length > 0 && (
            <div className="p-2 space-y-1">
              <div className="px-2 py-1 font-mono text-[10px] uppercase tracking-widest text-zinc-500">
                Direct Messages (X25519)
              </div>
              {vault.dmPeers.map((peerPk) => {
                const isSel =
                  active?.kind === "dm" && active.peerPubkey === peerPk;
                return (
                  <button
                    key={peerPk}
                    type="button"
                    data-testid={`dm-item-${verifiedHandleByPubkey.get(peerPk) ?? peerPk.slice(0, 8)}`}
                    onClick={() => setActive({ kind: "dm", peerPubkey: peerPk })}
                    className={`w-full flex items-center gap-2.5 px-2.5 py-2 text-left transition ${
                      isSel
                        ? "bg-zinc-900 border border-zinc-700"
                        : "hover:bg-zinc-900/50 border border-transparent"
                    }`}
                  >
                    <AvatarBadge
                      client={client}
                      manifest={profileMap.get(peerPk)?.avatar}
                      name={nameFor(peerPk)}
                      size="sm"
                    />
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-zinc-100 truncate">
                        {nameFor(peerPk)}
                      </div>
                      <div className="font-mono text-[10px] text-zinc-500 truncate">
                        {handleFor(peerPk)}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {activeGroups.length > 0 && (
            <div className="p-2 space-y-1">
              <div className="px-2 py-1 font-mono text-[10px] uppercase tracking-widest text-zinc-500">
                Encrypted Group Chats (Epoch Keys)
              </div>
              {activeGroups.map((grp) => {
                const isSel =
                  active?.kind === "group" && active.groupId === grp.groupId;
                return (
                  <button
                    key={grp.groupId}
                    type="button"
                    data-testid={`group-item-${grp.name}`}
                    onClick={() =>
                      setActive({ kind: "group", groupId: grp.groupId })
                    }
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 text-left transition ${
                      isSel
                        ? "bg-zinc-900 border border-zinc-700"
                        : "hover:bg-zinc-900/50 border border-transparent"
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <Users className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-zinc-100 truncate">
                          {grp.name}
                        </div>
                        <div className="font-mono text-[10px] text-zinc-500">
                          {grp.members.length} members · epoch{" "}
                          {grp.keyring.currentEpoch}
                        </div>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {vault.dmPeers.length === 0 && activeGroups.length === 0 && (
            <div className="p-6 text-center font-mono text-xs text-zinc-500">
              Enter a @handle above to start an end-to-end encrypted 1:1 DM or
              create an encrypted Group Chat.
            </div>
          )}
        </div>
      </aside>

      {/* RIGHT PANE: FULL-HEIGHT ENCRYPTED CHAT THREAD */}
      <section className="flex-1 min-w-0 h-full bg-[#0e0e11] flex flex-col overflow-hidden">
        {!active || !activeMeta ? (
          <div className="flex-1 flex flex-col items-center justify-center p-10 text-center space-y-2">
            <MessageSquare className="h-6 w-6 text-zinc-600" />
            <div className="font-mono text-xs text-zinc-400">
              Select a DM or Group Chat — zero plaintext metadata ever touches
              relays.
            </div>
          </div>
        ) : (
          <>
            {/* Header */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 px-5 py-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <Lock className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                  <h2 className="text-sm font-semibold text-zinc-100 truncate">
                    {active.kind === "dm"
                      ? `${nameFor(active.peerPubkey)} (${handleFor(active.peerPubkey)})`
                      : activeMeta.group?.name}
                  </h2>
                  <span className="border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[9px] text-emerald-400">
                    E2EE · EPOCH {activeMeta.currentEpoch}
                  </span>
                </div>
                <div className="font-mono text-[10px] text-zinc-500 truncate">
                  Opaque blind-seeded topic: {activeMeta.topicId}
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const cmd = `bunx taiinet serve --pin-opaque ${activeMeta.topicId}`;
                    void navigator.clipboard?.writeText(cmd).catch(() => {});
                    setCopiedPin(true);
                    setTimeout(() => setCopiedPin(false), 1600);
                  }}
                  className="inline-flex items-center gap-1 border border-zinc-800 bg-[#09090b] px-2.5 py-1 font-mono text-[10px] text-zinc-400 hover:text-zinc-200"
                  title="Copy blind-seeder command for this encrypted chat"
                >
                  {copiedPin ? (
                    <>
                      <Check className="h-3 w-3 text-emerald-400" /> Copied
                      Seeder Cmd
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" /> Blind Seed
                    </>
                  )}
                </button>
                {active.kind === "group" && (
                  <button
                    type="button"
                    data-testid="btn-toggle-group-members"
                    onClick={() => setShowMembersDrawer((v) => !v)}
                    className="inline-flex items-center gap-1 border border-zinc-700 bg-zinc-900 px-2.5 py-1 font-mono text-[11px] text-zinc-200 hover:border-zinc-500"
                  >
                    <Users className="h-3 w-3 text-emerald-400" />
                    Members ({activeMeta.group?.members.length ?? 0})
                  </button>
                )}
              </div>
            </div>

            {/* Group Members Drawer (Add / Kick with Epoch Rotation!) */}
            {active.kind === "group" &&
              activeMeta.group &&
              showMembersDrawer && (
                <div
                  data-testid="group-members-drawer"
                  className="border-b border-zinc-800 bg-[#09090b] p-4 space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-wider text-emerald-400">
                      <KeyRound className="h-3.5 w-3.5" />
                      Group Membership &amp; Epoch Rotation (Current Epoch{" "}
                      {activeMeta.currentEpoch})
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowMembersDrawer(false)}
                      className="text-zinc-500 hover:text-zinc-200"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    {activeMeta.group.members.map((mPk) => (
                      <div
                        key={mPk}
                        className="inline-flex items-center gap-2 border border-zinc-800 bg-[#0e0e11] px-2.5 py-1 text-xs"
                      >
                        <span className="text-zinc-200">{nameFor(mPk)}</span>
                        <span className="font-mono text-[10px] text-zinc-500">
                          {handleFor(mPk)}
                        </span>
                        {activeMeta.group!.ownerPubkey === pubkey &&
                          mPk !== pubkey && (
                            <button
                              type="button"
                              data-testid={`btn-kick-group-${verifiedHandleByPubkey.get(mPk) ?? mPk.slice(0, 8)}`}
                              onClick={() => void handleKickGroupMember(mPk)}
                              className="text-rose-400 hover:text-rose-300"
                              title="Kick & rotate epoch key"
                            >
                              <UserMinus className="h-3.5 w-3.5" />
                            </button>
                          )}
                      </div>
                    ))}
                  </div>

                  {activeMeta.group.ownerPubkey === pubkey && (
                    <form onSubmit={handleAddGroupMember} className="flex gap-2">
                      <input
                        data-testid="input-add-group-member"
                        type="text"
                        placeholder="Add member by @handle..."
                        value={addMemberInput}
                        onChange={(e) => setAddMemberInput(e.target.value)}
                        className="flex-1 border border-zinc-800 bg-[#0e0e11] px-2.5 py-1.5 font-mono text-xs text-zinc-100"
                      />
                      <button
                        type="submit"
                        data-testid="btn-add-group-member"
                        className="inline-flex items-center gap-1 bg-zinc-100 px-3 py-1.5 font-mono text-xs font-semibold text-zinc-950"
                      >
                        <UserPlus className="h-3.5 w-3.5" /> Add
                      </button>
                    </form>
                  )}
                </div>
              )}

            {/* Message Stream (Full-Viewport Auto-Scrolling) */}
            <div className="relative flex-1 min-h-0 flex flex-col">
              <div
                ref={dmScroll.containerRef}
                onScroll={dmScroll.onScroll}
                data-testid="dm-message-list"
                className="flex-1 min-h-0 overflow-y-auto p-5 space-y-3"
              >
              {undecryptableCount > 0 && (
                <div
                  data-testid="dm-undecryptable-notice"
                  className="border border-zinc-800 bg-[#09090b] px-3 py-2 font-mono text-[11px] text-zinc-500"
                >
                  {undecryptableCount} encrypted envelope(s) from epochs outside
                  your keyring (pre-join history or post-kick rotated epochs)
                  could not be decrypted.
                </div>
              )}

              {messages.length === 0 ? (
                <div className="h-full flex items-center justify-center p-8 text-center font-mono text-xs text-zinc-500">
                  No decrypted messages yet. Everything sent here is sealed with
                  XChaCha20-Poly1305 before leaving your browser.
                </div>
              ) : (
                messages.map((m) => (
                  <div
                    key={m.id}
                    data-testid="dm-message-item"
                    className="border border-zinc-800/80 bg-[#09090b] p-3.5 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-zinc-100">
                          {nameFor(m.pubkey)}
                        </span>
                        <span className="font-mono text-[10px] text-zinc-500">
                          {handleFor(m.pubkey)}
                        </span>
                      </div>
                      <span className="inline-flex items-center gap-1 font-mono text-[10px] text-zinc-500">
                        <ShieldCheck className="h-3 w-3 text-emerald-400" />
                        ep:{m.epoch} · {formatRelativeTime(m.createdAt)}
                      </span>
                    </div>
                    <p className="text-xs sm:text-sm text-zinc-200 whitespace-pre-wrap break-words">
                      {m.text}
                    </p>
                    {m.attachments && m.attachments.length > 0 && (
                      <div className="space-y-2">
                        {m.attachments.map((att) => (
                          <EncryptedImagePreview
                            key={att.manifest.hash}
                            client={client}
                            blobRef={att}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                ))
              )}
              </div>

              {dmScroll.showJumpToBottom && (
                <button
                  type="button"
                  onClick={() => dmScroll.scrollToBottom("smooth")}
                  className="absolute bottom-3 right-5 inline-flex items-center gap-1.5 border border-zinc-700 bg-zinc-900/95 px-3 py-1.5 font-mono text-[11px] text-emerald-400 shadow-lg hover:bg-zinc-800 transition"
                >
                  <ArrowDown className="h-3 w-3" /> Jump to Latest
                </button>
              )}
            </div>

            {/* Typing Indicator */}
            {Object.keys(typingPeers).length > 0 && (
              <div className="px-4 py-1 font-mono text-[11px] text-emerald-400 border-t border-zinc-800/80 bg-[#09090b]">
                {Object.keys(typingPeers)
                  .map((pk) => nameFor(pk))
                  .join(", ")}{" "}
                is typing…
              </div>
            )}

            {/* Encrypted Composer */}
            <form
              onSubmit={handleSendMessage}
              className="border-t border-zinc-800 p-3 space-y-2 bg-[#09090b]"
            >
              {pendingBlobs.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {pendingBlobs.map((b) => (
                    <span
                      key={b.manifest.hash}
                      className="inline-flex items-center gap-1 border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-300"
                    >
                      <Lock className="h-2.5 w-2.5" />
                      {b.manifest.name}
                      <button
                        type="button"
                        onClick={() =>
                          setPendingBlobs((prev) =>
                            prev.filter(
                              (x) => x.manifest.hash !== b.manifest.hash,
                            ),
                          )
                        }
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}

              <div className="flex items-center gap-2">
                <input
                  ref={fileRef}
                  data-testid="input-dm-files"
                  type="file"
                  multiple
                  onChange={(e) =>
                    void handleAttachEncryptedFiles(e.target.files)
                  }
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  className="border border-zinc-700 bg-zinc-900 p-2 text-zinc-300 hover:border-zinc-500"
                  title="Attach E2EE image or file"
                >
                  <ImagePlus className="h-4 w-4 text-emerald-400" />
                </button>
                <input
                  data-testid="input-dm-message"
                  type="text"
                  placeholder="Write an end-to-end encrypted message (Ctrl+V to paste images)..."
                  value={msgText}
                  onPaste={handleDmPaste}
                  onChange={(e) => {
                    setMsgText(e.target.value);
                    client.publishEphemeral(`eph:chat:${activeMeta.topicId}`, {
                      typing: true,
                    });
                  }}
                  className="flex-1 border border-zinc-800 bg-[#0e0e11] px-3 py-2 text-xs sm:text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-500 focus:outline-none"
                />
                <button
                  type="submit"
                  data-testid="btn-send-dm-message"
                  disabled={!msgText.trim() && pendingBlobs.length === 0}
                  className="inline-flex items-center gap-1.5 bg-zinc-100 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-white disabled:opacity-40"
                >
                  <Send className="h-3.5 w-3.5" />
                  Send
                </button>
              </div>
            </form>
          </>
        )}
      </section>
    </div>
  );
}

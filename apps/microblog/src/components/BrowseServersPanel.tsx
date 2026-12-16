"use client";

import React, { useState } from "react";
import {
  ArrowRight,
  Compass,
  Globe,
  KeyRound,
  Lock,
  Plus,
  Search,
  Users,
} from "lucide-react";
import type { MaterializedDoc, SpaceVisibility } from "taiinet";
import { shortKey, type SpaceDirectoryPayload } from "@/lib/schema";

interface BrowseServersPanelProps {
  publicSpaces: MaterializedDoc<SpaceDirectoryPayload>[];
  joinedPublicSpaceIds: string[];
  privateSpaceCount: number;
  onCreateSpace: (opts: {
    name: string;
    description: string;
    visibility: SpaceVisibility;
  }) => Promise<void>;
  onJoinPublicSpace: (spaceId: string) => Promise<void>;
  onOpenSpace: (spaceId: string) => void;
  onJoinPrivateInvite: (token: string) => Promise<void>;
}

export function BrowseServersPanel({
  publicSpaces,
  joinedPublicSpaceIds,
  privateSpaceCount,
  onCreateSpace,
  onJoinPublicSpace,
  onOpenSpace,
  onJoinPrivateInvite,
}: BrowseServersPanelProps) {
  const [filter, setFilter] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState<SpaceVisibility>("public");
  const [creating, setCreating] = useState(false);

  const [inviteToken, setInviteToken] = useState("");
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [joiningInvite, setJoiningInvite] = useState(false);

  const visiblePublic = publicSpaces.filter((s) => {
    if (s.visibility !== "public") return false;
    const q = filter.trim().toLowerCase();
    if (!q) return true;
    return (
      s.name.toLowerCase().includes(q) ||
      (s.description ?? "").toLowerCase().includes(q)
    );
  });

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || creating) return;
    setCreating(true);
    try {
      await onCreateSpace({
        name: name.trim(),
        description: description.trim(),
        visibility,
      });
      setName("");
      setDescription("");
    } finally {
      setCreating(false);
    }
  };

  const handleJoinInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteToken.trim() || joiningInvite) return;
    setJoiningInvite(true);
    setInviteError(null);
    try {
      await onJoinPrivateInvite(inviteToken.trim());
      setInviteToken("");
    } catch (err) {
      setInviteError(
        err instanceof Error ? err.message : "Invalid invite token",
      );
    } finally {
      setJoiningInvite(false);
    }
  };

  return (
    <div data-testid="browse-servers-panel" className="space-y-6 pb-12">
      {/* Header */}
      <section className="border border-zinc-800 bg-[#0e0e11] p-6 space-y-2">
        <div className="inline-flex items-center gap-2 font-mono text-[10px] uppercase tracking-widest text-emerald-400">
          <Compass className="h-3.5 w-3.5" />
          Decentralized Servers · Multimodal Channels &amp; Causal RBAC
        </div>
        <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-zinc-100">
          Browse, Create, or Join Encrypted Servers
        </h1>
        <p className="text-xs sm:text-sm text-zinc-400 max-w-2xl leading-relaxed">
          Public servers appear in the global directory below. Private servers
          are end-to-end encrypted under opaque blind-seeded topics and require
          a signed <code className="font-mono text-zinc-200">taii-inv1:</code>{" "}
          invite token. Every channel supports Chat, Forum, Kanban, and
          Filesystem views plus Voice/Webcam/Stage broadcasts.
        </p>
      </section>

      {/* Create Server + Join Private Invite */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <form
          onSubmit={handleCreate}
          data-testid="create-server-form"
          className="border border-zinc-800 bg-[#0e0e11] p-5 space-y-3.5"
        >
          <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
            <span className="font-mono text-xs font-semibold uppercase tracking-wider text-zinc-200">
              Create a Server
            </span>
            <span className="font-mono text-[10px] text-zinc-500">
              YOU ARE ROOT OWNER
            </span>
          </div>

          <div className="grid grid-cols-2 gap-px bg-zinc-800 border border-zinc-800">
            <button
              type="button"
              data-testid="btn-visibility-public"
              onClick={() => setVisibility("public")}
              className={`inline-flex items-center justify-center gap-1.5 py-2 font-mono text-xs transition ${
                visibility === "public"
                  ? "bg-zinc-100 text-zinc-950 font-semibold"
                  : "bg-[#09090b] text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Globe className="h-3.5 w-3.5" /> Public (Listed)
            </button>
            <button
              type="button"
              data-testid="btn-visibility-private"
              onClick={() => setVisibility("private")}
              className={`inline-flex items-center justify-center gap-1.5 py-2 font-mono text-xs transition ${
                visibility === "private"
                  ? "bg-zinc-100 text-zinc-950 font-semibold"
                  : "bg-[#09090b] text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Lock className="h-3.5 w-3.5" /> Private (E2EE Invite)
            </button>
          </div>

          <input
            data-testid="input-server-name"
            type="text"
            maxLength={64}
            placeholder="Server name (e.g. TaiiNet Builders)"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full border border-zinc-800 bg-[#09090b] px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-500 focus:outline-none"
          />
          <input
            data-testid="input-server-desc"
            type="text"
            maxLength={180}
            placeholder="Short description..."
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="w-full border border-zinc-800 bg-[#09090b] px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-500 focus:outline-none"
          />

          <div className="flex items-center justify-between pt-1">
            <span className="font-mono text-[10px] text-zinc-500">
              {visibility === "private"
                ? "Opaque enc: topic · XChaCha20-Poly1305 · Epoch rotation"
                : "Discoverable in Browse · Deterministic causal RBAC"}
            </span>
            <button
              type="submit"
              data-testid="btn-create-server-submit"
              disabled={!name.trim() || creating}
              className="inline-flex items-center gap-1.5 bg-zinc-100 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-white disabled:opacity-40 transition"
            >
              <Plus className="h-3.5 w-3.5" />
              {creating ? "Creating…" : "Create Server"}
            </button>
          </div>
        </form>

        <form
          onSubmit={handleJoinInvite}
          data-testid="join-invite-form"
          className="border border-zinc-800 bg-[#0e0e11] p-5 flex flex-col justify-between space-y-3.5"
        >
          <div className="space-y-3.5">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
              <span className="inline-flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-wider text-zinc-200">
                <KeyRound className="h-3.5 w-3.5 text-emerald-400" />
                Join Private Server via Invite
              </span>
              <span className="font-mono text-[10px] text-zinc-500">
                {privateSpaceCount} PRIVATE JOINED
              </span>
            </div>

            <p className="text-xs text-zinc-400 leading-relaxed">
              Paste a signed <code className="font-mono text-zinc-200">taii-inv1:</code>{" "}
              token from a server admin. Your browser verifies the inviter&apos;s
              Ed25519 signature, stores the epoch keyring locally, and syncs
              encrypted envelopes directly from peers or blind seeders.
            </p>

            <textarea
              data-testid="input-invite-token"
              rows={3}
              placeholder="taii-inv1:..."
              value={inviteToken}
              onChange={(e) => {
                setInviteToken(e.target.value);
                setInviteError(null);
              }}
              className="w-full resize-none border border-zinc-800 bg-[#09090b] p-2.5 font-mono text-[11px] text-emerald-300 placeholder:text-zinc-600 focus:border-zinc-500 focus:outline-none"
            />

            {inviteError && (
              <div
                data-testid="invite-join-error"
                className="border border-rose-500/40 bg-rose-500/10 px-3 py-2 font-mono text-xs text-rose-300"
              >
                {inviteError}
              </div>
            )}
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              data-testid="btn-join-invite-submit"
              disabled={!inviteToken.trim() || joiningInvite}
              className="inline-flex items-center gap-1.5 border border-zinc-700 bg-zinc-900 px-4 py-2 font-mono text-xs text-zinc-100 hover:border-zinc-500 hover:bg-zinc-800 disabled:opacity-40 transition"
            >
              <Lock className="h-3.5 w-3.5 text-emerald-400" />
              {joiningInvite ? "Verifying…" : "Verify & Join Server"}
            </button>
          </div>
        </form>
      </div>

      {/* Public Server Directory */}
      <section className="border border-zinc-800 bg-[#0e0e11]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 px-5 py-3.5">
          <div className="flex items-center gap-2 font-mono text-xs uppercase tracking-wider text-zinc-300">
            <Globe className="h-4 w-4 text-emerald-400" />
            Public Server Directory ({visiblePublic.length})
          </div>
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-zinc-500" />
            <input
              type="text"
              placeholder="Filter public servers..."
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              className="w-full border border-zinc-800 bg-[#09090b] pl-8 pr-3 py-1.5 text-xs text-zinc-200 placeholder:text-zinc-600 focus:border-zinc-500 focus:outline-none"
            />
          </div>
        </div>

        {visiblePublic.length === 0 ? (
          <div className="p-10 text-center font-mono text-xs text-zinc-500">
            No public servers discovered yet. Create the first public server
            above!
          </div>
        ) : (
          <div
            data-testid="public-server-list"
            className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-px bg-zinc-800"
          >
            {visiblePublic.map((space) => {
              const joined = joinedPublicSpaceIds.includes(space.spaceId);
              return (
                <div
                  key={space.spaceId}
                  data-testid="public-server-card"
                  className="bg-[#0e0e11] p-5 flex flex-col justify-between space-y-4 hover:bg-zinc-900/40 transition"
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="h-8 w-8 border border-zinc-700 bg-zinc-900 flex items-center justify-center font-mono text-xs font-bold text-zinc-100 shrink-0">
                          {space.name.slice(0, 2).toUpperCase()}
                        </div>
                        <h3 className="text-sm font-semibold text-zinc-100 truncate">
                          {space.name}
                        </h3>
                      </div>
                      <span className="border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[9px] text-emerald-400">
                        PUBLIC
                      </span>
                    </div>
                    <p className="text-xs text-zinc-400 leading-relaxed line-clamp-2">
                      {space.description || "Community server on TaiiNet mesh."}
                    </p>
                  </div>

                  <div className="flex items-center justify-between pt-2 border-t border-zinc-800/80">
                    <span className="inline-flex items-center gap-1 font-mono text-[10px] text-zinc-500">
                      <Users className="h-3 w-3" />
                      owner:{shortKey(space.owner)}
                    </span>
                    {joined ? (
                      <button
                        type="button"
                        onClick={() => onOpenSpace(space.spaceId)}
                        className="inline-flex items-center gap-1 border border-zinc-700 bg-zinc-900 px-3 py-1 font-mono text-[11px] text-zinc-200 hover:border-zinc-500"
                      >
                        Open <ArrowRight className="h-3 w-3" />
                      </button>
                    ) : (
                      <button
                        type="button"
                        data-testid={`btn-join-public-${space.spaceId}`}
                        onClick={() => void onJoinPublicSpace(space.spaceId)}
                        className="inline-flex items-center gap-1 bg-zinc-100 px-3 py-1 font-mono text-[11px] font-semibold text-zinc-950 hover:bg-white"
                      >
                        Join Server
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

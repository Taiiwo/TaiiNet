"use client";

import React, { useEffect, useState } from "react";
import {
  Check,
  Cloud,
  Copy,
  HardDrive,
  Plus,
  Server,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import type { StorageUsage, TaiiNetClient, TaiiNetStats } from "taiinet";
import { formatBytes, type MicroblogSchema } from "@/lib/schema";

interface HostingPanelProps {
  client: TaiiNetClient<MicroblogSchema>;
  pubkey: string;
  stats: TaiiNetStats | null;
  pinnedTags: string[];
  pinnedSpaces?: { spaceId: string; name: string; spec: string }[];
  onAddPinnedTag: (tag: string) => void;
  onRemovePinnedTag: (tag: string) => void;
  customSeeders: string[];
  onAddCustomSeeder: (url: string) => void;
  onRemoveCustomSeeder: (url: string) => void;
  maxEventsBudget: number;
  maxBlobMbBudget: number;
  onUpdateBrowserBudget: (maxEvents: number, maxBlobMb: number) => void;
}

export function HostingPanel({
  client,
  pubkey,
  stats,
  pinnedTags,
  pinnedSpaces = [],
  onAddPinnedTag,
  onRemovePinnedTag,
  customSeeders,
  onAddCustomSeeder,
  onRemoveCustomSeeder,
  maxEventsBudget,
  maxBlobMbBudget,
  onUpdateBrowserBudget,
}: HostingPanelProps) {
  const [usage, setUsage] = useState<StorageUsage | null>(null);
  const [tagInput, setTagInput] = useState("");
  const [seederInput, setSeederInput] = useState("");
  const [cmdMode, setCmdMode] = useState<"systemd" | "quick">("systemd");
  const [copiedCmd, setCopiedCmd] = useState(false);

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const u = await client.getStorageUsage();
        if (active) setUsage(u);
      } catch {}
    };
    void refresh();
    const id = setInterval(() => void refresh(), 2500);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [client, stats?.localEventCount]);

  const pinTagFlags = pinnedTags
    .map((t) => `--pin idx:posts:tags:${t}`)
    .join(" ");
  const pinSpaceFlags = pinnedSpaces
    .map((s) => `--pin-space ${s.spec}`)
    .join(" ");
  const allExtraFlags = [pinTagFlags, pinSpaceFlags].filter(Boolean).join(" ");

  const systemdCmd = `bunx taiinet setup-systemd --install --pin-identity ${pubkey}${allExtraFlags ? ` ${allExtraFlags}` : ""} --max-storage-mb 512 --max-blob-mb 512`;
  const quickRunCmd = `bunx taiinet serve --port 8787 --db ./taiinet.sqlite --pin-identity ${pubkey}${allExtraFlags ? ` ${allExtraFlags}` : ""}`;
  const activeCommand = cmdMode === "systemd" ? systemdCmd : quickRunCmd;

  const handleCopyCommand = async () => {
    await navigator.clipboard?.writeText(activeCommand).catch(() => {});
    setCopiedCmd(true);
    setTimeout(() => setCopiedCmd(false), 1800);
  };

  const handleAddTag = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = tagInput.trim().replace(/^#+/, "").toLowerCase();
    if (!clean) return;
    onAddPinnedTag(clean);
    setTagInput("");
  };

  const handleAddSeeder = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = seederInput.trim();
    if (!clean) return;
    onAddCustomSeeder(clean);
    setSeederInput("");
  };

  const relays = stats?.relays ?? [];

  return (
    <div data-testid="hosting-panel" className="space-y-4">
      {/* 1. Browser Hosting & Rolling Window */}
      <section className="border border-zinc-800 bg-[#0e0e11]">
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <HardDrive className="h-4 w-4 text-emerald-400 shrink-0" />
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">
                Local Browser Node &amp; Rolling Window
              </h2>
              <p className="text-xs text-zinc-400">
                This tab runs a full IndexedDB replica and serves verified events
                &amp; media chunks directly to peers over WebRTC.
              </p>
            </div>
          </div>
          <span className="hidden sm:inline font-mono text-[10px] uppercase tracking-wider text-zinc-500">
            NODE // 01
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-px bg-zinc-800 border-b border-zinc-800">
          <div className="bg-[#09090b] p-3.5">
            <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
              Events Stored
            </div>
            <div className="mt-1 font-mono text-lg font-semibold text-zinc-100 tabular-nums">
              {usage?.events ?? stats?.localEventCount ?? 0}
            </div>
          </div>
          <div className="bg-[#09090b] p-3.5">
            <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
              Event Storage
            </div>
            <div className="mt-1 font-mono text-lg font-semibold text-zinc-100 tabular-nums">
              {formatBytes(usage?.approxEventBytes ?? 0)}
            </div>
          </div>
          <div className="bg-[#09090b] p-3.5">
            <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
              Media Chunks
            </div>
            <div className="mt-1 font-mono text-lg font-semibold text-zinc-100 tabular-nums">
              {usage?.blobChunks ?? 0}
            </div>
          </div>
          <div className="bg-[#09090b] p-3.5">
            <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
              Media Cache
            </div>
            <div className="mt-1 font-mono text-lg font-semibold text-emerald-400 tabular-nums">
              {formatBytes(usage?.blobBytes ?? 0)}
            </div>
          </div>
        </div>

        <div className="p-5 space-y-4">
          {/* Browser Rolling-Window Budget */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="space-y-1.5 text-xs">
              <span className="font-mono text-[11px] uppercase tracking-wider text-zinc-400">
                Event rolling-window cap
              </span>
              <select
                data-testid="select-event-budget"
                value={maxEventsBudget}
                onChange={(e) =>
                  onUpdateBrowserBudget(Number(e.target.value), maxBlobMbBudget)
                }
                className="w-full border border-zinc-800 bg-[#09090b] px-3 py-2 text-xs text-zinc-200 focus:border-zinc-500 focus:outline-none"
              >
                <option value={500}>500 recent events (lightweight)</option>
                <option value={2500}>2,500 recent events (recommended)</option>
                <option value={10000}>10,000 recent events (heavy)</option>
                <option value={0}>Unlimited (archive everything)</option>
              </select>
            </label>
            <label className="space-y-1.5 text-xs">
              <span className="font-mono text-[11px] uppercase tracking-wider text-zinc-400">
                Media chunk cache cap
              </span>
              <select
                data-testid="select-blob-budget"
                value={maxBlobMbBudget}
                onChange={(e) =>
                  onUpdateBrowserBudget(maxEventsBudget, Number(e.target.value))
                }
                className="w-full border border-zinc-800 bg-[#09090b] px-3 py-2 text-xs text-zinc-200 focus:border-zinc-500 focus:outline-none"
              >
                <option value={10}>10 MB</option>
                <option value={50}>50 MB (recommended)</option>
                <option value={200}>200 MB</option>
              </select>
            </label>
          </div>

          {/* Hosted Hashtags / Channels */}
          <div className="space-y-2.5 pt-3 border-t border-zinc-800/80">
            <div className="font-mono text-[11px] uppercase tracking-wider text-zinc-400">
              Pinned Index Topics Linked to Identity
            </div>
            <div className="flex flex-wrap gap-1.5">
              <span className="border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 font-mono text-[11px] text-emerald-300">
                identity:self (always pinned)
              </span>
              <span className="border border-zinc-700 bg-zinc-900 px-2.5 py-1 font-mono text-[11px] text-zinc-300">
                follows:graph
              </span>
              {pinnedTags.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center gap-1.5 border border-zinc-700 bg-[#09090b] px-2.5 py-1 font-mono text-[11px] text-zinc-200"
                >
                  #{tag}
                  <button
                    type="button"
                    onClick={() => onRemovePinnedTag(tag)}
                    className="text-zinc-500 hover:text-zinc-100"
                    title={`Stop pinning #${tag}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>

            <form onSubmit={handleAddTag} className="flex gap-2 pt-1">
              <input
                data-testid="input-pin-tag"
                type="text"
                placeholder="Pin a #hashtag topic (e.g. rust)"
                value={tagInput}
                onChange={(e) => setTagInput(e.target.value)}
                className="flex-1 border border-zinc-800 bg-[#09090b] px-3 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-500 focus:outline-none"
              />
              <button
                type="submit"
                data-testid="btn-add-pin-tag"
                className="inline-flex items-center gap-1.5 border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:border-zinc-500 hover:bg-zinc-800 transition"
              >
                <Plus className="h-3.5 w-3.5" /> Pin Topic
              </button>
            </form>
          </div>
        </div>
      </section>

      {/* 2. Host Your Own 24/7 Seeder Node (Systemd) */}
      <section className="border border-zinc-800 bg-[#0e0e11]">
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <Terminal className="h-4 w-4 text-emerald-400 shrink-0" />
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">
                Deploy a 24/7 Persistent Seeder Node
              </h2>
              <p className="text-xs text-zinc-400">
                Serverless caches hold a rolling window. Paste this command on
                any Linux VPS, home server, or Raspberry Pi to permanently
                archive your identity and pinned topics.
              </p>
            </div>
          </div>
          <span className="hidden sm:inline font-mono text-[10px] uppercase tracking-wider text-zinc-500">
            NODE // 02
          </span>
        </div>

        <div className="p-5 space-y-3.5">
          <div className="inline-flex border border-zinc-800 bg-[#09090b] p-0.5">
            <button
              type="button"
              onClick={() => setCmdMode("systemd")}
              className={`px-3 py-1.5 font-mono text-[11px] font-medium transition ${
                cmdMode === "systemd"
                  ? "bg-zinc-100 text-zinc-950"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              Linux systemd (24/7)
            </button>
            <button
              type="button"
              onClick={() => setCmdMode("quick")}
              className={`px-3 py-1.5 font-mono text-[11px] font-medium transition ${
                cmdMode === "quick"
                  ? "bg-zinc-100 text-zinc-950"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              Quick Run (Any OS)
            </button>
          </div>

          <div className="relative border border-zinc-800 bg-[#09090b] p-4">
            <pre
              data-testid="systemd-command"
              className="text-xs font-mono text-emerald-300 whitespace-pre-wrap break-all pr-20 leading-relaxed"
            >
              {activeCommand}
            </pre>
            <button
              type="button"
              data-testid="btn-copy-systemd"
              onClick={handleCopyCommand}
              className="absolute top-3 right-3 inline-flex items-center gap-1.5 border border-zinc-700 bg-zinc-900 px-2.5 py-1 font-mono text-[11px] text-zinc-200 hover:border-zinc-500 hover:bg-zinc-800 transition"
            >
              {copiedCmd ? (
                <>
                  <Check className="h-3 w-3 text-emerald-400" /> Copied
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" /> Copy
                </>
              )}
            </button>
          </div>
          <p className="font-mono text-[11px] text-zinc-500 leading-relaxed">
            {cmdMode === "systemd"
              ? "Installs & enables ~/.config/systemd/user/taiinet-seeder.service subscribed automatically to your Ed25519 pubkey and pinned topics."
              : "Launches an immediate SQLite + WebSocket seeder node on Bun or Node 22+."}
          </p>
        </div>
      </section>

      {/* 3. Connected Seeder Nodes Manager */}
      <section className="border border-zinc-800 bg-[#0e0e11]">
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <Server className="h-4 w-4 text-emerald-400 shrink-0" />
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">
                Connected Seeder &amp; Cache Nodes
              </h2>
              <p className="text-xs text-zinc-400">
                Seeders assist WebRTC bootstrapping and retain data while your
                browser is closed. Attach any personal or community node URL.
              </p>
            </div>
          </div>
          <span className="hidden sm:inline font-mono text-[10px] uppercase tracking-wider text-zinc-500">
            NODE // 03
          </span>
        </div>

        <div className="p-5 space-y-3.5">
          <div data-testid="seeder-list" className="space-y-2">
            {relays.length === 0 ? (
              <div className="border border-dashed border-zinc-800 bg-[#09090b] p-4 font-mono text-xs text-zinc-500 text-center">
                No seeder nodes configured. Running purely peer-to-peer.
              </div>
            ) : (
              relays.map((relay) => {
                const isCustom = customSeeders.includes(relay.url);
                return (
                  <div
                    key={relay.url}
                    className="flex items-center justify-between gap-3 border border-zinc-800 bg-[#09090b] px-3.5 py-2.5"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span
                          className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                            relay.connected ? "bg-emerald-400" : "bg-amber-400"
                          }`}
                        />
                        {relay.kind === "http" ? (
                          <Cloud className="h-3.5 w-3.5 text-zinc-400 shrink-0" />
                        ) : (
                          <Server className="h-3.5 w-3.5 text-zinc-400 shrink-0" />
                        )}
                        <span className="text-xs font-mono text-zinc-200 truncate">
                          {relay.url}
                        </span>
                      </div>
                      <div className="font-mono text-[11px] text-zinc-500 pl-3.5">
                        {relay.kind === "http" ? (
                          <>
                            Serverless rolling cache · store:{" "}
                            {relay.meta?.backend ?? "auto"} · blobs:{" "}
                            {relay.meta?.blobBackend ?? "auto"}
                            {relay.meta?.maxEvents
                              ? ` · window ${relay.meta.storedEvents ?? 0}/${relay.meta.maxEvents}`
                              : ""}
                            {relay.meta?.hibernating
                              ? " · hibernating (0 req/min via WebRTC)"
                              : ""}
                            {relay.meta?.degraded
                              ? " · quota fallback active"
                              : ""}
                          </>
                        ) : (
                          <>
                            websocket seeder ·{" "}
                            {relay.connected ? "connected" : "reconnecting…"}
                          </>
                        )}
                      </div>
                    </div>

                    {isCustom && (
                      <button
                        type="button"
                        onClick={() => onRemoveCustomSeeder(relay.url)}
                        className="p-1.5 text-zinc-500 hover:text-rose-400 hover:bg-zinc-900 transition"
                        title="Remove seeder node"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>

          <form onSubmit={handleAddSeeder} className="flex gap-2 pt-1">
            <input
              data-testid="input-add-seeder"
              type="text"
              placeholder="wss://node.example.com or ws://127.0.0.1:8787"
              value={seederInput}
              onChange={(e) => setSeederInput(e.target.value)}
              className="flex-1 border border-zinc-800 bg-[#09090b] px-3 py-1.5 text-xs font-mono text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-500 focus:outline-none"
            />
            <button
              type="submit"
              data-testid="btn-add-seeder"
              className="inline-flex items-center gap-1.5 bg-zinc-100 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white transition"
            >
              <Plus className="h-3.5 w-3.5" /> Connect Node
            </button>
          </form>
        </div>
      </section>
    </div>
  );
}

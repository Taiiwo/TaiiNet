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

  const systemdCmd = `bunx taiinet setup-systemd --install --pin-identity ${pubkey}${pinTagFlags ? ` ${pinTagFlags}` : ""} --max-storage-mb 512 --max-blob-mb 512`;
  const quickRunCmd = `bunx taiinet serve --port 8787 --db ./taiinet.sqlite --pin-identity ${pubkey}${pinTagFlags ? ` ${pinTagFlags}` : ""}`;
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
      <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-xl bg-cyan-500/15 border border-cyan-500/30 flex items-center justify-center">
              <HardDrive className="h-4 w-4 text-cyan-400" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                What Your Browser Is Hosting
              </h2>
              <p className="text-xs text-slate-400">
                Your device acts as a live database node, storing data locally and
                sharing it directly with other browsers over WebRTC.
              </p>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <div className="rounded-xl bg-slate-950/80 border border-slate-800 p-3">
            <div className="text-[11px] text-slate-400">Events Stored</div>
            <div className="text-base font-bold text-slate-100">
              {usage?.events ?? stats?.localEventCount ?? 0}
            </div>
          </div>
          <div className="rounded-xl bg-slate-950/80 border border-slate-800 p-3">
            <div className="text-[11px] text-slate-400">Event Storage</div>
            <div className="text-base font-bold text-cyan-300">
              {formatBytes(usage?.approxEventBytes ?? 0)}
            </div>
          </div>
          <div className="rounded-xl bg-slate-950/80 border border-slate-800 p-3">
            <div className="text-[11px] text-slate-400">Media Chunks</div>
            <div className="text-base font-bold text-indigo-300">
              {usage?.blobChunks ?? 0}
            </div>
          </div>
          <div className="rounded-xl bg-slate-950/80 border border-slate-800 p-3">
            <div className="text-[11px] text-slate-400">Media Cache</div>
            <div className="text-base font-bold text-emerald-300">
              {formatBytes(usage?.blobBytes ?? 0)}
            </div>
          </div>
        </div>

        {/* Browser Rolling-Window Budget */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
          <label className="space-y-1 text-xs">
            <span className="text-slate-400">
              Browser rolling-window event limit
            </span>
            <select
              data-testid="select-event-budget"
              value={maxEventsBudget}
              onChange={(e) =>
                onUpdateBrowserBudget(Number(e.target.value), maxBlobMbBudget)
              }
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-200 focus:border-cyan-500 focus:outline-none"
            >
              <option value={500}>500 recent events (lightweight)</option>
              <option value={2500}>2,500 recent events (recommended)</option>
              <option value={10000}>10,000 recent events (heavy)</option>
              <option value={0}>Unlimited (keep everything)</option>
            </select>
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-slate-400">Browser media cache limit</span>
            <select
              data-testid="select-blob-budget"
              value={maxBlobMbBudget}
              onChange={(e) =>
                onUpdateBrowserBudget(maxEventsBudget, Number(e.target.value))
              }
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-200 focus:border-cyan-500 focus:outline-none"
            >
              <option value={10}>10 MB</option>
              <option value={50}>50 MB (recommended)</option>
              <option value={200}>200 MB</option>
            </select>
          </label>
        </div>

        {/* Hosted Hashtags / Channels */}
        <div className="space-y-2 pt-2 border-t border-slate-800">
          <div className="text-xs font-medium text-slate-300">
            Topics linked to your identity & browser hosting
          </div>
          <div className="flex flex-wrap gap-1.5">
            <span className="rounded-full bg-emerald-500/15 border border-emerald-500/30 px-2.5 py-1 text-[11px] text-emerald-300">
              Your profile & posts (always hosted)
            </span>
            <span className="rounded-full bg-indigo-500/15 border border-indigo-500/30 px-2.5 py-1 text-[11px] text-indigo-300">
              Accounts you follow
            </span>
            {pinnedTags.map((tag) => (
              <span
                key={tag}
                className="inline-flex items-center gap-1 rounded-full bg-cyan-500/15 border border-cyan-500/30 px-2.5 py-1 text-[11px] text-cyan-300"
              >
                #{tag}
                <button
                  type="button"
                  onClick={() => onRemovePinnedTag(tag)}
                  className="hover:text-white"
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
              className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
            />
            <button
              type="submit"
              data-testid="btn-add-pin-tag"
              className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-medium text-cyan-300 hover:bg-slate-700"
            >
              <Plus className="h-3.5 w-3.5" /> Pin Topic
            </button>
          </form>
        </div>
      </section>

      {/* 2. Host Your Own 24/7 Seeder Node (Systemd) */}
      <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3.5">
        <div className="flex items-center gap-2.5">
          <div className="h-9 w-9 rounded-xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center">
            <Terminal className="h-4 w-4 text-indigo-400" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-slate-100">
              Host Your Own 24/7 Seeder Node
            </h2>
            <p className="text-xs text-slate-400">
              Free serverless caches keep only a rolling window of recent posts.
              Run a personal node on any Linux VPS, home server, or Raspberry Pi
              to archive your identity and pinned topics permanently.
            </p>
          </div>
        </div>

        <div className="flex gap-1.5">
          <button
            type="button"
            onClick={() => setCmdMode("systemd")}
            className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              cmdMode === "systemd"
                ? "bg-cyan-500/20 text-cyan-300 border border-cyan-500/30"
                : "bg-slate-950 text-slate-400 border border-slate-800 hover:text-slate-200"
            }`}
          >
            Linux Systemd Service (24/7)
          </button>
          <button
            type="button"
            onClick={() => setCmdMode("quick")}
            className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              cmdMode === "quick"
                ? "bg-cyan-500/20 text-cyan-300 border border-cyan-500/30"
                : "bg-slate-950 text-slate-400 border border-slate-800 hover:text-slate-200"
            }`}
          >
            Quick Run (Any OS)
          </button>
        </div>

        <div className="relative rounded-xl border border-slate-800 bg-slate-950 p-3.5">
          <pre
            data-testid="systemd-command"
            className="text-xs font-mono text-cyan-200 whitespace-pre-wrap break-all pr-20 leading-relaxed"
          >
            {activeCommand}
          </pre>
          <button
            type="button"
            data-testid="btn-copy-systemd"
            onClick={handleCopyCommand}
            className="absolute top-3 right-3 inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1.5 text-[11px] font-medium text-slate-200 hover:bg-slate-700"
          >
            {copiedCmd ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-400" /> Copied
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" /> Copy
              </>
            )}
          </button>
        </div>
        <p className="text-[11px] text-slate-500">
          {cmdMode === "systemd"
            ? "Creates and enables ~/.config/systemd/user/taiinet-seeder.service subscribed automatically to your Ed25519 identity and pinned topics above."
            : "Starts a local SQLite seeder immediately in your terminal. Works on Bun or Node 22+."}
        </p>
      </section>

      {/* 3. Connected Seeder Nodes Manager */}
      <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3.5">
        <div className="flex items-center gap-2.5">
          <div className="h-9 w-9 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center">
            <Server className="h-4 w-4 text-emerald-400" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-slate-100">
              Connected Seeder Nodes
            </h2>
            <p className="text-xs text-slate-400">
              Seeder nodes help browsers discover each other and keep data
              available when you are offline. Add your own node URL below.
            </p>
          </div>
        </div>

        <div data-testid="seeder-list" className="space-y-2">
          {relays.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-800 p-4 text-xs text-slate-500 text-center">
              No seeder nodes configured. Running purely peer-to-peer.
            </div>
          ) : (
            relays.map((relay) => {
              const isCustom = customSeeders.includes(relay.url);
              return (
                <div
                  key={relay.url}
                  className="flex items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/80 px-3.5 py-2.5"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span
                        className={`h-2 w-2 rounded-full shrink-0 ${
                          relay.connected ? "bg-emerald-400" : "bg-amber-400"
                        }`}
                      />
                      {relay.kind === "http" ? (
                        <Cloud className="h-3.5 w-3.5 text-cyan-400 shrink-0" />
                      ) : (
                        <Server className="h-3.5 w-3.5 text-indigo-400 shrink-0" />
                      )}
                      <span className="text-xs font-mono text-slate-200 truncate">
                        {relay.url}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-400 pl-4">
                      {relay.kind === "http" ? (
                        <>
                          Serverless rolling cache (
                          {relay.meta?.backend ?? "auto"} · media:{" "}
                          {relay.meta?.blobBackend ?? "auto"}
                          {relay.meta?.maxEvents
                            ? ` · window ${relay.meta.storedEvents ?? 0}/${relay.meta.maxEvents} events`
                            : ""}
                          )
                        </>
                      ) : (
                        <>
                          Persistent WebSocket seeder (
                          {relay.connected ? "connected" : "reconnecting…"})
                        </>
                      )}
                    </div>
                  </div>

                  {isCustom && (
                    <button
                      type="button"
                      onClick={() => onRemoveCustomSeeder(relay.url)}
                      className="rounded-lg p-1.5 text-slate-500 hover:text-rose-400 hover:bg-slate-800"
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
            placeholder="Connect your personal seeder (e.g. wss://node.example.com or ws://127.0.0.1:8787)"
            value={seederInput}
            onChange={(e) => setSeederInput(e.target.value)}
            className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs font-mono text-slate-100 focus:border-cyan-500 focus:outline-none"
          />
          <button
            type="submit"
            data-testid="btn-add-seeder"
            className="inline-flex items-center gap-1 rounded-lg bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400"
          >
            <Plus className="h-3.5 w-3.5" /> Connect Node
          </button>
        </form>
      </section>
    </div>
  );
}

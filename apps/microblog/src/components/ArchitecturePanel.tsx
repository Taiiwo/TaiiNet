"use client";

import React, { useState } from "react";
import {
  ArrowRight,
  Check,
  Copy,
  Cpu,
  EyeOff,
  GitBranch,
  Globe,
  HardDrive,
  Lock,
  Network,
  Radio,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import type { TaiiNetStats } from "taiinet";
import { formatBytes } from "@/lib/schema";

interface ArchitecturePanelProps {
  stats: TaiiNetStats | null;
  onGoToFeed: () => void;
  onGoToHosting: () => void;
  onGoToSkills: () => void;
}

const SDK_SNIPPET = `import { defineSchema, defineCollection, createTaiiNet } from "taiinet";

// 1. Security & indexing rules live directly in the schema
const schema = defineSchema({
  posts: defineCollection<{ author: string; text: string; tags: string[] }>({
    mode: "lww",
    ownership: "author",             // Self-certifying Ed25519 entity ownership
    indexes: ["author", "tags"],     // Publisher-side deterministic routing
    validate: {
      text: { $type: "string", $len: { $gte: 1, $lte: 280 } },
    },
  }),
});

// 2. Runs 100% client-side in IndexedDB + WebRTC mesh (zero backend DB required)
const db = await createTaiiNet({ schema, relays: ["/api/taiinet"] });

// 3. 0ms local render + live Negentropy delta sync from peers
db.collection("posts").watch({ tags: { $contains: "taiinet" } }, (posts) => {
  renderTimeline(posts);
});`;

export function ArchitecturePanel({
  stats,
  onGoToFeed,
  onGoToHosting,
  onGoToSkills,
}: ArchitecturePanelProps) {
  const [copiedCode, setCopiedCode] = useState(false);

  const handleCopyCode = async () => {
    await navigator.clipboard?.writeText(SDK_SNIPPET).catch(() => {});
    setCopiedCode(true);
    setTimeout(() => setCopiedCode(false), 1800);
  };

  return (
    <div data-testid="architecture-panel" className="space-y-8 pb-12">
      {/* Hero Manifesto Header */}
      <section className="border border-zinc-800 bg-[#0e0e11] p-6 sm:p-8 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800/80 pb-4">
          <div className="inline-flex items-center gap-2 font-mono text-[11px] uppercase tracking-widest text-emerald-400">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
            Live Production Mesh · Zero Central Database
          </div>
          <div className="font-mono text-[11px] text-zinc-500">
            PROTOCOL v1 · ED25519 · SHA-256 · NEGENTROPY · WEBRTC
          </div>
        </div>

        <div className="max-w-3xl space-y-4">
          <h1 className="text-2xl sm:text-4xl font-semibold tracking-tight text-zinc-100 leading-[1.15]">
            A database made out of your users — built for infinite traffic without
            ad-funded servers.
          </h1>
          <p className="text-sm sm:text-base text-zinc-400 leading-relaxed">
            This website is a live demonstration of <strong className="text-zinc-200">TaiiNet</strong>.
            Every post, profile, image, and video you see here is cryptographically signed,
            stored locally in your browser, and streamed peer-to-peer over WebRTC. There is no
            central application database paying for your traffic — the only &ldquo;payment&rdquo;
            required is viewing what you came for, and optionally seeding what you care about.
          </p>
        </div>

        {/* Live Telemetry Proof Bar */}
        <div className="grid grid-cols-2 sm:grid-cols-4 border border-zinc-800 bg-zinc-950 divide-y sm:divide-y-0 sm:divide-x divide-zinc-800">
          <div className="p-3.5">
            <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
              Active WebRTC Peers
            </div>
            <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-emerald-400">
              {stats?.webrtcPeers ?? 0}
            </div>
          </div>
          <div className="p-3.5">
            <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
              Verified Local Events
            </div>
            <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-zinc-100">
              {stats?.localEventCount ?? 0}
            </div>
          </div>
          <div className="p-3.5">
            <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
              Mesh Traffic (TX / RX)
            </div>
            <div className="mt-1 font-mono text-sm font-medium tabular-nums text-zinc-200">
              {formatBytes(stats?.bytesSent ?? 0)} / {formatBytes(stats?.bytesReceived ?? 0)}
            </div>
          </div>
          <div className="p-3.5">
            <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
              Central DB Cost
            </div>
            <div className="mt-1 font-mono text-xl font-semibold text-zinc-100">
              $0<span className="text-xs font-normal text-zinc-500"> / infinite scale</span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <button
            type="button"
            onClick={onGoToFeed}
            className="inline-flex items-center gap-2 rounded-md bg-zinc-100 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-white transition"
          >
            Explore Live Network
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={onGoToSkills}
            className="inline-flex items-center gap-2 rounded-md border border-zinc-700 bg-zinc-900 px-4 py-2 text-xs font-medium text-zinc-200 hover:border-zinc-500 transition"
          >
            <Terminal className="h-3.5 w-3.5 text-emerald-400" />
            Install Agent Skills
          </button>
          <button
            type="button"
            onClick={onGoToHosting}
            className="inline-flex items-center gap-2 rounded-md border border-zinc-800 px-4 py-2 text-xs font-medium text-zinc-400 hover:text-zinc-200 hover:border-zinc-700 transition"
          >
            <HardDrive className="h-3.5 w-3.5" />
            Configure Local Seeder
          </button>
        </div>
      </section>

      {/* Six Architectural Pillars Grid */}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-px bg-zinc-800 border border-zinc-800">
        <article className="bg-[#0e0e11] p-6 space-y-3">
          <div className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-wider text-emerald-400">
            <Radio className="h-3.5 w-3.5" />
            01 / Post-Ad Broadcast Web
          </div>
          <h2 className="text-base font-semibold text-zinc-100">
            Broadcast to unlimited viewers without a CDN bill
          </h2>
          <p className="text-xs text-zinc-400 leading-relaxed">
            Traditional platforms force ads and algorithms on you because hosting video and
            viral feeds for millions costs a fortune. On TaiiNet, a single origin client only
            streams to as many peers as its uplink supports — and viewers redistribute content
            downstream to each other. Enthusiastic viewers who seed more bandwidth earn a
            higher position in the tree and a fresher, lower-latency stream.
          </p>
        </article>

        <article className="bg-[#0e0e11] p-6 space-y-3">
          <div className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-wider text-emerald-400">
            <ShieldCheck className="h-3.5 w-3.5" />
            02 / Democratic App Architecture
          </div>
          <h2 className="text-base font-semibold text-zinc-100">
            Solves vibe-coded app security by construction
          </h2>
          <p className="text-xs text-zinc-400 leading-relaxed">
            Instead of praying a sprawling backend has zero missing auth checks, TaiiNet
            segments security rules and bakes them directly into the schema and query
            validators where data is consumed. You can audit exactly what data is valid and
            who owns it. Like Bitcoin, &ldquo;hacking&rdquo; the network is identical to
            building one: breaking the rules doesn&apos;t hurt honest users — it just forks
            you into your own ignored network.
          </p>
        </article>

        <article className="bg-[#0e0e11] p-6 space-y-3">
          <div className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-wider text-emerald-400">
            <Cpu className="h-3.5 w-3.5" />
            03 / Client-Side Drop-In Persistence
          </div>
          <h2 className="text-base font-semibold text-zinc-100">
            Place persistence anywhere that can load a file
          </h2>
          <p className="text-xs text-zinc-400 leading-relaxed">
            The entire engine is pure client-side TypeScript. Static web hosts, browser tabs
            (IndexedDB), free-tier serverless rolling caches (Upstash Redis / Vercel Blob), or
            a $5 Raspberry Pi running a <code className="text-zinc-200">systemd</code> SQLite
            node all speak the exact same protocol. Even if central rolling caches go dark,
            connected browsers keep gossiping, negotiating peers via PEX, and serving media.
          </p>
        </article>

        <article className="bg-[#0e0e11] p-6 space-y-3">
          <div className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-wider text-emerald-400">
            <EyeOff className="h-3.5 w-3.5" />
            04 / Blind Seeding, Ephemeral Transport &amp; IP Privacy
          </div>
          <h2 className="text-base font-semibold text-zinc-100">
            Zero-metadata private rooms + honest IP-layer controls
          </h2>
          <p className="text-xs text-zinc-400 leading-relaxed">
            Private servers and DMs use XChaCha20-Poly1305 AEAD, anonymous throwaway outer
            keys, and rotating epoch keys so blind relays see zero content or sender pubkeys.
            Mesh connections advertise ephemeral session keys and diffuse writes via Dandelion++
            stem hops. Because direct browser WebRTC exposes peer IPs by nature, Settings includes
            a one-click <strong className="text-zinc-200">Hide My IP (Relay-Only)</strong> mode
            that disables STUN/host ICE and public trackers (pair with a VPN/Tor for full anonymity).
          </p>
        </article>

        <article className="bg-[#0e0e11] p-6 space-y-3">
          <div className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-wider text-emerald-400">
            <Lock className="h-3.5 w-3.5" />
            05 / Tamper-Proof, Anti-Censorship &amp; Verifiable
          </div>
          <h2 className="text-base font-semibold text-zinc-100">
            Ed25519 signatures, causal hash-chains &amp; SHA-256 blobs
          </h2>
          <p className="text-xs text-zinc-400 leading-relaxed">
            Every record, ephemeral stage frame, and inner encrypted event is hashed with
            RFC 8785 canonical JSON and Ed25519-verified before rendering. Events carry causal{" "}
            <code className="text-zinc-300">prev</code> parent hashes so selective omission by a
            censoring peer is automatically detected and healed from honest peers, while files
            stream as 48 KB SHA-256 verified chunks.
          </p>
        </article>

        <article className="bg-[#0e0e11] p-6 space-y-3">
          <div className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-wider text-emerald-400">
            <GitBranch className="h-3.5 w-3.5" />
            06 / Negentropy &amp; Rolling-Window Infinite Data
          </div>
          <h2 className="text-base font-semibold text-zinc-100">
            O(log N) set sync meets bounded free-tier caches
          </h2>
          <p className="text-xs text-zinc-400 leading-relaxed">
            Reconnecting peers never dump full histories. Symmetric binary Negentropy pinpoints
            missing events in logarithmic rounds (`&lt; 2%` bytes for 5 diffs in 10,000 events).
            Serverless caches keep only a free-tier rolling window with a{" "}
            <code className="text-zinc-200">windowFloor</code> while users and community
            seeders archive technically infinite history long-term.
          </p>
        </article>
      </section>

      {/* Daisy-Chained Broadcast Schematic */}
      <section className="border border-zinc-800 bg-[#0e0e11] p-6 space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div>
            <div className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">
              Distribution Topology
            </div>
            <h2 className="text-base font-semibold text-zinc-100">
              Self-Healing Daisy-Chained Mesh &amp; Seeder Promotion
            </h2>
          </div>
          <span className="font-mono text-[11px] text-emerald-400 border border-emerald-500/30 bg-emerald-500/5 px-2.5 py-1">
            ZERO CDN EGRESS
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 font-mono text-xs">
          <div className="border border-zinc-800 bg-zinc-950 p-4 space-y-2">
            <div className="text-[10px] uppercase tracking-wider text-emerald-400">
              Tier 0 · Origin Broadcaster
            </div>
            <div className="text-zinc-200 font-semibold">1 Client (Bounded Uplink)</div>
            <p className="text-[11px] font-sans text-zinc-400 leading-relaxed">
              Publishes signed events &amp; 48 KB SHA-256 chunks only to its top{" "}
              <code className="text-zinc-200">D=4</code> peers. Never melts under viral spikes.
            </p>
          </div>
          <div className="border border-zinc-800 bg-zinc-950 p-4 space-y-2">
            <div className="text-[10px] uppercase tracking-wider text-zinc-300">
              Tier 1 · High-Uplink Seeders
            </div>
            <div className="text-zinc-200 font-semibold">Promoted Browsers &amp; Systemd Nodes</div>
            <p className="text-[11px] font-sans text-zinc-400 leading-relaxed">
              Peers contributing upload bandwidth rise closer to the origin, receiving the
              freshest stream while relaying chunks &amp; PEX peer lists downstream.
            </p>
          </div>
          <div className="border border-zinc-800 bg-zinc-950 p-4 space-y-2">
            <div className="text-[10px] uppercase tracking-wider text-zinc-400">
              Tier N · Unlimited Viewers
            </div>
            <div className="text-zinc-200 font-semibold">Exponential Fan-Out (4ᴺ)</div>
            <p className="text-[11px] font-sans text-zinc-400 leading-relaxed">
              Every viewer caches verified chunks in IndexedDB and serves neighbors. If any
              upstream peer drops, PEX immediately re-routes around the gap.
            </p>
          </div>
        </div>
      </section>

      {/* Drop-In SDK Code Block */}
      <section className="border border-zinc-800 bg-[#0e0e11] overflow-hidden">
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-3">
          <div className="flex items-center gap-2 font-mono text-xs text-zinc-300">
            <Network className="h-3.5 w-3.5 text-emerald-400" />
            Drop-In Database Replacement · TypeScript SDK
          </div>
          <button
            type="button"
            onClick={handleCopyCode}
            className="inline-flex items-center gap-1.5 rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1 font-mono text-[11px] text-zinc-300 hover:border-zinc-500"
          >
            {copiedCode ? (
              <>
                <Check className="h-3 w-3 text-emerald-400" /> Copied
              </>
            ) : (
              <>
                <Copy className="h-3 w-3" /> Copy Snippet
              </>
            )}
          </button>
        </div>
        <pre className="p-5 text-xs font-mono text-zinc-300 overflow-x-auto leading-relaxed bg-zinc-950">
          {SDK_SNIPPET}
        </pre>
      </section>

      {/* Bottom CTA */}
      <div className="flex flex-wrap items-center justify-between gap-4 border border-zinc-800 bg-[#0e0e11] p-5">
        <div className="flex items-center gap-3">
          <Globe className="h-5 w-5 text-emerald-400 shrink-0" />
          <div>
            <div className="text-sm font-semibold text-zinc-100">
              Ready to build with AI coding agents?
            </div>
            <div className="text-xs text-zinc-400">
              Install all 5 TaiiNet Agent Skills into Claude Code, Cursor, Antigravity, or Codex in one command.
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={onGoToSkills}
          className="inline-flex items-center gap-1.5 rounded-md bg-zinc-100 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-white transition"
        >
          View Agent Skills
          <ArrowRight className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

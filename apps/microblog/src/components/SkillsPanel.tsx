"use client";

import React, { useState } from "react";
import {
  BookOpen,
  Check,
  Copy,
  ExternalLink,
  HardDrive,
  Layers,
  Radio,
  Server,
  ShieldCheck,
  Terminal,
} from "lucide-react";

type HarnessId =
  | "universal"
  | "claude"
  | "cursor"
  | "antigravity"
  | "codex"
  | "powershell"
  | "curl";

interface HarnessOption {
  id: HarnessId;
  label: string;
  command: string;
  note: string;
}

const HARNESS_OPTIONS: HarnessOption[] = [
  {
    id: "universal",
    label: "Universal (npx skills)",
    command: "npx skills add Taiiwo/TaiiNet",
    note: "Interactive Agent Skills CLI — detects Claude Code, Cursor, Codex, Antigravity, OpenCode, and Windsurf automatically.",
  },
  {
    id: "claude",
    label: "Claude Code",
    command: "npx skills add Taiiwo/TaiiNet -a claude-code",
    note: "Installs all 5 TaiiNet skills into ~/.claude/skills/.",
  },
  {
    id: "cursor",
    label: "Cursor",
    command: "npx skills add Taiiwo/TaiiNet -a cursor",
    note: "Installs all 5 TaiiNet skills into ~/.cursor/skills/.",
  },
  {
    id: "antigravity",
    label: "Antigravity / Gemini",
    command:
      "curl -fsSL https://raw.githubusercontent.com/Taiiwo/TaiiNet/master/skills/install.sh | sh -s -- --target antigravity",
    note: "Installs all 5 TaiiNet skills directly into ~/.gemini/config/skills/.",
  },
  {
    id: "codex",
    label: "Codex CLI",
    command: "npx skills add Taiiwo/TaiiNet -a codex",
    note: "Installs all 5 TaiiNet skills into ~/.codex/skills/.",
  },
  {
    id: "powershell",
    label: "Windows PowerShell",
    command:
      "irm https://raw.githubusercontent.com/Taiiwo/TaiiNet/master/skills/install.ps1 | iex",
    note: "Installs all 5 skills across ~/.agents/skills, ~/.claude/skills, ~/.cursor/skills, and ~/.gemini/config/skills on Windows.",
  },
  {
    id: "curl",
    label: "macOS / Linux (curl)",
    command:
      "curl -fsSL https://raw.githubusercontent.com/Taiiwo/TaiiNet/master/skills/install.sh | sh",
    note: "Zero-Node shell installer for macOS, Linux, and WSL.",
  },
];

interface SkillSpec {
  id: string;
  title: string;
  tag: string;
  icon: React.ReactNode;
  summary: string;
  highlights: string[];
}

const TAIINET_SKILLS: SkillSpec[] = [
  {
    id: "taiinet-build-app",
    title: "Build Local-First P2P Apps",
    tag: "CORE ARCHITECTURE",
    icon: <Layers className="h-4 w-4 text-emerald-400" />,
    summary:
      "Teaches agents how to model collections with defineSchema(), design orthogonal publisher-side indexes without global firehoses, write reactive views, and test meshes deterministically.",
    highlights: [
      "Choosing lww, set, log, and deterministic custom reducers",
      "Self-certifying entity ownership (author vs self)",
      "0ms IndexedDB cold renders & offline-first writes",
      "Multi-node simulation tests with MemoryAdapter",
    ],
  },
  {
    id: "taiinet-replace-persistence",
    title: "Replace Traditional Persistence",
    tag: "MIGRATION GUIDE",
    icon: <HardDrive className="h-4 w-4 text-emerald-400" />,
    summary:
      "Step-by-step migration playbook for replacing Postgres, Supabase, or Firebase backends in existing Next.js/React apps with client-side TaiiNet persistence + rolling-window caches.",
    highlights: [
      "1-to-1 SQL/NoSQL table-to-collection mapping matrix",
      "4-line Next.js /api/taiinet/[...path] rolling cache setup",
      "Moving server validation into omission schemas",
      "Knowing what fits TaiiNet vs strict ACID ledgers",
    ],
  },
  {
    id: "taiinet-p2p-asset-distribution",
    title: "P2P Asset & Bandwidth Offloading",
    tag: "CDN ALTERNATIVE",
    icon: <Radio className="h-4 w-4 text-emerald-400" />,
    summary:
      "Offload image, video, and binary egress from servers and CDNs onto your users via 48 KB SHA-256 content-addressed chunks, WebRTC-first fetching, and daisy-chained streaming trees.",
    highlights: [
      "WebRTC-first chunk fetching before touching HTTP/Blob",
      "Client-side avatar compression & hash deduplication",
      "Auto-retrying missing media when new peers join",
      "Uplink-aware daisy-chained streaming topology",
    ],
  },
  {
    id: "taiinet-security-and-validation",
    title: "Democratic Security & Validation",
    tag: "SECURITY AUDIT",
    icon: <ShieldCheck className="h-4 w-4 text-emerald-400" />,
    summary:
      "Solves vibe-coded app security with segmented omission validators, ReDoS-safe query rules, Sybil/flood PeerGuard tuning, and multi-hop metadata privacy.",
    highlights: [
      "Baking auditable rules into query validators",
      "Stateless ownership checks resilient to out-of-order deletes",
      "PeerGuard token buckets & reputation disconnects",
      "Encrypted blind-seeding & multi-hop plausible deniability",
    ],
  },
  {
    id: "taiinet-deploy-and-seeders",
    title: "Vercel Free-Tier & Systemd Seeders",
    tag: "OPERATIONS",
    icon: <Server className="h-4 w-4 text-emerald-400" />,
    summary:
      "Ship on Vercel free tier with Upstash Redis rolling windows (Negentropy windowFloor), Vercel Blob media offloading, zero-server WebTorrent/PEX bootstrapping, and 24/7 systemd nodes.",
    highlights: [
      "Staying inside Upstash (256 MB) & Vercel Blob (1 GB) limits",
      "Preventing re-upload storms with Negentropy windowFloor",
      "One-line taiinet setup-systemd --pin-identity installation",
      "Origin-scoped zero-server WebTorrent tracker isolation",
    ],
  },
];

export function SkillsPanel() {
  const [selectedHarness, setSelectedHarness] = useState<HarnessId>("universal");
  const [copiedCmd, setCopiedCmd] = useState(false);

  const activeHarness =
    HARNESS_OPTIONS.find((h) => h.id === selectedHarness) ?? HARNESS_OPTIONS[0]!;

  const handleCopy = async () => {
    await navigator.clipboard?.writeText(activeHarness.command).catch(() => {});
    setCopiedCmd(true);
    setTimeout(() => setCopiedCmd(false), 1800);
  };

  return (
    <div data-testid="skills-panel" className="space-y-6 pb-12">
      {/* Header & Quick Installer */}
      <section className="border border-zinc-800 bg-[#0e0e11] p-6 space-y-5">
        <div className="space-y-2">
          <div className="inline-flex items-center gap-2 font-mono text-[11px] uppercase tracking-widest text-emerald-400">
            <BookOpen className="h-3.5 w-3.5" />
            Agent Skills Standard · SKILL.md
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-100">
            Teach your AI coding agent to build on TaiiNet
          </h1>
          <p className="text-sm text-zinc-400 max-w-2xl leading-relaxed">
            Install these 5 production skills into Claude Code, Cursor, Antigravity, Codex,
            or any Agent Skills harness so your agent gets schema indexing, omission security,
            bandwidth offloading, and free-tier rolling-window deployments right on the first try.
          </p>
        </div>

        {/* Harness Selector Tabs */}
        <div className="flex flex-wrap gap-1.5">
          {HARNESS_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              data-testid={`skill-harness-${opt.id}`}
              onClick={() => {
                setSelectedHarness(opt.id);
                setCopiedCmd(false);
              }}
              className={`rounded-md px-3 py-1.5 font-mono text-[11px] transition border ${
                selectedHarness === opt.id
                  ? "bg-zinc-100 text-zinc-950 border-zinc-100 font-semibold"
                  : "bg-zinc-950 text-zinc-400 border-zinc-800 hover:text-zinc-200 hover:border-zinc-700"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {/* Copyable Command Box */}
        <div className="border border-zinc-800 bg-zinc-950">
          <div className="flex items-center justify-between border-b border-zinc-800/80 px-4 py-2">
            <span className="inline-flex items-center gap-2 font-mono text-[11px] text-zinc-500">
              <Terminal className="h-3.5 w-3.5 text-emerald-400" />
              {activeHarness.label}
            </span>
            <button
              type="button"
              data-testid="btn-copy-skill-cmd"
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1 font-mono text-[11px] text-zinc-200 hover:border-zinc-500"
            >
              {copiedCmd ? (
                <>
                  <Check className="h-3 w-3 text-emerald-400" /> Copied
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" /> Copy Command
                </>
              )}
            </button>
          </div>
          <pre
            data-testid="skill-install-command"
            className="p-4 font-mono text-xs text-emerald-300 overflow-x-auto whitespace-pre-wrap break-all"
          >
            {activeHarness.command}
          </pre>
          <div className="border-t border-zinc-800/80 px-4 py-2 text-[11px] text-zinc-500">
            {activeHarness.note}
          </div>
        </div>
      </section>

      {/* 5 Skills Grid */}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {TAIINET_SKILLS.map((skill) => (
          <article
            key={skill.id}
            data-testid={`skill-card-${skill.id}`}
            className="border border-zinc-800 bg-[#0e0e11] p-5 flex flex-col justify-between space-y-4 hover:border-zinc-700 transition"
          >
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="inline-flex items-center gap-2 font-mono text-[10px] uppercase tracking-wider text-emerald-400">
                  {skill.icon}
                  {skill.tag}
                </div>
                <span className="font-mono text-[11px] text-zinc-500">
                  {skill.id}
                </span>
              </div>

              <h2 className="text-base font-semibold text-zinc-100">
                {skill.title}
              </h2>
              <p className="text-xs text-zinc-400 leading-relaxed">
                {skill.summary}
              </p>

              <ul className="space-y-1.5 pt-1 border-t border-zinc-800/80">
                {skill.highlights.map((item) => (
                  <li
                    key={item}
                    className="flex items-start gap-2 text-xs text-zinc-300"
                  >
                    <span className="text-emerald-400 font-mono mt-0.5">+</span>
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="pt-2 border-t border-zinc-800/80 flex items-center justify-between">
              <code className="text-[11px] font-mono text-zinc-500">
                skills/{skill.id}/SKILL.md
              </code>
              <a
                href={`https://github.com/Taiiwo/TaiiNet/blob/master/skills/${skill.id}/SKILL.md`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-mono text-[11px] text-zinc-300 hover:text-emerald-400"
              >
                Read SKILL.md
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>
          </article>
        ))}
      </section>
    </div>
  );
}

"use client";

import React, { useState } from "react";
import {
  ArrowRight,
  BookOpen,
  Cloud,
  Database,
  GitBranch,
  KeyRound,
  Layers,
  Lock,
  Network,
  Radio,
  Server,
  ShieldCheck,
  Terminal,
  Zap,
} from "lucide-react";
import { CodeBlock } from "@/components/CodeBlock";
import {
  BlindSeedingDiagram,
  BroadcastTreeDiagram,
  IndexRoutingDiagram,
  MeshTopologyDiagram,
} from "@/components/DocsDiagrams";

type DocSectionId =
  | "getting-started"
  | "data-model"
  | "routing-sync"
  | "encrypted-spaces"
  | "mesh-media"
  | "hosting-vercel";

interface DocsPanelProps {
  onGoToArchitecture: () => void;
  onGoToSkills: () => void;
  onGoToHosting: () => void;
  onGoToFeed: () => void;
}

const SECTIONS: {
  id: DocSectionId;
  num: string;
  label: string;
  subtitle: string;
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  {
    id: "getting-started",
    num: "01",
    label: "Getting Started",
    subtitle: "Install, define schema & ship in 5 minutes",
    icon: Zap,
  },
  {
    id: "data-model",
    num: "02",
    label: "Data Model & Threads",
    subtitle: "Signed events, LWW/Set/Log & tombstones",
    icon: Database,
  },
  {
    id: "routing-sync",
    num: "03",
    label: "Index Routing & Sync",
    subtitle: "Publisher fan-out, Negentropy & prev-chains",
    icon: GitBranch,
  },
  {
    id: "encrypted-spaces",
    num: "04",
    label: "E2EE Spaces & RBAC",
    subtitle: "Blind seeding, epoch rotation & permissions",
    icon: Lock,
  },
  {
    id: "mesh-media",
    num: "05",
    label: "Mesh, Privacy & Stages",
    subtitle: "WebRTC PEX, Dandelion++ & daisy-chain video",
    icon: Radio,
  },
  {
    id: "hosting-vercel",
    num: "06",
    label: "Hosting & Vercel Free Tier",
    subtitle: "Rolling windows, circuit breakers & seeders",
    icon: Cloud,
  },
];

const INSTALL_CODE = `# Install with Bun or npm
bun add taiinet
# or
npm install taiinet`;

const QUICKSTART_CODE = `import { defineSchema, defineCollection, createTaiiNet } from "taiinet";

// 1. Define collections with built-in omission validation & indexes
export const schema = defineSchema({
  posts: defineCollection<{
    author: string;
    text: string;
    tags: string[];
    replyTo?: string;
    threadId?: string;
  }>({
    mode: "lww",
    ownership: "author",                 // Self-certifying <pubkey>:<id> ownership
    indexes: ["author", "tags", "replyTo", "threadId"],
    globalIndex: true,
    validate: {
      text: { $type: "string", $len: { $gte: 1, $lte: 280 } },
    },
    // Cryptographically bind payload.author to the Ed25519 signer
    customValidate: (ev) =>
      ev.kind === "delete" || ev.payload.author === ev.pubkey,
  }),
});

// 2. Boot local IndexedDB replica + hybrid WebRTC/HTTP mesh
const db = await createTaiiNet({
  schema,
  relays: ["/api/taiinet"],              // Auto-hibernates once WebRTC peers connect!
  rollingWindow: { maxEvents: 2500, maxBlobBytes: 50 * 1024 * 1024 },
});

// 3. Reactive 0ms local-first query + live Negentropy peer sync
const unsub = db.collection("posts").watch(
  { tags: { $contains: "taiinet" } },
  { sort: { createdAt: -1 } },
  (posts) => console.log("Live verified posts:", posts),
);

// 4. Write a signed event (automatically attaches causal \`prev\` parent hashes)
await db.collection("posts").put({
  author: db.getIdentity().pubkey,
  text: "Hello from a zero-backend database! #taiinet",
  tags: ["taiinet"],
});`;

const VERCEL_ROUTE_CODE = `// app/api/taiinet/[...path]/route.ts
import { createNextRouteHandlers } from "@taiinet/vercel";

// Auto-detects Upstash Redis + Vercel Blob, wraps both in quota circuit breakers,
// and runs in zero-config memory mode if no storage env vars are attached!
export const { GET, POST, PUT, OPTIONS } = createNextRouteHandlers({
  maxEvents: 2500,
  maxBlobMb: 256,
});`;

const UNIFIED_THREAD_CODE = `// Tweets and Chat Messages share the exact same causal threading fields:
//   replyTo  -> direct parent entityId
//   threadId -> root ancestor entityId
//   prev     -> automatic causal event hash chain (detects peer censorship)

// Watch WITH \`includeDeleted: true\` so deleted parents with replies render
// as immutable "Message deleted" tombstones instead of shifting reply context!
db.collection("posts").watch(
  {},
  { sort: { createdAt: -1 }, includeDeleted: true },
  (docs) => {
    // Deleted leaf posts vanish cleanly; deleted parents with live replies
    // stay anchored as context-preserving tombstones!
    const liveReplies = docs.filter((d) => !d.deleted && d.replyTo);
    const tombstones = docs.filter((d) => d.deleted);
    console.log({ liveReplies: liveReplies.length, tombstones: tombstones.length });
  },
);`;

const BLOB_CODE = `// Split any image, video, or binary file into 48 KB SHA-256 content-addressed chunks
const bytes = new Uint8Array(await file.arrayBuffer());
const manifest = await db.putBlob(bytes, {
  name: file.name,
  mimeType: file.type,
});

// Reference the manifest in a signed post or channel message
await db.collection("posts").put({
  author: db.getIdentity().pubkey,
  text: "Check out this P2P-replicated video!",
  tags: ["media"],
  attachments: [manifest],
});

// Download directly from WebRTC peers first (offloading server bandwidth!)
// with automatic SHA-256 chunk verification before reassembly
const verifiedBytes = await db.getBlob(manifest);`;

const E2EE_SPACE_CODE = `import {
  createEvent,
  createInviteToken,
  EpochKeyRing,
  makeSpaceId,
  openSignedEvent,
  sealSignedEvent,
} from "taiinet";

// 1. Self-certifying Space ID prevents backdated genesis hijacking
const spaceId = makeSpaceId(owner.pubkey, "core-team");
const ring = EpochKeyRing.create(spaceId);

// 2. Sign inner event with real identity, seal with XChaCha20-Poly1305,
//    and publish under a fresh throwaway outer key (\`anonymousOuter: true\`)
const inner = createEvent(owner, {
  collection: "channel_messages",
  kind: "put",
  indexes: [ring.topicId],
  payload: { spaceId, channelId: "general", author: owner.pubkey, text: "Launch ready." },
});
const envelope = sealSignedEvent(inner, ring.getCurrentKey(), ring.topicId, ring.getCurrentEpoch());
await db.collection("envelopes").put(
  { topic: ring.topicId, kind: "envelope", envelope },
  { anonymousOuter: true },
);

// 3. Kick a member -> rotate to Epoch + 1 (kicked member cannot decrypt future blobs)
ring.rotate();

// 4. Onboard a new member WITHOUT pre-join history (READ_MESSAGE_HISTORY = false)
const invite = createInviteToken(owner, {
  kind: "space",
  targetId: spaceId,
  name: "Core Team",
  keyring: ring.exportForMember(false), // exports ONLY current epoch key!
});

// 5. Decrypt & strictly verify BOTH AEAD tag AND inner Ed25519 signature
const verified = openSignedEvent(envelope, (epoch) => ring.getKey(epoch));`;

const RBAC_CODE = `import {
  filterChannelMessages,
  hasPermission,
  Permissions,
  reduceSpaceGovernance,
  resolveMemberPermissions,
} from "taiinet";

// Deterministic causal reducer converges identically on every peer regardless of arrival order
const spaceState = reduceSpaceGovernance(signedGovernanceEvents);

// Evaluate effective bitmask: Owner -> Ban -> @everyone -> Roles -> Channel Overrides
const perms = resolveMemberPermissions(spaceState, memberPubkey, "announcements");
const canPostImages = hasPermission(perms, Permissions.ATTACH_FILES);
const canSpeakOnStage = hasPermission(perms, Permissions.SPEAK);

// Omission-enforce bans, slow mode, channel overrides & pre-join history visibility
const cleanStream = filterChannelMessages(
  spaceState,
  "announcements",
  rawMessages,
  viewerPubkey,
);`;

const STAGE_PRIVACY_CODE = `import { StageMediaEngine, encryptMediaFrame, decryptMediaFrame } from "taiinet";

// Optional IP-Privacy Mode: disables direct WebRTC STUN/host ICE & public trackers
const privateClient = await createTaiiNet({
  schema,
  relays: ["/api/taiinet"],
  privacyMode: "relay-only",             // or "standard" (default, Dandelion++ enabled)
});

// Launch a P2P Daisy-Chained Voice/Video/Screen Stage with RBAC + SFrame E2EE
const stage = new StageMediaEngine({
  roomId: "global-townhall",
  mesh: db.getMesh(),
  pubkey: db.getIdentity().pubkey,
  role: "audience",                      // Audience viewers rebroadcast downstream!
  maxChildren: 3,                        // Earn Tier-1 low-latency placement by seeding
  canSpeak: (pk) => allowedSpeakers.has(pk),
  frameCipher: {
    encrypt: (bytes, pk, ctr) => encryptMediaFrame(bytes, roomKey, pk, ctr),
    decrypt: (bytes, pk) => decryptMediaFrame(bytes, roomKey, pk),
  },
});`;

const SEEDER_CLI_CODE = `# Run a local SQLite seeder pinning everything or specific indexed slices
bunx taiinet serve --port 8787 --db ./taiinet.sqlite --pin '*'

# Pin only a specific user's identity + #rust tag + a private blind-seeded space
bunx taiinet serve --port 8787 --db ./taiinet.sqlite \\
  --pin-identity <64-hex-pubkey> \\
  --pin idx:posts:tags:rust \\
  --pin-space enc:<opaque-topic-hash>

# Install as a persistent Linux systemd background service in one command
bunx taiinet setup-systemd --install \\
  --pin-identity <64-hex-pubkey> \\
  --max-storage-mb 512 --max-blob-mb 512`;

export function DocsPanel({
  onGoToArchitecture,
  onGoToSkills,
  onGoToHosting,
  onGoToFeed,
}: DocsPanelProps) {
  const [activeSection, setActiveSection] =
    useState<DocSectionId>("getting-started");

  const activeIdx = SECTIONS.findIndex((s) => s.id === activeSection);
  const nextSection =
    activeIdx >= 0 && activeIdx < SECTIONS.length - 1
      ? SECTIONS[activeIdx + 1]
      : null;

  return (
    <div data-testid="docs-panel" className="pb-14 space-y-6">
      {/* Visual Hero Banner with Bespoke Dark-Obsidian Mesh Illustration */}
      <section className="relative border border-zinc-800 bg-[#0e0e11] overflow-hidden">
        <div className="grid grid-cols-1 lg:grid-cols-12">
          <div className="lg:col-span-7 p-6 sm:p-8 flex flex-col justify-between space-y-5">
            <div className="space-y-3">
              <div className="inline-flex items-center gap-2 font-mono text-[10px] uppercase tracking-widest text-emerald-400">
                <BookOpen className="h-3.5 w-3.5" />
                Developer Documentation · TaiiNet v0.2
              </div>
              <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-zinc-100 leading-tight">
                Build local-first, encrypted P2P apps with a drop-in TypeScript database.
              </h1>
              <p className="text-xs sm:text-sm text-zinc-400 leading-relaxed">
                Complete technical reference for schemas, Ed25519 omission validation,
                publisher-side index routing, Negentropy reconciliation, blind-seeded
                encrypted Spaces, causal RBAC, WebRTC daisy-chain Stages, and Vercel
                free-tier deployment.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => setActiveSection("getting-started")}
                className="inline-flex items-center gap-1.5 bg-zinc-100 px-3.5 py-2 text-xs font-semibold text-zinc-950 hover:bg-white transition"
              >
                <Zap className="h-3.5 w-3.5" /> Quickstart Guide
              </button>
              <button
                type="button"
                onClick={onGoToArchitecture}
                className="inline-flex items-center gap-1.5 border border-zinc-700 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-200 hover:border-zinc-500 transition"
              >
                <Network className="h-3.5 w-3.5 text-emerald-400" /> Manifesto
              </button>
              <button
                type="button"
                onClick={onGoToSkills}
                className="inline-flex items-center gap-1.5 border border-zinc-700 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-200 hover:border-zinc-500 transition"
              >
                <Terminal className="h-3.5 w-3.5 text-emerald-400" /> Agent Skills
              </button>
            </div>
          </div>

          <div
            data-keep-dark="true"
            className="lg:col-span-5 relative min-h-[200px] lg:min-h-full border-t lg:border-t-0 lg:border-l border-zinc-800 bg-[#09090b] overflow-hidden"
          >
            <img
              src="/docs/mesh-architecture.jpg"
              alt="TaiiNet decentralized P2P mesh architecture visualization"
              className="w-full h-full object-cover opacity-90"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-[#09090b] via-transparent to-transparent" />
            <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between font-mono text-[10px] text-zinc-300 bg-black/70 border border-zinc-800 px-2.5 py-1.5">
              <span>ED25519 · XCHACHA20 · NEGENTROPY · WEBRTC</span>
              <span className="text-emerald-400">v0.2</span>
            </div>
          </div>
        </div>
      </section>

      {/* Main Two-Column Documentation Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left Sticky Sidebar Navigation */}
        <aside className="lg:col-span-3 lg:sticky lg:top-20 space-y-3">
          <div className="border border-zinc-800 bg-[#0e0e11]">
            <div className="border-b border-zinc-800 px-4 py-2.5 font-mono text-[10px] uppercase tracking-widest text-zinc-500">
              Documentation Chapters
            </div>
            <nav className="divide-y divide-zinc-800/70">
              {SECTIONS.map((sec) => {
                const Icon = sec.icon;
                const active = activeSection === sec.id;
                return (
                  <button
                    key={sec.id}
                    type="button"
                    data-testid={`docs-nav-${sec.id}`}
                    onClick={() => setActiveSection(sec.id)}
                    className={`w-full text-left px-4 py-3 transition flex items-start gap-2.5 ${
                      active
                        ? "bg-zinc-900 border-l-2 border-l-emerald-400 text-zinc-100"
                        : "text-zinc-400 hover:bg-zinc-900/50 hover:text-zinc-200"
                    }`}
                  >
                    <Icon
                      className={`h-3.5 w-3.5 mt-0.5 shrink-0 ${
                        active ? "text-emerald-400" : "text-zinc-500"
                      }`}
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-xs font-medium">
                        <span className="font-mono text-[10px] text-zinc-500">
                          {sec.num}
                        </span>
                        <span className="truncate">{sec.label}</span>
                      </div>
                      <div className="text-[11px] text-zinc-500 truncate mt-0.5">
                        {sec.subtitle}
                      </div>
                    </div>
                  </button>
                );
              })}
            </nav>
          </div>

          <div className="border border-zinc-800 bg-[#0e0e11] p-4 space-y-2.5">
            <div className="font-mono text-[10px] uppercase tracking-widest text-zinc-500">
              Monorepo Packages
            </div>
            <ul className="space-y-1 font-mono text-[11px] text-zinc-400">
              <li><span className="text-emerald-400">taiinet</span> — Main SDK &amp; client</li>
              <li><span className="text-zinc-300">@taiinet/core</span> — Events, Negentropy, Wire</li>
              <li><span className="text-zinc-300">@taiinet/crypto</span> — AEAD, SealedBox, SFrame</li>
              <li><span className="text-zinc-300">@taiinet/rbac</span> — Causal roles &amp; overrides</li>
              <li><span className="text-zinc-300">@taiinet/media</span> — Daisy-chain Stage engine</li>
              <li><span className="text-zinc-300">@taiinet/mesh</span> — WebRTC, PEX, Dandelion++</li>
              <li><span className="text-zinc-300">@taiinet/vercel</span> — Rolling cache &amp; breakers</li>
            </ul>
          </div>
        </aside>

        {/* Right Documentation Content */}
        <article
          data-testid="docs-content"
          className="lg:col-span-9 border border-zinc-800 bg-[#0e0e11] p-6 sm:p-8 space-y-8"
        >
          {activeSection === "getting-started" && (
            <div className="space-y-6">
              <header className="space-y-2 border-b border-zinc-800 pb-5">
                <div className="font-mono text-[10px] uppercase tracking-widest text-emerald-400">
                  Chapter 01 // Getting Started
                </div>
                <h2 className="text-xl sm:text-2xl font-semibold text-zinc-100">
                  Drop-in decentralized database in 5 minutes
                </h2>
                <p className="text-xs sm:text-sm text-zinc-400 leading-relaxed">
                  TaiiNet runs an Ed25519-verified event log and reactive materialized view
                  directly inside every user&apos;s browser (IndexedDB) or Bun/Node process (SQLite).
                  Peers gossip live events and reconcile missed deltas over WebRTC DataChannels,
                  with automatic WebSocket / Vercel HTTP fallback for strict NATs.
                </p>
              </header>

              <div className="space-y-2">
                <h3 className="text-sm font-semibold text-zinc-100">
                  1. Install the SDK
                </h3>
                <CodeBlock code={INSTALL_CODE} language="bash" filename="terminal" />
              </div>

              <div className="space-y-2">
                <h3 className="text-sm font-semibold text-zinc-100">
                  2. Define your schema, connect &amp; watch live queries
                </h3>
                <CodeBlock
                  code={QUICKSTART_CODE}
                  language="typescript"
                  filename="src/lib/taiinet.ts"
                  testId="docs-quickstart-code"
                />
              </div>

              <div className="space-y-2">
                <h3 className="text-sm font-semibold text-zinc-100">
                  3. Optional: 3-line Vercel serverless adapter
                </h3>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  Drop one App Router file into Next.js to get instant zero-config signaling,
                  rolling-window persistence (Upstash Redis / Vercel Blob with automatic quota
                  circuit breakers), and strict-NAT fallback — while hibernating HTTP polling to{" "}
                  <strong className="text-zinc-200">0 req/min</strong> once WebRTC peers connect.
                </p>
                <CodeBlock
                  code={VERCEL_ROUTE_CODE}
                  language="typescript"
                  filename="app/api/taiinet/[...path]/route.ts"
                />
              </div>

              <MeshTopologyDiagram />
            </div>
          )}

          {activeSection === "data-model" && (
            <div className="space-y-6">
              <header className="space-y-2 border-b border-zinc-800 pb-5">
                <div className="font-mono text-[10px] uppercase tracking-widest text-emerald-400">
                  Chapter 02 // Data Model, Validation &amp; Unified Threads
                </div>
                <h2 className="text-xl sm:text-2xl font-semibold text-zinc-100">
                  Immutable signed events + reactive materialized views
                </h2>
                <p className="text-xs sm:text-sm text-zinc-400 leading-relaxed">
                  Every mutation is an RFC 8785 canonical JSON event hashed with SHA-256 and
                  signed with Ed25519. Security is enforced by{" "}
                  <strong className="text-zinc-200">omission</strong>: honest nodes validate
                  ownership, schema predicates, and <code className="text-emerald-300">customValidate</code>{" "}
                  before storing or relaying any event.
                </p>
              </header>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-px bg-zinc-800 border border-zinc-800">
                <div className="bg-[#09090b] p-4 space-y-1.5">
                  <div className="font-mono text-[11px] text-emerald-400">mode: &quot;lww&quot;</div>
                  <div className="text-xs font-semibold text-zinc-100">Per-Field LWW Entities</div>
                  <p className="text-[11px] text-zinc-400 leading-relaxed">
                    Mutable documents (profiles, posts, messages) with deterministic per-field
                    timestamps and sticky delete tombstones.
                  </p>
                </div>
                <div className="bg-[#09090b] p-4 space-y-1.5">
                  <div className="font-mono text-[11px] text-emerald-400">mode: &quot;set&quot;</div>
                  <div className="text-xs font-semibold text-zinc-100">Idempotent Sets</div>
                  <p className="text-[11px] text-zinc-400 leading-relaxed">
                    Likes, reposts, and follows keyed by <code className="text-zinc-300">uniqueBy</code>.
                    Delivered 5 times → counted exactly once.
                  </p>
                </div>
                <div className="bg-[#09090b] p-4 space-y-1.5">
                  <div className="font-mono text-[11px] text-emerald-400">mode: &quot;log&quot;</div>
                  <div className="text-xs font-semibold text-zinc-100">Append-Only Logs</div>
                  <p className="text-[11px] text-zinc-400 leading-relaxed">
                    Governance actions and blind-seeded encrypted envelopes processed by causal
                    reducers in deterministic total order.
                  </p>
                </div>
              </div>

              <div className="space-y-2">
                <h3 className="text-sm font-semibold text-zinc-100">
                  Unified Tweets &amp; Chat Threads + Context-Preserving Tombstones
                </h3>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  Tweets and Server Channel messages are the exact same core entity with different
                  views. Every reply anchors to <code className="text-zinc-200">replyTo</code> and{" "}
                  <code className="text-zinc-200">threadId</code>. When an author or moderator
                  deletes a message that already has replies, querying with{" "}
                  <code className="text-emerald-300">includeDeleted: true</code> renders an
                  immutable <strong className="text-zinc-200">&quot;Message deleted&quot;</strong>{" "}
                  tombstone so nobody can delete a prompt to make replies look like answers to a
                  different message above it.
                </p>
                <CodeBlock
                  code={UNIFIED_THREAD_CODE}
                  language="typescript"
                  filename="src/lib/threads.ts"
                />
              </div>

              <div className="space-y-2">
                <h3 className="text-sm font-semibold text-zinc-100">
                  Content-Addressed Binary Blobs (Images, Video &amp; Files)
                </h3>
                <CodeBlock
                  code={BLOB_CODE}
                  language="typescript"
                  filename="src/lib/blobs.ts"
                />
              </div>
            </div>
          )}

          {activeSection === "routing-sync" && (
            <div className="space-y-6">
              <header className="space-y-2 border-b border-zinc-800 pb-5">
                <div className="font-mono text-[10px] uppercase tracking-widest text-emerald-400">
                  Chapter 03 // Indexed Routing, Negentropy &amp; Anti-Censorship
                </div>
                <h2 className="text-xl sm:text-2xl font-semibold text-zinc-100">
                  Deterministic routing with zero global firehose
                </h2>
                <p className="text-xs sm:text-sm text-zinc-400 leading-relaxed">
                  Publishers fan events out to deterministic index topics (like secondary database
                  indexes). Orthogonal queries (<code className="text-zinc-200">@bob</code> vs{" "}
                  <code className="text-zinc-200">#rust</code>) never miss messages and never force
                  any node to drink a global firehose.
                </p>
              </header>

              <IndexRoutingDiagram />

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="border border-zinc-800 bg-[#09090b] p-4 space-y-2">
                  <div className="inline-flex items-center gap-1.5 font-mono text-[11px] text-emerald-400">
                    <Layers className="h-3.5 w-3.5" /> Negentropy Set Reconciliation
                  </div>
                  <p className="text-xs text-zinc-400 leading-relaxed">
                    When two peers reconnect after being offline, they run a binary Merkle-range
                    fingerprint exchange (<code className="text-zinc-300">NegOpen</code> /{" "}
                    <code className="text-zinc-300">NegMsg</code>). Reconciling 5 missing events out
                    of 10,000 transfers <strong className="text-zinc-200">&lt;2%</strong> of the
                    dataset in under 150ms.
                  </p>
                </div>

                <div className="border border-zinc-800 bg-[#09090b] p-4 space-y-2">
                  <div className="inline-flex items-center gap-1.5 font-mono text-[11px] text-amber-400">
                    <ShieldCheck className="h-3.5 w-3.5" /> Causal Hash-Chain Omission Healing
                  </div>
                  <p className="text-xs text-zinc-400 leading-relaxed">
                    New events automatically embed up to 4 recent parent event IDs in{" "}
                    <code className="text-zinc-300">prev</code>. If a censoring peer selectively
                    drops message #41 while forwarding #42, honest peers immediately detect the
                    missing parent hash and fetch #41 from other connected links.
                  </p>
                </div>
              </div>
            </div>
          )}

          {activeSection === "encrypted-spaces" && (
            <div className="space-y-6">
              <header className="space-y-2 border-b border-zinc-800 pb-5">
                <div className="font-mono text-[10px] uppercase tracking-widest text-emerald-400">
                  Chapter 04 // Encrypted Spaces, Blind Seeding &amp; Causal RBAC
                </div>
                <h2 className="text-xl sm:text-2xl font-semibold text-zinc-100">
                  Zero-metadata private servers &amp; deterministic governance
                </h2>
                <p className="text-xs sm:text-sm text-zinc-400 leading-relaxed">
                  Private Servers, 1:1 DMs, and Encrypted Group Chats encrypt inner signed{" "}
                  <code className="text-zinc-200">TaiiEvent</code> records with XChaCha20-Poly1305
                  and wrap them in fresh throwaway outer keypairs (<code className="text-emerald-300">anonymousOuter: true</code>).
                  Untrusted relays blind-seed opaque <code className="text-zinc-200">enc:&lt;hash&gt;</code>{" "}
                  blobs without ever seeing message text, channel names, or who posted.
                </p>
              </header>

              <BlindSeedingDiagram />

              <div className="space-y-2">
                <h3 className="text-sm font-semibold text-zinc-100">
                  Epoch Key Rotation &amp; Cryptographic History Gating
                </h3>
                <CodeBlock
                  code={E2EE_SPACE_CODE}
                  language="typescript"
                  filename="src/lib/private-space.ts"
                />
              </div>

              <div className="space-y-2">
                <h3 className="text-sm font-semibold text-zinc-100">
                  Deterministic Causal RBAC (Discord-Compatible Permissions)
                </h3>
                <CodeBlock
                  code={RBAC_CODE}
                  language="typescript"
                  filename="src/lib/rbac.ts"
                />
              </div>
            </div>
          )}

          {activeSection === "mesh-media" && (
            <div className="space-y-6">
              <header className="space-y-2 border-b border-zinc-800 pb-5">
                <div className="font-mono text-[10px] uppercase tracking-widest text-emerald-400">
                  Chapter 05 // WebRTC Mesh, IP Privacy &amp; Broadcast Stages
                </div>
                <h2 className="text-xl sm:text-2xl font-semibold text-zinc-100">
                  Daisy-chain live streaming &amp; honest network-layer privacy
                </h2>
                <p className="text-xs sm:text-sm text-zinc-400 leading-relaxed">
                  TaiiNet&apos;s <code className="text-zinc-200">StageMediaEngine</code> caps
                  speaker upload fan-out at ≤3–4 peers while high-uplink audience members
                  automatically form Tier-1/Tier-2 WebRTC relays. Real-time RTP monitoring demotes
                  stalling relays and self-heals the tree within seconds.
                </p>
              </header>

              <div
                data-keep-dark="true"
                className="border border-zinc-800 bg-[#09090b] overflow-hidden"
              >
                <img
                  src="/docs/broadcast-tree.jpg"
                  alt="Hierarchical daisy-chain P2P broadcast tree visualization"
                  className="w-full max-h-[260px] object-cover"
                />
                <div className="border-t border-zinc-800 px-4 py-2 font-mono text-[10px] text-zinc-400 flex items-center justify-between">
                  <span>UPLINK-REWARDING DAISY-CHAIN BROADCAST ARCHITECTURE</span>
                  <span className="text-emerald-400">O(1) SPEAKER UPLOAD</span>
                </div>
              </div>

              <BroadcastTreeDiagram />

              <div className="space-y-2">
                <h3 className="text-sm font-semibold text-zinc-100">
                  IP Privacy Modes, Dandelion++ &amp; SFrame E2EE Media
                </h3>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  Every WebRTC peer advertises a random ephemeral session key in{" "}
                  <code className="text-zinc-200">Hello</code> (never permanent{" "}
                  <code className="text-zinc-200">identity.pubkey</code>) and diffuses writes via
                  Dandelion++ stem hops. For strict IP-address hiding, pass{" "}
                  <code className="text-emerald-300">privacyMode: &quot;relay-only&quot;</code> to
                  disable direct WebRTC host/STUN ICE and public WebTorrent trackers.
                </p>
                <CodeBlock
                  code={STAGE_PRIVACY_CODE}
                  language="typescript"
                  filename="src/lib/stage.ts"
                />
              </div>
            </div>
          )}

          {activeSection === "hosting-vercel" && (
            <div className="space-y-6">
              <header className="space-y-2 border-b border-zinc-800 pb-5">
                <div className="font-mono text-[10px] uppercase tracking-widest text-emerald-400">
                  Chapter 06 // Self-Hosting, Rolling Windows &amp; Vercel Free Tier
                </div>
                <h2 className="text-xl sm:text-2xl font-semibold text-zinc-100">
                  Survive viral traffic spikes on free infrastructure
                </h2>
                <p className="text-xs sm:text-sm text-zinc-400 leading-relaxed">
                  Central caches only need to hold a bounded rolling window (e.g., 2,500 recent
                  events + 256 MB blobs). Once a browser joins the WebRTC mesh, HTTP polling
                  hibernates to <strong className="text-zinc-200">0 calls/min</strong>, and if
                  Upstash Redis or Vercel Blob hits a free-tier quota cap (<code className="text-zinc-200">429</code>/<code className="text-zinc-200">403</code>),
                  built-in circuit breakers seamlessly degrade to bounded in-memory mode (HTTP 200 OK)
                  instead of crashing.
                </p>
              </header>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-px bg-zinc-800 border border-zinc-800 font-mono">
                <div className="bg-[#09090b] p-4 space-y-1">
                  <div className="text-[10px] uppercase text-zinc-500">Steady-State HTTP Poll</div>
                  <div className="text-xl font-semibold text-emerald-400">0 req/min</div>
                  <div className="text-[10px] text-zinc-500">Hibernates over WebRTC</div>
                </div>
                <div className="bg-[#09090b] p-4 space-y-1">
                  <div className="text-[10px] uppercase text-zinc-500">Quota Exhaustion</div>
                  <div className="text-xl font-semibold text-zinc-100">200 OK</div>
                  <div className="text-[10px] text-zinc-500">Auto memory circuit breaker</div>
                </div>
                <div className="bg-[#09090b] p-4 space-y-1">
                  <div className="text-[10px] uppercase text-zinc-500">Permanent Retention</div>
                  <div className="text-xl font-semibold text-sky-400">Community Pins</div>
                  <div className="text-[10px] text-zinc-500">Any user can seed slices</div>
                </div>
              </div>

              <div className="space-y-2">
                <h3 className="text-sm font-semibold text-zinc-100">
                  Run a Persistent Community / Personal Seeder Node
                </h3>
                <CodeBlock
                  code={SEEDER_CLI_CODE}
                  language="bash"
                  filename="terminal"
                />
              </div>

              <div className="border border-zinc-800 bg-[#09090b] p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="text-xs font-semibold text-zinc-100 inline-flex items-center gap-1.5">
                    <Server className="h-3.5 w-3.5 text-emerald-400" />
                    Generate a pre-filled systemd command for your identity
                  </div>
                  <div className="text-[11px] text-zinc-400">
                    Open Hosting &amp; Nodes to configure your browser storage window and copy a
                    1-click seeder setup command.
                  </div>
                </div>
                <button
                  type="button"
                  onClick={onGoToHosting}
                  className="inline-flex items-center gap-1.5 bg-zinc-100 px-3.5 py-1.5 font-mono text-xs font-semibold text-zinc-950 hover:bg-white"
                >
                  Open Hosting &amp; Nodes <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}

          {/* Footer Next Chapter / Live Demo Nav */}
          <div className="pt-5 border-t border-zinc-800 flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              onClick={onGoToFeed}
              className="font-mono text-xs text-zinc-400 hover:text-zinc-100 transition"
            >
              ← Back to Live Network
            </button>
            {nextSection ? (
              <button
                type="button"
                onClick={() => setActiveSection(nextSection.id)}
                className="inline-flex items-center gap-1.5 border border-zinc-700 bg-zinc-900 px-3.5 py-1.5 font-mono text-xs text-zinc-100 hover:border-zinc-500 transition"
              >
                Next: {nextSection.num} {nextSection.label}
                <ArrowRight className="h-3.5 w-3.5 text-emerald-400" />
              </button>
            ) : (
              <button
                type="button"
                onClick={onGoToSkills}
                className="inline-flex items-center gap-1.5 bg-zinc-100 px-3.5 py-1.5 font-mono text-xs font-semibold text-zinc-950 hover:bg-white transition"
              >
                <KeyRound className="h-3.5 w-3.5" /> Install Agent Skills
              </button>
            )}
          </div>
        </article>
      </div>
    </div>
  );
}

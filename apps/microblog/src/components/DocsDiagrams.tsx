"use client";

import React from "react";

/**
 * Crisp Mermaid-style vector architecture diagrams for TaiiNet Developer Docs.
 * Rendered inline as accessible, high-DPI SVG with zero external CDN dependencies.
 */

export function MeshTopologyDiagram() {
  return (
    <div
      data-keep-dark="true"
      className="border border-zinc-800 bg-[#09090b] p-4 overflow-x-auto"
    >
      <div className="font-mono text-[10px] uppercase tracking-widest text-zinc-500 mb-3">
        Diagram 01 // Hybrid Mesh, PEX Signaling &amp; Vercel Free-Tier Hibernation
      </div>
      <svg
        viewBox="0 0 820 310"
        className="w-full min-w-[620px] h-auto"
        role="img"
        aria-label="TaiiNet Hybrid WebRTC Mesh and Serverless Signaling Topology"
      >
        <defs>
          <marker
            id="arrow-emerald"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#34d399" />
          </marker>
          <marker
            id="arrow-slate"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#71717a" />
          </marker>
          <marker
            id="arrow-amber"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#fbbf24" />
          </marker>
        </defs>

        {/* Browser Peer A */}
        <rect x="20" y="26" width="190" height="82" fill="#0e0e11" stroke="#34d399" strokeWidth="1.5" />
        <text x="34" y="50" fill="#34d399" fontSize="10" fontFamily="monospace">BROWSER NODE A</text>
        <text x="34" y="69" fill="#f4f4f5" fontSize="12" fontWeight="600" fontFamily="sans-serif">IndexedDB + MeshNode</text>
        <text x="34" y="88" fill="#a1a1aa" fontSize="10" fontFamily="monospace">Ed25519 · Dandelion++</text>

        {/* Browser Peer B */}
        <rect x="315" y="26" width="190" height="82" fill="#0e0e11" stroke="#34d399" strokeWidth="1.5" />
        <text x="329" y="50" fill="#34d399" fontSize="10" fontFamily="monospace">BROWSER NODE B</text>
        <text x="329" y="69" fill="#f4f4f5" fontSize="12" fontWeight="600" fontFamily="sans-serif">IndexedDB + MeshNode</text>
        <text x="329" y="88" fill="#a1a1aa" fontSize="10" fontFamily="monospace">PEX Introducer · Blobs</text>

        {/* Browser Peer C */}
        <rect x="610" y="26" width="190" height="82" fill="#0e0e11" stroke="#34d399" strokeWidth="1.5" />
        <text x="624" y="50" fill="#34d399" fontSize="10" fontFamily="monospace">BROWSER NODE C</text>
        <text x="624" y="69" fill="#f4f4f5" fontSize="12" fontWeight="600" fontFamily="sans-serif">IndexedDB + MeshNode</text>
        <text x="624" y="88" fill="#a1a1aa" fontSize="10" fontFamily="monospace">HTTP Poll: 0 req/min</text>

        {/* Direct WebRTC Links */}
        <line x1="210" y1="67" x2="313" y2="67" stroke="#34d399" strokeWidth="2" markerStart="url(#arrow-emerald)" markerEnd="url(#arrow-emerald)" />
        <text x="261" y="56" textAnchor="middle" fill="#34d399" fontSize="9.5" fontFamily="monospace">WebRTC P2P</text>
        <text x="261" y="82" textAnchor="middle" fill="#a1a1aa" fontSize="9" fontFamily="monospace">Negentropy</text>

        <line x1="505" y1="67" x2="608" y2="67" stroke="#34d399" strokeWidth="2" markerStart="url(#arrow-emerald)" markerEnd="url(#arrow-emerald)" />
        <text x="556" y="56" textAnchor="middle" fill="#34d399" fontSize="9.5" fontFamily="monospace">WebRTC P2P</text>
        <text x="556" y="82" textAnchor="middle" fill="#a1a1aa" fontSize="9" fontFamily="monospace">PEX + Blobs</text>

        {/* Curved PEX direct link A <-> C */}
        <path d="M 115 26 Q 410 -12 705 26" fill="none" stroke="#34d399" strokeWidth="1.2" strokeDasharray="4 4" markerStart="url(#arrow-emerald)" markerEnd="url(#arrow-emerald)" />
        <text x="410" y="12" textAnchor="middle" fill="#34d399" fontSize="9" fontFamily="monospace">Peer-Assisted Signaling (A ↔ C via B, zero central signaller)</text>

        {/* Bottom Tier: Infrastructure (Optional / Hibernating) */}
        <rect x="20" y="200" width="235" height="88" fill="#0e0e11" stroke="#3f3f46" strokeWidth="1.5" />
        <text x="34" y="222" fill="#a1a1aa" fontSize="10" fontFamily="monospace">PUBLIC WEBTORRENT TRACKERS</text>
        <text x="34" y="241" fill="#f4f4f5" fontSize="12" fontWeight="600" fontFamily="sans-serif">Zero-Server Bootstrap</text>
        <text x="34" y="259" fill="#a1a1aa" fontSize="10" fontFamily="monospace">SDP Offers/Answers Only</text>
        <text x="34" y="274" fill="#71717a" fontSize="9.5" fontFamily="monospace">0 bytes app data · Disabled in Relay-Only</text>

        <rect x="292" y="200" width="236" height="88" fill="#0e0e11" stroke="#fbbf24" strokeWidth="1.5" />
        <text x="306" y="222" fill="#fbbf24" fontSize="10" fontFamily="monospace">VERCEL /api/taiinet (FREE TIER)</text>
        <text x="306" y="241" fill="#f4f4f5" fontSize="12" fontWeight="600" fontFamily="sans-serif">Rolling Cache + Fallback</text>
        <text x="306" y="259" fill="#a1a1aa" fontSize="10" fontFamily="monospace">Upstash/Blob Circuit Breaker</text>
        <text x="306" y="274" fill="#fbbf24" fontSize="9.5" fontFamily="monospace">Hibernates once WebRTC peers ≥ 1</text>

        <rect x="565" y="200" width="235" height="88" fill="#0e0e11" stroke="#38bdf8" strokeWidth="1.5" />
        <text x="579" y="222" fill="#38bdf8" fontSize="10" fontFamily="monospace">COMMUNITY SQLITE SEEDER</text>
        <text x="579" y="241" fill="#f4f4f5" fontSize="12" fontWeight="600" fontFamily="sans-serif">bunx taiinet serve --pin</text>
        <text x="579" y="259" fill="#a1a1aa" fontSize="10" fontFamily="monospace">Query &amp; Blind-Space Pinning</text>
        <text x="579" y="274" fill="#38bdf8" fontSize="9.5" fontFamily="monospace">Permanent history beyond free caps</text>

        {/* Vertical connectors */}
        <line x1="115" y1="108" x2="115" y2="198" stroke="#71717a" strokeWidth="1.2" strokeDasharray="3 3" markerEnd="url(#arrow-slate)" />
        <text x="122" y="156" fill="#71717a" fontSize="9" fontFamily="monospace">Initial ICE</text>

        <line x1="410" y1="108" x2="410" y2="198" stroke="#fbbf24" strokeWidth="1.2" strokeDasharray="3 3" markerEnd="url(#arrow-amber)" />
        <text x="418" y="150" fill="#fbbf24" fontSize="9" fontFamily="monospace">Strict-NAT</text>
        <text x="418" y="163" fill="#fbbf24" fontSize="9" fontFamily="monospace">Fallback</text>

        <line x1="705" y1="108" x2="705" y2="198" stroke="#38bdf8" strokeWidth="1.5" markerStart="url(#arrow-slate)" markerEnd="url(#arrow-slate)" />
        <text x="712" y="156" fill="#38bdf8" fontSize="9" fontFamily="monospace">WS Sync</text>
      </svg>
    </div>
  );
}

export function IndexRoutingDiagram() {
  return (
    <div
      data-keep-dark="true"
      className="border border-zinc-800 bg-[#09090b] p-4 overflow-x-auto"
    >
      <div className="font-mono text-[10px] uppercase tracking-widest text-zinc-500 mb-3">
        Diagram 02 // Publisher-Side Index Fan-Out &amp; Causal Hash-Chain Healing
      </div>
      <svg
        viewBox="0 0 820 260"
        className="w-full min-w-[620px] h-auto"
        role="img"
        aria-label="Publisher-side index fan-out diagram"
      >
        <defs>
          <marker id="arr2" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#34d399" />
          </marker>
        </defs>

        {/* Publisher */}
        <rect x="20" y="68" width="215" height="118" fill="#0e0e11" stroke="#34d399" strokeWidth="1.5" />
        <text x="34" y="90" fill="#34d399" fontSize="10" fontFamily="monospace">SIGNED EVENT (Ed25519)</text>
        <text x="34" y="110" fill="#f4f4f5" fontSize="11" fontFamily="monospace">author: &quot;bob&quot;</text>
        <text x="34" y="128" fill="#f4f4f5" fontSize="11" fontFamily="monospace">tags: [&quot;rust&quot;, &quot;p2p&quot;]</text>
        <text x="34" y="146" fill="#38bdf8" fontSize="10.5" fontFamily="monospace">prev: [&lt;parentId&gt;]</text>
        <text x="34" y="168" fill="#71717a" fontSize="9.5" fontFamily="monospace">Zero global firehose required</text>

        {/* Deterministic Topic Fan-Out */}
        <rect x="295" y="20" width="220" height="52" fill="#0e0e11" stroke="#52525b" />
        <text x="310" y="42" fill="#34d399" fontSize="10.5" fontFamily="monospace">idx:posts:author:bob</text>
        <text x="310" y="59" fill="#a1a1aa" fontSize="9.5" fontFamily="monospace">Deterministic author index</text>

        <rect x="295" y="100" width="220" height="52" fill="#0e0e11" stroke="#52525b" />
        <text x="310" y="122" fill="#34d399" fontSize="10.5" fontFamily="monospace">idx:posts:tags:rust</text>
        <text x="310" y="139" fill="#a1a1aa" fontSize="9.5" fontFamily="monospace">Deterministic tag index</text>

        <rect x="295" y="180" width="220" height="52" fill="#0e0e11" stroke="#52525b" />
        <text x="310" y="202" fill="#34d399" fontSize="10.5" fontFamily="monospace">idx:posts:tags:p2p</text>
        <text x="310" y="219" fill="#a1a1aa" fontSize="9.5" fontFamily="monospace">Deterministic tag index</text>

        {/* Orthogonal Subscribers */}
        <rect x="575" y="20" width="225" height="52" fill="#0e0e11" stroke="#38bdf8" />
        <text x="589" y="42" fill="#f4f4f5" fontSize="11" fontWeight="600" fontFamily="sans-serif">Follower of @bob</text>
        <text x="589" y="59" fill="#38bdf8" fontSize="9.5" fontFamily="monospace">watch(&#123; author: &quot;bob&quot; &#125;)</text>

        <rect x="575" y="100" width="225" height="52" fill="#0e0e11" stroke="#38bdf8" />
        <text x="589" y="122" fill="#f4f4f5" fontSize="11" fontWeight="600" fontFamily="sans-serif">#rust Community Seeder</text>
        <text x="589" y="139" fill="#38bdf8" fontSize="9.5" fontFamily="monospace">--pin idx:posts:tags:rust</text>

        <rect x="575" y="180" width="225" height="52" fill="#0e0e11" stroke="#fbbf24" />
        <text x="589" y="202" fill="#f4f4f5" fontSize="11" fontWeight="600" fontFamily="sans-serif">Omission Auto-Heal</text>
        <text x="589" y="219" fill="#fbbf24" fontSize="9.5" fontFamily="monospace">Missing prev → FetchEvents</text>

        {/* Arrows */}
        <line x1="235" y1="102" x2="292" y2="48" stroke="#34d399" strokeWidth="1.5" markerEnd="url(#arr2)" />
        <line x1="235" y1="126" x2="292" y2="126" stroke="#34d399" strokeWidth="1.5" markerEnd="url(#arr2)" />
        <line x1="235" y1="152" x2="292" y2="204" stroke="#34d399" strokeWidth="1.5" markerEnd="url(#arr2)" />

        <line x1="515" y1="46" x2="572" y2="46" stroke="#34d399" strokeWidth="1.5" markerEnd="url(#arr2)" />
        <line x1="515" y1="126" x2="572" y2="126" stroke="#34d399" strokeWidth="1.5" markerEnd="url(#arr2)" />
        <line x1="515" y1="206" x2="572" y2="206" stroke="#34d399" strokeWidth="1.5" markerEnd="url(#arr2)" />
      </svg>
    </div>
  );
}

export function BlindSeedingDiagram() {
  return (
    <div
      data-keep-dark="true"
      className="border border-zinc-800 bg-[#09090b] p-4 overflow-x-auto"
    >
      <div className="font-mono text-[10px] uppercase tracking-widest text-zinc-500 mb-3">
        Diagram 03 // Zero-Metadata Blind Seeding &amp; Epoch Key Rotation Pipeline
      </div>
      <svg
        viewBox="0 0 820 215"
        className="w-full min-w-[620px] h-auto"
        role="img"
        aria-label="Blind seeding and epoch key rotation encryption pipeline"
      >
        <defs>
          <marker id="arr3" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#34d399" />
          </marker>
        </defs>

        {/* Step 1 */}
        <rect x="15" y="34" width="175" height="135" fill="#0e0e11" stroke="#34d399" strokeWidth="1.5" />
        <text x="27" y="56" fill="#34d399" fontSize="9.5" fontFamily="monospace">1. INNER EVENT</text>
        <text x="27" y="78" fill="#f4f4f5" fontSize="11" fontWeight="600" fontFamily="sans-serif">Signed by Alice</text>
        <text x="27" y="100" fill="#a1a1aa" fontSize="10" fontFamily="monospace">pubkey: alice</text>
        <text x="27" y="117" fill="#a1a1aa" fontSize="10" fontFamily="monospace">sig: Ed25519(...)</text>
        <text x="27" y="134" fill="#a1a1aa" fontSize="10" fontFamily="monospace">payload: &#123; text &#125;</text>
        <text x="27" y="155" fill="#34d399" fontSize="9" fontFamily="monospace">Verified on decrypt</text>

        {/* Step 2 */}
        <rect x="220" y="34" width="178" height="135" fill="#0e0e11" stroke="#38bdf8" strokeWidth="1.5" />
        <text x="232" y="56" fill="#38bdf8" fontSize="9.5" fontFamily="monospace">2. AEAD SEAL</text>
        <text x="232" y="78" fill="#f4f4f5" fontSize="11" fontWeight="600" fontFamily="sans-serif">XChaCha20-Poly1305</text>
        <text x="232" y="100" fill="#a1a1aa" fontSize="10" fontFamily="monospace">key: EpochKey[E]</text>
        <text x="232" y="117" fill="#a1a1aa" fontSize="10" fontFamily="monospace">AAD: topicId:E</text>
        <text x="232" y="134" fill="#a1a1aa" fontSize="10" fontFamily="monospace">outerKey: throwaway</text>
        <text x="232" y="155" fill="#38bdf8" fontSize="9" fontFamily="monospace">Kick rotates E → E+1</text>

        {/* Step 3 */}
        <rect x="428" y="34" width="175" height="135" fill="#0e0e11" stroke="#71717a" strokeWidth="1.5" strokeDasharray="4 3" />
        <text x="440" y="56" fill="#a1a1aa" fontSize="9.5" fontFamily="monospace">3. BLIND SEEDER</text>
        <text x="440" y="78" fill="#f4f4f5" fontSize="11" fontWeight="600" fontFamily="sans-serif">Sees Opaque Blob</text>
        <text x="440" y="100" fill="#71717a" fontSize="10" fontFamily="monospace">topic: enc:9f3a...</text>
        <text x="440" y="117" fill="#71717a" fontSize="10" fontFamily="monospace">author: random key</text>
        <text x="440" y="134" fill="#71717a" fontSize="10" fontFamily="monospace">content: ciphertext</text>
        <text x="440" y="155" fill="#fbbf24" fontSize="9" fontFamily="monospace">0 metadata leaked!</text>

        {/* Step 4 */}
        <rect x="633" y="34" width="172" height="135" fill="#0e0e11" stroke="#34d399" strokeWidth="1.5" />
        <text x="645" y="56" fill="#34d399" fontSize="9.5" fontFamily="monospace">4. MEMBER CLIENT</text>
        <text x="645" y="78" fill="#f4f4f5" fontSize="11" fontWeight="600" fontFamily="sans-serif">Decrypt &amp; Reduce</text>
        <text x="645" y="100" fill="#a1a1aa" fontSize="10" fontFamily="monospace">1. Verify AEAD tag</text>
        <text x="645" y="117" fill="#a1a1aa" fontSize="10" fontFamily="monospace">2. Verify Ed25519</text>
        <text x="645" y="134" fill="#a1a1aa" fontSize="10" fontFamily="monospace">3. Apply Causal RBAC</text>
        <text x="645" y="155" fill="#34d399" fontSize="9" fontFamily="monospace">Local full-text index</text>

        <line x1="190" y1="102" x2="217" y2="102" stroke="#34d399" strokeWidth="1.5" markerEnd="url(#arr3)" />
        <line x1="398" y1="102" x2="425" y2="102" stroke="#34d399" strokeWidth="1.5" markerEnd="url(#arr3)" />
        <line x1="603" y1="102" x2="630" y2="102" stroke="#34d399" strokeWidth="1.5" markerEnd="url(#arr3)" />
      </svg>
    </div>
  );
}

export function BroadcastTreeDiagram() {
  return (
    <div
      data-keep-dark="true"
      className="border border-zinc-800 bg-[#09090b] p-4 overflow-x-auto"
    >
      <div className="font-mono text-[10px] uppercase tracking-widest text-zinc-500 mb-3">
        Diagram 04 // Uplink-Aware Daisy-Chain P2P Stage Broadcast Tree (Constant Speaker Fan-Out)
      </div>
      <svg
        viewBox="0 0 820 270"
        className="w-full min-w-[620px] h-auto"
        role="img"
        aria-label="Daisy-chain P2P broadcast tree topology"
      >
        <defs>
          <marker id="arr4" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#34d399" />
          </marker>
        </defs>

        {/* Tier 0 Speaker */}
        <rect x="300" y="14" width="220" height="54" fill="#0e0e11" stroke="#34d399" strokeWidth="2" />
        <text x="410" y="34" textAnchor="middle" fill="#34d399" fontSize="10" fontFamily="monospace">TIER 0 · SPEAKER (FAN-OUT ≤ 3)</text>
        <text x="410" y="53" textAnchor="middle" fill="#f4f4f5" fontSize="11.5" fontWeight="600" fontFamily="sans-serif">Webcam / Screen / Audio · SFrame E2EE</text>

        {/* Tier 1 High-Uplink Relays */}
        {[
          { x: 60, label: "TIER 1 RELAY A", sub: "High Uplink · Lowest Latency" },
          { x: 310, label: "TIER 1 RELAY B", sub: "High Uplink · Auto-Monitored" },
          { x: 560, label: "TIER 1 RELAY C", sub: "High Uplink · Self-Healing" },
        ].map((n) => (
          <g key={n.label}>
            <rect x={n.x} y="112" width="200" height="52" fill="#0e0e11" stroke="#38bdf8" strokeWidth="1.5" />
            <text x={n.x + 100} y="132" textAnchor="middle" fill="#38bdf8" fontSize="10" fontFamily="monospace">{n.label}</text>
            <text x={n.x + 100} y="150" textAnchor="middle" fill="#a1a1aa" fontSize="9.5" fontFamily="monospace">{n.sub}</text>
            <line x1="410" y1="68" x2={n.x + 100} y2="110" stroke="#34d399" strokeWidth="1.6" markerEnd="url(#arr4)" />
          </g>
        ))}

        {/* Tier 2 / Leaf Viewers */}
        {[20, 145, 270, 395, 520, 645].map((x, idx) => {
          const parentX = idx < 2 ? 160 : idx < 4 ? 410 : 660;
          return (
            <g key={x}>
              <rect x={x} y="208" width="115" height="44" fill="#0e0e11" stroke="#52525b" />
              <text x={x + 57} y="226" textAnchor="middle" fill="#f4f4f5" fontSize="10" fontFamily="monospace">VIEWER #{idx + 1}</text>
              <text x={x + 57} y="242" textAnchor="middle" fill="#71717a" fontSize="9" fontFamily="monospace">
                {idx % 2 === 0 ? "Tier-2 Relay" : "Leaf (0 upload)"}
              </text>
              <line x1={parentX} y1="164" x2={x + 57} y2="206" stroke="#34d399" strokeWidth="1.2" markerEnd="url(#arr4)" />
            </g>
          );
        })}
      </svg>
    </div>
  );
}

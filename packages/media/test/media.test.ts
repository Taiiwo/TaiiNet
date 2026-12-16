import { describe, expect, test } from "bun:test";
import { computeDaisyChainTree, type StageParticipantInfo } from "../src/index.ts";

describe("packages/media (Daisy-Chained P2P Broadcast Tree)", () => {
  test("P3-I4: 1 speaker + 50 mixed-uplink viewers -> constant speaker fan-out <= 4, high-uplink promoted to Tier 1, 0 zero-uplink relays", () => {
    const participants: StageParticipantInfo[] = [
      {
        peerId: "broadcaster-0",
        pubkey: "pk-0",
        role: "speaker",
        maxChildren: 4,
        uplinkScore: 1000,
        joinedAt: 1,
      },
    ];

    // 10 high-uplink (cap 4), 25 medium-uplink (cap 2), 15 zero-uplink leaf-only (cap 0)
    for (let i = 1; i <= 10; i++) {
      participants.push({
        peerId: `high-${i}`,
        pubkey: `pk-h-${i}`,
        role: "audience",
        maxChildren: 4,
        uplinkScore: 500 - i,
        joinedAt: 100 + i,
      });
    }
    for (let i = 1; i <= 25; i++) {
      participants.push({
        peerId: `med-${i}`,
        pubkey: `pk-m-${i}`,
        role: "audience",
        maxChildren: 2,
        uplinkScore: 150 - i,
        joinedAt: 200 + i,
      });
    }
    for (let i = 1; i <= 15; i++) {
      participants.push({
        peerId: `leaf-${i}`,
        pubkey: `pk-l-${i}`,
        role: "audience",
        maxChildren: 0,
        uplinkScore: 0,
        joinedAt: 300 + i,
      });
    }

    const tree = computeDaisyChainTree(participants, 4);

    // Broadcaster direct fan-out strictly bounded to <= 4
    expect(tree.childrenByPeer["broadcaster-0"]!.length).toBe(4);
    // All 50 audience viewers placed cleanly with zero orphans
    expect(tree.orphanedPeers.length).toBe(0);
    expect(Object.keys(tree.parentByPeer).length).toBe(50);

    // Top 4 high-uplink peers earned Tier-1 slots (freshest stream!)
    for (const childId of tree.childrenByPeer["broadcaster-0"]!) {
      expect(childId.startsWith("high-")).toBe(true);
      expect(tree.tierByPeer[childId]).toBe(1);
    }

    // Zero-uplink peers NEVER assigned downstream children
    for (let i = 1; i <= 15; i++) {
      expect(tree.childrenByPeer[`leaf-${i}`]!.length).toBe(0);
    }
  });

  test("P3-I5: Mid-stream assassination of 30% of Tier-1/Tier-2 relays heals 100% of surviving viewers deterministically", () => {
    const participants: StageParticipantInfo[] = [
      {
        peerId: "speaker-root",
        pubkey: "pk-root",
        role: "speaker",
        maxChildren: 3,
        uplinkScore: 1000,
        joinedAt: 1,
      },
    ];
    for (let i = 1; i <= 30; i++) {
      participants.push({
        peerId: `peer-${String(i).padStart(2, "0")}`,
        pubkey: `pk-${i}`,
        role: "audience",
        maxChildren: i <= 20 ? 3 : 0,
        uplinkScore: i <= 20 ? 200 - i : 0,
        joinedAt: 10 + i,
      });
    }

    const before = computeDaisyChainTree(participants, 3);
    expect(before.orphanedPeers.length).toBe(0);

    // Kill 30% of active Tier-1 & Tier-2 relay nodes simultaneously
    const relays = Object.entries(before.childrenByPeer)
      .filter(([id, kids]) => id !== "speaker-root" && kids.length > 0)
      .map(([id]) => id);
    const killed = new Set(relays.slice(0, Math.ceil(relays.length * 0.3)));

    const survivors = participants.filter((p) => !killed.has(p.peerId));
    const after = computeDaisyChainTree(survivors, 3);

    expect(after.orphanedPeers.length).toBe(0);
    expect(after.childrenByPeer["speaker-root"]!.length).toBeLessThanOrEqual(3);
    // Every surviving audience peer has a valid surviving parent
    for (const p of survivors) {
      if (p.role === "audience") {
        const parent = after.parentByPeer[p.peerId];
        expect(parent).toBeDefined();
        expect(killed.has(parent!)).toBe(false);
      }
    }
  });
});

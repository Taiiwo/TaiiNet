export type StageRole = "speaker" | "audience";

export interface StageParticipantInfo {
  peerId: string;
  pubkey: string;
  role: StageRole;
  /** Maximum downstream audience peers this node can rebroadcast to (0 = leaf-only) */
  maxChildren: number;
  /** Relative bandwidth/stability score (higher = promoted closer to Tier 0 speakers) */
  uplinkScore: number;
  joinedAt: number;
  handRaised?: boolean;
  micOn?: boolean;
  camOn?: boolean;
  screenOn?: boolean;
  displayName?: string;
}

export interface DaisyChainTopology {
  /** Tier-0 speakers (full-mesh among themselves) */
  speakerIds: string[];
  /** Assigned upstream parent peerId for each audience peer */
  parentByPeer: Record<string, string>;
  /** Assigned downstream child peerIds for each peer (speakers + rebroadcasting audience) */
  childrenByPeer: Record<string, string[]>;
  /** Hop distance from speakers (0 = speaker, 1 = direct from speaker, 2+ = daisy-chained) */
  tierByPeer: Record<string, number>;
  /** Any audience peers that could not be placed because total uplink capacity was 0 */
  orphanedPeers: string[];
}

/**
 * Deterministic, uplink-aware daisy-chained P2P broadcast tree planner.
 *
 * - Speakers sit at Tier 0 and mesh directly with each other.
 * - Audience viewers are sorted by descending `(uplinkScore, maxChildren)` so peers
 *   contributing upload bandwidth earn Tier-1 slots (lowest latency / freshest stream).
 * - Zero-uplink peers (`maxChildren === 0`, e.g. mobile/battery/strict-NAT) are placed
 *   exclusively in leaf slots and never assigned downstream children.
 * - Because the output is a pure deterministic function of participant state, when any
 *   intermediate relay peer leaves, every orphaned child immediately converges on its
 *   replacement parent with zero central coordinator.
 */
export function computeDaisyChainTree(
  participants: StageParticipantInfo[],
  defaultSpeakerFanout = 3,
): DaisyChainTopology {
  const speakers = participants
    .filter((p) => p.role === "speaker")
    .sort((a, b) => (a.peerId < b.peerId ? -1 : a.peerId > b.peerId ? 1 : 0));

  const audience = participants
    .filter((p) => p.role === "audience")
    .sort((a, b) => {
      // High-uplink willing seeders get promoted to earlier tiers!
      const aCap = Math.max(0, a.maxChildren);
      const bCap = Math.max(0, b.maxChildren);
      const aCanRelay = aCap > 0 ? 1 : 0;
      const bCanRelay = bCap > 0 ? 1 : 0;
      if (aCanRelay !== bCanRelay) return bCanRelay - aCanRelay;
      if (a.uplinkScore !== b.uplinkScore) return b.uplinkScore - a.uplinkScore;
      if (aCap !== bCap) return bCap - aCap;
      if (a.joinedAt !== b.joinedAt) return a.joinedAt - b.joinedAt;
      return a.peerId < b.peerId ? -1 : a.peerId > b.peerId ? 1 : 0;
    });

  const speakerIds = speakers.map((s) => s.peerId);
  const parentByPeer: Record<string, string> = {};
  const childrenByPeer: Record<string, string[]> = {};
  const tierByPeer: Record<string, number> = {};
  const orphanedPeers: string[] = [];

  interface ParentSlot {
    peerId: string;
    tier: number;
    remaining: number;
  }

  // BFS queue of nodes with remaining downstream upload slots
  const queue: ParentSlot[] = [];

  for (const s of speakers) {
    tierByPeer[s.peerId] = 0;
    childrenByPeer[s.peerId] = [];
    const cap = Math.max(1, s.maxChildren || defaultSpeakerFanout);
    queue.push({ peerId: s.peerId, tier: 0, remaining: cap });
  }

  for (const viewer of audience) {
    childrenByPeer[viewer.peerId] = [];

    // Pop exhausted parents
    while (queue.length > 0 && queue[0]!.remaining <= 0) {
      queue.shift();
    }

    const parent = queue[0];
    if (!parent) {
      orphanedPeers.push(viewer.peerId);
      continue;
    }

    parentByPeer[viewer.peerId] = parent.peerId;
    childrenByPeer[parent.peerId]!.push(viewer.peerId);
    const viewerTier = parent.tier + 1;
    tierByPeer[viewer.peerId] = viewerTier;
    parent.remaining -= 1;

    // Only peers with >0 upload capacity become eligible parents for deeper tiers
    const viewerCap = Math.max(0, Math.floor(viewer.maxChildren));
    if (viewerCap > 0) {
      queue.push({
        peerId: viewer.peerId,
        tier: viewerTier,
        remaining: viewerCap,
      });
    }
  }

  return {
    speakerIds,
    parentByPeer,
    childrenByPeer,
    tierByPeer,
    orphanedPeers,
  };
}

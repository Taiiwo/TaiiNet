import {
  type NegentropyItem,
  type TaiiEvent,
  verifyEvent,
} from "@taiinet/core";
import { MemoryAdapter } from "@taiinet/storage/memory";
import type { SignalRecord, VercelBackendStore } from "./types.ts";

const PEER_TTL_MS = 45_000;

/**
 * Zero-config in-memory rolling-window store & signaling broker.
 * Lets any TaiiNet project deploy to Vercel immediately with zero external services,
 * upgrading automatically to Upstash Redis when env vars are added.
 */
export class MemoryVercelStore implements VercelBackendStore {
  readonly backend = "memory" as const;
  readonly maxEvents: number;
  private readonly storage: MemoryAdapter;
  private readonly topicPeers = new Map<string, Map<string, number>>();
  private readonly signalInboxes = new Map<string, SignalRecord[]>();
  /** Tracks server-arrival timestamp per event so `/poll?since=` delivers backfilled older events too */
  private readonly receivedLog: { receivedAt: number; event: TaiiEvent }[] = [];

  constructor(maxEvents = 2500) {
    this.maxEvents = maxEvents;
    this.storage = new MemoryAdapter({ maxEvents });
  }

  private pruneExpiredPeers(topic: string, now = Date.now()): Map<string, number> {
    let map = this.topicPeers.get(topic);
    if (!map) {
      map = new Map();
      this.topicPeers.set(topic, map);
      return map;
    }
    for (const [pid, exp] of map.entries()) {
      if (exp < now) map.delete(pid);
    }
    return map;
  }

  async putEvents(
    events: readonly TaiiEvent[],
  ): Promise<{ inserted: number; windowFloor: number }> {
    let inserted = 0;
    const now = Date.now();
    for (const raw of events) {
      const check = verifyEvent(raw);
      if (!check.ok) continue;
      if (await this.storage.putEvent(check.event)) {
        inserted++;
        this.receivedLog.push({ receivedAt: now, event: check.event });
      }
    }
    if (this.receivedLog.length > this.maxEvents) {
      this.receivedLog.splice(0, this.receivedLog.length - this.maxEvents);
    }
    return { inserted, windowFloor: await this.storage.getWindowFloor() };
  }

  async getEventsByIds(ids: readonly string[]): Promise<TaiiEvent[]> {
    return this.storage.getEventsByIds(ids);
  }

  async getTopicNegentropyItems(
    topic: string,
    sinceTs = 0,
  ): Promise<NegentropyItem[]> {
    return this.storage.getTopicNegentropyItems(topic, sinceTs);
  }

  async getRecentTopicEvents(
    topics: readonly string[],
    sinceTs: number,
    limit = 100,
  ): Promise<TaiiEvent[]> {
    const topicSet = new Set(topics);
    const seen = new Set<string>();
    const out: TaiiEvent[] = [];
    for (let i = this.receivedLog.length - 1; i >= 0 && out.length < limit; i--) {
      const entry = this.receivedLog[i]!;
      if (entry.receivedAt < sinceTs) break;
      if (seen.has(entry.event.id)) continue;
      if (
        topicSet.has("*") ||
        entry.event.indexes.some((t) => topicSet.has(t))
      ) {
        seen.add(entry.event.id);
        out.push(entry.event);
      }
    }
    out.reverse();
    return out;
  }

  async getWindowFloor(): Promise<number> {
    return this.storage.getWindowFloor();
  }

  async countEvents(): Promise<number> {
    return this.storage.countEvents();
  }

  async subscribePeer(
    peerId: string,
    topics: readonly string[],
  ): Promise<Record<string, string[]>> {
    const now = Date.now();
    const peerLists: Record<string, string[]> = {};
    for (const topic of topics) {
      const map = this.pruneExpiredPeers(topic, now);
      map.set(peerId, now + PEER_TTL_MS);
      peerLists[topic] = Array.from(map.keys())
        .filter((p) => p !== peerId)
        .slice(0, 16);
    }
    return peerLists;
  }

  async unsubscribePeer(peerId: string, topics: readonly string[]): Promise<void> {
    for (const topic of topics) {
      this.topicPeers.get(topic)?.delete(peerId);
    }
  }

  async getPeerLists(
    peerId: string,
    topics: readonly string[],
  ): Promise<Record<string, string[]>> {
    const now = Date.now();
    const peerLists: Record<string, string[]> = {};
    for (const topic of topics) {
      const map = this.pruneExpiredPeers(topic, now);
      // Refresh caller heartbeat while polling
      map.set(peerId, now + PEER_TTL_MS);
      peerLists[topic] = Array.from(map.keys())
        .filter((p) => p !== peerId)
        .slice(0, 16);
    }
    return peerLists;
  }

  async pushSignal(signal: SignalRecord): Promise<void> {
    const list = this.signalInboxes.get(signal.to) ?? [];
    if (list.length < 64) {
      list.push(signal);
      this.signalInboxes.set(signal.to, list);
    }
  }

  async drainSignals(peerId: string): Promise<SignalRecord[]> {
    const list = this.signalInboxes.get(peerId) ?? [];
    this.signalInboxes.delete(peerId);
    return list;
  }
}

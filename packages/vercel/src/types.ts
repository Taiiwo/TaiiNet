import type { NegentropyItem, TaiiEvent } from "@taiinet/core";

export interface SignalRecord {
  from: string;
  to: string;
  topic: string;
  signal: unknown;
}

export interface RollingStoreStats {
  backend: "upstash" | "memory";
  blobBackend: "vercel-blob" | "upstash" | "memory";
  storedEvents: number;
  maxEvents: number;
  windowFloor: number;
  blobBytes: number;
  maxBlobBytes: number;
  degraded?: boolean;
  degradedReason?: string;
}

export interface BlobBackend {
  readonly kind: "vercel-blob" | "upstash" | "memory";
  readonly maxBlobBytes: number;
  putChunk(hash: string, data: Uint8Array): Promise<boolean>;
  getChunk(hash: string): Promise<Uint8Array | null>;
  getBlobBytes(): Promise<number>;
  isDegraded?(): boolean;
  getDegradedReason?(): string | null;
}

export interface VercelBackendStore {
  readonly backend: "upstash" | "memory";
  readonly maxEvents: number;
  isDegraded?(): boolean;
  getDegradedReason?(): string | null;

  putEvents(events: readonly TaiiEvent[]): Promise<{ inserted: number; windowFloor: number }>;
  getEventsByIds(ids: readonly string[]): Promise<TaiiEvent[]>;
  getTopicNegentropyItems(topic: string, sinceTs?: number): Promise<NegentropyItem[]>;
  getRecentTopicEvents(topics: readonly string[], sinceTs: number, limit?: number): Promise<TaiiEvent[]>;
  getWindowFloor(): Promise<number>;
  countEvents(): Promise<number>;

  subscribePeer(peerId: string, topics: readonly string[]): Promise<Record<string, string[]>>;
  unsubscribePeer(peerId: string, topics: readonly string[]): Promise<void>;
  getPeerLists(peerId: string, topics: readonly string[]): Promise<Record<string, string[]>>;

  pushSignal(signal: SignalRecord): Promise<void>;
  drainSignals(peerId: string): Promise<SignalRecord[]>;
}

import type { NegentropyItem, TaiiEvent } from "@taiinet/core";
import type { BlobBackend, SignalRecord, VercelBackendStore } from "./types.ts";

export interface CircuitBreakerOptions {
  /** Cooldown after transient/network errors before probing primary again (default 5 min) */
  cooldownMs?: number;
  /** Longer cooldown when a 429 / daily quota / monthly limit error is detected (default 15 min) */
  quotaCooldownMs?: number;
  /** Optional clock override for deterministic unit testing */
  now?: () => number;
}

function isQuotaError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes("429") ||
    msg.includes("quota") ||
    msg.includes("max daily") ||
    msg.includes("limit exceeded") ||
    msg.includes("rate limit") ||
    msg.includes("too many requests") ||
    msg.includes("storage limit") ||
    msg.includes("403")
  );
}

function formatError(err: unknown): string {
  if (err instanceof Error) return err.message.slice(0, 160);
  return String(err).slice(0, 160);
}

/**
 * Circuit-breaker wrapper around a primary `VercelBackendStore` (e.g. Upstash Redis)
 * with seamless fallback to a bounded `MemoryVercelStore`.
 *
 * When Upstash hits its free-tier 500k command/month cap (`429` / `ERR max daily request limit`)
 * or experiences an outage, the circuit opens and serves HTTP 200 OK via the in-memory rolling
 * store while reporting `degraded: true` so WebRTC clients automatically offload traffic P2P.
 * Once the cooldown expires, the next request probes the primary to self-heal automatically.
 */
export class ResilientVercelStore implements VercelBackendStore {
  readonly maxEvents: number;
  private readonly primary: VercelBackendStore;
  private readonly fallback: VercelBackendStore;
  private readonly cooldownMs: number;
  private readonly quotaCooldownMs: number;
  private readonly now: () => number;
  private openUntil = 0;
  private lastError: string | null = null;

  constructor(
    primary: VercelBackendStore,
    fallback: VercelBackendStore,
    opts?: CircuitBreakerOptions,
  ) {
    this.primary = primary;
    this.fallback = fallback;
    this.maxEvents = primary.maxEvents;
    this.cooldownMs = opts?.cooldownMs ?? 5 * 60_000;
    this.quotaCooldownMs = opts?.quotaCooldownMs ?? 15 * 60_000;
    this.now = opts?.now ?? (() => Date.now());
  }

  get backend(): "upstash" | "memory" {
    return this.isDegraded() ? this.fallback.backend : this.primary.backend;
  }

  isDegraded(): boolean {
    return this.now() < this.openUntil;
  }

  getDegradedReason(): string | null {
    return this.isDegraded() ? this.lastError : null;
  }

  private trip(err: unknown): void {
    const duration = isQuotaError(err) ? this.quotaCooldownMs : this.cooldownMs;
    this.openUntil = this.now() + duration;
    this.lastError = formatError(err);
  }

  private async run<T>(
    primaryFn: () => Promise<T>,
    fallbackFn: () => Promise<T>,
  ): Promise<T> {
    if (this.isDegraded()) {
      return fallbackFn();
    }
    try {
      const result = await primaryFn();
      if (this.lastError !== null) {
        this.lastError = null;
        this.openUntil = 0;
      }
      return result;
    } catch (err) {
      this.trip(err);
      return fallbackFn();
    }
  }

  putEvents(
    events: readonly TaiiEvent[],
  ): Promise<{ inserted: number; windowFloor: number }> {
    return this.run(
      () => this.primary.putEvents(events),
      () => this.fallback.putEvents(events),
    );
  }

  getEventsByIds(ids: readonly string[]): Promise<TaiiEvent[]> {
    return this.run(
      () => this.primary.getEventsByIds(ids),
      () => this.fallback.getEventsByIds(ids),
    );
  }

  getTopicNegentropyItems(
    topic: string,
    sinceTs?: number,
  ): Promise<NegentropyItem[]> {
    return this.run(
      () => this.primary.getTopicNegentropyItems(topic, sinceTs),
      () => this.fallback.getTopicNegentropyItems(topic, sinceTs),
    );
  }

  getRecentTopicEvents(
    topics: readonly string[],
    sinceTs: number,
    limit?: number,
  ): Promise<TaiiEvent[]> {
    return this.run(
      () => this.primary.getRecentTopicEvents(topics, sinceTs, limit),
      () => this.fallback.getRecentTopicEvents(topics, sinceTs, limit),
    );
  }

  getWindowFloor(): Promise<number> {
    return this.run(
      () => this.primary.getWindowFloor(),
      () => this.fallback.getWindowFloor(),
    );
  }

  countEvents(): Promise<number> {
    return this.run(
      () => this.primary.countEvents(),
      () => this.fallback.countEvents(),
    );
  }

  subscribePeer(
    peerId: string,
    topics: readonly string[],
  ): Promise<Record<string, string[]>> {
    return this.run(
      () => this.primary.subscribePeer(peerId, topics),
      () => this.fallback.subscribePeer(peerId, topics),
    );
  }

  unsubscribePeer(peerId: string, topics: readonly string[]): Promise<void> {
    return this.run(
      () => this.primary.unsubscribePeer(peerId, topics),
      () => this.fallback.unsubscribePeer(peerId, topics),
    );
  }

  getPeerLists(
    peerId: string,
    topics: readonly string[],
  ): Promise<Record<string, string[]>> {
    return this.run(
      () => this.primary.getPeerLists(peerId, topics),
      () => this.fallback.getPeerLists(peerId, topics),
    );
  }

  pushSignal(signal: SignalRecord): Promise<void> {
    return this.run(
      () => this.primary.pushSignal(signal),
      () => this.fallback.pushSignal(signal),
    );
  }

  drainSignals(peerId: string): Promise<SignalRecord[]> {
    return this.run(
      () => this.primary.drainSignals(peerId),
      () => this.fallback.drainSignals(peerId),
    );
  }
}

/**
 * Circuit-breaker wrapper around a primary `BlobBackend` (Vercel Blob or Upstash Blob)
 * with seamless fallback to a bounded `MemoryBlobBackend` if storage quota or rate limits hit.
 */
export class ResilientBlobBackend implements BlobBackend {
  private readonly primary: BlobBackend;
  private readonly fallback: BlobBackend;
  private readonly cooldownMs: number;
  private readonly quotaCooldownMs: number;
  private readonly now: () => number;
  private openUntil = 0;
  private lastError: string | null = null;

  constructor(
    primary: BlobBackend,
    fallback: BlobBackend,
    opts?: CircuitBreakerOptions,
  ) {
    this.primary = primary;
    this.fallback = fallback;
    this.cooldownMs = opts?.cooldownMs ?? 5 * 60_000;
    this.quotaCooldownMs = opts?.quotaCooldownMs ?? 15 * 60_000;
    this.now = opts?.now ?? (() => Date.now());
  }

  get kind(): "vercel-blob" | "upstash" | "memory" {
    return this.isDegraded() ? this.fallback.kind : this.primary.kind;
  }

  get maxBlobBytes(): number {
    return this.isDegraded() ? this.fallback.maxBlobBytes : this.primary.maxBlobBytes;
  }

  isDegraded(): boolean {
    return this.now() < this.openUntil;
  }

  getDegradedReason(): string | null {
    return this.isDegraded() ? this.lastError : null;
  }

  private trip(err: unknown): void {
    const duration = isQuotaError(err) ? this.quotaCooldownMs : this.cooldownMs;
    this.openUntil = this.now() + duration;
    this.lastError = formatError(err);
  }

  private async run<T>(
    primaryFn: () => Promise<T>,
    fallbackFn: () => Promise<T>,
  ): Promise<T> {
    if (this.isDegraded()) {
      return fallbackFn();
    }
    try {
      const result = await primaryFn();
      if (this.lastError !== null) {
        this.lastError = null;
        this.openUntil = 0;
      }
      return result;
    } catch (err) {
      this.trip(err);
      return fallbackFn();
    }
  }

  putChunk(hash: string, data: Uint8Array): Promise<boolean> {
    return this.run(
      () => this.primary.putChunk(hash, data),
      () => this.fallback.putChunk(hash, data),
    );
  }

  getChunk(hash: string): Promise<Uint8Array | null> {
    return this.run(
      () => this.primary.getChunk(hash),
      () => this.fallback.getChunk(hash),
    );
  }

  getBlobBytes(): Promise<number> {
    return this.run(
      () => this.primary.getBlobBytes(),
      () => this.fallback.getBlobBytes(),
    );
  }
}

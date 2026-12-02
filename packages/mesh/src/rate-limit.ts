export class LruSet<T> {
  private readonly map = new Map<T, true>();
  private readonly maxSize: number;

  constructor(maxSize: number) {
    this.maxSize = maxSize;
  }

  has(item: T): boolean {
    if (!this.map.has(item)) return false;
    this.map.delete(item);
    this.map.set(item, true);
    return true;
  }

  add(item: T): void {
    if (this.map.has(item)) {
      this.map.delete(item);
    } else if (this.map.size >= this.maxSize) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) {
        this.map.delete(oldest);
      }
    }
    this.map.set(item, true);
  }

  get size(): number {
    return this.map.size;
  }
}

export interface PeerGuardConfig {
  /** Max frames per second sustained */
  maxMsgsPerSec: number;
  /** Token bucket burst capacity */
  burst: number;
  /** Max bytes per second sustained */
  maxBytesPerSec: number;
  /** Disconnect peer when reputation drops to or below 0 */
  initialScore: number;
}

export const DEFAULT_PEER_GUARD_CONFIG: PeerGuardConfig = {
  maxMsgsPerSec: 120,
  burst: 240,
  maxBytesPerSec: 2 * 1024 * 1024,
  initialScore: 100,
};

interface PeerBucketState {
  msgTokens: number;
  byteTokens: number;
  lastRefillMs: number;
  score: number;
  violations: number;
}

export type GuardDecision = "allow" | "throttle" | "disconnect";

export class PeerGuard {
  private readonly peers = new Map<string, PeerBucketState>();
  private readonly cfg: PeerGuardConfig;

  constructor(cfg?: Partial<PeerGuardConfig>) {
    this.cfg = { ...DEFAULT_PEER_GUARD_CONFIG, ...cfg };
  }

  private getState(peerId: string, now: number): PeerBucketState {
    let state = this.peers.get(peerId);
    if (!state) {
      state = {
        msgTokens: this.cfg.burst,
        byteTokens: this.cfg.maxBytesPerSec,
        lastRefillMs: now,
        score: this.cfg.initialScore,
        violations: 0,
      };
      this.peers.set(peerId, state);
      return state;
    }

    const elapsedSec = Math.max(0, (now - state.lastRefillMs) / 1000);
    if (elapsedSec > 0) {
      state.msgTokens = Math.min(
        this.cfg.burst,
        state.msgTokens + elapsedSec * this.cfg.maxMsgsPerSec,
      );
      state.byteTokens = Math.min(
        this.cfg.maxBytesPerSec,
        state.byteTokens + elapsedSec * this.cfg.maxBytesPerSec,
      );
      state.lastRefillMs = now;
    }
    return state;
  }

  checkFrame(peerId: string, byteLength: number, now = Date.now()): GuardDecision {
    const state = this.getState(peerId, now);
    if (state.score <= 0) return "disconnect";

    if (state.msgTokens < 1 || state.byteTokens < byteLength) {
      state.violations += 1;
      state.score -= 10;
      return state.score <= 0 ? "disconnect" : "throttle";
    }

    state.msgTokens -= 1;
    state.byteTokens -= byteLength;
    return "allow";
  }

  penalize(peerId: string, penalty: number, now = Date.now()): GuardDecision {
    const state = this.getState(peerId, now);
    state.score -= penalty;
    return state.score <= 0 ? "disconnect" : "throttle";
  }

  getScore(peerId: string): number {
    return this.peers.get(peerId)?.score ?? this.cfg.initialScore;
  }

  remove(peerId: string): void {
    this.peers.delete(peerId);
  }
}

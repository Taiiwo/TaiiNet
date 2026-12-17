import {
  canonicalBytes,
  FrameType,
  type Identity,
  sha256Hex,
  signHash,
  type TaiiEvent,
  type WireFrame,
} from "@taiinet/core";
import type { LinkKind, PeerLink } from "./transport.ts";

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(b64, "base64"));
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export interface HttpRelayMeta {
  backend?: string;
  blobBackend?: string;
  windowFloor?: number;
  maxEvents?: number;
  storedEvents?: number;
  degraded?: boolean;
  hibernating?: boolean;
}

/**
 * Serverless-compatible HTTP PeerLink for Vercel / Cloudflare / edge deployments.
 * Bootstraps WebRTC signaling & peer discovery over HTTP, runs stateless Negentropy
 * sync against rolling-window Upstash/KV caches, and transfers content-addressed blobs
 * via `/blobs/<hash>`.
 *
 * Vercel Free-Tier hardening:
 * - Micro-batches Subscribe and Event bursts (40ms window) to cut function invocations.
 * - WebRTC-first hibernation: stops `/poll` completely (0 calls/min) once direct
 *   WebRTC peers are connected and no handshakes are pending; wakes automatically if
 *   all WebRTC peers drop.
 * - Pauses polling while the browser tab is hidden (`visibilitychange`).
 * - Exponential backoff on HTTP 429/5xx quota errors so traffic spikes never loop.
 */
export class HttpRelayLink implements PeerLink {
  readonly id: string;
  readonly kind: LinkKind = "http";
  readonly role = "server" as const;
  readonly subscribedTopics = new Set<string>();
  remotePeerId: string | null = null;
  remoteWindowFloor = 0;
  bytesSent = 0;
  bytesReceived = 0;
  meta: HttpRelayMeta = {};

  private readonly baseUrl: string;
  private readonly getWebRTCPeerCount: () => number;
  private readonly hasPendingWebRTC: () => boolean;
  private readonly transportIdentity?: Identity;
  private localPeerId = "";
  private helloComplete = false;
  private helloPromise: Promise<boolean> | null = null;
  private resolveHello: ((ok: boolean) => void) | null = null;
  private open = true;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private lastPollReceivedAt = 0;
  private idlePolls = 0;
  private consecutiveErrors = 0;
  private hibernating = false;
  private readonly ownTopics = new Set<string>();
  private readonly pendingSubscribeTopics = new Set<string>();
  private subscribeFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly pendingEvents: TaiiEvent[] = [];
  private eventFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private visibilityListener: (() => void) | null = null;
  private frameCb: ((frame: WireFrame, byteLength: number) => void) | null = null;
  private closeCb: (() => void) | null = null;

  constructor(
    baseUrl: string,
    opts?: {
      localPeerId?: string;
      transportIdentity?: Identity;
      getWebRTCPeerCount?: () => number;
      hasPendingWebRTC?: () => boolean;
    },
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.id = `http:${this.baseUrl}`;
    this.localPeerId = opts?.localPeerId ?? "";
    this.transportIdentity = opts?.transportIdentity;
    this.getWebRTCPeerCount = opts?.getWebRTCPeerCount ?? (() => 0);
    this.hasPendingWebRTC = opts?.hasPendingWebRTC ?? (() => false);

    this.helloPromise = new Promise<boolean>((resolve) => {
      this.resolveHello = resolve;
    });

    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      this.visibilityListener = () => {
        if (!this.open) return;
        if (document.visibilityState === "visible") {
          if (this.getWebRTCPeerCount() === 0 || this.hasPendingWebRTC()) {
            this.wake();
          }
        } else {
          this.pausePolling();
        }
      };
      document.addEventListener("visibilitychange", this.visibilityListener);
    }
  }

  isOpen(): boolean {
    return this.open;
  }

  isHibernating(): boolean {
    return this.hibernating;
  }

  /**
   * True when the serverless relay has no durable backing store (or is quota-degraded)
   * AND direct WebRTC peers are already active — so pushing events/blobs/Negentropy to
   * ephemeral Lambda memory would waste function invocations for zero durability benefit.
   */
  shouldOffloadToWebRTC(): boolean {
    const ephemeralBackend =
      this.meta.backend === "memory" || this.meta.degraded === true;
    return ephemeralBackend && this.getWebRTCPeerCount() >= 1;
  }

  /** Wakes polling immediately (e.g., when all WebRTC peers disconnect or tab returns). */
  wake(delayMs = 200): void {
    if (!this.open || !this.helloComplete) return;
    if (this.isPageHidden()) return;
    this.hibernating = false;
    this.meta.hibernating = false;
    this.idlePolls = 0;
    this.schedulePoll(delayMs);
  }

  private pausePolling(): void {
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    this.hibernating = true;
    this.meta.hibernating = true;
  }

  private isPageHidden(): boolean {
    return typeof document !== "undefined" && document.visibilityState === "hidden";
  }

  onFrame(cb: (frame: WireFrame, byteLength: number) => void): void {
    this.frameCb = cb;
  }

  onClose(cb: () => void): void {
    this.closeCb = cb;
  }

  send(frame: WireFrame): void {
    if (!this.open) return;
    void this.dispatchFrame(frame);
  }

  private emit(frame: WireFrame, byteLength = 64): void {
    if (!this.open) return;
    this.bytesReceived += byteLength;
    this.frameCb?.(frame, byteLength);
  }

  private buildAuthHeaders(
    method: string,
    route: string,
    peerId: string,
  ): Record<string, string> {
    if (!this.transportIdentity || !peerId) return {};
    const ts = Date.now();
    const digest = sha256Hex(
      canonicalBytes({
        v: 1,
        kind: "http-peer-auth",
        method: method.toUpperCase(),
        route: route.replace(/^\/+/, ""),
        peerId,
        ts,
      }),
    );
    const sig = signHash(digest, this.transportIdentity.privkey);
    return {
      "x-taiinet-pubkey": this.transportIdentity.pubkey,
      "x-taiinet-ts": String(ts),
      "x-taiinet-sig": sig,
    };
  }

  private async postJson<T>(path: string, body: unknown): Promise<T | null> {
    if (!this.open) return null;
    const raw = JSON.stringify(body);
    this.bytesSent += raw.length;
    try {
      const authHeaders = this.buildAuthHeaders("POST", path, this.localPeerId);
      const res = await fetch(`${this.baseUrl}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...authHeaders },
        body: raw,
      });
      if (!res.ok) {
        if (res.status === 429 || res.status >= 500) {
          this.consecutiveErrors = Math.min(this.consecutiveErrors + 1, 8);
          this.meta.degraded = true;
        }
        return null;
      }
      this.consecutiveErrors = 0;
      const text = await res.text();
      this.bytesReceived += text.length;
      return text ? (JSON.parse(text) as T) : null;
    } catch {
      this.consecutiveErrors = Math.min(this.consecutiveErrors + 1, 8);
      return null;
    }
  }

  private queueSubscribe(topics: readonly string[]): void {
    for (const t of topics) {
      this.ownTopics.add(t);
      this.pendingSubscribeTopics.add(t);
    }
    if (!this.helloComplete || !this.localPeerId) return;
    if (this.subscribeFlushTimer) return;
    this.subscribeFlushTimer = setTimeout(() => {
      this.subscribeFlushTimer = null;
      void this.flushPendingSubscribes();
    }, 40);
  }

  private async flushPendingSubscribes(): Promise<void> {
    if (!this.open || !this.helloComplete || !this.localPeerId) return;
    if (this.pendingSubscribeTopics.size === 0) return;
    const topics = Array.from(this.pendingSubscribeTopics);
    this.pendingSubscribeTopics.clear();
    await this.sendSubscribeToServer(topics);
  }

  private queueEvents(events: readonly TaiiEvent[]): void {
    if (events.length === 0) return;
    if (this.shouldOffloadToWebRTC()) return;
    for (const ev of events) {
      this.pendingEvents.push(ev);
    }
    if (this.pendingEvents.length >= 50) {
      if (this.eventFlushTimer) {
        clearTimeout(this.eventFlushTimer);
        this.eventFlushTimer = null;
      }
      void this.flushPendingEvents();
      return;
    }
    if (this.eventFlushTimer) return;
    this.eventFlushTimer = setTimeout(() => {
      this.eventFlushTimer = null;
      void this.flushPendingEvents();
    }, 40);
  }

  private async flushPendingEvents(): Promise<void> {
    if (!this.open || this.pendingEvents.length === 0) return;
    if (this.shouldOffloadToWebRTC()) {
      this.pendingEvents.length = 0;
      return;
    }
    const batch = this.pendingEvents.splice(0, 100);
    await this.postJson("/events", {
      peerId: this.localPeerId,
      events: batch,
    });
    if (this.pendingEvents.length > 0 && this.open) {
      void this.flushPendingEvents();
    }
  }

  private async sendSubscribeToServer(topics: string[]): Promise<void> {
    if (!this.localPeerId || topics.length === 0) return;
    const res = await this.postJson<{
      peerLists?: Record<string, string[]>;
    }>("/subscribe", {
      peerId: this.localPeerId,
      topics,
    });
    if (res?.peerLists) {
      for (const [topic, peers] of Object.entries(res.peerLists)) {
        if (peers.length > 0) {
          this.emit({ type: FrameType.PeerList, topic, peers });
        }
      }
    }
  }

  private async dispatchFrame(frame: WireFrame): Promise<void> {
    switch (frame.type) {
      case FrameType.Hello: {
        this.localPeerId = frame.peerId;
        const res = await this.postJson<{
          peerId: string;
          pubkey?: string;
          backend?: string;
          blobBackend?: string;
          windowFloor?: number;
          maxEvents?: number;
          storedEvents?: number;
          degraded?: boolean;
        }>("/hello", {
          peerId: frame.peerId,
          pubkey: frame.pubkey,
          role: frame.role,
          version: 1,
        });
        if (!res) {
          this.resolveHello?.(false);
          this.resolveHello = null;
          this.close();
          return;
        }
        this.helloComplete = true;
        this.remotePeerId = res.peerId;
        this.remoteWindowFloor = res.windowFloor ?? 0;
        this.meta = {
          backend: res.backend,
          blobBackend: res.blobBackend,
          windowFloor: res.windowFloor,
          maxEvents: res.maxEvents,
          storedEvents: res.storedEvents,
          degraded: res.degraded ?? false,
          hibernating: false,
        };
        this.resolveHello?.(true);
        this.resolveHello = null;
        this.emit({
          type: FrameType.Hello,
          peerId: res.peerId,
          pubkey: res.pubkey ?? "0".repeat(64),
          role: "server",
          version: 1,
          windowFloor: res.windowFloor,
        });
        // Coalesce any topics subscribed during mount into ONE `/subscribe` request
        if (this.ownTopics.size > 0) {
          for (const t of this.ownTopics) this.pendingSubscribeTopics.add(t);
          this.queueSubscribe([]);
        }
        // Only start polling if we don't already have direct WebRTC peers
        if (this.getWebRTCPeerCount() >= 1 && !this.hasPendingWebRTC()) {
          this.pausePolling();
        } else if (!this.isPageHidden()) {
          this.schedulePoll(250);
        } else {
          this.pausePolling();
        }
        break;
      }

      case FrameType.Subscribe: {
        this.queueSubscribe(frame.topics);
        break;
      }

      case FrameType.Unsubscribe: {
        for (const t of frame.topics) {
          this.ownTopics.delete(t);
          this.pendingSubscribeTopics.delete(t);
        }
        if (!this.localPeerId || !this.helloComplete) return;
        await this.postJson("/unsubscribe", {
          peerId: this.localPeerId,
          topics: frame.topics,
        });
        break;
      }

      case FrameType.Signal: {
        await this.postJson("/signal", {
          from: frame.from ?? this.localPeerId,
          to: frame.to,
          topic: frame.topic,
          signal: frame.signal,
        });
        // Poll quickly while a WebRTC handshake is actively exchanging SDP/ICE
        this.hibernating = false;
        this.meta.hibernating = false;
        this.idlePolls = 0;
        this.schedulePoll(300);
        break;
      }

      case FrameType.Ephemeral: {
        if (frame.to) {
          await this.postJson("/signal", {
            from: frame.from || this.localPeerId,
            to: frame.to,
            topic: frame.topic,
            signal: { __taiinetEphemeral: true, frame },
          });
          this.hibernating = false;
          this.meta.hibernating = false;
          this.idlePolls = 0;
          this.schedulePoll(300);
        }
        break;
      }

      case FrameType.Event: {
        this.queueEvents([frame.event]);
        break;
      }

      case FrameType.EventsBatch: {
        this.queueEvents(frame.events);
        break;
      }

      case FrameType.NegOpen:
      case FrameType.NegMsg: {
        if (!this.helloComplete && this.helloPromise) {
          const ok = await this.helloPromise;
          if (!ok || !this.open) return;
        }
        if (this.shouldOffloadToWebRTC()) {
          this.emit({ type: FrameType.NegClose, topic: frame.topic });
          return;
        }
        const res = await this.postJson<{
          nextMessage: string | null;
          needIds?: string[];
          windowFloor?: number;
        }>("/sync", {
          peerId: this.localPeerId,
          topic: frame.topic,
          since:
            frame.type === FrameType.NegOpen
              ? (frame.since ?? this.remoteWindowFloor)
              : this.remoteWindowFloor,
          data: bytesToBase64(frame.data),
        });
        if (!res) {
          this.emit({ type: FrameType.NegClose, topic: frame.topic });
          return;
        }
        if (res.windowFloor !== undefined) {
          this.remoteWindowFloor = res.windowFloor;
          this.meta.windowFloor = res.windowFloor;
        }
        if (res.needIds && res.needIds.length > 0) {
          this.emit({
            type: FrameType.FetchEvents,
            topic: frame.topic,
            ids: res.needIds,
          });
        }
        if (res.nextMessage) {
          const bytes = base64ToBytes(res.nextMessage);
          this.emit(
            { type: FrameType.NegMsg, topic: frame.topic, data: bytes },
            bytes.byteLength,
          );
        } else {
          this.emit({ type: FrameType.NegClose, topic: frame.topic });
        }
        break;
      }

      case FrameType.FetchEvents: {
        const res = await this.postJson<{ events: TaiiEvent[] }>("/fetch", {
          topic: frame.topic,
          ids: frame.ids,
        });
        if (res?.events?.length) {
          this.emit({
            type: FrameType.EventsBatch,
            topic: frame.topic,
            events: res.events,
          });
        }
        break;
      }

      case FrameType.BlobFetch: {
        try {
          const res = await fetch(
            `${this.baseUrl}/blobs/${encodeURIComponent(frame.hash)}`,
          );
          if (!res.ok) {
            this.emit({ type: FrameType.BlobNotFound, hash: frame.hash });
            return;
          }
          const buf = new Uint8Array(await res.arrayBuffer());
          this.emit(
            { type: FrameType.BlobChunk, hash: frame.hash, data: buf },
            buf.byteLength,
          );
        } catch {
          this.emit({ type: FrameType.BlobNotFound, hash: frame.hash });
        }
        break;
      }

      case FrameType.BlobChunk: {
        if (this.shouldOffloadToWebRTC()) return;
        this.bytesSent += frame.data.byteLength;
        try {
          await fetch(`${this.baseUrl}/blobs/${encodeURIComponent(frame.hash)}`, {
            method: "PUT",
            headers: { "content-type": "application/octet-stream" },
            body: frame.data.buffer.slice(
              frame.data.byteOffset,
              frame.data.byteOffset + frame.data.byteLength,
            ) as ArrayBuffer,
          });
        } catch {
          // best effort upload
        }
        break;
      }

      default:
        break;
    }
  }

  private schedulePoll(delayMs: number): void {
    if (!this.open) return;
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null;
      void this.runPoll();
    }, delayMs);
  }

  private async runPoll(): Promise<void> {
    if (!this.open || !this.localPeerId) return;

    // 1. Pause polling while the browser tab is hidden
    if (this.isPageHidden()) {
      this.pausePolling();
      return;
    }

    // 2. WebRTC-first hibernation: once direct WebRTC peers are connected and no
    //    handshakes are in-flight, drop HTTP polling to 0 calls/min!
    if (this.getWebRTCPeerCount() >= 1 && !this.hasPendingWebRTC()) {
      this.pausePolling();
      return;
    }

    const topics = Array.from(this.ownTopics);
    const params = new URLSearchParams({
      peerId: this.localPeerId,
      since: String(this.lastPollReceivedAt),
    });
    if (topics.length > 0) {
      params.set("topics", topics.join(","));
    }

    let gotSignals = false;
    let gotActivity = false;
    try {
      const authHeaders = this.buildAuthHeaders("GET", "poll", this.localPeerId);
      const res = await fetch(`${this.baseUrl}/poll?${params.toString()}`, {
        headers: authHeaders,
      });
      if (res.ok) {
        this.consecutiveErrors = 0;
        const data = (await res.json()) as {
          signals?: { from: string; to: string; topic: string; signal: unknown }[];
          peerLists?: Record<string, string[]>;
          events?: TaiiEvent[];
          serverTime?: number;
          windowFloor?: number;
          storedEvents?: number;
          degraded?: boolean;
        };
        if (data.serverTime) {
          this.lastPollReceivedAt = Math.max(
            this.lastPollReceivedAt,
            data.serverTime - 250,
          );
        }
        if (data.windowFloor !== undefined) {
          this.remoteWindowFloor = data.windowFloor;
          this.meta.windowFloor = data.windowFloor;
        }
        if (data.storedEvents !== undefined) {
          this.meta.storedEvents = data.storedEvents;
        }
        if (data.degraded !== undefined) {
          this.meta.degraded = data.degraded;
        }
        if (data.signals && data.signals.length > 0) {
          gotSignals = true;
          gotActivity = true;
          for (const sig of data.signals) {
            const maybeEph = sig.signal as
              | { __taiinetEphemeral?: boolean; frame?: WireFrame }
              | null
              | undefined;
            if (maybeEph && maybeEph.__taiinetEphemeral && maybeEph.frame) {
              this.emit(maybeEph.frame);
            } else {
              this.emit({
                type: FrameType.Signal,
                from: sig.from,
                to: sig.to,
                topic: sig.topic,
                signal: sig.signal,
              });
            }
          }
        }
        if (data.peerLists) {
          for (const [topic, peers] of Object.entries(data.peerLists)) {
            if (peers.length > 0) {
              gotActivity = true;
              this.emit({ type: FrameType.PeerList, topic, peers });
            }
          }
        }
        if (data.events && data.events.length > 0) {
          gotActivity = true;
          for (const ev of data.events) {
            this.emit({ type: FrameType.Event, event: ev });
          }
        }
      } else if (res.status === 429 || res.status >= 500) {
        this.consecutiveErrors = Math.min(this.consecutiveErrors + 1, 8);
        this.meta.degraded = true;
      }
    } catch {
      this.consecutiveErrors = Math.min(this.consecutiveErrors + 1, 8);
    }

    // Re-check hibernation right after the poll (e.g., if a WebRTC link opened during fetch)
    if (this.isPageHidden() || (this.getWebRTCPeerCount() >= 1 && !this.hasPendingWebRTC())) {
      this.pausePolling();
      return;
    }

    // Exponential backoff on HTTP 429/5xx or network outages (5s -> 10s -> 20s -> ... -> 300s)
    if (this.consecutiveErrors > 0) {
      const backoff = Math.min(
        300_000,
        5_000 * Math.pow(2, this.consecutiveErrors - 1),
      );
      this.schedulePoll(backoff);
      return;
    }

    if (gotSignals || this.hasPendingWebRTC()) {
      this.idlePolls = 0;
      this.schedulePoll(350);
      return;
    }

    if (gotActivity) {
      this.idlePolls = 0;
      this.schedulePoll(1200);
      return;
    }

    // Progressive idle backoff when alone on relay fallback (1.2s -> 2.5s -> 5s -> 10s -> 15s)
    this.idlePolls++;
    const nextDelay =
      this.idlePolls <= 3
        ? 1200
        : this.idlePolls <= 6
          ? 2500
          : this.idlePolls <= 10
            ? 5000
            : this.idlePolls <= 15
              ? 10000
              : 15000;
    this.schedulePoll(nextDelay);
  }

  close(): void {
    if (!this.open) return;
    this.open = false;
    this.resolveHello?.(false);
    this.resolveHello = null;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.subscribeFlushTimer) {
      clearTimeout(this.subscribeFlushTimer);
      this.subscribeFlushTimer = null;
    }
    if (this.eventFlushTimer) {
      clearTimeout(this.eventFlushTimer);
      this.eventFlushTimer = null;
    }
    if (
      this.visibilityListener &&
      typeof document !== "undefined" &&
      typeof document.removeEventListener === "function"
    ) {
      document.removeEventListener("visibilitychange", this.visibilityListener);
      this.visibilityListener = null;
    }
    this.closeCb?.();
  }
}

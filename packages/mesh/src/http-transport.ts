import {
  FrameType,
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
}

/**
 * Serverless-compatible HTTP PeerLink for Vercel / Cloudflare / edge deployments.
 * Bootstraps WebRTC signaling & peer discovery over HTTP, runs stateless Negentropy
 * sync against rolling-window Upstash/KV caches, and transfers content-addressed blobs
 * via `/blobs/<hash>` — adapting its poll cadence (fast during WebRTC handshake,
 * slow once direct WebRTC peers are established).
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
  private localPeerId = "";
  private helloComplete = false;
  private open = true;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private lastPollReceivedAt = 0;
  private readonly ownTopics = new Set<string>();
  private frameCb: ((frame: WireFrame, byteLength: number) => void) | null = null;
  private closeCb: (() => void) | null = null;

  constructor(
    baseUrl: string,
    opts?: {
      localPeerId?: string;
      getWebRTCPeerCount?: () => number;
      hasPendingWebRTC?: () => boolean;
    },
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.id = `http:${this.baseUrl}`;
    this.localPeerId = opts?.localPeerId ?? "";
    this.getWebRTCPeerCount = opts?.getWebRTCPeerCount ?? (() => 0);
    this.hasPendingWebRTC = opts?.hasPendingWebRTC ?? (() => false);
  }

  isOpen(): boolean {
    return this.open;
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

  private async postJson<T>(path: string, body: unknown): Promise<T | null> {
    if (!this.open) return null;
    const raw = JSON.stringify(body);
    this.bytesSent += raw.length;
    try {
      const res = await fetch(`${this.baseUrl}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: raw,
      });
      if (!res.ok) return null;
      const text = await res.text();
      this.bytesReceived += text.length;
      return text ? (JSON.parse(text) as T) : null;
    } catch {
      return null;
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
        }>("/hello", {
          peerId: frame.peerId,
          pubkey: frame.pubkey,
          role: frame.role,
          version: 1,
        });
        if (!res) {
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
        };
        this.emit({
          type: FrameType.Hello,
          peerId: res.peerId,
          pubkey: res.pubkey ?? "0".repeat(64),
          role: "server",
          version: 1,
          windowFloor: res.windowFloor,
        });
        // Flush any topics subscribed before Hello finished
        if (this.ownTopics.size > 0) {
          await this.sendSubscribeToServer(Array.from(this.ownTopics));
        }
        this.schedulePoll(250);
        break;
      }

      case FrameType.Subscribe: {
        for (const t of frame.topics) this.ownTopics.add(t);
        if (!this.helloComplete || !this.localPeerId) return;
        await this.sendSubscribeToServer(frame.topics);
        break;
      }

      case FrameType.Unsubscribe: {
        for (const t of frame.topics) this.ownTopics.delete(t);
        if (!this.localPeerId) return;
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
          this.schedulePoll(300);
        }
        break;
      }

      case FrameType.Event: {
        await this.postJson("/events", {
          peerId: this.localPeerId,
          events: [frame.event],
        });
        break;
      }

      case FrameType.EventsBatch: {
        if (frame.events.length === 0) return;
        await this.postJson("/events", {
          peerId: this.localPeerId,
          events: frame.events,
        });
        break;
      }

      case FrameType.NegOpen:
      case FrameType.NegMsg: {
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
      void this.runPoll();
    }, delayMs);
  }

  private async runPoll(): Promise<void> {
    if (!this.open || !this.localPeerId) return;
    const topics = Array.from(this.ownTopics);
    const params = new URLSearchParams({
      peerId: this.localPeerId,
      since: String(this.lastPollReceivedAt),
    });
    if (topics.length > 0) {
      params.set("topics", topics.join(","));
    }

    let gotSignals = false;
    try {
      const res = await fetch(`${this.baseUrl}/poll?${params.toString()}`);
      if (res.ok) {
        const data = (await res.json()) as {
          signals?: { from: string; to: string; topic: string; signal: unknown }[];
          peerLists?: Record<string, string[]>;
          events?: TaiiEvent[];
          serverTime?: number;
          windowFloor?: number;
          storedEvents?: number;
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
        if (data.signals && data.signals.length > 0) {
          gotSignals = true;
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
              this.emit({ type: FrameType.PeerList, topic, peers });
            }
          }
        }
        if (data.events) {
          for (const ev of data.events) {
            this.emit({ type: FrameType.Event, event: ev });
          }
        }
      }
    } catch {
      // network blip; retry next poll
    }

    // Adaptive polling:
    // - 350ms while actively exchanging WebRTC SDP/ICE signals
    // - 1200ms while waiting to discover first WebRTC peers
    // - 6000ms once direct WebRTC peers are established (saves Vercel/Upstash free-tier budget)
    const nextDelay =
      gotSignals || this.hasPendingWebRTC()
        ? 350
        : this.getWebRTCPeerCount() > 0
          ? 6000
          : 1200;
    this.schedulePoll(nextDelay);
  }

  close(): void {
    if (!this.open) return;
    this.open = false;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    this.closeCb?.();
  }
}

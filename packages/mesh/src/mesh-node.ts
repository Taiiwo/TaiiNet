import {
  FrameType,
  Negentropy,
  randomLocalId,
  type TaiiEvent,
  verifyBlobChunk,
  verifyEvent,
  type WireFrame,
} from "@taiinet/core";
import type { StorageAdapter } from "@taiinet/storage";
import { HttpRelayLink, type HttpRelayMeta } from "./http-transport.ts";
import { LruSet, PeerGuard, type PeerGuardConfig } from "./rate-limit.ts";
import { type PeerLink, WebSocketPeerLink } from "./transport.ts";
import { type SignalPayload, WebRTCManager } from "./webrtc.ts";
import { WebTorrentSignaling } from "./webtorrent-signaling.ts";

export interface MeshNodeOptions {
  peerId?: string;
  pubkey: string;
  storage: StorageAdapter;
  role?: "client" | "server";
  /** Target WebRTC active peer degree per topic */
  targetDegree?: number;
  maxDegree?: number;
  /** Optional relay/seeder URLs (supports ws://, wss://, http://, https://, or relative /api/...) */
  relays?: string[];
  /** Optional public WebTorrent WSS trackers for zero-server WebRTC peer discovery */
  publicTrackers?: string[];
  /** Namespace isolating public tracker swarms (e.g. window.location.host) */
  trackerNamespace?: string;
  iceServers?: RTCIceServer[];
  iceTimeoutMs?: number;
  disableWebRTC?: boolean;
  /** Reconnect interval for relays in ms */
  reconnectMs?: number;
  guardConfig?: Partial<PeerGuardConfig>;
  /** Optional application-level omission validator (returns false to drop & not forward) */
  validateEvent?: (event: TaiiEvent) => boolean;
  /** Called whenever a verified new event arrives from the network */
  onEvent?: (event: TaiiEvent, fromPeerId: string) => void | Promise<void>;
  /** Called whenever mesh status/stats change */
  onStatusChange?: (stats: MeshStats) => void;
}

export type SyncStatus = "offline" | "idle" | "syncing" | "synced";

export interface EphemeralMessage {
  id: string;
  topic: string;
  from: string;
  pubkey: string;
  to?: string;
  payload: unknown;
  ts: number;
}

export type EphemeralHandler = (msg: EphemeralMessage) => void;

export interface RelayInfo {
  url: string;
  kind: "websocket" | "http";
  connected: boolean;
  windowFloor: number;
  meta?: HttpRelayMeta;
}

export interface MeshStats {
  peerId: string;
  webrtcPeers: number;
  wsRelays: number;
  httpRelays: number;
  publicTrackers: number;
  memoryPeers: number;
  natFallback: boolean;
  seedersDisconnected: boolean;
  syncStatus: SyncStatus;
  subscribedTopics: string[];
  connectedPeerIds: string[];
  relays: RelayInfo[];
  bytesSent: number;
  bytesReceived: number;
  eventsReceived: number;
  eventsSent: number;
  eventsDroppedInvalid: number;
  negentropySyncsCompleted: number;
}

function isHttpRelayUrl(url: string): boolean {
  return (
    url.startsWith("http://") ||
    url.startsWith("https://") ||
    url.startsWith("/")
  );
}

interface PendingBlobRequest {
  resolve: (data: Uint8Array | null) => void;
  timer: ReturnType<typeof setTimeout>;
  remainingPeers: number;
}

export class MeshNode {
  readonly peerId: string;
  private readonly pubkey: string;
  private readonly storage: StorageAdapter;
  private readonly role: "client" | "server";
  private readonly targetDegree: number;
  private readonly maxDegree: number;
  private readonly reconnectMs: number;
  private readonly guard: PeerGuard;
  private readonly seenEvents = new LruSet<string>(50_000);
  private readonly seenEphemeral = new LruSet<string>(10_000);
  private readonly ephemeralListeners = new Map<string, Set<EphemeralHandler>>();

  private readonly links = new Map<string, PeerLink>();
  private readonly subscribedTopics = new Set<string>();
  private readonly activeNegSessions = new Map<string, Negentropy>();
  private readonly relayUrls = new Set<string>();
  private readonly relayLinks = new Map<string, PeerLink>();
  private readonly reconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly relayRetryCounts = new Map<string, number>();
  private readonly pendingBlobRequests = new Map<string, PendingBlobRequest[]>();
  /** Tracks which peer link introduced a remote peer via PEX for peer-assisted signaling */
  private readonly peerIntroducers = new Map<string, string>();

  private readonly webrtc: WebRTCManager;
  private readonly publicSignaling: WebTorrentSignaling | null = null;
  private seedersDisconnected = false;
  private closed = false;
  private inFlightSyncs = 0;

  private eventsReceived = 0;
  private eventsSent = 0;
  private eventsDroppedInvalid = 0;
  private negentropySyncsCompleted = 0;
  private cumulativeBytesSent = 0;
  private cumulativeBytesReceived = 0;

  private readonly validateEventCb?: (event: TaiiEvent) => boolean;
  private readonly onEventCb?: (event: TaiiEvent, fromPeerId: string) => void | Promise<void>;
  private readonly onStatusChangeCb?: (stats: MeshStats) => void;

  constructor(opts: MeshNodeOptions) {
    this.peerId = opts.peerId ?? `peer-${randomLocalId(8)}`;
    this.pubkey = opts.pubkey;
    this.storage = opts.storage;
    this.role = opts.role ?? "client";
    this.targetDegree = opts.targetDegree ?? 4;
    this.maxDegree = opts.maxDegree ?? 6;
    this.reconnectMs = opts.reconnectMs ?? 1500;
    this.guard = new PeerGuard(opts.guardConfig);
    this.validateEventCb = opts.validateEvent;
    this.onEventCb = opts.onEvent;
    this.onStatusChangeCb = opts.onStatusChange;

    this.webrtc = new WebRTCManager({
      localPeerId: this.peerId,
      iceServers: opts.iceServers,
      iceTimeoutMs: opts.iceTimeoutMs,
      disableWebRTC: opts.disableWebRTC,
      sendSignal: (to, topic, signal) => this.routeSignal(to, topic, signal),
      onPeerLink: (link, topic) => {
        link.subscribedTopics.add(topic);
        // Only the lexicographically smaller peerId initiates Negentropy over direct
        // WebRTC links so both sides never collide/overwrite each other's sync sessions!
        const shouldInitiate =
          link.remotePeerId !== null && this.peerId < link.remotePeerId;
        this.attachLink(link, shouldInitiate);
      },
      onFallbackTriggered: () => {
        this.emitStatus();
      },
    });

    if (opts.publicTrackers && opts.publicTrackers.length > 0) {
      this.publicSignaling = new WebTorrentSignaling({
        localPeerId: this.peerId,
        namespace: opts.trackerNamespace,
        trackers: opts.publicTrackers,
        iceServers: opts.iceServers,
        disableWebRTC: opts.disableWebRTC,
        getConnectedWebRTCCount: () => this.countWebRTCPeers(),
        targetDegree: this.targetDegree,
        onPeerLink: (link, topic) => {
          link.subscribedTopics.add(topic);
          // Remote TaiiNet peerId will arrive in Hello; defer Negentropy until Hello!
          this.attachLink(link, false);
        },
        onTrackerStatusChange: () => {
          this.emitStatus();
        },
      });
      this.publicSignaling.start();
    }

    if (opts.relays) {
      for (const url of opts.relays) {
        this.addRelay(url);
      }
    }
  }

  /** Connects to a `taiinet serve` WebSocket URL or Vercel HTTP `/api/taiinet` relay. */
  addRelay(url: string): void {
    const clean = url.trim();
    if (!clean) return;
    this.relayUrls.add(clean);
    if (!this.seedersDisconnected && !this.closed) {
      this.connectRelay(clean);
    }
    this.emitStatus();
  }

  removeRelay(url: string): void {
    const clean = url.trim();
    this.relayUrls.delete(clean);
    const timer = this.reconnectTimers.get(clean);
    if (timer) {
      clearTimeout(timer);
      this.reconnectTimers.delete(clean);
    }
    const link = this.relayLinks.get(clean);
    if (link) {
      this.relayLinks.delete(clean);
      link.close();
    }
    this.emitStatus();
  }

  getRelays(): RelayInfo[] {
    const out: RelayInfo[] = [];
    for (const url of this.relayUrls) {
      const link = this.relayLinks.get(url);
      const isHttp = isHttpRelayUrl(url);
      out.push({
        url,
        kind: isHttp ? "http" : "websocket",
        connected: Boolean(link && link.isOpen()),
        windowFloor: link?.remoteWindowFloor ?? 0,
        ...(link instanceof HttpRelayLink ? { meta: link.meta } : {}),
      });
    }
    return out;
  }

  setSeedersDisconnected(disconnected: boolean): void {
    this.seedersDisconnected = disconnected;
    if (disconnected) {
      for (const timer of this.reconnectTimers.values()) {
        clearTimeout(timer);
      }
      this.reconnectTimers.clear();
      for (const [url, link] of Array.from(this.relayLinks.entries())) {
        this.relayLinks.delete(url);
        link.close();
      }
    } else {
      for (const url of this.relayUrls) {
        this.connectRelay(url);
      }
    }
    this.emitStatus();
  }

  private connectRelay(url: string): void {
    if (this.closed || this.seedersDisconnected) return;
    if (this.relayLinks.has(url)) return;
    const existingTimer = this.reconnectTimers.get(url);
    if (existingTimer) {
      clearTimeout(existingTimer);
      this.reconnectTimers.delete(url);
    }

    if (isHttpRelayUrl(url)) {
      const link = new HttpRelayLink(url, {
        localPeerId: this.peerId,
        getWebRTCPeerCount: () => this.countWebRTCPeers(),
        hasPendingWebRTC: () => this.webrtc.hasPendingHandshakes(),
      });
      this.relayLinks.set(url, link);
      link.onClose(() => {
        this.relayLinks.delete(url);
        this.scheduleRelayReconnect(url);
        this.emitStatus();
      });
      this.attachLink(link, true);
      return;
    }

    try {
      const ws = new WebSocket(url);
      ws.binaryType = "arraybuffer";

      ws.addEventListener("open", () => {
        if (this.closed || this.seedersDisconnected) {
          ws.close();
          return;
        }
        const link = new WebSocketPeerLink(`ws:${url}`, ws, "server");
        this.relayLinks.set(url, link);
        this.attachLink(link, true);
      });

      ws.addEventListener("close", () => {
        this.relayLinks.delete(url);
        this.scheduleRelayReconnect(url);
        this.emitStatus();
      });

      ws.addEventListener("error", () => {
        // close event will handle scheduling reconnect
      });
    } catch {
      this.scheduleRelayReconnect(url);
    }
  }

  private scheduleRelayReconnect(url: string): void {
    if (this.closed || this.seedersDisconnected) return;
    if (!this.relayUrls.has(url)) return;
    if (this.reconnectTimers.has(url)) return;

    const attempt = this.relayRetryCounts.get(url) ?? 0;
    this.relayRetryCounts.set(url, Math.min(attempt + 1, 6));
    const delay = Math.min(60_000, this.reconnectMs * Math.pow(2, attempt));

    const timer = setTimeout(() => {
      this.reconnectTimers.delete(url);
      this.connectRelay(url);
    }, delay);
    this.reconnectTimers.set(url, timer);
  }

  private countWebRTCPeers(): number {
    let count = 0;
    for (const link of this.links.values()) {
      if (link.kind === "webrtc" && link.isOpen()) count++;
    }
    return count;
  }

  /** Attaches an open PeerLink (WebRTC, WebSocket, HTTP, or in-memory test link). */
  attachLink(link: PeerLink, initiateSync = true): void {
    if (this.closed) {
      link.close();
      return;
    }

    if (link.kind === "webrtc" && link.remotePeerId) {
      for (const existing of this.links.values()) {
        if (
          existing.kind === "webrtc" &&
          existing.remotePeerId === link.remotePeerId &&
          existing.isOpen()
        ) {
          link.close();
          return;
        }
      }
    }

    this.links.set(link.id, link);

    link.onFrame((frame, byteLength) => {
      void this.handleFrame(link, frame, byteLength);
    });

    const prevOnClose = link.kind === "http" ? () => {
      for (const [url, l] of this.relayLinks.entries()) {
        if (l === link) {
          this.relayLinks.delete(url);
          this.scheduleRelayReconnect(url);
        }
      }
    } : null;

    link.onClose(() => {
      this.cumulativeBytesSent += link.bytesSent;
      this.cumulativeBytesReceived += link.bytesReceived;
      this.links.delete(link.id);
      this.guard.remove(link.remotePeerId ?? link.id);
      for (const key of Array.from(this.activeNegSessions.keys())) {
        if (key.startsWith(`${link.id}:`)) {
          this.activeNegSessions.delete(key);
        }
      }
      prevOnClose?.();
      // If we just lost our last direct WebRTC peer, wake any hibernating HTTP relay
      // so signaling & fallback sync resume seamlessly!
      if (link.kind === "webrtc" && this.countWebRTCPeers() === 0) {
        for (const other of this.links.values()) {
          if (other instanceof HttpRelayLink && other.isOpen()) {
            other.wake();
          }
        }
      }
      this.emitStatus();
    });

    void this.sendHelloAndSubscribe(link, initiateSync);
    this.emitStatus();
  }

  private async sendHelloAndSubscribe(
    link: PeerLink,
    initiateSync: boolean,
  ): Promise<void> {
    const windowFloor = await this.storage.getWindowFloor();
    link.send({
      type: FrameType.Hello,
      peerId: this.peerId,
      pubkey: this.pubkey,
      role: this.role,
      version: 1,
      ...(windowFloor > 0 ? { windowFloor } : {}),
    });

    if (this.subscribedTopics.size > 0) {
      const topics = Array.from(this.subscribedTopics);
      link.send({ type: FrameType.Subscribe, topics });
      if (initiateSync) {
        for (const topic of topics) {
          void this.initiateNegentropy(link, topic);
        }
      }
    }
  }

  subscribe(topics: readonly string[]): void {
    const added: string[] = [];
    for (const t of topics) {
      if (!this.subscribedTopics.has(t)) {
        this.subscribedTopics.add(t);
        added.push(t);
      }
    }
    if (added.length === 0) return;

    if (this.publicSignaling) {
      for (const t of added) {
        this.publicSignaling.addTopic(t);
      }
    }

    for (const link of this.links.values()) {
      if (!link.isOpen()) continue;
      link.send({ type: FrameType.Subscribe, topics: added });
      for (const topic of added) {
        void this.initiateNegentropy(link, topic);
      }
    }
    this.emitStatus();
  }

  unsubscribe(topics: readonly string[]): void {
    const removed: string[] = [];
    for (const t of topics) {
      if (this.subscribedTopics.delete(t)) {
        removed.push(t);
      }
    }
    if (removed.length === 0) return;
    for (const link of this.links.values()) {
      if (link.isOpen()) {
        link.send({ type: FrameType.Unsubscribe, topics: removed });
      }
    }
    this.emitStatus();
  }

  publishEvent(event: TaiiEvent): void {
    this.seenEvents.add(event.id);
    this.forwardEvent(event, null);
  }

  /** Pushes a content-addressed blob chunk to connected seeders/relays so it persists. */
  publishBlobChunk(hash: string, data: Uint8Array): void {
    for (const link of this.links.values()) {
      if (!link.isOpen()) continue;
      if (link.role === "server") {
        link.send({ type: FrameType.BlobChunk, hash, data });
      }
    }
  }

  /**
   * Fetches a SHA-256 verified content-addressed blob chunk:
   * checks local storage first, then queries direct WebRTC/P2P peers first (offloading
   * serverless bandwidth and avoiding HTTP 404s!), falling back to WS/HTTP seeders if needed.
   */
  async requestBlobChunk(
    hash: string,
    timeoutMs = 6000,
  ): Promise<Uint8Array | null> {
    const local = await this.storage.getBlobChunk(hash);
    if (local) return local;

    const openLinks = Array.from(this.links.values()).filter((l) => l.isOpen());
    if (openLinks.length === 0) return null;

    const p2pLinks = openLinks.filter(
      (l) => l.kind === "webrtc" || l.kind === "memory",
    );
    const serverLinks = openLinks.filter(
      (l) => l.kind === "websocket" || l.kind === "http",
    );

    const fetchFrom = (targets: PeerLink[], ms: number) =>
      new Promise<Uint8Array | null>((resolve) => {
        if (targets.length === 0) {
          resolve(null);
          return;
        }
        const timer = setTimeout(() => {
          this.resolvePendingBlob(hash, null);
        }, ms);

        const req: PendingBlobRequest = {
          resolve,
          timer,
          remainingPeers: targets.length,
        };
        const list = this.pendingBlobRequests.get(hash) ?? [];
        list.push(req);
        this.pendingBlobRequests.set(hash, list);

        for (const link of targets) {
          link.send({ type: FrameType.BlobFetch, hash });
        }
      });

    if (p2pLinks.length > 0) {
      const fromPeers = await fetchFrom(
        p2pLinks,
        serverLinks.length > 0 ? Math.min(2000, timeoutMs) : timeoutMs,
      );
      if (fromPeers) return fromPeers;
    }

    if (serverLinks.length > 0) {
      return fetchFrom(serverLinks, timeoutMs);
    }
    return null;
  }

  private resolvePendingBlob(hash: string, data: Uint8Array | null): void {
    const list = this.pendingBlobRequests.get(hash);
    if (!list) return;
    this.pendingBlobRequests.delete(hash);
    for (const req of list) {
      clearTimeout(req.timer);
      req.resolve(data);
    }
  }

  async syncAll(): Promise<void> {
    const promises: Promise<void>[] = [];
    for (const link of this.links.values()) {
      if (!link.isOpen()) continue;
      for (const topic of this.subscribedTopics) {
        promises.push(this.initiateNegentropy(link, topic));
      }
    }
    await Promise.all(promises);
  }

  private forwardEvent(event: TaiiEvent, excludeLinkId: string | null): void {
    for (const link of this.links.values()) {
      if (!link.isOpen()) continue;
      if (link.id === excludeLinkId) continue;

      const interested =
        link.role === "server" ||
        link.subscribedTopics.has("*") ||
        event.indexes.some((t) => link.subscribedTopics.has(t));

      if (interested) {
        link.send({ type: FrameType.Event, event });
        this.eventsSent++;
      }
    }
  }

  /**
   * Publishes an unpersisted ephemeral message (typing, presence, WebRTC Stage/Voice
   * SDP/ICE signaling, or tree coordination). Writes 0 bytes to storage/Negentropy.
   */
  publishEphemeral(topic: string, payload: unknown, toPeerId?: string): void {
    const frame: Extract<WireFrame, { type: typeof FrameType.Ephemeral }> = {
      type: FrameType.Ephemeral,
      id: `eph-${randomLocalId(8)}`,
      topic,
      from: this.peerId,
      pubkey: this.pubkey,
      ...(toPeerId !== undefined ? { to: toPeerId } : {}),
      payload,
      ts: Date.now(),
    };
    this.seenEphemeral.add(frame.id);
    this.forwardEphemeral(frame, null);
  }

  /**
   * Subscribes to ephemeral messages for a specific topic (or `"*"` for all topics).
   */
  onEphemeral(topic: string, handler: EphemeralHandler): () => void {
    let set = this.ephemeralListeners.get(topic);
    if (!set) {
      set = new Set();
      this.ephemeralListeners.set(topic, set);
    }
    set.add(handler);
    return () => {
      set?.delete(handler);
      if (set && set.size === 0) {
        this.ephemeralListeners.delete(topic);
      }
    };
  }

  private forwardEphemeral(
    frame: Extract<WireFrame, { type: typeof FrameType.Ephemeral }>,
    excludeLinkId: string | null,
  ): void {
    if (frame.to) {
      // Targeted delivery: prefer direct link to target, then introducer, then relay servers
      for (const link of this.links.values()) {
        if (!link.isOpen() || link.id === excludeLinkId) continue;
        if (link.remotePeerId === frame.to) {
          link.send(frame);
          return;
        }
      }
      const introducerLinkId = this.peerIntroducers.get(frame.to);
      if (introducerLinkId && introducerLinkId !== excludeLinkId) {
        const introducer = this.links.get(introducerLinkId);
        if (introducer && introducer.isOpen()) {
          introducer.send(frame);
          return;
        }
      }
      let sentServer = false;
      for (const link of this.links.values()) {
        if (!link.isOpen() || link.id === excludeLinkId) continue;
        if (link.role === "server") {
          link.send(frame);
          sentServer = true;
        }
      }
      if (sentServer) return;
      // Mesh fallback: flood direct neighbors so multi-hop peers can deliver
      for (const link of this.links.values()) {
        if (!link.isOpen() || link.id === excludeLinkId) continue;
        link.send(frame);
      }
      return;
    }

    for (const link of this.links.values()) {
      if (!link.isOpen() || link.id === excludeLinkId) continue;
      const interested =
        link.role === "server" ||
        link.subscribedTopics.has("*") ||
        link.subscribedTopics.has(frame.topic);
      if (interested) {
        link.send(frame);
      }
    }
  }

  private routeSignal(toPeerId: string, topic: string, signal: SignalPayload): void {
    const frame: WireFrame = {
      type: FrameType.Signal,
      to: toPeerId,
      from: this.peerId,
      topic,
      signal,
    };

    // 1. Prefer an open peer that explicitly introduced `toPeerId` via PEX (peer-assisted signaling!)
    const introducerLinkId = this.peerIntroducers.get(toPeerId);
    if (introducerLinkId) {
      const introducer = this.links.get(introducerLinkId);
      if (introducer && introducer.isOpen()) {
        introducer.send(frame);
        return;
      }
    }

    // 2. Next prefer a connected signaling relay server
    for (const link of this.links.values()) {
      if (link.isOpen() && link.role === "server") {
        link.send(frame);
        return;
      }
    }

    // 3. Fallback: relay through any open direct peer link (mesh peer-assisted signaling)
    for (const link of this.links.values()) {
      if (link.isOpen() && link.remotePeerId !== toPeerId) {
        link.send(frame);
      }
    }
  }

  private async initiateNegentropy(link: PeerLink, topic: string): Promise<void> {
    if (!link.isOpen()) return;
    if (link instanceof HttpRelayLink && link.shouldOffloadToWebRTC()) return;
    const sessionKey = `${link.id}:${topic}:out`;
    if (this.activeNegSessions.has(sessionKey)) return;

    const localFloor = await this.storage.getWindowFloor();
    const sinceTs = Math.max(localFloor, link.remoteWindowFloor ?? 0);
    const items = await this.storage.getTopicNegentropyItems(topic, sinceTs);
    const neg = new Negentropy(items, { sinceTs });
    this.activeNegSessions.set(sessionKey, neg);
    this.inFlightSyncs++;
    this.emitStatus();

    const msg = neg.initiate();
    link.send({
      type: FrameType.NegOpen,
      topic,
      data: msg,
      ...(sinceTs > 0 ? { since: sinceTs } : {}),
    });
  }

  private finishNegSession(sessionKey: string): void {
    if (this.activeNegSessions.delete(sessionKey)) {
      this.inFlightSyncs = Math.max(0, this.inFlightSyncs - 1);
      this.negentropySyncsCompleted++;
      this.emitStatus();
    }
  }

  private async handleFrame(
    link: PeerLink,
    frame: WireFrame,
    byteLength: number,
  ): Promise<void> {
    const guardId = link.remotePeerId ?? link.id;
    const decision = this.guard.checkFrame(guardId, byteLength);
    if (decision === "disconnect") {
      link.close();
      return;
    }
    if (decision === "throttle") {
      return;
    }

    switch (frame.type) {
      case FrameType.Hello: {
        const hadRemoteId = link.remotePeerId !== null;
        link.remotePeerId = frame.peerId;
        if (frame.windowFloor !== undefined) {
          link.remoteWindowFloor = frame.windowFloor;
        }
        // Reset relay reconnect backoff once Hello succeeds
        for (const [url, l] of this.relayLinks.entries()) {
          if (l === link) {
            this.relayRetryCounts.delete(url);
            break;
          }
        }

        // Deterministic duplicate WebRTC link pruning (keeps smaller link.id on both sides!)
        if (link.kind === "webrtc") {
          for (const other of this.links.values()) {
            if (
              other !== link &&
              other.kind === "webrtc" &&
              other.isOpen() &&
              other.remotePeerId === frame.peerId
            ) {
              if (other.id <= link.id) {
                link.close();
                return;
              } else {
                other.close();
              }
            }
          }
          // If this link came from a public tracker (remotePeerId wasn't known at attachLink time),
          // run deterministic Negentropy initiation now that we know both peerIds!
          if (!hadRemoteId && this.peerId < frame.peerId) {
            for (const t of this.subscribedTopics) {
              void this.initiateNegentropy(link, t);
            }
          }
          // Share PEX for any topics already present on this WebRTC link
          for (const t of link.subscribedTopics) {
            this.sharePeerExchange(link, t);
          }
        }

        this.emitStatus();
        break;
      }

      case FrameType.Subscribe: {
        const newlyAdded: string[] = [];
        for (const t of frame.topics) {
          if (!link.subscribedTopics.has(t)) {
            link.subscribedTopics.add(t);
            newlyAdded.push(t);
          }
        }
        // On direct P2P links:
        // 1. Exchange known peers (PEX) so peers can negotiate connections through us even with zero signallers!
        // 2. Deterministic initiator reconciles via Negentropy.
        if (
          (link.kind === "webrtc" || link.kind === "memory") &&
          link.remotePeerId
        ) {
          for (const t of newlyAdded) {
            this.sharePeerExchange(link, t);
            if (this.peerId < link.remotePeerId && this.subscribedTopics.has(t)) {
              void this.initiateNegentropy(link, t);
            }
          }
        }
        break;
      }

      case FrameType.Unsubscribe: {
        for (const t of frame.topics) {
          link.subscribedTopics.delete(t);
        }
        break;
      }

      case FrameType.Event: {
        await this.handleIncomingEvent(link, frame.event);
        break;
      }

      case FrameType.PeerList: {
        this.handlePeerList(frame.topic, frame.peers, link);
        break;
      }

      case FrameType.Signal: {
        if (frame.to === this.peerId && frame.from) {
          // Remember which link (relay OR direct peer) delivered this signal so answer & ICE route back on it!
          this.peerIntroducers.set(frame.from, link.id);
          await this.webrtc.handleSignal(
            frame.from,
            frame.topic,
            frame.signal as SignalPayload,
          );
        } else if (frame.to && frame.to !== this.peerId) {
          // Peer-assisted signaling: forward SDP/ICE to target peer if we have a direct link to them!
          const senderId = frame.from ?? link.remotePeerId;
          if (!senderId) break;
          for (const target of this.links.values()) {
            if (
              target !== link &&
              target.isOpen() &&
              target.remotePeerId === frame.to
            ) {
              target.send({
                type: FrameType.Signal,
                to: frame.to,
                from: senderId,
                topic: frame.topic,
                signal: frame.signal,
              });
              break;
            }
          }
        }
        break;
      }

      case FrameType.NegOpen: {
        const localFloor = await this.storage.getWindowFloor();
        const sinceTs = Math.max(localFloor, frame.since ?? 0);
        const items = await this.storage.getTopicNegentropyItems(frame.topic, sinceTs);
        const neg = new Negentropy(items, { sinceTs });
        const sessionKey = `${link.id}:${frame.topic}:in`;
        this.activeNegSessions.set(sessionKey, neg);
        await this.processNegStep(link, sessionKey, frame.topic, neg, frame.data);
        break;
      }

      case FrameType.NegMsg: {
        const outKey = `${link.id}:${frame.topic}:out`;
        const inKey = `${link.id}:${frame.topic}:in`;
        const sessionKey = this.activeNegSessions.has(outKey)
          ? outKey
          : this.activeNegSessions.has(inKey)
            ? inKey
            : null;
        if (!sessionKey) return;
        const neg = this.activeNegSessions.get(sessionKey)!;
        await this.processNegStep(link, sessionKey, frame.topic, neg, frame.data);
        break;
      }

      case FrameType.NegClose: {
        this.finishNegSession(`${link.id}:${frame.topic}:out`);
        this.finishNegSession(`${link.id}:${frame.topic}:in`);
        break;
      }

      case FrameType.FetchEvents: {
        const ids = frame.ids.slice(0, 500);
        const events = await this.storage.getEventsByIds(ids);
        const BATCH_SIZE = 50;
        for (let i = 0; i < events.length; i += BATCH_SIZE) {
          link.send({
            type: FrameType.EventsBatch,
            topic: frame.topic,
            events: events.slice(i, i + BATCH_SIZE),
          });
        }
        break;
      }

      case FrameType.EventsBatch: {
        for (const ev of frame.events) {
          await this.handleIncomingEvent(link, ev, false);
        }
        break;
      }

      case FrameType.BlobFetch: {
        const chunk = await this.storage.getBlobChunk(frame.hash);
        if (chunk) {
          link.send({ type: FrameType.BlobChunk, hash: frame.hash, data: chunk });
        } else {
          link.send({ type: FrameType.BlobNotFound, hash: frame.hash });
        }
        break;
      }

      case FrameType.BlobChunk: {
        if (!verifyBlobChunk(frame.hash, frame.data)) {
          this.guard.penalize(guardId, 25);
          return;
        }
        await this.storage.putBlobChunk(frame.hash, frame.data);
        this.resolvePendingBlob(frame.hash, frame.data);
        break;
      }

      case FrameType.BlobNotFound: {
        const list = this.pendingBlobRequests.get(frame.hash);
        if (list) {
          let allDone = true;
          for (const req of list) {
            req.remainingPeers -= 1;
            if (req.remainingPeers > 0) allDone = false;
          }
          if (allDone) {
            this.resolvePendingBlob(frame.hash, null);
          }
        }
        break;
      }

      case FrameType.Ping: {
        link.send({ type: FrameType.Pong, ts: frame.ts });
        break;
      }

      case FrameType.Ephemeral: {
        if (!frame.id || this.seenEphemeral.has(frame.id)) return;
        this.seenEphemeral.add(frame.id);
        if (frame.from && !this.peerIntroducers.has(frame.from)) {
          this.peerIntroducers.set(frame.from, link.id);
        }
        const forMe = !frame.to || frame.to === this.peerId;
        if (forMe) {
          const msg: EphemeralMessage = {
            id: frame.id,
            topic: frame.topic,
            from: frame.from,
            pubkey: frame.pubkey,
            ...(frame.to !== undefined ? { to: frame.to } : {}),
            payload: frame.payload,
            ts: frame.ts,
          };
          const specific = this.ephemeralListeners.get(frame.topic);
          if (specific) {
            for (const cb of specific) cb(msg);
          }
          const wild = this.ephemeralListeners.get("*");
          if (wild) {
            for (const cb of wild) cb(msg);
          }
        }
        if (!frame.to || frame.to !== this.peerId) {
          this.forwardEphemeral(frame, link.id);
        }
        break;
      }

      case FrameType.Pong:
      case FrameType.Error:
        break;
    }
  }

  private async processNegStep(
    link: PeerLink,
    sessionKey: string,
    topic: string,
    neg: Negentropy,
    data: Uint8Array,
  ): Promise<void> {
    try {
      const step = neg.reconcile(data);
      if (step.needIds.length > 0) {
        const CHUNK = 200;
        for (let i = 0; i < step.needIds.length; i += CHUNK) {
          link.send({
            type: FrameType.FetchEvents,
            topic,
            ids: step.needIds.slice(i, i + CHUNK),
          });
        }
      }
      if (step.nextMessage) {
        link.send({ type: FrameType.NegMsg, topic, data: step.nextMessage });
      } else {
        link.send({ type: FrameType.NegClose, topic });
        this.finishNegSession(sessionKey);
      }
    } catch {
      this.guard.penalize(link.remotePeerId ?? link.id, 20);
      this.finishNegSession(sessionKey);
    }
  }

  private async handleIncomingEvent(
    link: PeerLink,
    raw: TaiiEvent,
    gossipForward = true,
  ): Promise<void> {
    if (raw && typeof raw.id === "string" && this.seenEvents.has(raw.id)) {
      return;
    }

    const check = verifyEvent(raw);
    if (!check.ok) {
      this.eventsDroppedInvalid++;
      const decision = this.guard.penalize(link.remotePeerId ?? link.id, 25);
      if (decision === "disconnect") {
        link.close();
      }
      this.emitStatus();
      return;
    }

    const event = check.event;
    if (this.validateEventCb && !this.validateEventCb(event)) {
      this.eventsDroppedInvalid++;
      this.seenEvents.add(event.id);
      this.emitStatus();
      return;
    }

    this.seenEvents.add(event.id);
    this.eventsReceived++;

    const alreadyStored = await this.storage.hasEvent(event.id);
    if (!alreadyStored) {
      await this.storage.putEvent(event);
      await this.onEventCb?.(event, link.remotePeerId ?? link.id);
    }

    if (gossipForward) {
      this.forwardEvent(event, link.id);
    }
  }

  /**
   * Peer Exchange (PEX): introduces mutually subscribed P2P neighbors to each other
   * so they can establish direct WebRTC links using us as a signaling hop (zero signaller!).
   */
  private sharePeerExchange(newLink: PeerLink, topic: string): void {
    if (!newLink.remotePeerId) return;
    const otherPeers: string[] = [];
    for (const other of this.links.values()) {
      if (other === newLink || !other.isOpen() || !other.remotePeerId) continue;
      if (other.kind !== "webrtc" && other.kind !== "memory") continue;
      if (!other.subscribedTopics.has(topic)) continue;
      otherPeers.push(other.remotePeerId);
      other.send({
        type: FrameType.PeerList,
        topic,
        peers: [newLink.remotePeerId],
      });
    }
    if (otherPeers.length > 0) {
      newLink.send({
        type: FrameType.PeerList,
        topic,
        peers: otherPeers.slice(0, 16),
      });
    }
  }

  private handlePeerList(
    topic: string,
    peers: readonly string[],
    fromLink?: PeerLink,
  ): void {
    if (!this.subscribedTopics.has(topic)) return;

    let activeForTopic = 0;
    const connectedIds = new Set<string>();
    for (const link of this.links.values()) {
      if (link.kind === "webrtc" && link.isOpen() && link.remotePeerId) {
        connectedIds.add(link.remotePeerId);
        if (link.subscribedTopics.has(topic)) activeForTopic++;
      }
    }

    if (activeForTopic >= this.targetDegree) return;
    if (connectedIds.size >= this.maxDegree) return;

    for (const remotePeerId of peers) {
      if (remotePeerId === this.peerId) continue;
      if (connectedIds.has(remotePeerId)) continue;
      if (fromLink) {
        this.peerIntroducers.set(remotePeerId, fromLink.id);
      }
      if (activeForTopic >= this.targetDegree) break;
      void this.webrtc.connectToPeer(remotePeerId, topic);
      activeForTopic++;
    }
  }

  getStats(): MeshStats {
    let webrtcPeers = 0;
    let wsRelays = 0;
    let httpRelays = 0;
    let memoryPeers = 0;
    let bytesSent = this.cumulativeBytesSent;
    let bytesReceived = this.cumulativeBytesReceived;
    const connectedPeerIds: string[] = [];

    for (const link of this.links.values()) {
      bytesSent += link.bytesSent;
      bytesReceived += link.bytesReceived;
      if (!link.isOpen()) continue;
      if (link.kind === "webrtc") webrtcPeers++;
      else if (link.kind === "websocket") wsRelays++;
      else if (link.kind === "http") httpRelays++;
      else if (link.kind === "memory") memoryPeers++;
      if (link.remotePeerId) connectedPeerIds.push(link.remotePeerId);
    }

    const totalOpen = webrtcPeers + wsRelays + httpRelays + memoryPeers;
    const publicTrackers = this.publicSignaling?.connectedTrackerCount ?? 0;
    let syncStatus: SyncStatus = "offline";
    if (totalOpen > 0 || publicTrackers > 0) {
      if (this.inFlightSyncs > 0) syncStatus = "syncing";
      else if (this.negentropySyncsCompleted > 0) syncStatus = "synced";
      else syncStatus = "idle";
    }

    return {
      peerId: this.peerId,
      webrtcPeers,
      wsRelays,
      httpRelays,
      publicTrackers,
      memoryPeers,
      natFallback: this.webrtc.natFallback && webrtcPeers === 0,
      seedersDisconnected: this.seedersDisconnected,
      syncStatus,
      subscribedTopics: Array.from(this.subscribedTopics).sort(),
      connectedPeerIds,
      relays: this.getRelays(),
      bytesSent,
      bytesReceived,
      eventsReceived: this.eventsReceived,
      eventsSent: this.eventsSent,
      eventsDroppedInvalid: this.eventsDroppedInvalid,
      negentropySyncsCompleted: this.negentropySyncsCompleted,
    };
  }

  private emitStatus(): void {
    this.onStatusChangeCb?.(this.getStats());
  }

  close(): void {
    this.closed = true;
    for (const timer of this.reconnectTimers.values()) {
      clearTimeout(timer);
    }
    this.reconnectTimers.clear();
    for (const hash of Array.from(this.pendingBlobRequests.keys())) {
      this.resolvePendingBlob(hash, null);
    }
    this.publicSignaling?.close();
    this.webrtc.closeAll();
    for (const link of Array.from(this.links.values())) {
      link.close();
    }
    this.links.clear();
    this.relayLinks.clear();
    this.activeNegSessions.clear();
  }
}

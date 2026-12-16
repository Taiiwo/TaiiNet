import { randomLocalId, sha256Hex } from "@taiinet/core";
import { WebRTCPeerLink } from "./transport.ts";

export const DEFAULT_PUBLIC_WEBTORRENT_TRACKERS = [
  "wss://tracker.openwebtorrent.com",
  "wss://tracker.webtorrent.dev",
];

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
];

export interface WebTorrentSignalingOptions {
  localPeerId: string;
  /** Namespace prefix (e.g. window.location.host) so dev & prod swarms stay isolated */
  namespace?: string;
  trackers?: string[];
  iceServers?: RTCIceServer[];
  disableWebRTC?: boolean;
  getConnectedWebRTCCount: () => number;
  targetDegree: number;
  onPeerLink: (link: WebRTCPeerLink, topic: string) => void;
  onTrackerStatusChange?: (connectedTrackers: number) => void;
}

interface PendingOffer {
  pc: RTCPeerConnection;
  dc: RTCDataChannel;
  topic: string;
  createdAt: number;
  accepted: boolean;
}

function waitForIceGathering(
  pc: RTCPeerConnection,
  timeoutMs = 1500,
): Promise<void> {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      pc.removeEventListener("icegatheringstatechange", onState);
      resolve();
    };
    const onState = () => {
      if (pc.iceGatheringState === "complete") finish();
    };
    const timer = setTimeout(finish, timeoutMs);
    pc.addEventListener("icegatheringstatechange", onState);
  });
}

/**
 * Zero-server WebRTC signaling using open public WebTorrent WSS trackers.
 * Exchanges only non-trickle WebRTC SDP offers/answers keyed by an opaque 20-char
 * SHA-256 hash of `(namespace, topic)` — zero application data ever touches the tracker.
 */
export class WebTorrentSignaling {
  private readonly opts: WebTorrentSignalingOptions;
  private readonly trackers: string[];
  private readonly iceServers: RTCIceServer[];
  private readonly trackerPeerId: string;
  private readonly namespace: string;

  private readonly sockets = new Map<string, WebSocket>();
  private readonly reconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly topicToHash = new Map<string, string>();
  private readonly hashToTopic = new Map<string, string>();
  private readonly pendingOffers = new Map<string, PendingOffer>();
  private readonly seenRemoteOffers = new Set<string>();
  private announceTimer: ReturnType<typeof setInterval> | null = null;
  private closed = false;

  constructor(opts: WebTorrentSignalingOptions) {
    this.opts = opts;
    this.trackers = opts.trackers ?? DEFAULT_PUBLIC_WEBTORRENT_TRACKERS;
    this.iceServers = opts.iceServers ?? DEFAULT_ICE_SERVERS;
    this.namespace = opts.namespace ?? "taiinet-v1";
    // Standard 20-char ASCII WebTorrent peer_id
    const suffix = opts.localPeerId.replace(/[^a-zA-Z0-9]/g, "").slice(0, 14);
    this.trackerPeerId = `-TN01-${suffix.padEnd(14, "0")}`;
  }

  get connectedTrackerCount(): number {
    let count = 0;
    for (const ws of this.sockets.values()) {
      if (ws.readyState === WebSocket.OPEN) count++;
    }
    return count;
  }

  start(): void {
    if (
      this.closed ||
      this.opts.disableWebRTC ||
      typeof globalThis.RTCPeerConnection !== "function" ||
      typeof globalThis.WebSocket !== "function"
    ) {
      return;
    }

    for (const url of this.trackers) {
      this.connectTracker(url);
    }

    if (!this.announceTimer) {
      this.announceTimer = setInterval(() => {
        this.pruneStaleOffers();
        if (this.opts.getConnectedWebRTCCount() < this.opts.targetDegree) {
          for (const topic of this.topicToHash.keys()) {
            void this.announceTopic(topic);
          }
        }
      }, 15_000);
    }
  }

  addTopic(topic: string): void {
    if (this.closed || this.opts.disableWebRTC) return;
    if (this.topicToHash.has(topic)) return;
    // Only announce up to 2 core topics on public trackers (e.g. idx:posts:*)
    // because once WebRTC opens, all subscribed topics multiplex over that single DataChannel!
    if (this.topicToHash.size >= 2) return;

    const infoHash = sha256Hex(`${this.namespace}:${topic}`).slice(0, 20);
    this.topicToHash.set(topic, infoHash);
    this.hashToTopic.set(infoHash, topic);
    void this.announceTopic(topic);
  }

  removeTopic(topic: string): void {
    const hash = this.topicToHash.get(topic);
    if (!hash) return;
    this.topicToHash.delete(topic);
    this.hashToTopic.delete(hash);
  }

  private connectTracker(url: string): void {
    if (this.closed) return;
    if (this.sockets.has(url)) return;

    try {
      const ws = new WebSocket(url);
      this.sockets.set(url, ws);

      ws.addEventListener("open", () => {
        if (this.closed) {
          ws.close();
          return;
        }
        this.opts.onTrackerStatusChange?.(this.connectedTrackerCount);
        for (const topic of this.topicToHash.keys()) {
          void this.announceTopicOnSocket(ws, topic);
        }
      });

      ws.addEventListener("message", (ev) => {
        if (typeof ev.data !== "string") return;
        try {
          const msg = JSON.parse(ev.data) as Record<string, any>;
          void this.handleTrackerMessage(ws, msg);
        } catch {
          // ignore malformed
        }
      });

      ws.addEventListener("close", () => {
        this.sockets.delete(url);
        this.opts.onTrackerStatusChange?.(this.connectedTrackerCount);
        if (!this.closed && !this.reconnectTimers.has(url)) {
          const t = setTimeout(() => {
            this.reconnectTimers.delete(url);
            this.connectTracker(url);
          }, 5000);
          this.reconnectTimers.set(url, t);
        }
      });

      ws.addEventListener("error", () => {
        // close follows
      });
    } catch {
      // ignore invalid URL
    }
  }

  private async announceTopic(topic: string): Promise<void> {
    if (this.closed || this.opts.disableWebRTC) return;
    if (this.opts.getConnectedWebRTCCount() >= this.opts.targetDegree) return;
    for (const ws of this.sockets.values()) {
      if (ws.readyState === WebSocket.OPEN) {
        await this.announceTopicOnSocket(ws, topic);
      }
    }
  }

  private async createOffersForTopic(
    topic: string,
    count: number,
  ): Promise<{ offer_id: string; offer: { type: "offer"; sdp: string } }[]> {
    const offers: { offer_id: string; offer: { type: "offer"; sdp: string } }[] = [];
    for (let i = 0; i < count; i++) {
      if (this.closed) break;
      try {
        const pc = new RTCPeerConnection({ iceServers: this.iceServers });
        const dc = pc.createDataChannel("taiinet-v1", { ordered: true });
        dc.binaryType = "arraybuffer";
        const offerId = randomLocalId(10);

        const pending: PendingOffer = {
          pc,
          dc,
          topic,
          createdAt: Date.now(),
          accepted: false,
        };
        this.pendingOffers.set(offerId, pending);

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        await waitForIceGathering(pc, 1200);

        const fullSdp = pc.localDescription?.sdp;
        if (!fullSdp) {
          pc.close();
          this.pendingOffers.delete(offerId);
          continue;
        }

        dc.onopen = () => {
          pending.accepted = true;
          this.pendingOffers.delete(offerId);
          const link = new WebRTCPeerLink(
            `rtc:wt:${offerId}`,
            null,
            pc,
            dc,
          );
          this.opts.onPeerLink(link, topic);
        };

        offers.push({
          offer_id: offerId,
          offer: { type: "offer", sdp: fullSdp },
        });
      } catch {
        // skip failed offer creation
      }
    }
    return offers;
  }

  private async announceTopicOnSocket(ws: WebSocket, topic: string): Promise<void> {
    if (ws.readyState !== WebSocket.OPEN || this.closed) return;
    const infoHash = this.topicToHash.get(topic);
    if (!infoHash) return;

    const needed = Math.max(
      1,
      Math.min(3, this.opts.targetDegree - this.opts.getConnectedWebRTCCount()),
    );
    const offers = await this.createOffersForTopic(topic, needed);
    if (ws.readyState !== WebSocket.OPEN || offers.length === 0) return;

    ws.send(
      JSON.stringify({
        action: "announce",
        info_hash: infoHash,
        peer_id: this.trackerPeerId,
        numwant: needed,
        uploaded: 0,
        downloaded: 0,
        left: 1,
        offers,
      }),
    );
  }

  private async handleTrackerMessage(
    ws: WebSocket,
    msg: Record<string, any>,
  ): Promise<void> {
    if (this.closed) return;
    const infoHash = typeof msg.info_hash === "string" ? msg.info_hash : null;
    if (!infoHash) return;
    const topic = this.hashToTopic.get(infoHash);
    if (!topic) return;

    const remotePeerId = typeof msg.peer_id === "string" ? msg.peer_id : null;
    if (!remotePeerId || remotePeerId === this.trackerPeerId) return;

    // Incoming WebRTC Offer from another peer -> answer with gathered ICE candidates
    if (msg.offer && typeof msg.offer_id === "string") {
      if (this.opts.getConnectedWebRTCCount() >= this.opts.targetDegree + 2) {
        return;
      }
      const offerKey = `${remotePeerId}:${msg.offer_id}`;
      if (this.seenRemoteOffers.has(offerKey)) return;
      this.seenRemoteOffers.add(offerKey);
      if (this.seenRemoteOffers.size > 500) this.seenRemoteOffers.clear();

      try {
        const pc = new RTCPeerConnection({ iceServers: this.iceServers });
        pc.ondatachannel = (ev) => {
          const dc = ev.channel;
          dc.binaryType = "arraybuffer";
          const attach = () => {
            const link = new WebRTCPeerLink(
              `rtc:wt:${msg.offer_id}`,
              null,
              pc,
              dc,
            );
            this.opts.onPeerLink(link, topic);
          };
          if (dc.readyState === "open") attach();
          else dc.onopen = attach;
        };

        await pc.setRemoteDescription(new RTCSessionDescription(msg.offer));
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        await waitForIceGathering(pc, 1200);

        const fullSdp = pc.localDescription?.sdp;
        if (fullSdp && ws.readyState === WebSocket.OPEN) {
          ws.send(
            JSON.stringify({
              action: "announce",
              info_hash: infoHash,
              peer_id: this.trackerPeerId,
              to_peer_id: remotePeerId,
              offer_id: msg.offer_id,
              answer: { type: "answer", sdp: fullSdp },
            }),
          );
        }
      } catch {
        // ignore failed incoming offer
      }
      return;
    }

    // Incoming Answer to one of our pending offers
    if (msg.answer && typeof msg.offer_id === "string") {
      const pending = this.pendingOffers.get(msg.offer_id);
      if (!pending || pending.accepted) return;
      try {
        if (pending.pc.signalingState === "have-local-offer") {
          await pending.pc.setRemoteDescription(
            new RTCSessionDescription(msg.answer),
          );
        }
      } catch {
        pending.pc.close();
        this.pendingOffers.delete(msg.offer_id);
      }
    }
  }

  private pruneStaleOffers(): void {
    const cutoff = Date.now() - 25_000;
    for (const [id, entry] of this.pendingOffers.entries()) {
      if (!entry.accepted && entry.createdAt < cutoff) {
        try {
          entry.pc.close();
        } catch {}
        this.pendingOffers.delete(id);
      }
    }
  }

  close(): void {
    this.closed = true;
    if (this.announceTimer) {
      clearInterval(this.announceTimer);
      this.announceTimer = null;
    }
    for (const t of this.reconnectTimers.values()) clearTimeout(t);
    this.reconnectTimers.clear();
    for (const ws of this.sockets.values()) {
      try {
        ws.close();
      } catch {}
    }
    this.sockets.clear();
    for (const entry of this.pendingOffers.values()) {
      if (!entry.accepted) {
        try {
          entry.pc.close();
        } catch {}
      }
    }
    this.pendingOffers.clear();
  }
}

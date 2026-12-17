import { WebRTCPeerLink } from "./transport.ts";

export interface WebRTCManagerOptions {
  localPeerId: string;
  iceServers?: RTCIceServer[];
  iceTimeoutMs?: number;
  /** Optional WebRTC ICE transport policy ("relay" hides host/STUN IPs via TURN) */
  iceTransportPolicy?: RTCIceTransportPolicy;
  /** Testing/diagnostic override to simulate strict NAT blocking WebRTC */
  disableWebRTC?: boolean;
  sendSignal: (toPeerId: string, topic: string, signal: SignalPayload) => void;
  onPeerLink: (link: WebRTCPeerLink, topic: string) => void;
  onFallbackTriggered?: (remotePeerId: string, reason: string) => void;
}

export type SignalPayload =
  | { kind: "offer"; sdp: RTCSessionDescriptionInit }
  | { kind: "answer"; sdp: RTCSessionDescriptionInit }
  | { kind: "candidate"; candidate: RTCIceCandidateInit };

interface PendingConnection {
  pc: RTCPeerConnection;
  topic: string;
  timer: ReturnType<typeof setTimeout>;
  pendingCandidates: RTCIceCandidateInit[];
  established: boolean;
}

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
];

export class WebRTCManager {
  private readonly pending = new Map<string, PendingConnection>();
  private readonly iceServers: RTCIceServer[];
  private readonly iceTimeoutMs: number;
  public natFallback = false;

  private readonly opts: WebRTCManagerOptions;

  constructor(opts: WebRTCManagerOptions) {
    this.opts = opts;
    this.iceServers = opts.iceServers ?? DEFAULT_ICE_SERVERS;
    this.iceTimeoutMs = opts.iceTimeoutMs ?? 8000;
  }

  hasPendingHandshakes(): boolean {
    return this.pending.size > 0;
  }

  static isSupported(): boolean {
    return typeof globalThis.RTCPeerConnection === "function";
  }

  async connectToPeer(remotePeerId: string, topic: string): Promise<void> {
    if (this.opts.disableWebRTC || !WebRTCManager.isSupported()) {
      this.natFallback = true;
      this.opts.onFallbackTriggered?.(remotePeerId, "WebRTC disabled or unavailable");
      return;
    }
    if (remotePeerId === this.opts.localPeerId) return;
    if (this.pending.has(remotePeerId)) return;

    // Deterministic tie-breaker prevents offer glare
    if (this.opts.localPeerId > remotePeerId) return;

    const pc = this.createPeerConnection(remotePeerId, topic);
    const dc = pc.createDataChannel("taiinet-v1", { ordered: true });
    this.attachDataChannel(remotePeerId, topic, pc, dc);

    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      this.opts.sendSignal(remotePeerId, topic, { kind: "offer", sdp: offer });
    } catch (err) {
      this.failPending(
        remotePeerId,
        `offer failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async handleSignal(
    fromPeerId: string,
    topic: string,
    signal: SignalPayload,
  ): Promise<void> {
    if (this.opts.disableWebRTC || !WebRTCManager.isSupported()) {
      this.natFallback = true;
      this.opts.onFallbackTriggered?.(fromPeerId, "WebRTC disabled or unavailable");
      return;
    }

    if (signal.kind === "offer") {
      // Tear down stale attempt if remote sent fresh offer
      if (this.pending.has(fromPeerId)) {
        this.cleanupPending(fromPeerId, true);
      }
      const pc = this.createPeerConnection(fromPeerId, topic);
      pc.ondatachannel = (ev) => {
        this.attachDataChannel(fromPeerId, topic, pc, ev.channel);
      };

      try {
        await pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
        const entry = this.pending.get(fromPeerId);
        if (entry) {
          for (const cand of entry.pendingCandidates) {
            await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
          }
          entry.pendingCandidates = [];
        }
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        this.opts.sendSignal(fromPeerId, topic, { kind: "answer", sdp: answer });
      } catch (err) {
        this.failPending(
          fromPeerId,
          `answer failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    } else if (signal.kind === "answer") {
      const entry = this.pending.get(fromPeerId);
      if (!entry) return;
      try {
        if (entry.pc.signalingState === "have-local-offer") {
          await entry.pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
          for (const cand of entry.pendingCandidates) {
            await entry.pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
          }
          entry.pendingCandidates = [];
        }
      } catch (err) {
        this.failPending(
          fromPeerId,
          `setRemoteDescription failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    } else if (signal.kind === "candidate") {
      const entry = this.pending.get(fromPeerId);
      if (!entry) return;
      if (entry.pc.remoteDescription) {
        await entry.pc
          .addIceCandidate(new RTCIceCandidate(signal.candidate))
          .catch(() => {});
      } else {
        entry.pendingCandidates.push(signal.candidate);
      }
    }
  }

  private createPeerConnection(
    remotePeerId: string,
    topic: string,
  ): RTCPeerConnection {
    const pc = new RTCPeerConnection({
      iceServers: this.iceServers,
      ...(this.opts.iceTransportPolicy
        ? { iceTransportPolicy: this.opts.iceTransportPolicy }
        : {}),
    });

    const timer = setTimeout(() => {
      const entry = this.pending.get(remotePeerId);
      if (entry && !entry.established) {
        this.failPending(remotePeerId, `ICE timeout after ${this.iceTimeoutMs}ms`);
      }
    }, this.iceTimeoutMs);

    this.pending.set(remotePeerId, {
      pc,
      topic,
      timer,
      pendingCandidates: [],
      established: false,
    });

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        this.opts.sendSignal(remotePeerId, topic, {
          kind: "candidate",
          candidate: ev.candidate.toJSON(),
        });
      }
    };

    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === "failed") {
        this.failPending(remotePeerId, "ICE connection failed");
      }
    };

    return pc;
  }

  private attachDataChannel(
    remotePeerId: string,
    topic: string,
    pc: RTCPeerConnection,
    dc: RTCDataChannel,
  ): void {
    dc.binaryType = "arraybuffer";
    dc.onopen = () => {
      const entry = this.pending.get(remotePeerId);
      if (entry) {
        entry.established = true;
        clearTimeout(entry.timer);
        this.pending.delete(remotePeerId);
      }
      this.natFallback = false;
      const link = new WebRTCPeerLink(
        `rtc:${remotePeerId}`,
        remotePeerId,
        pc,
        dc,
      );
      this.opts.onPeerLink(link, topic);
    };
  }

  private failPending(remotePeerId: string, reason: string): void {
    const entry = this.pending.get(remotePeerId);
    if (!entry || entry.established) return;
    this.cleanupPending(remotePeerId, true);
    this.natFallback = true;
    this.opts.onFallbackTriggered?.(remotePeerId, reason);
  }

  private cleanupPending(remotePeerId: string, closePc: boolean): void {
    const entry = this.pending.get(remotePeerId);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.pending.delete(remotePeerId);
    if (closePc) {
      try {
        entry.pc.close();
      } catch {}
    }
  }

  closeAll(): void {
    for (const peerId of Array.from(this.pending.keys())) {
      this.cleanupPending(peerId, true);
    }
  }
}

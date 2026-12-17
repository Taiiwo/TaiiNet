import type { EphemeralMessage, MeshNode } from "@taiinet/mesh";
import {
  computeDaisyChainTree,
  type DaisyChainTopology,
  type StageParticipantInfo,
  type StageRole,
} from "./tree.ts";

export interface StageRemoteStream {
  peerId: string;
  pubkey: string;
  stream: MediaStream;
  isRelayed: boolean;
}

export interface MediaFrameCipher {
  encrypt(frameBytes: Uint8Array, senderPubkey: string, counter: number): Uint8Array;
  decrypt(encoded: Uint8Array, senderPubkey: string): { frameBytes: Uint8Array };
}

export interface StageEngineSnapshot {
  roomId: string;
  connected: boolean;
  localPeerId: string;
  localPubkey: string;
  role: StageRole;
  micOn: boolean;
  camOn: boolean;
  screenOn: boolean;
  handRaised: boolean;
  maxChildren: number;
  e2eeActive: boolean;
  participants: StageParticipantInfo[];
  topology: DaisyChainTopology;
  localStream: MediaStream | null;
  remoteStreams: StageRemoteStream[];
  mediaError: string | null;
}

export interface StageMediaEngineOptions {
  roomId: string;
  mesh: MeshNode;
  pubkey: string;
  displayName?: string;
  role: StageRole;
  maxChildren?: number;
  uplinkScore?: number;
  iceServers?: RTCIceServer[];
  /** Optional WebRTC ICE transport policy ("relay" hides host/STUN IPs via TURN) */
  iceTransportPolicy?: RTCIceTransportPolicy;
  /** Optional RBAC authorizer: returns false if a pubkey is NOT permitted to act as a speaker */
  canSpeak?: (pubkey: string) => boolean;
  /** Optional SFrame-style E2EE WebRTC frame cipher (encryptMediaFrame/decryptMediaFrame) */
  frameCipher?: MediaFrameCipher;
  onStateChange?: (snapshot: StageEngineSnapshot) => void;
}

type StageSignalPayload =
  | {
      kind: "stage.hello";
      role: StageRole;
      maxChildren: number;
      uplinkScore: number;
      joinedAt: number;
      handRaised: boolean;
      micOn: boolean;
      camOn: boolean;
      screenOn: boolean;
      displayName?: string;
    }
  | { kind: "stage.leave" }
  | {
      kind: "stage.rtc";
      channel: "speaker" | "relay";
      description?: RTCSessionDescriptionInit;
      candidate?: RTCIceCandidateInit;
    };

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
];

const PARTICIPANT_TTL_MS = 9_000;

/**
 * Pure-WebRTC Voice, Webcam, Screen Share, and Daisy-Chained Stage Rebroadcast Engine.
 *
 * All SDP/ICE signaling travels over TaiiNet's unpersisted `FrameType.Ephemeral` channel
 * (through WebRTC peers, WebSocket relays, OR Vercel free-tier `/api/taiinet/signal`),
 * while 100% of audio/video bytes flow strictly peer-to-peer.
 */
export class StageMediaEngine {
  private readonly roomId: string;
  private readonly topic: string;
  private readonly mesh: MeshNode;
  private readonly pubkey: string;
  private readonly displayName?: string;
  private readonly iceServers: RTCIceServer[];
  private readonly iceTransportPolicy?: RTCIceTransportPolicy;
  private readonly canSpeakCb?: (pubkey: string) => boolean;
  private readonly frameCipher?: MediaFrameCipher;
  private frameCounter = 0;
  private readonly onStateChangeCb?: (snapshot: StageEngineSnapshot) => void;
  /** Relays demoted to uplinkScore=0 after failing downstream packet delivery checks */
  private readonly demotedRelays = new Set<string>();
  private readonly relayLastBytes = new Map<string, { bytes: number; stallChecks: number }>();

  private role: StageRole;
  private maxChildren: number;
  private uplinkScore: number;
  private readonly joinedAt: number;
  private micOn = false;
  private camOn = false;
  private screenOn = false;
  private handRaised = false;
  private mediaError: string | null = null;
  private closed = false;

  private localAudioTrack: MediaStreamTrack | null = null;
  private localVideoTrack: MediaStreamTrack | null = null;
  private localScreenTrack: MediaStreamTrack | null = null;
  private localStream: MediaStream | null = null;

  /** Remote streams received (directly from speakers or from our upstream daisy-chain parent) */
  private readonly remoteStreams = new Map<string, StageRemoteStream>();
  /** Active WebRTC peer connections keyed by `${channel}:${remotePeerId}` */
  private readonly peerConnections = new Map<string, RTCPeerConnection>();
  /** Live participant roster keyed by peerId */
  private readonly participants = new Map<
    string,
    { info: StageParticipantInfo; lastSeen: number }
  >();

  private topology: DaisyChainTopology = {
    speakerIds: [],
    parentByPeer: {},
    childrenByPeer: {},
    tierByPeer: {},
    orphanedPeers: [],
  };

  private unsubEphemeral: (() => void) | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  constructor(opts: StageMediaEngineOptions) {
    this.roomId = opts.roomId;
    this.topic = `eph:stage:${opts.roomId}`;
    this.mesh = opts.mesh;
    this.pubkey = opts.pubkey;
    this.displayName = opts.displayName;
    this.role = opts.role;
    this.maxChildren = opts.maxChildren ?? 3;
    this.uplinkScore = opts.uplinkScore ?? (opts.maxChildren === 0 ? 0 : 100);
    this.joinedAt = Date.now();
    this.iceServers = opts.iceServers ?? DEFAULT_ICE_SERVERS;
    this.iceTransportPolicy = opts.iceTransportPolicy;
    this.canSpeakCb = opts.canSpeak;
    this.frameCipher = opts.frameCipher;
    this.onStateChangeCb = opts.onStateChange;

    this.mesh.subscribe([this.topic]);
    this.unsubEphemeral = this.mesh.onEphemeral(this.topic, (msg) =>
      this.handleEphemeral(msg),
    );

    this.upsertLocalParticipant();
    this.broadcastHello();
    this.heartbeatTimer = setInterval(() => {
      this.pruneStaleParticipants();
      void this.monitorUpstreamRelayHealth();
      this.broadcastHello();
    }, 2500);
    this.emitSnapshot();
  }

  private upsertLocalParticipant(): void {
    this.participants.set(this.mesh.peerId, {
      info: {
        peerId: this.mesh.peerId,
        pubkey: this.pubkey,
        role: this.role,
        maxChildren: this.maxChildren,
        uplinkScore: this.uplinkScore,
        joinedAt: this.joinedAt,
        handRaised: this.handRaised,
        micOn: this.micOn,
        camOn: this.camOn,
        screenOn: this.screenOn,
        displayName: this.displayName,
      },
      lastSeen: Date.now(),
    });
    this.recomputeTopology();
  }

  private broadcastHello(): void {
    if (this.closed) return;
    const payload: StageSignalPayload = {
      kind: "stage.hello",
      role: this.role,
      maxChildren: this.maxChildren,
      uplinkScore: this.uplinkScore,
      joinedAt: this.joinedAt,
      handRaised: this.handRaised,
      micOn: this.micOn,
      camOn: this.camOn,
      screenOn: this.screenOn,
      displayName: this.displayName,
    };
    this.mesh.publishEphemeral(this.topic, payload);
  }

  private pruneStaleParticipants(): void {
    const now = Date.now();
    let changed = false;
    for (const [peerId, entry] of this.participants.entries()) {
      if (peerId === this.mesh.peerId) continue;
      if (now - entry.lastSeen > PARTICIPANT_TTL_MS) {
        this.participants.delete(peerId);
        this.cleanupPeerConnections(peerId);
        changed = true;
      }
    }
    if (changed) {
      this.recomputeTopology();
      this.emitSnapshot();
    }
  }

  private handleEphemeral(msg: EphemeralMessage): void {
    if (this.closed || msg.from === this.mesh.peerId) return;
    const p = msg.payload as StageSignalPayload | null;
    if (!p || typeof p !== "object") return;

    if (p.kind === "stage.hello") {
      const existed = this.participants.has(msg.from);
      // Enforce RBAC speaker authorization: non-authorized peers cannot self-promote to speaker!
      const effectiveRole: StageRole =
        p.role === "speaker" && this.canSpeakCb && !this.canSpeakCb(msg.pubkey)
          ? "audience"
          : p.role === "speaker"
            ? "speaker"
            : "audience";
      const safeMaxChildren = Math.max(0, Math.min(8, Math.floor(Number(p.maxChildren) || 0)));
      const safeUplinkScore = Math.max(0, Math.min(300, Number(p.uplinkScore) || 0));
      this.participants.set(msg.from, {
        info: {
          peerId: msg.from,
          pubkey: msg.pubkey,
          role: effectiveRole,
          maxChildren: safeMaxChildren,
          uplinkScore: safeUplinkScore,
          joinedAt: p.joinedAt,
          handRaised: Boolean(p.handRaised),
          micOn: effectiveRole === "speaker" && Boolean(p.micOn),
          camOn: effectiveRole === "speaker" && Boolean(p.camOn),
          screenOn: effectiveRole === "speaker" && Boolean(p.screenOn),
          displayName: typeof p.displayName === "string" ? p.displayName.slice(0, 64) : undefined,
        },
        lastSeen: Date.now(),
      });
      this.recomputeTopology();
      if (!existed) {
        this.broadcastHello();
      }
      this.emitSnapshot();
      return;
    }

    if (p.kind === "stage.leave") {
      this.participants.delete(msg.from);
      this.cleanupPeerConnections(msg.from);
      this.recomputeTopology();
      this.emitSnapshot();
      return;
    }

    if (p.kind === "stage.rtc") {
      void this.handleRtcSignal(msg.from, msg.pubkey, p);
    }
  }

  /**
   * Monitors inbound RTP byte delivery from our assigned upstream daisy-chain relay.
   * If a malicious/broken Tier-1/Tier-2 relay silently drops frames while speakers are active,
   * we demote its local uplink score to 0 and recompute the tree to route around it!
   */
  private async monitorUpstreamRelayHealth(): Promise<void> {
    if (this.closed || this.role !== "audience") return;
    const parentId = this.topology.parentByPeer[this.mesh.peerId];
    if (!parentId) return;
    // Only monitor non-speaker audience relays
    const parentInfo = this.participants.get(parentId)?.info;
    if (!parentInfo || parentInfo.role === "speaker") return;
    const anySpeakerActive = Array.from(this.participants.values()).some(
      (e) =>
        e.info.role === "speaker" &&
        (e.info.micOn || e.info.camOn || e.info.screenOn),
    );
    if (!anySpeakerActive) return;

    const pc = this.peerConnections.get(`relay:${parentId}`);
    if (!pc || typeof pc.getStats !== "function") return;
    try {
      const stats = await pc.getStats();
      let totalInboundBytes = 0;
      stats.forEach((report: any) => {
        if (report.type === "inbound-rtp" && typeof report.bytesReceived === "number") {
          totalInboundBytes += report.bytesReceived;
        }
      });
      const prev = this.relayLastBytes.get(parentId);
      if (prev && totalInboundBytes <= prev.bytes) {
        const stalls = prev.stallChecks + 1;
        this.relayLastBytes.set(parentId, { bytes: totalInboundBytes, stallChecks: stalls });
        if (stalls >= 3) {
          this.demoteRelayPeer(parentId);
        }
      } else {
        this.relayLastBytes.set(parentId, { bytes: totalInboundBytes, stallChecks: 0 });
      }
    } catch {
      // ignore stats errors on closing connections
    }
  }

  /** Demotes a stalling or censoring relay peer locally so the tree routes around it. */
  demoteRelayPeer(peerId: string): void {
    if (this.demotedRelays.has(peerId)) return;
    this.demotedRelays.add(peerId);
    this.cleanupPeerConnections(peerId);
    this.recomputeTopology();
    this.emitSnapshot();
  }

  private recomputeTopology(): void {
    const list = Array.from(this.participants.values()).map((e) =>
      this.demotedRelays.has(e.info.peerId)
        ? { ...e.info, uplinkScore: 0, maxChildren: 0 }
        : e.info,
    );
    this.topology = computeDaisyChainTree(list, 3);
    this.reconcilePeerConnections();
  }

  private reconcilePeerConnections(): void {
    if (typeof RTCPeerConnection === "undefined" || this.closed) return;

    const myId = this.mesh.peerId;
    const desiredOutbound = new Set<string>();

    // 1. Speakers establish full-mesh connections with all other speakers
    if (this.role === "speaker") {
      for (const otherSpeaker of this.topology.speakerIds) {
        if (otherSpeaker === myId) continue;
        desiredOutbound.add(`speaker:${otherSpeaker}`);
        // Lexicographically smaller peer initiates offer to prevent glare
        if (myId < otherSpeaker && !this.peerConnections.has(`speaker:${otherSpeaker}`)) {
          void this.openPeerConnection(otherSpeaker, "speaker", true);
        }
      }
    }

    // 2. Daisy-Chain Relay: every parent (Tier-0 speaker or Tier-K audience) pushes
    //    live tracks downstream to its assigned children!
    const myChildren = this.topology.childrenByPeer[myId] ?? [];
    for (const childId of myChildren) {
      desiredOutbound.add(`relay:${childId}`);
      if (!this.peerConnections.has(`relay:${childId}`)) {
        void this.openPeerConnection(childId, "relay", true);
      }
    }

    // 3. Keep inbound connection from our assigned upstream parent (if audience)
    const myParent = this.topology.parentByPeer[myId];
    if (myParent) {
      desiredOutbound.add(`relay:${myParent}`);
    }

    // Prune stale connections no longer in our active topology
    for (const [key, pc] of this.peerConnections.entries()) {
      if (!desiredOutbound.has(key)) {
        try {
          pc.close();
        } catch {}
        this.peerConnections.delete(key);
        const peerId = key.split(":")[1];
        if (peerId && !this.hasAnyConnectionTo(peerId)) {
          this.remoteStreams.delete(peerId);
        }
      }
    }
  }

  private hasAnyConnectionTo(peerId: string): boolean {
    return (
      this.peerConnections.has(`speaker:${peerId}`) ||
      this.peerConnections.has(`relay:${peerId}`)
    );
  }

  private getTracksToForward(channel: "speaker" | "relay"): MediaStreamTrack[] {
    const tracks: MediaStreamTrack[] = [];
    if (this.role === "speaker") {
      if (this.localAudioTrack && this.localAudioTrack.readyState === "live") {
        tracks.push(this.localAudioTrack);
      }
      if (this.localVideoTrack && this.localVideoTrack.readyState === "live") {
        tracks.push(this.localVideoTrack);
      }
      if (this.localScreenTrack && this.localScreenTrack.readyState === "live") {
        tracks.push(this.localScreenTrack);
      }
    }

    // For daisy-chained audience rebroadcasting, forward live tracks received from
    // upstream parent (or other speakers) down to our child viewers!
    if (channel === "relay") {
      const seenTrackIds = new Set(tracks.map((t) => t.id));
      for (const rs of this.remoteStreams.values()) {
        for (const t of rs.stream.getTracks()) {
          if (t.readyState === "live" && !seenTrackIds.has(t.id)) {
            tracks.push(t);
            seenTrackIds.add(t.id);
          }
        }
      }
    }
    return tracks;
  }

  private async openPeerConnection(
    remotePeerId: string,
    channel: "speaker" | "relay",
    initiator: boolean,
  ): Promise<RTCPeerConnection> {
    const key = `${channel}:${remotePeerId}`;
    const existing = this.peerConnections.get(key);
    if (existing) return existing;

    const pc = new RTCPeerConnection({
      iceServers: this.iceServers,
      ...(this.iceTransportPolicy
        ? { iceTransportPolicy: this.iceTransportPolicy }
        : {}),
      ...(this.frameCipher ? ({ encodedInsertableStreams: true } as any) : {}),
    });
    this.peerConnections.set(key, pc);

    const outgoingTracks = this.getTracksToForward(channel);
    const outStream = new MediaStream(outgoingTracks);
    for (const track of outgoingTracks) {
      const sender = pc.addTrack(track, outStream);
      this.attachSenderSFrame(sender);
    }

    pc.onicecandidate = (ev) => {
      if (ev.candidate && !this.closed) {
        this.mesh.publishEphemeral(
          this.topic,
          {
            kind: "stage.rtc",
            channel,
            candidate: ev.candidate.toJSON(),
          } satisfies StageSignalPayload,
          remotePeerId,
        );
      }
    };

    pc.ontrack = (ev) => {
      const participant = this.participants.get(remotePeerId)?.info;
      this.attachReceiverSFrame(ev.receiver, participant?.pubkey ?? remotePeerId);
      const stream = ev.streams[0] ?? new MediaStream([ev.track]);
      this.remoteStreams.set(remotePeerId, {
        peerId: remotePeerId,
        pubkey: participant?.pubkey ?? remotePeerId,
        stream,
        isRelayed: channel === "relay" && this.role === "audience",
      });
      // Immediately rebroadcast newly arrived upstream tracks to any downstream audience children!
      this.syncTracksToAllPeers();
      this.emitSnapshot();
    };

    pc.onconnectionstatechange = () => {
      if (
        pc.connectionState === "failed" ||
        pc.connectionState === "closed"
      ) {
        this.peerConnections.delete(key);
        if (!this.hasAnyConnectionTo(remotePeerId)) {
          this.remoteStreams.delete(remotePeerId);
        }
        this.emitSnapshot();
      }
    };

    if (initiator) {
      // Ensure SDP has receive transceivers even if broadcaster hasn't toggled mic yet
      if (outgoingTracks.length === 0) {
        pc.addTransceiver("audio", { direction: "sendrecv" });
        pc.addTransceiver("video", { direction: "sendrecv" });
      }
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      this.mesh.publishEphemeral(
        this.topic,
        {
          kind: "stage.rtc",
          channel,
          description: pc.localDescription?.toJSON(),
        } satisfies StageSignalPayload,
        remotePeerId,
      );
    }

    return pc;
  }

  private async handleRtcSignal(
    fromPeerId: string,
    _fromPubkey: string,
    signal: Extract<StageSignalPayload, { kind: "stage.rtc" }>,
  ): Promise<void> {
    if (typeof RTCPeerConnection === "undefined" || this.closed) return;
    const key = `${signal.channel}:${fromPeerId}`;
    let pc = this.peerConnections.get(key);
    if (!pc) {
      pc = await this.openPeerConnection(fromPeerId, signal.channel, false);
    }

    try {
      if (signal.description) {
        await pc.setRemoteDescription(signal.description);
        if (signal.description.type === "offer") {
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          this.mesh.publishEphemeral(
            this.topic,
            {
              kind: "stage.rtc",
              channel: signal.channel,
              description: pc.localDescription?.toJSON(),
            } satisfies StageSignalPayload,
            fromPeerId,
          );
        }
      } else if (signal.candidate) {
        await pc.addIceCandidate(signal.candidate);
      }
    } catch {
      // Ignore transient ICE/SDP race during topology failover
    }
  }

  private syncTracksToAllPeers(): void {
    for (const [key, pc] of this.peerConnections.entries()) {
      const [channel, remotePeerId] = key.split(":") as ["speaker" | "relay", string];
      const isOutboundRelay =
        channel === "relay" &&
        (this.topology.childrenByPeer[this.mesh.peerId] ?? []).includes(remotePeerId);
      if (channel === "relay" && !isOutboundRelay) continue;

      const desired = this.getTracksToForward(channel);
      const senders = pc.getSenders();
      const existingTrackIds = new Set(
        senders.map((s) => s.track?.id).filter(Boolean) as string[],
      );
      let mutated = false;

      const outStream = new MediaStream(desired);
      for (const track of desired) {
        if (!existingTrackIds.has(track.id)) {
          pc.addTrack(track, outStream);
          mutated = true;
        }
      }

      if (mutated && pc.signalingState === "stable") {
        void (async () => {
          try {
            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);
            this.mesh.publishEphemeral(
              this.topic,
              {
                kind: "stage.rtc",
                channel,
                description: pc.localDescription?.toJSON(),
              } satisfies StageSignalPayload,
              remotePeerId,
            );
          } catch {}
        })();
      }
    }
  }

  private rebuildLocalStream(): void {
    const tracks = [
      this.localAudioTrack,
      this.localVideoTrack,
      this.localScreenTrack,
    ].filter((t): t is MediaStreamTrack => Boolean(t && t.readyState === "live"));
    this.localStream = tracks.length > 0 ? new MediaStream(tracks) : null;
  }

  async toggleMic(): Promise<void> {
    if (this.role !== "speaker") {
      this.mediaError = "Only speakers can enable their microphone on this stage.";
      this.emitSnapshot();
      return;
    }
    this.mediaError = null;
    if (this.micOn && this.localAudioTrack) {
      this.localAudioTrack.stop();
      this.localAudioTrack = null;
      this.micOn = false;
    } else {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        this.localAudioTrack = stream.getAudioTracks()[0] ?? null;
        this.micOn = Boolean(this.localAudioTrack);
      } catch (err) {
        this.mediaError =
          err instanceof Error ? err.message : "Microphone permission denied";
      }
    }
    this.rebuildLocalStream();
    this.upsertLocalParticipant();
    this.syncTracksToAllPeers();
    this.broadcastHello();
    this.emitSnapshot();
  }

  async toggleCamera(): Promise<void> {
    if (this.role !== "speaker") {
      this.mediaError = "Only speakers can broadcast webcam video.";
      this.emitSnapshot();
      return;
    }
    this.mediaError = null;
    if (this.camOn && this.localVideoTrack) {
      this.localVideoTrack.stop();
      this.localVideoTrack = null;
      this.camOn = false;
    } else {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 640 }, height: { ideal: 360 } },
        });
        this.localVideoTrack = stream.getVideoTracks()[0] ?? null;
        this.camOn = Boolean(this.localVideoTrack);
      } catch (err) {
        this.mediaError =
          err instanceof Error ? err.message : "Camera permission denied";
      }
    }
    this.rebuildLocalStream();
    this.upsertLocalParticipant();
    this.syncTracksToAllPeers();
    this.broadcastHello();
    this.emitSnapshot();
  }

  async toggleScreenShare(): Promise<void> {
    if (this.role !== "speaker") {
      this.mediaError = "Only speakers can share their screen.";
      this.emitSnapshot();
      return;
    }
    this.mediaError = null;
    if (this.screenOn && this.localScreenTrack) {
      this.localScreenTrack.stop();
      this.localScreenTrack = null;
      this.screenOn = false;
    } else {
      try {
        const stream = await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: false,
        });
        const track = stream.getVideoTracks()[0] ?? null;
        if (track) {
          track.onended = () => {
            this.localScreenTrack = null;
            this.screenOn = false;
            this.rebuildLocalStream();
            this.upsertLocalParticipant();
            this.broadcastHello();
            this.emitSnapshot();
          };
        }
        this.localScreenTrack = track;
        this.screenOn = Boolean(track);
      } catch (err) {
        this.mediaError =
          err instanceof Error ? err.message : "Screen share cancelled";
      }
    }
    this.rebuildLocalStream();
    this.upsertLocalParticipant();
    this.syncTracksToAllPeers();
    this.broadcastHello();
    this.emitSnapshot();
  }

  setRole(nextRole: StageRole): void {
    if (this.role === nextRole) return;
    this.role = nextRole;
    if (nextRole === "audience") {
      this.localAudioTrack?.stop();
      this.localVideoTrack?.stop();
      this.localScreenTrack?.stop();
      this.localAudioTrack = null;
      this.localVideoTrack = null;
      this.localScreenTrack = null;
      this.micOn = false;
      this.camOn = false;
      this.screenOn = false;
      this.rebuildLocalStream();
    } else {
      this.handRaised = false;
    }
    this.upsertLocalParticipant();
    this.broadcastHello();
    this.emitSnapshot();
  }

  setHandRaised(raised: boolean): void {
    this.handRaised = raised;
    this.upsertLocalParticipant();
    this.broadcastHello();
    this.emitSnapshot();
  }

  setMaxChildren(maxChildren: number): void {
    this.maxChildren = Math.max(0, Math.min(8, Math.floor(maxChildren)));
    this.uplinkScore = this.maxChildren === 0 ? 0 : this.maxChildren * 35;
    this.upsertLocalParticipant();
    this.broadcastHello();
    this.emitSnapshot();
  }

  getSnapshot(): StageEngineSnapshot {
    return {
      roomId: this.roomId,
      connected: !this.closed,
      localPeerId: this.mesh.peerId,
      localPubkey: this.pubkey,
      role: this.role,
      micOn: this.micOn,
      camOn: this.camOn,
      screenOn: this.screenOn,
      handRaised: this.handRaised,
      maxChildren: this.maxChildren,
      e2eeActive: Boolean(this.frameCipher),
      participants: Array.from(this.participants.values()).map((e) => e.info),
      topology: this.topology,
      localStream: this.localStream,
      remoteStreams: Array.from(this.remoteStreams.values()),
      mediaError: this.mediaError,
    };
  }

  private attachSenderSFrame(sender: RTCRtpSender): void {
    if (!this.frameCipher) return;
    const anySender = sender as any;
    if (typeof anySender.createEncodedStreams !== "function") return;
    try {
      const { readable, writable } = anySender.createEncodedStreams();
      const cipher = this.frameCipher;
      const pk = this.pubkey;
      const transform = new TransformStream({
        transform: (encodedFrame: any, controller: any) => {
          try {
            const plain = new Uint8Array(encodedFrame.data);
            const enc = cipher.encrypt(plain, pk, ++this.frameCounter);
            encodedFrame.data = enc.buffer.slice(
              enc.byteOffset,
              enc.byteOffset + enc.byteLength,
            );
            controller.enqueue(encodedFrame);
          } catch {
            // drop frame on cipher error
          }
        },
      });
      void readable.pipeThrough(transform).pipeTo(writable).catch(() => {});
    } catch {
      // browser without insertable streams
    }
  }

  private attachReceiverSFrame(receiver: RTCRtpReceiver, senderPubkey: string): void {
    if (!this.frameCipher) return;
    const anyReceiver = receiver as any;
    if (typeof anyReceiver.createEncodedStreams !== "function") return;
    try {
      const { readable, writable } = anyReceiver.createEncodedStreams();
      const cipher = this.frameCipher;
      const transform = new TransformStream({
        transform: (encodedFrame: any, controller: any) => {
          try {
            const raw = new Uint8Array(encodedFrame.data);
            const { frameBytes } = cipher.decrypt(raw, senderPubkey);
            encodedFrame.data = frameBytes.buffer.slice(
              frameBytes.byteOffset,
              frameBytes.byteOffset + frameBytes.byteLength,
            );
            controller.enqueue(encodedFrame);
          } catch {
            // drop tampered / unauthenticated media frames!
          }
        },
      });
      void readable.pipeThrough(transform).pipeTo(writable).catch(() => {});
    } catch {
      // browser without insertable streams
    }
  }

  private emitSnapshot(): void {
    this.onStateChangeCb?.(this.getSnapshot());
  }

  private cleanupPeerConnections(peerId: string): void {
    for (const prefix of ["speaker", "relay"] as const) {
      const key = `${prefix}:${peerId}`;
      const pc = this.peerConnections.get(key);
      if (pc) {
        try {
          pc.close();
        } catch {}
        this.peerConnections.delete(key);
      }
    }
    this.remoteStreams.delete(peerId);
  }

  leave(): void {
    if (this.closed) return;
    this.closed = true;
    this.mesh.publishEphemeral(this.topic, {
      kind: "stage.leave",
    } satisfies StageSignalPayload);

    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    this.unsubEphemeral?.();
    this.mesh.unsubscribe([this.topic]);

    this.localAudioTrack?.stop();
    this.localVideoTrack?.stop();
    this.localScreenTrack?.stop();
    this.localAudioTrack = null;
    this.localVideoTrack = null;
    this.localScreenTrack = null;
    this.localStream = null;

    for (const pc of this.peerConnections.values()) {
      try {
        pc.close();
      } catch {}
    }
    this.peerConnections.clear();
    this.remoteStreams.clear();
    this.emitSnapshot();
  }
}

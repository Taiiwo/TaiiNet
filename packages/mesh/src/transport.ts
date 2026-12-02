import { decodeFrame, encodeFrame, type WireFrame } from "@taiinet/core";

export type LinkKind = "webrtc" | "websocket" | "http" | "memory";

export interface PeerLink {
  readonly id: string;
  readonly kind: LinkKind;
  readonly role: "client" | "server";
  remotePeerId: string | null;
  remoteWindowFloor?: number;
  readonly subscribedTopics: Set<string>;
  bytesSent: number;
  bytesReceived: number;
  isOpen(): boolean;
  send(frame: WireFrame): void;
  close(): void;
  onFrame(cb: (frame: WireFrame, byteLength: number) => void): void;
  onClose(cb: () => void): void;
}

/**
 * In-memory full-duplex link pair for deterministic multi-node mesh simulation tests.
 */
export function createInMemoryLinkPair(
  peerIdA: string,
  peerIdB: string,
  opts?: {
    roleA?: "client" | "server";
    roleB?: "client" | "server";
    latencyMs?: number;
  },
): [PeerLink, PeerLink] {
  const latencyMs = opts?.latencyMs ?? 0;

  class MemoryLink implements PeerLink {
    readonly subscribedTopics = new Set<string>();
    bytesSent = 0;
    bytesReceived = 0;
    remotePeerId: string | null;
    private open = true;
    private frameCb: ((frame: WireFrame, byteLength: number) => void) | null = null;
    private closeCb: (() => void) | null = null;
    peer!: MemoryLink;

    readonly id: string;
    readonly role: "client" | "server";

    constructor(
      id: string,
      role: "client" | "server",
      remotePeerId: string,
    ) {
      this.id = id;
      this.role = role;
      this.remotePeerId = remotePeerId;
    }

    readonly kind: LinkKind = "memory";

    isOpen(): boolean {
      return this.open;
    }

    send(frame: WireFrame): void {
      if (!this.open || !this.peer.open) return;
      const bytes = encodeFrame(frame);
      this.bytesSent += bytes.byteLength;
      const deliver = () => {
        if (!this.peer.open) return;
        this.peer.bytesReceived += bytes.byteLength;
        const decoded = decodeFrame(bytes);
        this.peer.frameCb?.(decoded, bytes.byteLength);
      };
      if (latencyMs > 0) {
        setTimeout(deliver, latencyMs);
      } else {
        queueMicrotask(deliver);
      }
    }

    close(): void {
      if (!this.open) return;
      this.open = false;
      this.closeCb?.();
      if (this.peer.open) {
        this.peer.open = false;
        this.peer.closeCb?.();
      }
    }

    onFrame(cb: (frame: WireFrame, byteLength: number) => void): void {
      this.frameCb = cb;
    }

    onClose(cb: () => void): void {
      this.closeCb = cb;
    }
  }

  const linkA = new MemoryLink(`mem:${peerIdA}->${peerIdB}`, opts?.roleB ?? "client", peerIdB);
  const linkB = new MemoryLink(`mem:${peerIdB}->${peerIdA}`, opts?.roleA ?? "client", peerIdA);
  linkA.peer = linkB;
  linkB.peer = linkA;
  return [linkA, linkB];
}

/**
 * WebSocket-backed PeerLink (works in browsers, Bun, and Node 22+ native WebSocket).
 */
export class WebSocketPeerLink implements PeerLink {
  readonly kind: LinkKind = "websocket";
  readonly subscribedTopics = new Set<string>();
  bytesSent = 0;
  bytesReceived = 0;
  remotePeerId: string | null = null;
  private frameCb: ((frame: WireFrame, byteLength: number) => void) | null = null;
  private closeCb: (() => void) | null = null;
  private closed = false;

  readonly id: string;
  private readonly ws: WebSocket;
  readonly role: "client" | "server";

  constructor(
    id: string,
    ws: WebSocket,
    role: "client" | "server" = "server",
  ) {
    this.id = id;
    this.ws = ws;
    this.role = role;
    this.ws.binaryType = "arraybuffer";
    this.ws.addEventListener("message", (ev) => {
      void this.handleRawMessage(ev.data);
    });
    this.ws.addEventListener("close", () => {
      if (this.closed) return;
      this.closed = true;
      this.closeCb?.();
    });
    this.ws.addEventListener("error", () => {
      // close event follows
    });
  }

  private async handleRawMessage(data: unknown): Promise<void> {
    try {
      let bytes: Uint8Array;
      if (data instanceof ArrayBuffer) {
        bytes = new Uint8Array(data);
      } else if (ArrayBuffer.isView(data)) {
        bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      } else if (typeof Blob !== "undefined" && data instanceof Blob) {
        bytes = new Uint8Array(await data.arrayBuffer());
      } else {
        return;
      }
      this.bytesReceived += bytes.byteLength;
      const frame = decodeFrame(bytes);
      this.frameCb?.(frame, bytes.byteLength);
    } catch {
      // Malformed frame ignored
    }
  }

  isOpen(): boolean {
    return !this.closed && this.ws.readyState === WebSocket.OPEN;
  }

  send(frame: WireFrame): void {
    if (!this.isOpen()) return;
    const bytes = encodeFrame(frame);
    this.bytesSent += bytes.byteLength;
    this.ws.send(bytes);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.ws.close();
    } catch {
      // ignore
    }
    this.closeCb?.();
  }

  onFrame(cb: (frame: WireFrame, byteLength: number) => void): void {
    this.frameCb = cb;
  }

  onClose(cb: () => void): void {
    this.closeCb = cb;
  }
}

/**
 * Native browser RTCDataChannel-backed PeerLink (zero simple-peer dependency).
 */
export class WebRTCPeerLink implements PeerLink {
  readonly kind: LinkKind = "webrtc";
  readonly role = "client" as const;
  readonly subscribedTopics = new Set<string>();
  bytesSent = 0;
  bytesReceived = 0;
  private frameCb: ((frame: WireFrame, byteLength: number) => void) | null = null;
  private closeCb: (() => void) | null = null;
  private closed = false;

  readonly id: string;
  public remotePeerId: string | null;
  private readonly pc: RTCPeerConnection;
  private readonly dc: RTCDataChannel;

  constructor(
    id: string,
    remotePeerId: string | null,
    pc: RTCPeerConnection,
    dc: RTCDataChannel,
  ) {
    this.id = id;
    this.remotePeerId = remotePeerId;
    this.pc = pc;
    this.dc = dc;
    this.dc.binaryType = "arraybuffer";
    this.dc.onmessage = (ev) => {
      void this.handleMessage(ev.data);
    };
    this.dc.onclose = () => this.handleClose();
    this.pc.onconnectionstatechange = () => {
      if (
        this.pc.connectionState === "failed" ||
        this.pc.connectionState === "closed" ||
        this.pc.connectionState === "disconnected"
      ) {
        this.handleClose();
      }
    };
  }

  private async handleMessage(data: unknown): Promise<void> {
    try {
      let bytes: Uint8Array;
      if (data instanceof ArrayBuffer) {
        bytes = new Uint8Array(data);
      } else if (ArrayBuffer.isView(data)) {
        bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      } else if (typeof Blob !== "undefined" && data instanceof Blob) {
        bytes = new Uint8Array(await data.arrayBuffer());
      } else {
        return;
      }
      this.bytesReceived += bytes.byteLength;
      const frame = decodeFrame(bytes);
      this.frameCb?.(frame, bytes.byteLength);
    } catch {
      // ignore malformed
    }
  }

  private handleClose(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.dc.close();
    } catch {}
    try {
      this.pc.close();
    } catch {}
    this.closeCb?.();
  }

  isOpen(): boolean {
    return !this.closed && this.dc.readyState === "open";
  }

  send(frame: WireFrame): void {
    if (!this.isOpen()) return;
    const bytes = encodeFrame(frame);
    this.bytesSent += bytes.byteLength;
    this.dc.send(
      bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      ) as ArrayBuffer,
    );
  }

  close(): void {
    this.handleClose();
  }

  onFrame(cb: (frame: WireFrame, byteLength: number) => void): void {
    this.frameCb = cb;
  }

  onClose(cb: () => void): void {
    this.closeCb = cb;
  }
}

import {
  decodeFrame,
  encodeFrame,
  estimateEventBytes,
  FrameType,
  generateIdentity,
  matchesQuery,
  Negentropy,
  parsePinSpec,
  type QueryFilter,
  randomLocalId,
  type TaiiEvent,
  verifyBlobChunk,
  verifyEvent,
  type WireFrame,
} from "@taiinet/core";
import {
  type RollingWindowPolicy,
  SQLiteAdapter,
  type StorageAdapter,
} from "@taiinet/storage";
import { LruSet, PeerGuard, type PeerGuardConfig } from "@taiinet/mesh";

export interface TaiiServerOptions {
  port?: number;
  host?: string;
  dbPath?: string;
  storage?: StorageAdapter;
  /** Repeatable pin specs: `*`, `all`, `idx:posts:tags:rust`, or `{"collection":"posts","tags":"rust"}` */
  pins?: string[];
  /** Optional peer server WebSocket URLs for server-to-server Negentropy replication */
  peers?: string[];
  maxStorageMb?: number;
  maxEvents?: number;
  maxBlobMb?: number;
  guardConfig?: Partial<PeerGuardConfig>;
  peerReconnectMs?: number;
}

interface RawSocketAdapter {
  send(data: Uint8Array): void;
  close(): void;
}

interface ClientSession {
  readonly connId: string;
  peerId: string | null;
  pubkey: string | null;
  role: "client" | "server";
  readonly topics: Set<string>;
  readonly socket: RawSocketAdapter;
  readonly negSessions: Map<string, Negentropy>;
  isOutboundPeer?: boolean;
}

interface PinRule {
  topics: Set<string>;
  filter?: { collection: string; query: QueryFilter };
}

export class TaiiServer {
  readonly peerId: string;
  private readonly identity = generateIdentity();
  private readonly host: string;
  private requestedPort: number;
  private actualPort = 0;
  private readonly storage: StorageAdapter;
  private readonly ownsStorage: boolean;
  private readonly pinAll: boolean;
  private readonly pinRules: PinRule[] = [];
  private readonly pinnedTopics = new Set<string>();
  private readonly peerUrls: string[];
  private readonly peerReconnectMs: number;
  private readonly maxStorageBytes: number;
  private approxStoredBytes = 0;

  private readonly guard: PeerGuard;
  private readonly seenEvents = new LruSet<string>(100_000);

  private readonly clients = new Map<string, ClientSession>();
  private readonly clientsByPeerId = new Map<string, ClientSession>();
  private readonly topicSubscribers = new Map<string, Set<ClientSession>>();

  private readonly outboundSockets = new Map<string, WebSocket>();
  private readonly outboundTimers = new Map<string, ReturnType<typeof setTimeout>>();

  private stopHandle: (() => Promise<void>) | null = null;
  private stopped = false;

  constructor(opts: TaiiServerOptions = {}) {
    this.peerId = `srv-${randomLocalId(6)}`;
    this.host = opts.host ?? "127.0.0.1";
    this.requestedPort = opts.port ?? 8787;
    this.ownsStorage = !opts.storage;
    const rollingPolicy: RollingWindowPolicy = {
      ...(opts.maxEvents !== undefined ? { maxEvents: opts.maxEvents } : {}),
      ...(opts.maxStorageMb !== undefined
        ? { maxEventBytes: opts.maxStorageMb * 1024 * 1024 }
        : {}),
      ...(opts.maxBlobMb !== undefined
        ? { maxBlobBytes: opts.maxBlobMb * 1024 * 1024 }
        : {}),
    };
    this.storage =
      opts.storage ?? new SQLiteAdapter(opts.dbPath ?? ":memory:", rollingPolicy);
    this.peerUrls = opts.peers ?? [];
    this.peerReconnectMs = opts.peerReconnectMs ?? 1000;
    this.maxStorageBytes = (opts.maxStorageMb ?? 512) * 1024 * 1024;
    this.guard = new PeerGuard(opts.guardConfig);

    const pins = opts.pins ?? [];
    let pinAll = false;
    for (const rawPin of pins) {
      const parsed = parsePinSpec(rawPin);
      if (parsed.mode === "all") {
        pinAll = true;
      } else {
        const ruleTopics = new Set(parsed.topics);
        for (const t of ruleTopics) this.pinnedTopics.add(t);
        this.pinRules.push({
          topics: ruleTopics,
          ...(parsed.filter ? { filter: parsed.filter } : {}),
        });
      }
    }
    this.pinAll = pinAll;
  }

  get port(): number {
    return this.actualPort;
  }

  get wsUrl(): string {
    const h = this.host === "0.0.0.0" ? "127.0.0.1" : this.host;
    return `ws://${h}:${this.actualPort}`;
  }

  get httpUrl(): string {
    const h = this.host === "0.0.0.0" ? "127.0.0.1" : this.host;
    return `http://${h}:${this.actualPort}`;
  }

  getStorage(): StorageAdapter {
    return this.storage;
  }

  isTopicPinned(topic: string): boolean {
    if (this.pinAll) return true;
    return this.pinnedTopics.has(topic);
  }

  shouldPinEvent(event: TaiiEvent): boolean {
    if (this.pinAll) {
      return this.approxStoredBytes < this.maxStorageBytes;
    }
    if (this.pinRules.length === 0) return false;
    if (this.approxStoredBytes >= this.maxStorageBytes) return false;

    for (const rule of this.pinRules) {
      const topicHit = event.indexes.some((t) => rule.topics.has(t));
      if (!topicHit) continue;
      if (!rule.filter) return true;
      if (event.collection !== rule.filter.collection) continue;
      // Always pin delete tombstones targeting a pinned topic
      if (event.kind === "delete") return true;
      if (matchesQuery(event.payload, rule.filter.query)) return true;
    }
    return false;
  }

  async start(): Promise<{ port: number; wsUrl: string; httpUrl: string }> {
    this.stopped = false;
    await this.storage.init();

    if (typeof (globalThis as Record<string, unknown>).Bun !== "undefined") {
      await this.startBun();
    } else {
      await this.startNode();
    }

    for (const peerUrl of this.peerUrls) {
      this.connectPeerServer(peerUrl);
    }

    return { port: this.actualPort, wsUrl: this.wsUrl, httpUrl: this.httpUrl };
  }

  private async startBun(): Promise<void> {
    const self = this;
    const server = Bun.serve<{ connId: string }>({
      hostname: this.host,
      port: this.requestedPort,
      async fetch(req, srv) {
        const url = new URL(req.url);
        if (url.pathname === "/health") {
          const storedEvents = await self.storage.countEvents();
          return Response.json(
            {
              status: "ok",
              peerId: self.peerId,
              clients: self.clients.size,
              pinAll: self.pinAll,
              pinnedTopics: Array.from(self.pinnedTopics),
              storedEvents,
            },
            {
              headers: { "access-control-allow-origin": "*" },
            },
          );
        }

        const connId = `c-${randomLocalId(6)}`;
        if (srv.upgrade(req, { data: { connId } })) {
          return undefined;
        }
        return new Response("TaiiNet Unified Relay & Seeder Server", {
          status: 200,
          headers: { "content-type": "text/plain" },
        });
      },
      websocket: {
        open(ws) {
          self.registerConnection(ws.data.connId, {
            send: (data) => {
              try {
                ws.sendBinary(data);
              } catch {}
            },
            close: () => {
              try {
                ws.close();
              } catch {}
            },
          });
        },
        message(ws, message) {
          const bytes =
            message instanceof Uint8Array
              ? message
              : typeof message === "string"
                ? new TextEncoder().encode(message)
                : new Uint8Array(message as ArrayBuffer);
          void self.handleRawMessage(ws.data.connId, bytes);
        },
        close(ws) {
          self.unregisterConnection(ws.data.connId);
        },
      },
    });

    this.actualPort = server.port ?? this.requestedPort;
    this.stopHandle = async () => {
      server.stop(true);
    };
  }

  private async startNode(): Promise<void> {
    const httpModName = "node:http";
    const http = (await import(httpModName)) as typeof import("node:http");
    const wsMod = await import("ws");
    const WebSocketServerCtor = wsMod.WebSocketServer;

    const httpServer = http.createServer(async (req, res) => {
      if (req.url === "/health") {
        const storedEvents = await this.storage.countEvents();
        res.writeHead(200, {
          "content-type": "application/json",
          "access-control-allow-origin": "*",
        });
        res.end(
          JSON.stringify({
            status: "ok",
            peerId: this.peerId,
            clients: this.clients.size,
            pinAll: this.pinAll,
            pinnedTopics: Array.from(this.pinnedTopics),
            storedEvents,
          }),
        );
        return;
      }
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("TaiiNet Unified Relay & Seeder Server");
    });

    const wss = new WebSocketServerCtor({ server: httpServer });
    wss.on("connection", (ws) => {
      const connId = `c-${randomLocalId(6)}`;
      this.registerConnection(connId, {
        send: (data) => {
          if (ws.readyState === ws.OPEN) {
            ws.send(data);
          }
        },
        close: () => {
          try {
            ws.close();
          } catch {}
        },
      });

      ws.on("message", (data) => {
        let bytes: Uint8Array;
        if (data instanceof Uint8Array) {
          bytes = data;
        } else if (Array.isArray(data)) {
          const total = data.reduce((acc, b) => acc + b.byteLength, 0);
          bytes = new Uint8Array(total);
          let off = 0;
          for (const b of data) {
            bytes.set(b, off);
            off += b.byteLength;
          }
        } else {
          bytes = new Uint8Array(data as ArrayBuffer);
        }
        void this.handleRawMessage(connId, bytes);
      });

      ws.on("close", () => {
        this.unregisterConnection(connId);
      });
    });

    await new Promise<void>((resolve, reject) => {
      httpServer.once("error", reject);
      httpServer.listen(this.requestedPort, this.host, () => {
        const addr = httpServer.address();
        this.actualPort =
          addr && typeof addr === "object" ? addr.port : this.requestedPort;
        resolve();
      });
    });

    this.stopHandle = async () => {
      await new Promise<void>((resolve) => {
        wss.close(() => {
          httpServer.close(() => resolve());
        });
      });
    };
  }

  private connectPeerServer(url: string): void {
    if (this.stopped) return;
    if (this.outboundSockets.has(url)) return;

    const existingTimer = this.outboundTimers.get(url);
    if (existingTimer) {
      clearTimeout(existingTimer);
      this.outboundTimers.delete(url);
    }

    try {
      const ws = new WebSocket(url);
      ws.binaryType = "arraybuffer";
      const connId = `peer-srv-${randomLocalId(6)}`;

      ws.addEventListener("open", () => {
        if (this.stopped) {
          ws.close();
          return;
        }
        this.outboundSockets.set(url, ws);
        const session = this.registerConnection(
          connId,
          {
            send: (data) => {
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(data);
              }
            },
            close: () => {
              try {
                ws.close();
              } catch {}
            },
          },
          true,
        );
        session.role = "server";

        const topicsToSync = this.pinAll
          ? ["*"]
          : Array.from(this.pinnedTopics);
        for (const t of topicsToSync) {
          session.topics.add(t);
          this.addTopicSub(t, session);
        }

        this.sendFrame(session, {
          type: FrameType.Hello,
          peerId: this.peerId,
          pubkey: this.identity.pubkey,
          role: "server",
          version: 1,
        });

        if (topicsToSync.length > 0) {
          this.sendFrame(session, {
            type: FrameType.Subscribe,
            topics: topicsToSync,
          });
          for (const topic of topicsToSync) {
            if (topic !== "*") {
              void this.initiateNegentropy(session, topic);
            }
          }
        }
      });

      ws.addEventListener("message", (ev) => {
        void (async () => {
          let bytes: Uint8Array;
          if (ev.data instanceof ArrayBuffer) {
            bytes = new Uint8Array(ev.data);
          } else if (ArrayBuffer.isView(ev.data)) {
            bytes = new Uint8Array(
              ev.data.buffer,
              ev.data.byteOffset,
              ev.data.byteLength,
            );
          } else if (typeof Blob !== "undefined" && ev.data instanceof Blob) {
            bytes = new Uint8Array(await ev.data.arrayBuffer());
          } else {
            return;
          }
          await this.handleRawMessage(connId, bytes);
        })();
      });

      ws.addEventListener("close", () => {
        this.outboundSockets.delete(url);
        this.unregisterConnection(connId);
        if (!this.stopped) {
          const timer = setTimeout(() => {
            this.outboundTimers.delete(url);
            this.connectPeerServer(url);
          }, this.peerReconnectMs);
          this.outboundTimers.set(url, timer);
        }
      });

      ws.addEventListener("error", () => {
        // close follows
      });
    } catch {
      if (!this.stopped) {
        const timer = setTimeout(() => {
          this.outboundTimers.delete(url);
          this.connectPeerServer(url);
        }, this.peerReconnectMs);
        this.outboundTimers.set(url, timer);
      }
    }
  }

  private registerConnection(
    connId: string,
    socket: RawSocketAdapter,
    isOutboundPeer = false,
  ): ClientSession {
    const session: ClientSession = {
      connId,
      peerId: null,
      pubkey: null,
      role: "client",
      topics: new Set(),
      socket,
      negSessions: new Map(),
      isOutboundPeer,
    };
    this.clients.set(connId, session);
    if (!isOutboundPeer) {
      this.sendFrame(session, {
        type: FrameType.Hello,
        peerId: this.peerId,
        pubkey: this.identity.pubkey,
        role: "server",
        version: 1,
      });
    }
    return session;
  }

  private unregisterConnection(connId: string): void {
    const session = this.clients.get(connId);
    if (!session) return;
    this.clients.delete(connId);
    if (session.peerId && this.clientsByPeerId.get(session.peerId) === session) {
      this.clientsByPeerId.delete(session.peerId);
    }
    for (const topic of session.topics) {
      const subs = this.topicSubscribers.get(topic);
      if (subs) {
        subs.delete(session);
        if (subs.size === 0) this.topicSubscribers.delete(topic);
      }
    }
    this.guard.remove(session.peerId ?? connId);
  }

  private addTopicSub(topic: string, session: ClientSession): void {
    let subs = this.topicSubscribers.get(topic);
    if (!subs) {
      subs = new Set();
      this.topicSubscribers.set(topic, subs);
    }
    subs.add(session);
  }

  private sendFrame(session: ClientSession, frame: WireFrame): void {
    session.socket.send(encodeFrame(frame));
  }

  private async initiateNegentropy(
    session: ClientSession,
    topic: string,
  ): Promise<void> {
    const items = await this.storage.getTopicNegentropyItems(topic);
    const neg = new Negentropy(items);
    session.negSessions.set(topic, neg);
    this.sendFrame(session, {
      type: FrameType.NegOpen,
      topic,
      data: neg.initiate(),
    });
  }

  private async handleRawMessage(
    connId: string,
    bytes: Uint8Array,
  ): Promise<void> {
    const session = this.clients.get(connId);
    if (!session) return;

    const guardId = session.peerId ?? connId;
    const decision = this.guard.checkFrame(guardId, bytes.byteLength);
    if (decision === "disconnect") {
      session.socket.close();
      this.unregisterConnection(connId);
      return;
    }
    if (decision === "throttle") {
      return;
    }

    let frame: WireFrame;
    try {
      frame = decodeFrame(bytes);
    } catch {
      const d = this.guard.penalize(guardId, 20);
      if (d === "disconnect") {
        session.socket.close();
        this.unregisterConnection(connId);
      }
      return;
    }

    switch (frame.type) {
      case FrameType.Hello: {
        session.peerId = frame.peerId;
        session.pubkey = frame.pubkey;
        session.role = frame.role;
        this.clientsByPeerId.set(frame.peerId, session);
        break;
      }

      case FrameType.Subscribe: {
        for (const topic of frame.topics) {
          session.topics.add(topic);
          this.addTopicSub(topic, session);

          // Broadcast WebRTC peer discovery list for client peers in this topic
          if (session.role === "client") {
            const subs = this.topicSubscribers.get(topic);
            if (subs) {
              const otherPeers: string[] = [];
              for (const other of subs) {
                if (
                  other !== session &&
                  other.role === "client" &&
                  other.peerId
                ) {
                  otherPeers.push(other.peerId);
                  // Also inform the existing peer about this new peer
                  if (session.peerId) {
                    this.sendFrame(other, {
                      type: FrameType.PeerList,
                      topic,
                      peers: [session.peerId],
                    });
                  }
                }
              }
              if (otherPeers.length > 0) {
                this.sendFrame(session, {
                  type: FrameType.PeerList,
                  topic,
                  peers: otherPeers.slice(0, 16),
                });
              }
            }
          }
        }
        break;
      }

      case FrameType.Unsubscribe: {
        for (const topic of frame.topics) {
          session.topics.delete(topic);
          const subs = this.topicSubscribers.get(topic);
          if (subs) {
            subs.delete(session);
            if (subs.size === 0) this.topicSubscribers.delete(topic);
          }
        }
        break;
      }

      case FrameType.Signal: {
        const target = this.clientsByPeerId.get(frame.to);
        if (target && session.peerId) {
          this.sendFrame(target, {
            type: FrameType.Signal,
            to: frame.to,
            from: session.peerId,
            topic: frame.topic,
            signal: frame.signal,
          });
        }
        break;
      }

      case FrameType.Event: {
        await this.handleIncomingEvent(session, frame.event, true);
        break;
      }

      case FrameType.NegOpen: {
        if (!this.isTopicPinned(frame.topic)) {
          this.sendFrame(session, { type: FrameType.NegClose, topic: frame.topic });
          return;
        }
        const localFloor = await this.storage.getWindowFloor();
        const sinceTs = Math.max(localFloor, frame.since ?? 0);
        const items = await this.storage.getTopicNegentropyItems(frame.topic, sinceTs);
        const neg = new Negentropy(items, { sinceTs });
        session.negSessions.set(frame.topic, neg);
        await this.processNegStep(session, frame.topic, neg, frame.data);
        break;
      }

      case FrameType.NegMsg: {
        const neg = session.negSessions.get(frame.topic);
        if (!neg) return;
        await this.processNegStep(session, frame.topic, neg, frame.data);
        break;
      }

      case FrameType.NegClose: {
        session.negSessions.delete(frame.topic);
        break;
      }

      case FrameType.FetchEvents: {
        if (!this.isTopicPinned(frame.topic)) return;
        const ids = frame.ids.slice(0, 500);
        const events = await this.storage.getEventsByIds(ids);
        const BATCH_SIZE = 50;
        for (let i = 0; i < events.length; i += BATCH_SIZE) {
          this.sendFrame(session, {
            type: FrameType.EventsBatch,
            topic: frame.topic,
            events: events.slice(i, i + BATCH_SIZE),
          });
        }
        break;
      }

      case FrameType.EventsBatch: {
        for (const ev of frame.events) {
          await this.handleIncomingEvent(session, ev, true);
        }
        break;
      }

      case FrameType.BlobFetch: {
        const chunk = await this.storage.getBlobChunk(frame.hash);
        if (chunk) {
          this.sendFrame(session, {
            type: FrameType.BlobChunk,
            hash: frame.hash,
            data: chunk,
          });
        } else {
          this.sendFrame(session, {
            type: FrameType.BlobNotFound,
            hash: frame.hash,
          });
        }
        break;
      }

      case FrameType.BlobChunk: {
        if (!verifyBlobChunk(frame.hash, frame.data)) {
          this.guard.penalize(session.peerId ?? session.connId, 25);
          return;
        }
        if (this.pinAll || this.pinRules.length > 0) {
          await this.storage.putBlobChunk(frame.hash, frame.data);
        }
        break;
      }

      case FrameType.Ping: {
        this.sendFrame(session, { type: FrameType.Pong, ts: frame.ts });
        break;
      }

      case FrameType.Ephemeral: {
        // Ephemeral frames are NEVER stored in SQLite (0 bytes persistence growth)
        if (frame.to) {
          const target = this.clientsByPeerId.get(frame.to);
          if (target) {
            this.sendFrame(target, frame);
          }
        } else {
          for (const other of this.clients.values()) {
            if (other.connId === session.connId) continue;
            if (other.topics.has("*") || other.topics.has(frame.topic)) {
              this.sendFrame(other, frame);
            }
          }
        }
        break;
      }

      default:
        break;
    }
  }

  private async processNegStep(
    session: ClientSession,
    topic: string,
    neg: Negentropy,
    data: Uint8Array,
  ): Promise<void> {
    try {
      const step = neg.reconcile(data);
      if (step.needIds.length > 0 && this.isTopicPinned(topic)) {
        const CHUNK = 200;
        for (let i = 0; i < step.needIds.length; i += CHUNK) {
          this.sendFrame(session, {
            type: FrameType.FetchEvents,
            topic,
            ids: step.needIds.slice(i, i + CHUNK),
          });
        }
      }
      if (step.nextMessage) {
        this.sendFrame(session, {
          type: FrameType.NegMsg,
          topic,
          data: step.nextMessage,
        });
      } else {
        this.sendFrame(session, { type: FrameType.NegClose, topic });
        session.negSessions.delete(topic);
      }
    } catch {
      session.negSessions.delete(topic);
      this.guard.penalize(session.peerId ?? session.connId, 20);
    }
  }

  private async handleIncomingEvent(
    from: ClientSession,
    raw: TaiiEvent,
    relayToSubscribers: boolean,
  ): Promise<void> {
    if (raw && typeof raw.id === "string" && this.seenEvents.has(raw.id)) {
      return;
    }

    const check = verifyEvent(raw);
    if (!check.ok) {
      const d = this.guard.penalize(from.peerId ?? from.connId, 25);
      if (d === "disconnect") {
        from.socket.close();
        this.unregisterConnection(from.connId);
      }
      return;
    }

    const event = check.event;
    this.seenEvents.add(event.id);

    if (this.shouldPinEvent(event)) {
      const inserted = await this.storage.putEvent(event);
      if (inserted) {
        this.approxStoredBytes += estimateEventBytes(event);
      }
    }

    if (!relayToSubscribers) return;

    const recipients = new Set<ClientSession>();
    for (const topic of event.indexes) {
      const subs = this.topicSubscribers.get(topic);
      if (subs) {
        for (const sub of subs) {
          if (sub !== from) recipients.add(sub);
        }
      }
    }
    const wildcardSubs = this.topicSubscribers.get("*");
    if (wildcardSubs) {
      for (const sub of wildcardSubs) {
        if (sub !== from) recipients.add(sub);
      }
    }

    for (const target of recipients) {
      this.sendFrame(target, { type: FrameType.Event, event });
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const timer of this.outboundTimers.values()) {
      clearTimeout(timer);
    }
    this.outboundTimers.clear();
    for (const ws of this.outboundSockets.values()) {
      try {
        ws.close();
      } catch {}
    }
    this.outboundSockets.clear();
    for (const client of Array.from(this.clients.values())) {
      client.socket.close();
    }
    this.clients.clear();
    this.clientsByPeerId.clear();
    this.topicSubscribers.clear();

    if (this.stopHandle) {
      await this.stopHandle();
      this.stopHandle = null;
    }
    if (this.ownsStorage) {
      await this.storage.close();
    }
  }
}

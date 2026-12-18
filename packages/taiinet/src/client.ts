import {
  assembleBlobChunks,
  type BlobManifest,
  type CollectionDefinition,
  type CollectionRecord,
  createEvent,
  DEFAULT_MAX_BLOB_BYTES,
  deriveSetEntityId,
  exportIdentity,
  extractIndexes,
  generateIdentity,
  type Identity,
  importIdentity,
  makeEntityId,
  matchesQuery,
  type MaterializedEntity,
  normalizeIndexes,
  planQueryTopics,
  type QueryFilter,
  reduceEvent,
  resolveOwnership,
  type SortSpec,
  splitBlobIntoChunks,
  type TaiiEvent,
  type TaiiSchema,
  verifyEntityOwnership,
  verifyEvent,
} from "@taiinet/core";
import {
  IndexedDBAdapter,
  MemoryAdapter,
  type RollingWindowPolicy,
  type StorageAdapter,
  type StorageUsage,
} from "@taiinet/storage";
import {
  type EphemeralHandler,
  MeshNode,
  type MeshStats,
  type PeerGuardConfig,
  type RelayInfo,
} from "@taiinet/mesh";

export type MaterializedDoc<T extends Record<string, unknown>> = T & {
  entityId: string;
  pubkey: string;
  createdAt: number;
  updatedAt: number;
  deleted?: boolean;
};

export interface QueryOptions {
  sort?: SortSpec;
  limit?: number;
  localOnly?: boolean;
  includeDeleted?: boolean;
}

export interface PutOptions {
  entityId?: string;
  localId?: string;
  createdAt?: number;
  /**
   * Signs the outer event with a fresh throwaway Ed25519 keypair (ideal for blind-seeded
   * encrypted `envelopes` so relays & mesh peers cannot correlate sender pubkey <-> room).
   */
  anonymousOuter?: boolean;
}

export interface TaiiNetOptions<TSchema extends TaiiSchema> {
  schema: TSchema;
  relays?: string[];
  publicTrackers?: string[];
  trackerNamespace?: string;
  storage?: StorageAdapter;
  dbName?: string;
  rollingWindow?: RollingWindowPolicy;
  identity?: Identity;
  iceServers?: RTCIceServer[];
  iceTimeoutMs?: number;
  disableWebRTC?: boolean;
  privacyMode?: "standard" | "relay-only";
  dandelionStem?: boolean;
  targetDegree?: number;
  maxDegree?: number;
  reconnectMs?: number;
  guardConfig?: Partial<PeerGuardConfig>;
}

export interface TaiiNetStats extends MeshStats {
  localEventCount: number;
  offline: boolean;
}

interface ActiveWatcher {
  collection: string;
  filter: QueryFilter;
  opts: QueryOptions;
  topics: string[];
  callback: (docs: MaterializedDoc<any>[]) => void;
}

const IDENTITY_META_KEY = "taiinet:identity:v1";

function toMaterializedDoc<T extends Record<string, unknown>>(
  entity: MaterializedEntity,
): MaterializedDoc<T> {
  return {
    ...(entity.data as T),
    entityId: entity.entityId,
    pubkey: entity.pubkey,
    createdAt: entity.createdAt,
    updatedAt: entity.updatedAt,
    ...(entity.deleted ? { deleted: true } : {}),
  };
}

export class CollectionHandle<T extends Record<string, unknown>> {
  private readonly client: TaiiNetClient<any>;
  private readonly name: string;
  private readonly def: CollectionDefinition<T>;

  constructor(
    client: TaiiNetClient<any>,
    name: string,
    def: CollectionDefinition<T>,
  ) {
    this.client = client;
    this.name = name;
    this.def = def;
  }

  async put(
    payload: T,
    opts?: PutOptions,
  ): Promise<{ event: TaiiEvent; doc: MaterializedDoc<T> }> {
    if (this.def.validate && !matchesQuery(payload, this.def.validate)) {
      throw new Error(
        `Validation failed for collection "${this.name}" on put()`,
      );
    }

    const signingIdentity = opts?.anonymousOuter
      ? generateIdentity()
      : this.client.getIdentity();
    const ownership = resolveOwnership(this.def);

    let entityId: string;
    if (this.def.mode === "set" && this.def.uniqueBy?.length) {
      entityId = deriveSetEntityId(signingIdentity.pubkey, this.def.uniqueBy, payload);
    } else if (ownership === "self") {
      entityId = signingIdentity.pubkey;
    } else if (opts?.entityId) {
      entityId = opts.entityId;
    } else {
      entityId = makeEntityId(signingIdentity.pubkey, opts?.localId);
    }

    const existing = await this.client.getStorage().getEntity(this.name, entityId);
    const newIndexes = extractIndexes(this.name, this.def, payload, {
      pubkey: signingIdentity.pubkey,
      entityId,
    });
    const combinedIndexes = normalizeIndexes([
      ...(existing?.indexes ?? []),
      ...newIndexes,
    ]);
    const prev = opts?.anonymousOuter
      ? undefined
      : this.client.getCausalParents(combinedIndexes);

    const event = createEvent(signingIdentity, {
      collection: this.name,
      kind: this.def.mode === "log" ? "event" : "put",
      entityId,
      indexes: combinedIndexes,
      payload,
      createdAt: opts?.createdAt,
      ...(prev ? { prev } : {}),
    });

    const entity = await this.client.commitLocalEvent(event);
    return {
      event,
      doc: toMaterializedDoc<T>(entity),
    };
  }

  async patch(
    entityId: string,
    partial: Partial<T>,
    opts?: { createdAt?: number },
  ): Promise<{ event: TaiiEvent; doc: MaterializedDoc<T> }> {
    const identity = this.client.getIdentity();
    const existing = await this.client.getStorage().getEntity(this.name, entityId);
    const mergedPayload: Record<string, unknown> = {
      ...(existing?.data ?? {}),
      ...partial,
    };

    if (this.def.validate && !matchesQuery(mergedPayload, this.def.validate)) {
      throw new Error(
        `Validation failed for collection "${this.name}" on patch()`,
      );
    }

    const newIndexes = extractIndexes(this.name, this.def, mergedPayload, {
      pubkey: identity.pubkey,
      entityId,
    });
    const combinedIndexes = normalizeIndexes([
      ...(existing?.indexes ?? []),
      ...newIndexes,
    ]);

    const event = createEvent(identity, {
      collection: this.name,
      kind: "patch",
      entityId,
      indexes: combinedIndexes,
      payload: partial as Record<string, unknown>,
      createdAt: opts?.createdAt,
    });

    const entity = await this.client.commitLocalEvent(event);
    return {
      event,
      doc: toMaterializedDoc<T>(entity),
    };
  }

  async delete(
    entityId: string,
    opts?: { createdAt?: number },
  ): Promise<{ event: TaiiEvent }> {
    const identity = this.client.getIdentity();
    const existing = await this.client.getStorage().getEntity(this.name, entityId);
    const indexes = normalizeIndexes(existing?.indexes ?? []);

    const event = createEvent(identity, {
      collection: this.name,
      kind: "delete",
      entityId,
      indexes,
      payload: {},
      createdAt: opts?.createdAt,
    });

    await this.client.commitLocalEvent(event);
    return { event };
  }

  async get(entityId: string): Promise<MaterializedDoc<T> | null> {
    const entity = await this.client.getStorage().getEntity(this.name, entityId);
    if (!entity || entity.deleted) return null;
    return toMaterializedDoc<T>(entity);
  }

  async query(
    filter: QueryFilter = {},
    opts?: QueryOptions,
  ): Promise<MaterializedDoc<T>[]> {
    // Validate index plan unless localOnly
    planQueryTopics(this.name, this.def, filter, { localOnly: opts?.localOnly });
    const entities = await this.client
      .getStorage()
      .queryEntities(this.name, filter, {
        sort: opts?.sort,
        limit: opts?.limit,
        includeDeleted: opts?.includeDeleted,
      });
    return entities.map((e) => toMaterializedDoc<T>(e));
  }

  /**
   * Subscribes reactively to a query:
   * 1. Validates and subscribes to the narrowest deterministic index topics on the mesh
   * 2. Immediately emits current local persisted materialized view (0ms local-first)
   * 3. Emits incremental updates whenever local writes or remote mesh events arrive
   */
  watch(
    filter: QueryFilter,
    optsOrCb: QueryOptions | ((docs: MaterializedDoc<T>[]) => void),
    maybeCb?: (docs: MaterializedDoc<T>[]) => void,
  ): () => void {
    const opts: QueryOptions =
      typeof optsOrCb === "function" ? {} : optsOrCb;
    const callback =
      typeof optsOrCb === "function" ? optsOrCb : maybeCb!;

    const plan = planQueryTopics(this.name, this.def, filter, {
      localOnly: opts.localOnly,
    });

    return this.client.registerWatcher({
      collection: this.name,
      filter,
      opts,
      topics: plan.topics,
      callback: callback as (docs: MaterializedDoc<any>[]) => void,
    });
  }
}

export class TaiiNetClient<TSchema extends TaiiSchema> {
  readonly schema: TSchema;
  private readonly storage: StorageAdapter;
  private identity!: Identity;
  private mesh!: MeshNode;
  private readonly opts: TaiiNetOptions<TSchema>;
  private readonly watchers = new Set<ActiveWatcher>();
  private readonly topicRefCounts = new Map<string, number>();
  /** Latest known event IDs per topic for causal hash-chain (`prev`) omission detection */
  private readonly topicHeads = new Map<string, string[]>();
  private readonly statsListeners = new Set<(stats: TaiiNetStats) => void>();
  private initialized = false;
  private offline = false;
  private localEventCount = 0;

  constructor(opts: TaiiNetOptions<TSchema>) {
    this.opts = opts;
    this.schema = opts.schema;
    if (opts.storage) {
      this.storage = opts.storage;
    } else if (typeof globalThis.indexedDB !== "undefined") {
      this.storage = new IndexedDBAdapter({
        dbName: opts.dbName ?? "taiinet-v1",
        rollingWindow: opts.rollingWindow,
      });
    } else {
      this.storage = new MemoryAdapter(opts.rollingWindow);
    }
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    await this.storage.init();

    if (this.opts.identity) {
      this.identity = this.opts.identity;
    } else {
      const saved = await this.storage.getMeta(IDENTITY_META_KEY);
      if (saved) {
        this.identity = importIdentity(saved);
      } else {
        this.identity = generateIdentity();
        await this.storage.setMeta(
          IDENTITY_META_KEY,
          exportIdentity(this.identity),
        );
      }
    }

    this.localEventCount = await this.storage.countEvents();

    this.mesh = new MeshNode({
      pubkey: this.identity.pubkey,
      privkey: this.identity.privkey,
      storage: this.storage,
      relays: this.opts.relays,
      publicTrackers: this.opts.publicTrackers,
      trackerNamespace: this.opts.trackerNamespace,
      iceServers: this.opts.iceServers,
      iceTimeoutMs: this.opts.iceTimeoutMs,
      disableWebRTC: this.opts.disableWebRTC,
      privacyMode: this.opts.privacyMode,
      dandelionStem: this.opts.dandelionStem,
      targetDegree: this.opts.targetDegree,
      maxDegree: this.opts.maxDegree,
      reconnectMs: this.opts.reconnectMs,
      guardConfig: this.opts.guardConfig,
      validateEvent: (event) => this.validateIncomingEvent(event),
      onEvent: async (event) => {
        await this.applyEventToMaterializedView(event);
      },
      onStatusChange: () => {
        this.emitStats();
      },
    });

    this.initialized = true;
    this.emitStats();
  }

  getIdentity(): Identity {
    return this.identity;
  }

  exportRecoveryKey(): string {
    return exportIdentity(this.identity);
  }

  async importRecoveryKey(key: string): Promise<Identity> {
    const imported = importIdentity(key);
    this.identity = imported;
    this.mesh?.updateIdentity(imported);
    await this.storage.setMeta(IDENTITY_META_KEY, exportIdentity(imported));
    return imported;
  }

  getStorage(): StorageAdapter {
    return this.storage;
  }

  getMesh(): MeshNode {
    return this.mesh;
  }

  collection<K extends keyof TSchema["collections"] & string>(
    name: K,
  ): CollectionHandle<CollectionRecord<TSchema, K>> {
    const def = this.schema.collections[name];
    if (!def) {
      throw new Error(`Collection "${name}" is not defined in schema`);
    }
    return new CollectionHandle<CollectionRecord<TSchema, K>>(
      this,
      name,
      def as CollectionDefinition<CollectionRecord<TSchema, K>>,
    );
  }

  /**
   * Validates an incoming event against the collection's stateless validator
   * and ownership rule before storage or gossip forwarding (omission enforcement).
   */
  private validateIncomingEvent(event: TaiiEvent): boolean {
    const def = this.schema.collections[event.collection];
    if (!def) return false;
    if (def.customValidate && !def.customValidate(event)) {
      return false;
    }
    const ownership = resolveOwnership(def);
    if (def.mode !== "log" && !verifyEntityOwnership(event, ownership)) {
      return false;
    }
    if (event.kind === "put" || event.kind === "event") {
      if (def.validate && !matchesQuery(event.payload, def.validate)) {
        return false;
      }
    }
    return true;
  }

  /** Records latest event ID as the causal head for its indexed topics. */
  private recordTopicHeads(event: TaiiEvent): void {
    for (const topic of event.indexes) {
      const prev = this.topicHeads.get(topic) ?? [];
      const next = [event.id, ...prev.filter((id) => id !== event.id)].slice(0, 2);
      this.topicHeads.set(topic, next);
    }
  }

  /** Returns up to 4 recent parent event IDs across the given topics for causal linking. */
  getCausalParents(topics: readonly string[]): string[] | undefined {
    const parents = new Set<string>();
    for (const t of topics) {
      const heads = this.topicHeads.get(t);
      if (!heads) continue;
      for (const id of heads) {
        parents.add(id);
        if (parents.size >= 4) break;
      }
      if (parents.size >= 4) break;
    }
    return parents.size > 0 ? Array.from(parents) : undefined;
  }

  async commitLocalEvent(event: TaiiEvent): Promise<MaterializedEntity> {
    const inserted = await this.storage.putEvent(event);
    if (inserted) this.localEventCount++;
    this.recordTopicHeads(event);

    const entity = await this.applyEventToMaterializedView(event);
    if (!entity) {
      throw new Error("Local event was rejected by materialized view reducer");
    }

    if (!this.offline) {
      this.mesh.publishEvent(event);
    }
    this.emitStats();
    return entity;
  }

  /**
   * Public test/diagnostic hook to simulate receiving a raw event from an untrusted peer.
   * Returns true if accepted, false if omitted.
   */
  async ingestUntrustedEvent(raw: unknown): Promise<boolean> {
    const check = verifyEvent(raw);
    if (!check.ok) return false;
    if (!this.validateIncomingEvent(check.event)) return false;
    const inserted = await this.storage.putEvent(check.event);
    if (inserted) this.localEventCount++;
    const entity = await this.applyEventToMaterializedView(check.event);
    this.emitStats();
    return entity !== null;
  }

  private async applyEventToMaterializedView(
    event: TaiiEvent,
  ): Promise<MaterializedEntity | null> {
    const def = this.schema.collections[event.collection];
    if (!def) return null;

    const entityId = event.entityId ?? event.id;
    const existing = await this.storage.getEntity(event.collection, entityId);
    const res = reduceEvent(def, existing, event);
    if (res.status !== "applied") return null;
    this.recordTopicHeads(event);

    await this.storage.putEntity(res.entity);
    this.localEventCount = await this.storage.countEvents();
    await this.notifyWatchers(event.collection);
    this.emitStats();
    return res.entity;
  }

  registerWatcher(watcher: ActiveWatcher): () => void {
    this.watchers.add(watcher);

    const newTopics: string[] = [];
    for (const topic of watcher.topics) {
      const prev = this.topicRefCounts.get(topic) ?? 0;
      this.topicRefCounts.set(topic, prev + 1);
      if (prev === 0) newTopics.push(topic);
    }
    if (newTopics.length > 0 && !this.offline) {
      this.mesh.subscribe(newTopics);
    }

    // Immediate local-first emission from persisted storage
    void this.runWatcher(watcher);

    return () => {
      this.watchers.delete(watcher);
      const removedTopics: string[] = [];
      for (const topic of watcher.topics) {
        const next = (this.topicRefCounts.get(topic) ?? 1) - 1;
        if (next <= 0) {
          this.topicRefCounts.delete(topic);
          removedTopics.push(topic);
        } else {
          this.topicRefCounts.set(topic, next);
        }
      }
      if (removedTopics.length > 0) {
        this.mesh.unsubscribe(removedTopics);
      }
    };
  }

  private async runWatcher(watcher: ActiveWatcher): Promise<void> {
    const entities = await this.storage.queryEntities(
      watcher.collection,
      watcher.filter,
      {
        sort: watcher.opts.sort,
        limit: watcher.opts.limit,
        includeDeleted: watcher.opts.includeDeleted,
      },
    );
    watcher.callback(entities.map((e) => toMaterializedDoc(e)));
  }

  private async notifyWatchers(collection: string): Promise<void> {
    const tasks: Promise<void>[] = [];
    for (const w of this.watchers) {
      if (w.collection === collection) {
        tasks.push(this.runWatcher(w));
      }
    }
    await Promise.all(tasks);
  }

  /**
   * Splits a binary file into content-addressed SHA-256 chunks, stores them in
   * local IndexedDB/SQLite, and uploads them to connected seeders/HTTP relays.
   */
  async putBlob(
    bytes: Uint8Array,
    meta: { name: string; mimeType: string; maxBytes?: number },
  ): Promise<BlobManifest> {
    const limit = meta.maxBytes ?? DEFAULT_MAX_BLOB_BYTES;
    if (bytes.byteLength > limit) {
      throw new Error(
        `File "${meta.name}" exceeds max size (${Math.round(limit / (1024 * 1024))} MB)`,
      );
    }
    const { manifest, chunks } = splitBlobIntoChunks(bytes, meta);
    for (const chunk of chunks) {
      await this.storage.putBlobChunk(chunk.hash, chunk.data);
      if (!this.offline) {
        this.mesh.publishBlobChunk(chunk.hash, chunk.data);
      }
    }
    this.emitStats();
    return manifest;
  }

  /**
   * Retrieves a content-addressed file by its manifest from local storage or in
   * parallel from WebRTC peers / connected seeders / Vercel Blob, verifying every SHA-256 hash.
   */
  async getBlob(
    manifest: BlobManifest,
    timeoutMs = 8000,
  ): Promise<Uint8Array | null> {
    const chunkMap = new Map<string, Uint8Array>();
    const results = await Promise.all(
      manifest.chunkHashes.map(async (hash) => {
        const data = await this.mesh.requestBlobChunk(hash, timeoutMs);
        return { hash, data };
      }),
    );
    for (const { hash, data } of results) {
      if (!data) return null;
      chunkMap.set(hash, data);
    }
    return assembleBlobChunks(manifest, chunkMap);
  }

  addRelay(url: string): void {
    this.mesh.addRelay(url);
    this.emitStats();
  }

  removeRelay(url: string): void {
    this.mesh.removeRelay(url);
    this.emitStats();
  }

  getRelays(): RelayInfo[] {
    return this.mesh.getRelays();
  }

  getPeerId(): string {
    return this.mesh.peerId;
  }

  publishEphemeral(topic: string, payload: unknown, toPeerId?: string): void {
    this.mesh.publishEphemeral(topic, payload, toPeerId);
  }

  onEphemeral(topic: string, handler: EphemeralHandler): () => void {
    return this.mesh.onEphemeral(topic, handler);
  }

  async getStorageUsage(): Promise<StorageUsage> {
    return this.storage.getStorageUsage();
  }

  async setRollingWindowPolicy(policy: RollingWindowPolicy): Promise<void> {
    await this.storage.setRollingWindowPolicy?.(policy);
    this.localEventCount = await this.storage.countEvents();
    this.emitStats();
  }

  setSeedersDisconnected(disconnected: boolean): void {
    this.mesh.setSeedersDisconnected(disconnected);
    this.emitStats();
  }

  setOffline(offline: boolean): void {
    this.offline = offline;
    this.mesh.setSeedersDisconnected(offline);
    if (!offline) {
      const activeTopics = Array.from(this.topicRefCounts.keys());
      if (activeTopics.length > 0) {
        this.mesh.subscribe(activeTopics);
      }
      void this.mesh.syncAll();
    }
    this.emitStats();
  }

  async syncNow(): Promise<void> {
    if (!this.offline) {
      await this.mesh.syncAll();
    }
  }

  getStats(): TaiiNetStats {
    return {
      ...this.mesh.getStats(),
      localEventCount: this.localEventCount,
      offline: this.offline,
    };
  }

  onStats(cb: (stats: TaiiNetStats) => void): () => void {
    this.statsListeners.add(cb);
    cb(this.getStats());
    return () => {
      this.statsListeners.delete(cb);
    };
  }

  private emitStats(): void {
    if (!this.mesh) return;
    const stats = this.getStats();
    for (const cb of this.statsListeners) {
      cb(stats);
    }
  }

  async close(): Promise<void> {
    this.watchers.clear();
    this.statsListeners.clear();
    this.mesh?.close();
    await this.storage.close();
  }
}

export async function createTaiiNet<TSchema extends TaiiSchema>(
  opts: TaiiNetOptions<TSchema>,
): Promise<TaiiNetClient<TSchema>> {
  const client = new TaiiNetClient(opts);
  await client.init();
  return client;
}

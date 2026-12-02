import {
  compareEventOrder,
  estimateEventBytes,
  matchesQuery,
  type MaterializedEntity,
  type NegentropyItem,
  type QueryFilter,
  sortDocuments,
  type TaiiEvent,
  verifyBlobChunk,
} from "@taiinet/core";
import {
  entityToQueryableDoc,
  type QueryEntitiesOptions,
  type RollingWindowPolicy,
  type StorageAdapter,
  type StorageUsage,
} from "./types.ts";

const DB_VERSION = 2;
const WINDOW_FLOOR_META_KEY = "__taiinet_window_floor__";

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

export interface IndexedDBAdapterOptions {
  dbName?: string;
  indexedDB?: IDBFactory;
  rollingWindow?: RollingWindowPolicy;
}

interface StoredBlobRow {
  hash: string;
  data: Uint8Array;
  byteSize: number;
  storedAt: number;
}

export class IndexedDBAdapter implements StorageAdapter {
  private db: IDBDatabase | null = null;
  private readonly dbName: string;
  private readonly idbFactory: IDBFactory | undefined;
  private policy: RollingWindowPolicy;
  private windowFloor = 0;

  constructor(opts: IndexedDBAdapterOptions = {}) {
    this.dbName = opts.dbName ?? "taiinet-v1";
    this.idbFactory = opts.indexedDB;
    this.policy = { ...(opts.rollingWindow ?? {}) };
  }

  private requireDb(): IDBDatabase {
    if (!this.db) {
      throw new Error("IndexedDBAdapter not initialized; call init() first");
    }
    return this.db;
  }

  async init(): Promise<void> {
    if (this.db) return;
    const factory = this.idbFactory ?? globalThis.indexedDB;
    if (!factory) {
      throw new Error("IndexedDB is not available in this environment");
    }

    this.db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = factory.open(this.dbName, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("events")) {
          db.createObjectStore("events", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("topic_events")) {
          const store = db.createObjectStore("topic_events", {
            keyPath: ["topic", "id"],
          });
          store.createIndex("by_topic", "topic", { unique: false });
        }
        if (!db.objectStoreNames.contains("entities")) {
          const store = db.createObjectStore("entities", {
            keyPath: ["collection", "entityId"],
          });
          store.createIndex("by_collection", "collection", { unique: false });
        }
        if (!db.objectStoreNames.contains("blobs")) {
          const store = db.createObjectStore("blobs", { keyPath: "hash" });
          store.createIndex("by_stored_at", "storedAt", { unique: false });
        }
        if (!db.objectStoreNames.contains("meta")) {
          db.createObjectStore("meta", { keyPath: "key" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });

    const savedFloor = await this.getMeta(WINDOW_FLOOR_META_KEY);
    if (savedFloor) {
      this.windowFloor = Number(savedFloor) || 0;
    }
  }

  async close(): Promise<void> {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  async setRollingWindowPolicy(policy: RollingWindowPolicy): Promise<void> {
    this.policy = { ...policy };
    await this.enforceEventWindow();
    await this.enforceBlobWindow();
  }

  private async enforceEventWindow(): Promise<void> {
    const maxEvents = this.policy.maxEvents;
    const maxBytes = this.policy.maxEventBytes;
    if (maxEvents === undefined && maxBytes === undefined) return;

    const db = this.requireDb();
    const readTx = db.transaction("events", "readonly");
    const all = (await reqToPromise(readTx.objectStore("events").getAll())) as TaiiEvent[];
    let totalBytes = 0;
    const sizes = new Map<string, number>();
    for (const ev of all) {
      const sz = estimateEventBytes(ev);
      sizes.set(ev.id, sz);
      totalBytes += sz;
    }

    if (
      (maxEvents === undefined || all.length <= maxEvents) &&
      (maxBytes === undefined || totalBytes <= maxBytes)
    ) {
      return;
    }

    all.sort(compareEventOrder);
    let count = all.length;
    const toDelete: TaiiEvent[] = [];
    for (const ev of all) {
      if (
        (maxEvents === undefined || count <= maxEvents) &&
        (maxBytes === undefined || totalBytes <= maxBytes)
      ) {
        break;
      }
      toDelete.push(ev);
      count--;
      totalBytes = Math.max(0, totalBytes - (sizes.get(ev.id) ?? 0));
      if (ev.createdAt > this.windowFloor) {
        this.windowFloor = ev.createdAt;
      }
    }

    if (toDelete.length === 0) return;
    const writeTx = db.transaction(["events", "topic_events", "meta"], "readwrite");
    const evStore = writeTx.objectStore("events");
    const topicStore = writeTx.objectStore("topic_events");
    for (const ev of toDelete) {
      evStore.delete(ev.id);
      for (const topic of ev.indexes) {
        topicStore.delete([topic, ev.id]);
      }
    }
    writeTx.objectStore("meta").put({
      key: WINDOW_FLOOR_META_KEY,
      value: String(this.windowFloor),
    });
    await txDone(writeTx);
  }

  private async enforceBlobWindow(): Promise<void> {
    const maxBlobBytes = this.policy.maxBlobBytes;
    if (maxBlobBytes === undefined) return;

    const db = this.requireDb();
    const readTx = db.transaction("blobs", "readonly");
    const all = (await reqToPromise(readTx.objectStore("blobs").getAll())) as StoredBlobRow[];
    let totalBytes = all.reduce((acc, b) => acc + b.byteSize, 0);
    if (totalBytes <= maxBlobBytes) return;

    all.sort((a, b) => a.storedAt - b.storedAt);
    const writeTx = db.transaction("blobs", "readwrite");
    const store = writeTx.objectStore("blobs");
    for (const b of all) {
      if (totalBytes <= maxBlobBytes) break;
      store.delete(b.hash);
      totalBytes = Math.max(0, totalBytes - b.byteSize);
    }
    await txDone(writeTx);
  }

  async putEvent(event: TaiiEvent): Promise<boolean> {
    if (this.windowFloor > 0 && event.createdAt < this.windowFloor) {
      return false;
    }
    const db = this.requireDb();
    const tx = db.transaction(["events", "topic_events"], "readwrite");
    const eventsStore = tx.objectStore("events");
    const existing = await reqToPromise(eventsStore.getKey(event.id));
    if (existing !== undefined) {
      await txDone(tx);
      return false;
    }
    eventsStore.put(event);
    const topicStore = tx.objectStore("topic_events");
    for (const topic of event.indexes) {
      topicStore.put({ topic, id: event.id, createdAt: event.createdAt });
    }
    await txDone(tx);
    await this.enforceEventWindow();
    return true;
  }

  async putEventsBatch(events: readonly TaiiEvent[]): Promise<TaiiEvent[]> {
    if (events.length === 0) return [];
    const db = this.requireDb();
    const tx = db.transaction(["events", "topic_events"], "readwrite");
    const eventsStore = tx.objectStore("events");
    const topicStore = tx.objectStore("topic_events");
    const inserted: TaiiEvent[] = [];

    for (const event of events) {
      if (this.windowFloor > 0 && event.createdAt < this.windowFloor) continue;
      const existing = await reqToPromise(eventsStore.getKey(event.id));
      if (existing !== undefined) continue;
      eventsStore.put(event);
      for (const topic of event.indexes) {
        topicStore.put({ topic, id: event.id, createdAt: event.createdAt });
      }
      inserted.push(event);
    }

    await txDone(tx);
    if (inserted.length > 0) {
      await this.enforceEventWindow();
    }
    return inserted;
  }

  async hasEvent(id: string): Promise<boolean> {
    const db = this.requireDb();
    const tx = db.transaction("events", "readonly");
    const key = await reqToPromise(tx.objectStore("events").getKey(id));
    return key !== undefined;
  }

  async getEvent(id: string): Promise<TaiiEvent | null> {
    const db = this.requireDb();
    const tx = db.transaction("events", "readonly");
    const res = await reqToPromise(tx.objectStore("events").get(id));
    return (res as TaiiEvent | undefined) ?? null;
  }

  async getEventsByIds(ids: readonly string[]): Promise<TaiiEvent[]> {
    if (ids.length === 0) return [];
    const db = this.requireDb();
    const tx = db.transaction("events", "readonly");
    const store = tx.objectStore("events");
    const out: TaiiEvent[] = [];
    for (const id of ids) {
      const ev = (await reqToPromise(store.get(id))) as TaiiEvent | undefined;
      if (ev) out.push(ev);
    }
    return out;
  }

  async getTopicNegentropyItems(
    topic: string,
    sinceTs = 0,
  ): Promise<NegentropyItem[]> {
    const db = this.requireDb();
    const tx = db.transaction("topic_events", "readonly");
    const idx = tx.objectStore("topic_events").index("by_topic");
    const rows = (await reqToPromise(idx.getAll(topic))) as {
      topic: string;
      id: string;
      createdAt: number;
    }[];
    return rows
      .filter((r) => sinceTs <= 0 || r.createdAt >= sinceTs)
      .map((r) => ({ timestamp: r.createdAt, id: r.id }))
      .sort((a, b) =>
        compareEventOrder(
          { createdAt: a.timestamp, id: a.id },
          { createdAt: b.timestamp, id: b.id },
        ),
      );
  }

  async getTopicEvents(topic: string, limit?: number): Promise<TaiiEvent[]> {
    const items = await this.getTopicNegentropyItems(topic);
    const slice = limit !== undefined ? items.slice(0, limit) : items;
    return this.getEventsByIds(slice.map((i) => i.id));
  }

  async countEvents(): Promise<number> {
    const db = this.requireDb();
    const tx = db.transaction("events", "readonly");
    return await reqToPromise(tx.objectStore("events").count());
  }

  async getWindowFloor(): Promise<number> {
    return this.windowFloor;
  }

  async getStorageUsage(): Promise<StorageUsage> {
    const db = this.requireDb();
    const tx = db.transaction(["events", "blobs"], "readonly");
    const events = (await reqToPromise(tx.objectStore("events").getAll())) as TaiiEvent[];
    const blobs = (await reqToPromise(tx.objectStore("blobs").getAll())) as StoredBlobRow[];
    let approxEventBytes = 0;
    for (const ev of events) approxEventBytes += estimateEventBytes(ev);
    let blobBytes = 0;
    for (const b of blobs) blobBytes += b.byteSize;
    return {
      events: events.length,
      approxEventBytes,
      blobChunks: blobs.length,
      blobBytes,
      windowFloor: this.windowFloor,
    };
  }

  async putBlobChunk(hash: string, data: Uint8Array): Promise<boolean> {
    if (!verifyBlobChunk(hash, data)) {
      throw new Error(`Blob chunk SHA-256 mismatch for ${hash}`);
    }
    const db = this.requireDb();
    const tx = db.transaction("blobs", "readwrite");
    const store = tx.objectStore("blobs");
    const existing = await reqToPromise(store.getKey(hash));
    if (existing !== undefined) {
      await txDone(tx);
      return false;
    }
    const copy = new Uint8Array(data);
    store.put({
      hash,
      data: copy,
      byteSize: copy.byteLength,
      storedAt: Date.now(),
    } satisfies StoredBlobRow);
    await txDone(tx);
    await this.enforceBlobWindow();
    return true;
  }

  async getBlobChunk(hash: string): Promise<Uint8Array | null> {
    const db = this.requireDb();
    const tx = db.transaction("blobs", "readonly");
    const row = (await reqToPromise(tx.objectStore("blobs").get(hash))) as
      | StoredBlobRow
      | undefined;
    if (!row) return null;
    return row.data instanceof Uint8Array
      ? new Uint8Array(row.data)
      : new Uint8Array(row.data);
  }

  async hasBlobChunk(hash: string): Promise<boolean> {
    const db = this.requireDb();
    const tx = db.transaction("blobs", "readonly");
    const key = await reqToPromise(tx.objectStore("blobs").getKey(hash));
    return key !== undefined;
  }

  async getEntity(
    collection: string,
    entityId: string,
  ): Promise<MaterializedEntity | null> {
    const db = this.requireDb();
    const tx = db.transaction("entities", "readonly");
    const res = await reqToPromise(
      tx.objectStore("entities").get([collection, entityId]),
    );
    return (res as MaterializedEntity | undefined) ?? null;
  }

  async putEntity(entity: MaterializedEntity): Promise<void> {
    const db = this.requireDb();
    const tx = db.transaction("entities", "readwrite");
    tx.objectStore("entities").put(entity);
    await txDone(tx);
  }

  async queryEntities(
    collection: string,
    filter: QueryFilter,
    opts?: QueryEntitiesOptions,
  ): Promise<MaterializedEntity[]> {
    const db = this.requireDb();
    const tx = db.transaction("entities", "readonly");
    const idx = tx.objectStore("entities").index("by_collection");
    const rows = (await reqToPromise(
      idx.getAll(collection),
    )) as MaterializedEntity[];

    const matched: { entity: MaterializedEntity; doc: Record<string, unknown> }[] = [];
    for (const entity of rows) {
      if (!opts?.includeDeleted && entity.deleted) continue;
      const doc = entityToQueryableDoc(entity);
      if (matchesQuery(doc, filter)) {
        matched.push({ entity, doc });
      }
    }

    if (opts?.sort) {
      const sortedDocs = sortDocuments(
        matched.map((m) => ({ ...m.doc, __entity: m.entity })),
        opts.sort,
      );
      const res = sortedDocs.map((d) => d.__entity as MaterializedEntity);
      return opts.limit !== undefined ? res.slice(0, opts.limit) : res;
    }

    const res = matched.map((m) => m.entity);
    return opts?.limit !== undefined ? res.slice(0, opts.limit) : res;
  }

  async getMeta(key: string): Promise<string | null> {
    const db = this.requireDb();
    const tx = db.transaction("meta", "readonly");
    const row = (await reqToPromise(tx.objectStore("meta").get(key))) as
      | { key: string; value: string }
      | undefined;
    return row ? row.value : null;
  }

  async setMeta(key: string, value: string): Promise<void> {
    const db = this.requireDb();
    const tx = db.transaction("meta", "readwrite");
    tx.objectStore("meta").put({ key, value });
    await txDone(tx);
  }

  async deleteMeta(key: string): Promise<void> {
    const db = this.requireDb();
    const tx = db.transaction("meta", "readwrite");
    tx.objectStore("meta").delete(key);
    await txDone(tx);
  }
}

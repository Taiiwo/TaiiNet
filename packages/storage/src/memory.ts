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

interface StoredBlobEntry {
  hash: string;
  data: Uint8Array;
  storedAt: number;
}

export class MemoryAdapter implements StorageAdapter {
  private events = new Map<string, { event: TaiiEvent; bytes: number }>();
  private topicIndex = new Map<string, Map<string, NegentropyItem>>();
  private entities = new Map<string, Map<string, MaterializedEntity>>();
  private blobs = new Map<string, StoredBlobEntry>();
  private meta = new Map<string, string>();
  private policy: RollingWindowPolicy;
  private approxEventBytes = 0;
  private blobBytes = 0;
  private windowFloor = 0;

  constructor(policy: RollingWindowPolicy = {}) {
    this.policy = { ...policy };
  }

  async init(): Promise<void> {}

  async close(): Promise<void> {}

  async setRollingWindowPolicy(policy: RollingWindowPolicy): Promise<void> {
    this.policy = { ...policy };
    this.enforceEventWindow();
    this.enforceBlobWindow();
  }

  private enforceEventWindow(): void {
    const maxEvents = this.policy.maxEvents;
    const maxBytes = this.policy.maxEventBytes;
    if (maxEvents === undefined && maxBytes === undefined) return;

    const needsTrim = () =>
      (maxEvents !== undefined && this.events.size > maxEvents) ||
      (maxBytes !== undefined && this.approxEventBytes > maxBytes);

    if (!needsTrim()) return;

    const ordered = Array.from(this.events.values()).sort((a, b) =>
      compareEventOrder(a.event, b.event),
    );
    let idx = 0;
    while (idx < ordered.length && needsTrim()) {
      const victim = ordered[idx++]!;
      this.events.delete(victim.event.id);
      this.approxEventBytes = Math.max(0, this.approxEventBytes - victim.bytes);
      for (const topic of victim.event.indexes) {
        const bucket = this.topicIndex.get(topic);
        if (bucket) {
          bucket.delete(victim.event.id);
          if (bucket.size === 0) this.topicIndex.delete(topic);
        }
      }
      if (victim.event.createdAt > this.windowFloor) {
        this.windowFloor = victim.event.createdAt;
      }
    }
  }

  private enforceBlobWindow(): void {
    const maxBlobBytes = this.policy.maxBlobBytes;
    if (maxBlobBytes === undefined || this.blobBytes <= maxBlobBytes) return;

    const ordered = Array.from(this.blobs.values()).sort(
      (a, b) => a.storedAt - b.storedAt,
    );
    let idx = 0;
    while (idx < ordered.length && this.blobBytes > maxBlobBytes) {
      const victim = ordered[idx++]!;
      this.blobs.delete(victim.hash);
      this.blobBytes = Math.max(0, this.blobBytes - victim.data.byteLength);
    }
  }

  async putEvent(event: TaiiEvent): Promise<boolean> {
    if (this.events.has(event.id)) return false;
    if (this.windowFloor > 0 && event.createdAt < this.windowFloor) {
      return false;
    }
    const bytes = estimateEventBytes(event);
    this.events.set(event.id, { event, bytes });
    this.approxEventBytes += bytes;
    for (const topic of event.indexes) {
      let bucket = this.topicIndex.get(topic);
      if (!bucket) {
        bucket = new Map();
        this.topicIndex.set(topic, bucket);
      }
      bucket.set(event.id, { timestamp: event.createdAt, id: event.id });
    }
    this.enforceEventWindow();
    return true;
  }

  async putEventsBatch(events: readonly TaiiEvent[]): Promise<TaiiEvent[]> {
    const inserted: TaiiEvent[] = [];
    for (const ev of events) {
      if (await this.putEvent(ev)) {
        inserted.push(ev);
      }
    }
    return inserted;
  }

  async hasEvent(id: string): Promise<boolean> {
    return this.events.has(id);
  }

  async getEvent(id: string): Promise<TaiiEvent | null> {
    return this.events.get(id)?.event ?? null;
  }

  async getEventsByIds(ids: readonly string[]): Promise<TaiiEvent[]> {
    const out: TaiiEvent[] = [];
    for (const id of ids) {
      const entry = this.events.get(id);
      if (entry) out.push(entry.event);
    }
    return out;
  }

  async getTopicNegentropyItems(
    topic: string,
    sinceTs = 0,
  ): Promise<NegentropyItem[]> {
    const bucket = this.topicIndex.get(topic);
    if (!bucket) return [];
    const items = Array.from(bucket.values());
    const filtered = sinceTs > 0 ? items.filter((i) => i.timestamp >= sinceTs) : items;
    return filtered.sort((a, b) =>
      compareEventOrder(
        { createdAt: a.timestamp, id: a.id },
        { createdAt: b.timestamp, id: b.id },
      ),
    );
  }

  async getTopicEvents(topic: string, limit?: number): Promise<TaiiEvent[]> {
    const items = await this.getTopicNegentropyItems(topic);
    const slice = limit !== undefined ? items.slice(0, limit) : items;
    const out: TaiiEvent[] = [];
    for (const item of slice) {
      const entry = this.events.get(item.id);
      if (entry) out.push(entry.event);
    }
    return out;
  }

  async countEvents(): Promise<number> {
    return this.events.size;
  }

  async getWindowFloor(): Promise<number> {
    return this.windowFloor;
  }

  async getStorageUsage(): Promise<StorageUsage> {
    return {
      events: this.events.size,
      approxEventBytes: this.approxEventBytes,
      blobChunks: this.blobs.size,
      blobBytes: this.blobBytes,
      windowFloor: this.windowFloor,
    };
  }

  async putBlobChunk(hash: string, data: Uint8Array): Promise<boolean> {
    if (!verifyBlobChunk(hash, data)) {
      throw new Error(`Blob chunk SHA-256 mismatch for ${hash}`);
    }
    if (this.blobs.has(hash)) return false;
    const copy = new Uint8Array(data);
    this.blobs.set(hash, { hash, data: copy, storedAt: Date.now() });
    this.blobBytes += copy.byteLength;
    this.enforceBlobWindow();
    return true;
  }

  async getBlobChunk(hash: string): Promise<Uint8Array | null> {
    const entry = this.blobs.get(hash);
    return entry ? new Uint8Array(entry.data) : null;
  }

  async hasBlobChunk(hash: string): Promise<boolean> {
    return this.blobs.has(hash);
  }

  async getEntity(
    collection: string,
    entityId: string,
  ): Promise<MaterializedEntity | null> {
    return this.entities.get(collection)?.get(entityId) ?? null;
  }

  async putEntity(entity: MaterializedEntity): Promise<void> {
    let col = this.entities.get(entity.collection);
    if (!col) {
      col = new Map();
      this.entities.set(entity.collection, col);
    }
    col.set(entity.entityId, entity);
  }

  async queryEntities(
    collection: string,
    filter: QueryFilter,
    opts?: QueryEntitiesOptions,
  ): Promise<MaterializedEntity[]> {
    const col = this.entities.get(collection);
    if (!col) return [];
    const matched: { entity: MaterializedEntity; doc: Record<string, unknown> }[] = [];
    for (const entity of col.values()) {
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
    return this.meta.get(key) ?? null;
  }

  async setMeta(key: string, value: string): Promise<void> {
    this.meta.set(key, value);
  }

  async deleteMeta(key: string): Promise<void> {
    this.meta.delete(key);
  }
}

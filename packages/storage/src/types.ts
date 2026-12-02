import type {
  MaterializedEntity,
  NegentropyItem,
  QueryFilter,
  SortSpec,
  TaiiEvent,
} from "@taiinet/core";

export interface QueryEntitiesOptions {
  sort?: SortSpec;
  limit?: number;
  includeDeleted?: boolean;
}

export interface RollingWindowPolicy {
  /** Max signed events to retain locally; oldest events are evicted first */
  maxEvents?: number;
  /** Max approximate event bytes to retain */
  maxEventBytes?: number;
  /** Max content-addressed blob chunk bytes to retain */
  maxBlobBytes?: number;
}

export interface StorageUsage {
  events: number;
  approxEventBytes: number;
  blobChunks: number;
  blobBytes: number;
  /** Timestamp floor below which oldest events were evicted (0 = no evictions yet) */
  windowFloor: number;
}

export interface StorageAdapter {
  init(): Promise<void>;
  close(): Promise<void>;

  /** Persists a verified event and its topic index rows. Returns true if newly inserted. */
  putEvent(event: TaiiEvent): Promise<boolean>;
  putEventsBatch(events: readonly TaiiEvent[]): Promise<TaiiEvent[]>;
  hasEvent(id: string): Promise<boolean>;
  getEvent(id: string): Promise<TaiiEvent | null>;
  getEventsByIds(ids: readonly string[]): Promise<TaiiEvent[]>;

  /** Returns `(timestamp, id)` pairs in deterministic order for Negentropy sync. */
  getTopicNegentropyItems(topic: string, sinceTs?: number): Promise<NegentropyItem[]>;
  getTopicEvents(topic: string, limit?: number): Promise<TaiiEvent[]>;
  countEvents(): Promise<number>;

  /** Rolling-window introspection & configuration */
  getWindowFloor(): Promise<number>;
  getStorageUsage(): Promise<StorageUsage>;
  setRollingWindowPolicy?(policy: RollingWindowPolicy): Promise<void>;

  /** Content-addressed binary blob chunks (SHA-256 keyed) */
  putBlobChunk(hash: string, data: Uint8Array): Promise<boolean>;
  getBlobChunk(hash: string): Promise<Uint8Array | null>;
  hasBlobChunk(hash: string): Promise<boolean>;

  /** Persisted materialized entity store */
  getEntity(
    collection: string,
    entityId: string,
  ): Promise<MaterializedEntity | null>;
  putEntity(entity: MaterializedEntity): Promise<void>;
  queryEntities(
    collection: string,
    filter: QueryFilter,
    opts?: QueryEntitiesOptions,
  ): Promise<MaterializedEntity[]>;

  /** Local key-value metadata (saved keypair, offline outbox, hosting preferences) */
  getMeta(key: string): Promise<string | null>;
  setMeta(key: string, value: string): Promise<void>;
  deleteMeta(key: string): Promise<void>;
}

/**
 * Helper: builds a merged document view of a MaterializedEntity for query matching
 * and sorting (`data` fields plus `entityId`, `pubkey`, `createdAt`, `updatedAt`).
 */
export function entityToQueryableDoc(
  entity: MaterializedEntity,
): Record<string, unknown> {
  return {
    entityId: entity.entityId,
    pubkey: entity.pubkey,
    createdAt: entity.createdAt,
    updatedAt: entity.updatedAt,
    ...entity.data,
  };
}

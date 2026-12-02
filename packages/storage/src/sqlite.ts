import {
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

interface SqliteStatement {
  run(...params: unknown[]): unknown;
  get(...params: unknown[]): any;
  all(...params: unknown[]): any[];
}

interface SqliteDatabaseLike {
  exec(sql: string): unknown;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

const WINDOW_FLOOR_META_KEY = "__taiinet_window_floor__";

async function openSqliteDatabase(path: string): Promise<SqliteDatabaseLike> {
  if (typeof (globalThis as Record<string, unknown>).Bun !== "undefined") {
    const bunModName = "bun:sqlite";
    const mod = (await import(/* webpackIgnore: true */ bunModName)) as {
      Database: new (
        path: string,
        opts?: { create?: boolean },
      ) => SqliteDatabaseLike;
    };
    return new mod.Database(path, { create: true });
  }
  const nodeModName = "node:sqlite";
  const mod = (await import(/* webpackIgnore: true */ nodeModName)) as {
    DatabaseSync: new (path: string) => SqliteDatabaseLike;
  };
  return new mod.DatabaseSync(path);
}

/**
 * Dual-runtime SQLite storage adapter supporting both `bun:sqlite` (Bun) and
 * `node:sqlite` (`DatabaseSync`, Node 22+) with rolling-window eviction and native blobs.
 */
export class SQLiteAdapter implements StorageAdapter {
  private db: SqliteDatabaseLike | null = null;
  private readonly dbPath: string;
  private policy: RollingWindowPolicy;
  private windowFloor = 0;

  constructor(dbPath: string = ":memory:", policy: RollingWindowPolicy = {}) {
    this.dbPath = dbPath;
    this.policy = { ...policy };
  }

  private requireDb(): SqliteDatabaseLike {
    if (!this.db) {
      throw new Error("SQLiteAdapter not initialized; call init() first");
    }
    return this.db;
  }

  async init(): Promise<void> {
    if (this.db) return;
    this.db = await openSqliteDatabase(this.dbPath);

    if (this.dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL;");
      this.db.exec("PRAGMA synchronous = NORMAL;");
    }

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS events (
        id TEXT PRIMARY KEY,
        pubkey TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        collection TEXT NOT NULL,
        kind TEXT NOT NULL,
        entity_id TEXT,
        byte_size INTEGER NOT NULL DEFAULT 0,
        json TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_events_order
        ON events (created_at, id);

      CREATE TABLE IF NOT EXISTS topic_events (
        topic TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        event_id TEXT NOT NULL,
        PRIMARY KEY (topic, event_id)
      );

      CREATE INDEX IF NOT EXISTS idx_topic_events_order
        ON topic_events (topic, created_at, event_id);

      CREATE TABLE IF NOT EXISTS entities (
        collection TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        pubkey TEXT NOT NULL,
        deleted INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        json TEXT NOT NULL,
        PRIMARY KEY (collection, entity_id)
      );

      CREATE INDEX IF NOT EXISTS idx_entities_col_del
        ON entities (collection, deleted, updated_at);

      CREATE TABLE IF NOT EXISTS blobs (
        hash TEXT PRIMARY KEY,
        data BLOB NOT NULL,
        byte_size INTEGER NOT NULL,
        stored_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_blobs_stored_at
        ON blobs (stored_at);

      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);

    // Migrate older Phase 1 SQLite DBs missing `byte_size` column safely
    try {
      this.db.exec("ALTER TABLE events ADD COLUMN byte_size INTEGER NOT NULL DEFAULT 0;");
    } catch {
      // column already exists
    }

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
    this.enforceEventWindow();
    this.enforceBlobWindow();
  }

  private enforceEventWindow(): void {
    const db = this.requireDb();
    const maxEvents = this.policy.maxEvents;
    const maxBytes = this.policy.maxEventBytes;
    if (maxEvents === undefined && maxBytes === undefined) return;

    let stats = db
      .prepare("SELECT COUNT(*) AS cnt, COALESCE(SUM(byte_size), 0) AS totalBytes FROM events")
      .get() as { cnt: number; totalBytes: number };

    while (
      (maxEvents !== undefined && Number(stats.cnt) > maxEvents) ||
      (maxBytes !== undefined && Number(stats.totalBytes) > maxBytes)
    ) {
      const batch = db
        .prepare(
          "SELECT id, created_at, byte_size FROM events ORDER BY created_at ASC, id ASC LIMIT 64",
        )
        .all() as { id: string; created_at: number; byte_size: number }[];
      if (batch.length === 0) break;

      let cnt = Number(stats.cnt);
      let totalBytes = Number(stats.totalBytes);
      const delEvent = db.prepare("DELETE FROM events WHERE id = ?");
      const delTopics = db.prepare("DELETE FROM topic_events WHERE event_id = ?");

      db.exec("BEGIN IMMEDIATE");
      try {
        for (const row of batch) {
          if (
            (maxEvents === undefined || cnt <= maxEvents) &&
            (maxBytes === undefined || totalBytes <= maxBytes)
          ) {
            break;
          }
          delEvent.run(row.id);
          delTopics.run(row.id);
          cnt--;
          totalBytes = Math.max(0, totalBytes - Number(row.byte_size));
          if (Number(row.created_at) > this.windowFloor) {
            this.windowFloor = Number(row.created_at);
          }
        }
        db.prepare(
          `INSERT INTO meta (key, value) VALUES (?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        ).run(WINDOW_FLOOR_META_KEY, String(this.windowFloor));
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }

      stats = { cnt, totalBytes };
    }
  }

  private enforceBlobWindow(): void {
    const db = this.requireDb();
    const maxBlobBytes = this.policy.maxBlobBytes;
    if (maxBlobBytes === undefined) return;

    const row = db
      .prepare("SELECT COALESCE(SUM(byte_size), 0) AS totalBytes FROM blobs")
      .get() as { totalBytes: number };
    let totalBytes = Number(row.totalBytes);
    if (totalBytes <= maxBlobBytes) return;

    const oldest = db
      .prepare("SELECT hash, byte_size FROM blobs ORDER BY stored_at ASC")
      .all() as { hash: string; byte_size: number }[];
    const delStmt = db.prepare("DELETE FROM blobs WHERE hash = ?");
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const item of oldest) {
        if (totalBytes <= maxBlobBytes) break;
        delStmt.run(item.hash);
        totalBytes = Math.max(0, totalBytes - Number(item.byte_size));
      }
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }

  async putEvent(event: TaiiEvent): Promise<boolean> {
    const db = this.requireDb();
    if (this.windowFloor > 0 && event.createdAt < this.windowFloor) {
      return false;
    }
    const existing = db.prepare("SELECT 1 FROM events WHERE id = ?").get(event.id);
    if (existing) return false;

    const json = JSON.stringify(event);
    const byteSize = new TextEncoder().encode(json).byteLength;

    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare(
        `INSERT OR IGNORE INTO events (id, pubkey, created_at, collection, kind, entity_id, byte_size, json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        event.id,
        event.pubkey,
        event.createdAt,
        event.collection,
        event.kind,
        event.entityId ?? null,
        byteSize,
        json,
      );

      const topicStmt = db.prepare(
        `INSERT OR IGNORE INTO topic_events (topic, created_at, event_id) VALUES (?, ?, ?)`,
      );
      for (const topic of event.indexes) {
        topicStmt.run(topic, event.createdAt, event.id);
      }
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    this.enforceEventWindow();
    return true;
  }

  async putEventsBatch(events: readonly TaiiEvent[]): Promise<TaiiEvent[]> {
    if (events.length === 0) return [];
    const db = this.requireDb();
    const inserted: TaiiEvent[] = [];

    const checkStmt = db.prepare("SELECT 1 FROM events WHERE id = ?");
    const insertEvent = db.prepare(
      `INSERT OR IGNORE INTO events (id, pubkey, created_at, collection, kind, entity_id, byte_size, json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertTopic = db.prepare(
      `INSERT OR IGNORE INTO topic_events (topic, created_at, event_id) VALUES (?, ?, ?)`,
    );
    const enc = new TextEncoder();

    db.exec("BEGIN IMMEDIATE");
    try {
      for (const event of events) {
        if (this.windowFloor > 0 && event.createdAt < this.windowFloor) continue;
        if (checkStmt.get(event.id)) continue;
        const json = JSON.stringify(event);
        insertEvent.run(
          event.id,
          event.pubkey,
          event.createdAt,
          event.collection,
          event.kind,
          event.entityId ?? null,
          enc.encode(json).byteLength,
          json,
        );
        for (const topic of event.indexes) {
          insertTopic.run(topic, event.createdAt, event.id);
        }
        inserted.push(event);
      }
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    this.enforceEventWindow();
    return inserted;
  }

  async hasEvent(id: string): Promise<boolean> {
    const db = this.requireDb();
    return Boolean(db.prepare("SELECT 1 FROM events WHERE id = ?").get(id));
  }

  async getEvent(id: string): Promise<TaiiEvent | null> {
    const db = this.requireDb();
    const row = db.prepare("SELECT json FROM events WHERE id = ?").get(id) as
      | { json: string }
      | undefined;
    return row ? (JSON.parse(row.json) as TaiiEvent) : null;
  }

  async getEventsByIds(ids: readonly string[]): Promise<TaiiEvent[]> {
    if (ids.length === 0) return [];
    const db = this.requireDb();
    const out: TaiiEvent[] = [];
    const stmt = db.prepare("SELECT json FROM events WHERE id = ?");
    for (const id of ids) {
      const row = stmt.get(id) as { json: string } | undefined;
      if (row) out.push(JSON.parse(row.json) as TaiiEvent);
    }
    return out;
  }

  async getTopicNegentropyItems(
    topic: string,
    sinceTs = 0,
  ): Promise<NegentropyItem[]> {
    const db = this.requireDb();
    const rows = (
      sinceTs > 0
        ? db
            .prepare(
              `SELECT created_at AS timestamp, event_id AS id
               FROM topic_events
               WHERE topic = ? AND created_at >= ?
               ORDER BY created_at ASC, event_id ASC`,
            )
            .all(topic, sinceTs)
        : db
            .prepare(
              `SELECT created_at AS timestamp, event_id AS id
               FROM topic_events
               WHERE topic = ?
               ORDER BY created_at ASC, event_id ASC`,
            )
            .all(topic)
    ) as { timestamp: number; id: string }[];
    return rows.map((r) => ({ timestamp: Number(r.timestamp), id: String(r.id) }));
  }

  async getTopicEvents(topic: string, limit?: number): Promise<TaiiEvent[]> {
    const db = this.requireDb();
    const sql =
      limit !== undefined
        ? `SELECT e.json FROM topic_events t
           JOIN events e ON e.id = t.event_id
           WHERE t.topic = ?
           ORDER BY t.created_at ASC, t.event_id ASC
           LIMIT ?`
        : `SELECT e.json FROM topic_events t
           JOIN events e ON e.id = t.event_id
           WHERE t.topic = ?
           ORDER BY t.created_at ASC, t.event_id ASC`;
    const rows = (
      limit !== undefined
        ? db.prepare(sql).all(topic, limit)
        : db.prepare(sql).all(topic)
    ) as { json: string }[];
    return rows.map((r) => JSON.parse(r.json) as TaiiEvent);
  }

  async countEvents(): Promise<number> {
    const db = this.requireDb();
    const row = db.prepare("SELECT COUNT(*) AS cnt FROM events").get() as {
      cnt: number;
    };
    return Number(row.cnt);
  }

  async getWindowFloor(): Promise<number> {
    return this.windowFloor;
  }

  async getStorageUsage(): Promise<StorageUsage> {
    const db = this.requireDb();
    const ev = db
      .prepare("SELECT COUNT(*) AS cnt, COALESCE(SUM(byte_size), 0) AS bytes FROM events")
      .get() as { cnt: number; bytes: number };
    const bl = db
      .prepare("SELECT COUNT(*) AS cnt, COALESCE(SUM(byte_size), 0) AS bytes FROM blobs")
      .get() as { cnt: number; bytes: number };
    return {
      events: Number(ev.cnt),
      approxEventBytes: Number(ev.bytes),
      blobChunks: Number(bl.cnt),
      blobBytes: Number(bl.bytes),
      windowFloor: this.windowFloor,
    };
  }

  async putBlobChunk(hash: string, data: Uint8Array): Promise<boolean> {
    if (!verifyBlobChunk(hash, data)) {
      throw new Error(`Blob chunk SHA-256 mismatch for ${hash}`);
    }
    const db = this.requireDb();
    const exists = db.prepare("SELECT 1 FROM blobs WHERE hash = ?").get(hash);
    if (exists) return false;
    db.prepare(
      "INSERT OR IGNORE INTO blobs (hash, data, byte_size, stored_at) VALUES (?, ?, ?, ?)",
    ).run(hash, data, data.byteLength, Date.now());
    this.enforceBlobWindow();
    return true;
  }

  async getBlobChunk(hash: string): Promise<Uint8Array | null> {
    const db = this.requireDb();
    const row = db.prepare("SELECT data FROM blobs WHERE hash = ?").get(hash) as
      | { data: Uint8Array | ArrayBuffer }
      | undefined;
    if (!row) return null;
    return row.data instanceof Uint8Array
      ? new Uint8Array(row.data)
      : new Uint8Array(row.data);
  }

  async hasBlobChunk(hash: string): Promise<boolean> {
    const db = this.requireDb();
    return Boolean(db.prepare("SELECT 1 FROM blobs WHERE hash = ?").get(hash));
  }

  async getEntity(
    collection: string,
    entityId: string,
  ): Promise<MaterializedEntity | null> {
    const db = this.requireDb();
    const row = db
      .prepare("SELECT json FROM entities WHERE collection = ? AND entity_id = ?")
      .get(collection, entityId) as { json: string } | undefined;
    return row ? (JSON.parse(row.json) as MaterializedEntity) : null;
  }

  async putEntity(entity: MaterializedEntity): Promise<void> {
    const db = this.requireDb();
    db.prepare(
      `INSERT INTO entities (collection, entity_id, pubkey, deleted, created_at, updated_at, json)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(collection, entity_id) DO UPDATE SET
         pubkey = excluded.pubkey,
         deleted = excluded.deleted,
         created_at = excluded.created_at,
         updated_at = excluded.updated_at,
         json = excluded.json`,
    ).run(
      entity.collection,
      entity.entityId,
      entity.pubkey,
      entity.deleted ? 1 : 0,
      entity.createdAt,
      entity.updatedAt,
      JSON.stringify(entity),
    );
  }

  async queryEntities(
    collection: string,
    filter: QueryFilter,
    opts?: QueryEntitiesOptions,
  ): Promise<MaterializedEntity[]> {
    const db = this.requireDb();
    const sql = opts?.includeDeleted
      ? "SELECT json FROM entities WHERE collection = ?"
      : "SELECT json FROM entities WHERE collection = ? AND deleted = 0";
    const rows = db.prepare(sql).all(collection) as { json: string }[];

    const matched: { entity: MaterializedEntity; doc: Record<string, unknown> }[] = [];
    for (const row of rows) {
      const entity = JSON.parse(row.json) as MaterializedEntity;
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
    const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as
      | { value: string }
      | undefined;
    return row ? row.value : null;
  }

  async setMeta(key: string, value: string): Promise<void> {
    const db = this.requireDb();
    db.prepare(
      `INSERT INTO meta (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ).run(key, value);
  }

  async deleteMeta(key: string): Promise<void> {
    const db = this.requireDb();
    db.prepare("DELETE FROM meta WHERE key = ?").run(key);
  }
}

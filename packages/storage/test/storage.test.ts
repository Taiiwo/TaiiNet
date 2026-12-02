import { describe, expect, test } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import {
  createEvent,
  defineCollection,
  generateIdentity,
  makeEntityId,
  reduceEvent,
} from "@taiinet/core";
import {
  IndexedDBAdapter,
  MemoryAdapter,
  SQLiteAdapter,
  type StorageAdapter,
} from "../src/index.ts";

function runContractSuite(name: string, createAdapter: () => StorageAdapter) {
  describe(`P1-U8 StorageAdapter parity: ${name}`, () => {
    test("events CRUD, deduplication, topic Negentropy ordering, materialized entities, and meta", async () => {
      const store = createAdapter();
      await store.init();
      try {
        const alice = generateIdentity();
        const def = defineCollection<{ text: string; tags: string[] }>({
          mode: "lww",
          indexes: ["tags"],
        });

        const e1 = createEvent(alice, {
          collection: "posts",
          kind: "put",
          entityId: makeEntityId(alice.pubkey, "p1"),
          indexes: ["idx:posts:tags:rust", "idx:posts:*"],
          payload: { text: "first", tags: ["rust"] },
          createdAt: 2000,
        });
        const e2 = createEvent(alice, {
          collection: "posts",
          kind: "put",
          entityId: makeEntityId(alice.pubkey, "p2"),
          indexes: ["idx:posts:tags:rust", "idx:posts:tags:p2p", "idx:posts:*"],
          payload: { text: "second", tags: ["rust", "p2p"] },
          createdAt: 1000,
        });
        const e3 = createEvent(alice, {
          collection: "posts",
          kind: "delete",
          entityId: e1.entityId!,
          indexes: ["idx:posts:tags:rust", "idx:posts:*"],
          payload: {},
          createdAt: 3000,
        });

        // Insert & deduplicate
        expect(await store.putEvent(e1)).toBe(true);
        expect(await store.putEvent(e1)).toBe(false);
        const batchInserted = await store.putEventsBatch([e1, e2, e3]);
        expect(batchInserted.map((e) => e.id)).toEqual([e2.id, e3.id]);
        expect(await store.countEvents()).toBe(3);
        expect(await store.hasEvent(e2.id)).toBe(true);
        expect((await store.getEvent(e2.id))?.id).toBe(e2.id);

        const byIds = await store.getEventsByIds([e3.id, e1.id]);
        expect(byIds.map((e) => e.id)).toEqual([e3.id, e1.id]);

        // Topic Negentropy items are strictly ordered by (timestamp ASC, id ASC)
        const rustItems = await store.getTopicNegentropyItems("idx:posts:tags:rust");
        expect(rustItems.map((x) => x.id)).toEqual([e2.id, e1.id, e3.id]);
        const p2pEvents = await store.getTopicEvents("idx:posts:tags:p2p");
        expect(p2pEvents.map((e) => e.id)).toEqual([e2.id]);

        // Persisted materialized entities & queries
        const r1 = reduceEvent(def, null, e1);
        expect(r1.status).toBe("applied");
        if (r1.status === "applied") await store.putEntity(r1.entity);

        const r2 = reduceEvent(def, null, e2);
        expect(r2.status).toBe("applied");
        if (r2.status === "applied") await store.putEntity(r2.entity);

        const activeBeforeDel = await store.queryEntities(
          "posts",
          { tags: { $contains: "rust" } },
          { sort: { createdAt: -1 } },
        );
        expect(activeBeforeDel.map((e) => e.entityId)).toEqual([e1.entityId!, e2.entityId!]);

        // Apply delete tombstone
        const existing1 = await store.getEntity("posts", e1.entityId!);
        const r3 = reduceEvent(def, existing1, e3);
        expect(r3.status).toBe("applied");
        if (r3.status === "applied") await store.putEntity(r3.entity);

        const activeAfterDel = await store.queryEntities("posts", {});
        expect(activeAfterDel.map((e) => e.entityId)).toEqual([e2.entityId!]);

        const allWithDeleted = await store.queryEntities(
          "posts",
          {},
          { includeDeleted: true },
        );
        expect(allWithDeleted.length).toBe(2);

        // Meta KV
        expect(await store.getMeta("identity")).toBeNull();
        await store.setMeta("identity", "taii1:abc");
        expect(await store.getMeta("identity")).toBe("taii1:abc");
        await store.deleteMeta("identity");
        expect(await store.getMeta("identity")).toBeNull();

        // Native content-addressed blob chunks + rolling-window eviction
        const { splitBlobIntoChunks } = await import("@taiinet/core");
        const bytes = new TextEncoder().encode("native taiinet blob chunk parity test");
        const { chunks } = splitBlobIntoChunks(bytes, {
          name: "hello.txt",
          mimeType: "text/plain",
        });
        expect(await store.putBlobChunk(chunks[0]!.hash, chunks[0]!.data)).toBe(true);
        expect(await store.putBlobChunk(chunks[0]!.hash, chunks[0]!.data)).toBe(false);
        expect(await store.hasBlobChunk(chunks[0]!.hash)).toBe(true);
        const fetched = await store.getBlobChunk(chunks[0]!.hash);
        expect(new TextDecoder().decode(fetched!)).toBe(
          "native taiinet blob chunk parity test",
        );

        // Enforce rolling-window maxEvents = 2 -> oldest event (e2, ts=1000) evicted
        await store.setRollingWindowPolicy?.({ maxEvents: 2 });
        expect(await store.countEvents()).toBe(2);
        expect(await store.hasEvent(e2.id)).toBe(false);
        expect(await store.getWindowFloor()).toBe(1000);
        const usage = await store.getStorageUsage();
        expect(usage.events).toBe(2);
        expect(usage.blobChunks).toBe(1);
      } finally {
        await store.close();
      }
    });
  });
}

runContractSuite("MemoryAdapter", () => new MemoryAdapter());
runContractSuite("SQLiteAdapter", () => new SQLiteAdapter(":memory:"));
runContractSuite(
  "IndexedDBAdapter",
  () =>
    new IndexedDBAdapter({
      dbName: `taiinet-test-${Math.random().toString(36).slice(2)}`,
      indexedDB: new IDBFactory(),
    }),
);

import { describe, expect, test } from "bun:test";
import {
  createEvent,
  defineCollection,
  defineSchema,
  generateIdentity,
  makeEntityId,
} from "@taiinet/core";
import { MemoryAdapter } from "@taiinet/storage";
import { createTaiiNet } from "../../taiinet/src/index.ts";
import { TaiiServer } from "../src/index.ts";

function wait(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 4000,
) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return;
    await wait(25);
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}

const microSchema = defineSchema({
  posts: defineCollection<{ author: string; tags: string[]; text: string }>({
    mode: "lww",
    ownership: "author",
    indexes: ["author", "tags"],
    globalIndex: true,
    validate: { text: { $type: "string", $len: { $gte: 1, $lte: 280 } } },
  }),
});

describe("packages/server integration tests", () => {
  test("P1-I3: query-scoped slice pinning — S1 pins #rust, S2 pins @alice", async () => {
    const alice = generateIdentity();
    const bob = generateIdentity();

    const s1 = new TaiiServer({
      port: 0,
      dbPath: ":memory:",
      pins: ['{"collection":"posts","tags":"rust"}'],
    });
    const s2 = new TaiiServer({
      port: 0,
      dbPath: ":memory:",
      pins: [`{"collection":"posts","author":"${alice.pubkey}"}`],
    });

    await s1.start();
    await s2.start();

    try {
      const clientA = await createTaiiNet({
        schema: microSchema,
        identity: alice,
        storage: new MemoryAdapter(),
        relays: [s1.wsUrl, s2.wsUrl],
        disableWebRTC: true,
      });
      const clientB = await createTaiiNet({
        schema: microSchema,
        identity: bob,
        storage: new MemoryAdapter(),
        relays: [s1.wsUrl, s2.wsUrl],
        disableWebRTC: true,
      });

      await waitFor(
        () => clientA.getStats().wsRelays === 2 && clientB.getStats().wsRelays === 2,
      );

      // Bob posts #rust (should be pinned by S1, NOT S2)
      const rustPost = await clientB.collection("posts").put({
        author: bob.pubkey,
        tags: ["rust"],
        text: "Rust is great",
      });
      // Bob posts #cooking (should be pinned by NEITHER S1 nor S2)
      const cookingPost = await clientB.collection("posts").put({
        author: bob.pubkey,
        tags: ["cooking"],
        text: "Making pasta",
      });
      // Alice posts #cats (should be pinned by S2, NOT S1)
      const alicePost = await clientA.collection("posts").put({
        author: alice.pubkey,
        tags: ["cats"],
        text: "Hello from Alice",
      });

      await waitFor(
        async () =>
          (await s1.getStorage().hasEvent(rustPost.event.id)) &&
          (await s2.getStorage().hasEvent(alicePost.event.id)),
      );
      await wait(100);

      // Verify strict slice isolation on S1 and S2
      expect(await s1.getStorage().hasEvent(rustPost.event.id)).toBe(true);
      expect(await s1.getStorage().hasEvent(cookingPost.event.id)).toBe(false);
      expect(await s1.getStorage().hasEvent(alicePost.event.id)).toBe(false);

      expect(await s2.getStorage().hasEvent(alicePost.event.id)).toBe(true);
      expect(await s2.getStorage().hasEvent(rustPost.event.id)).toBe(false);
      expect(await s2.getStorage().hasEvent(cookingPost.event.id)).toBe(false);

      // A fresh client connecting ONLY to S1 syncs #rust but gets 0 #cooking events
      const reader = await createTaiiNet({
        schema: microSchema,
        storage: new MemoryAdapter(),
        relays: [s1.wsUrl],
        disableWebRTC: true,
      });
      let rustDocs: any[] = [];
      const unsub = reader
        .collection("posts")
        .watch({ tags: "rust" }, (docs) => {
          rustDocs = docs;
        });

      await waitFor(() => rustDocs.length === 1);
      expect(rustDocs[0].text).toBe("Rust is great");
      unsub();

      await reader.close();
      await clientA.close();
      await clientB.close();
    } finally {
      await s1.stop();
      await s2.stop();
    }
  });

  test("P1-I4: server-to-server peering — S2 reconnects to S1 and reconciles missed posts via Negentropy", async () => {
    const s1 = new TaiiServer({
      port: 0,
      dbPath: ":memory:",
      pins: ["idx:posts:*"],
    });
    await s1.start();

    const s2Storage = new MemoryAdapter();
    let s2 = new TaiiServer({
      port: 0,
      storage: s2Storage,
      pins: ["idx:posts:*"],
      peers: [s1.wsUrl],
      peerReconnectMs: 150,
    });
    await s2.start();

    try {
      const alice = generateIdentity();
      const client = await createTaiiNet({
        schema: microSchema,
        identity: alice,
        storage: new MemoryAdapter(),
        relays: [s1.wsUrl],
        disableWebRTC: true,
      });
      await waitFor(() => client.getStats().wsRelays === 1);

      // Write post 1 while both S1 and S2 are up
      const p1 = await client.collection("posts").put({
        author: alice.pubkey,
        tags: ["sync"],
        text: "before disconnect",
      });
      await waitFor(async () => await s2Storage.hasEvent(p1.event.id));

      // Disconnect S2
      await s2.stop();

      // Write posts 2 & 3 to S1 while S2 is offline
      const p2 = await client.collection("posts").put({
        author: alice.pubkey,
        tags: ["sync"],
        text: "during disconnect 1",
      });
      const p3 = await client.collection("posts").put({
        author: alice.pubkey,
        tags: ["sync"],
        text: "during disconnect 2",
      });
      await waitFor(
        async () =>
          (await s1.getStorage().hasEvent(p2.event.id)) &&
          (await s1.getStorage().hasEvent(p3.event.id)),
      );
      expect(await s2Storage.hasEvent(p2.event.id)).toBe(false);

      // Restart S2 peering with S1 -> should reconcile via Negentropy automatically!
      s2 = new TaiiServer({
        port: 0,
        storage: s2Storage,
        pins: ["idx:posts:*"],
        peers: [s1.wsUrl],
        peerReconnectMs: 150,
      });
      await s2.start();

      await waitFor(
        async () =>
          (await s2Storage.hasEvent(p2.event.id)) &&
          (await s2Storage.hasEvent(p3.event.id)),
      );
      expect(await s2Storage.countEvents()).toBe(3);

      await client.close();
    } finally {
      await s2.stop();
      await s1.stop();
    }
  });

  test("Omission validation & health endpoint check on TaiiServer", async () => {
    const server = new TaiiServer({ port: 0, dbPath: ":memory:", pins: ["*"] });
    const info = await server.start();
    try {
      const res = await fetch(`${info.httpUrl}/health`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as any;
      expect(body.status).toBe("ok");
      expect(body.pinAll).toBe(true);

      // Client omits >280 char post even if signed validly
      const client = await createTaiiNet({
        schema: microSchema,
        storage: new MemoryAdapter(),
        relays: [server.wsUrl],
        disableWebRTC: true,
      });
      const mallory = generateIdentity();
      const oversizedPost = createEvent(mallory, {
        collection: "posts",
        kind: "put",
        entityId: makeEntityId(mallory.pubkey, "long-1"),
        indexes: ["idx:posts:*"],
        payload: { author: mallory.pubkey, tags: [], text: "x".repeat(281) },
      });
      expect(await client.ingestUntrustedEvent(oversizedPost)).toBe(false);
      expect((await client.collection("posts").query({}, { localOnly: true })).length).toBe(0);
      await client.close();
    } finally {
      await server.stop();
    }
  });

  test("P2-I2: Ephemeral stream delivers live presence/typing/media signals with 0 bytes persisted in storage", async () => {
    const server = new TaiiServer({ port: 0, dbPath: ":memory:", pins: ["*"] });
    await server.start();

    const c1 = await createTaiiNet({
      schema: microSchema,
      storage: new MemoryAdapter(),
      relays: [server.wsUrl],
      disableWebRTC: true,
    });
    const c2 = await createTaiiNet({
      schema: microSchema,
      storage: new MemoryAdapter(),
      relays: [server.wsUrl],
      disableWebRTC: true,
    });

    try {
      await waitFor(() => c1.getStats().wsRelays === 1 && c2.getStats().wsRelays === 1);
      c1.getMesh().subscribe(["eph:stage:demo"]);
      c2.getMesh().subscribe(["eph:stage:demo"]);
      await new Promise((r) => setTimeout(r, 80));

      const received: unknown[] = [];
      c2.onEphemeral("eph:stage:demo", (m) => received.push(m.payload));

      for (let i = 0; i < 20; i++) {
        c1.publishEphemeral("eph:stage:demo", { typing: true, seq: i });
      }
      // Also test targeted ephemeral delivery (e.g. WebRTC stage media SDP signal)
      c1.publishEphemeral("eph:stage:demo", { directOffer: "v=0" }, c2.getPeerId());

      await waitFor(() => received.length >= 21);

      // Zero bytes persisted to server SQLite or client storage!
      expect(await server.getStorage().countEvents()).toBe(0);
      expect(await c1.getStorage().countEvents()).toBe(0);
      expect(await c2.getStorage().countEvents()).toBe(0);
    } finally {
      await c1.close();
      await c2.close();
      await server.stop();
    }
  });
});

import { describe, expect, test } from "bun:test";
import {
  createEvent,
  defineCollection,
  defineSchema,
  FrameType,
  generateIdentity,
  makeEntityId,
  splitBlobIntoChunks,
} from "@taiinet/core";
import { HttpRelayLink } from "../../mesh/src/index.ts";
import { MemoryAdapter } from "@taiinet/storage";
import { createTaiiNet } from "../../taiinet/src/index.ts";
import {
  MemoryBlobBackend,
  MemoryVercelStore,
  ResilientBlobBackend,
  ResilientVercelStore,
  type BlobBackend,
  type VercelBackendStore,
  VercelTaiiNetRouter,
} from "../src/index.ts";

describe("packages/vercel rolling-window adapter & HTTP transport", () => {
  test("Rolling window evicts oldest events, advances windowFloor, and avoids re-upload storms on Negentropy sync", async () => {
    const router = new VercelTaiiNetRouter({
      store: new MemoryVercelStore(5), // tiny rolling window of 5 events
    });

    const alice = generateIdentity();
    const events = [];
    for (let i = 1; i <= 10; i++) {
      events.push(
        createEvent(alice, {
          collection: "posts",
          kind: "put",
          entityId: makeEntityId(alice.pubkey, `p-${i}`),
          indexes: ["idx:posts:*"],
          payload: { text: `Post #${i}` },
          createdAt: 1000 * i,
        }),
      );
    }

    const putRes = await router.handle(
      new Request("http://localhost/api/taiinet/events", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ events }),
      }),
      ["events"],
    );
    expect(putRes.status).toBe(200);
    const putBody = (await putRes.json()) as { inserted: number; windowFloor: number };
    expect(putBody.inserted).toBe(10);
    // Oldest 5 (ts 1000..5000) evicted -> windowFloor is 5000
    expect(putBody.windowFloor).toBe(5000);

    const healthRes = await router.handle(
      new Request("http://localhost/api/taiinet/health"),
      ["health"],
    );
    const health = (await healthRes.json()) as any;
    expect(health.storedEvents).toBe(5);
    expect(health.windowFloor).toBe(5000);
    expect(health.backend).toBe("memory");

    // Trying to re-insert an evicted event (ts 2000 < windowFloor 5000) is ignored!
    const retryRes = await router.handle(
      new Request("http://localhost/api/taiinet/events", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ events: [events[1]] }),
      }),
      ["events"],
    );
    const retryBody = (await retryRes.json()) as { inserted: number };
    expect(retryBody.inserted).toBe(0);
  });

  test("Content-addressed blob upload & SHA-256 verified retrieval via Vercel router", async () => {
    const router = new VercelTaiiNetRouter();
    const fileBytes = new TextEncoder().encode("Hello TaiiNet native binary blob!");
    const { manifest, chunks } = splitBlobIntoChunks(fileBytes, {
      name: "hello.txt",
      mimeType: "text/plain",
    });

    for (const chunk of chunks) {
      const putRes = await router.handle(
        new Request(`http://localhost/api/taiinet/blobs/${chunk.hash}`, {
          method: "PUT",
          body: chunk.data.buffer.slice(
            chunk.data.byteOffset,
            chunk.data.byteOffset + chunk.data.byteLength,
          ) as ArrayBuffer,
        }),
        ["blobs", chunk.hash],
      );
      expect(putRes.status).toBe(200);
    }

    // Tampered chunk rejected with 400
    const badPut = await router.handle(
      new Request(`http://localhost/api/taiinet/blobs/${chunks[0]!.hash}`, {
        method: "PUT",
        body: new TextEncoder().encode("tampered!"),
      }),
      ["blobs", chunks[0]!.hash],
    );
    expect(badPut.status).toBe(400);

    // Fetch verified chunk back
    const getRes = await router.handle(
      new Request(`http://localhost/api/taiinet/blobs/${chunks[0]!.hash}`),
      ["blobs", chunks[0]!.hash],
    );
    expect(getRes.status).toBe(200);
    const gotBytes = new Uint8Array(await getRes.arrayBuffer());
    expect(new TextDecoder().decode(gotBytes)).toBe("Hello TaiiNet native binary blob!");
    expect(manifest.size).toBe(fileBytes.byteLength);
  });

  test("End-to-end HttpRelayLink connects TaiiNetClient to live Vercel HTTP router for sync & blobs", async () => {
    const router = new VercelTaiiNetRouter();
    const srv = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        const segs = url.pathname
          .replace(/^\/api\/taiinet\/?/, "")
          .split("/")
          .filter(Boolean);
        return router.handle(req, segs);
      },
    });

    const schema = defineSchema({
      posts: defineCollection<{ author: string; text: string }>({
        mode: "lww",
        indexes: ["author"],
        globalIndex: true,
      }),
    });

    const baseUrl = `http://127.0.0.1:${srv.port}/api/taiinet`;
    const c1 = await createTaiiNet({
      schema,
      storage: new MemoryAdapter(),
      relays: [baseUrl],
      disableWebRTC: true,
    });
    const c2 = await createTaiiNet({
      schema,
      storage: new MemoryAdapter(),
      relays: [baseUrl],
      disableWebRTC: true,
    });

    try {
      const payload = new TextEncoder().encode("Binary attachment over Vercel HTTP!");
      const manifest = await c1.putBlob(payload, {
        name: "doc.txt",
        mimeType: "text/plain",
      });
      await c1.collection("posts").put({
        author: c1.getIdentity().pubkey,
        text: "Synced through Vercel HTTP adapter!",
      });

      // Wait briefly for POST to land
      await new Promise((r) => setTimeout(r, 120));

      let synced: any[] = [];
      const unsub = c2.collection("posts").watch({}, (docs) => {
        synced = docs;
      });

      const deadline = Date.now() + 3000;
      while (synced.length === 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 40));
      }
      expect(synced.length).toBe(1);
      expect(synced[0].text).toBe("Synced through Vercel HTTP adapter!");

      // Client 2 fetches the content-addressed blob from Vercel HTTP router!
      const fetched = await c2.getBlob(manifest);
      expect(fetched).not.toBeNull();
      expect(new TextDecoder().decode(fetched!)).toBe(
        "Binary attachment over Vercel HTTP!",
      );

      unsub();
    } finally {
      await c1.close();
      await c2.close();
      srv.stop(true);
    }
  });

  test("ResilientVercelStore circuit breaker degrades gracefully on Upstash 429 quota exhaustion and self-heals after cooldown", async () => {
    let clock = 10_000;
    let primaryHealthy = false;
    let primaryCalls = 0;
    const innerPrimary = new MemoryVercelStore(100);

    const flakyUpstash: VercelBackendStore = {
      backend: "upstash",
      maxEvents: 100,
      putEvents: async (events) => {
        primaryCalls++;
        if (!primaryHealthy) throw new Error("Upstash HTTP 429: ERR max daily request limit exceeded");
        return innerPrimary.putEvents(events);
      },
      getEventsByIds: async (ids) => {
        primaryCalls++;
        if (!primaryHealthy) throw new Error("Upstash HTTP 429: quota exceeded");
        return innerPrimary.getEventsByIds(ids);
      },
      getTopicNegentropyItems: async (topic, sinceTs) => {
        primaryCalls++;
        if (!primaryHealthy) throw new Error("Upstash HTTP 429: quota exceeded");
        return innerPrimary.getTopicNegentropyItems(topic, sinceTs);
      },
      getRecentTopicEvents: async (topics, sinceTs, limit) => {
        primaryCalls++;
        if (!primaryHealthy) throw new Error("Upstash HTTP 429: quota exceeded");
        return innerPrimary.getRecentTopicEvents(topics, sinceTs, limit);
      },
      getWindowFloor: async () => {
        primaryCalls++;
        if (!primaryHealthy) throw new Error("Upstash HTTP 429: quota exceeded");
        return innerPrimary.getWindowFloor();
      },
      countEvents: async () => {
        primaryCalls++;
        if (!primaryHealthy) throw new Error("Upstash HTTP 429: quota exceeded");
        return innerPrimary.countEvents();
      },
      subscribePeer: async (peerId, topics) => {
        primaryCalls++;
        if (!primaryHealthy) throw new Error("Upstash HTTP 429: quota exceeded");
        return innerPrimary.subscribePeer(peerId, topics);
      },
      unsubscribePeer: async (peerId, topics) => {
        primaryCalls++;
        if (!primaryHealthy) throw new Error("Upstash HTTP 429: quota exceeded");
        return innerPrimary.unsubscribePeer(peerId, topics);
      },
      getPeerLists: async (peerId, topics) => {
        primaryCalls++;
        if (!primaryHealthy) throw new Error("Upstash HTTP 429: quota exceeded");
        return innerPrimary.getPeerLists(peerId, topics);
      },
      pushSignal: async (signal) => {
        primaryCalls++;
        if (!primaryHealthy) throw new Error("Upstash HTTP 429: quota exceeded");
        return innerPrimary.pushSignal(signal);
      },
      drainSignals: async (peerId) => {
        primaryCalls++;
        if (!primaryHealthy) throw new Error("Upstash HTTP 429: quota exceeded");
        return innerPrimary.drainSignals(peerId);
      },
    };

    const resilient = new ResilientVercelStore(
      flakyUpstash,
      new MemoryVercelStore(100),
      {
        cooldownMs: 1_000,
        quotaCooldownMs: 5_000,
        now: () => clock,
      },
    );
    const router = new VercelTaiiNetRouter({ store: resilient });

    const alice = generateIdentity();
    const ev = createEvent(alice, {
      collection: "posts",
      kind: "put",
      entityId: makeEntityId(alice.pubkey, "quota-test"),
      indexes: ["idx:posts:*"],
      payload: { text: "Survives Upstash 429!" },
    });

    // First write hits 429 -> trips circuit breaker, STILL returns 200 OK via memory fallback!
    const putRes = await router.handle(
      new Request("http://localhost/api/taiinet/events", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ events: [ev] }),
      }),
      ["events"],
    );
    expect(putRes.status).toBe(200);
    expect(primaryCalls).toBe(1);
    expect(resilient.isDegraded()).toBe(true);

    // Subsequent calls during 5s quota cooldown bypass primary completely (0 extra calls!)
    const healthRes = await router.handle(
      new Request("http://localhost/api/taiinet/health"),
      ["health"],
    );
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as any;
    expect(health.backend).toBe("memory");
    expect(health.degraded).toBe(true);
    expect(health.storedEvents).toBe(1);
    expect(primaryCalls).toBe(1);

    // Fetch event back from memory fallback seamlessly
    const fetchRes = await router.handle(
      new Request("http://localhost/api/taiinet/fetch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ids: [ev.id] }),
      }),
      ["fetch"],
    );
    const fetched = (await fetchRes.json()) as { events: any[] };
    expect(fetched.events.length).toBe(1);
    expect(primaryCalls).toBe(1);

    // Advance past quota cooldown and bring primary back online -> auto self-heals!
    clock += 6_000;
    primaryHealthy = true;
    const recoveredStats = await router.getStats(true);
    expect(recoveredStats.backend).toBe("upstash");
    expect(recoveredStats.degraded).toBe(false);
    expect(primaryCalls).toBeGreaterThan(1);
  });

  test("ResilientBlobBackend falls back to MemoryBlobBackend when Vercel Blob hits quota/403", async () => {
    const failingBlob: BlobBackend = {
      kind: "vercel-blob",
      maxBlobBytes: 1024 * 1024,
      putChunk: async () => {
        throw new Error("403 storage limit exceeded");
      },
      getChunk: async () => {
        throw new Error("403 storage limit exceeded");
      },
      getBlobBytes: async () => {
        throw new Error("403 storage limit exceeded");
      },
    };

    const resilientBlob = new ResilientBlobBackend(
      failingBlob,
      new MemoryBlobBackend(1024 * 1024),
    );
    const router = new VercelTaiiNetRouter({ blobStore: resilientBlob });

    const data = new TextEncoder().encode("Fallback blob payload!");
    const { chunks } = splitBlobIntoChunks(data, {
      name: "fallback.txt",
      mimeType: "text/plain",
    });
    const chunk = chunks[0]!;

    const putRes = await router.handle(
      new Request(`http://localhost/api/taiinet/blobs/${chunk.hash}`, {
        method: "PUT",
        body: chunk.data.buffer.slice(
          chunk.data.byteOffset,
          chunk.data.byteOffset + chunk.data.byteLength,
        ) as ArrayBuffer,
      }),
      ["blobs", chunk.hash],
    );
    expect(putRes.status).toBe(200);
    expect(resilientBlob.isDegraded()).toBe(true);

    const getRes = await router.handle(
      new Request(`http://localhost/api/taiinet/blobs/${chunk.hash}`),
      ["blobs", chunk.hash],
    );
    expect(getRes.status).toBe(200);
    expect(new TextDecoder().decode(new Uint8Array(await getRes.arrayBuffer()))).toBe(
      "Fallback blob payload!",
    );
  });

  test("HttpRelayLink micro-batches subscriptions, hibernates polling at 0 calls/min over WebRTC, and wakes on disconnect", async () => {
    const counts = { hello: 0, subscribe: 0, poll: 0, events: 0 };
    const router = new VercelTaiiNetRouter();
    const srv = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        const segs = url.pathname
          .replace(/^\/api\/taiinet\/?/, "")
          .split("/")
          .filter(Boolean);
        const route = segs[0] ?? "";
        if (route in counts) {
          counts[route as keyof typeof counts]++;
        }
        return router.handle(req, segs);
      },
    });

    let webrtcPeers = 0;
    const link = new HttpRelayLink(`http://127.0.0.1:${srv.port}/api/taiinet`, {
      localPeerId: "peer-hibernation-test",
      getWebRTCPeerCount: () => webrtcPeers,
      hasPendingWebRTC: () => false,
    });

    try {
      // Send Hello + 5 rapid separate Subscribe frames (like React mounting 5 collections)
      link.send({
        type: FrameType.Hello,
        peerId: "peer-hibernation-test",
        pubkey: "a".repeat(64),
        role: "client",
        version: 1,
      });
      for (const topic of ["idx:posts:*", "idx:profiles:*", "idx:spaces:*", "idx:channels:*", "idx:roles:*"]) {
        link.send({ type: FrameType.Subscribe, topics: [topic] });
      }

      // Wait for Hello + 40ms subscribe batch flush + initial poll
      await new Promise((r) => setTimeout(r, 420));
      expect(counts.hello).toBe(1);
      // All 5 topics coalesced into a single POST /subscribe!
      expect(counts.subscribe).toBe(1);
      expect(counts.poll).toBeGreaterThanOrEqual(1);

      // Now simulate WebRTC peer connecting!
      webrtcPeers = 1;
      // Wait for any in-flight poll timer to notice webrtcPeers >= 1 and hibernate
      await new Promise((r) => setTimeout(r, 1400));
      expect(link.isHibernating()).toBe(true);
      const pollsAfterHibernate = counts.poll;

      // Stay connected over WebRTC for 1.6s -> ZERO additional /poll calls!
      await new Promise((r) => setTimeout(r, 1600));
      expect(counts.poll).toBe(pollsAfterHibernate);

      // Now simulate losing all WebRTC peers -> wake() resumes HTTP polling!
      webrtcPeers = 0;
      link.wake(50);
      await new Promise((r) => setTimeout(r, 250));
      expect(link.isHibernating()).toBe(false);
      expect(counts.poll).toBeGreaterThan(pollsAfterHibernate);
    } finally {
      link.close();
      srv.stop(true);
    }
  });

  test("Tier1-S4: Self-certifying p-<24hex> peerId rejects unauthenticated/spoofed /signal and /poll with 401", async () => {
    const router = new VercelTaiiNetRouter();
    const victimId = generateIdentity();
    const victimPeerId = `p-${victimId.pubkey.slice(0, 24)}`;

    // Attacker tries to drain victim's signal inbox without Ed25519 proof -> 401!
    const spoofPoll = await router.handle(
      new Request(`http://localhost/api/taiinet/poll?peerId=${victimPeerId}&since=0`),
      ["poll"],
    );
    expect(spoofPoll.status).toBe(401);

    // Attacker tries to spoof a WebRTC signal from victimPeerId -> 401!
    const spoofSignal = await router.handle(
      new Request("http://localhost/api/taiinet/signal", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          from: victimPeerId,
          to: "p-000000000000000000000000",
          topic: "idx:posts:*",
          signal: { kind: "offer", sdp: { type: "offer", sdp: "v=0" } },
        }),
      }),
      ["signal"],
    );
    expect(spoofSignal.status).toBe(401);
  });
});

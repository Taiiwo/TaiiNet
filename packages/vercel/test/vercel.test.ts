import { describe, expect, test } from "bun:test";
import {
  createEvent,
  defineCollection,
  defineSchema,
  generateIdentity,
  makeEntityId,
  splitBlobIntoChunks,
} from "@taiinet/core";
import { MemoryAdapter } from "@taiinet/storage";
import { createTaiiNet } from "../../taiinet/src/index.ts";
import { MemoryVercelStore, VercelTaiiNetRouter } from "../src/index.ts";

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
});

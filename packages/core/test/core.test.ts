import { describe, expect, test } from "bun:test";
import {
  canonicalJson,
  createEvent,
  decodeFrame,
  defineCollection,
  defineSchema,
  deriveSetEntityId,
  encodeFrame,
  exportIdentity,
  extractIndexes,
  FrameType,
  generateIdentity,
  importIdentity,
  makeEntityId,
  matchesQuery,
  Negentropy,
  type NegentropyItem,
  parsePinSpec,
  planQueryTopics,
  reduceEvent,
  sha256Hex,
  UnindexedQueryError,
  validateQueryStructure,
  verifyEvent,
} from "../src/index.ts";

describe("packages/core", () => {
  test("P1-U1: sign valid event, verify id & Ed25519 signature; reject 1-byte mutations", () => {
    const id = generateIdentity();
    const exported = exportIdentity(id);
    const reimported = importIdentity(exported);
    expect(reimported.pubkey).toBe(id.pubkey);

    const entityId = makeEntityId(id.pubkey, "post-1");
    const event = createEvent(id, {
      collection: "posts",
      kind: "put",
      entityId,
      indexes: ["idx:posts:tags:rust", "idx:posts:author:" + id.pubkey],
      payload: { text: "hello taiinet", tags: ["rust"] },
      createdAt: 1700000000000,
    });

    expect(verifyEvent(event).ok).toBe(true);

    // Mutate 1 byte of payload
    const badPayload = {
      ...event,
      payload: { text: "hello taiineu", tags: ["rust"] },
    };
    const r1 = verifyEvent(badPayload);
    expect(r1.ok).toBe(false);

    // Mutate createdAt by 1 ms
    const badTime = { ...event, createdAt: event.createdAt + 1 };
    expect(verifyEvent(badTime).ok).toBe(false);

    // Mutate signature by 1 hex char
    const flippedChar = event.sig[0] === "a" ? "b" : "a";
    const badSig = { ...event, sig: flippedChar + event.sig.slice(1) };
    expect(verifyEvent(badSig).ok).toBe(false);

    // Oversized event rejected
    const huge = createEvent(id, {
      collection: "posts",
      kind: "put",
      entityId,
      indexes: [],
      payload: { text: "x".repeat(70_000) },
    });
    expect(verifyEvent(huge).ok).toBe(false);

    // Canonical JSON key ordering stability
    expect(canonicalJson({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
  });

  test("P1-U2: query validator operators, edge cases, and ReDoS/invalid operator rejection", () => {
    const post = {
      text: "Hello decentralized world!",
      age: 10,
      tags: ["rust", "p2p"],
      meta: { score: 42 },
      empty: null,
    };

    expect(matchesQuery(post, { age: { $eq: 10, $gt: 5, $lte: 10, $ne: 9 } })).toBe(true);
    expect(matchesQuery(post, { age: { $lt: 10 } })).toBe(false);
    expect(matchesQuery(post, { age: { $in: [5, 10, 15], $nin: [1, 2] } })).toBe(true);
    expect(matchesQuery(post, { tags: { $contains: "rust" } })).toBe(true);
    expect(matchesQuery(post, { tags: "p2p" })).toBe(true);
    expect(matchesQuery(post, { text: { $contains: "decentralized", $len: { $lte: 280, $gte: 5 } } })).toBe(true);
    expect(matchesQuery(post, { text: { $len: { $lte: 10 } } })).toBe(false);
    expect(matchesQuery(post, { "meta.score": { $gte: 42 }, missing: { $exists: false } })).toBe(true);
    expect(matchesQuery(post, { empty: { $type: "null" }, tags: { $type: "array" } })).toBe(true);
    expect(matchesQuery(post, { text: { $regex: "^Hello\\s+dec" } })).toBe(true);
    expect(
      matchesQuery(post, {
        $and: [{ age: { $gt: 5 } }, { $or: [{ tags: "go" }, { tags: "rust" }] }],
        $not: { age: 99 },
      }),
    ).toBe(true);

    // Unsafe ReDoS regex rejected cleanly
    expect(validateQueryStructure({ text: { $regex: "(a+)+$" } }).ok).toBe(false);
    expect(matchesQuery(post, { text: { $regex: "(a+)+$" } })).toBe(false);

    // Unknown operator rejected cleanly
    expect(validateQueryStructure({ text: { $where: "1==1" } }).ok).toBe(false);
    expect(matchesQuery(post, { text: { $where: "1==1" } })).toBe(false);

    // Prototype pollution path rejected
    expect(validateQueryStructure({ "__proto__.polluted": true }).ok).toBe(false);
  });

  test("P1-U3: publisher index extraction & query topic planning", () => {
    const schema = defineSchema({
      posts: defineCollection<{
        author: string;
        tags: string[];
        replyTo?: string;
        text: string;
      }>({
        mode: "lww",
        indexes: ["author", "tags", "replyTo"],
        globalIndex: false,
        validate: { text: { $type: "string", $len: { $lte: 280 } } },
      }),
    });

    const indexes = extractIndexes("posts", schema.collections.posts, {
      author: "bob",
      tags: ["rust", "p2p", "web"],
      replyTo: "post-0",
      text: "hello",
    });

    expect(indexes).toEqual([
      "idx:posts:author:bob",
      "idx:posts:replyTo:post-0",
      "idx:posts:tags:p2p",
      "idx:posts:tags:rust",
      "idx:posts:tags:web",
    ]);
    expect(indexes.length).toBe(5);

    // Narrowest index planning
    const plan1 = planQueryTopics("posts", schema.collections.posts, {
      author: "bob",
      tags: { $in: ["rust", "p2p"] },
    });
    expect(plan1.topics).toEqual(["idx:posts:author:bob"]);

    // Unindexed network query throws unless localOnly
    expect(() =>
      planQueryTopics("posts", schema.collections.posts, { text: { $contains: "hi" } }),
    ).toThrow(UnindexedQueryError);

    const localPlan = planQueryTopics(
      "posts",
      schema.collections.posts,
      { text: { $contains: "hi" } },
      { localOnly: true },
    );
    expect(localPlan).toEqual({ topics: [], localOnly: true });

    // Pin spec parser (including Windows cmd.exe literal single-quote wrapping and `all` alias)
    expect(parsePinSpec('{"collection":"posts","tags":"rust"}').topics).toEqual([
      "idx:posts:tags:rust",
    ]);
    expect(parsePinSpec('\'{"collection":"posts","tags":"rust"}\'').topics).toEqual([
      "idx:posts:tags:rust",
    ]);
    expect(parsePinSpec("*").mode).toBe("all");
    expect(parsePinSpec("'*'").mode).toBe("all");
    expect(parsePinSpec('"*"').mode).toBe("all");
    expect(parsePinSpec("all").mode).toBe("all");
  });

  test("P1-U4: out-of-order materialized view reduction (delete before put; older patch after newer patch)", () => {
    const alice = generateIdentity();
    const def = defineCollection<{ text: string; tags: string[] }>({
      mode: "lww",
      indexes: ["author", "tags"],
      validate: { text: { $type: "string", $len: { $lte: 280 } } },
    });

    // Scenario A: delete arrives BEFORE original put
    const entityId1 = makeEntityId(alice.pubkey, "post-del");
    const putEv = createEvent(alice, {
      collection: "posts",
      kind: "put",
      entityId: entityId1,
      indexes: ["idx:posts:tags:rust"],
      payload: { text: "original", tags: ["rust"] },
      createdAt: 1000,
    });
    const delEv = createEvent(alice, {
      collection: "posts",
      kind: "delete",
      entityId: entityId1,
      indexes: ["idx:posts:tags:rust"],
      payload: {},
      createdAt: 2000,
    });

    const afterDel = reduceEvent(def, null, delEv);
    expect(afterDel.status).toBe("applied");
    if (afterDel.status !== "applied") throw new Error("expected applied");
    expect(afterDel.entity.deleted).toBe(true);

    const afterLatePut = reduceEvent(def, afterDel.entity, putEv);
    expect(afterLatePut.status).toBe("ignored");

    // Scenario B: newer patch arrives BEFORE older patch (and even before put)
    const entityId2 = makeEntityId(alice.pubkey, "post-edit");
    const basePut = createEvent(alice, {
      collection: "posts",
      kind: "put",
      entityId: entityId2,
      indexes: ["idx:posts:tags:a"],
      payload: { text: "v1", tags: ["a"] },
      createdAt: 1000,
    });
    const olderPatch = createEvent(alice, {
      collection: "posts",
      kind: "patch",
      entityId: entityId2,
      indexes: ["idx:posts:tags:a"],
      payload: { text: "v2-old" },
      createdAt: 2000,
    });
    const newerPatch = createEvent(alice, {
      collection: "posts",
      kind: "patch",
      entityId: entityId2,
      indexes: ["idx:posts:tags:a"],
      payload: { text: "v3-new" },
      createdAt: 3000,
    });

    const s1 = reduceEvent(def, null, basePut);
    expect(s1.status).toBe("applied");
    const s2 = reduceEvent(def, s1.status === "applied" ? s1.entity : null, newerPatch);
    expect(s2.status).toBe("applied");
    const s3 = reduceEvent(def, s2.status === "applied" ? s2.entity : null, olderPatch);
    expect(s3.status).toBe("ignored");
    expect(s2.status === "applied" ? s2.entity.data.text : null).toBe("v3-new");
  });

  test("P1-U5: unauthorized mutation rejected (User B cannot delete or patch User A's entity)", () => {
    const alice = generateIdentity();
    const mallory = generateIdentity();
    const def = defineCollection<{ text: string }>({
      mode: "lww",
      ownership: "author",
      validate: { text: { $type: "string", $len: { $lte: 280 } } },
    });

    const entityId = makeEntityId(alice.pubkey, "post-1");
    const alicePut = createEvent(alice, {
      collection: "posts",
      kind: "put",
      entityId,
      indexes: [],
      payload: { text: "Alice's post" },
      createdAt: 1000,
    });
    const r1 = reduceEvent(def, null, alicePut);
    expect(r1.status).toBe("applied");
    const state = r1.status === "applied" ? r1.entity : null;

    const malloryDelete = createEvent(mallory, {
      collection: "posts",
      kind: "delete",
      entityId,
      indexes: [],
      payload: {},
      createdAt: 2000,
    });
    const malloryPatch = createEvent(mallory, {
      collection: "posts",
      kind: "patch",
      entityId,
      indexes: [],
      payload: { text: "hacked" },
      createdAt: 2000,
    });

    expect(reduceEvent(def, state, malloryDelete).status).toBe("ignored");
    expect(reduceEvent(def, state, malloryPatch).status).toBe("ignored");
    // Even if Mallory's delete arrived BEFORE Alice's put!
    expect(reduceEvent(def, null, malloryDelete).status).toBe("ignored");
  });

  test("P1-U6: idempotent reactions in set mode (delivered 5 times -> count is 1)", () => {
    const bob = generateIdentity();
    const def = defineCollection<{ targetId: string; kind: string }>({
      mode: "set",
      uniqueBy: ["targetId", "pubkey", "kind"],
      indexes: ["targetId"],
    });

    const payload = { targetId: "post-123", kind: "like" };
    const entityId = deriveSetEntityId(bob.pubkey, def.uniqueBy!, payload);
    const materialized = new Map<string, any>();

    for (let i = 0; i < 5; i++) {
      const ev = createEvent(bob, {
        collection: "reactions",
        kind: "put",
        entityId,
        indexes: ["idx:reactions:targetId:post-123"],
        payload,
        createdAt: 1000 + i,
      });
      const res = reduceEvent(def, materialized.get(entityId) ?? null, ev);
      if (res.status === "applied") {
        materialized.set(entityId, res.entity);
      }
    }

    const activeLikes = Array.from(materialized.values()).filter((e) => !e.deleted);
    expect(activeLikes.length).toBe(1);
  });

  test("P1-U7: Negentropy reconciliation over 10,000 events with 0, 1, 50, and 5,000 disjoint diffs", () => {
    const N = 10_000;
    const allItems: NegentropyItem[] = new Array(N);
    for (let i = 0; i < N; i++) {
      allItems[i] = {
        timestamp: 1_700_000_000_000 + Math.floor(i / 3) * 100,
        id: sha256Hex(`event-${i}`),
      };
    }

    function runSync(itemsA: NegentropyItem[], itemsB: NegentropyItem[]) {
      const negA = new Negentropy(itemsA);
      const negB = new Negentropy(itemsB);
      const aNeeds = new Set<string>();
      const bNeeds = new Set<string>();

      let msg: Uint8Array | null = negA.initiate();
      let totalBytes = 0;
      let rounds = 0;
      let turn: "B" | "A" = "B";

      while (msg !== null) {
        totalBytes += msg.byteLength;
        rounds++;
        if (rounds > 20) throw new Error("Negentropy did not converge within 20 rounds");
        if (turn === "B") {
          const step = negB.reconcile(msg);
          for (const id of step.needIds) bNeeds.add(id);
          msg = step.nextMessage;
          turn = "A";
        } else {
          const step = negA.reconcile(msg);
          for (const id of step.needIds) aNeeds.add(id);
          msg = step.nextMessage;
          turn = "B";
        }
      }

      const setA = new Set(itemsA.map((x) => x.id));
      const setB = new Set(itemsB.map((x) => x.id));
      const expectedANeeds = new Set([...setB].filter((id) => !setA.has(id)));
      const expectedBNeeds = new Set([...setA].filter((id) => !setB.has(id)));

      expect(aNeeds).toEqual(expectedANeeds);
      expect(bNeeds).toEqual(expectedBNeeds);
      return { totalBytes, rounds };
    }

    // 0 diffs
    const r0 = runSync(allItems, allItems);
    expect(r0.rounds).toBe(1);
    expect(r0.totalBytes).toBeLessThan(64);

    // 1 diff (B missing 1)
    runSync(allItems, allItems.filter((_, i) => i !== 4321));

    // 5 diffs out of 10,000 (check efficiency << 2% of ~3MB dataset)
    const missing5 = new Set([10, 2000, 4500, 7777, 9999]);
    const r5 = runSync(allItems, allItems.filter((_, i) => !missing5.has(i)));
    expect(r5.totalBytes).toBeLessThan(15_000);

    // 50 disjoint diffs (A missing 25, B missing 25)
    const aSkip50 = new Set<number>();
    const bSkip50 = new Set<number>();
    for (let i = 0; i < 25; i++) {
      aSkip50.add(i * 397);
      bSkip50.add(i * 389 + 7);
    }
    runSync(
      allItems.filter((_, i) => !aSkip50.has(i)),
      allItems.filter((_, i) => !bSkip50.has(i)),
    );

    // 5,000 disjoint diffs (A missing 2,500, B missing 2,500)
    const aSkip5k = new Set<number>();
    const bSkip5k = new Set<number>();
    for (let i = 0; i < N; i++) {
      if (i % 4 === 0) aSkip5k.add(i);
      else if (i % 4 === 1) bSkip5k.add(i);
    }
    runSync(
      allItems.filter((_, i) => !aSkip5k.has(i)),
      allItems.filter((_, i) => !bSkip5k.has(i)),
    );
  });

  test("Tagged binary wire framing round-trip", () => {
    const negBytes = Uint8Array.from([0x61, 0x00, 0x01, 0xff]);
    const frame = encodeFrame({
      type: FrameType.NegOpen,
      topic: "idx:posts:tags:rust",
      data: negBytes,
    });
    const decoded = decodeFrame(frame);
    expect(decoded.type).toBe(FrameType.NegOpen);
    if (decoded.type === FrameType.NegOpen) {
      expect(decoded.topic).toBe("idx:posts:tags:rust");
      expect(Array.from(decoded.data)).toEqual([0x61, 0x00, 0x01, 0xff]);
    }
  });

  test("Tier2-S3: Causal prev hash-chain validation and anti-squatting Handle PoW", async () => {
    const { mineHandlePow, verifyHandlePow } = await import("../src/index.ts");
    const alice = generateIdentity();
    const bob = generateIdentity();

    // Causal `prev` is cryptographically bound into event.id + Ed25519 sig
    const p1 = createEvent(alice, {
      collection: "posts",
      kind: "put",
      entityId: makeEntityId(alice.pubkey, "c1"),
      indexes: ["idx:posts:*"],
      payload: { text: "first" },
    });
    const p2 = createEvent(alice, {
      collection: "posts",
      kind: "put",
      entityId: makeEntityId(alice.pubkey, "c2"),
      indexes: ["idx:posts:*"],
      payload: { text: "second" },
      prev: [p1.id],
    });
    expect(verifyEvent(p2).ok).toBe(true);
    // Stripping or altering prev breaks the event hash!
    expect(verifyEvent({ ...p2, prev: [] }).ok).toBe(false);
    expect(verifyEvent({ ...p2, prev: ["not-a-hex-hash"] }).ok).toBe(false);

    // Handle PoW mines cleanly and binds strictly to (handle, ownerPubkey)
    const nonce = mineHandlePow("alice", alice.pubkey, 10);
    expect(verifyHandlePow("alice", alice.pubkey, nonce, 10)).toBe(true);
    expect(verifyHandlePow("alice", bob.pubkey, nonce, 10)).toBe(false);
    expect(verifyHandlePow("other", alice.pubkey, nonce, 10)).toBe(false);
  });
});

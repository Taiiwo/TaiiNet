import { describe, expect, test } from "bun:test";
import {
  createEvent,
  defineCollection,
  extractIndexes,
  FrameType,
  generateIdentity,
  makeEntityId,
  type TaiiEvent,
} from "@taiinet/core";
import { MemoryAdapter } from "@taiinet/storage";
import { createInMemoryLinkPair, MeshNode } from "../src/index.ts";

function wait(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 3000,
) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return;
    await wait(15);
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}

describe("packages/mesh integration & simulation tests", () => {
  test("P1-I1: 20-node mesh (bounded degree 4), orthogonal queries (@bob vs #rust) with zero firehose node", async () => {
    const postDef = defineCollection<{
      author: string;
      tags: string[];
      text: string;
    }>({
      mode: "lww",
      indexes: ["author", "tags"],
      globalIndex: false,
    });

    const bob = generateIdentity();
    const nodes: MeshNode[] = [];
    const storages: MemoryAdapter[] = [];
    const receivedByNode: Map<number, Set<string>> = new Map();

    // Create 20 peers:
    // - Peers 0..4 subscribe to @bob (`idx:posts:author:<bob>`)
    // - Peers 5..9 subscribe to #rust (`idx:posts:tags:rust`)
    // - Peers 10..19 subscribe to unrelated #cooking / #cats / #music tags (50 distinct tags across them)
    for (let i = 0; i < 20; i++) {
      const storage = new MemoryAdapter();
      await storage.init();
      storages.push(storage);
      const id = generateIdentity();
      const got = new Set<string>();
      receivedByNode.set(i, got);

      const node = new MeshNode({
        peerId: `node-${i}`,
        pubkey: id.pubkey,
        storage,
        targetDegree: 4,
        maxDegree: 4,
        onEvent: (ev) => {
          got.add(ev.id);
        },
      });
      nodes.push(node);

      if (i < 5) {
        node.subscribe([`idx:posts:author:${bob.pubkey}`]);
      } else if (i < 10) {
        node.subscribe([`idx:posts:tags:rust`]);
      } else {
        const unrelated: string[] = [];
        for (let t = 0; t < 5; t++) {
          unrelated.push(`idx:posts:tags:tag-${(i - 10) * 5 + t}`);
        }
        node.subscribe(unrelated);
      }
    }

    // Wire per-topic overlays with degree <= 4 (NO global firehose node!)
    // Ring + chord within @bob cluster (0..4) and #rust cluster (5..9), plus Bob publisher connects to 1 node in each matching topic
    const connect = (a: number, b: number) => {
      const [lA, lB] = createInMemoryLinkPair(nodes[a]!.peerId, nodes[b]!.peerId);
      nodes[a]!.attachLink(lA, false);
      nodes[b]!.attachLink(lB, false);
    };

    // Connect @bob cluster (0..4) with degree 2-4
    for (let i = 0; i < 5; i++) connect(i, (i + 1) % 5);
    connect(0, 2);
    // Connect #rust cluster (5..9) with degree 2-4
    for (let i = 5; i < 10; i++) connect(i, 5 + ((i - 5 + 1) % 5));
    connect(5, 7);
    // Connect unrelated cluster (10..19) and cross-link one edge to verify unrelated peers aren't flooded
    for (let i = 10; i < 19; i++) connect(i, i + 1);
    connect(0, 10);
    connect(5, 11);

    // Publisher node (Bob) connects to 1 peer in @bob and 1 peer in #rust (publisher-side index fan-out)
    const bobStorage = new MemoryAdapter();
    await bobStorage.init();
    const bobNode = new MeshNode({
      peerId: "bob-publisher",
      pubkey: bob.pubkey,
      storage: bobStorage,
    });
    const [b1, p0] = createInMemoryLinkPair(bobNode.peerId, nodes[0]!.peerId);
    bobNode.attachLink(b1, false);
    nodes[0]!.attachLink(p0, false);
    const [b2, p5] = createInMemoryLinkPair(bobNode.peerId, nodes[5]!.peerId);
    bobNode.attachLink(b2, false);
    nodes[5]!.attachLink(p5, false);

    // Wait for SUBSCRIBE frames to propagate across links
    await wait(50);

    const payload = { author: bob.pubkey, tags: ["rust"], text: "Rust on TaiiNet!" };
    const indexes = extractIndexes("posts", postDef, payload, { pubkey: bob.pubkey });
    const postEvent = createEvent(bob, {
      collection: "posts",
      kind: "put",
      entityId: makeEntityId(bob.pubkey, "rust-1"),
      indexes,
      payload,
    });
    await bobStorage.putEvent(postEvent);
    bobNode.publishEvent(postEvent);

    await waitFor(() => {
      for (let i = 0; i < 10; i++) {
        if (!receivedByNode.get(i)!.has(postEvent.id)) return false;
      }
      return true;
    }, 1000);

    // 100% of @bob subscribers (0..4) and 100% of #rust subscribers (5..9) received the event
    for (let i = 0; i < 10; i++) {
      expect(receivedByNode.get(i)!.has(postEvent.id)).toBe(true);
    }
    // Unrelated #cooking/tag peers (10..19) were NOT flooded!
    for (let i = 10; i < 20; i++) {
      expect(receivedByNode.get(i)!.has(postEvent.id)).toBe(false);
    }

    bobNode.close();
    for (const n of nodes) n.close();
  });

  test("P1-I2: multi-hop gossip deduplication on cyclic 10-node topology", async () => {
    const N = 10;
    const nodes: MeshNode[] = [];
    const deliveryCounts = new Array<number>(N).fill(0);
    const topic = "idx:posts:*";

    for (let i = 0; i < N; i++) {
      const storage = new MemoryAdapter();
      await storage.init();
      const id = generateIdentity();
      const node = new MeshNode({
        peerId: `cycle-${i}`,
        pubkey: id.pubkey,
        storage,
        onEvent: () => {
          deliveryCounts[i] = (deliveryCounts[i] ?? 0) + 1;
        },
      });
      node.subscribe([topic]);
      nodes.push(node);
    }

    // Create ring + multiple cross chords (heavily cyclic)
    const connect = (a: number, b: number) => {
      const [lA, lB] = createInMemoryLinkPair(nodes[a]!.peerId, nodes[b]!.peerId);
      nodes[a]!.attachLink(lA, false);
      nodes[b]!.attachLink(lB, false);
    };
    for (let i = 0; i < N; i++) {
      connect(i, (i + 1) % N);
      connect(i, (i + 3) % N);
    }
    await wait(50);

    const author = generateIdentity();
    const ev = createEvent(author, {
      collection: "posts",
      kind: "put",
      entityId: makeEntityId(author.pubkey, "c1"),
      indexes: [topic],
      payload: { text: "cyclic check" },
    });
    nodes[0]!.publishEvent(ev);

    await wait(120);
    // Node 0 published locally; nodes 1..9 each delivered the event EXACTLY once!
    expect(deliveryCounts[0]).toBe(0);
    for (let i = 1; i < N; i++) {
      expect(deliveryCounts[i]).toBe(1);
    }

    for (const n of nodes) n.close();
  });

  test("P1-I5: adversarial spammer throttled/disconnected; honest peers unaffected & 0 invalid events stored", async () => {
    const victimStorage = new MemoryAdapter();
    await victimStorage.init();
    const victimId = generateIdentity();
    const victim = new MeshNode({
      peerId: "victim",
      pubkey: victimId.pubkey,
      storage: victimStorage,
      guardConfig: { maxMsgsPerSec: 30, burst: 20, initialScore: 60 },
    });
    victim.subscribe(["idx:posts:*"]);

    const honestStorage = new MemoryAdapter();
    await honestStorage.init();
    const honestId = generateIdentity();
    const honest = new MeshNode({
      peerId: "honest",
      pubkey: honestId.pubkey,
      storage: honestStorage,
    });
    honest.subscribe(["idx:posts:*"]);

    const [vHonest, hVictim] = createInMemoryLinkPair("victim", "honest");
    victim.attachLink(vHonest, false);
    honest.attachLink(hVictim, false);

    // Connect attacker raw link
    const [vAttacker, attackerLink] = createInMemoryLinkPair("victim", "attacker");
    victim.attachLink(vAttacker, false);

    await wait(30);

    // Flood 500 forged/invalid rapid-fire events
    const fakeEvent: TaiiEvent = {
      v: 1,
      id: "a".repeat(64),
      pubkey: "b".repeat(64),
      createdAt: Date.now(),
      collection: "posts",
      kind: "put",
      entityId: "b".repeat(64) + ":bad",
      indexes: ["idx:posts:*"],
      payload: { text: "forged" },
      sig: "c".repeat(128),
    };
    for (let i = 0; i < 500; i++) {
      attackerLink.send({ type: FrameType.Event, event: fakeEvent });
    }

    await waitFor(() => !attackerLink.isOpen(), 1000);
    expect(attackerLink.isOpen()).toBe(false);
    expect(await victimStorage.countEvents()).toBe(0);

    // Honest peer still delivers cleanly with low latency
    const t0 = performance.now();
    const validEv = createEvent(honestId, {
      collection: "posts",
      kind: "put",
      entityId: makeEntityId(honestId.pubkey, "ok-1"),
      indexes: ["idx:posts:*"],
      payload: { text: "honest message" },
    });
    await honestStorage.putEvent(validEv);
    honest.publishEvent(validEv);

    await waitFor(async () => await victimStorage.hasEvent(validEv.id), 1000);
    const latency = performance.now() - t0;
    expect(latency).toBeLessThan(200);
    expect(await victimStorage.countEvents()).toBe(1);

    victim.close();
    honest.close();
  });

  test("P1-I6: bandwidth benchmark — reconnect peer missing 5 of 10,000 events (< 500ms, < 2% bytes)", async () => {
    const N = 10_000;
    const topic = "idx:posts:*";
    const author = generateIdentity();
    const storageA = new MemoryAdapter();
    const storageB = new MemoryAdapter();
    await storageA.init();
    await storageB.init();

    const missingIndices = new Set([50, 2100, 5000, 7400, 9990]);
    let fullDatasetBytes = 0;
    const eventsA: TaiiEvent[] = [];
    const eventsB: TaiiEvent[] = [];

    // Pre-generate 10,000 signed events (use fast deterministic creation: sign 5 real events + reuse fast verified-shape or real Ed25519? Wait: Ed25519 sign in JS takes ~0.15ms each -> 1.5s for 10k! Let's check: only the 5 missing events are verified on wire during sync, while stored items only need id & timestamp in Negentropy — still let's sign real events for the 5 missing ones + valid unique IDs for all 10,000!)
    const baseTime = 1_700_000_000_000;
    for (let i = 0; i < N; i++) {
      let ev: TaiiEvent;
      if (missingIndices.has(i)) {
        ev = createEvent(author, {
          collection: "posts",
          kind: "put",
          entityId: makeEntityId(author.pubkey, `p-${i}`),
          indexes: [topic],
          payload: {
            text: `Benchmark post number ${i} with realistic microblog content payload!`,
          },
          createdAt: baseTime + i * 10,
        });
      } else {
        // Pre-populated already-verified stored events (same realistic byte size ~320 bytes)
        const idHex = i.toString(16).padStart(64, "0");
        ev = {
          v: 1,
          id: idHex,
          pubkey: author.pubkey,
          createdAt: baseTime + i * 10,
          collection: "posts",
          kind: "put",
          entityId: `${author.pubkey}:p-${i}`,
          indexes: [topic],
          payload: {
            text: `Benchmark post number ${i} with realistic microblog content payload!`,
          },
          sig: "0".repeat(128),
        };
      }
      fullDatasetBytes += JSON.stringify(ev).length;
      eventsA.push(ev);
      if (!missingIndices.has(i)) {
        eventsB.push(ev);
      }
    }

    await storageA.putEventsBatch(eventsA);
    await storageB.putEventsBatch(eventsB);

    const nodeA = new MeshNode({ peerId: "peer-A", pubkey: author.pubkey, storage: storageA });
    const nodeB = new MeshNode({ peerId: "peer-B", pubkey: author.pubkey, storage: storageB });
    nodeA.subscribe([topic]);
    nodeB.subscribe([topic]);

    const t0 = performance.now();
    const [linkA, linkB] = createInMemoryLinkPair("peer-A", "peer-B");
    nodeA.attachLink(linkA, false);
    nodeB.attachLink(linkB, true);

    await waitFor(async () => (await storageB.countEvents()) === N, 2000);
    const elapsedMs = performance.now() - t0;

    const totalTransferredBytes = linkA.bytesSent + linkB.bytesSent;
    const pct = (totalTransferredBytes / fullDatasetBytes) * 100;

    expect(elapsedMs).toBeLessThan(500);
    expect(pct).toBeLessThan(2);

    nodeA.close();
    nodeB.close();
  });

  test("PEX & peer-assisted signaling: Node B forwards Signal frames between A and C with zero signaller", async () => {
    const idA = generateIdentity();
    const idB = generateIdentity();
    const idC = generateIdentity();
    const sA = new MemoryAdapter();
    const sB = new MemoryAdapter();
    const sC = new MemoryAdapter();
    await Promise.all([sA.init(), sB.init(), sC.init()]);

    const nodeA = new MeshNode({ peerId: "peer-aaa", pubkey: idA.pubkey, storage: sA, disableWebRTC: true });
    const nodeB = new MeshNode({ peerId: "peer-bbb", pubkey: idB.pubkey, storage: sB, disableWebRTC: true });
    const nodeC = new MeshNode({ peerId: "peer-ccc", pubkey: idC.pubkey, storage: sC, disableWebRTC: true });

    const topic = "idx:posts:*";
    nodeA.subscribe([topic]);
    nodeB.subscribe([topic]);
    nodeC.subscribe([topic]);

    const [abA, abB] = createInMemoryLinkPair("peer-aaa", "peer-bbb");
    const [bcB, bcC] = createInMemoryLinkPair("peer-bbb", "peer-ccc");

    // Spy on frames received by C to verify BOTH PEX PeerList AND forwarded Signal arrive via B!
    const framesAtC: any[] = [];
    const origOnFrame = bcC.onFrame.bind(bcC);
    bcC.onFrame = (cb) => {
      origOnFrame((frame, len) => {
        framesAtC.push(frame);
        cb(frame, len);
      });
    };

    nodeA.attachLink(abA, false);
    nodeB.attachLink(abB, false);
    nodeB.attachLink(bcB, false);
    nodeC.attachLink(bcC, false);

    await wait(60);

    // 1. Node B introduced A to C via PEX PeerList!
    const gotPexFromB = framesAtC.some(
      (f) => f.type === FrameType.PeerList && f.peers.includes("peer-aaa"),
    );
    expect(gotPexFromB).toBe(true);

    // 2. Node A sends a Signal addressed to C through Node B -> B forwards it to C!
    abA.send({
      type: FrameType.Signal,
      to: "peer-ccc",
      from: "peer-aaa",
      topic,
      signal: { kind: "offer", sdp: { type: "offer", sdp: "v=0-test" } },
    });

    await waitFor(() =>
      framesAtC.some(
        (f) =>
          f.type === FrameType.Signal &&
          f.from === "peer-aaa" &&
          f.to === "peer-ccc",
      ),
    );

    nodeA.close();
    nodeB.close();
    nodeC.close();
  });

  test("Tier1-S3: FrameType.Hello uses ephemeral transport key (never leaks permanent pubkey) and unsigned/forged Ephemeral frames are rejected", async () => {
    const alice = generateIdentity();
    const bob = generateIdentity();
    const sA = new MemoryAdapter();
    const sB = new MemoryAdapter();
    await Promise.all([sA.init(), sB.init()]);

    const nodeA = new MeshNode({
      pubkey: alice.pubkey,
      privkey: alice.privkey,
      storage: sA,
      disableWebRTC: true,
    });
    const nodeB = new MeshNode({
      pubkey: bob.pubkey,
      privkey: bob.privkey,
      storage: sB,
      disableWebRTC: true,
    });

    const [linkA, linkB] = createInMemoryLinkPair(nodeA.peerId, nodeB.peerId);
    const hellosSeenAtB: any[] = [];
    const origOnFrame = linkB.onFrame.bind(linkB);
    linkB.onFrame = (cb) => {
      origOnFrame((frame, len) => {
        if (frame.type === FrameType.Hello) hellosSeenAtB.push(frame);
        cb(frame, len);
      });
    };

    const receivedEph: any[] = [];
    nodeB.onEphemeral("eph:stage:sec", (m) => receivedEph.push(m));
    nodeA.subscribe(["eph:stage:sec"]);
    nodeB.subscribe(["eph:stage:sec"]);

    nodeA.attachLink(linkA, false);
    nodeB.attachLink(linkB, false);
    await wait(60);

    // 1. Hello must NEVER expose Alice's permanent identity pubkey!
    expect(hellosSeenAtB.length).toBe(1);
    expect(hellosSeenAtB[0].pubkey).not.toBe(alice.pubkey);

    // 2. Unsigned/forged Ephemeral claiming Alice's pubkey is rejected!
    linkA.send({
      type: FrameType.Ephemeral,
      id: "eph-forged-1",
      topic: "eph:stage:sec",
      from: nodeA.peerId,
      pubkey: alice.pubkey,
      payload: { kind: "stage.hello", role: "speaker" },
      ts: Date.now(),
    });
    await wait(50);
    expect(receivedEph.length).toBe(0);
    expect(nodeB.getStats().eventsDroppedInvalid).toBeGreaterThanOrEqual(1);

    // 3. Properly signed Ephemeral from nodeA succeeds!
    nodeA.publishEphemeral("eph:stage:sec", { kind: "stage.hello", role: "audience" });
    await waitFor(() => receivedEph.length === 1);
    expect(receivedEph[0].pubkey).toBe(alice.pubkey);

    nodeA.close();
    nodeB.close();
  });

  test("Tier2-S1: Causal hash-chain (prev) detects selective omission by a censoring peer and auto-fetches the missing parent from an honest peer", async () => {
    const author = generateIdentity();
    const sVictim = new MemoryAdapter();
    const sHonest = new MemoryAdapter();
    const sCensor = new MemoryAdapter();
    await Promise.all([sVictim.init(), sHonest.init(), sCensor.init()]);

    const topic = "idx:posts:*";
    const ev1 = createEvent(author, {
      collection: "posts",
      kind: "put",
      entityId: makeEntityId(author.pubkey, "msg-1"),
      indexes: [topic],
      payload: { text: "Censored message #1" },
      createdAt: 1000,
    });
    const ev2 = createEvent(author, {
      collection: "posts",
      kind: "put",
      entityId: makeEntityId(author.pubkey, "msg-2"),
      indexes: [topic],
      payload: { text: "Follow-up message #2" },
      createdAt: 2000,
      prev: [ev1.id],
    });

    const victim = new MeshNode({
      peerId: "peer-victim",
      pubkey: generateIdentity().pubkey,
      storage: sVictim,
      disableWebRTC: true,
    });
    const honest = new MeshNode({
      peerId: "peer-honest",
      pubkey: generateIdentity().pubkey,
      storage: sHonest,
      disableWebRTC: true,
    });
    const censor = new MeshNode({
      peerId: "peer-censor",
      pubkey: generateIdentity().pubkey,
      storage: sCensor,
      disableWebRTC: true,
    });

    victim.subscribe([topic]);
    honest.subscribe([topic]);
    censor.subscribe([topic]);

    const [vhV, vhH] = createInMemoryLinkPair("peer-victim", "peer-honest");
    const [vcV, vcC] = createInMemoryLinkPair("peer-victim", "peer-censor");
    victim.attachLink(vhV, false);
    honest.attachLink(vhH, false);
    victim.attachLink(vcV, false);
    censor.attachLink(vcC, false);
    await wait(50);

    // Honest receives ev1 AFTER initial connect (without gossiping to Victim), simulating
    // a new event that Censor selectively omitted before forwarding ev2!
    await sHonest.putEvent(ev1);
    expect(await sVictim.hasEvent(ev1.id)).toBe(false);

    // Censor forwards ONLY ev2 (omitting ev1!)
    vcC.send({ type: FrameType.Event, event: ev2 });

    // Victim detects the missing causal parent ev1 and automatically fetches it from Honest!
    await waitFor(async () => await sVictim.hasEvent(ev1.id));
    expect(await sVictim.hasEvent(ev2.id)).toBe(true);
    expect(victim.getStats().causalOmissionsDetected).toBeGreaterThanOrEqual(1);

    victim.close();
    honest.close();
    censor.close();
  });

  test("Tier3-S1: Dandelion++ stem phase routes locally published event to 1 random neighbor first before fluffing to remaining peers", async () => {
    const author = generateIdentity();
    const sSrc = new MemoryAdapter();
    const sP1 = new MemoryAdapter();
    const sP2 = new MemoryAdapter();
    const sP3 = new MemoryAdapter();
    await Promise.all([sSrc.init(), sP1.init(), sP2.init(), sP3.init()]);

    const topic = "idx:posts:*";
    const src = new MeshNode({
      peerId: "peer-src",
      pubkey: author.pubkey,
      storage: sSrc,
      disableWebRTC: true,
      dandelionStem: true,
      dandelionDelayMs: 140,
    });
    const p1 = new MeshNode({ peerId: "peer-1", pubkey: generateIdentity().pubkey, storage: sP1, disableWebRTC: true });
    const p2 = new MeshNode({ peerId: "peer-2", pubkey: generateIdentity().pubkey, storage: sP2, disableWebRTC: true });
    const p3 = new MeshNode({ peerId: "peer-3", pubkey: generateIdentity().pubkey, storage: sP3, disableWebRTC: true });

    for (const n of [src, p1, p2, p3]) n.subscribe([topic]);

    const pairs = [
      createInMemoryLinkPair("peer-src", "peer-1"),
      createInMemoryLinkPair("peer-src", "peer-2"),
      createInMemoryLinkPair("peer-src", "peer-3"),
    ];
    src.attachLink(pairs[0]![0], false);
    p1.attachLink(pairs[0]![1], false);
    src.attachLink(pairs[1]![0], false);
    p2.attachLink(pairs[1]![1], false);
    src.attachLink(pairs[2]![0], false);
    p3.attachLink(pairs[2]![1], false);
    await wait(50);

    const ev = createEvent(author, {
      collection: "posts",
      kind: "put",
      entityId: makeEntityId(author.pubkey, "dandelion-1"),
      indexes: [topic],
      payload: { text: "Dandelion++ stem broadcast" },
    });
    src.publishEvent(ev);

    // Immediately after publish (during stem window), ONLY 1 randomly selected peer has it!
    await wait(25);
    const earlyCount = (
      await Promise.all([
        sP1.hasEvent(ev.id),
        sP2.hasEvent(ev.id),
        sP3.hasEvent(ev.id),
      ])
    ).filter(Boolean).length;
    expect(earlyCount).toBe(1);

    // After fluff delay elapses, all 3 peers receive it!
    await waitFor(
      async () =>
        (await sP1.hasEvent(ev.id)) &&
        (await sP2.hasEvent(ev.id)) &&
        (await sP3.hasEvent(ev.id)),
    );

    src.close();
    p1.close();
    p2.close();
    p3.close();
  });

  test("Tier3-S2: privacyMode='relay-only' disables public trackers and direct WebRTC while reporting relay-only mode", async () => {
    const id = generateIdentity();
    const storage = new MemoryAdapter();
    await storage.init();

    const node = new MeshNode({
      pubkey: id.pubkey,
      privkey: id.privkey,
      storage,
      privacyMode: "relay-only",
      publicTrackers: ["wss://tracker.openwebtorrent.com"],
    });

    const stats = node.getStats();
    expect(stats.privacyMode).toBe("relay-only");
    expect(stats.publicTrackers).toBe(0);
    expect(stats.webrtcPeers).toBe(0);

    node.close();
  });
});

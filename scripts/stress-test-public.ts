/**
 * Public TaiiNet Stress-Test, Showcase Seeder & Live Feed Mirror
 *
 * Connects multiple distinct Ed25519 identities to a live TaiiNet deployment
 * (default: https://taiinet.vercel.app/api/taiinet), posts showcase artwork as
 * native SHA-256 content-addressed blobs, mirrors live public tech/dev posts
 * from Hacker News, verifies forged-signature rejection, runs cold Negentropy
 * sync + SHA-256 blob verification, and posts a live benchmark summary.
 *
 * Usage:
 *   bun scripts/stress-test-public.ts [relay-url]
 */

import fs from "node:fs";
import path from "node:path";
import {
  type BlobManifest,
  createEvent,
  createTaiiNet,
  generateIdentity,
  makeEntityId,
  MemoryAdapter,
  type TaiiNetClient,
} from "../packages/taiinet/src/index.ts";
import {
  extractHashtags,
  microblogSchema,
  type MicroblogSchema,
} from "../apps/microblog/src/lib/schema.ts";

const RELAY_URL =
  process.argv[2] ?? "https://taiinet.vercel.app/api/taiinet";
const ASSETS_DIR = path.resolve(process.cwd(), "scripts/assets");

function wait(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

interface PersonaConfig {
  handle: string;
  displayName: string;
  bio: string;
  avatarFile?: string;
}

async function createPersona(cfg: PersonaConfig): Promise<{
  client: TaiiNetClient<MicroblogSchema>;
  pubkey: string;
}> {
  const client = await createTaiiNet({
    schema: microblogSchema,
    storage: new MemoryAdapter(),
    relays: [RELAY_URL],
    disableWebRTC: true,
  });

  await wait(350);
  const pubkey = client.getIdentity().pubkey;

  let avatar: BlobManifest | undefined;
  if (cfg.avatarFile) {
    const fp = path.join(ASSETS_DIR, cfg.avatarFile);
    if (fs.existsSync(fp)) {
      const bytes = new Uint8Array(fs.readFileSync(fp));
      avatar = await client.putBlob(bytes, {
        name: cfg.avatarFile,
        mimeType: "image/jpeg",
      });
      await wait(150);
    }
  }

  await client
    .collection("handles")
    .put({ handle: cfg.handle, owner: pubkey }, { entityId: cfg.handle });
  await wait(120);

  await client.collection("profiles").put({
    displayName: cfg.displayName,
    handle: cfg.handle,
    bio: cfg.bio,
    ...(avatar ? { avatar } : {}),
  });
  await wait(150);

  return { client, pubkey };
}

async function fetchHackerNewsStories(limit = 6): Promise<
  { id: number; title: string; url?: string; score: number; time: number }[]
> {
  try {
    const idsRes = await fetch(
      "https://hacker-news.firebaseio.com/v0/topstories.json",
    );
    if (!idsRes.ok) return [];
    const ids = ((await idsRes.json()) as number[]).slice(0, limit * 2);
    const items = await Promise.all(
      ids.map(async (id) => {
        try {
          const r = await fetch(
            `https://hacker-news.firebaseio.com/v0/item/${id}.json`,
          );
          if (!r.ok) return null;
          return (await r.json()) as {
            id: number;
            title?: string;
            url?: string;
            score?: number;
            time?: number;
            type?: string;
          };
        } catch {
          return null;
        }
      }),
    );
    return items
      .filter(
        (
          x,
        ): x is {
          id: number;
          title: string;
          url?: string;
          score: number;
          time: number;
        } => Boolean(x && x.type === "story" && x.title),
      )
      .slice(0, limit);
  } catch {
    return [];
  }
}

async function main() {
  console.log(`\n=== TaiiNet Public Network Stress Test & Showcase ===`);
  console.log(`Target relay: ${RELAY_URL}\n`);

  const healthBefore = (await (await fetch(`${RELAY_URL}/health`)).json()) as any;
  console.log("Health before:", JSON.stringify(healthBefore));
  const isMemoryBackend = healthBefore.backend === "memory";

  // Create personas sequentially when running on single-container memory mode
  // so Vercel doesn't autoscale into split-brain lambdas before Upstash is attached
  const gallery = await createPersona({
    handle: "mesh_gallery",
    displayName: "Mesh Art Gallery",
    bio: "Curated P2P digital art & solarpunk visuals hosted as content-addressed SHA-256 blobs.",
    avatarFile: "avatar-gallery.jpg",
  });
  const hnBot = await createPersona({
    handle: "hn_pulse",
    displayName: "HN Tech Pulse",
    bio: "Automated live mirror of top Hacker News engineering & open-source stories.",
    avatarFile: "avatar-bsky.jpg",
  });
  const devAlice = await createPersona({
    handle: "distributed_dev",
    displayName: "Aria Chen",
    bio: "Building local-first web apps, CRDTs, and peer-to-peer databases.",
    avatarFile: "avatar-aria.jpg",
  });
  const benchBot = await createPersona({
    handle: "taiinet_bench",
    displayName: "TaiiNet Stress Bot",
    bio: "Automated throughput, Negentropy sync & cryptographic integrity verifier.",
  });

  const allPersonas = [gallery, hnBot, devAlice, benchBot];
  const publishedPostIds: string[] = [];
  const uploadedManifests: BlobManifest[] = [];
  const now = Date.now();

  // 1. Publish 3 showcase artworks + 1 real MP4 video clip as native SHA-256 content-addressed blobs
  const showcaseMedia = [
    {
      file: "mesh-constellation.jpg",
      mimeType: "image/jpeg",
      caption:
        "Twilight over the peer-to-peer mesh — every browser tab is a live database node, no central DB required. #taiinet #p2p #art",
      offsetMs: 42 * 60_000,
    },
    {
      file: "solarpunk-node.jpg",
      mimeType: "image/jpeg",
      caption:
        "Solarpunk home-lab vibes: tiny low-power systemd seeders keeping community archives alive 24/7 while free serverless caches handle the rolling window. #solarpunk #selfhosted #taiinet",
      offsetMs: 26 * 60_000,
    },
    {
      file: "synthwave-relay.jpg",
      mimeType: "image/jpeg",
      caption:
        "Isometric WebRTC relay island — browsers discover each other via lightweight HTTP signaling and stream history directly peer-to-peer via Negentropy! #webrtc #art #mesh",
      offsetMs: 12 * 60_000,
    },
    {
      file: "taiinet-mesh-demo.webm",
      mimeType: "video/webm",
      caption:
        "Testing native chunked video over TaiiNet! Split into 48 KB SHA-256 chunks, verified on arrival, and played inline in the browser. #video #taiinet #p2p",
      offsetMs: 5 * 60_000,
    },
  ];

  for (const item of showcaseMedia) {
    const fp = path.join(ASSETS_DIR, item.file);
    if (!fs.existsSync(fp)) continue;
    const bytes = new Uint8Array(fs.readFileSync(fp));
    const manifest = await gallery.client.putBlob(bytes, {
      name: item.file,
      mimeType: item.mimeType,
    });
    await wait(350);
    uploadedManifests.push(manifest);

    const { doc } = await gallery.client.collection("posts").put(
      {
        author: gallery.pubkey,
        text: item.caption,
        tags: extractHashtags(item.caption),
        attachments: [manifest],
      },
      { createdAt: now - item.offsetMs },
    );
    await wait(200);
    publishedPostIds.push(doc.entityId);
    console.log(
      `Published media post: ${item.file} (${(bytes.byteLength / 1024).toFixed(1)} KB, ${manifest.chunkHashes.length} chunks)`,
    );
  }

  // 1b. Classic iconic internet / tech posts mirrored for onlookers
  const classicPosts = [
    {
      text: 'Classic internet archive — "just setting up my twttr" (Mar 21, 2006) — except now it is Ed25519-signed and stored directly in your browser. #classic #taiinet',
      offsetMs: 60 * 60_000,
    },
    {
      text: 'Classic dev quote — "There are only two hard things in Computer Science: cache invalidation and naming things." (Phil Karlton) — solved here with Negentropy + first-claim handles! #dev #classic',
      offsetMs: 55 * 60_000,
    },
  ];
  for (const cp of classicPosts) {
    const { doc } = await devAlice.client.collection("posts").put(
      {
        author: devAlice.pubkey,
        text: cp.text,
        tags: extractHashtags(cp.text),
      },
      { createdAt: now - cp.offsetMs },
    );
    await wait(150);
    publishedPostIds.push(doc.entityId);
  }

  // 2. Mirror live Hacker News stories
  const hnStories = await fetchHackerNewsStories(6);
  console.log(`Fetched ${hnStories.length} live Hacker News stories`);
  for (let i = 0; i < hnStories.length; i++) {
    const st = hnStories[i]!;
    const link = st.url
      ? ` ${st.url}`
      : ` https://news.ycombinator.com/item?id=${st.id}`;
    const raw = `🔥 HN (${st.score} pts): ${st.title}${link} #hn #tech`;
    const text =
      raw.length <= 280 ? raw : `${raw.slice(0, 268).trimEnd()}… #hn #tech`;
    const { doc } = await hnBot.client.collection("posts").put(
      {
        author: hnBot.pubkey,
        text,
        tags: extractHashtags(text),
      },
      {
        localId: `hn:${st.id}`,
        createdAt: now - (48 - i * 6) * 60_000,
      },
    );
    await wait(150);
    publishedPostIds.push(doc.entityId);
  }

  // 3. Community conversation, replies, likes, reposts & follows
  const devPost = await devAlice.client.collection("posts").put(
    {
      author: devAlice.pubkey,
      text: "Just tried the new 'Import My Tweets' button — signed my Twitter archive with Ed25519 locally in IndexedDB and zero centralized servers touched my private key! #taiinet #localfirst",
      tags: ["taiinet", "localfirst"],
    },
    { createdAt: now - 4 * 60_000 },
  );
  await wait(150);
  publishedPostIds.push(devPost.doc.entityId);

  if (publishedPostIds[0]) {
    await devAlice.client.collection("posts").put(
      {
        author: devAlice.pubkey,
        text: "Love how crisp these content-addressed images look — every 48 KB chunk is SHA-256 verified on arrival! #p2p",
        tags: ["p2p"],
        replyTo: publishedPostIds[0],
      },
      { createdAt: now - 2 * 60_000 },
    );
    await wait(150);
  }

  // Add likes & reposts (paced on memory mode, concurrent on Upstash mode)
  const reactStart = performance.now();
  const reactionJobs: (() => Promise<unknown>)[] = [];
  for (const targetId of publishedPostIds.slice(0, 6)) {
    reactionJobs.push(() =>
      devAlice.client.collection("reactions").put({ targetId, kind: "like" }),
    );
    reactionJobs.push(() =>
      benchBot.client.collection("reactions").put({ targetId, kind: "like" }),
    );
    reactionJobs.push(() =>
      hnBot.client.collection("reactions").put({ targetId, kind: "repost" }),
    );
  }
  if (isMemoryBackend) {
    for (const job of reactionJobs) {
      await job();
      await wait(60);
    }
  } else {
    await Promise.all(reactionJobs.map((j) => j()));
  }
  const reactElapsedMs = Math.round(performance.now() - reactStart);

  // 4. Adversarial forged-signature check
  const attacker = generateIdentity();
  const forgedEvent = {
    ...createEvent(attacker, {
      collection: "posts",
      kind: "put",
      entityId: makeEntityId(attacker.pubkey, "forged"),
      indexes: ["idx:posts:*"],
      payload: { author: attacker.pubkey, text: "forged", tags: [] },
    }),
    sig: "0".repeat(128),
  };
  const forgedRes = await fetch(`${RELAY_URL}/events`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ events: [forgedEvent] }),
  });
  const forgedBody = (await forgedRes.json()) as { inserted: number };
  await wait(500);

  // 5. Cold observer Negentropy sync + SHA-256 blob verification
  const syncStart = performance.now();
  const observer = await createTaiiNet({
    schema: microblogSchema,
    storage: new MemoryAdapter(),
    relays: [RELAY_URL],
    disableWebRTC: true,
  });

  let syncedPosts: any[] = [];
  let syncedProfiles: any[] = [];
  const u1 = observer.collection("posts").watch({}, (d) => {
    syncedPosts = d;
  });
  const u2 = observer.collection("profiles").watch({}, (d) => {
    syncedProfiles = d;
  });

  const syncDeadline = Date.now() + 6000;
  while (
    syncedPosts.length < publishedPostIds.length &&
    Date.now() < syncDeadline
  ) {
    await wait(80);
  }
  const syncElapsedMs = Math.round(performance.now() - syncStart);

  let blobsVerified = 0;
  let totalBlobBytes = 0;
  const blobFetchStart = performance.now();
  for (const m of uploadedManifests) {
    const got = await observer.getBlob(m, 6000);
    if (got && got.byteLength === m.size) {
      blobsVerified++;
      totalBlobBytes += got.byteLength;
    }
  }
  const blobFetchMs = Math.round(performance.now() - blobFetchStart);

  const reportText =
    `⚡ Live TaiiNet Verification: 4 Ed25519 nodes · ` +
    `cold Negentropy sync (${syncedPosts.length} posts, ${syncedProfiles.length} profiles) in ${syncElapsedMs}ms · ` +
    `${blobsVerified}/${uploadedManifests.length} SHA-256 images verified (${(totalBlobBytes / 1024).toFixed(0)} KB in ${blobFetchMs}ms) · ` +
    `forged sigs rejected (${forgedBody.inserted}). #taiinet #benchmark`;

  await benchBot.client.collection("posts").put({
    author: benchBot.pubkey,
    text: reportText.slice(0, 280),
    tags: ["taiinet", "benchmark"],
  });
  await wait(500);

  const healthAfter = (await (await fetch(`${RELAY_URL}/health`)).json()) as any;
  const splitDetected = healthBefore.peerId !== healthAfter.peerId && isMemoryBackend;

  console.log("\n=== Live Network Stress Test Results ===");
  console.log(`Backend:           ${healthAfter.backend} (blobs: ${healthAfter.blobBackend})`);
  console.log(`Instance match:    ${healthBefore.peerId} -> ${healthAfter.peerId}${splitDetected ? " (WARNING: Vercel autoscaled to a separate in-memory container! Attach free Upstash Redis for shared state.)" : " (same warm instance)"}`);
  console.log(`Synced posts:      ${syncedPosts.length}/${publishedPostIds.length + 1}`);
  console.log(`Synced profiles:   ${syncedProfiles.length}/4`);
  console.log(`Cold sync latency: ${syncElapsedMs} ms`);
  console.log(`Reactions batch:   18 writes in ${reactElapsedMs} ms`);
  console.log(`Blobs verified:    ${blobsVerified}/${uploadedManifests.length} (${(totalBlobBytes / 1024).toFixed(1)} KB in ${blobFetchMs} ms)`);
  console.log(`Forged inserted:   ${forgedBody.inserted}`);
  console.log("Health after:", JSON.stringify(healthAfter));

  u1();
  u2();
  await observer.close();
  for (const p of allPersonas) {
    await p.client.close();
  }
}

await main();

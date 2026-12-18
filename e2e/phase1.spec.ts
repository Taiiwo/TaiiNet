import { expect, test } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const MICROBLOG_DIR = path.resolve(process.cwd(), "apps/microblog");
const CLI_PATH = path.resolve(process.cwd(), "packages/server/src/cli.ts");

async function getFreePort(): Promise<number> {
  const srv = http.createServer();
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const addr = srv.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  await new Promise<void>((resolve) => srv.close(() => resolve()));
  return port;
}

/**
 * Starts the built Next.js microblog server (`next start`), serving both the UI
 * and the Vercel-native `/api/taiinet/*` serverless Route Handlers.
 */
async function startNextAppServer(): Promise<{
  url: string;
  close: () => Promise<void>;
}> {
  const port = await getFreePort();
  const proc = spawn("bunx", ["next", "start", "-H", "127.0.0.1", "-p", String(port)], {
    cwd: MICROBLOG_DIR,
    stdio: ["ignore", "pipe", "pipe"],
    shell: process.platform === "win32",
  });

  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/api/taiinet/health`);
      if (res.ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }

  return {
    url,
    close: async () => {
      if (proc.exitCode !== null) return;
      if (process.platform === "win32" && proc.pid) {
        spawn("taskkill", ["/pid", String(proc.pid), "/t", "/f"], { stdio: "ignore" });
      } else {
        proc.kill("SIGKILL");
      }
      await new Promise<void>((resolve) => {
        proc.once("exit", () => resolve());
        setTimeout(resolve, 1500);
      });
    },
  };
}

interface SeederHandle {
  port: number;
  wsUrl: string;
  httpUrl: string;
  dbPath: string;
  kill: () => Promise<void>;
}

async function startSeederProcess(opts: {
  port: number;
  dbPath: string;
  pins?: string[];
}): Promise<SeederHandle> {
  const args = [
    CLI_PATH,
    "serve",
    "--host",
    "127.0.0.1",
    "--port",
    String(opts.port),
    "--db",
    opts.dbPath,
  ];
  for (const pin of opts.pins ?? ["all"]) {
    args.push("--pin", pin);
  }

  const proc: ChildProcess = spawn("bun", args, {
    stdio: ["ignore", "pipe", "pipe"],
  });

  const httpUrl = `http://127.0.0.1:${opts.port}`;
  const wsUrl = `ws://127.0.0.1:${opts.port}`;

  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${httpUrl}/health`);
      if (res.ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }

  return {
    port: opts.port,
    wsUrl,
    httpUrl,
    dbPath: opts.dbPath,
    kill: async () => {
      if (proc.exitCode !== null) return;
      proc.kill("SIGKILL");
      await new Promise<void>((resolve) => {
        proc.once("exit", () => resolve());
        setTimeout(resolve, 1500);
      });
    },
  };
}

let appServer: { url: string; close: () => Promise<void> };

test.beforeAll(async () => {
  appServer = await startNextAppServer();
});

test.afterAll(async () => {
  await appServer.close();
});

test("P1-E1: Fresh user flow — 2 tabs, profiles, post with #taiinet, reply, like, repost, delete", async ({
  browser,
}) => {
  const port = await getFreePort();
  const seeder = await startSeederProcess({ port, dbPath: ":memory:" });

  const ctx1 = await browser.newContext();
  const ctx2 = await browser.newContext();
  const tab1 = await ctx1.newPage();
  const tab2 = await ctx2.newPage();

  try {
    const appUrl = `${appServer.url}/?relay=${encodeURIComponent(seeder.wsUrl)}`;
    await Promise.all([tab1.goto(appUrl), tab2.goto(appUrl)]);

    await expect(tab1.getByTestId("hud-ws-relays")).toHaveText("1");
    await expect(tab2.getByTestId("hud-ws-relays")).toHaveText("1");

    await tab1.getByTestId("btn-edit-profile").click();
    await tab1.getByTestId("input-display-name").fill("Alice Mesh");
    await tab1.getByTestId("input-handle").fill("alice");
    await tab1.getByTestId("btn-save-profile").click();

    await tab2.getByTestId("btn-edit-profile").click();
    await tab2.getByTestId("input-display-name").fill("Bob Peer");
    await tab2.getByTestId("input-handle").fill("bob");
    await tab2.getByTestId("btn-save-profile").click();

    await tab1
      .getByTestId("composer-input")
      .fill("Hello decentralized world #taiinet");
    await tab1.getByTestId("composer-submit").click();

    await expect(tab2.getByTestId("post-card").first()).toContainText(
      "Hello decentralized world #taiinet",
    );
    await expect(tab2.getByTestId("post-card").first()).toContainText(
      "Alice Mesh",
    );

    await tab2.getByTestId("btn-like").first().click();
    await tab2.getByTestId("btn-repost").first().click();
    // Replies now happen INLINE directly under the tweet (not in the top New Post box!)
    await tab2.getByTestId("btn-reply").first().click();
    await expect(tab2.getByTestId("inline-reply-input")).toBeVisible();
    await tab2.getByTestId("inline-reply-input").fill("Welcome to the mesh!");
    await tab2.getByTestId("inline-reply-submit").click();

    // 1. Reply appears as a quote-style post in Tab 1's feed quoting Alice's tweet
    const bobQuoteCard = tab1
      .getByTestId("post-card")
      .filter({ hasText: "Welcome to the mesh!" })
      .first();
    await expect(bobQuoteCard).toBeVisible();
    await expect(bobQuoteCard.getByTestId("quoted-parent")).toContainText(
      "Hello decentralized world #taiinet",
    );

    // 2. Replies are collapsed by default on Alice's tweet until clicked
    const aliceInitial = tab1
      .getByTestId("post-card")
      .filter({ hasText: "Hello decentralized world #taiinet" })
      .filter({ hasNotText: "Welcome to the mesh!" })
      .first();
    const aliceEntityId = await aliceInitial.getAttribute("data-entity-id");
    expect(aliceEntityId).toBeTruthy();
    const alicePostCard = tab1.locator(
      `[data-testid="post-card"][data-entity-id="${aliceEntityId}"]`,
    );
    await expect(alicePostCard.getByTestId("like-count")).toHaveText("1");
    await expect(alicePostCard.getByTestId("repost-count")).toHaveText("1");
    await expect(alicePostCard.getByTestId("reply-count")).toHaveText("1");
    await expect(alicePostCard.getByTestId("expanded-thread")).toHaveCount(0);

    // 3. Clicking Alice's tweet (or consolidated reply button) opens BOTH the inline reply box
    //    AND its properly threaded, sortable replies underneath!
    await alicePostCard.click();
    await expect(alicePostCard.getByTestId("inline-reply-input").first()).toBeVisible();
    await expect(alicePostCard.getByTestId("btn-sort-replies-likes")).toBeVisible();
    await expect(alicePostCard.getByTestId("btn-sort-replies-recent")).toBeVisible();
    await expect(alicePostCard.getByTestId("reply-card").first()).toContainText(
      "Welcome to the mesh!",
    );

    // 4. Nested reply to Bob's reply + deleting Bob's intermediate reply preserves a
    //    "Message deleted" tombstone so Alice's nested reply is NOT reparented out of context!
    const bobReplyNode = alicePostCard.getByTestId("reply-card").first();
    await bobReplyNode.getByTestId("btn-reply-nested").click();
    await bobReplyNode.getByTestId("inline-reply-input").fill("Nested follow-up!");
    await bobReplyNode.getByTestId("inline-reply-submit").click();
    await expect(alicePostCard.getByTestId("expanded-thread")).toContainText(
      "Nested follow-up!",
    );

    // Bob deletes his intermediate reply -> replaced with "Message deleted" tombstone!
    await tab2
      .getByTestId("post-card")
      .filter({ hasText: "Welcome to the mesh!" })
      .filter({ hasNotText: "Nested follow-up!" })
      .first()
      .getByTestId("btn-delete-post")
      .click();
    await expect(
      alicePostCard.getByTestId("deleted-tombstone").first(),
    ).toContainText("Message deleted");
    await expect(alicePostCard.getByTestId("expanded-thread")).toContainText(
      "Nested follow-up!",
    );

    await tab2.getByRole("button", { name: "#taiinet" }).first().click();
    await expect(tab2.getByTestId("active-tag-heading")).toHaveText("#taiinet");
    await expect(tab2.getByTestId("post-card").first()).toContainText(
      "Hello decentralized world #taiinet",
    );

    // Deleting Alice's standalone root post removes it from the #taiinet tag feed
    await alicePostCard.getByTestId("btn-delete-post").click();
    await expect(tab2.getByTestId("post-card")).toHaveCount(0);
  } finally {
    await ctx1.close();
    await ctx2.close();
    await seeder.kill();
  }
});

test("P1-E2: Seeder-kill resilience — 3 tabs keep messaging over WebRTC with seeder dead; restart seeder & Tab 4 syncs full history", async ({
  browser,
}) => {
  const port = await getFreePort();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "taiinet-e2e-"));
  const dbPath = path.join(tmpDir, "seeder.sqlite");

  let seeder = await startSeederProcess({ port, dbPath, pins: ["all"] });

  const ctx1 = await browser.newContext();
  const ctx2 = await browser.newContext();
  const ctx3 = await browser.newContext();
  const tab1 = await ctx1.newPage();
  const tab2 = await ctx2.newPage();
  const tab3 = await ctx3.newPage();

  try {
    const appUrl = `${appServer.url}/?relay=${encodeURIComponent(seeder.wsUrl)}`;
    await Promise.all([tab1.goto(appUrl), tab2.goto(appUrl), tab3.goto(appUrl)]);

    await expect(tab1.getByTestId("hud-ws-relays")).toHaveText("1");
    await expect(tab2.getByTestId("hud-ws-relays")).toHaveText("1");
    await expect(tab3.getByTestId("hud-ws-relays")).toHaveText("1");

    await expect(async () => {
      const p1 = Number(await tab1.getByTestId("hud-webrtc-peers").textContent());
      const p2 = Number(await tab2.getByTestId("hud-webrtc-peers").textContent());
      const p3 = Number(await tab3.getByTestId("hud-webrtc-peers").textContent());
      expect(p1).toBeGreaterThanOrEqual(2);
      expect(p2).toBeGreaterThanOrEqual(2);
      expect(p3).toBeGreaterThanOrEqual(2);
    }).toPass({ timeout: 15_000 });

    await seeder.kill();

    await expect(tab1.getByTestId("hud-ws-relays")).toHaveText("0");
    await expect(tab2.getByTestId("hud-ws-relays")).toHaveText("0");
    await expect(tab3.getByTestId("hud-ws-relays")).toHaveText("0");

    await tab1
      .getByTestId("composer-input")
      .fill("Post sent while seeder is DEAD #resilient");
    await tab1.getByTestId("composer-submit").click();

    await expect(tab2.getByTestId("post-card").first()).toContainText(
      "Post sent while seeder is DEAD #resilient",
    );
    await expect(tab3.getByTestId("post-card").first()).toContainText(
      "Post sent while seeder is DEAD #resilient",
    );

    await tab2.getByTestId("btn-reply").first().click();
    await tab2
      .getByTestId("inline-reply-input")
      .fill("Reply over pure WebRTC mesh!");
    await tab2.getByTestId("inline-reply-submit").click();

    await expect(
      tab3
        .getByTestId("post-card")
        .filter({ hasText: "Reply over pure WebRTC mesh!" })
        .first(),
    ).toBeVisible();

    seeder = await startSeederProcess({ port, dbPath, pins: ["all"] });
    await expect(tab1.getByTestId("hud-ws-relays")).toHaveText("1", {
      timeout: 10_000,
    });

    await expect(async () => {
      const health = (await (await fetch(`${seeder.httpUrl}/health`)).json()) as {
        storedEvents: number;
      };
      expect(health.storedEvents).toBeGreaterThanOrEqual(2);
    }).toPass({ timeout: 10_000 });

    await ctx1.close();
    await ctx2.close();
    await ctx3.close();

    const ctx4 = await browser.newContext();
    const tab4 = await ctx4.newPage();
    try {
      await tab4.goto(appUrl);
      const tab4Root = tab4
        .getByTestId("post-card")
        .filter({ hasText: "Post sent while seeder is DEAD #resilient" })
        .filter({ hasNotText: "Reply over pure WebRTC mesh!" })
        .first();
      await expect(tab4Root).toBeVisible();
      const tab4RootId = await tab4Root.getAttribute("data-entity-id");
      const tab4RootById = tab4.locator(
        `[data-testid="post-card"][data-entity-id="${tab4RootId}"]`,
      );
      await tab4RootById.click();
      await expect(
        tab4RootById.getByTestId("reply-card").first(),
      ).toContainText("Reply over pure WebRTC mesh!");
    } finally {
      await ctx4.close();
    }
  } finally {
    await ctx1.close().catch(() => {});
    await ctx2.close().catch(() => {});
    await ctx3.close().catch(() => {});
    await seeder.kill();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("P1-E3: Offline-first reload (< 100ms local render) & queued writes sync on reconnect", async ({
  browser,
}) => {
  const port = await getFreePort();
  const seeder = await startSeederProcess({ port, dbPath: ":memory:" });

  const ctx1 = await browser.newContext();
  const ctx2 = await browser.newContext();
  const tab1 = await ctx1.newPage();
  const tab2 = await ctx2.newPage();

  try {
    const appUrl = `${appServer.url}/?relay=${encodeURIComponent(seeder.wsUrl)}`;
    await Promise.all([tab1.goto(appUrl), tab2.goto(appUrl)]);
    await expect(tab1.getByTestId("hud-ws-relays")).toHaveText("1");
    await expect(tab2.getByTestId("hud-ws-relays")).toHaveText("1");

    await tab1.getByTestId("composer-input").fill("Cached online post");
    await tab1.getByTestId("composer-submit").click();
    await expect(tab2.getByTestId("post-card").first()).toContainText(
      "Cached online post",
    );

    await tab1.evaluate(() => {
      window.__taiinet?.client.setOffline(true);
    });
    await expect(tab1.getByTestId("hud-ws-relays")).toHaveText("0");

    await tab1.goto(`${appServer.url}/?relay=ws://127.0.0.1:1`);
    await expect(tab1.getByTestId("post-card").first()).toContainText(
      "Cached online post",
    );
    const coldRenderMs = await tab1.evaluate(() =>
      window.__taiinet?.getRenderLatencyMs(),
    );
    expect(coldRenderMs).not.toBeNull();
    expect(coldRenderMs!).toBeLessThan(100);

    await tab1.getByTestId("composer-input").fill("Offline queued post 1");
    await tab1.getByTestId("composer-submit").click();
    await tab1.getByTestId("composer-input").fill("Offline queued post 2");
    await tab1.getByTestId("composer-submit").click();

    await expect(tab1.getByTestId("post-card")).toHaveCount(3);
    await expect(tab2.getByTestId("post-card")).toHaveCount(1);

    await tab1.evaluate((wsUrl) => {
      window.__taiinet?.client.getMesh().addRelay(wsUrl);
    }, seeder.wsUrl);

    await expect(tab2.getByTestId("post-card")).toHaveCount(3, {
      timeout: 10_000,
    });
    await expect(tab2.getByTestId("feed-list")).toContainText(
      "Offline queued post 1",
    );
    await expect(tab2.getByTestId("feed-list")).toContainText(
      "Offline queued post 2",
    );
  } finally {
    await ctx1.close();
    await ctx2.close();
    await seeder.kill();
  }
});

test("P1-E4: Forced NAT block — WebRTC blocked on Tab 2 falls back to WebSocket within 5s", async ({
  browser,
}) => {
  const port = await getFreePort();
  const seeder = await startSeederProcess({ port, dbPath: ":memory:" });

  const ctx1 = await browser.newContext();
  const ctx2 = await browser.newContext();

  await ctx2.addInitScript(() => {
    const OrigPC = window.RTCPeerConnection;
    class BlockedNatRTCPeerConnection extends OrigPC {
      override addIceCandidate(): Promise<void> {
        return Promise.resolve();
      }
      override set onicecandidate(
        _fn: ((this: RTCPeerConnection, ev: RTCPeerConnectionIceEvent) => any) | null,
      ) {}
    }
    window.RTCPeerConnection = BlockedNatRTCPeerConnection as unknown as typeof RTCPeerConnection;
  });

  const tab1 = await ctx1.newPage();
  const tab2 = await ctx2.newPage();

  try {
    const t0 = Date.now();
    await tab1.goto(
      `${appServer.url}/?relay=${encodeURIComponent(seeder.wsUrl)}&iceTimeoutMs=1500`,
    );
    await tab2.goto(
      `${appServer.url}/?relay=${encodeURIComponent(seeder.wsUrl)}&iceTimeoutMs=1500`,
    );

    await expect(tab2.getByTestId("hud-nat-fallback")).toBeVisible({
      timeout: 5000,
    });
    expect(Date.now() - t0).toBeLessThan(5000);
    await expect(tab2.getByTestId("hud-webrtc-peers")).toHaveText("0");
    await expect(tab2.getByTestId("hud-ws-relays")).toHaveText("1");

    await tab2
      .getByTestId("composer-input")
      .fill("Message from NAT-blocked Tab 2");
    await tab2.getByTestId("composer-submit").click();
    await expect(tab1.getByTestId("post-card").first()).toContainText(
      "Message from NAT-blocked Tab 2",
    );

    await tab1
      .getByTestId("composer-input")
      .fill("Reply from WebRTC-capable Tab 1");
    await tab1.getByTestId("composer-submit").click();
    await expect(tab2.getByTestId("post-card").first()).toContainText(
      "Reply from WebRTC-capable Tab 1",
    );
  } finally {
    await ctx1.close();
    await ctx2.close();
    await seeder.kill();
  }
});

test("P1-E5: Omission validation in browser — raw >280-char post and forged-author post rejected on all honest tabs", async ({
  browser,
}) => {
  const port = await getFreePort();
  const seeder = await startSeederProcess({ port, dbPath: ":memory:" });

  const ctx1 = await browser.newContext();
  const ctx2 = await browser.newContext();
  const tab1 = await ctx1.newPage();
  const tab2 = await ctx2.newPage();

  try {
    const appUrl = `${appServer.url}/?relay=${encodeURIComponent(seeder.wsUrl)}`;
    await Promise.all([tab1.goto(appUrl), tab2.goto(appUrl)]);
    await expect(tab1.getByTestId("hud-ws-relays")).toHaveText("1");
    await expect(tab2.getByTestId("hud-ws-relays")).toHaveText("1");

    const result = await tab1.evaluate(async () => {
      const api = window.__taiinet!;
      const { oversized, forgedAuthor } = api.createForgedAndOversizedEvents();
      const acceptedOversized = await api.injectRawEvent(oversized);
      const acceptedForged = await api.injectRawEvent(forgedAuthor);
      return { acceptedOversized, acceptedForged };
    });

    expect(result.acceptedOversized).toBe(false);
    expect(result.acceptedForged).toBe(false);

    await tab2.waitForTimeout(400);

    await expect(tab1.getByTestId("post-card")).toHaveCount(0);
    await expect(tab2.getByTestId("post-card")).toHaveCount(0);
    const droppedOnTab2 = Number(
      await tab2.getByTestId("hud-dropped-invalid").textContent(),
    );
    expect(droppedOnTab2).toBeGreaterThanOrEqual(2);
  } finally {
    await ctx1.close();
    await ctx2.close();
    await seeder.kill();
  }
});

test("P1-E6: Unique handles, profile avatar & post file/image embeds, and Hosting & Nodes panel", async ({
  browser,
}) => {
  const port = await getFreePort();
  const seeder = await startSeederProcess({ port, dbPath: ":memory:" });

  const ctx1 = await browser.newContext();
  const ctx2 = await browser.newContext();
  const tab1 = await ctx1.newPage();
  const tab2 = await ctx2.newPage();

  // 1x1 PNG buffer for avatar & image upload tests
  const tinyPng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  );

  try {
    const appUrl = `${appServer.url}/?relay=${encodeURIComponent(seeder.wsUrl)}`;
    await Promise.all([tab1.goto(appUrl), tab2.goto(appUrl)]);
    await expect(tab1.getByTestId("hud-ws-relays")).toHaveText("1");
    await expect(tab2.getByTestId("hud-ws-relays")).toHaveText("1");

    // Verify raw debugging buttons are removed from main timeline UI
    await expect(tab1.getByTestId("toggle-mesh-only")).toHaveCount(0);

    // Tab 1 claims @taiiwo and uploads an avatar
    await tab1.getByTestId("btn-edit-profile").click();
    await tab1.getByTestId("input-avatar-file").setInputFiles({
      name: "avatar.png",
      mimeType: "image/png",
      buffer: tinyPng,
    });
    await tab1.getByTestId("input-display-name").fill("Taiiwo Original");
    await tab1.getByTestId("input-handle").fill("taiiwo");
    await tab1.getByTestId("btn-save-profile").click();
    await expect(tab1.getByTestId("profile-handle")).toHaveText("@taiiwo");

    // Wait for handle claim to sync to Tab 2, then Tab 2 tries to claim @taiiwo -> rejected!
    await tab2.waitForTimeout(300);
    await tab2.getByTestId("btn-edit-profile").click();
    await tab2.getByTestId("input-display-name").fill("Impostor");
    await tab2.getByTestId("input-handle").fill("taiiwo");
    await tab2.getByTestId("btn-save-profile").click();
    await expect(tab2.getByTestId("profile-error")).toContainText(
      '"@taiiwo" is already in use',
    );

    // Tab 2 picks an available handle -> succeeds
    await tab2.getByTestId("input-handle").fill("taiiwo_friend");
    await tab2.getByTestId("btn-save-profile").click();
    await expect(tab2.getByTestId("profile-handle")).toHaveText("@taiiwo_friend");

    // Tab 1 posts an image + text file attachment -> Tab 2 renders both via native blob sync!
    await tab1.getByTestId("input-post-files").setInputFiles([
      { name: "photo.png", mimeType: "image/png", buffer: tinyPng },
      {
        name: "notes.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("Decentralized file attachment!"),
      },
    ]);
    await tab1.getByTestId("composer-input").fill("Check out this image and file!");
    await tab1.getByTestId("composer-submit").click();

    await expect(tab2.getByTestId("post-image-attachment").first()).toBeVisible({
      timeout: 10_000,
    });
    await expect(tab2.getByTestId("post-file-attachment").first()).toContainText(
      "notes.txt",
    );
    await expect(tab2.getByTestId("avatar-image").first()).toBeVisible();

    // Open Hosting & Nodes section -> pin a topic -> verify systemd command updates with identity & topic
    await tab1.getByTestId("nav-hosting").click();
    await expect(tab1.getByTestId("hosting-panel")).toBeVisible();
    await tab1.getByTestId("input-pin-tag").fill("rust");
    await tab1.getByTestId("btn-add-pin-tag").click();
    await expect(tab1.getByTestId("systemd-command")).toContainText(
      "setup-systemd --install --pin-identity",
    );
    await expect(tab1.getByTestId("systemd-command")).toContainText(
      "--pin idx:posts:tags:rust",
    );
  } finally {
    await ctx1.close();
    await ctx2.close();
    await seeder.kill();
  }
});

test("P1-E7: Zero-config Vercel /api/taiinet serverless adapter syncs 2 tabs & files with no external relay", async ({
  browser,
}) => {
  const ctx1 = await browser.newContext();
  const ctx2 = await browser.newContext();
  const tab1 = await ctx1.newPage();
  const tab2 = await ctx2.newPage();

  try {
    // Open root URL with NO ?relay= parameter -> automatically connects to `/api/taiinet`!
    await Promise.all([tab1.goto(appServer.url), tab2.goto(appServer.url)]);
    await expect(tab1.getByTestId("hud-ws-relays")).toHaveText("1", {
      timeout: 10_000,
    });
    await expect(tab2.getByTestId("hud-ws-relays")).toHaveText("1", {
      timeout: 10_000,
    });

    await tab1
      .getByTestId("composer-input")
      .fill("Zero-config Vercel rolling-window post!");
    await tab1.getByTestId("composer-submit").click();

    await expect(tab2.getByTestId("feed-list")).toContainText(
      "Zero-config Vercel rolling-window post!",
      { timeout: 10_000 },
    );

    // Check Hosting & Nodes shows the serverless rolling cache backend
    await tab1.getByTestId("nav-hosting").click();
    await expect(tab1.getByTestId("seeder-list")).toContainText("/api/taiinet");
    await expect(tab1.getByTestId("seeder-list")).toContainText(
      "Serverless rolling cache",
    );
  } finally {
    await ctx1.close();
    await ctx2.close();
  }
});

test("P1-E8: Pure P2P cold-incognito sync — zero server persistence; reopening primary tab streams profile & posts to waiting incognito tab without refresh", async ({
  browser,
}) => {
  const port = await getFreePort();
  // Relay-only signaler with ZERO persistence (`pins: []`)!
  const signaler = await startSeederProcess({
    port,
    dbPath: ":memory:",
    pins: [],
  });

  const primaryCtx = await browser.newContext();
  const incogCtx = await browser.newContext();

  try {
    const appUrl = `${appServer.url}/?relay=${encodeURIComponent(signaler.wsUrl)}`;

    // 1. Primary browser registers display name, handle & posts, then CLOSES completely
    const primaryTab1 = await primaryCtx.newPage();
    await primaryTab1.goto(appUrl);
    await expect(primaryTab1.getByTestId("hud-ws-relays")).toHaveText("1");

    await primaryTab1.getByTestId("btn-edit-profile").click();
    await primaryTab1.getByTestId("input-display-name").fill("Taiiwo Primary");
    await primaryTab1.getByTestId("input-handle").fill("taiiwo_live");
    await primaryTab1.getByTestId("btn-save-profile").click();
    await expect(primaryTab1.getByTestId("profile-handle")).toHaveText(
      "@taiiwo_live",
    );

    await primaryTab1
      .getByTestId("composer-input")
      .fill("Stored only in my browser until I come back online");
    await primaryTab1.getByTestId("composer-submit").click();
    await expect(primaryTab1.getByTestId("post-card")).toHaveCount(1);

    await primaryTab1.close();

    // 2. Incognito tab opens while primary is closed -> sees 0 posts (zero server storage!)
    const incogTab = await incogCtx.newPage();
    await incogTab.goto(appUrl);
    await expect(incogTab.getByTestId("hud-ws-relays")).toHaveText("1");
    await incogTab.waitForTimeout(400);
    await expect(incogTab.getByTestId("post-card")).toHaveCount(0);

    // 3. Reopen primary tab -> WITHOUT refreshing incognito, profile + post stream automatically over WebRTC!
    const primaryTab2 = await primaryCtx.newPage();
    await primaryTab2.goto(appUrl);
    await expect(primaryTab2.getByTestId("post-card")).toHaveCount(1);

    await expect(incogTab.getByTestId("hud-webrtc-peers")).toHaveText("1", {
      timeout: 10_000,
    });
    await expect(incogTab.getByTestId("post-card").first()).toContainText(
      "Stored only in my browser until I come back online",
      { timeout: 10_000 },
    );
    await expect(incogTab.getByTestId("post-card").first()).toContainText(
      "Taiiwo Primary",
      { timeout: 10_000 },
    );
    await expect(incogTab.getByTestId("post-card").first()).toContainText(
      "@taiiwo_live",
      { timeout: 10_000 },
    );
    // And no false NAT fallback warning!
    await expect(incogTab.getByTestId("hud-nat-fallback")).toHaveCount(0);
  } finally {
    await primaryCtx.close();
    await incogCtx.close();
    await signaler.kill();
  }
});

test("P1-E9: Live search, inline video attachment playback, and 1-click Bluesky/Mastodon import modal", async ({
  browser,
}) => {
  const port = await getFreePort();
  const seeder = await startSeederProcess({ port, dbPath: ":memory:" });

  const ctx1 = await browser.newContext();
  const ctx2 = await browser.newContext();
  const tab1 = await ctx1.newPage();
  const tab2 = await ctx2.newPage();

  // Minimal valid ftyp+moov MP4 header bytes for video/mp4 attachment pipeline verification
  const miniMp4 = Buffer.from(
    "00000018667479706d703432000000006d70343269736f6d000000086d646174",
    "hex",
  );

  try {
    const appUrl = `${appServer.url}/?relay=${encodeURIComponent(seeder.wsUrl)}`;
    await Promise.all([tab1.goto(appUrl), tab2.goto(appUrl)]);
    await expect(tab1.getByTestId("hud-ws-relays")).toHaveText("1");
    await expect(tab2.getByTestId("hud-ws-relays")).toHaveText("1");

    // Set Alice's profile
    await tab1.getByTestId("btn-edit-profile").click();
    await tab1.getByTestId("input-display-name").fill("Zara Video");
    await tab1.getByTestId("input-handle").fill("zara_vid");
    await tab1.getByTestId("btn-save-profile").click();

    // Publish a text post and a video post
    await tab1
      .getByTestId("composer-input")
      .fill("Exploring decentralized search engines #searchtest");
    await tab1.getByTestId("composer-submit").click();

    await tab1.getByTestId("input-post-files").setInputFiles({
      name: "mesh-demo.mp4",
      mimeType: "video/mp4",
      buffer: miniMp4,
    });
    await tab1.getByTestId("composer-input").fill("Streaming a video clip over TaiiNet #video");
    await tab1.getByTestId("composer-submit").click();

    // Tab 2 receives both posts + renders inline <video> player
    await expect(tab2.getByTestId("post-card")).toHaveCount(2, { timeout: 10_000 });
    await expect(tab2.getByTestId("post-video-attachment").first()).toBeVisible({
      timeout: 10_000,
    });

    // Live Search on Tab 2: filter by keyword -> narrows to 1 post
    await tab2.getByTestId("search-input").fill("decentralized search");
    await expect(tab2.getByTestId("post-card")).toHaveCount(1);
    await expect(tab2.getByTestId("post-card").first()).toContainText(
      "Exploring decentralized search engines",
    );

    // Search by @handle -> shows Matching Accounts & filters posts
    await tab2.getByTestId("search-input").fill("@zara_vid");
    await expect(tab2.getByTestId("search-matching-users")).toContainText("Zara Video");
    await expect(tab2.getByTestId("post-card")).toHaveCount(2);

    // Clear search
    await tab2.getByTestId("btn-clear-search").click();
    await expect(tab2.getByTestId("post-card")).toHaveCount(2);

    // Verify 1-click Social Import modal (Bluesky/Mastodon) replaced manual Twitter export
    await expect(tab1.getByTestId("btn-import-tweets")).toHaveCount(0);
    await tab1.getByTestId("btn-import-social").click();
    await expect(tab1.getByTestId("social-import-modal")).toBeVisible();
    await expect(tab1.getByTestId("tab-import-bluesky")).toBeVisible();
    await expect(tab1.getByTestId("tab-import-mastodon")).toBeVisible();
  } finally {
    await ctx1.close();
    await ctx2.close();
    await seeder.kill();
  }
});

test("P1-E10: Peer-assisted WebRTC signaling (PEX) — A and C negotiate a direct WebRTC link through B with zero shared signaller, survive closing B, and stream posts + images", async ({
  browser,
}) => {
  const port1 = await getFreePort();
  const port2 = await getFreePort();
  // Two completely separate relay-only signalers (ZERO storage!)
  const sig1 = await startSeederProcess({ port: port1, dbPath: ":memory:", pins: [] });
  const sig2 = await startSeederProcess({ port: port2, dbPath: ":memory:", pins: [] });

  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const ctxC = await browser.newContext();
  const tabA = await ctxA.newPage();
  const tabB = await ctxB.newPage();
  const tabC = await ctxC.newPage();

  const tinyPng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  );

  try {
    // Tab A ONLY knows Signaler 1; Tab C ONLY knows Signaler 2; Tab B bridges both initially
    await tabA.goto(`${appServer.url}/?relay=${encodeURIComponent(sig1.wsUrl)}`);
    await tabB.goto(
      `${appServer.url}/?relay=${encodeURIComponent(`${sig1.wsUrl},${sig2.wsUrl}`)}`,
    );
    await tabC.goto(`${appServer.url}/?relay=${encodeURIComponent(sig2.wsUrl)}`);

    // Wait for Tab B to bridge A and C -> PEX introduces A & C -> A & C negotiate direct WebRTC THROUGH Tab B!
    await expect(async () => {
      const pA = Number(await tabA.getByTestId("hud-webrtc-peers").textContent());
      const pB = Number(await tabB.getByTestId("hud-webrtc-peers").textContent());
      const pC = Number(await tabC.getByTestId("hud-webrtc-peers").textContent());
      expect(pA).toBeGreaterThanOrEqual(2);
      expect(pB).toBeGreaterThanOrEqual(2);
      expect(pC).toBeGreaterThanOrEqual(2);
    }).toPass({ timeout: 15_000 });

    // Kill BOTH signalers AND close the bridge Tab B!
    await sig1.kill();
    await sig2.kill();
    await ctxB.close();

    // Verify A and C are still directly connected via their PEX-negotiated WebRTC link (0 relays!)
    await expect(tabA.getByTestId("hud-ws-relays")).toHaveText("0");
    await expect(tabC.getByTestId("hud-ws-relays")).toHaveText("0");
    await expect(tabA.getByTestId("hud-webrtc-peers")).toHaveText("1");
    await expect(tabC.getByTestId("hud-webrtc-peers")).toHaveText("1");

    // Tab A posts text + image -> Tab C receives BOTH directly over the self-healed WebRTC link!
    await tabA.getByTestId("input-post-files").setInputFiles({
      name: "pex-photo.png",
      mimeType: "image/png",
      buffer: tinyPng,
    });
    await tabA
      .getByTestId("composer-input")
      .fill("Direct A->C after B closed and all signalers died!");
    await tabA.getByTestId("composer-submit").click();

    await expect(tabC.getByTestId("post-card").first()).toContainText(
      "Direct A->C after B closed and all signalers died!",
      { timeout: 10_000 },
    );
    await expect(tabC.getByTestId("post-image-attachment").first()).toBeVisible({
      timeout: 10_000,
    });
  } finally {
    await ctxA.close().catch(() => {});
    await ctxB.close().catch(() => {});
    await ctxC.close().catch(() => {});
    await sig1.kill();
    await sig2.kill();
  }
});

test("P1-E11: Landing hero, Architecture manifesto, and Agent Skills hub with cross-harness install commands", async ({
  browser,
}) => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();

  try {
    await page.goto(appServer.url);

    // Default live network view shows the concise landing manifesto hero above the live feed
    await expect(page.getByTestId("landing-hero")).toBeVisible();
    await expect(page.getByTestId("landing-hero")).toContainText(
      "This page is the database",
    );

    // Navigate to Architecture & Vision manifesto & verify syntax-highlighted SDK snippet
    await page.getByTestId("nav-architecture").click();
    await expect(page.getByTestId("architecture-panel")).toBeVisible();
    await expect(page.getByTestId("architecture-panel")).toContainText(
      "Democratic App Architecture",
    );
    await expect(page.getByTestId("architecture-panel")).toContainText(
      "Self-Healing Daisy-Chained Mesh",
    );
    await expect(page.getByTestId("architecture-sdk-code")).toBeVisible();

    // Navigate to Developer Documentation, switch chapters, and verify diagrams + code blocks
    await page.getByTestId("nav-docs").click();
    await expect(page.getByTestId("docs-panel")).toBeVisible();
    await expect(page.getByTestId("docs-quickstart-code")).toBeVisible();
    await page.getByTestId("docs-nav-encrypted-spaces").click();
    await expect(page.getByTestId("docs-content")).toContainText(
      "Zero-metadata private servers",
    );
    await page.getByTestId("docs-nav-mesh-media").click();
    await expect(page.getByTestId("docs-content")).toContainText(
      "Daisy-chain live streaming",
    );

    // Navigate to Agent Skills hub and verify cross-harness install commands
    await page.getByTestId("nav-skills").click();
    await expect(page.getByTestId("skills-panel")).toBeVisible();
    await expect(page.getByTestId("skill-install-command")).toContainText(
      "npx skills add Taiiwo/TaiiNet",
    );

    await page.getByTestId("skill-harness-claude").click();
    await expect(page.getByTestId("skill-install-command")).toContainText(
      "-a claude-code",
    );

    await page.getByTestId("skill-harness-powershell").click();
    await expect(page.getByTestId("skill-install-command")).toContainText(
      "skills/install.ps1",
    );

    await expect(
      page.getByTestId("skill-card-taiinet-replace-persistence"),
    ).toBeVisible();
    await expect(
      page.getByTestId("skill-card-taiinet-p2p-asset-distribution"),
    ).toBeVisible();

    // Return cleanly to Live Network feed
    await page.getByTestId("nav-live-network").click();
    await expect(page.getByTestId("feed-list")).toBeVisible();
  } finally {
    await ctx.close();
  }
});

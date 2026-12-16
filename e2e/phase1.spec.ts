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
    await tab2.getByTestId("btn-reply").first().click();
    await tab2.getByTestId("composer-input").fill("Welcome to the mesh!");
    await tab2.getByTestId("composer-submit").click();

    await expect(tab1.getByTestId("like-count").first()).toHaveText("1");
    await expect(tab1.getByTestId("repost-count").first()).toHaveText("1");
    await expect(tab1.getByTestId("reply-card").first()).toContainText(
      "Welcome to the mesh!",
    );

    await tab2.getByRole("button", { name: "#taiinet" }).first().click();
    await expect(tab2.getByTestId("active-tag-heading")).toHaveText("#taiinet");
    await expect(tab2.getByTestId("post-card").first()).toContainText(
      "Hello decentralized world #taiinet",
    );

    await tab1.getByTestId("btn-delete-post").first().click();
    await expect(tab1.getByTestId("post-card")).toHaveCount(0);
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
      .getByTestId("composer-input")
      .fill("Reply over pure WebRTC mesh!");
    await tab2.getByTestId("composer-submit").click();

    await expect(tab3.getByTestId("reply-card").first()).toContainText(
      "Reply over pure WebRTC mesh!",
    );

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
      await expect(tab4.getByTestId("post-card").first()).toContainText(
        "Post sent while seeder is DEAD #resilient",
      );
      await expect(tab4.getByTestId("reply-card").first()).toContainText(
        "Reply over pure WebRTC mesh!",
      );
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

test("P1-E9: Import My Tweets — parses Twitter tweets.js archive + media, syncs to peers, and skips duplicates on re-import", async ({
  browser,
}) => {
  const port = await getFreePort();
  const seeder = await startSeederProcess({ port, dbPath: ":memory:" });

  const ctx1 = await browser.newContext();
  const ctx2 = await browser.newContext();
  const tab1 = await ctx1.newPage();
  const tab2 = await ctx2.newPage();

  const tinyPng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  );

  const sampleTweetsJs = `window.YTD.tweets.part0 = [
    {
      "tweet": {
        "id_str": "100001",
        "full_text": "Moving my timeline off Twitter &amp; onto #taiinet!",
        "created_at": "Wed Dec 10 12:00:00 +0000 2025",
        "entities": { "hashtags": [{ "text": "taiinet" }] }
      }
    },
    {
      "tweet": {
        "id_str": "100002",
        "full_text": "Check out this archived photo #p2p",
        "created_at": "Thu Dec 11 15:30:00 +0000 2025",
        "entities": { "hashtags": [{ "text": "p2p" }] }
      }
    },
    {
      "tweet": {
        "id_str": "100003",
        "full_text": "RT @someone: this retweet should be filtered out by default",
        "created_at": "Fri Dec 12 09:00:00 +0000 2025"
      }
    }
  ]`;

  try {
    const appUrl = `${appServer.url}/?relay=${encodeURIComponent(seeder.wsUrl)}`;
    await Promise.all([tab1.goto(appUrl), tab2.goto(appUrl)]);
    await expect(tab1.getByTestId("hud-ws-relays")).toHaveText("1");
    await expect(tab2.getByTestId("hud-ws-relays")).toHaveText("1");

    // Open Import My Tweets modal
    await tab1.getByTestId("btn-import-tweets").click();
    await expect(tab1.getByTestId("tweet-import-modal")).toBeVisible();

    // Load tweets.js + matching archive media file `100002-photo.png`
    await tab1.getByTestId("input-twitter-archive").setInputFiles({
      name: "tweets.js",
      mimeType: "application/javascript",
      buffer: Buffer.from(sampleTweetsJs),
    });
    await tab1.getByTestId("input-twitter-media").setInputFiles({
      name: "100002-photo.png",
      mimeType: "image/png",
      buffer: tinyPng,
    });

    // Retweet filtered out -> 2 ready tweets
    await expect(tab1.getByTestId("import-ready-count")).toHaveText("2");
    await tab1.getByTestId("btn-confirm-import").click();
    await expect(tab1.getByTestId("import-progress")).toContainText(
      "Imported 2 posts · 1 media blobs",
    );

    // Re-clicking import skips both as duplicates!
    await tab1.getByTestId("btn-confirm-import").click();
    await expect(tab1.getByTestId("import-progress")).toContainText(
      "Imported 0 posts · 2 duplicates skipped",
    );

    // Close modal and verify both tweets + HTML entity decode + media synced to Tab 2!
    await tab1.getByRole("button", { name: "Done" }).click();
    await expect(tab2.getByTestId("feed-list")).toContainText(
      "Moving my timeline off Twitter & onto #taiinet!",
      { timeout: 10_000 },
    );
    await expect(tab2.getByTestId("feed-list")).toContainText(
      "Check out this archived photo #p2p",
    );
    await expect(tab2.getByTestId("post-image-attachment").first()).toBeVisible({
      timeout: 10_000,
    });
  } finally {
    await ctx1.close();
    await ctx2.close();
    await seeder.kill();
  }
});

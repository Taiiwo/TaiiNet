import { expect, test } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import http from "node:http";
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

async function startNextAppServer(): Promise<{
  url: string;
  close: () => Promise<void>;
}> {
  const port = await getFreePort();
  const proc = spawn(
    "bunx",
    ["next", "start", "-H", "127.0.0.1", "-p", String(port)],
    {
      cwd: MICROBLOG_DIR,
      stdio: ["ignore", "pipe", "pipe"],
      shell: process.platform === "win32",
    },
  );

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
        spawn("taskkill", ["/pid", String(proc.pid), "/t", "/f"], {
          stdio: "ignore",
        });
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

async function startSeederProcess(opts: { port: number; dbPath: string }) {
  const proc: ChildProcess = spawn(
    "bun",
    [
      CLI_PATH,
      "serve",
      "--host",
      "127.0.0.1",
      "--port",
      String(opts.port),
      "--db",
      opts.dbPath,
      "--pin",
      "all",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );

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
    wsUrl,
    httpUrl,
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

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

let appServer: { url: string; close: () => Promise<void> };

test.beforeAll(async () => {
  appServer = await startNextAppServer();
});

test.afterAll(async () => {
  await appServer.close();
});

test("P2-E1: Public Server discovery, Multimodal Channels (Chat/Forum/Kanban/Files), Auto-Threads visibility toggles, & Server Persistence command", async ({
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

    // Alice creates a Public Server
    await tab1.getByTestId("nav-browse-servers").click();
    await tab1.getByTestId("input-server-name").fill("TaiiNet Builders");
    await tab1.getByTestId("input-server-desc").fill("Multimodal P2P Guild");
    await tab1.getByTestId("btn-create-server-submit").click();
    await expect(tab1.getByTestId("server-title")).toHaveText(
      "TaiiNet Builders",
    );

    // Bob discovers "TaiiNet Builders" in Browse Servers and joins
    await tab2.getByTestId("nav-browse-servers").click();
    await expect(tab2.getByTestId("public-server-list")).toContainText(
      "TaiiNet Builders",
      { timeout: 10_000 },
    );
    await tab2
      .getByTestId("public-server-card")
      .filter({ hasText: "TaiiNet Builders" })
      .getByRole("button", { name: "Join Server" })
      .click();
    await expect(tab2.getByTestId("server-title")).toHaveText(
      "TaiiNet Builders",
    );

    // Alice sends a message with an image attachment in #general
    await tab1.getByTestId("input-channel-files").setInputFiles({
      name: "blueprint.png",
      mimeType: "image/png",
      buffer: TINY_PNG,
    });
    await tab1
      .getByTestId("input-channel-message")
      .fill("Build multimodal channels v0.2");
    await tab1.getByTestId("btn-send-channel-message").click();

    await expect(tab2.getByTestId("channel-chat-view")).toContainText(
      "Build multimodal channels v0.2",
      { timeout: 10_000 },
    );

    // Bob replies -> automatically spawns a Thread!
    await tab2.getByTestId("btn-reply-channel-msg").first().click();
    await expect(tab2.getByTestId("thread-drawer")).toBeVisible();
    await tab2
      .getByTestId("input-thread-reply")
      .fill("Count me in for the Kanban view!");
    await tab2.getByTestId("btn-send-thread-reply").click();

    // Thread reply shows inline in channel history by default ("all")
    await expect(tab1.getByTestId("channel-chat-view")).toContainText(
      "Count me in for the Kanban view!",
      { timeout: 10_000 },
    );

    // Toggle channel thread visibility to "hidden" -> reply disappears from inline history
    await tab2.getByTestId("select-thread-visibility").selectOption("hidden");
    await expect(tab2.getByTestId("channel-chat-view")).not.toContainText(
      "Count me in for the Kanban view!",
    );

    // Toggle to "joined" -> reappears because Bob posted in that thread (auto-joined!)
    await tab2.getByTestId("select-thread-visibility").selectOption("joined");
    await expect(tab2.getByTestId("channel-chat-view")).toContainText(
      "Count me in for the Kanban view!",
    );

    // Multimodal switch 1: Forum View shows the topic card with 1 reply
    await tab1.getByTestId("view-mode-forum").click();
    await expect(tab1.getByTestId("channel-forum-view")).toContainText(
      "Build multimodal channels v0.2",
    );
    await expect(tab1.getByTestId("forum-topic-card").first()).toContainText(
      "1 replies",
    );

    // Multimodal switch 2: Kanban View — Alice moves card from Backlog -> In Progress -> Bob sees live!
    await tab1.getByTestId("view-mode-kanban").click();
    await tab2.getByTestId("view-mode-kanban").click();
    await expect(tab1.getByTestId("kanban-col-Backlog")).toContainText(
      "Build multimodal channels v0.2",
    );
    await tab1.getByTestId("btn-kanban-move-right").first().click();
    await expect(tab2.getByTestId("kanban-col-In Progress")).toContainText(
      "Build multimodal channels v0.2",
      { timeout: 10_000 },
    );

    // Multimodal switch 3: Filesystem View shows blueprint.png!
    await tab2.getByTestId("view-mode-files").click();
    await expect(tab2.getByTestId("filesystem-entry").first()).toContainText(
      "blueprint.png",
    );

    // Server Persistence command check
    await tab1.getByTestId("btn-open-server-persist").click();
    await expect(tab1.getByTestId("server-systemd-command")).toContainText(
      "setup-systemd --install --pin-space",
    );
  } finally {
    await ctx1.close();
    await ctx2.close();
    await seeder.kill();
  }
});

test("P2-E2: Private E2EE Server — hidden from public Browse, invite token without pre-join history blocks Epoch 0 decryption", async ({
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

    // Alice creates a PRIVATE E2EE Server
    await tab1.getByTestId("nav-browse-servers").click();
    await tab1.getByTestId("btn-visibility-private").click();
    await tab1.getByTestId("input-server-name").fill("Ghost Syndicate");
    await tab1.getByTestId("btn-create-server-submit").click();
    await expect(tab1.getByTestId("server-title")).toHaveText(
      "Ghost Syndicate",
    );

    // Verify Private Server is NOT listed in Bob's public directory
    await tab2.getByTestId("nav-browse-servers").click();
    await tab2.waitForTimeout(300);
    await expect(tab2.getByTestId("browse-servers-panel")).not.toContainText(
      "Ghost Syndicate",
    );

    // Alice sends a pre-join secret in Epoch 0
    await tab1
      .getByTestId("input-channel-message")
      .fill("EPOCH_0_PREJOIN_SECRET");
    await tab1.getByTestId("btn-send-channel-message").click();
    await expect(tab1.getByTestId("channel-chat-view")).toContainText(
      "EPOCH_0_PREJOIN_SECRET",
    );

    // Alice generates a Private Invite WITHOUT pre-join history (rotates epoch 0 -> 1!)
    await tab1.getByTestId("btn-server-settings").click();
    await tab1.getByTestId("settings-tab-invites").click();
    await tab1.getByTestId("checkbox-invite-history").uncheck();
    await tab1.getByTestId("btn-generate-invite").click();
    const token = (
      await tab1.getByTestId("generated-invite-token").textContent()
    )!.trim();
    expect(token.startsWith("taii-inv1:")).toBe(true);
    await tab1.getByTestId("btn-close-server-settings").click();

    // Alice posts a new Epoch-1 message
    await tab1
      .getByTestId("input-channel-message")
      .fill("EPOCH_1_WELCOME_BOB");
    await tab1.getByTestId("btn-send-channel-message").click();

    // Bob joins via invite token -> cannot decrypt Epoch 0, CAN decrypt Epoch 1!
    await tab2.getByTestId("input-invite-token").fill(token);
    await tab2.getByTestId("btn-join-invite-submit").click();
    await expect(tab2.getByTestId("server-workspace")).toContainText(
      "EPOCH_1_WELCOME_BOB",
      { timeout: 10_000 },
    );
    await expect(tab2.getByTestId("server-workspace")).not.toContainText(
      "EPOCH_0_PREJOIN_SECRET",
    );
  } finally {
    await ctx1.close();
    await ctx2.close();
    await seeder.kill();
  }
});

test("P2-E3: 1:1 E2EE DMs by @handle & Encrypted Group Chat with post-kick epoch rotation", async ({
  browser,
}) => {
  const port = await getFreePort();
  const seeder = await startSeederProcess({ port, dbPath: ":memory:" });

  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const ctxC = await browser.newContext();
  const tabA = await ctxA.newPage();
  const tabB = await ctxB.newPage();
  const tabC = await ctxC.newPage();

  try {
    const appUrl = `${appServer.url}/?relay=${encodeURIComponent(seeder.wsUrl)}`;
    await Promise.all([tabA.goto(appUrl), tabB.goto(appUrl), tabC.goto(appUrl)]);
    await expect(tabA.getByTestId("hud-ws-relays")).toHaveText("1");
    await expect(tabB.getByTestId("hud-ws-relays")).toHaveText("1");
    await expect(tabC.getByTestId("hud-ws-relays")).toHaveText("1");

    // Register verified handles
    for (const [tab, name, handle] of [
      [tabA, "Alice", "alice_dm"],
      [tabB, "Bob", "bob_dm"],
      [tabC, "Carol", "carol_dm"],
    ] as const) {
      await tab.getByTestId("btn-edit-profile").click();
      await tab.getByTestId("input-display-name").fill(name);
      await tab.getByTestId("input-handle").fill(handle);
      await tab.getByTestId("btn-save-profile").click();
    }

    await tabA.waitForTimeout(400);

    // Alice starts a 1:1 E2EE DM with @bob_dm + encrypted image
    await tabA.getByTestId("nav-messages").click();
    await tabA.getByTestId("input-dm-handle").fill("@bob_dm");
    await tabA.getByTestId("btn-start-dm").click();
    await tabA.getByTestId("input-dm-files").setInputFiles({
      name: "secret.png",
      mimeType: "image/png",
      buffer: TINY_PNG,
    });
    await tabA
      .getByTestId("input-dm-message")
      .fill("Whispering over X25519 + XChaCha20!");
    await tabA.getByTestId("btn-send-dm-message").click();

    // Bob sees unread notification badge on left rail, then opens DMs -> badge clears cleanly!
    await expect(tabB.getByTestId("rail-messages-unread-badge")).toBeVisible({
      timeout: 10_000,
    });
    await tabB.getByTestId("nav-messages").click();
    await expect(tabB.getByTestId("rail-messages-unread-badge")).toHaveCount(0);
    await expect(tabB.getByTestId("dm-item-alice_dm")).toBeVisible({
      timeout: 10_000,
    });
    await tabB.getByTestId("dm-item-alice_dm").click();
    await expect(tabB.getByTestId("dm-message-list")).toContainText(
      "Whispering over X25519 + XChaCha20!",
      { timeout: 10_000 },
    );
    await expect(tabB.getByTestId("dm-encrypted-image").first()).toBeVisible({
      timeout: 10_000,
    });

    // Alice creates an Encrypted Group Chat ("Core Ops") with @bob_dm and @carol_dm
    await tabA.getByTestId("btn-open-create-group").click();
    await tabA.getByTestId("input-group-name").fill("Core Ops");
    await tabA.getByTestId("input-group-members").fill("@bob_dm, @carol_dm");
    await tabA.getByTestId("btn-create-group-submit").click();
    await tabA.getByTestId("input-dm-message").fill("Epoch 0 group check-in");
    await tabA.getByTestId("btn-send-dm-message").click();

    // Both Bob and Carol automatically receive the Group Chat via encrypted inbox!
    await tabC.getByTestId("nav-messages").click();
    await expect(tabB.getByTestId("group-item-Core Ops")).toBeVisible({
      timeout: 10_000,
    });
    await expect(tabC.getByTestId("group-item-Core Ops")).toBeVisible({
      timeout: 10_000,
    });
    await tabB.getByTestId("group-item-Core Ops").click();
    await tabC.getByTestId("group-item-Core Ops").click();
    await expect(tabB.getByTestId("dm-message-list")).toContainText(
      "Epoch 0 group check-in",
      { timeout: 10_000 },
    );
    await expect(tabC.getByTestId("dm-message-list")).toContainText(
      "Epoch 0 group check-in",
      { timeout: 10_000 },
    );

    // Alice KICKS @bob_dm -> rotates epoch key (0 -> 1) and sends post-kick secret!
    await tabA.getByTestId("btn-toggle-group-members").click();
    await tabA.getByTestId("btn-kick-group-bob_dm").click();
    await tabA.waitForTimeout(300);
    await tabA
      .getByTestId("input-dm-message")
      .fill("EPOCH_1_CAROL_ONLY_SECRET");
    await tabA.getByTestId("btn-send-dm-message").click();

    // Carol receives & decrypts the Epoch-1 secret cleanly
    await expect(tabC.getByTestId("dm-message-list")).toContainText(
      "EPOCH_1_CAROL_ONLY_SECRET",
      { timeout: 10_000 },
    );
    // Kicked Bob CANNOT decrypt it and sees undecryptable epoch notice instead!
    await expect(tabB.getByTestId("dm-undecryptable-notice")).toBeVisible({
      timeout: 10_000,
    });
    await expect(tabB.getByTestId("dm-message-list")).not.toContainText(
      "EPOCH_1_CAROL_ONLY_SECRET",
    );
  } finally {
    await ctxA.close();
    await ctxB.close();
    await ctxC.close();
    await seeder.kill();
  }
});

test("P2-E4: Standalone Twitch-style Stage — auto-joins as Audience on Tune In, hides Start Stage form, live Stage Chat, Pause/Settings/Fullscreen, & Daisy-Chain Tree", async ({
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

    // Verify App Settings modal (Light/Dark theme & Font Size) + Import Posts is NOT in top header
    await expect(tab1.locator("header").getByTestId("btn-import-social")).toHaveCount(0);
    await expect(tab1.getByTestId("btn-import-social")).toBeVisible();
    await tab1.getByTestId("btn-app-settings").click();
    await expect(tab1.getByTestId("app-settings-modal")).toBeVisible();
    await tab1.getByTestId("btn-theme-light").click();
    await expect(tab1.locator("html")).toHaveAttribute("data-theme", "light");
    await tab1.getByTestId("btn-font-comfortable").click();
    await expect(tab1.locator("html")).toHaveAttribute("data-font-size", "comfortable");
    await tab1.getByTestId("btn-theme-dark").click();
    await tab1.getByTestId("btn-close-app-settings").click();

    // Alice starts a Public Global Stage -> immediately enters standalone view as Speaker!
    await tab1.getByTestId("nav-stages").click();
    await tab1
      .getByTestId("input-global-stage-title")
      .fill("Decentralized Townhall");
    await tab1.getByTestId("btn-start-global-stage").click();
    await expect(tab1.getByTestId("stage-room-panel")).toBeVisible();
    // Start Stage dialogue is GONE in standalone mode!
    await expect(tab1.getByTestId("input-global-stage-title")).toHaveCount(0);

    // Bob discovers the live Global Stage and clicks Tune In -> auto-joins directly as Audience!
    await tab2.getByTestId("nav-stages").click();
    await expect(tab2.getByTestId("global-stages-list")).toContainText(
      "Decentralized Townhall",
      { timeout: 10_000 },
    );
    await tab2
      .getByTestId("global-stage-card")
      .filter({ hasText: "Decentralized Townhall" })
      .getByRole("button", { name: "Tune In" })
      .click();
    await expect(tab2.getByTestId("stage-room-panel")).toBeVisible();
    await expect(tab2.getByTestId("input-global-stage-title")).toHaveCount(0);

    // Live Daisy-Chain Rebroadcast Tree shows Tier 0 Speaker -> Tier 1 Audience!
    await expect(tab1.getByTestId("stage-topology-panel")).toContainText("T0", {
      timeout: 10_000,
    });
    await expect(tab1.getByTestId("stage-topology-panel")).toContainText("T1", {
      timeout: 10_000,
    });
    await expect(tab2.getByTestId("stage-topology-panel")).toContainText(
      "Your Tier: 1",
      { timeout: 10_000 },
    );

    // Live Stage Chat works between Audience (Bob) and Speaker (Alice)!
    await tab2.getByTestId("input-stage-chat").fill("Hello from the Twitch-style audience!");
    await tab2.getByTestId("btn-send-stage-chat").click();
    await expect(tab1.getByTestId("stage-chat-list")).toContainText(
      "Hello from the Twitch-style audience!",
      { timeout: 10_000 },
    );

    // Pause stream, volume slider, settings popover, and fullscreen button all present & responsive
    await tab2.getByTestId("btn-stage-pause").click();
    await expect(tab2.getByTestId("btn-stage-pause")).toContainText("Resume");
    await tab2.getByTestId("btn-stage-settings").click();
    await expect(tab2.getByTestId("stage-settings-popover")).toBeVisible();
    await expect(tab2.getByTestId("btn-stage-fullscreen")).toBeVisible();
  } finally {
    await ctx1.close();
    await ctx2.close();
    await seeder.kill();
  }
});

test("P2-E5: Full-viewport layout, auto-scroll, paste-to-upload images, customizable & collapsible Kanban columns, and flexible tag filtering", async ({
  browser,
}) => {
  const port = await getFreePort();
  const seeder = await startSeederProcess({ port, dbPath: ":memory:" });

  const ctx1 = await browser.newContext({ viewport: { width: 1400, height: 850 } });
  const ctx2 = await browser.newContext({ viewport: { width: 1400, height: 850 } });
  const tab1 = await ctx1.newPage();
  const tab2 = await ctx2.newPage();

  try {
    const appUrl = `${appServer.url}/?relay=${encodeURIComponent(seeder.wsUrl)}`;
    await Promise.all([tab1.goto(appUrl), tab2.goto(appUrl)]);
    await expect(tab1.getByTestId("hud-ws-relays")).toHaveText("1");
    await expect(tab2.getByTestId("hud-ws-relays")).toHaveText("1");

    // Alice creates a server & Bob joins
    await tab1.getByTestId("nav-browse-servers").click();
    await tab1.getByTestId("input-server-name").fill("Event Planners");
    await tab1.getByTestId("btn-create-server-submit").click();
    await expect(tab1.getByTestId("server-title")).toHaveText("Event Planners");

    // Verify full-viewport Discord-style layout (uses full height & width, not half screen!)
    const box = await tab1.getByTestId("server-workspace").boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThan(1250);
    expect(box!.height).toBeGreaterThan(750);

    await tab2.getByTestId("nav-browse-servers").click();
    await expect(tab2.getByTestId("public-server-list")).toContainText("Event Planners", {
      timeout: 10_000,
    });
    await tab2
      .getByTestId("public-server-card")
      .filter({ hasText: "Event Planners" })
      .getByRole("button", { name: "Join Server" })
      .click();
    await expect(tab2.getByTestId("server-title")).toHaveText("Event Planners");

    // Test paste-to-upload image directly into the channel message input!
    await tab1.getByTestId("input-channel-message").evaluate((el) => {
      const pngBytes = Uint8Array.from(
        atob(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        ),
        (c) => c.charCodeAt(0),
      );
      const dt = new DataTransfer();
      dt.items.add(new File([pngBytes], "party-flyer.png", { type: "image/png" }));
      const evt = new ClipboardEvent("paste", {
        clipboardData: dt,
        bubbles: true,
        cancelable: true,
      });
      el.dispatchEvent(evt);
    });

    await expect(tab1.getByTestId("channel-pending-attachments")).toContainText(
      "party-flyer.png",
    );
    await tab1.getByTestId("input-channel-message").fill("Let's have a party");
    await tab1.getByTestId("btn-send-channel-message").click();

    await tab1.getByTestId("input-channel-message").fill("Fix router config");
    await tab1.getByTestId("btn-send-channel-message").click();

    await expect(tab2.getByTestId("post-image-attachment").first()).toBeVisible({
      timeout: 10_000,
    });

    // Switch to Kanban: both messages appear in "All", Alice tags "Let's have a party" with #event
    await tab1.getByTestId("view-mode-kanban").click();
    await tab2.getByTestId("view-mode-kanban").click();
    await expect(tab1.getByTestId("kanban-col-All")).toContainText("Let's have a party");
    await expect(tab1.getByTestId("kanban-col-All")).toContainText("Fix router config");

    // Tag "Let's have a party" with "event"
    const partyCard = tab1
      .getByTestId("kanban-card")
      .filter({ hasText: "Let's have a party" })
      .first();
    await partyCard.getByRole("button", { name: "+tag" }).click();
    await tab1.getByTestId("input-card-tag").fill("event");
    await tab1.getByTestId("input-card-tag").press("Enter");

    // Filter by #event -> shows ONLY "Let's have a party", hides "Fix router config"!
    await expect(tab2.getByTestId("tag-filter-event")).toBeVisible({
      timeout: 10_000,
    });
    await tab2.getByTestId("tag-filter-event").click();
    await expect(tab2.getByTestId("kanban-col-All")).toContainText("Let's have a party");
    await expect(tab2.getByTestId("kanban-col-All")).not.toContainText("Fix router config");

    // Add custom column "Confirmed" and collapse "Backlog"!
    await tab1.getByTestId("btn-add-kanban-col").click();
    await tab1.getByTestId("input-new-kanban-col").fill("Confirmed");
    await tab1.getByTestId("btn-save-kanban-col").click();
    await expect(tab2.getByTestId("kanban-col-Confirmed")).toBeVisible({
      timeout: 10_000,
    });

    await tab1.getByTestId("btn-collapse-col-Backlog").click();
    await expect(tab1.getByTestId("kanban-col-Backlog-collapsed")).toBeVisible();
  } finally {
    await ctx1.close();
    await ctx2.close();
    await seeder.kill();
  }
});

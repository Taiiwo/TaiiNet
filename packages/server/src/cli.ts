#!/usr/bin/env bun
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execSync } from "node:child_process";
import { TaiiServer } from "./server.ts";

function buildIdentityPins(pubkey: string): string[] {
  const clean = pubkey.trim().toLowerCase();
  return [
    `idx:posts:author:${clean}`,
    "idx:profiles:*",
    "idx:handles:*",
    `idx:reactions:pubkey:${clean}`,
    `idx:follows:pubkey:${clean}`,
  ];
}

function buildSpacePins(spec: string): string[] {
  // Format: <spaceId> or <spaceId>:<enc:topic1,enc:topic2>
  const colonIdx = spec.indexOf(":");
  const spaceId = (colonIdx === -1 ? spec : spec.slice(0, colonIdx)).trim();
  const extraTopics =
    colonIdx === -1
      ? []
      : spec
          .slice(colonIdx + 1)
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
  return [
    "idx:spaces:*",
    "idx:profiles:*",
    "idx:handles:*",
    `idx:space_governance:spaceId:${spaceId}`,
    `idx:channel_messages:spaceId:${spaceId}`,
    `idx:envelopes:topic:space_${spaceId}`,
    `idx:stages:spaceId:${spaceId}`,
    ...extraTopics,
  ];
}

function generateSystemdUnit(opts: {
  serviceName: string;
  port: number;
  host: string;
  dbPath: string;
  pins: string[];
  peers: string[];
  maxStorageMb: number;
  maxBlobMb: number;
  maxEvents?: number;
}): string {
  const args = [
    "serve",
    "--host",
    opts.host,
    "--port",
    String(opts.port),
    "--db",
    opts.dbPath,
    "--max-storage-mb",
    String(opts.maxStorageMb),
    "--max-blob-mb",
    String(opts.maxBlobMb),
  ];
  if (opts.maxEvents !== undefined) {
    args.push("--max-events", String(opts.maxEvents));
  }
  for (const pin of opts.pins) {
    args.push("--pin", pin);
  }
  for (const peer of opts.peers) {
    args.push("--peer", peer);
  }

  const execStart = `/usr/bin/env bunx taiinet ${args
    .map((a) => (/[\s"'*]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a))
    .join(" ")}`;

  return `[Unit]
Description=TaiiNet Personal Seeder & Relay Node (${opts.serviceName})
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=${execStart}
Restart=on-failure
RestartSec=3
Environment=NODE_ENV=production

[Install]
WantedBy=default.target
`;
}

function parseArgs(argv: string[]) {
  const opts: {
    command: string;
    port: number;
    host: string;
    dbPath: string;
    pins: string[];
    peers: string[];
    identities: string[];
    spaces: string[];
    maxStorageMb: number;
    maxBlobMb: number;
    maxEvents?: number;
    serviceName: string;
    install: boolean;
  } = {
    command: "serve",
    port: 8787,
    host: "0.0.0.0",
    dbPath: "./taiinet.sqlite",
    pins: [],
    peers: [],
    identities: [],
    spaces: [],
    maxStorageMb: 512,
    maxBlobMb: 512,
    serviceName: "taiinet-seeder",
    install: false,
  };

  let i = 0;
  if (argv[0] && !argv[0].startsWith("-")) {
    opts.command = argv[0];
    i = 1;
  }

  while (i < argv.length) {
    const arg = argv[i]!;
    if (arg === "--port" && argv[i + 1]) {
      opts.port = Number(argv[++i]);
    } else if (arg === "--host" && argv[i + 1]) {
      opts.host = argv[++i]!;
    } else if (arg === "--db" && argv[i + 1]) {
      opts.dbPath = argv[++i]!;
    } else if (arg === "--pin" && argv[i + 1]) {
      opts.pins.push(argv[++i]!);
    } else if (arg === "--pin-identity" && argv[i + 1]) {
      opts.identities.push(argv[++i]!);
    } else if (arg === "--pin-space" && argv[i + 1]) {
      opts.spaces.push(argv[++i]!);
    } else if (arg === "--pin-opaque" && argv[i + 1]) {
      opts.pins.push(argv[++i]!);
    } else if (arg === "--peer" && argv[i + 1]) {
      opts.peers.push(argv[++i]!);
    } else if (arg === "--max-storage-mb" && argv[i + 1]) {
      opts.maxStorageMb = Number(argv[++i]);
    } else if (arg === "--max-blob-mb" && argv[i + 1]) {
      opts.maxBlobMb = Number(argv[++i]);
    } else if (arg === "--max-events" && argv[i + 1]) {
      opts.maxEvents = Number(argv[++i]);
    } else if (arg === "--name" && argv[i + 1]) {
      opts.serviceName = argv[++i]!;
    } else if (arg === "--install") {
      opts.install = true;
    } else if (arg === "--help" || arg === "-h") {
      console.log(`TaiiNet Unified Relay & Seeder CLI

Usage:
  taiinet serve [options]
  taiinet setup-systemd [options]

Options:
  --port <number>           Listen port (default: 8787)
  --host <address>          Bind host (default: 0.0.0.0)
  --db <path>               SQLite database file or :memory: (default: ./taiinet.sqlite)
  --pin <spec>              Repeatable pin filter: 'all', '*', 'idx:...', 'enc:...', or JSON filter
  --pin-identity <pubkey>   Pin all topics linked to an Ed25519 identity pubkey
  --pin-space <spaceId>     Pin & redistribute a server/space (supports <spaceId>:<enc:topic1,...> for blind seeding)
  --pin-opaque <enc:...>    Blind-seed an opaque encrypted topic (DM, group chat, or private channel)
  --peer <ws-url>           Repeatable peer server WebSocket URL for server-to-server replication
  --max-storage-mb <number> Rolling-window max event storage in MB (default: 512)
  --max-blob-mb <number>    Rolling-window max blob/media storage in MB (default: 512)
  --max-events <number>     Optional rolling-window max event count
  --install                 (setup-systemd) Write unit to ~/.config/systemd/user/ and enable it
`);
      process.exit(0);
    }
    i++;
  }

  for (const pubkey of opts.identities) {
    opts.pins.push(...buildIdentityPins(pubkey));
  }
  for (const spaceSpec of opts.spaces) {
    opts.pins.push(...buildSpacePins(spaceSpec));
  }
  opts.pins = Array.from(new Set(opts.pins));
  return opts;
}

const args = parseArgs(process.argv.slice(2));

if (args.command === "setup-systemd") {
  const defaultDb =
    args.dbPath === "./taiinet.sqlite"
      ? path.join(os.homedir(), ".taiinet", `${args.serviceName}.sqlite`)
      : args.dbPath;
  const unit = generateSystemdUnit({
    serviceName: args.serviceName,
    port: args.port,
    host: args.host,
    dbPath: defaultDb,
    pins: args.pins.length > 0 ? args.pins : ["all"],
    peers: args.peers,
    maxStorageMb: args.maxStorageMb,
    maxBlobMb: args.maxBlobMb,
    maxEvents: args.maxEvents,
  });

  if (args.install) {
    const userDir = path.join(os.homedir(), ".config", "systemd", "user");
    fs.mkdirSync(userDir, { recursive: true });
    fs.mkdirSync(path.dirname(defaultDb), { recursive: true });
    const unitPath = path.join(userDir, `${args.serviceName}.service`);
    fs.writeFileSync(unitPath, unit, "utf8");
    console.log(`[taiinet] Wrote systemd user service to ${unitPath}`);
    try {
      execSync(`systemctl --user daemon-reload && systemctl --user enable --now ${args.serviceName}.service`, {
        stdio: "inherit",
      });
      console.log(`[taiinet] Service ${args.serviceName}.service enabled and started.`);
    } catch {
      console.log(
        `[taiinet] Could not run systemctl automatically. Enable manually with:\n  systemctl --user daemon-reload && systemctl --user enable --now ${args.serviceName}.service`,
      );
    }
  } else {
    console.log(unit);
  }
  process.exit(0);
}

if (args.command !== "serve") {
  console.error(`Unknown command: ${args.command}. Try: taiinet serve --help`);
  process.exit(1);
}

const server = new TaiiServer({
  port: args.port,
  host: args.host,
  dbPath: args.dbPath,
  pins: args.pins,
  peers: args.peers,
  maxStorageMb: args.maxStorageMb,
  maxBlobMb: args.maxBlobMb,
  maxEvents: args.maxEvents,
});

const info = await server.start();
console.log(
  `[taiinet] listening on ${info.wsUrl} (health: ${info.httpUrl}/health) | db=${args.dbPath} | pins=${args.pins.length > 0 ? args.pins.join(", ") : "(relay-only)"}`,
);

const shutdown = async () => {
  console.log("\n[taiinet] shutting down...");
  await server.stop();
  process.exit(0);
};
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

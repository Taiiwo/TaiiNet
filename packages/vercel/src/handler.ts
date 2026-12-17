import {
  canonicalBytes,
  generateIdentity,
  isValidHex64,
  isValidHex128,
  Negentropy,
  randomLocalId,
  sha256Hex,
  type TaiiEvent,
  verifyBlobChunk,
  verifyHash,
} from "@taiinet/core";
import {
  MemoryBlobBackend,
  UpstashBlobBackend,
  VercelBlobBackend,
} from "./blob-store.ts";
import { MemoryVercelStore } from "./memory-store.ts";
import { ResilientBlobBackend, ResilientVercelStore } from "./resilient-store.ts";
import type { BlobBackend, RollingStoreStats, VercelBackendStore } from "./types.ts";
import { UpstashVercelStore } from "./upstash-store.ts";

const STATS_CACHE_TTL_MS = 15_000;

function bytesToBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

function base64ToBytes(b64: string): Uint8Array {
  return new Uint8Array(Buffer.from(b64, "base64"));
}

export interface VercelTaiiNetConfig {
  store?: VercelBackendStore;
  blobStore?: BlobBackend;
  maxEvents?: number;
  maxBlobMb?: number;
  env?: Record<string, string | undefined>;
}

const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, PUT, OPTIONS",
  "access-control-allow-headers":
    "content-type, x-taiinet-pubkey, x-taiinet-ts, x-taiinet-sig",
};

const SELF_CERTIFYING_PEER_RE = /^p-[0-9a-f]{24}$/;
const MAX_AUTH_SKEW_MS = 5 * 60_000;

/**
 * Statelessly verifies Ed25519 ownership of a self-certifying `p-<24hex>` peerId
 * across any number of Vercel serverless instances (zero DB lookups, zero shared secrets).
 */
function verifyPeerRequestAuth(
  req: Request,
  route: string,
  peerId: string,
): { ok: true } | { ok: false; reason: string } {
  const pubkey = req.headers.get("x-taiinet-pubkey");
  const tsStr = req.headers.get("x-taiinet-ts");
  const sig = req.headers.get("x-taiinet-sig");

  const requiresAuth = SELF_CERTIFYING_PEER_RE.test(peerId);
  const hasAnyAuthHeader = Boolean(pubkey || tsStr || sig);

  if (!requiresAuth && !hasAnyAuthHeader) {
    return { ok: true };
  }
  if (!pubkey || !tsStr || !sig) {
    return { ok: false, reason: "missing peer authentication headers" };
  }
  if (!isValidHex64(pubkey) || !isValidHex128(sig)) {
    return { ok: false, reason: "invalid peer authentication header format" };
  }
  if (requiresAuth && peerId !== `p-${pubkey.slice(0, 24)}`) {
    return { ok: false, reason: "peerId does not match authenticated pubkey" };
  }
  const ts = Number(tsStr);
  if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > MAX_AUTH_SKEW_MS) {
    return { ok: false, reason: "peer authentication timestamp expired" };
  }
  const digest = sha256Hex(
    canonicalBytes({
      v: 1,
      kind: "http-peer-auth",
      method: req.method.toUpperCase(),
      route,
      peerId,
      ts,
    }),
  );
  if (!verifyHash(digest, sig, pubkey)) {
    return { ok: false, reason: "invalid peer authentication signature" };
  }
  return { ok: true };
}

function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

/**
 * Auto-detects Vercel environment variables:
 * - Upstash Redis / Vercel KV (`UPSTASH_REDIS_REST_URL` or `KV_REST_API_URL`)
 * - Vercel Blob (`BLOB_READ_WRITE_TOKEN`) for offloading binary media chunks
 * - Zero-config bounded in-memory rolling fallback when no env vars are set
 *
 * External backends are automatically wrapped in circuit breakers (`ResilientVercelStore`
 * and `ResilientBlobBackend`) so hitting free-tier quota limits (`429` / storage cap)
 * degrades gracefully to bounded in-memory mode instead of throwing HTTP 500s.
 */
export function resolveVercelBackends(cfg: VercelTaiiNetConfig = {}): {
  store: VercelBackendStore;
  blobStore: BlobBackend;
} {
  const env = cfg.env ?? process.env;
  const maxEvents = cfg.maxEvents ?? (Number(env.TAIINET_MAX_EVENTS) || 2500);
  const upstashUrl = env.UPSTASH_REDIS_REST_URL || env.KV_REST_API_URL;
  const upstashToken = env.UPSTASH_REDIS_REST_TOKEN || env.KV_REST_API_TOKEN;
  const blobToken = env.BLOB_READ_WRITE_TOKEN;

  const store: VercelBackendStore =
    cfg.store ??
    (upstashUrl && upstashToken
      ? new ResilientVercelStore(
          new UpstashVercelStore({ url: upstashUrl, token: upstashToken, maxEvents }),
          new MemoryVercelStore(maxEvents),
        )
      : new MemoryVercelStore(maxEvents));

  let blobStore: BlobBackend;
  if (cfg.blobStore) {
    blobStore = cfg.blobStore;
  } else if (blobToken) {
    const maxBlobMb = cfg.maxBlobMb ?? (Number(env.TAIINET_MAX_BLOB_MB) || 256);
    blobStore = new ResilientBlobBackend(
      new VercelBlobBackend(blobToken, maxBlobMb * 1024 * 1024),
      new MemoryBlobBackend(Math.min(maxBlobMb, 16) * 1024 * 1024),
    );
  } else if (upstashUrl && upstashToken) {
    const maxBlobMb = cfg.maxBlobMb ?? (Number(env.TAIINET_MAX_BLOB_MB) || 8);
    blobStore = new ResilientBlobBackend(
      new UpstashBlobBackend(
        upstashUrl,
        upstashToken,
        maxBlobMb * 1024 * 1024,
      ),
      new MemoryBlobBackend(Math.min(maxBlobMb, 16) * 1024 * 1024),
    );
  } else {
    const maxBlobMb = cfg.maxBlobMb ?? (Number(env.TAIINET_MAX_BLOB_MB) || 16);
    blobStore = new MemoryBlobBackend(maxBlobMb * 1024 * 1024);
  }

  return { store, blobStore };
}

export class VercelTaiiNetRouter {
  readonly peerId: string;
  private readonly identity = generateIdentity();
  readonly store: VercelBackendStore;
  readonly blobStore: BlobBackend;
  private cachedStats: RollingStoreStats | null = null;
  private statsCachedAt = 0;

  constructor(cfg: VercelTaiiNetConfig = {}) {
    this.peerId = `vercel-${randomLocalId(6)}`;
    const resolved = resolveVercelBackends(cfg);
    this.store = resolved.store;
    this.blobStore = resolved.blobStore;
  }

  private invalidateStatsCache(): void {
    this.cachedStats = null;
    this.statsCachedAt = 0;
  }

  private getDegradedState(): { degraded: boolean; degradedReason?: string } {
    const storeDegraded = this.store.isDegraded?.() ?? false;
    const blobDegraded = this.blobStore.isDegraded?.() ?? false;
    const degraded = storeDegraded || blobDegraded;
    const reason =
      this.store.getDegradedReason?.() ??
      this.blobStore.getDegradedReason?.() ??
      undefined;
    return degraded ? { degraded: true, ...(reason ? { degradedReason: reason } : {}) } : { degraded: false };
  }

  async getStats(bypassCache = false): Promise<RollingStoreStats> {
    const now = Date.now();
    const { degraded, degradedReason } = this.getDegradedState();
    if (
      !bypassCache &&
      this.cachedStats &&
      now - this.statsCachedAt < STATS_CACHE_TTL_MS &&
      (this.cachedStats.degraded ?? false) === degraded
    ) {
      return this.cachedStats;
    }

    const [storedEvents, windowFloor, blobBytes] = await Promise.all([
      this.store.countEvents(),
      this.store.getWindowFloor(),
      this.blobStore.getBlobBytes(),
    ]);
    // Re-read degraded state AFTER store calls in case a call just tripped the circuit breaker!
    const post = this.getDegradedState();
    const stats: RollingStoreStats = {
      backend: this.store.backend,
      blobBackend: this.blobStore.kind,
      storedEvents,
      maxEvents: this.store.maxEvents,
      windowFloor,
      blobBytes,
      maxBlobBytes: this.blobStore.maxBlobBytes,
      degraded: post.degraded,
      ...(post.degradedReason ? { degradedReason: post.degradedReason } : {}),
    };
    this.cachedStats = stats;
    this.statsCachedAt = now;
    return stats;
  }

  async handle(req: Request, segments: string[]): Promise<Response> {
    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const route = segments[0] ?? "";

    try {
      if (route === "health" && req.method === "GET") {
        const stats = await this.getStats();
        return jsonResponse(
          {
            status: "ok",
            peerId: this.peerId,
            ...stats,
          },
          200,
          { "cache-control": "public, max-age=5, stale-while-revalidate=30" },
        );
      }

      if (route === "hello" && req.method === "POST") {
        const stats = await this.getStats();
        return jsonResponse({
          peerId: this.peerId,
          pubkey: this.identity.pubkey,
          role: "server",
          version: 1,
          ...stats,
        });
      }

      if (route === "subscribe" && req.method === "POST") {
        const body = (await req.json()) as { peerId?: string; topics?: string[] };
        if (!body.peerId || !Array.isArray(body.topics)) {
          return jsonResponse({ error: "missing peerId or topics" }, 400);
        }
        const auth = verifyPeerRequestAuth(req, "subscribe", body.peerId);
        if (!auth.ok) return jsonResponse({ error: auth.reason }, 401);
        const peerLists = await this.store.subscribePeer(body.peerId, body.topics);
        return jsonResponse({ peerLists });
      }

      if (route === "unsubscribe" && req.method === "POST") {
        const body = (await req.json()) as { peerId?: string; topics?: string[] };
        if (!body.peerId || !Array.isArray(body.topics)) {
          return jsonResponse({ error: "missing peerId or topics" }, 400);
        }
        const auth = verifyPeerRequestAuth(req, "unsubscribe", body.peerId);
        if (!auth.ok) return jsonResponse({ error: auth.reason }, 401);
        await this.store.unsubscribePeer(body.peerId, body.topics);
        return jsonResponse({ ok: true });
      }

      if (route === "signal" && req.method === "POST") {
        const body = (await req.json()) as {
          from?: string;
          to?: string;
          topic?: string;
          signal?: unknown;
        };
        if (!body.from || !body.to || !body.topic || !body.signal) {
          return jsonResponse({ error: "invalid signal payload" }, 400);
        }
        const auth = verifyPeerRequestAuth(req, "signal", body.from);
        if (!auth.ok) return jsonResponse({ error: auth.reason }, 401);
        await this.store.pushSignal({
          from: body.from,
          to: body.to,
          topic: body.topic,
          signal: body.signal,
        });
        return jsonResponse({ ok: true });
      }

      if (route === "poll" && req.method === "GET") {
        const url = new URL(req.url);
        const peerId = url.searchParams.get("peerId") ?? "";
        if (peerId) {
          const auth = verifyPeerRequestAuth(req, "poll", peerId);
          if (!auth.ok) return jsonResponse({ error: auth.reason }, 401);
        }
        const since = Number(url.searchParams.get("since") ?? "0") || 0;
        const topicsParam = url.searchParams.get("topics") ?? "";
        const topics = topicsParam
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean);

        // Use warm-Lambda cached stats for windowFloor/storedEvents to save 2 Upstash commands per poll!
        const [signals, peerLists, events, stats] = await Promise.all([
          peerId ? this.store.drainSignals(peerId) : Promise.resolve([]),
          peerId && topics.length > 0
            ? this.store.getPeerLists(peerId, topics)
            : Promise.resolve({}),
          since > 0 && topics.length > 0
            ? this.store.getRecentTopicEvents(topics, since, 100)
            : Promise.resolve([]),
          this.getStats(),
        ]);

        const postDegraded = this.getDegradedState();
        return jsonResponse({
          signals,
          peerLists,
          events,
          windowFloor: stats.windowFloor,
          storedEvents: stats.storedEvents,
          degraded: postDegraded.degraded,
          serverTime: Date.now(),
        });
      }

      if (route === "events" && req.method === "POST") {
        const body = (await req.json()) as { events?: TaiiEvent[] };
        if (!Array.isArray(body.events)) {
          return jsonResponse({ error: "events array required" }, 400);
        }
        const res = await this.store.putEvents(body.events.slice(0, 200));
        if (res.inserted > 0) {
          this.invalidateStatsCache();
        }
        return jsonResponse(res);
      }

      if (route === "sync" && req.method === "POST") {
        const body = (await req.json()) as {
          topic?: string;
          since?: number;
          data?: string;
        };
        if (!body.topic || typeof body.data !== "string") {
          return jsonResponse({ error: "topic and data required" }, 400);
        }
        const stats = await this.getStats();
        const windowFloor = stats.windowFloor;
        const sinceTs = Math.max(windowFloor, body.since ?? 0);
        const items = await this.store.getTopicNegentropyItems(body.topic, sinceTs);
        const neg = new Negentropy(items, { sinceTs });
        const step = neg.reconcile(base64ToBytes(body.data));
        return jsonResponse({
          nextMessage: step.nextMessage ? bytesToBase64(step.nextMessage) : null,
          needIds: step.needIds,
          haveIds: step.haveIds,
          windowFloor,
        });
      }

      if (route === "fetch" && req.method === "POST") {
        const body = (await req.json()) as { ids?: string[] };
        if (!Array.isArray(body.ids)) {
          return jsonResponse({ error: "ids array required" }, 400);
        }
        const events = await this.store.getEventsByIds(body.ids.slice(0, 200));
        return jsonResponse({ events });
      }

      if (route === "blobs" && segments[1]) {
        const hash = decodeURIComponent(segments[1]);
        if (!/^[0-9a-f]{64}$/.test(hash)) {
          return jsonResponse({ error: "invalid sha-256 hash" }, 400);
        }

        if (req.method === "GET") {
          const chunk = await this.blobStore.getChunk(hash);
          if (!chunk) {
            return new Response("Not Found", { status: 404, headers: CORS_HEADERS });
          }
          return new Response(
            chunk.buffer.slice(chunk.byteOffset, chunk.byteOffset + chunk.byteLength) as ArrayBuffer,
            {
              status: 200,
              headers: {
                "content-type": "application/octet-stream",
                "cache-control": "public, max-age=31536000, immutable",
                ...CORS_HEADERS,
              },
            },
          );
        }

        if (req.method === "PUT") {
          const buf = new Uint8Array(await req.arrayBuffer());
          if (buf.byteLength > 512 * 1024) {
            return jsonResponse({ error: "chunk too large" }, 413);
          }
          if (!verifyBlobChunk(hash, buf)) {
            return jsonResponse({ error: "sha-256 hash mismatch" }, 400);
          }
          const stored = await this.blobStore.putChunk(hash, buf);
          if (stored) {
            this.invalidateStatsCache();
          }
          return jsonResponse({ ok: true, stored });
        }
      }

      return jsonResponse({ error: "not found" }, 404);
    } catch (err) {
      return jsonResponse(
        { error: err instanceof Error ? err.message : "internal error" },
        500,
      );
    }
  }
}

// Keep singleton across hot invocations in same serverless/dev process
const globalKey = "__taiinet_vercel_router__";

export function getOrCreateVercelRouter(
  cfg?: VercelTaiiNetConfig,
): VercelTaiiNetRouter {
  const g = globalThis as Record<string, unknown>;
  if (!g[globalKey]) {
    g[globalKey] = new VercelTaiiNetRouter(cfg);
  }
  return g[globalKey] as VercelTaiiNetRouter;
}

/**
 * 3-line Next.js App Router drop-in helper for `app/api/taiinet/[...path]/route.ts`.
 */
export function createNextRouteHandlers(cfg?: VercelTaiiNetConfig) {
  const dispatch = async (
    req: Request,
    context: { params: Promise<{ path: string[] }> },
  ) => {
    const router = getOrCreateVercelRouter(cfg);
    const resolvedParams = await context.params;
    const segments = resolvedParams.path ?? [];
    return router.handle(req, segments);
  };

  return {
    GET: dispatch,
    POST: dispatch,
    PUT: dispatch,
    OPTIONS: dispatch,
  };
}

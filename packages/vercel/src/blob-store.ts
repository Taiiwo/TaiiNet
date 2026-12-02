import { verifyBlobChunk } from "@taiinet/core";
import type { BlobBackend } from "./types.ts";

/**
 * Bounded in-memory rolling blob cache (zero-config fallback when neither
 * Vercel Blob nor Upstash Redis is configured).
 */
export class MemoryBlobBackend implements BlobBackend {
  readonly kind = "memory" as const;
  readonly maxBlobBytes: number;
  private readonly chunks = new Map<string, { data: Uint8Array; storedAt: number }>();
  private totalBytes = 0;

  constructor(maxBlobBytes = 16 * 1024 * 1024) {
    this.maxBlobBytes = maxBlobBytes;
  }

  async putChunk(hash: string, data: Uint8Array): Promise<boolean> {
    if (!verifyBlobChunk(hash, data)) {
      throw new Error("Invalid blob chunk SHA-256");
    }
    if (data.byteLength > this.maxBlobBytes) return false;
    if (this.chunks.has(hash)) return false;

    const copy = new Uint8Array(data);
    this.chunks.set(hash, { data: copy, storedAt: Date.now() });
    this.totalBytes += copy.byteLength;

    if (this.totalBytes > this.maxBlobBytes) {
      const ordered = Array.from(this.chunks.entries()).sort(
        (a, b) => a[1].storedAt - b[1].storedAt,
      );
      for (const [k, v] of ordered) {
        if (this.totalBytes <= this.maxBlobBytes) break;
        this.chunks.delete(k);
        this.totalBytes = Math.max(0, this.totalBytes - v.data.byteLength);
      }
    }
    return true;
  }

  async getChunk(hash: string): Promise<Uint8Array | null> {
    const entry = this.chunks.get(hash);
    return entry ? new Uint8Array(entry.data) : null;
  }

  async getBlobBytes(): Promise<number> {
    return this.totalBytes;
  }
}

/**
 * Vercel Blob REST backend (`BLOB_READ_WRITE_TOKEN`) with rolling-window eviction
 * so binary media stays out of Upstash Redis and comfortably inside Vercel Blob's 1 GB free tier.
 */
export class VercelBlobBackend implements BlobBackend {
  readonly kind = "vercel-blob" as const;
  readonly maxBlobBytes: number;
  private readonly token: string;
  private readonly prefix = "taiinet-blobs/";
  private readonly urlCache = new Map<string, string>();

  constructor(token: string, maxBlobBytes = 256 * 1024 * 1024) {
    this.token = token;
    this.maxBlobBytes = maxBlobBytes;
  }

  private async listBlobs(): Promise<
    { url: string; pathname: string; size: number; uploadedAt: string }[]
  > {
    const res = await fetch(
      `https://blob.vercel-storage.com?prefix=${encodeURIComponent(this.prefix)}&limit=1000`,
      {
        headers: { authorization: `Bearer ${this.token}` },
      },
    );
    if (!res.ok) return [];
    const data = (await res.json()) as {
      blobs?: { url: string; pathname: string; size: number; uploadedAt: string }[];
    };
    return data.blobs ?? [];
  }

  private async enforceRollingWindow(): Promise<void> {
    const blobs = await this.listBlobs();
    let total = blobs.reduce((acc, b) => acc + b.size, 0);
    if (total <= this.maxBlobBytes) return;

    blobs.sort(
      (a, b) =>
        new Date(a.uploadedAt).getTime() - new Date(b.uploadedAt).getTime(),
    );
    const toDelete: string[] = [];
    for (const b of blobs) {
      if (total <= this.maxBlobBytes) break;
      toDelete.push(b.url);
      total = Math.max(0, total - b.size);
    }
    if (toDelete.length > 0) {
      await fetch("https://blob.vercel-storage.com/delete", {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ urls: toDelete }),
      }).catch(() => {});
    }
  }

  async putChunk(hash: string, data: Uint8Array): Promise<boolean> {
    if (!verifyBlobChunk(hash, data)) {
      throw new Error("Invalid blob chunk SHA-256");
    }
    const pathname = `${this.prefix}${hash}`;
    const res = await fetch(`https://blob.vercel-storage.com/${pathname}`, {
      method: "PUT",
      headers: {
        authorization: `Bearer ${this.token}`,
        "x-content-type": "application/octet-stream",
        "x-add-random-suffix": "0",
        "x-api-version": "7",
      },
      body: data.buffer.slice(
        data.byteOffset,
        data.byteOffset + data.byteLength,
      ) as ArrayBuffer,
    });
    if (!res.ok) return false;
    const body = (await res.json()) as { url?: string };
    if (body.url) {
      this.urlCache.set(hash, body.url);
    }
    void this.enforceRollingWindow();
    return true;
  }

  async getChunk(hash: string): Promise<Uint8Array | null> {
    let url = this.urlCache.get(hash);
    if (!url) {
      const res = await fetch(
        `https://blob.vercel-storage.com?prefix=${encodeURIComponent(`${this.prefix}${hash}`)}&limit=1`,
        {
          headers: { authorization: `Bearer ${this.token}` },
        },
      );
      if (!res.ok) return null;
      const data = (await res.json()) as {
        blobs?: { url: string; pathname: string }[];
      };
      const hit = data.blobs?.find((b) => b.pathname === `${this.prefix}${hash}`);
      if (!hit) return null;
      url = hit.url;
      this.urlCache.set(hash, url);
    }
    const fileRes = await fetch(url);
    if (!fileRes.ok) return null;
    const bytes = new Uint8Array(await fileRes.arrayBuffer());
    return verifyBlobChunk(hash, bytes) ? bytes : null;
  }

  async getBlobBytes(): Promise<number> {
    const blobs = await this.listBlobs();
    return blobs.reduce((acc, b) => acc + b.size, 0);
  }
}

/**
 * Rolling-window Upstash Redis blob cache fallback (for small avatars/images when
 * Vercel Blob is not configured; strictly capped so binary chunks never exhaust Redis RAM).
 */
export class UpstashBlobBackend implements BlobBackend {
  readonly kind = "upstash" as const;
  readonly maxBlobBytes: number;
  private readonly url: string;
  private readonly token: string;
  private readonly prefix: string;

  constructor(
    url: string,
    token: string,
    maxBlobBytes = 8 * 1024 * 1024,
    prefix = "taiinet:",
  ) {
    this.url = url.replace(/\/+$/, "");
    this.token = token;
    this.maxBlobBytes = maxBlobBytes;
    this.prefix = prefix;
  }

  private async pipeline(cmds: unknown[][]): Promise<any[]> {
    const res = await fetch(`${this.url}/pipeline`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(cmds),
    });
    if (!res.ok) throw new Error(`Upstash blob pipeline error: ${res.status}`);
    const results = (await res.json()) as { result: any }[];
    return results.map((r) => r.result);
  }

  async putChunk(hash: string, data: Uint8Array): Promise<boolean> {
    if (!verifyBlobChunk(hash, data)) {
      throw new Error("Invalid blob chunk SHA-256");
    }
    if (data.byteLength > 256 * 1024) return false;
    const b64 = Buffer.from(data).toString("base64");
    const orderKey = `${this.prefix}blobs:order`;
    const metaKey = `${this.prefix}blobs:sizes`;
    const key = `${this.prefix}blob:${hash}`;

    await this.pipeline([
      ["SET", key, b64, "EX", 86400 * 7],
      ["ZADD", orderKey, Date.now(), hash],
      ["HSET", metaKey, hash, data.byteLength],
    ]);

    // Trim oldest chunks if over byte budget
    const [sizesMap, ordered] = await this.pipeline([
      ["HGETALL", metaKey],
      ["ZRANGE", orderKey, 0, -1],
    ]);

    if (Array.isArray(ordered) && Array.isArray(sizesMap)) {
      const sizeLookup = new Map<string, number>();
      let total = 0;
      for (let i = 0; i < sizesMap.length; i += 2) {
        const k = String(sizesMap[i]);
        const sz = Number(sizesMap[i + 1]) || 0;
        sizeLookup.set(k, sz);
        total += sz;
      }
      if (total > this.maxBlobBytes) {
        const delCmds: unknown[][] = [];
        for (const h of ordered as string[]) {
          if (total <= this.maxBlobBytes) break;
          delCmds.push(["DEL", `${this.prefix}blob:${h}`]);
          delCmds.push(["ZREM", orderKey, h]);
          delCmds.push(["HDEL", metaKey, h]);
          total = Math.max(0, total - (sizeLookup.get(h) ?? 0));
        }
        if (delCmds.length > 0) await this.pipeline(delCmds);
      }
    }
    return true;
  }

  async getChunk(hash: string): Promise<Uint8Array | null> {
    const [b64] = await this.pipeline([["GET", `${this.prefix}blob:${hash}`]]);
    if (typeof b64 !== "string") return null;
    const bytes = new Uint8Array(Buffer.from(b64, "base64"));
    return verifyBlobChunk(hash, bytes) ? bytes : null;
  }

  async getBlobBytes(): Promise<number> {
    const [sizesMap] = await this.pipeline([["HGETALL", `${this.prefix}blobs:sizes`]]);
    if (!Array.isArray(sizesMap)) return 0;
    let total = 0;
    for (let i = 1; i < sizesMap.length; i += 2) {
      total += Number(sizesMap[i]) || 0;
    }
    return total;
  }
}

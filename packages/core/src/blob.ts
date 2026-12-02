import { sha256Hex } from "./canonical.ts";

export const DEFAULT_BLOB_CHUNK_SIZE = 48 * 1024; // 48 KB chunks for fast P2P & serverless transfer
export const DEFAULT_MAX_BLOB_BYTES = 10 * 1024 * 1024; // 10 MB default cap per attachment

export interface BlobManifest {
  /** SHA-256 hex digest of the complete file bytes */
  hash: string;
  name: string;
  mimeType: string;
  size: number;
  chunkSize: number;
  /** Ordered list of SHA-256 hex digests for each chunk */
  chunkHashes: string[];
}

export interface BlobChunkEntry {
  hash: string;
  data: Uint8Array;
}

export function splitBlobIntoChunks(
  bytes: Uint8Array,
  meta: { name: string; mimeType: string; chunkSize?: number },
): { manifest: BlobManifest; chunks: BlobChunkEntry[] } {
  const chunkSize = meta.chunkSize ?? DEFAULT_BLOB_CHUNK_SIZE;
  const fullHash = sha256Hex(bytes);
  const chunks: BlobChunkEntry[] = [];
  const chunkHashes: string[] = [];

  if (bytes.byteLength === 0) {
    const emptyHash = sha256Hex(new Uint8Array(0));
    chunks.push({ hash: emptyHash, data: new Uint8Array(0) });
    chunkHashes.push(emptyHash);
  } else {
    for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
      const slice = bytes.slice(offset, Math.min(offset + chunkSize, bytes.byteLength));
      const hash = sha256Hex(slice);
      chunks.push({ hash, data: slice });
      chunkHashes.push(hash);
    }
  }

  return {
    manifest: {
      hash: fullHash,
      name: meta.name,
      mimeType: meta.mimeType || "application/octet-stream",
      size: bytes.byteLength,
      chunkSize,
      chunkHashes,
    },
    chunks,
  };
}

export function verifyBlobChunk(hash: string, data: Uint8Array): boolean {
  return sha256Hex(data) === hash;
}

export function assembleBlobChunks(
  manifest: BlobManifest,
  chunkMap: ReadonlyMap<string, Uint8Array>,
): Uint8Array {
  const out = new Uint8Array(manifest.size);
  let offset = 0;
  for (const chunkHash of manifest.chunkHashes) {
    const chunk = chunkMap.get(chunkHash);
    if (!chunk) {
      throw new Error(`Missing blob chunk: ${chunkHash}`);
    }
    if (!verifyBlobChunk(chunkHash, chunk)) {
      throw new Error(`Corrupted blob chunk: ${chunkHash}`);
    }
    if (offset + chunk.byteLength > out.byteLength) {
      throw new Error("Assembled blob exceeds manifest size");
    }
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  if (offset !== manifest.size) {
    throw new Error(`Blob size mismatch: got ${offset}, expected ${manifest.size}`);
  }
  if (sha256Hex(out) !== manifest.hash) {
    throw new Error("Assembled blob failed full SHA-256 verification");
  }
  return out;
}

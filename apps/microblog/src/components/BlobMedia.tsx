"use client";

import React, { useEffect, useState } from "react";
import { Download, FileText, Film, Loader2, ShieldCheck } from "lucide-react";
import type { BlobManifest, TaiiNetClient } from "taiinet";
import { isImageMime, isVideoMime } from "@/lib/media";
import { formatBytes, type MicroblogSchema } from "@/lib/schema";

const blobUrlCache = new Map<string, string>();

function useBlobUrl(
  client: TaiiNetClient<MicroblogSchema> | null,
  manifest?: BlobManifest,
): { url: string | null; loading: boolean; missing: boolean } {
  const hash = manifest?.hash;
  const [url, setUrl] = useState<string | null>(() =>
    hash ? (blobUrlCache.get(hash) ?? null) : null,
  );
  const [loading, setLoading] = useState(Boolean(manifest && !url));
  const [missing, setMissing] = useState(false);
  const [retryTick, setRetryTick] = useState(0);

  // Auto-retry missing blobs whenever a new WebRTC peer or seeder connects!
  useEffect(() => {
    if (!client || !manifest || url) return;
    let lastPeerSig = "";
    const unsub = client.onStats((stats) => {
      const sig = `${stats.webrtcPeers}:${stats.wsRelays}:${stats.httpRelays}:${stats.connectedPeerIds.join(",")}`;
      if (lastPeerSig && sig !== lastPeerSig && stats.webrtcPeers + stats.wsRelays + stats.httpRelays > 0) {
        setRetryTick((t) => t + 1);
      }
      lastPeerSig = sig;
    });
    return unsub;
  }, [client, manifest?.hash, url]);

  useEffect(() => {
    if (!client || !manifest) {
      setUrl(null);
      setLoading(false);
      setMissing(false);
      return;
    }

    const cached = blobUrlCache.get(manifest.hash);
    if (cached) {
      setUrl(cached);
      setLoading(false);
      setMissing(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setMissing(false);

    void (async () => {
      try {
        const bytes = await client.getBlob(manifest);
        if (cancelled) return;
        if (!bytes) {
          setMissing(true);
          setLoading(false);
          return;
        }
        const blob = new Blob(
          [
            bytes.buffer.slice(
              bytes.byteOffset,
              bytes.byteOffset + bytes.byteLength,
            ) as ArrayBuffer,
          ],
          { type: manifest.mimeType || "application/octet-stream" },
        );
        const objUrl = URL.createObjectURL(blob);
        blobUrlCache.set(manifest.hash, objUrl);
        setUrl(objUrl);
        setLoading(false);
      } catch {
        if (!cancelled) {
          setMissing(true);
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [client, manifest?.hash, retryTick]);

  return { url, loading, missing };
}

export function AvatarBadge({
  client,
  manifest,
  name,
  size = "md",
}: {
  client: TaiiNetClient<MicroblogSchema> | null;
  manifest?: BlobManifest;
  name: string;
  size?: "sm" | "md" | "lg";
}) {
  const { url } = useBlobUrl(client, manifest);
  const dims =
    size === "sm"
      ? "h-6 w-6 text-[10px]"
      : size === "lg"
        ? "h-12 w-12 text-base"
        : "h-8 w-8 text-xs";
  const initial = (name.trim()[0] || "?").toUpperCase();

  if (url) {
    return (
      <img
        src={url}
        alt={name}
        data-testid="avatar-image"
        className={`${dims} rounded-full object-cover border border-slate-700 shrink-0`}
      />
    );
  }

  return (
    <div
      className={`${dims} rounded-full bg-gradient-to-br from-cyan-500/30 to-indigo-500/30 border border-slate-700 flex items-center justify-center font-semibold text-cyan-200 shrink-0`}
    >
      {initial}
    </div>
  );
}

export function PostAttachmentItem({
  client,
  manifest,
}: {
  client: TaiiNetClient<MicroblogSchema> | null;
  manifest: BlobManifest;
}) {
  const { url, loading, missing } = useBlobUrl(client, manifest);

  if (isImageMime(manifest.mimeType)) {
    if (loading) {
      return (
        <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-6 flex items-center justify-center gap-2 text-xs text-slate-400">
          <Loader2 className="h-4 w-4 animate-spin text-cyan-400" />
          <span>Fetching image from peers…</span>
        </div>
      );
    }
    if (missing || !url) {
      return (
        <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 text-xs text-slate-500">
          Waiting for a peer holding this image ({manifest.name})…
        </div>
      );
    }
    return (
      <div
        data-testid="post-image-attachment"
        className="overflow-hidden rounded-xl border border-slate-800 bg-slate-950/80"
      >
        <img
          src={url}
          alt={manifest.name}
          className="max-h-96 w-full object-contain bg-slate-950"
        />
        <div className="flex items-center justify-between px-3 py-1.5 text-[11px] text-slate-400 border-t border-slate-800/80">
          <span className="truncate">{manifest.name}</span>
          <span className="inline-flex items-center gap-1 text-emerald-400 shrink-0">
            <ShieldCheck className="h-3 w-3" />
            {formatBytes(manifest.size)}
          </span>
        </div>
      </div>
    );
  }

  if (isVideoMime(manifest.mimeType)) {
    if (loading) {
      return (
        <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-6 flex items-center justify-center gap-2 text-xs text-slate-400">
          <Loader2 className="h-4 w-4 animate-spin text-cyan-400" />
          <span>Fetching video chunks ({manifest.chunkHashes.length}) from peers…</span>
        </div>
      );
    }
    if (missing || !url) {
      return (
        <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 text-xs text-slate-500">
          Waiting for a peer holding this video ({manifest.name})…
        </div>
      );
    }
    return (
      <div
        data-testid="post-video-attachment"
        className="overflow-hidden rounded-xl border border-slate-800 bg-slate-950/80"
      >
        <video
          src={url}
          controls
          playsInline
          preload="metadata"
          className="max-h-96 w-full bg-black"
        />
        <div className="flex items-center justify-between px-3 py-1.5 text-[11px] text-slate-400 border-t border-slate-800/80">
          <span className="inline-flex items-center gap-1.5 truncate">
            <Film className="h-3.5 w-3.5 text-cyan-400 shrink-0" />
            <span className="truncate">{manifest.name}</span>
          </span>
          <span className="inline-flex items-center gap-1 text-emerald-400 shrink-0">
            <ShieldCheck className="h-3 w-3" />
            {formatBytes(manifest.size)} ({manifest.chunkHashes.length} chunks)
          </span>
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="post-file-attachment"
      className="flex items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/80 px-3 py-2.5"
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <div className="h-9 w-9 rounded-lg bg-slate-800 flex items-center justify-center shrink-0">
          <FileText className="h-4 w-4 text-cyan-400" />
        </div>
        <div className="min-w-0">
          <div className="text-xs font-medium text-slate-200 truncate">
            {manifest.name}
          </div>
          <div className="text-[11px] text-slate-500 flex items-center gap-1.5">
            <span>{formatBytes(manifest.size)}</span>
            <span>·</span>
            <span className="font-mono">{manifest.hash.slice(0, 10)}…</span>
          </div>
        </div>
      </div>

      {loading ? (
        <Loader2 className="h-4 w-4 animate-spin text-cyan-400 shrink-0" />
      ) : url ? (
        <a
          href={url}
          download={manifest.name}
          className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-cyan-300 hover:bg-slate-700 shrink-0"
        >
          <Download className="h-3.5 w-3.5" />
          Download
        </a>
      ) : (
        <span className="text-[11px] text-slate-500 shrink-0">Waiting for peer…</span>
      )}
    </div>
  );
}

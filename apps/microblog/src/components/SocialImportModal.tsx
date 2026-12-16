"use client";

import React, { useState } from "react";
import { CheckCircle2, CloudDownload, Loader2, X } from "lucide-react";
import type { BlobManifest, TaiiNetClient } from "taiinet";
import type { MicroblogSchema } from "@/lib/schema";

interface ImportedSocialPost {
  id: string;
  platform: "bluesky" | "mastodon";
  text: string;
  createdAt: number;
  tags: string[];
  media: { url: string; mimeType: string; name: string }[];
}

interface SocialImportModalProps {
  client: TaiiNetClient<MicroblogSchema>;
  onClose: () => void;
}

export function SocialImportModal({ client, onClose }: SocialImportModalProps) {
  const [platform, setPlatform] = useState<"bluesky" | "mastodon">("bluesky");
  const [handle, setHandle] = useState("");
  const [limit, setLimit] = useState(15);
  const [includeMedia, setIncludeMedia] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    imported: number;
    skipped: number;
    mediaCount: number;
    accountName: string;
  } | null>(null);

  const handleImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!handle.trim() || loading) return;
    setLoading(true);
    setError(null);
    setResult(null);

    try {
      const res = await fetch(
        `/api/social-import?platform=${encodeURIComponent(platform)}&handle=${encodeURIComponent(handle.trim())}&limit=${limit}`,
      );
      const data = (await res.json()) as {
        error?: string;
        profile?: {
          displayName: string;
          handle: string;
          bio: string;
          avatarUrl?: string;
        };
        posts?: ImportedSocialPost[];
      };

      if (!res.ok || data.error) {
        throw new Error(data.error || `Failed to load feed (${res.status})`);
      }

      const posts = data.posts ?? [];
      if (posts.length === 0) {
        throw new Error("No public posts found for that handle.");
      }

      const pubkey = client.getIdentity().pubkey;
      let imported = 0;
      let skipped = 0;
      let mediaCount = 0;

      // Chronological oldest -> newest
      const sorted = [...posts].sort((a, b) => a.createdAt - b.createdAt);

      for (const post of sorted) {
        const localId = `${post.platform}:${post.id}`;
        const entityId = `${pubkey}:${localId}`;
        const existing = await client.collection("posts").get(entityId);
        if (existing) {
          skipped++;
          continue;
        }

        const attachments: BlobManifest[] = [];
        if (includeMedia && post.media.length > 0) {
          for (const m of post.media.slice(0, 2)) {
            try {
              const mRes = await fetch(
                `/api/social-import?mediaUrl=${encodeURIComponent(m.url)}`,
              );
              if (!mRes.ok) continue;
              const bytes = new Uint8Array(await mRes.arrayBuffer());
              if (
                bytes.byteLength === 0 ||
                bytes.byteLength > 8 * 1024 * 1024
              ) {
                continue;
              }
              const manifest = await client.putBlob(bytes, {
                name: m.name,
                mimeType: mRes.headers.get("content-type") || m.mimeType,
              });
              attachments.push(manifest);
              mediaCount++;
            } catch {
              // ignore unreadable media
            }
          }
        }

        await client.collection("posts").put(
          {
            author: pubkey,
            text: post.text,
            tags: post.tags,
            ...(attachments.length > 0 ? { attachments } : {}),
          },
          {
            localId,
            createdAt: post.createdAt,
          },
        );
        imported++;
      }

      setResult({
        imported,
        skipped,
        mediaCount,
        accountName: data.profile?.displayName || handle.trim(),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to import posts");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      data-testid="social-import-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4"
    >
      <div className="w-full max-w-md border border-zinc-700 bg-[#0e0e11] shadow-2xl">
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <CloudDownload className="h-4 w-4 text-emerald-400 shrink-0" />
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">
                Import Public Feed
              </h2>
              <p className="font-mono text-[11px] text-zinc-500">
                Sign &amp; re-publish posts + media from Bluesky or Mastodon
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={loading}
            className="p-1.5 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100 transition"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleImport} className="p-5 space-y-4">
          <div className="grid grid-cols-2 gap-px bg-zinc-800 border border-zinc-800">
            <button
              type="button"
              data-testid="tab-import-bluesky"
              onClick={() => {
                setPlatform("bluesky");
                setError(null);
              }}
              className={`px-3 py-2 font-mono text-xs font-medium transition ${
                platform === "bluesky"
                  ? "bg-zinc-100 text-zinc-950"
                  : "bg-[#09090b] text-zinc-400 hover:text-zinc-200"
              }`}
            >
              Bluesky
            </button>
            <button
              type="button"
              data-testid="tab-import-mastodon"
              onClick={() => {
                setPlatform("mastodon");
                setError(null);
              }}
              className={`px-3 py-2 font-mono text-xs font-medium transition ${
                platform === "mastodon"
                  ? "bg-zinc-100 text-zinc-950"
                  : "bg-[#09090b] text-zinc-400 hover:text-zinc-200"
              }`}
            >
              Mastodon
            </button>
          </div>

          <div className="space-y-1.5">
            <label className="font-mono text-[11px] uppercase tracking-wider text-zinc-400">
              {platform === "bluesky" ? "Bluesky handle" : "Mastodon handle"}
            </label>
            <input
              data-testid="input-social-handle"
              type="text"
              placeholder={
                platform === "bluesky"
                  ? "e.g. bsky.app or yourname.bsky.social"
                  : "e.g. gargron@mastodon.social"
              }
              value={handle}
              onChange={(e) => setHandle(e.target.value)}
              className="w-full border border-zinc-800 bg-[#09090b] px-3 py-2 text-xs font-mono text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-500 focus:outline-none"
            />
          </div>

          <div className="flex items-center justify-between gap-3 text-xs text-zinc-300">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={includeMedia}
                onChange={(e) => setIncludeMedia(e.target.checked)}
                className="accent-emerald-400"
              />
              Chunk &amp; seed images/videos
            </label>
            <select
              value={limit}
              onChange={(e) => setLimit(Number(e.target.value))}
              className="border border-zinc-800 bg-[#09090b] px-2 py-1 font-mono text-xs text-zinc-200 focus:border-zinc-500 focus:outline-none"
            >
              <option value={10}>Latest 10</option>
              <option value={20}>Latest 20</option>
              <option value={40}>Latest 40</option>
            </select>
          </div>

          {error && (
            <div
              data-testid="social-import-error"
              className="border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300"
            >
              {error}
            </div>
          )}

          {result && (
            <div
              data-testid="social-import-result"
              className="border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-200 space-y-1"
            >
              <div className="inline-flex items-center gap-1.5 font-semibold text-emerald-300">
                <CheckCircle2 className="h-4 w-4" /> Imported from{" "}
                {result.accountName}
              </div>
              <div className="font-mono text-[11px]">
                {result.imported} signed &amp; published
                {result.mediaCount > 0
                  ? ` · ${result.mediaCount} blobs seeded`
                  : ""}
                {result.skipped > 0
                  ? ` · ${result.skipped} duplicates skipped`
                  : ""}
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2 border-t border-zinc-800">
            <button
              type="button"
              onClick={onClose}
              disabled={loading}
              className="border border-zinc-700 bg-zinc-900 px-4 py-2 text-xs font-medium text-zinc-300 hover:bg-zinc-800 transition"
            >
              {result ? "Done" : "Cancel"}
            </button>
            <button
              type="submit"
              data-testid="btn-run-social-import"
              disabled={loading || !handle.trim()}
              className="inline-flex items-center gap-1.5 bg-zinc-100 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-white disabled:opacity-40 transition"
            >
              {loading ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> Importing…
                </>
              ) : (
                <>
                  <CloudDownload className="h-3.5 w-3.5" /> Import Now
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

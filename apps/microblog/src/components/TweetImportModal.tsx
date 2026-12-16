"use client";

import React, { useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  FileUp,
  Image as ImageIcon,
  Loader2,
  Upload,
  X,
} from "lucide-react";
import type { BlobManifest, TaiiNetClient } from "taiinet";
import type { MicroblogSchema } from "@/lib/schema";
import {
  matchArchiveMediaFiles,
  type ParsedTweet,
  parseTwitterArchiveText,
} from "@/lib/twitter-import";

interface TweetImportModalProps {
  client: TaiiNetClient<MicroblogSchema>;
  onClose: () => void;
}

export function TweetImportModal({ client, onClose }: TweetImportModalProps) {
  const [parsedTweets, setParsedTweets] = useState<ParsedTweet[]>([]);
  const [mediaFiles, setMediaFiles] = useState<File[]>([]);
  const [includeReplies, setIncludeReplies] = useState(false);
  const [includeRetweets, setIncludeRetweets] = useState(false);
  const [maxToImport, setMaxToImport] = useState<number>(200);
  const [rawPaste, setRawPaste] = useState("");
  const [showPaste, setShowPaste] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState<{
    done: number;
    total: number;
    imported: number;
    skipped: number;
    mediaAttached: number;
  } | null>(null);

  const archiveInputRef = useRef<HTMLInputElement | null>(null);
  const mediaInputRef = useRef<HTMLInputElement | null>(null);

  const filteredTweets = useMemo(() => {
    const list = parsedTweets.filter((t) => {
      if (!includeReplies && t.isReply) return false;
      if (!includeRetweets && t.isRetweet) return false;
      return true;
    });
    // Keep the most recent `maxToImport` tweets if archive is huge
    return maxToImport > 0 && list.length > maxToImport
      ? list.slice(list.length - maxToImport)
      : list;
  }, [parsedTweets, includeReplies, includeRetweets, maxToImport]);

  const handleFilesSelected = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setError(null);
    setProgress(null);

    const archiveFiles: File[] = [];
    const extraMedia: File[] = [];
    for (const f of Array.from(files)) {
      if (f.name.endsWith(".js") || f.name.endsWith(".json")) {
        archiveFiles.push(f);
      } else {
        extraMedia.push(f);
      }
    }

    if (extraMedia.length > 0) {
      setMediaFiles((prev) => [...prev, ...extraMedia]);
    }

    if (archiveFiles.length === 0) {
      setError("Please select your Twitter archive tweets.js or tweets.json file.");
      return;
    }

    try {
      const combined: ParsedTweet[] = [];
      for (const f of archiveFiles) {
        const text = await f.text();
        const res = parseTwitterArchiveText(text);
        combined.push(...res.tweets);
      }
      if (combined.length === 0) {
        setError("No tweets were found in the selected file.");
        return;
      }
      combined.sort((a, b) => a.createdAt - b.createdAt);
      setParsedTweets(combined);
    } catch (err) {
      setError(
        err instanceof Error
          ? `Could not parse archive: ${err.message}`
          : "Could not parse Twitter archive file.",
      );
    }
  };

  const handleParsePaste = () => {
    setError(null);
    setProgress(null);
    try {
      const res = parseTwitterArchiveText(rawPaste);
      if (res.tweets.length === 0) {
        setError("No valid tweets found in pasted data.");
        return;
      }
      setParsedTweets(res.tweets);
      setShowPaste(false);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Invalid tweets.js / JSON format",
      );
    }
  };

  const handleStartImport = async () => {
    if (filteredTweets.length === 0 || importing) return;
    setImporting(true);
    setError(null);

    const total = filteredTweets.length;
    let imported = 0;
    let skipped = 0;
    let mediaAttached = 0;
    setProgress({ done: 0, total, imported: 0, skipped: 0, mediaAttached: 0 });

    const pubkey = client.getIdentity().pubkey;

    try {
      for (let i = 0; i < filteredTweets.length; i++) {
        const tw = filteredTweets[i]!;
        const localId = `tw:${tw.id}`;
        const entityId = `${pubkey}:${localId}`;

        // Deduplicate: skip if already imported under this identity
        const existing = await client.collection("posts").get(entityId);
        if (existing) {
          skipped++;
        } else {
          const matchedFiles = matchArchiveMediaFiles(tw, mediaFiles);
          const attachments: BlobManifest[] = [];
          for (const file of matchedFiles) {
            try {
              const bytes = new Uint8Array(await file.arrayBuffer());
              const manifest = await client.putBlob(bytes, {
                name: file.name,
                mimeType: file.type || "image/jpeg",
              });
              attachments.push(manifest);
              mediaAttached++;
            } catch {
              // skip oversized or unreadable media file
            }
          }

          await client.collection("posts").put(
            {
              author: pubkey,
              text: tw.text,
              tags: tw.tags,
              ...(attachments.length > 0 ? { attachments } : {}),
            },
            {
              localId,
              createdAt: tw.createdAt,
            },
          );
          imported++;
        }

        if ((i + 1) % 5 === 0 || i === filteredTweets.length - 1) {
          setProgress({
            done: i + 1,
            total,
            imported,
            skipped,
            mediaAttached,
          });
          await new Promise((r) => setTimeout(r, 0));
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Import interrupted");
    } finally {
      setImporting(false);
    }
  };

  const isComplete =
    progress !== null && !importing && progress.done === progress.total;

  return (
    <div
      data-testid="tweet-import-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4"
    >
      <div className="w-full max-w-lg rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="h-8 w-8 rounded-xl bg-cyan-500/15 border border-cyan-500/30 flex items-center justify-center">
              <Upload className="h-4 w-4 text-cyan-400" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                Import My Tweets
              </h2>
              <p className="text-[11px] text-slate-400">
                Move your Twitter / X archive directly onto your TaiiNet identity
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={importing}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 max-h-[80vh] overflow-y-auto">
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5 text-xs text-slate-300 space-y-1.5">
            <div className="font-medium text-slate-200">
              How to get your Twitter / X archive:
            </div>
            <ol className="list-decimal list-inside space-y-1 text-slate-400 text-[11px]">
              <li>
                On X/Twitter, open{" "}
                <strong className="text-slate-300">
                  Settings → Your Account → Download an archive of your data
                </strong>
                .
              </li>
              <li>
                Unzip the archive and select{" "}
                <code className="text-cyan-300">data/tweets.js</code> (or any
                JSON tweet export) below.
              </li>
              <li>
                Original timestamps & hashtags are preserved, signed with your
                Ed25519 key, and re-importing skips duplicates automatically.
              </li>
            </ol>
          </div>

          {/* File Pickers */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <input
              ref={archiveInputRef}
              data-testid="input-twitter-archive"
              type="file"
              accept=".js,.json"
              multiple
              onChange={(e) => void handleFilesSelected(e.target.files)}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => archiveInputRef.current?.click()}
              disabled={importing}
              className="flex items-center justify-center gap-2 rounded-xl border border-dashed border-cyan-500/40 bg-cyan-500/5 px-3 py-3 text-xs font-medium text-cyan-300 hover:bg-cyan-500/10 transition"
            >
              <FileUp className="h-4 w-4" />
              Select tweets.js / JSON
            </button>

            <input
              ref={mediaInputRef}
              data-testid="input-twitter-media"
              type="file"
              accept="image/*,video/*"
              multiple
              onChange={(e) => {
                if (e.target.files) {
                  setMediaFiles(Array.from(e.target.files));
                }
              }}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => mediaInputRef.current?.click()}
              disabled={importing}
              className="flex items-center justify-center gap-2 rounded-xl border border-dashed border-slate-700 bg-slate-950/60 px-3 py-3 text-xs font-medium text-slate-300 hover:bg-slate-800 transition"
            >
              <ImageIcon className="h-4 w-4 text-indigo-400" />
              {mediaFiles.length > 0
                ? `${mediaFiles.length} media files selected`
                : "Optional: tweets_media/"}
            </button>
          </div>

          <button
            type="button"
            onClick={() => setShowPaste((v) => !v)}
            className="text-[11px] text-slate-400 hover:text-cyan-300 underline"
          >
            {showPaste ? "Hide raw paste box" : "Or paste tweets.js / JSON directly"}
          </button>

          {showPaste && (
            <div className="space-y-2">
              <textarea
                data-testid="textarea-twitter-paste"
                rows={4}
                placeholder='Paste window.YTD.tweets.part0 = [...] or JSON array here...'
                value={rawPaste}
                onChange={(e) => setRawPaste(e.target.value)}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 p-2.5 text-xs font-mono text-slate-200 focus:border-cyan-500 focus:outline-none"
              />
              <button
                type="button"
                data-testid="btn-parse-paste"
                onClick={handleParsePaste}
                className="rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-medium text-cyan-300 hover:bg-slate-700"
              >
                Parse Pasted Tweets
              </button>
            </div>
          )}

          {/* Parsed Summary & Filters */}
          {parsedTweets.length > 0 && (
            <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-3.5 space-y-3">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-300 font-medium">
                  Ready to import{" "}
                  <strong
                    data-testid="import-ready-count"
                    className="text-cyan-300"
                  >
                    {filteredTweets.length}
                  </strong>{" "}
                  of {parsedTweets.length} parsed tweets
                </span>
              </div>

              <div className="flex flex-wrap gap-4 text-xs text-slate-300">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeReplies}
                    onChange={(e) => setIncludeReplies(e.target.checked)}
                    className="rounded border-slate-600 bg-slate-900 accent-cyan-500"
                  />
                  Include replies
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeRetweets}
                    onChange={(e) => setIncludeRetweets(e.target.checked)}
                    className="rounded border-slate-600 bg-slate-900 accent-cyan-500"
                  />
                  Include retweets
                </label>
              </div>

              <label className="flex items-center justify-between text-xs text-slate-400">
                <span>Max most recent tweets to import:</span>
                <select
                  value={maxToImport}
                  onChange={(e) => setMaxToImport(Number(e.target.value))}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-200"
                >
                  <option value={50}>Latest 50</option>
                  <option value={200}>Latest 200</option>
                  <option value={500}>Latest 500</option>
                  <option value={0}>All ({parsedTweets.length})</option>
                </select>
              </label>

              {/* Preview first 2 tweets */}
              {filteredTweets.length > 0 && (
                <div className="space-y-1.5 pt-2 border-t border-slate-800">
                  <div className="text-[10px] uppercase tracking-wider text-slate-500">
                    Preview
                  </div>
                  {filteredTweets.slice(-2).reverse().map((tw) => (
                    <div
                      key={tw.id}
                      className="rounded-lg bg-slate-900/90 border border-slate-800 px-2.5 py-2 text-[11px] text-slate-300"
                    >
                      <div className="text-[10px] text-slate-500 mb-0.5">
                        {new Date(tw.createdAt).toLocaleString()}
                      </div>
                      <div className="line-clamp-2">{tw.text}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {error && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}

          {progress && (
            <div
              data-testid="import-progress"
              className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 space-y-2"
            >
              <div className="flex items-center justify-between text-xs">
                <span className="inline-flex items-center gap-1.5 font-medium text-emerald-300">
                  {isComplete ? (
                    <>
                      <CheckCircle2 className="h-4 w-4" /> Import complete!
                    </>
                  ) : (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" /> Signing &
                      publishing…
                    </>
                  )}
                </span>
                <span className="font-mono text-emerald-200">
                  {progress.done} / {progress.total}
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-emerald-400 transition-all"
                  style={{
                    width: `${Math.round((progress.done / Math.max(1, progress.total)) * 100)}%`,
                  }}
                />
              </div>
              <div className="text-[11px] text-emerald-200/80">
                Imported {progress.imported} posts
                {progress.mediaAttached > 0
                  ? ` · ${progress.mediaAttached} media blobs`
                  : ""}
                {progress.skipped > 0
                  ? ` · ${progress.skipped} duplicates skipped`
                  : ""}
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-800 px-5 py-3.5 bg-slate-900/90">
          <button
            type="button"
            onClick={onClose}
            disabled={importing}
            className="rounded-xl border border-slate-700 px-4 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800 disabled:opacity-40"
          >
            {isComplete ? "Done" : "Cancel"}
          </button>
          <button
            type="button"
            data-testid="btn-confirm-import"
            disabled={importing || filteredTweets.length === 0}
            onClick={() => void handleStartImport()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {importing ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> Importing…
              </>
            ) : (
              <>
                <Upload className="h-3.5 w-3.5" /> Import{" "}
                {filteredTweets.length > 0 ? `${filteredTweets.length} Tweets` : ""}
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  Heart,
  ImagePlus,
  MessageSquare,
  Paperclip,
  Repeat2,
  Send,
  ShieldAlert,
  Trash2,
  X,
} from "lucide-react";
import type { BlobManifest, TaiiNetClient } from "taiinet";
import { PostAttachmentItem } from "@/components/BlobMedia";
import { extractPastedFiles } from "@/lib/media";
import { formatBytes, type MicroblogSchema } from "@/lib/schema";
import type { CoreMessageItem, ThreadTreeNode } from "@/lib/threads";

export interface InlineReplyComposerProps {
  client: TaiiNetClient<MicroblogSchema> | null;
  placeholder?: string;
  maxLength?: number;
  allowAttachments?: boolean;
  replyingToLabel?: string;
  onSubmit: (text: string, attachments: BlobManifest[]) => Promise<void> | void;
  onCancel: () => void;
}

/**
 * Shared inline reply composer used directly underneath any Tweet, nested reply,
 * or Server Channel message (never hijacking the top-level New Post box).
 */
export function InlineReplyComposer({
  client,
  placeholder = "Write an inline reply… (Ctrl+V to paste image)",
  maxLength = 280,
  allowAttachments = true,
  replyingToLabel,
  onSubmit,
  onCancel,
}: InlineReplyComposerProps) {
  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<BlobManifest[]>([]);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const uploadFiles = async (files: File[]) => {
    if (!client || files.length === 0) return;
    setUploading(true);
    setError(null);
    try {
      const uploaded: BlobManifest[] = [];
      for (const file of files.slice(0, 4)) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const manifest = await client.putBlob(bytes, {
          name: file.name,
          mimeType: file.type || "application/octet-stream",
        });
        uploaded.push(manifest);
      }
      setAttachments((prev) => [...prev, ...uploaded].slice(0, 4));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const clean = text.trim();
    if (!clean && attachments.length === 0) return;
    const effectiveText = clean || `Shared ${attachments[0]!.name}`;
    if (effectiveText.length > maxLength) {
      setError(`Reply must be ${maxLength} characters or fewer.`);
      return;
    }
    setError(null);
    const toSendAtts = attachments;
    setText("");
    setAttachments([]);
    await onSubmit(effectiveText, toSendAtts);
  };

  return (
    <form
      data-testid="inline-reply-form"
      onClick={(e) => e.stopPropagation()}
      onSubmit={(e) => void handleSubmit(e)}
      className="mt-2.5 border border-zinc-700/80 bg-[#09090b] p-3 space-y-2"
    >
      {replyingToLabel && (
        <div className="flex items-center justify-between font-mono text-[10px] text-emerald-400">
          <span className="truncate">Replying inline to {replyingToLabel}</span>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onCancel();
            }}
            className="text-zinc-500 hover:text-zinc-200 ml-2 shrink-0"
            title="Cancel reply"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      <textarea
        ref={inputRef}
        data-testid="inline-reply-input"
        rows={2}
        maxLength={maxLength + 40}
        placeholder={placeholder}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            onCancel();
          } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            void handleSubmit(e);
          }
        }}
        onPaste={(e) => {
          if (!allowAttachments) return;
          const pasted = extractPastedFiles(e.clipboardData);
          if (pasted.length > 0) {
            e.preventDefault();
            void uploadFiles(pasted);
          }
        }}
        className="w-full resize-none border border-zinc-800 bg-[#0e0e11] p-2 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-500 focus:outline-none"
      />

      {attachments.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {attachments.map((att) => (
            <span
              key={att.hash}
              className="inline-flex items-center gap-1 border border-zinc-800 bg-[#0e0e11] px-2 py-0.5 font-mono text-[10px] text-zinc-300"
            >
              <Paperclip className="h-2.5 w-2.5 text-emerald-400" />
              <span className="max-w-[130px] truncate">{att.name}</span>
              <span className="text-zinc-500">({formatBytes(att.size)})</span>
              <button
                type="button"
                onClick={() =>
                  setAttachments((prev) =>
                    prev.filter((a) => a.hash !== att.hash),
                  )
                }
                className="text-zinc-500 hover:text-rose-400"
              >
                <X className="h-2.5 w-2.5" />
              </button>
            </span>
          ))}
        </div>
      )}

      {error && <div className="font-mono text-[11px] text-rose-400">{error}</div>}

      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {allowAttachments && (
            <>
              <input
                ref={fileRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) {
                    void uploadFiles(Array.from(e.target.files));
                    e.target.value = "";
                  }
                }}
              />
              <button
                type="button"
                disabled={!client || uploading}
                onClick={() => fileRef.current?.click()}
                className="inline-flex items-center gap-1 border border-zinc-800 bg-zinc-900 px-2 py-1 font-mono text-[10px] text-zinc-300 hover:border-zinc-600 disabled:opacity-40"
              >
                <ImagePlus className="h-3 w-3 text-emerald-400" />
                {uploading ? "Chunking…" : "Attach"}
              </button>
            </>
          )}
          <span
            className={`font-mono text-[10px] tabular-nums ${
              text.length > maxLength ? "text-rose-400" : "text-zinc-500"
            }`}
          >
            {text.length}/{maxLength}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onCancel();
            }}
            className="border border-zinc-800 bg-zinc-900 px-2.5 py-1 font-mono text-[10px] text-zinc-400 hover:text-zinc-200"
          >
            Cancel
          </button>
          <button
            type="submit"
            data-testid="inline-reply-submit"
            disabled={
              !client ||
              uploading ||
              (!text.trim() && attachments.length === 0) ||
              text.length > maxLength
            }
            className="inline-flex items-center gap-1 bg-zinc-100 px-3 py-1 font-mono text-[10px] font-semibold text-zinc-950 hover:bg-white disabled:opacity-40"
          >
            <Send className="h-3 w-3" />
            Reply
          </button>
        </div>
      </div>
    </form>
  );
}

export interface ThreadTreeProps<T extends CoreMessageItem> {
  nodes: ThreadTreeNode<T>[];
  client: TaiiNetClient<MicroblogSchema> | null;
  myPubkey: string;
  activeReplyTargetId: string | null;
  onStartReply: (item: T) => void;
  onCancelReply: () => void;
  onSubmitReply: (
    parent: T,
    text: string,
    attachments: BlobManifest[],
  ) => Promise<void> | void;
  renderHeader: (item: T) => React.ReactNode;
  renderBody: (item: T) => React.ReactNode;
  getAuthorLabel: (item: T) => string;
  maxReplyLength?: number;
  allowAttachments?: boolean;
  /** Optional like/repost summary for Public Feed tweets */
  reactions?: {
    getLikeCount: (id: string) => number;
    isLikedByMe: (id: string) => boolean;
    onToggleLike: (id: string) => void;
    getRepostCount: (id: string) => number;
    isRepostedByMe: (id: string) => boolean;
    onToggleRepost: (id: string) => void;
  };
  canDelete?: (item: T) => boolean;
  onDelete?: (item: T) => void;
  /** Optional custom testid for reply nodes (defaults to "reply-card") */
  nodeTestId?: string;
  /** Max sibling replies shown before showing a "Load more" button (0 = unlimited) */
  pageSize?: number;
  /** Optional recursive sibling comparator (e.g. sort by likes or newest first) */
  sortNodes?: (a: ThreadTreeNode<T>, b: ThreadTreeNode<T>) => number;
}

/**
 * Shared recursive threaded reply renderer used by BOTH Public Feed tweets
 * and Server Channel threads. Preserves immutable `"Message deleted"` tombstones
 * whenever a deleted item still has live replies below it.
 */
export function ThreadTree<T extends CoreMessageItem>({
  nodes,
  client,
  myPubkey,
  activeReplyTargetId,
  onStartReply,
  onCancelReply,
  onSubmitReply,
  renderHeader,
  renderBody,
  getAuthorLabel,
  maxReplyLength = 280,
  allowAttachments = true,
  reactions,
  canDelete,
  onDelete,
  nodeTestId = "reply-card",
  pageSize = 0,
  sortNodes,
}: ThreadTreeProps<T>) {
  const [visibleLimit, setVisibleLimit] = useState<number>(
    pageSize > 0 ? pageSize : Number.MAX_SAFE_INTEGER,
  );

  if (nodes.length === 0) return null;

  const orderedNodes = sortNodes ? [...nodes].sort(sortNodes) : nodes;
  const shownNodes =
    pageSize > 0 ? orderedNodes.slice(0, visibleLimit) : orderedNodes;
  const remainingCount = orderedNodes.length - shownNodes.length;

  return (
    <div className="space-y-2">
      {shownNodes.map((node) => {
        const { item, isTombstone, children } = node;
        const isReplyingHere = activeReplyTargetId === item.entityId;
        const showDelete =
          !isTombstone &&
          onDelete &&
          (canDelete ? canDelete(item) : item.pubkey === myPubkey);

        return (
          <div
            key={item.entityId}
            className="relative pl-3.5 border-l-2 border-zinc-800 hover:border-zinc-700 transition-colors"
          >
            {isTombstone ? (
              <div
                data-testid="deleted-tombstone"
                data-entity-id={item.entityId}
                onClick={(e) => e.stopPropagation()}
                className="border border-dashed border-zinc-800 bg-[#09090b]/80 px-3 py-2 flex items-center justify-between gap-2 text-zinc-500"
              >
                <div className="inline-flex items-center gap-2 font-mono text-[11px] italic">
                  <ShieldAlert className="h-3.5 w-3.5 text-zinc-600 shrink-0" />
                  <span>{item.deletedReason || "Message deleted"}</span>
                </div>
                <span className="font-mono text-[9px] uppercase tracking-wider text-zinc-600 shrink-0">
                  context preserved
                </span>
              </div>
            ) : (
              <div
                data-testid={nodeTestId}
                data-entity-id={item.entityId}
                onClick={(e) => e.stopPropagation()}
                className="bg-[#09090b] border border-zinc-800/80 p-3 space-y-2"
              >
                <div className="flex items-start justify-between gap-2">
                  {renderHeader(item)}
                  {showDelete && (
                    <button
                      type="button"
                      data-testid="btn-delete-reply"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDelete(item);
                      }}
                      className="text-zinc-600 hover:text-rose-400 p-0.5 transition"
                      title="Delete message"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  )}
                </div>

                <div className="text-xs text-zinc-300 whitespace-pre-wrap break-words leading-relaxed">
                  {renderBody(item)}
                </div>

                {item.attachments && item.attachments.length > 0 && (
                  <div className="space-y-1.5">
                    {item.attachments.map((att) => (
                      <PostAttachmentItem
                        key={att.hash}
                        client={client}
                        manifest={att}
                      />
                    ))}
                  </div>
                )}

                <div className="flex items-center gap-4 pt-0.5 font-mono text-[10px] text-zinc-500">
                  <button
                    type="button"
                    data-testid="btn-reply-nested"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (isReplyingHere) onCancelReply();
                      else onStartReply(item);
                    }}
                    className={`inline-flex items-center gap-1 transition ${
                      isReplyingHere
                        ? "text-emerald-400"
                        : "hover:text-zinc-200"
                    }`}
                  >
                    <MessageSquare className="h-3 w-3" />
                    <span>Reply</span>
                    {children.length > 0 && (
                      <span className="text-zinc-600">({children.length})</span>
                    )}
                  </button>

                  {reactions && (
                    <>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          reactions.onToggleLike(item.entityId);
                        }}
                        className={`inline-flex items-center gap-1 transition ${
                          reactions.isLikedByMe(item.entityId)
                            ? "text-rose-400 font-semibold"
                            : "hover:text-rose-400"
                        }`}
                      >
                        <Heart
                          className={`h-3 w-3 ${
                            reactions.isLikedByMe(item.entityId)
                              ? "fill-rose-400"
                              : ""
                          }`}
                        />
                        <span className="tabular-nums">
                          {reactions.getLikeCount(item.entityId)}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          reactions.onToggleRepost(item.entityId);
                        }}
                        className={`inline-flex items-center gap-1 transition ${
                          reactions.isRepostedByMe(item.entityId)
                            ? "text-emerald-400 font-semibold"
                            : "hover:text-emerald-400"
                        }`}
                      >
                        <Repeat2 className="h-3 w-3" />
                        <span className="tabular-nums">
                          {reactions.getRepostCount(item.entityId)}
                        </span>
                      </button>
                    </>
                  )}
                </div>

                {isReplyingHere && (
                  <InlineReplyComposer
                    client={client}
                    maxLength={maxReplyLength}
                    allowAttachments={allowAttachments}
                    replyingToLabel={getAuthorLabel(item)}
                    onCancel={onCancelReply}
                    onSubmit={async (txt, atts) => {
                      await onSubmitReply(item, txt, atts);
                    }}
                  />
                )}
              </div>
            )}

            {children.length > 0 && (
              <div className="mt-2">
                <ThreadTree
                  nodes={children}
                  client={client}
                  myPubkey={myPubkey}
                  activeReplyTargetId={activeReplyTargetId}
                  onStartReply={onStartReply}
                  onCancelReply={onCancelReply}
                  onSubmitReply={onSubmitReply}
                  renderHeader={renderHeader}
                  renderBody={renderBody}
                  getAuthorLabel={getAuthorLabel}
                  maxReplyLength={maxReplyLength}
                  allowAttachments={allowAttachments}
                  reactions={reactions}
                  canDelete={canDelete}
                  onDelete={onDelete}
                  nodeTestId={nodeTestId}
                  pageSize={pageSize > 0 ? Math.max(3, Math.floor(pageSize * 0.6)) : 0}
                  sortNodes={sortNodes}
                />
              </div>
            )}
          </div>
        );
      })}

      {remainingCount > 0 && (
        <button
          type="button"
          data-testid="btn-load-more-replies"
          onClick={(e) => {
            e.stopPropagation();
            setVisibleLimit((prev) => prev + (pageSize > 0 ? pageSize : 5));
          }}
          className="ml-3.5 inline-flex items-center gap-1.5 border border-zinc-800 bg-[#09090b] px-3 py-1.5 font-mono text-[10px] text-emerald-400 hover:border-zinc-600 hover:text-emerald-300 transition"
        >
          Load more replies ({remainingCount} remaining)
        </button>
      )}
    </div>
  );
}

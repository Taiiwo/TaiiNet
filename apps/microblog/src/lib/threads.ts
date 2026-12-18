import type { BlobManifest } from "taiinet";

/**
 * Unified Core Message/Post representation shared across BOTH Public Feed posts ("tweets")
 * and Server Channel messages (Chat / Forum / Kanban / Threads).
 *
 * Replies for tweets and threads for chat messages are architecturally identical:
 * every item links to its direct parent (`replyTo`) and root ancestor (`threadId`),
 * and deleted items with live descendants are preserved as immutable `"Message deleted"`
 * tombstones so replies can NEVER be reparented or misrepresented out of context.
 */
export interface CoreMessageItem {
  entityId: string;
  pubkey: string;
  createdAt: number;
  text: string;
  tags: string[];
  replyTo?: string;
  threadId?: string;
  title?: string;
  attachments?: BlobManifest[];
  deleted?: boolean;
  deletedReason?: string;
}

export interface ThreadTreeNode<T extends CoreMessageItem = CoreMessageItem> {
  item: T;
  depth: number;
  /** True when the item was deleted/moderated but kept as a context-preserving tombstone */
  isTombstone: boolean;
  children: ThreadTreeNode<T>[];
}

export interface ThreadIndex<T extends CoreMessageItem = CoreMessageItem> {
  byId: Map<string, T>;
  /** Direct children grouped by parent entityId (sorted chronologically) */
  childrenByParent: Map<string, T[]>;
  /** Whether an entity has at least one non-deleted descendant anywhere below it */
  hasLiveDescendants: (entityId: string) => boolean;
  /** Total count of non-deleted descendants anywhere under this entity */
  countLiveDescendants: (entityId: string) => number;
  /** Builds the recursive nested reply tree directly beneath `parentId`, preserving tombstones */
  buildSubtree: (parentId: string, maxDepth?: number) => ThreadTreeNode<T>[];
  /** Resolves the top-most ancestor entityId for any message/post */
  resolveRootId: (item: Pick<CoreMessageItem, "entityId" | "replyTo" | "threadId">) => string;
}

/**
 * Builds a unified causal thread index over any stream of CoreMessageItems
 * (Public Feed tweets OR Server Channel messages).
 */
export function buildThreadIndex<T extends CoreMessageItem>(
  items: readonly T[],
): ThreadIndex<T> {
  const byId = new Map<string, T>();
  for (const item of items) {
    byId.set(item.entityId, item);
  }

  const childrenByParent = new Map<string, T[]>();
  for (const item of items) {
    // Anchor under direct `replyTo`, or fall back to `threadId` for legacy channel replies
    const parentKey =
      item.replyTo && item.replyTo !== item.entityId
        ? item.replyTo
        : item.threadId && item.threadId !== item.entityId
          ? item.threadId
          : null;
    if (!parentKey) continue;
    const list = childrenByParent.get(parentKey) ?? [];
    list.push(item);
    childrenByParent.set(parentKey, list);
  }

  for (const list of childrenByParent.values()) {
    list.sort((a, b) =>
      a.createdAt !== b.createdAt
        ? a.createdAt - b.createdAt
        : a.entityId < b.entityId
          ? -1
          : 1,
    );
  }

  const liveCountCache = new Map<string, number>();

  const countLiveDescendants = (
    entityId: string,
    visited = new Set<string>(),
  ): number => {
    const cached = liveCountCache.get(entityId);
    if (cached !== undefined) return cached;
    if (visited.has(entityId)) return 0;
    visited.add(entityId);

    let total = 0;
    const direct = childrenByParent.get(entityId) ?? [];
    for (const child of direct) {
      if (!child.deleted) total += 1;
      total += countLiveDescendants(child.entityId, visited);
    }
    liveCountCache.set(entityId, total);
    return total;
  };

  const hasLiveDescendants = (entityId: string): boolean =>
    countLiveDescendants(entityId) > 0;

  const buildSubtree = (
    parentId: string,
    maxDepth = 8,
    depth = 0,
    visited = new Set<string>(),
  ): ThreadTreeNode<T>[] => {
    if (depth > maxDepth || visited.has(parentId)) return [];
    visited.add(parentId);

    const direct = childrenByParent.get(parentId) ?? [];
    const nodes: ThreadTreeNode<T>[] = [];
    for (const child of direct) {
      const childLiveDescendants = countLiveDescendants(child.entityId);
      // Prune deleted leaf nodes (no live replies below them);
      // KEEP deleted nodes that have live replies as immutable tombstones!
      if (child.deleted && childLiveDescendants === 0) continue;

      nodes.push({
        item: child,
        depth,
        isTombstone: Boolean(child.deleted),
        children: buildSubtree(
          child.entityId,
          maxDepth,
          depth + 1,
          new Set(visited),
        ),
      });
    }
    return nodes;
  };

  const resolveRootId = (
    item: Pick<CoreMessageItem, "entityId" | "replyTo" | "threadId">,
  ): string => {
    if (item.threadId) return item.threadId;
    let curId = item.entityId;
    let parentId = item.replyTo;
    const seen = new Set<string>([curId]);
    while (parentId && !seen.has(parentId)) {
      seen.add(parentId);
      curId = parentId;
      const parent = byId.get(parentId);
      if (!parent) break;
      if (parent.threadId) return parent.threadId;
      parentId = parent.replyTo;
    }
    return curId;
  };

  return {
    byId,
    childrenByParent,
    hasLiveDescendants,
    countLiveDescendants,
    buildSubtree,
    resolveRootId,
  };
}

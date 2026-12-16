"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Discord-style smart auto-scroll hook for chat streams & thread drawers:
 * - Jumps to bottom immediately whenever `resetKey` changes (switching channel/DM/thread).
 * - Automatically scrolls to bottom when `count` grows IF the user is near the bottom.
 * - Never yanks scroll away when reading older messages; exposes `showJumpToBottom` instead.
 */
export function useAutoScroll(resetKey: string, count: number) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "auto") => {
    const el = containerRef.current;
    if (!el) return;
    stickToBottomRef.current = true;
    setShowJumpToBottom(false);
    el.scrollTo({ top: el.scrollHeight, behavior });
  }, []);

  const onScroll = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const atBottom = distanceFromBottom < 120;
    stickToBottomRef.current = atBottom;
    setShowJumpToBottom(!atBottom);
  }, []);

  // Reset to bottom when switching rooms / channels / threads
  useEffect(() => {
    stickToBottomRef.current = true;
    setShowJumpToBottom(false);
    const raf = requestAnimationFrame(() => {
      const el = containerRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    });
    return () => cancelAnimationFrame(raf);
  }, [resetKey]);

  // Auto-scroll when new messages arrive and user is anchored at the bottom
  useEffect(() => {
    if (!stickToBottomRef.current) return;
    const raf = requestAnimationFrame(() => {
      const el = containerRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    });
    return () => cancelAnimationFrame(raf);
  }, [count]);

  return { containerRef, onScroll, scrollToBottom, showJumpToBottom };
}

"use client";

import { useCallback, useRef, useState } from "react";

/**
 * Measures an element's own width. The leads table decides which columns fit
 * from this rather than the viewport, because the same table renders both
 * beside the dashboard sidebar and full-bleed on the campaign page.
 *
 * Width starts at 0 so the server and first client render agree; the real
 * measurement lands on mount.
 */
export function useElementWidth<T extends HTMLElement>(): [(node: T | null) => void, number] {
  const [width, setWidth] = useState(0);
  const observerRef = useRef<ResizeObserver | null>(null);

  // Cleanup lives here rather than in an effect: React detaches the ref
  // (node === null) on unmount, and doing it in an effect would tear down the
  // observer on StrictMode's simulated remount without ever re-observing.
  const ref = useCallback((node: T | null) => {
    observerRef.current?.disconnect();
    observerRef.current = null;
    if (!node) return;
    setWidth(node.getBoundingClientRect().width);
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(node);
    observerRef.current = observer;
  }, []);

  return [ref, width];
}

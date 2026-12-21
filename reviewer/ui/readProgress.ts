/**
 * How far through a file the reader has scrolled, drawn as a thin bar along its sticky header: on a long file, where
 * the header is all that says which file you're in, it also says how much of it is left.
 *
 * **What's on screen counts as read.** The bar is the share of the file above the bottom of the screen, so it fills
 * the moment the file's last line comes into view, and a file short enough to fit on screen is full as soon as it is.
 *
 * **One listener for the page, and only the files on screen.** A review can hold fifty files; each registers its
 * section and bar here, an `IntersectionObserver` keeps the set of those on screen, and one scroll and resize
 * listener updates just those, once the scroll has settled (`SETTLE_MS`). The bar is moved by writing its transform directly rather than
 * through React state, so scrolling never re-renders a file's thousand rows.
 */
import { useEffect, type RefObject } from "react";

/** The share of a file above the bottom of the screen, from 0 to 1. */
export function readShare(top: number, height: number, screenBottom: number): number {
  // Within a pixel counts as on screen: layout is in fractions of one, and a bottom line at 800.2 on an 800px screen
  // is visible, so the bar shouldn't stop at 99.997%.
  if (height <= 0 || top + height <= screenBottom + 1) return 1;
  return Math.min(1, Math.max(0, (screenBottom - top) / height));
}

interface Tracked {
  file: HTMLElement;
  bar: HTMLElement;
}

const tracked = new Map<Element, Tracked>();
const onScreen = new Set<Tracked>();
let observer: IntersectionObserver | null = null;
let settle: ReturnType<typeof setTimeout> | undefined;

/**
 * How long the page must be still before the bars move. Tried on Alden's ask (2026-12-01) to see whether a bar that
 * moves once the scroll has settled, easing to its new length (styles.css), is less distracting than one tracking
 * every frame.
 */
const SETTLE_MS = 150;

/**
 * Whether a file is tall enough to have a bar at all: one that fits on screen would only ever jump from empty to full
 * as it scrolled in, which says nothing and looks like a glitch (Alden, 2026-12-01).
 */
export const showsProgress = (height: number, screenHeight: number): boolean => height > screenHeight;

function draw(entry: Tracked): void {
  const box = entry.file.getBoundingClientRect();
  const shown = showsProgress(box.height, window.innerHeight);
  // Hidden rather than removed, so it keeps its place and a file that grows (a fold opened) gets its bar back.
  entry.bar.style.visibility = shown ? "" : "hidden";
  if (shown) entry.bar.style.transform = `scaleX(${readShare(box.top, box.height, window.innerHeight)})`;
}

function schedule(): void {
  clearTimeout(settle);
  settle = setTimeout(() => onScreen.forEach(draw), SETTLE_MS);
}

function start(): void {
  observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const found = tracked.get(entry.target);
      if (found === undefined) continue;
      if (entry.isIntersecting) onScreen.add(found);
      else onScreen.delete(found);
      // Drawn on its way out too, so a file scrolled past fast is left full rather than where it was last drawn.
      draw(found);
    }
  });
  window.addEventListener("scroll", schedule, { passive: true });
  window.addEventListener("resize", schedule);
}

function stop(): void {
  observer?.disconnect();
  observer = null;
  window.removeEventListener("scroll", schedule);
  window.removeEventListener("resize", schedule);
  clearTimeout(settle);
}

/** Keep `bar` showing how far through `file` the reader has scrolled, while `on` (a collapsed file has no bar). */
export function useReadProgress(
  file: RefObject<HTMLElement | null>,
  bar: RefObject<HTMLElement | null>,
  on: boolean,
): void {
  useEffect(() => {
    const section = file.current;
    const line = bar.current;
    if (!on || section === null || line === null || typeof IntersectionObserver === "undefined") return;
    const entry = { file: section, bar: line };
    if (tracked.size === 0) start();
    tracked.set(section, entry);
    observer!.observe(section);
    draw(entry);
    return () => {
      observer?.unobserve(section);
      tracked.delete(section);
      onScreen.delete(entry);
      if (tracked.size === 0) stop();
    };
  }, [file, bar, on]);
}

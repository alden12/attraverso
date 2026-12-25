import { useSyncExternalStore } from "react";

/**
 * How wide the viewer is laid out, for its narrow layouts, read from the page rather than the window (`DIST-11.1`).
 *
 * The stylesheet's narrow rules were media queries, and a media query can only read the window. Inside a VS Code tab
 * the window is briefly an iframe's default 300x150 each time the tab is shown again, before VS Code sizes it; the
 * extension keeps `<html>` at its last real size for that moment (`packages/extension/webview/keepSize.ts`), but the
 * media queries still saw 300px and drew the phone layout for a frame or two: the Next pane went, the toolbar
 * wrapped, the graph culled the cards that had left its smaller canvas and drew them all again a moment later.
 *
 * So the width is the larger of the window's and `<html>`'s, and the narrow rules key off attributes on `<html>`
 * that say which lines it is under. In a browser `<html>` is never wider than the window, so this is the window's
 * width, exactly what the media queries read. Container queries were the other way to read an element, and they do
 * not fit: a query container also becomes the box `position: fixed` pins to, and the Reviews page scrolls the
 * window with panes fixed to it.
 */

/** Below this the toolbar moves from the sidebar to the top, and the pane floats over the canvas. */
export const NARROW_PX = 700;

/**
 * Each line the stylesheet has a rule for, as the attribute set on `<html>` at or under it: `:root[data-upto-640]`
 * stands where `@media (max-width: 640px)` did, and `:root:not([data-upto-700])` where `(min-width: 701px)` did.
 */
const LINES = [600, 640, 700] as const;
export const uptoAttribute = (line: (typeof LINES)[number]): string => `data-upto-${line}`;

export const pageWidth = (): number => Math.max(window.innerWidth, document.documentElement.getBoundingClientRect().width);

const listeners = new Set<() => void>();
let width = 0;
let watching = false;

function update(): void {
  const now = pageWidth();
  if (now === width) return;
  width = now;
  for (const line of LINES) document.documentElement.toggleAttribute(uptoAttribute(line), width <= line);
  listeners.forEach((listener) => listener());
}

/**
 * Set the attributes now, before the first render, and keep them current. Called by `mountViewer`, which runs after
 * a host's own entry has set itself up, so a host's resize listener (the extension's) runs before this one does.
 */
export function watchPageWidth(): void {
  update();
  if (watching) return;
  watching = true;
  window.addEventListener("resize", update);
  // `<html>` can change size without the window doing so: the extension letting go of a kept size.
  new ResizeObserver(update).observe(document.documentElement);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Whether the viewer is laid out narrow, kept current, for the components that change with it. */
export function useNarrow(): boolean {
  return useSyncExternalStore(subscribe, () => (width === 0 ? pageWidth() : width) < NARROW_PX);
}

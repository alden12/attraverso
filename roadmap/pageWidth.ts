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
 * So the width is `<html>`'s while a host holds it at one (a side bar's can be under the 300px too), and otherwise the
 * window's, exactly what the media queries read, and the narrow rules key off attributes on `<html>` that say which
 * lines it is under. Container queries were the other way to read an element, and they do not fit: a query container
 * also becomes the box `position: fixed` pins to, and the Reviews page scrolls the window with panes fixed to it.
 */

/**
 * The phone layout's line: at or under it the toolbar moves from the sidebar to the top and the view tabs to the
 * bottom, and the pane floats over the canvas. One line for all of it: there used to be a second, at 700px, which
 * gave a window between the two the top toolbar without the rest of the phone layout, a view nobody wanted (Alden,
 * 2026-12-25), so anything wider than a phone has the sidebar.
 */
export const NARROW_PX = 640;

/** The widest a host that is always a phone is laid out: under every line of the phone's layout. */
const PHONE_PX = 600;

/**
 * The side bar's line: at or under it the logo and the buttons' labels go, to leave the project's name room. It moves
 * with the number of buttons, and `embedded.css` repeats it as `data-upto-373`, so change the two together.
 */
const SIDE_BAR_LABELS_PX = 373;

/**
 * Each line the stylesheet has a rule for, as the attribute set on `<html>` at or under it: `:root[data-upto-640]`
 * stands where `@media (max-width: 640px)` did, and `:root:not([data-upto-640])` for wider than that.
 */
const LINES = [SIDE_BAR_LABELS_PX, PHONE_PX, NARROW_PX] as const;
export const uptoAttribute = (line: (typeof LINES)[number]): string => `data-upto-${line}`;

export const pageWidth = (): number => {
  const html = document.documentElement;
  return html.style.width === "" ? window.innerWidth : html.getBoundingClientRect().width;
};

const listeners = new Set<() => void>();
let width = 0;
let watching = false;

function update(): void {
  const now = laidOutWidth();
  if (now === width) return;
  width = now;
  for (const line of LINES) document.documentElement.toggleAttribute(uptoAttribute(line), width <= line);
  listeners.forEach((listener) => listener());
}

/** A host that is always laid out as a phone, however wide it is dragged: VS Code's side bar (`DIST-28.4`). */
let alwaysPhone = false;
const laidOutWidth = (): number => (alwaysPhone ? Math.min(pageWidth(), PHONE_PX) : pageWidth());

/**
 * Set the attributes now, before the first render, and keep them current. Called by `mountViewer`, which runs after
 * a host's own entry has set itself up, so a host's resize listener (the extension's) runs before this one does.
 */
export function watchPageWidth({ phone = false } = {}): void {
  alwaysPhone = phone;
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
  return useSyncExternalStore(subscribe, () => (width === 0 ? laidOutWidth() : width) <= NARROW_PX);
}

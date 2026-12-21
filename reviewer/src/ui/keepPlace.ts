import { flushSync } from "react-dom";
import { fileId } from "./state";

/**
 * Run a change that shrinks or grows the page (collapsing a file, marking it viewed) without the view jumping: note
 * where the first file reaching into the screen sits, make the change at once, and scroll so that file sits where it
 * was. Collapsing one far above leaves what was being read in place.
 *
 * When the change is to that very file (`path`, the one being read, its header stuck under the toolbar), what holds
 * still is its header, not its top: the top is far above the screen, and keeping it there would leave the collapsed
 * file above the screen and bring the next file up under the reader. So its header stays where it was on screen,
 * with the next file following below it, as a code host's "viewed" does.
 */
export function keepingPlace(change: () => void, path?: string): void {
  const files = () => [...document.querySelectorAll<HTMLElement>("section.file[id]")];
  // Below the sticky toolbar, which covers the top of the page.
  const top = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--toolbar-h")) || 0;
  const anchor = files().find((file) => file.getBoundingClientRect().bottom > top);
  if (anchor === undefined) return flushSync(change);
  const own = path !== undefined && anchor.id === fileId(path);
  // The file's header, where a sticky header shows it on screen; or its top, for any other file.
  const header = own ? anchor.querySelector<HTMLElement>(".file-head") : null;
  const before = (header ?? anchor).getBoundingClientRect().top;
  flushSync(change);
  if (!anchor.isConnected) return;
  // After the change the header sits at the file's top again, unless the file is still open past the screen's top.
  const after = header?.isConnected ? header.getBoundingClientRect().top : anchor.getBoundingClientRect().top;
  const moved = after - before;
  // At once, whatever the page's smooth scrolling says: a correction that animates is the jump it exists to prevent.
  if (moved !== 0) window.scrollBy({ top: moved, behavior: "instant" });
}

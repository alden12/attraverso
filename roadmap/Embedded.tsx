/**
 * What the viewer has only inside a host that shows the graph elsewhere, VS Code's side bar (`DIST-28.4`): its Home tab,
 * and keeping the row you clicked clear of the sheet.
 *
 * The rest is the phone's layout, header, tabs along the bottom and all, which such a host gets at any width
 * (`watchPageWidth`); `embedded.css` slims it down and takes its backgrounds, text and font from VS Code. The open item
 * is a sheet over the list (`sheet/Sheet.tsx`). Each tab is one scroll, so there is one thing for the sheet to cover.
 */
import { useEffect, useRef, useState, type RefObject } from "react";
import type { NextBoard } from "../scripts/nextBoard";
import "./embedded.css";
import type { Rows } from "./ItemList";
import { OpenItem } from "./ItemRow";
import { NextList } from "./NextPane";

export const EMBEDDED_VIEWS = ["home", "plan"] as const;

/** How much of Next Home shows, so what comes under it stays in reach, and how many more each "Show more" adds. */
const PREVIEWED = 4;
const NEXT_STEP = 10;

/** Home: the first few on Next for now; due soon and recent activity go under it in the same scroll (`DIST-28.5`). */
export function Home({ board, project, rows, openItem, onPick }: { board: NextBoard; project: string; rows: Rows; openItem: string | null; onPick: (ref: string) => void }) {
  const [shown, setShown] = useState(PREVIEWED);
  const section = useRef<HTMLElement>(null);
  const showFewer = () => {
    setShown(PREVIEWED);
    // Once drawn shorter: the end of a long list is otherwise left on screen with its start far above.
    requestAnimationFrame(() => section.current?.scrollIntoView({ block: "nearest" }));
  };
  return (
    <div className="home">
      <section ref={section} aria-label="Next">
        <div className="home__head">
          <h2>Next</h2>
          <span className="home__count">{board.next.length}</span>
        </div>
        <OpenItem.Provider value={openItem}>
          <NextList board={{ ...board, next: board.next.slice(0, shown) }} project={project} rows={rows} onPick={onPick} startFolded />
        </OpenItem.Provider>
        {board.next.length > shown && (
          <button className="home__more" onClick={() => setShown(shown + NEXT_STEP)}>
            Show more
          </button>
        )}
        {shown > PREVIEWED && (
          <button className="home__more" onClick={showFewer}>
            Show fewer
          </button>
        )}
      </section>
    </div>
  );
}

const OPEN_ROW = '[aria-selected="true"], [aria-current="true"]';
/** Long enough for the list to mark the row as open, and for the Plan's tree to unfold to it. */
const DRAWN_MS = 60;

/**
 * Scrolls the list so the row just clicked stays above the sheet that opens over it, and only when it would not. An
 * item can be on several rows (a tile and another's lane), so the one clicked is preferred to the first one marked.
 *
 * `open` is what the sheet shows, null for nothing that has a row, and `view` the tab, whose own row for it is brought up
 * when it changes.
 */
export function useRowAboveSheet(list: RefObject<HTMLElement | null>, open: string | null, view: string): void {
  const clicked = useRef<Element | null>(null);
  useEffect(() => {
    const element = list.current;
    if (element === null) return;
    const remember = (event: Event) => (clicked.current = event.target instanceof Element ? event.target : null);
    element.addEventListener("click", remember, true);
    return () => element.removeEventListener("click", remember, true);
  }, [list]);
  useEffect(() => {
    if (open === null) return;
    const timer = setTimeout(() => {
      const from = clicked.current?.isConnected ? clicked.current : null;
      clicked.current = null;
      // An area's row is not marked as open, so it is found by the click alone.
      const row = from?.closest(OPEN_ROW) ?? list.current?.querySelector(OPEN_ROW) ?? from?.closest(".plan-tree__row");
      const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      (row?.closest(".next-tile__head") ?? row)?.scrollIntoView({ block: "nearest", behavior: calm ? "auto" : "smooth" });
    }, DRAWN_MS);
    return () => clearTimeout(timer);
  }, [list, open, view]);
}

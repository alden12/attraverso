import { useStore } from "@xyflow/react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

/** The project's own page, which the logo links to as well. */
export const REPO_PAGE = "https://github.com/alden12/attraverso";

/**
 * The viewer's copyright, beside React Flow's credit in the canvas's corner, so the two read as one line (Alden,
 * 2026-12-24). Drawn into the credit's own element, which React Flow renders and owns, rather than as a panel of its
 * own: two panels in one corner sit on top of each other, and one placed beside it would have to know the credit's
 * width. The credit is a flex row (styles.css), so this goes first whichever order the DOM has.
 */
export function Copyright() {
  const domNode = useStore((state) => state.domNode);
  const [credit, setCredit] = useState<Element | null>(null);
  useEffect(() => setCredit(domNode?.querySelector(".react-flow__attribution") ?? null), [domNode]);
  if (credit === null) return null;
  // "Graph by" ahead of React Flow's link, so it reads as the library drawing the graph rather than as a second
  // copyright holder.
  return createPortal(
    <span className="graph-copyright">
      <a href={REPO_PAGE} target="_blank" rel="noreferrer">
        © {new Date().getFullYear()} alden12
      </a>
      <span aria-hidden="true">·</span>
      <span>Graph by</span>
    </span>,
    credit,
  );
}

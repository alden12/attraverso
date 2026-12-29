/**
 * One item as a row: its status, its ref in its area's colour (with the project's key before it when it is another
 * plan's), its title, and whatever the caller adds at the end. A click picks it.
 *
 * Every listing of items uses it: the Next pane's lanes, the item pane's dependencies and the area pane's lists, so an
 * item reads the same wherever it is listed (Alden, 2026-12-15 and 2026-12-21). An item that cannot be found has no status or title to show and
 * nowhere to go, so it says why and takes no click: its plan is not loaded here, or its plan is loaded and does not
 * have it (a dangling dependency, which `apm:check` reports but a hand edit still loads).
 */
import { createContext, useContext, type ReactNode } from "react";
import { splitScope, STATUSES, type RoadmapItem } from "../scripts/tickets";
import { StatusIcon } from "./StatusIcon";

/** The ref of the item open beside a list, whose row in it is marked; null where the list doesn't mark one. */
export const OpenItem = createContext<string | null>(null);

/** Why a row has no item to show. */
export type Missing = "plan-not-loaded" | "not-in-plan";

const MISSING_TEXT = {
  "plan-not-loaded": "its plan is not loaded",
  "not-in-plan": "not in its plan",
} satisfies Record<Missing, string>;

interface Props {
  /** The ref as written where it is listed: bare for this plan's, `key:REF` for another's. */
  itemRef: string;
  /** The item, or why there is none to show. */
  item: Pick<RoadmapItem, "status" | "title"> | Missing;
  colour: string | undefined;
  /** Filtered out of the graph: dimmed, never dropped. */
  hidden?: boolean;
  /** What a click does; none for an item there is nowhere to go to. */
  onPick: (() => void) | undefined;
  /** A class beside `item-row`, for where it is listed. */
  className?: string;
  /** Shown before the status, such as its place on Next. */
  lead?: ReactNode;
  /** Drawn in the status's slot in place of the plain icon: a row of a list passes `StatusSlot`, which draws the item's
   *  progress where it stands in for the icon (`ringStandsIn`). The slot keeps its width either way, so refs line
   *  up. */
  icon?: ReactNode;
  /** What a ring in `icon` says, for a screen reader, which reads the slot's label and never the ring's own hover. */
  progress?: string;
  /** -1 where the listing moves between its rows with the arrow keys, so Tab does not stop at each (`PlanTree`). */
  tabIndex?: number;
  /** Shown at the end of the row, right-aligned. */
  children?: ReactNode;
}

export function ItemRow({ itemRef, item, colour, hidden = false, onPick, className, lead, icon, progress, tabIndex, children }: Props) {
  const scope = splitScope(itemRef);
  const isOpen = useContext(OpenItem) === itemRef;
  const found = typeof item === "string" ? null : item;
  const status = found === null ? null : STATUSES[found.status];
  const text = typeof item === "string" ? MISSING_TEXT[item] : item.title;
  return (
    <button
      className={className === undefined ? "item-row" : `item-row ${className}`}
      data-hidden={hidden}
      aria-current={isOpen || undefined}
      disabled={found === null || onPick === undefined}
      onClick={onPick}
      tabIndex={tabIndex}
      // The title is cut with an ellipsis in a narrow pane, so the whole of it is a hover away, as in the area pane.
      // Anywhere on the row: the status icon had a hover of its own, so the title showed only past it (Alden,
      // 2026-12-21, "not consistently"). The status is still named to a screen reader, and only a ring in the
      // icon's slot keeps a hover of its own, being about the members rather than the item.
      title={text}
    >
      {lead !== undefined && <span className="item-row__lead">{lead}</span>}
      <span className="item-row__status" style={{ color: status?.colour }} aria-label={[status?.label ?? text, progress].filter(Boolean).join(", ")}>
        {found === null ? "?" : (icon ?? <StatusIcon status={found.status} />)}
      </span>
      {/* Struck through when done, as on the cards, so a finished dependency reads as finished at a glance. */}
      <span className="next__id" style={{ color: colour }} data-strike={status?.strike ?? false}>
        {scope !== null && <span className="item-row__key">{scope.project}:</span>}
        {scope?.ref ?? itemRef}
      </span>
      <span className="next__title">{text}</span>
      {children}
    </button>
  );
}

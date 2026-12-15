/**
 * One item as a row: its status, its ref in its area's colour (with the project's key before it when it is another
 * plan's), its title, and whatever the caller adds at the end. A click picks it.
 *
 * Shared by the Next pane's lanes and the item pane's dependencies (Alden, 2026-12-15), so an item reads the same
 * wherever it is listed as part of something else. An item whose plan is not loaded has no status or title to show
 * and nowhere to go, so it says so and takes no click.
 */
import type { ReactNode } from "react";
import { splitScope, STATUSES, type RoadmapItem } from "../scripts/tickets";

interface Props {
  /** The ref as written where it is listed: bare for this plan's, `key:REF` for another's. */
  itemRef: string;
  /** The item, or null when its plan is not loaded here. */
  item: Pick<RoadmapItem, "status" | "title"> | null;
  colour: string | undefined;
  /** Filtered out of the graph: dimmed, never dropped. */
  hidden?: boolean;
  /** What a click does; none for an item there is nowhere to go to. */
  onPick: (() => void) | undefined;
  /** A class beside `item-row`, for where it is listed. */
  className?: string;
  /** Shown at the end of the row, right-aligned. */
  children?: ReactNode;
}

export function ItemRow({ itemRef, item, colour, hidden = false, onPick, className, children }: Props) {
  const scope = splitScope(itemRef);
  const status = item === null ? null : STATUSES[item.status];
  return (
    <button
      className={className === undefined ? "item-row" : `item-row ${className}`}
      data-hidden={hidden}
      disabled={item === null || onPick === undefined}
      onClick={onPick}
    >
      <span className="item-row__status" style={{ color: status?.colour }} title={status?.label ?? "its plan is not loaded"}>
        {status?.icon ?? "?"}
      </span>
      <span className="next__id" style={{ color: colour }}>
        {scope !== null && <span className="item-row__key">{scope.project}:</span>}
        {scope?.ref ?? itemRef}
      </span>
      <span className="next__title">{item?.title ?? "its plan is not loaded"}</span>
      {children}
    </button>
  );
}

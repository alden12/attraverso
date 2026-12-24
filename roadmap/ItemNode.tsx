import { Handle, Position, type NodeProps } from "@xyflow/react";
import { STATUSES } from "../scripts/tickets";
import { scopedRefOf, type ItemNode } from "./graph";
import { useContext } from "react";
import { ProgressByRef, StatusSlot } from "./ItemList";

/** One roadmap item as a card: a hued rail (the primary colour - status or area), the id + status glyph
 *  (always in the status hue), and the title (struck through for a done item). A selected node glows; nothing
 *  else changes, since the pane beside the graph is what shows the selection's neighbours. */
export function ItemNodeView({ id, data }: NodeProps<ItemNode>) {
  const { item, colour, statusColour, selected, hiddenLinkIn, hiddenLinkOut } = data;
  const status = STATUSES[item.status];
  // An item's progress stands in for its icon, as on a row (`ringStandsIn`), looked up by the ref the rows use,
  // so a nested plan's card counts its own plan's members rather than this plan's item of the same ref.
  const progress = useContext(ProgressByRef)(scopedRefOf(id, item.id));
  return (
    <div
      className="item-node"
      data-selected={selected}
      style={{ "--area": colour } as React.CSSProperties}
    >
      <Handle type="target" position={Position.Left} className={hiddenLinkIn ? "handle--hidden-link" : undefined} />
      <div className="item-node__rail" />
      <div className="item-node__body">
        <div className="item-node__meta">
          <span className="item-node__id">{item.id}</span>
          <span className="item-node__status" title={status?.label ?? item.status} style={{ color: statusColour }}>
            {status === undefined ? "?" : <StatusSlot status={item.status} progress={progress} />}
          </span>
        </div>
        <div className="item-node__title" data-strike={status?.strike ?? false}>
          {item.title}
        </div>
      </div>
      <Handle type="source" position={Position.Right} className={hiddenLinkOut ? "handle--hidden-link" : undefined} />
    </div>
  );
}

import { Handle, NodeResizer, Position, type NodeProps } from "@xyflow/react";
import { STATUSES } from "../scripts/tickets";
import type { TicketNode } from "./graph";
import { useContext } from "react";
import { ProgressByRef, ProgressRing, ringStandsIn } from "./ItemList";
import { StatusIcon } from "./StatusIcon";

/** A parent ticket: a titled box (id + status glyph + title) that frames its sub-tickets. Selectable like a
 *  leaf card (opens its doc block), and glows when selected. */
export function TicketGroupNode({ data }: NodeProps<TicketNode>) {
  const { item, colour, statusColour, count, selected, hiddenLinkIn, hiddenLinkOut } = data;
  const status = STATUSES[item.status];
  // A to-do item's progress stands in for its icon, as on a row (`ringStandsIn`).
  const progress = useContext(ProgressByRef)(item.id);
  return (
    <div
      className="ticket-box"
      data-selected={selected}
      style={{ "--area": colour } as React.CSSProperties}
    >
      <NodeResizer
        isVisible={selected}
        minWidth={200}
        minHeight={100}
        lineClassName="box-resize-line"
        handleClassName="box-resize-handle"
      />
      <Handle type="target" position={Position.Left} className={hiddenLinkIn ? "handle--hidden-link" : undefined} />
      <div className="ticket-box__title">
        <span className="ticket-box__id">{item.id}</span>
        <span className="ticket-box__status" title={status?.label ?? item.status} style={{ color: statusColour }}>
          {status === undefined ? "?" : ringStandsIn(item.status, progress) ? <ProgressRing progress={progress} asIcon /> : <StatusIcon status={item.status} />}
        </span>
        <span className="ticket-box__label" data-strike={status?.strike ?? false}>
          {item.title}
        </span>
        <span className="ticket-box__count">{count}</span>
      </div>
      <Handle type="source" position={Position.Right} className={hiddenLinkOut ? "handle--hidden-link" : undefined} />
    </div>
  );
}

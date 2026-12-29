/** What the pane is drawn in: docked beside the view (floating on a phone), or a sheet over a side bar's list. */
import type { PointerEvent, ReactNode, RefObject } from "react";
import { Sheet } from "./sheet/Sheet";

interface Props {
  elementRef: RefObject<HTMLDivElement | null>;
  width: number;
  onResizeStart: (event: PointerEvent) => void;
  /** Given in a side bar: what the sheet is over and holds, and how to close it. */
  sheet: { behind: string; holds: string; onClose: () => void } | null;
  children: ReactNode;
}

export function PaneFrame({ elementRef, width, onResizeStart, sheet, children }: Props) {
  if (sheet !== null) {
    return (
      <Sheet elementRef={elementRef} {...sheet}>
        {children}
      </Sheet>
    );
  }
  return (
    <div className="pane" ref={elementRef} style={{ width }}>
      <div className="pane__resize" onPointerDown={onResizeStart} title="Drag to resize" aria-hidden="true" />
      {children}
    </div>
  );
}

/**
 * A sheet over the lower half of what it sits in, for the open item in a side bar (`DIST-28.4`): the list behind it
 * stays live and never moves, where a pane above or beside the list would squeeze or shift it.
 *
 * Drag it by its top edge or anywhere on its content's header, up to fill the panel, down to halve or close it, or press
 * the button. It rests at exactly half whatever it holds, so its edge is always in the same place. The gesture is
 * Corrente's (`useSheetDrag.ts`, `detents.ts`); only the detents and the look are this one's.
 */
import { useCallback, useEffect, useState, type PointerEvent, type ReactNode, type RefObject } from "react";
import { icon } from "../icons";
import type { Detent, DetentSet } from "./detents";
import { useSheetDrag } from "./useSheetDrag";
import "./sheet.css";

/** `peek` is out of sight here: a sheet let go of there is closed. One object, since a new one restarts the spring. */
const DETENTS: DetentSet = { peek: 0, half: 0.5, full: 1 };
/** How long a sheet thrown down is left to slide out before it is taken away. */
const CLOSE_MS = 200;

/** What the sheet is held by: its own edge, and the header of whatever it shows. The drag leaves buttons alone itself. */
const HOLD = ".sheet__handle, .detail__head";
/** In that header, but an open menu's: a drag would take the click on it. */
const NOT_HELD = ".item-menu";
const onHold = (target: EventTarget) => target instanceof Element && target.closest(HOLD) !== null && target.closest(NOT_HELD) === null;

const GrowIcon = () => icon(<path d="M6 14l6-6 6 6" />);
const ShrinkIcon = () => icon(<path d="M6 10l6 6 6-6" />);

export interface SheetProps {
  /** Hears the sheet's element, for a caller that measures it. */
  elementRef: RefObject<HTMLDivElement | null>;
  /** Filling the panel rather than half of it: the caller's, which knows when what is behind it has to be seen. */
  full: boolean;
  onFullChange: (full: boolean) => void;
  /** What it shows: something new asked for while it is sliding out brings it back. */
  holds: string;
  onClose: () => void;
  children: ReactNode;
}

export function Sheet({ elementRef, full, onFullChange, holds, onClose, children }: SheetProps) {
  // Let go of out of sight, and sliding there before it is closed.
  const [leaving, setLeaving] = useState(false);
  const detent: Detent = leaving ? "peek" : full ? "full" : "half";
  const setDetent = useCallback(
    (next: Detent) => {
      setLeaving(next === "peek");
      onFullChange(next === "full");
    },
    [onFullChange],
  );
  const [held, setHeld] = useState(holds);
  if (holds !== held) {
    setHeld(holds);
    setLeaving(false);
  }
  const { sheetRef, handleProps } = useSheetDrag({ detent, detents: DETENTS, onDetentChange: setDetent });
  const attach = useCallback(
    (element: HTMLDivElement | null) => {
      sheetRef.current = element;
      elementRef.current = element;
    },
    [sheetRef, elementRef],
  );

  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(onClose, CLOSE_MS);
    return () => clearTimeout(timer);
  }, [leaving, onClose]);

  // On the way down, before a source's popover or the item's menu closes itself: with one open, Escape is for that.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && document.querySelector(".refs-panel, .item-menu") === null) onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const toggle = () => setDetent(full ? "half" : "full");
  const startDrag = (event: PointerEvent) => {
    if (onHold(event.target)) handleProps.onPointerDown(event);
  };
  return (
    <div ref={attach} className="sheet" data-detent={detent} {...handleProps} onPointerDown={startDrag} onDoubleClick={(event) => onHold(event.target) && toggle()}>
      <div className="sheet__handle">
        <span className="sheet__grip" aria-hidden="true" />
      </div>
      <button className="sheet__size" aria-label={full ? "Restore to half" : "Maximise"} title={full ? "Back to half the panel" : "Fill the panel"} onClick={toggle}>
        {full ? <ShrinkIcon /> : <GrowIcon />}
      </button>
      {children}
    </div>
  );
}

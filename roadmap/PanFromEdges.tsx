import { useEffect } from "react";
import { useReactFlow, useStore } from "@xyflow/react";

/** How far a press must travel before it is a pan rather than a click on the line. */
const CLICK_SLOP = 4;

/**
 * A drag that starts on a line pans the map (`VIEW-79.3`), as one on empty canvas does.
 *
 * React Flow puts its `nopan` class on every edge, unconditionally, and its pan handler ignores a press inside
 * anything carrying it, so a drag begun on a line did nothing at all. Neither prop helps: `noPanClassName` renames
 * the class on edges and on what it marks elsewhere alike. So the pan is done here, by hand: a press on a line that
 * then travels moves the viewport with the pointer, and the click it would end in is swallowed, so a pan never also
 * selects the line. A press that stays put is left alone and is the line's click, as before.
 *
 * Rendered inside `<ReactFlow>`, for the instance and its element.
 */
export function PanFromEdges(): null {
  const { getViewport, setViewport } = useReactFlow();
  const canvas = useStore((state) => state.domNode);

  useEffect(() => {
    if (canvas === null) return;
    const onDown = (event: PointerEvent) => {
      if (event.button !== 0 || !(event.target instanceof Element) || event.target.closest(".react-flow__edge") === null) return;
      const from = { x: event.clientX, y: event.clientY, view: getViewport() };
      let panning = false;
      const onMove = (move: PointerEvent) => {
        const dx = move.clientX - from.x;
        const dy = move.clientY - from.y;
        if (!panning && Math.hypot(dx, dy) < CLICK_SLOP) return;
        panning = true;
        canvas.classList.add("panning-from-edge");
        void setViewport({ ...from.view, x: from.view.x + dx, y: from.view.y + dy });
      };
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        canvas.classList.remove("panning-from-edge");
        if (!panning) return;
        // The click that follows the release would select the line the pan began on.
        const swallow = (click: MouseEvent) => {
          click.stopPropagation();
          click.preventDefault();
        };
        window.addEventListener("click", swallow, { capture: true, once: true });
        setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    };
    canvas.addEventListener("pointerdown", onDown);
    return () => canvas.removeEventListener("pointerdown", onDown);
  }, [canvas, getViewport, setViewport]);

  return null;
}

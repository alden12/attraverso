import { useCallback, useEffect } from "react";

/**
 * While `active`, Escape runs `onEscape`. The press is marked as used (`preventDefault`), so what it is open over, such as
 * the sheet (`sheet/Sheet.tsx`), knows to leave it alone. Heard on the document, before the window, where that listens.
 */
export function useEscape(active: boolean, onEscape: () => void): void {
  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onEscape();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [active, onEscape]);
}

/** While `open`, closes a menu on Escape or a press outside the element marked `data-menu={menu}`, which holds it and its
 *  button. An attribute rather than a class, so a class is only ever styling. */
export function useDismiss(open: boolean, setOpen: (open: boolean) => void, menu: string): void {
  useEscape(open, useCallback(() => setOpen(false), [setOpen]));
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!(event.target instanceof Element && event.target.closest(`[data-menu="${menu}"]`))) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open, setOpen, menu]);
}

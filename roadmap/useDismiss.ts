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

/** While `open`, closes a menu on Escape or a press outside `within`, a selector for the menu with its button. */
export function useDismiss(open: boolean, setOpen: (open: boolean) => void, within: string): void {
  useEscape(open, useCallback(() => setOpen(false), [setOpen]));
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!(event.target instanceof Element && event.target.closest(within))) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open, setOpen, within]);
}

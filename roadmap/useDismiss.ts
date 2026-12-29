import { useEffect } from "react";

/** While `open`, closes a menu on Escape or a press outside `within`, a selector for the menu with its button. */
export function useDismiss(open: boolean, setOpen: (open: boolean) => void, within: string): void {
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!(event.target instanceof Element && event.target.closest(within))) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open, setOpen, within]);
}

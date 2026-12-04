import { useCallback, useEffect, useRef, useState } from "react";

/** The menu button's caret, drawn as App's toolbar icons are: inline, in `currentColor`. */
const CaretIcon = () => (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M6 9l6 6 6-6" />
  </svg>
);

/**
 * Which nested plans are drawn on the graph (`VIEW-63.2`), by key, kept per browser like the other preferences. None
 * by default: every nested plan's cards are DOM nodes of their own, and three plans already made the graph sluggish
 * (`VIEW-78`), so a nested plan shows only when it's ticked in the project menu.
 */
export function useShownNested(): [Set<string>, (key: string, shown: boolean) => void] {
  const KEY = "attraverso:nested-shown";
  const [shown, setShown] = useState<Set<string>>(() => {
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
      return new Set(Array.isArray(stored) ? stored.filter((key): key is string => typeof key === "string") : []);
    } catch {
      return new Set();
    }
  });
  const toggle = useCallback((key: string, on: boolean) => {
    setShown((current) => {
      const next = new Set(current);
      if (on) next.add(key);
      else next.delete(key);
      try {
        localStorage.setItem(KEY, JSON.stringify([...next]));
      } catch {
        // unavailable storage: the choice still holds until the next remount
      }
      return next;
    });
  }, []);
  return [shown, toggle];
}

/**
 * The wide screen's project menu (`VIEW-63.2`): switch project, and tick which nested plans the graph draws. Closes on
 * a pick, a click outside or Escape. A nested plan's checkbox is enabled only while its parent is drawn, since its box
 * sits inside the parent's.
 */
export function ProjectMenu(props: {
  label: string;
  current: string | null;
  projects: { key: string; name: string }[];
  nested: { key: string; name: string; depth: number; parent: string }[];
  drawn: Set<string>;
  shown: Set<string>;
  onSwitch: (key: string) => void;
  onShow: (key: string, shown: boolean) => void;
}) {
  const { label, current, projects, nested, drawn, shown, onSwitch, onShow } = props;
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (root.current !== null && !root.current.contains(event.target as Node)) setOpen(false);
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
  }, [open]);
  const more = nested.filter((plan) => drawn.has(plan.key)).length;
  return (
    <div className="project-menu" ref={root}>
      <button type="button" className="next-fab project-fab" aria-haspopup="true" aria-expanded={open} title="Switch project, or show the plans nested in this one" onClick={() => setOpen(!open)}>
        <span className="next-fab__label">{label}</span>
        {more > 0 && <span className="project-fab__more" title={`${more} nested plan${more === 1 ? "" : "s"} drawn on the graph`}>+{more}</span>}
        <CaretIcon />
      </button>
      {open && (
        <div className="project-menu__panel">
          <div className="project-menu__label">Projects</div>
          {projects.map((candidate) => (
            <button
              type="button"
              key={candidate.key}
              className="project-menu__project"
              aria-current={candidate.key === current}
              onClick={() => {
                setOpen(false);
                if (candidate.key !== current) onSwitch(candidate.key);
              }}
            >
              {candidate.name}
            </button>
          ))}
          {nested.length > 0 && (
            <>
              <div className="project-menu__label">Show on this graph</div>
              {nested.map((plan) => (
                <label key={plan.key} className="project-menu__nested" style={{ paddingLeft: 12 + plan.depth * 16 }} data-disabled={plan.depth > 0 && !drawn.has(plan.parent)}>
                  <input type="checkbox" checked={shown.has(plan.key)} disabled={plan.depth > 0 && !drawn.has(plan.parent)} onChange={(event) => onShow(plan.key, event.target.checked)} />
                  {plan.name}
                </label>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}

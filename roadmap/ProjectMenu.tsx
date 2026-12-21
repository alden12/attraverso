import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod/mini";
import { readStored } from "./stored";

/** The menu button's caret, drawn as App's toolbar icons are: inline, in `currentColor`. */
const CaretIcon = () => (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M6 9l6 6 6-6" />
  </svg>
);

/** Open another plan: the link-out mark a nested plan's box shows on hover (styles.css, `opens-project`), so the two
 *  read as the same action. */
const OpenIcon = () => (
  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M14 4h6v6" />
    <path d="M20 4l-9 9" />
    <path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
  </svg>
);

/**
 * Which nested plans are drawn on the graph (`VIEW-63.2`), by key, kept per browser like the other preferences. None
 * by default: every nested plan's cards are DOM nodes of their own, and three plans already made the graph sluggish
 * (`VIEW-78`), so a nested plan shows only when it's ticked in the project menu.
 */
export function useShownNested(): [Set<string>, (keys: readonly string[], shown: boolean) => void] {
  const KEY = "attraverso:nested-shown";
  const [shown, setShown] = useState<Set<string>>(() => {
    return new Set(readStored(KEY, z.array(z.string()), []));
  });
  // Several keys at once for the menu's "all" and "none", so a whole list is one change, one save and one layout.
  const toggle = useCallback((keys: readonly string[], on: boolean) => {
    setShown((current) => {
      const next = new Set(current);
      for (const key of keys) {
        if (on) next.add(key);
        else next.delete(key);
      }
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

/** Every loaded plan in one list, each under the plan it is nested in, in the order they were loaded. A plan whose parent
 *  is not loaded starts a tree of its own. */
function planTree(projects: { key: string; name: string; nestedIn: string | null }[]): { key: string; name: string; depth: number }[] {
  const loaded = new Set(projects.map((p) => p.key));
  const out: { key: string; name: string; depth: number }[] = [];
  const walk = (parent: string | null, depth: number, seen: Set<string>): void => {
    for (const p of projects) {
      const under = p.nestedIn !== null && loaded.has(p.nestedIn) ? p.nestedIn : null;
      if (under !== parent || seen.has(p.key)) continue;
      out.push({ key: p.key, name: p.name, depth });
      walk(p.key, depth + 1, new Set([...seen, p.key]));
    }
  };
  walk(null, 0, new Set());
  return out;
}

/**
 * The wide screen's project menu (`VIEW-63.2`): one list of every loaded plan, nested as their folders are. A plan
 * nested in the one shown is a checkbox row: a click anywhere on it draws that plan on this graph or takes it off, as
 * the menu always did, and its open mark, on hover, switches to it. Any other plan's name switches to it. "All" and
 * "none" tick or clear every nested plan. One list rather than a switcher above a list of checkboxes, which with many
 * plans named most of them twice. A deeper plan's checkbox is enabled only while its parent is drawn, since its box sits
 * inside the parent's. Closes on a switch, a click outside or Escape; ticking leaves it open, to tick another.
 */
export function ProjectMenu(props: {
  label: string;
  current: string | null;
  projects: { key: string; name: string; nestedIn: string | null }[];
  nested: { key: string; name: string; depth: number; parent: string }[];
  drawn: Set<string>;
  shown: Set<string>;
  onSwitch: (key: string) => void;
  onShow: (keys: string[], shown: boolean) => void;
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
  // Opened on the plan shown, so in a long list you start where you are rather than at the top. Centred, so the
  // heading that stays at the top of the list never covers it.
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) panel.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "center" });
  }, [open]);
  const more = nested.filter((plan) => drawn.has(plan.key)).length;
  const tree = planTree(projects);
  const tickable = new Map(nested.map((plan) => [plan.key, plan]));
  const keys = nested.map((plan) => plan.key);
  return (
    <div className="project-menu" ref={root}>
      <button type="button" className="next-fab project-fab" aria-haspopup="true" aria-expanded={open} title="Switch project, or show the plans nested in this one" onClick={() => setOpen(!open)}>
        <span className="next-fab__label">{label}</span>
        {more > 0 && <span className="project-fab__more" title={`${more} nested plan${more === 1 ? "" : "s"} drawn on the graph`}>+{more}</span>}
        <CaretIcon />
      </button>
      {open && (
        <div className="project-menu__panel" ref={panel}>
          <div className="project-menu__head">
            <span className="project-menu__label">Projects</span>
            {nested.length > 0 && (
              <span className="project-menu__bulk">
                <button type="button" disabled={keys.every((key) => shown.has(key))} onClick={() => onShow(keys, true)} title="Draw every plan nested in this one on the graph">
                  All
                </button>
                ·
                <button type="button" disabled={!keys.some((key) => shown.has(key))} onClick={() => onShow(keys, false)} title="Draw none of the plans nested in this one">
                  None
                </button>
              </span>
            )}
          </div>
          {tree.map((plan) => {
            const tick = tickable.get(plan.key);
            const disabled = tick !== undefined && tick.depth > 0 && !drawn.has(tick.parent);
            return (
              <div key={plan.key} className="project-menu__row" style={{ paddingLeft: plan.depth * 16 }} data-disabled={disabled}>
                {tick !== undefined ? (
                  <>
                    <label className="project-menu__project project-menu__nested">
                      <span className="project-menu__tick">
                        <input type="checkbox" checked={shown.has(plan.key)} disabled={disabled} onChange={(event) => onShow([plan.key], event.target.checked)} />
                      </span>
                      {plan.name}
                    </label>
                    <button
                      type="button"
                      className="project-menu__open"
                      aria-label={`Open ${plan.name}`}
                      title={`Open ${plan.name}`}
                      onClick={() => {
                        setOpen(false);
                        onSwitch(plan.key);
                      }}
                    >
                      <OpenIcon />
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="project-menu__project"
                    aria-current={plan.key === current}
                    onClick={() => {
                      setOpen(false);
                      if (plan.key !== current) onSwitch(plan.key);
                    }}
                  >
                    {/* An empty box's width, so the names line up down the list. */}
                    <span className="project-menu__tick" />
                    {plan.name}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * The Plan tab (`DIST-28.1`): the whole plan as a folding tree (`planOutline.ts` decides its rows). A click on an item
 * opens it in the pane, as on the other tabs; a click on anything else folds or unfolds it, as does the arrow before
 * an item. An area's pane opens from a button on its row.
 *
 * One stop for the Tab key, the arrow keys moving within it: a tree of hundreds of rows, each a stop, would be a wall
 * to anyone getting past it with a keyboard. An area's button is a stop only while its row is the one.
 */
import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { z } from "zod/mini";
import { doneWords, type Progress } from "../scripts/nextBoard";
import { STATUSES, type Status } from "../scripts/tickets";
import { AreaRing, StatusSlot } from "./ItemList";
import { ItemRow } from "./ItemRow";
import { itemRowId, planRows, projectRowId, treeKey, unfoldedTo, type TreeProject, type TreeRow } from "./planOutline";
import { readPlace, type TreePlace } from "./planPlace";
import { StatusIcon } from "./StatusIcon";
import { readStored, writeStoredText } from "./stored";

/** An "i" in a circle, on an area's button: about this area. */
const InfoIcon = () => (
  <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
    <circle cx="8" cy="8" r="6.25" />
    <path d="M8 7.5v3.5M8 5v.01" />
  </svg>
);

/** The rows folded or unfolded by hand, kept because opening another project's item remounts the viewer. */
const TURNED_KEY = "attraverso.plan.turned";

/** A row's space before its fold arrow at the top level, and what each level under it adds, in pixels. */
const ROW_INSET = 6;
const INDENT = 14;

interface Props {
  projects: readonly TreeProject[];
  /** The open project, whose mount a place left by the last one is for. */
  project: string;
  /** Each project's area colours, by its key. */
  colours: ReadonlyMap<string, Record<string, string>>;
  /** An item's members' progress, by its ref scoped to its project (`key:REF`). */
  progress: (ref: string) => Progress | null;
  hiddenStatuses: ReadonlySet<Status>;
  selected: { project: string; ref: string } | null;
  /** Set to show the selected item again though the selection hasn't changed, as `Board` takes it; cleared once taken. */
  reveal: { ref: string; nonce: number } | null;
  onRevealed: () => void;
  /** Both with the tree's place, to hand over if opening it switches project (`planPlace.ts`). */
  onPick: (project: string, ref: string, place: TreePlace) => void;
  onOpenArea: (project: string, area: string, place: TreePlace) => void;
  /** The tree puts a function here while it is up, telling where it is: the project switcher, outside the tree, calls it
   *  just before a switch rebuilds the viewer. */
  placeRef: Ref<() => TreePlace>;
  /** Shown above the tree: the project switcher. */
  corner?: ReactNode;
}

export function PlanTree({ projects, project, colours, progress, hiddenStatuses, selected, reveal, onRevealed, onPick, onOpenArea, placeRef, corner }: Props) {
  const [turned, setTurned] = useState<ReadonlySet<string>>(() => new Set(readStored(TURNED_KEY, z.array(z.string()), [])));
  useEffect(() => writeStoredText(TURNED_KEY, JSON.stringify([...turned])), [turned]);
  const rows = useMemo(
    () => planRows(projects, { hidden: hiddenStatuses, isOpen: (id, start) => turned.has(id) !== start }),
    [projects, hiddenStatuses, turned],
  );
  const turn = (id: string) =>
    setTurned((before) => {
      const after = new Set(before);
      if (!after.delete(id)) after.add(id);
      return after;
    });

  const scroller = useRef<HTMLDivElement>(null);
  const tree = useRef<HTMLDivElement>(null);
  const element = (id: string) => tree.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(id)}"]`);

  /** Where the tree is now, for a pick that may switch project. */
  const place = (): TreePlace => ({
    scroll: scroller.current?.scrollTop ?? 0,
    focus: tree.current?.contains(document.activeElement) ? (document.activeElement?.closest<HTMLElement>("[data-row]")?.dataset.row ?? null) : null,
  });
  useImperativeHandle(placeRef, () => place, []); // it reads only refs, so the first render's serves
  // Back where it was left, when this mount is a switch made with the tree up. Before the paint and before the selection's
  // scroll below, which then finds its row in view and moves nothing.
  const [left] = useState(() => readPlace(project));
  useLayoutEffect(() => {
    if (left === null) return;
    scroller.current?.scrollTo({ top: left.tree.scroll });
    if (left.tree.focus !== null) element(left.tree.focus)?.focus({ preventScroll: true });
  }, []);

  // An item opened from anywhere (a search hit, Next, a link) is shown where it sits: what holds it unfolds, and once
  // those rows are drawn it is scrolled to. Only when the selection changes or a reveal asks again for the item already
  // open, so a parent can be folded again after.
  const selectedId = selected === null ? null : itemRowId(selected.project, selected.ref);
  const [scrollTo, setScrollTo] = useState<string | null>(null);
  useEffect(() => {
    if (reveal !== null) onRevealed();
    if (selectedId === null) return;
    setTurned((before) => unfoldedTo(selectedId, before, projects, hiddenStatuses));
    setScrollTo(selectedId);
  }, [selectedId, reveal]);
  useEffect(() => {
    if (scrollTo === null) return;
    element(scrollTo)?.scrollIntoView({ block: "nearest" });
    setScrollTo(null);
  }, [scrollTo, rows]);

  // The project just picked in the switcher, lit up for a moment and brought into view like an item.
  const [flashing, setFlashing] = useState(left?.flash ? projectRowId(project) : null);
  useEffect(() => {
    if (flashing === null) return;
    setTurned((before) => unfoldedTo(flashing, before, projects, hiddenStatuses));
    setScrollTo(flashing);
  }, []);

  const [active, setActive] = useState<string | null>(null);
  const has = (id: string | null) => rows.some((row) => row.id === id);
  const tabStop = has(active) ? active : has(selectedId) ? selectedId : rows[0]?.id;

  const activate = (row: TreeRow) => (row.kind === "item" ? onPick(row.project, row.item.id, place()) : row.open !== null && turn(row.id));
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const at = (event.target as HTMLElement).closest<HTMLElement>("[data-row]");
    const row = rows.find((each) => each.id === at?.dataset.row);
    if (row === undefined) return;
    if (event.key === "Enter" || event.key === " ") {
      // On the row's own button the browser clicks it already.
      if (event.target !== at) return;
      event.preventDefault();
      return activate(row);
    }
    const does = treeKey(rows, row.id, event.key);
    if (does === null) return;
    event.preventDefault();
    if ("toggle" in does) return turn(does.toggle);
    setActive(does.focus);
    element(does.focus)?.focus();
  };

  return (
    <div ref={scroller} className="plan-tree">
      {corner && <div className="plan-tree__corner">{corner}</div>}
      <div ref={tree} role="tree" aria-label="Plan" onKeyDown={onKeyDown}>
        {rows.map((row) => (
          <div
            key={row.id}
            data-row={row.id}
            className="plan-tree__row"
            role="treeitem"
            aria-level={row.depth + 1}
            aria-expanded={row.open ?? undefined}
            aria-selected={row.id === selectedId}
            data-flash={row.id === flashing || undefined}
            onAnimationEnd={() => setFlashing(null)}
            tabIndex={row.id === tabStop ? 0 : -1}
            onFocus={() => setActive(row.id)}
            style={{ paddingLeft: ROW_INSET + row.depth * INDENT }}
            onClick={row.kind === "item" ? undefined : () => activate(row)}
          >
            {/* Not a button of its own to a screen reader: the row says whether it is unfolded, and the arrow keys do it. */}
            <span className="item-list__fold plan-tree__fold" aria-hidden="true" onClick={row.kind === "item" && row.open !== null ? () => turn(row.id) : undefined}>
              {row.open === null ? "" : row.open ? "▾" : "▸"}
            </span>
            <RowBody row={row} colours={colours} progress={progress} onPick={(key, ref) => onPick(key, ref, place())} />
            {row.kind === "area" && (
              <button
                className="plan-tree__about"
                aria-label={`About ${row.name}`}
                title="About this area"
                tabIndex={row.id === tabStop ? 0 : -1}
                onClick={(event) => {
                  event.stopPropagation(); // the row's own click folds it
                  onOpenArea(row.project, row.area, place());
                }}
              >
                <InfoIcon />
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function RowBody({ row, colours, progress, onPick }: { row: TreeRow; onPick: (project: string, ref: string) => void } & Pick<Props, "colours" | "progress">) {
  switch (row.kind) {
    case "project":
      return <span className="plan-tree__name plan-tree__name--project">{row.name}</span>;
    case "area":
      return (
        <>
          <span className="plan-tree__area" title={`${Math.round(row.doneShare * 100)}% done`} aria-hidden="true">
            <AreaRing share={row.doneShare} colour={colours.get(row.project)?.[row.area]} />
          </span>
          <span className="plan-tree__name">{row.name}</span>
          {row.name !== row.area && <span className="plan-tree__key" style={{ color: colours.get(row.project)?.[row.area] }}>{row.area}</span>}
          <span className="plan-tree__note">{row.openItems} open</span>
        </>
      );
    case "done":
      return (
        <span className="plan-tree__note">
          <span style={{ color: STATUSES.done.colour }}>
            <StatusIcon status="done" />
          </span>{" "}
          {doneWords(row.count)}
        </span>
      );
    case "item":
      return (
        <ItemRow
          itemRef={row.item.id}
          item={row.item}
          colour={colours.get(row.project)?.[row.item.area]}
          icon={<StatusSlot status={row.item.status} progress={progress(`${row.project}:${row.item.id}`)} />}
          onPick={() => onPick(row.project, row.item.id)}
          tabIndex={-1}
        />
      );
  }
}

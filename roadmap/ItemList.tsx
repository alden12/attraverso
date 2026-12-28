/**
 * A list of items in the item pane, as rows the Next pane's lanes use (`ItemRow`): what an item depends on, and its
 * sub-items (`VIEW-85`). Dependencies were one line of refs, `depends on: A, B, C`, which said nothing about any of
 * them without opening each in turn (Alden, 2026-12-15); sub-items showed only as the box framing them on the graph,
 * so from the pane a parent read as a standalone item (Alden, 2026-12-21, on VIEW-74). A section like the others
 * below the prose, so it folds, and says how many it holds when folded.
 *
 * By status (`STATUS_ORDER`, Alden, 2026-12-21), then by ref, as every listing of items, so what is done reads apart
 * from what is left. One that can't be found has no status, and goes last.
 *
 * **A row with sub-items opens them in place** (Alden, 2026-12-21: a dependency's children, without leaving the item),
 * here and in a Next lane alike (`ExpandableRow`), from an arrow in the space before the row, so clicking the row still
 * opens the item. A row draws its members' progress in place of its icon (`ringStandsIn`), done then in review, the
 * same two colours as a Next tile's bar, its status small inside: enough to tell a push half done from one not started
 * without opening it. In the icon's slot rather than at the row's end, which broke the alignment (Alden, 2026-12-21,
 * VIEW-86). Each opened row can open its own, so a deep tree is a few clicks rather than a cap. Not kept: a row opened
 * to look is not a setting, so the pane keys each list by its item to start them folded.
 *
 * **What a row opens is its members as a Next lane counts them**: its open sub-items and open deps (Alden,
 * 2026-12-21). A push is an item whose deps are its work, so a row of children alone opened nothing on one, and its
 * ring disagreed with the bar on its Next tile. Open ones first, as a lane lists them, then "+N items done", which
 * lists the done ones in place when clicked, so a finished sub-item is a click away without a row each until asked
 * for; a row whose members are all done lists them straight away, and draws its plain icon (Alden, 2026-12-23: a full
 * green ring read as a puzzle, where a plain to-do says "do this"). Each fold is one level and one click, and the deps
 * graph has no cycles, so it cannot run away. Each kind gets a small heading, even alone, as "part of" and "needed by"
 * read differently and a list without one leaves which it is to guess (Alden, 2026-12-22).
 */
import { createContext, useState, type ReactNode } from "react";
import { ItemRow } from "./ItemRow";
import { Section } from "./Section";
import { halfDiscPath, ICON_BOX, ICON_CENTRE, PENCIL_PATH, StatusIcon, TICK_PATH } from "./StatusIcon";
import { compareRefs, doneWords, type Progress } from "../scripts/nextBoard";
import { splitScope, STATUS_ORDER, STATUS_VALUES, STATUSES, type RoadmapItem, type Status } from "../scripts/tickets";
import type { Missing } from "./ItemRow";

/** What drawing a row and opening its sub-items needs, from whoever holds the plan. */
export interface Rows {
  /** The item a ref names, this plan's or another loaded plan's, or why there is none. */
  resolve: (ref: string) => RoadmapItem | Missing;
  /** An item's direct sub-items, named as its ref is (`key:REF.1` under `key:REF`); none for one not found. */
  childrenOf: (ref: string) => readonly string[];
  /** What an item depends on, each named from this plan (another plan's bare dep as `key:REF`, this plan's own
   *  without its key), so it resolves here; none for one not found. */
  depsOf: (ref: string) => readonly string[];
  colourOf: (ref: string) => string | undefined;
  /** Filtered out of the graph, so dimmed. */
  hidden: ReadonlySet<string>;
  /** Where a click on a ref goes, or undefined when it has nowhere to go. */
  pick: (ref: string) => (() => void) | undefined;
}

interface Props extends Rows {
  title: string;
  refs: readonly string[];
  open: boolean;
  onToggle: () => void;
}

/** What a row opens: its open sub-items and open deps (one also a sub-item listed once, there), as a Next lane lists
 *  them, with the progress of every one, done ones included, as a Next tile's bar counts. An unloaded plan's member is
 *  listed, since it may well be open; a dangling one is not, having nothing to show. */
export function membersOf(ref: string, rows: Pick<Rows, "resolve" | "childrenOf" | "depsOf">) {
  const all = rows.childrenOf(ref);
  const allDeps = rows.depsOf(ref).filter((dep) => !all.includes(dep));
  const open = (member: string) => {
    const item = rows.resolve(member);
    return item === "plan-not-loaded" || (typeof item !== "string" && STATUSES[item.status].open);
  };
  const isDone = (member: string) => {
    const item = rows.resolve(member);
    return typeof item !== "string" && item.status === "done";
  };
  return {
    children: all.filter(open),
    deps: allDeps.filter(open),
    progress: progressOf([...all, ...allDeps], rows.resolve),
    // Done ones, listed only when asked for: the row says how many (Alden, 2026-12-23).
    done: [...all, ...allDeps].filter(isDone),
  };
}

/**
 * An item's deps, named from the plan open here (`current`, its key) so each resolves as the rows do: an item of
 * another plan (`ref` scoped) names its own deps bare, which here are scoped by its plan, and one naming this plan by
 * its key is this plan's own, so bare, as `childrenOf` and `hidden` name them; a dep naming a third plan is kept.
 * Pure and separate from `App`'s lookup so the three cases are testable without a plan.
 */
export function depsNamedFrom(ref: string, deps: readonly string[], current: string | undefined): readonly string[] {
  const from = splitScope(ref)?.project ?? null;
  return deps.map((dep) => {
    const scope = splitScope(dep);
    if (scope === null) return from === null ? dep : `${from}:${dep}`;
    return scope.project === current ? scope.ref : dep;
  });
}

const rank = (item: RoadmapItem | Missing) => (typeof item === "string" ? STATUS_VALUES.length : STATUS_ORDER[item.status]);

/** The progress of these items, context ones aside (known rather than to do, as a Next lane counts) and one that
 *  can't be found skipped, having no status to count. */
export function progressOf(refs: readonly string[], resolve: Rows["resolve"]): Progress {
  const work = refs.flatMap((ref) => {
    const item = resolve(ref);
    return typeof item === "string" || item.status === "context" ? [] : [item.status];
  });
  return {
    done: work.filter((status) => status === "done").length,
    review: work.filter((status) => status === "review").length,
    total: work.length,
  };
}

/** The hover on a ring or a tile's bar, one wording for both. Review is named only when something is in it, as
 *  "0 of 5 in review" on nearly every row says nothing (Alden, 2026-12-21). */
export const progressTitle = ({ done, review, total }: Progress): string =>
  review === 0 ? `${done} of ${total} done` : `${done} of ${total} done, ${review} of ${total} in review`;

/**
 * Whether an item's progress is drawn in place of its status icon (VIEW-86): any status but context, its own mark
 * small inside the ring (`InnerMark`, Alden, 2026-12-23), so progress shows at a glance whatever the status, and a
 * done item with members still open stands out. Only when something among its members is done or in review, so at
 * 0 of N the icon stays rather than an empty ring (Alden, 2026-12-22), and only while one is still left: with every
 * member done there is nothing in progress to show, and the plain icon says what it is (a full ring read as a puzzle,
 * Alden, 2026-12-23). A Next tile keeps its icon always, its bar saying the progress.
 */
export const ringStandsIn = (status: Status, progress: Progress | null): progress is Progress =>
  status !== "context" &&
  progress !== null &&
  progress.done + progress.review > 0 &&
  progress.done < progress.total;

/** An item's progress by its ref, for the graph's nodes, which are drawn by React Flow from data built without the
 *  plan's lookups: the viewer provides it around the graph, and a node outside one draws its icon. */
export const ProgressByRef = createContext<(ref: string) => Progress | null>(() => null);

/** The status icon's box, so a ring and an icon are the same size where they sit together (`VIEW-86` puts the ring in
 *  the icon's slot). */
const SIZE = ICON_BOX;
const CENTRE = ICON_CENTRE;
/** The stroke's width, which `.progress-ring circle` in the stylesheet sets and must match: the radius leaves a stroke's
 *  width inside the box on every side (half for the stroke's outer half, half a margin), so a wider stroke set there
 *  alone would be clipped. */
const STROKE = 2;
const RADIUS = CENTRE - STROKE;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
/** How much of the circle a full ring fills: all but a pixel, left just before the top, or one with every member in
 *  review reads as a large review icon (Alden, 2026-12-28). Every ring is measured on it, so none needs a case. */
const FULL = CIRCUMFERENCE - 1;

/** The icon's own stroked shapes scaled down about the centre, for the inner mark; the stroke is wider than the icon's,
 *  as it is scaled down with the shape. */
const SCALED_MARK = `translate(${CENTRE} ${CENTRE}) scale(0.42) translate(${-CENTRE} ${-CENTRE})`;
const scaledStroke = (d: string, colour: string, width: number) => (
  <g
    transform={SCALED_MARK}
    fill="none"
    stroke={colour}
    strokeWidth={width}
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d={d} />
  </g>
);

/** The item's own status, small inside its ring, in that status's colour: a dot for review, the half disc for in
 *  progress, the pencil and the tick scaled down, and nothing for to-do, whose mark is the ring itself. Not the icon
 *  itself shrunk: its outline circle would sit inside the ring as a second ring, so each takes only the part that says
 *  which status it is, from `StatusIcon`'s own paths (the pencil's body, without its band, too fine at this size). */
function InnerMark({ status }: { status: Status }) {
  const colour = STATUSES[status].colour;
  if (status === "review") return <circle cx={CENTRE} cy={CENTRE} r={1.9} style={{ fill: colour, stroke: "none" }} />;
  if (status === "in-progress") return <path d={halfDiscPath(2.3)} style={{ fill: colour, stroke: "none" }} />;
  if (status === "done") return scaledStroke(TICK_PATH, colour, 3.6);
  if (status === "planning") return scaledStroke(PENCIL_PATH, colour, 2.6);
  return null;
}

/** A small ring: done in done's colour from the top, then review in review's, the rest the track, the item's own
 *  status small inside. The colours are read from `STATUSES` rather than copied into the stylesheet, where a change
 *  would miss them. */
export function ProgressRing({ progress, status }: { progress: Progress; status: Status }) {
  const arc = (count: number) => (FULL * count) / progress.total;
  const segment = (count: number, before: number, colour: string) =>
    count > 0 && (
      <circle
        r={RADIUS}
        cx={CENTRE}
        cy={CENTRE}
        stroke={colour}
        strokeDasharray={`${arc(count)} ${CIRCUMFERENCE}`}
        strokeDashoffset={-arc(before)}
      />
    );
  return (
    <span className="progress-ring" title={progressTitle(progress)}>
      <svg viewBox={`0 0 ${SIZE} ${SIZE}`} width={SIZE} height={SIZE} aria-hidden="true">
        {/* Turned a quarter, so the segments start at the top. */}
        <g transform={`rotate(-90 ${CENTRE} ${CENTRE})`}>
          <circle r={RADIUS} cx={CENTRE} cy={CENTRE} className="progress-ring__track" />
          {segment(progress.done, 0, STATUSES.done.colour)}
          {segment(progress.review, progress.done, STATUSES.review.colour)}
        </g>
        <InnerMark status={status} />
      </svg>
    </span>
  );
}

/** What a status icon's slot holds: the item's progress when it stands in for the icon (`ringStandsIn`), the icon
 *  otherwise. One component for a row, a graph card and a parent box, so a change to how the slot is drawn lands
 *  once. */
export function StatusSlot({ status, progress }: { status: Status; progress: Progress | null }) {
  return ringStandsIn(status, progress) ? (
    <ProgressRing progress={progress} status={status} />
  ) : (
    <StatusIcon status={status} />
  );
}

/**
 * "+N items done", a button listing an item's done members below it when clicked: in an opened row and on a Next tile,
 * one component so the two cannot drift. `head` is a Next tile's with no lane, under its head rather than as a row.
 */
export function DoneToggle({
  caption,
  open,
  onToggle,
  head = false,
}: {
  caption: string;
  open: boolean;
  onToggle: () => void;
  head?: boolean;
}) {
  return (
    <button
      className={head ? "done-toggle done-toggle--head" : "done-toggle"}
      aria-expanded={open}
      onClick={onToggle}
      title={open ? "Hide the done items" : "List the done items"}
    >
      <span className="done-toggle__icon" style={{ color: STATUSES.done.colour }}>
        <StatusIcon status="done" />
      </span>
      {caption}
    </button>
  );
}

/** `label` names the list, for a screen reader and a test: the pane's by its section, a nested one by what it holds. */
function List({ refs, label, nested, rows }: { refs: readonly string[]; label: string; nested?: boolean; rows: Rows }) {
  const sorted = refs.map((ref) => ({ ref, item: rows.resolve(ref) }));
  sorted.sort((a, b) => rank(a.item) - rank(b.item) || compareRefs(a.ref, b.ref));
  return (
    <ul className={nested ? "item-list item-list--nested" : "item-list"} aria-label={label}>
      {sorted.map(({ ref, item }) => (
        <li key={ref}>
          <ExpandableRow itemRef={ref} item={item} rows={rows} />
        </li>
      ))}
    </ul>
  );
}

/** What a row that can't be found opens: nothing, having no item to read members from. */
const NOTHING = { children: [], deps: [], progress: { done: 0, review: 0, total: 0 }, done: [] } as const;

/**
 * One row that opens its members under it (its sub-items and deps, as `membersOf` gives them): the arrow before it (a
 * blank of the same width when it has none, so every row's status lines up), and the row, its ring standing in for its
 * status icon while some members are done and some left (`ringStandsIn`). The caller wraps it in its `<li>`.
 */
export function ExpandableRow({
  itemRef,
  item,
  rows,
  className,
  extra,
}: {
  itemRef: string;
  item: RoadmapItem | Missing;
  rows: Rows;
  /** A class beside `item-row`, for where it is listed. */
  className?: string;
  /** Shown at the end of the row, such as its place on Next. */
  extra?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const { children, deps, progress, done } = typeof item === "string" ? NOTHING : membersOf(itemRef, rows);
  const [doneOpen, setDoneOpen] = useState(false);
  const doneCaption = doneWords(done.length);
  // With nothing open, what it opens is its done ones, listed straight away: a second click to reach them would be
  // the only thing there.
  const onlyDone = children.length + deps.length === 0;
  const what = onlyDone
    ? "done items"
    : children.length === 0
      ? "dependencies"
      : deps.length === 0
        ? "sub-items"
        : "sub-items and dependencies";
  return (
    <>
      <div className="item-list__head">
        {children.length + deps.length + done.length > 0 ? (
          <button
            className="item-list__fold"
            aria-expanded={open}
            aria-label={`${open ? "Fold" : "Unfold"} ${itemRef}'s ${what}`}
            onClick={() => setOpen(!open)}
          >
            {open ? "▾" : "▸"}
          </button>
        ) : (
          <span className="item-list__fold" aria-hidden="true" />
        )}
        <ItemRow
          icon={typeof item === "string" ? undefined : <StatusSlot status={item.status} progress={progress} />}
          className={className}
          itemRef={itemRef}
          item={item}
          colour={rows.colourOf(itemRef)}
          hidden={rows.hidden.has(itemRef)}
          onPick={rows.pick(itemRef)}
        >
          {/* Short, since the title gives way to it: the count and done's tick, its words in the hover. "1/3" while some
              are open, beside the ring it complements, "+3" once all are done and only the plain icon is left (Alden,
              2026-12-23). */}
          {doneCaption !== null && (
            <span
              className="item-row__done"
              title={onlyDone ? doneCaption : progressTitle(progress)}
              aria-label={onlyDone ? doneCaption : progressTitle(progress)}
            >
              ({onlyDone ? `+${done.length}` : `${progress.done}/${progress.total}`}
              <span className="item-row__done-icon" style={{ color: STATUSES.done.colour }}>
                <StatusIcon status="done" />
              </span>
              )
            </span>
          )}
          {extra}
        </ItemRow>
      </div>
      {open && (
        <div className="item-list__members">
          {children.length > 0 && <p className="item-list__subhead">Sub-items</p>}
          {children.length > 0 && <List refs={children} label={`${itemRef}'s sub-items`} nested rows={rows} />}
          {deps.length > 0 && <p className="item-list__subhead">Depends on</p>}
          {deps.length > 0 && <List refs={deps} label={`${itemRef}'s dependencies`} nested rows={rows} />}
          {/* Last, what is finished: behind "+N items done" so it takes one line until asked for (Alden,
              2026-12-23). */}
          {!onlyDone && doneCaption !== null && (
            <DoneToggle caption={doneCaption} open={doneOpen} onToggle={() => setDoneOpen(!doneOpen)} />
          )}
          {onlyDone && done.length > 0 && <List refs={done} label={`${itemRef}'s done items`} nested rows={rows} />}
          {/* A level deeper than the line that lists them, as a row's own members are. */}
          {!onlyDone && doneOpen && (
            <div className="item-list__members">
              <List refs={done} label={`${itemRef}'s done items`} nested rows={rows} />
            </div>
          )}
        </div>
      )}
    </>
  );
}

export function ItemList({ title, refs, open, onToggle, ...rows }: Props) {
  return (
    <Section title={title} count={refs.length} open={open} onToggle={onToggle}>
      <List refs={refs} label={title} rows={rows} />
    </Section>
  );
}

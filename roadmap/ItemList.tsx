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
 * opens the item. A row draws its members' progress in place of its icon (`ringStandsIn`), done, in review then in
 * progress, in the same colours as a Next tile's bar, its status small inside: enough to tell a push half done from one not started
 * without opening it. In the icon's slot rather than at the row's end, which broke the alignment (Alden, 2026-12-21,
 * VIEW-86). Each opened row can open its own, so a deep tree is a few clicks rather than a cap. Not kept: a row opened
 * to look is not a setting, so the pane keys each list by its item to start them folded.
 *
 * **What a row opens is its members as a Next lane counts them**: its open sub-items and open deps (Alden,
 * 2026-12-21). A push is an item whose deps are its work, so a row of children alone opened nothing on one, and its
 * ring disagreed with the bar on its Next tile. Open ones first, as a lane lists them, then "+N items done", which
 * lists the done ones in place when clicked, so a finished sub-item is a click away without a row each until asked
 * for; a row whose members are all done lists them straight away. Each fold is one level and one click, and the deps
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
    inProgress: work.filter((status) => status === "in-progress").length,
    total: work.length,
  };
}

/** The hover on a ring or a tile's bar, one wording for both. Review and in progress are named only when something is
 *  in them, as "0 of 5 in review" on nearly every row says nothing (Alden, 2026-12-21). */
export const progressTitle = ({ done, review, inProgress, total }: Progress): string =>
  [
    `${done} of ${total} done`,
    review > 0 && `${review} of ${total} in review`,
    inProgress > 0 && `${inProgress} of ${total} in progress`,
  ]
    .filter(Boolean)
    .join(", ");

/** What a ring and a tile's bar draw over the track, in order: how many members, how many come before them, and their
 *  status's colour, from `STATUSES` rather than copied into the stylesheet, where a change would miss it. */
export const progressParts = ({ done, review, inProgress }: Progress) =>
  [
    { from: 0, count: done, colour: STATUSES.done.colour },
    { from: done, count: review, colour: STATUSES.review.colour },
    { from: done + review, count: inProgress, colour: STATUSES["in-progress"].colour },
  ].filter(({ count }) => count > 0);

/**
 * Whether an item's progress is drawn in place of its status icon (VIEW-86): any status but context, its own mark
 * small inside the ring (`InnerMark`, Alden, 2026-12-23), so progress shows at a glance whatever the status, and a
 * done item with members still open stands out. Only when something among its members is done, in review or in progress
 * (VIEW-89: a folded item with work under way looked untouched), so with none started the icon stays rather than an
 * empty ring (Alden, 2026-12-22). With every member done the ring stays, a full
 * one: it was the plain icon while a full ring was one closed circle, which read as a puzzle, and split into its
 * members it says what it is (VIEW-91, Alden, 2026-12-28). A Next tile keeps its icon always, its bar saying the
 * progress.
 */
export const ringStandsIn = (status: Status, progress: Progress | null): progress is Progress =>
  status !== "context" &&
  progress !== null &&
  progress.done + progress.review + progress.inProgress > 0;

/** An item's progress by its ref, for the graph's nodes, which are drawn by React Flow from data built without the
 *  plan's lookups: the viewer provides it around the graph, and a node outside one draws its icon. */
export const ProgressByRef = createContext<(ref: string) => Progress | null>(() => null);

/** The status icon's box, so a ring and an icon are the same size where they sit together (`VIEW-86` puts the ring in
 *  the icon's slot). */
const SIZE = ICON_BOX;
const CENTRE = ICON_CENTRE;
/** The stroke's width, which `.progress-ring__piece` in the stylesheet sets and must match: the radius leaves a stroke's
 *  width inside the box on every side (half for the stroke's outer half, half a margin), so a wider stroke set there
 *  alone would be clipped. */
const STROKE = 2;
const RADIUS = CENTRE - STROKE;
/** A pixel along the ring, as a share of its circle, where it is drawn at the box's size, as on a row. */
const RING_PIXEL = 1 / (2 * Math.PI * RADIUS);
/** The gap between a ring's pieces. */
const GAP = RING_PIXEL;
/** The point a share of the way round the ring, clockwise from the top. */
const onRing = (share: number) => {
  const angle = 2 * Math.PI * share;
  return `${CENTRE + RADIUS * Math.sin(angle)} ${CENTRE - RADIUS * Math.cos(angle)}`;
};
/** The ring from one share of the way round to another. A path, since a dashed circle's ends land a little off. */
const arcPath = (start: number, end: number) =>
  `M${onRing(start)} A${RADIUS} ${RADIUS} 0 ${end - start > 0.5 ? 1 : 0} 1 ${onRing(end)}`;
/** The most pieces a ring is split into: any more are too small to count (Alden, 2026-12-28). */
const MAX_PIECES = 8;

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

/** A small ring, clockwise from the top: done in done's colour, then review and in progress in theirs, the rest the
 *  track, the item's own status small inside. A piece for each member, so it says how many there are. Past `MAX_PIECES`
 *  it keeps that many, filled in proportion, a colour changing partway through a piece where it falls there: unbroken,
 *  it read as an item with one member (Alden, 2026-12-28). Every gap is centred on its division, so the first points
 *  straight up. */
export function ProgressRing({ progress, status }: { progress: Progress; status: Status }) {
  const { done, review, inProgress, total } = progress;
  const started = done + review + inProgress;
  const parts = [...progressParts(progress), { from: started, count: total - started, colour: "var(--line)" }];
  const pieces = Math.min(total, MAX_PIECES);
  // Each part cut where the gaps fall.
  const arcs = Array.from({ length: pieces }, (_, i) =>
    parts.map(({ from, count, colour }) => ({
      start: Math.max(i / pieces + GAP / 2, from / total),
      end: Math.min((i + 1) / pieces - GAP / 2, (from + count) / total),
      colour,
    })),
  )
    .flat()
    .filter(({ start, end }) => end > start);
  return (
    <span className="progress-ring" title={progressTitle(progress)}>
      <svg viewBox={`0 0 ${SIZE} ${SIZE}`} width={SIZE} height={SIZE} aria-hidden="true">
        {arcs.map(({ start, end, colour }) => (
          <path
            key={start}
            className="progress-ring__piece"
            d={arcPath(start, end)}
            stroke={colour}
          />
        ))}
        <InnerMark status={status} />
      </svg>
    </span>
  );
}

/** How much of an area is done (VIEW-92), in the area's own colour, what is left the same colour fainter: one smooth
 *  ring, so it doesn't read as an item's. With nothing done a pixel stays at the top, or it reads as a circle of a
 *  duller colour rather than an empty ring (Alden, 2026-12-28). */
export function AreaRing({ share, colour }: { share: number; colour: string | undefined }) {
  const [start, end] = share < RING_PIXEL ? [-RING_PIXEL / 2, RING_PIXEL / 2] : [0, share];
  return (
    <svg viewBox={`0 0 ${SIZE} ${SIZE}`} width={SIZE} height={SIZE} fill="none" stroke={colour ?? "var(--muted)"} strokeWidth={STROKE} aria-hidden="true">
      <circle r={RADIUS} cx={CENTRE} cy={CENTRE} opacity={share < 1 ? 0.3 : 1} />
      {share < 1 && <path d={arcPath(start, end)} />}
    </svg>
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
const NOTHING = { children: [], deps: [], progress: { done: 0, review: 0, inProgress: 0, total: 0 }, done: [] } as const;

/**
 * One row that opens its members under it (its sub-items and deps, as `membersOf` gives them): the arrow before it (a
 * blank of the same width when it has none, so every row's status lines up), and the row, its ring standing in for its
 * status icon once some are under way or done (`ringStandsIn`). The caller wraps it in its `<li>`.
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
          progress={typeof item !== "string" && ringStandsIn(item.status, progress) ? progressTitle(progress) : undefined}
          className={className}
          itemRef={itemRef}
          item={item}
          colour={rows.colourOf(itemRef)}
          hidden={rows.hidden.has(itemRef)}
          onPick={rows.pick(itemRef)}
        >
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

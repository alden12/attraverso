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
 * opens the item. A to-do row draws its members' progress in place of its icon (`ringStandsIn`), done then in review,
 * the same two colours as a Next tile's bar: enough to tell a push half done from one not started without opening it.
 * A row with any other status keeps its icon and no ring: one at the row's end, out of the icon column every other
 * ring sits in, broke the alignment (Alden, 2026-12-21, VIEW-86). Each opened row can open
 * its own, so a deep tree is a few clicks rather than a cap. Not kept: a row opened to look is not a setting, so the
 * pane keys each list by its item to start them folded.
 *
 * **What a row opens is its members as a Next lane counts them**: its sub-items and what it depends on (Alden,
 * 2026-12-21). A push is an item whose deps are its work, so a row of children alone opened nothing on one, and its
 * ring disagreed with the bar on its Next tile. Only the open deps are listed, since what is left is why you would
 * look, but the ring counts the done ones too, as the bar does. Each fold is one level and one click, and the deps
 * graph has no cycles, so it cannot run away. With both kinds, each gets a small heading, as "part of" and "needed
 * by" read differently.
 */
import { createContext, useState, type ReactNode } from "react";
import { ItemRow } from "./ItemRow";
import { Section } from "./Section";
import { ICON_BOX, ICON_CENTRE, StatusIcon } from "./StatusIcon";
import { compareRefs, type Progress } from "../scripts/nextBoard";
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

/** What a row opens: its sub-items, all of them as the pane lists them, and its open deps (one also a sub-item
 *  listed once, there), with the progress of every one, done deps included, as a Next tile's bar counts. An
 *  unloaded plan's dep is listed, since it may well be open; a dangling one is not, having nothing to show. */
export function membersOf(ref: string, rows: Pick<Rows, "resolve" | "childrenOf" | "depsOf">) {
  const children = rows.childrenOf(ref);
  const deps = rows.depsOf(ref).filter((dep) => !children.includes(dep));
  const openDeps = deps.filter((dep) => {
    const item = rows.resolve(dep);
    return item === "plan-not-loaded" || (typeof item !== "string" && STATUSES[item.status].open);
  });
  return { children, deps: openDeps, progress: progressOf([...children, ...deps], rows.resolve) };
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
 * Whether an item's progress is drawn in place of its status icon (VIEW-86, Alden, 2026-12-21): only a to-do item, and
 * only when something among its members is done or in review: the rule a Next tile's bar follows for its icon, so at
 * 0 of N the icon stays rather than an empty ring (Alden, 2026-12-22).
 * Any other status is one someone set (planning says not ready, which a ring can't, and done is respected with members
 * still open), so it keeps its icon. A ring therefore means the status is de facto derived, an icon that it was set.
 */
export const ringStandsIn = (status: Status, progress: Progress | null): progress is Progress =>
  status === "to-do" && progress !== null && progress.done + progress.review > 0;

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

/** A small ring: done in done's colour from the top, then review in review's, the rest the track. The colours are
 *  read from `STATUSES` rather than copied into the stylesheet, where a change would miss them. */
export function ProgressRing({ progress, asIcon = false }: { progress: Progress; /** In a status icon's slot, at its size. */ asIcon?: boolean }) {
  // Every member done, in an icon's slot: the to-do circle itself in done's colour, its size and stroke exactly, so the
  // two read as one shape in two colours (Alden, 2026-12-22). A tick inside read as done, and the item is still to do;
  // the half-drawn rings around it say what a whole one means.
  if (asIcon && progress.done === progress.total)
    return (
      <span className="progress-ring--full" style={{ color: STATUSES.done.colour }} title={progressTitle(progress)}>
        <StatusIcon status="to-do" />
      </span>
    );
  const arc = (count: number) => (CIRCUMFERENCE * count) / progress.total;
  const segment = (count: number, before: number, colour: string) =>
    count > 0 && (
      <circle r={RADIUS} cx={CENTRE} cy={CENTRE} stroke={colour} strokeDasharray={`${arc(count)} ${CIRCUMFERENCE}`} strokeDashoffset={-arc(before)} />
    );
  return (
    <span className={asIcon ? "progress-ring progress-ring--icon" : "progress-ring"} title={progressTitle(progress)}>
      <svg viewBox={`0 0 ${SIZE} ${SIZE}`} width={SIZE} height={SIZE} aria-hidden="true">
        {/* Turned a quarter, so the segments start at the top. */}
        <g transform={`rotate(-90 ${CENTRE} ${CENTRE})`}>
          <circle r={RADIUS} cx={CENTRE} cy={CENTRE} className="progress-ring__track" />
          {segment(progress.done, 0, STATUSES.done.colour)}
          {segment(progress.review, progress.done, STATUSES.review.colour)}
        </g>
      </svg>
    </span>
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
const NOTHING = { children: [], deps: [], progress: { done: 0, review: 0, total: 0 } } as const;

/**
 * One row that opens its members under it (its sub-items and open deps, as `membersOf` gives them): the arrow before
 * it (a blank of the same width when it has none, so every row's status lines up), and the row, its ring standing in for
 * a to-do icon.
 * The caller wraps it in its `<li>`.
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
  const { children, deps, progress } = typeof item === "string" ? NOTHING : membersOf(itemRef, rows);
  const what = children.length === 0 ? "dependencies" : deps.length === 0 ? "sub-items" : "sub-items and dependencies";
  return (
    <>
      <div className="item-list__head">
        {children.length + deps.length > 0 ? (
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
          icon={typeof item !== "string" && ringStandsIn(item.status, progress) ? <ProgressRing progress={progress} asIcon /> : undefined}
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
          {children.length > 0 && deps.length > 0 && <p className="item-list__subhead">Sub-items</p>}
          {children.length > 0 && <List refs={children} label={`${itemRef}'s sub-items`} nested rows={rows} />}
          {children.length > 0 && deps.length > 0 && <p className="item-list__subhead">Depends on</p>}
          {deps.length > 0 && <List refs={deps} label={`${itemRef}'s dependencies`} nested rows={rows} />}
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

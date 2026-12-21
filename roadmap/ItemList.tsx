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
 * opens the item. The row ends in a ring of its sub-items' progress, done then in review, the same two colours as a
 * Next tile's bar: enough to tell a push half done from one not started without opening it. Each opened row can open
 * its own, so a deep tree is a few clicks rather than a cap. Not kept: a row opened to look is not a setting, so the
 * pane keys each list by its item to start them folded.
 */
import { useState, type ReactNode } from "react";
import { ItemRow } from "./ItemRow";
import { Section } from "./Section";
import { compareRefs, type Progress } from "../scripts/nextBoard";
import { STATUS_ORDER, STATUS_VALUES, STATUSES, type RoadmapItem } from "../scripts/tickets";
import type { Missing } from "./ItemRow";

/** What drawing a row and opening its sub-items needs, from whoever holds the plan. */
export interface Rows {
  /** The item a ref names, this plan's or another loaded plan's, or why there is none. */
  resolve: (ref: string) => RoadmapItem | Missing;
  /** An item's direct sub-items, named as its ref is (`key:REF.1` under `key:REF`); none for one not found. */
  childrenOf: (ref: string) => readonly string[];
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

const RADIUS = 5;
/** The stroke's width, which `.progress-ring circle` in the stylesheet sets and must match: the box leaves a stroke's
 *  width outside the radius on every side (half for the stroke's outer half, half a margin), so a wider stroke set
 *  there alone would be clipped. */
const STROKE = 2;
const SIZE = 2 * (RADIUS + STROKE);
const CENTRE = SIZE / 2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/** A small ring: done in done's colour from the top, then review in review's, the rest the track. The colours are
 *  read from `STATUSES` rather than copied into the stylesheet, where a change would miss them. */
export function ProgressRing({ progress }: { progress: Progress }) {
  const arc = (count: number) => (CIRCUMFERENCE * count) / progress.total;
  const segment = (count: number, before: number, colour: string) =>
    count > 0 && (
      <circle r={RADIUS} cx={CENTRE} cy={CENTRE} stroke={colour} strokeDasharray={`${arc(count)} ${CIRCUMFERENCE}`} strokeDashoffset={-arc(before)} />
    );
  return (
    <span className="progress-ring" title={progressTitle(progress)}>
      <svg viewBox={`0 0 ${SIZE} ${SIZE}`} width={SIZE} height={SIZE} aria-hidden="true">
        <circle r={RADIUS} cx={CENTRE} cy={CENTRE} className="progress-ring__track" />
        {segment(progress.done, 0, STATUSES.done.colour)}
        {segment(progress.review, progress.done, STATUSES.review.colour)}
      </svg>
    </span>
  );
}

/** `label` names the outer list, for a screen reader and a test; a nested one is named by the row above it. */
function List({ refs, label, rows }: { refs: readonly string[]; label?: string; rows: Rows }) {
  const sorted = refs.map((ref) => ({ ref, item: rows.resolve(ref) }));
  sorted.sort((a, b) => rank(a.item) - rank(b.item) || compareRefs(a.ref, b.ref));
  return (
    <ul className={label === undefined ? "item-list item-list--nested" : "item-list"} aria-label={label}>
      {sorted.map(({ ref, item }) => (
        <li key={ref}>
          <ExpandableRow itemRef={ref} item={item} rows={rows} />
        </li>
      ))}
    </ul>
  );
}

/**
 * One row that opens its sub-items under it: the arrow before it (a blank of the same width when it has none, so every
 * row's status lines up), the row, and its sub-items' ring at the end. The caller wraps it in its `<li>`.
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
  /** Shown at the end of the row, before the ring, such as its place on Next. */
  extra?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const children = typeof item === "string" ? [] : rows.childrenOf(itemRef);
  const progress = progressOf(children, rows.resolve);
  return (
    <>
      <div className="item-list__head">
        {children.length > 0 ? (
          <button
            className="item-list__fold"
            aria-expanded={open}
            aria-label={open ? `Fold ${itemRef}'s sub-items` : `Unfold ${itemRef}'s sub-items`}
            onClick={() => setOpen(!open)}
          >
            {open ? "▾" : "▸"}
          </button>
        ) : (
          <span className="item-list__fold" aria-hidden="true" />
        )}
        <ItemRow
          className={className}
          itemRef={itemRef}
          item={item}
          colour={rows.colourOf(itemRef)}
          hidden={rows.hidden.has(itemRef)}
          onPick={rows.pick(itemRef)}
        >
          {extra}
          {/* Sub-items all context have no work to show progress on. */}
          {progress.total > 0 && <ProgressRing progress={progress} />}
        </ItemRow>
      </div>
      {open && <List refs={children} rows={rows} />}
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

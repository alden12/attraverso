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
 * from a button at its end as a Next tile folds, so clicking the row still opens the item. Folded, the button says how
 * many are done ("2/5"), and its hover says how many are at each status: enough to tell a push half done from one not
 * started without opening it. Each opened row can open its own, so a deep tree is a few clicks rather than a cap.
 * Not kept: a row opened to look is not a setting, so the pane keys each list by its item to start them folded.
 */
import { useState } from "react";
import { ItemRow } from "./ItemRow";
import { Section } from "./Section";
import { compareRefs } from "../scripts/nextBoard";
import { STATUS_ORDER, STATUS_VALUES, STATUSES, type RoadmapItem } from "../scripts/tickets";
import type { Missing } from "./ItemRow";

interface Rows {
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

/** Done of all of them, context ones aside (known rather than to do, as a Next lane counts), and the count at each
 *  status in the order every listing uses, for the fold's hover. */
export function tally(refs: readonly string[], resolve: Rows["resolve"]) {
  const statuses = refs.flatMap((ref) => {
    const item = resolve(ref);
    return typeof item === "string" ? [] : [item.status];
  });
  const work = statuses.filter((status) => status !== "context");
  const counts = STATUS_VALUES.map((status) => [status, statuses.filter((s) => s === status).length] as const)
    .filter(([, count]) => count > 0)
    .sort(([a], [b]) => STATUS_ORDER[a] - STATUS_ORDER[b]);
  return {
    done: work.filter((status) => status === "done").length,
    total: work.length,
    breakdown: counts.map(([status, count]) => `${count} ${STATUSES[status].label}`).join(", "),
  };
}

/** The fold button's text: open or not, then done of all. Sub-items all context have no work to count, and "0/0"
 *  reads as empty, so they show the arrow alone. */
export function foldText(open: boolean, counts: Pick<ReturnType<typeof tally>, "done" | "total">) {
  const arrow = open ? "▾" : "▸";
  return counts.total > 0 ? `${arrow} ${counts.done}/${counts.total}` : arrow;
}

/** `label` names the outer list, for a screen reader and a test; a nested one is named by the row above it. */
function List({ refs, label, ...rows }: Rows & { refs: readonly string[]; label?: string }) {
  const sorted = refs.map((ref) => ({ ref, item: rows.resolve(ref) }));
  sorted.sort((a, b) => rank(a.item) - rank(b.item) || compareRefs(a.ref, b.ref));
  return (
    <ul className={label === undefined ? "item-list item-list--nested" : "item-list"} aria-label={label}>
      {sorted.map(({ ref, item }) => (
        <Row key={ref} itemRef={ref} item={item} {...rows} />
      ))}
    </ul>
  );
}

function Row({ itemRef, item, ...rows }: Rows & { itemRef: string; item: RoadmapItem | Missing }) {
  const [open, setOpen] = useState(false);
  const children = typeof item === "string" ? [] : rows.childrenOf(itemRef);
  const counts = children.length > 0 ? tally(children, rows.resolve) : null;
  return (
    <li>
      <div className="item-list__head">
        <ItemRow itemRef={itemRef} item={item} colour={rows.colourOf(itemRef)} hidden={rows.hidden.has(itemRef)} onPick={rows.pick(itemRef)} />
        {counts !== null && (
          <button
            className="item-list__fold"
            aria-expanded={open}
            aria-label={open ? `Fold ${itemRef}'s sub-items` : `Unfold ${itemRef}'s sub-items`}
            title={`Sub-items: ${counts.breakdown}`}
            onClick={() => setOpen(!open)}
          >
            {foldText(open, counts)}
          </button>
        )}
      </div>
      {open && <List refs={children} {...rows} />}
    </li>
  );
}

export function ItemList({ title, refs, open, onToggle, ...rows }: Props) {
  return (
    <Section title={title} count={refs.length} open={open} onToggle={onToggle}>
      <List refs={refs} label={title} {...rows} />
    </Section>
  );
}

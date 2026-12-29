/**
 * The Plan tab's rows (`DIST-28.1`): every loaded project, its areas, and their items with sub-items under their
 * parent, as one outline, a nested plan under the plan its file sits in. Which rows there are, and where the arrow
 * keys go among them, apart from the component that draws them so both are tested without a browser.
 *
 * A flat list of the rows on screen, each with its depth, rather than nested nodes: the arrow keys move by what is
 * drawn next, whatever it sits under, and a folded row's insides are simply not in it.
 */
import { areasOf, parentRef, STATUSES, type RoadmapItem, type Status } from "../scripts/tickets";
import type { ProjectPlan } from "./store";

export type TreeProject = Pick<ProjectPlan, "key" | "name" | "items" | "areaInfo" | "nestedIn">;

export type TreeRow = {
  /** Unique in the tree and the same after a reload, so what was unfolded can be kept by it. */
  id: string;
  depth: number;
  parent: string | null;
  /** Whether it is unfolded, or null when it holds nothing to unfold. */
  open: boolean | null;
} & (
  | { kind: "project"; name: string }
  /** `doneShare` is how much of it is done, from 0 to 1. */
  | { kind: "area"; project: string; area: string; name: string; openItems: number; doneShare: number }
  | { kind: "item"; project: string; item: RoadmapItem }
  /** "+N items done", the finished ones of the area or item above it, listed when unfolded. */
  | { kind: "done"; count: number }
);

export const itemRowId = (project: string, ref: string) => `item:${project}/${ref}`;
export const projectRowId = (project: string) => `project:${project}`;
const areaRowId = (project: string, area: string) => `area:${project}/${area}`;

interface Options {
  /** Statuses the settings hide. A hidden item's shown sub-items move up to its nearest shown parent, or its area. */
  hidden: ReadonlySet<Status>;
  /** Whether a row is unfolded, given how it starts: only a project at the top does. */
  isOpen: (id: string, start: boolean) => boolean;
}

export function planRows(projects: readonly TreeProject[], { hidden, isOpen }: Options): TreeRow[] {
  const rows: TreeRow[] = [];
  const loaded = new Set(projects.map((project) => project.key));

  const addProject = (project: TreeProject, depth: number, parent: string | null) => {
    const id = projectRowId(project.key);
    const nested = projects.filter((each) => each.nestedIn === project.key);
    const shown = project.items.filter((item) => !hidden.has(item.status));
    const open = nested.length + shown.length === 0 ? null : isOpen(id, parent === null);
    rows.push({ id, depth, parent, open, kind: "project", name: project.name });
    if (open !== true) return;
    // Nested plans first, as folders come before files.
    for (const each of nested) addProject(each, depth + 1, id);

    const shownRefs = new Set(shown.map((item) => item.id));
    /** The items directly in an area or an item, by its row's id. */
    const under = new Map<string, RoadmapItem[]>();
    // Counted here, in the one pass, rather than by filtering every item again for each area.
    const openIn = new Map<string, number>();
    for (const item of shown) {
      if (STATUSES[item.status].open) openIn.set(item.area, (openIn.get(item.area) ?? 0) + 1);
      let holder = item.parent;
      while (holder !== null && !shownRefs.has(holder)) holder = parentRef(holder);
      const key = holder === null ? areaRowId(project.key, item.area) : itemRowId(project.key, holder);
      const siblings = under.get(key);
      if (siblings === undefined) under.set(key, [item]);
      else siblings.push(item);
    }
    // Done with nothing left under it. A done item with open sub-items stays among the open ones, or they would be
    // out of sight behind "+N items done".
    const finished = (item: RoadmapItem): boolean => item.status === "done" && (under.get(itemRowId(project.key, item.id)) ?? []).every(finished);

    const addItems = (items: readonly RoadmapItem[], at: number, holder: string) => {
      const addItem = (item: RoadmapItem, level: number, above: string) => {
        const rowId = itemRowId(project.key, item.id);
        const members = under.get(rowId) ?? [];
        const unfolded = members.length === 0 ? null : isOpen(rowId, false);
        rows.push({ id: rowId, depth: level, parent: above, open: unfolded, kind: "item", project: project.key, item });
        if (unfolded === true) addItems(members, level + 1, rowId);
      };
      const done: RoadmapItem[] = [];
      for (const item of items) {
        if (finished(item)) done.push(item);
        else addItem(item, at, holder);
      }
      if (done.length === 0) return;
      const doneId = `done:${holder}`;
      const unfolded = isOpen(doneId, false);
      rows.push({ id: doneId, depth: at, parent: holder, open: unfolded, kind: "done", count: done.length });
      if (unfolded) for (const item of done) addItem(item, at + 1, doneId);
    };

    // How far along each area is: every item in it, whatever the settings hide, context aside as known rather than to do.
    const work = new Map<string, { done: number; total: number }>();
    for (const item of project.items) {
      if (item.status === "context") continue;
      const { done, total } = work.get(item.area) ?? { done: 0, total: 0 };
      work.set(item.area, { done: done + Number(item.status === "done"), total: total + 1 });
    }
    for (const area of areasOf(shown)) {
      const areaId = areaRowId(project.key, area);
      const unfolded = isOpen(areaId, false);
      const { done, total } = work.get(area) ?? { done: 1, total: 1 }; // all context: nothing left to do
      rows.push({
        id: areaId,
        depth: depth + 1,
        parent: id,
        open: unfolded,
        kind: "area",
        project: project.key,
        area,
        name: project.areaInfo[area]?.name ?? area,
        openItems: openIn.get(area) ?? 0,
        doneShare: done / total,
      });
      if (unfolded) addItems(under.get(areaId) ?? [], depth + 2, areaId);
    }
  };

  // A project whose parent isn't loaded is at the top, rather than lost.
  for (const project of projects) if (project.nestedIn === null || !loaded.has(project.nestedIn)) addProject(project, 0, null);
  return rows;
}

/** `turned` (the rows that are not as they start) with everything a row sits inside unfolded, so that it shows. The same
 *  again when they already are, so doing it twice is harmless; unchanged when the tree does not have the row. */
export function unfoldedTo(id: string, turned: ReadonlySet<string>, projects: readonly TreeProject[], hidden: ReadonlySet<Status>): Set<string> {
  const starts = new Map<string, boolean>();
  // Everything unfolded, so every row is listed, noting how each one starts on the way.
  const all = planRows(projects, {
    hidden,
    isOpen: (row, start) => {
      starts.set(row, start);
      return true;
    },
  });
  const parents = new Map(all.map((row) => [row.id, row.parent]));
  const after = new Set(turned);
  for (let at = parents.get(id) ?? null; at !== null; at = parents.get(at) ?? null) {
    if (starts.get(at)) after.delete(at);
    else after.add(at);
  }
  return after;
}

/** What a key does on a row, as in any tree (the ARIA tree pattern): moves to another, or folds or unfolds this one.
 *  Null for a key that does nothing here, which is then left to the browser. */
export function treeKey(rows: readonly TreeRow[], id: string, key: string): { focus: string } | { toggle: string } | null {
  const at = rows.findIndex((row) => row.id === id);
  const row = rows[at];
  if (row === undefined) return null;
  const focus = (target: string | null | undefined) => (target == null ? null : { focus: target });
  switch (key) {
    case "ArrowDown":
      return focus(rows[at + 1]?.id);
    case "ArrowUp":
      return focus(rows[at - 1]?.id);
    case "Home":
      return focus(rows[0]?.id);
    case "End":
      return focus(rows.at(-1)?.id);
    case "ArrowRight":
      return row.open === null ? null : row.open ? focus(rows[at + 1]?.id) : { toggle: id };
    case "ArrowLeft":
      return row.open === true ? { toggle: id } : focus(row.parent);
    default:
      return null;
  }
}

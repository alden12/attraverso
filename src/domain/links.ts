/**
 * What an item links to and what links to it (`CTX-18.1`), for `get_item`.
 *
 * **A link is an edge**, a dependency or a mention (`dependencies.kind`), read both ways: forward, what the item
 * depends on and what its text names; back, its dependents and the items whose text names it. Mentions are recorded
 * when the text is written (`mentions.ts`), so this is lookups only, never a search of the text.
 *
 * **Every project the caller owns is searched**, since a mention may name another project (`apm:CTX-18`) and an
 * item in one plan file is often the reason for one in another.
 *
 * **Newest first, and capped**, because a well-known item (a protocol, an often-cited decision) collects links from
 * everything written about it, and the newest are what a reader is most likely after: the most recent sessions'
 * work. What is left out is counted, so the reader knows there is more and can search for it.
 *
 * Deleted items neither link nor are linked to here: a tombstone is in the plan to keep its ref unused, not as
 * something to read.
 */
import { and, eq, inArray, isNull, ne } from "drizzle-orm";
import type { Database } from "../db/client";
import { dependencies, items, scopedDependencies, type EdgeKind } from "../db/schema";
import type { OwnedProject } from "./owned";
import type { Item } from "./items";
import { listProjects } from "./projects";

/** How many links each direction shows before counting the rest. */
export const LINKS_SHOWN = 12;

/** How one item links to another; an item linked in both ways is one entry naming both. */
export type LinkKind = "depends on" | "mentions";
const HOW: Record<EdgeKind, LinkKind> = { depends: "depends on", mentions: "mentions" };

export interface Link {
  /** `REF` in the item's own project, `key:REF` in another. */
  ref: string;
  title: string;
  status: string;
  /**
   * What the list sorts by, newest first: the linked item's last update. Forward, so recently active targets come
   * first (when this item's own text was written is one date for every forward link, so it would order nothing);
   * back, so the latest work naming this item does.
   */
  at: string;
  how: LinkKind[];
}

export interface ItemLinks {
  out: Link[];
  in: Link[];
  /** How many each direction left out past `LINKS_SHOWN`. */
  moreOut: number;
  moreIn: number;
}

type Row = { id: string; projectId: string; ref: string; title: string; status: string; updatedAt: string };
const ROW = { id: items.id, projectId: items.projectId, ref: items.ref, title: items.title, status: items.status, updatedAt: items.updatedAt } as const;

export async function itemLinks(db: Database, ownerId: string, project: OwnedProject, item: Item, shown = LINKS_SHOWN): Promise<ItemLinks> {
  const owned = await listProjects(db, ownerId);
  const keyOf = new Map<string, string>(owned.map((p) => [p.id, p.key]));
  const idOfKey = new Map<string, string>(owned.map((p) => [p.key, p.id]));
  const named = (row: { projectId: string; ref: string }) => (row.projectId === project.id ? row.ref : `${keyOf.get(row.projectId)}:${row.ref}`);

  const out = new Map<string, Link>();
  const into = new Map<string, Link>();
  const add = (links: Map<string, Link>, row: Row, kind: EdgeKind) => {
    const ref = named(row);
    const link = links.get(ref);
    const how = HOW[kind];
    if (link === undefined) links.set(ref, { ref, title: row.title, status: row.status, at: row.updatedAt, how: [how] });
    else if (!link.how.includes(how)) link.how.push(how);
  };

  // Forward, within the project.
  for (const row of await db
    .select({ ...ROW, kind: dependencies.kind })
    .from(dependencies)
    .innerJoin(items, eq(dependencies.dependsOnId, items.id))
    .where(and(eq(dependencies.itemId, item.id), isNull(items.deletedAt))))
    add(out, row, row.kind);

  // Forward, to other projects: resolved one query per project, where it is loaded (one that isn't still shows on
  // the item's "depends on" line).
  const scoped = await db.select().from(scopedDependencies).where(eq(scopedDependencies.itemId, item.id));
  const wanted = new Map<string, Set<string>>(); // project id -> refs
  for (const target of scoped) {
    const projectId = idOfKey.get(target.targetProject);
    if (projectId !== undefined) wanted.set(projectId, (wanted.get(projectId) ?? new Set()).add(target.targetRef));
  }
  const rowsByKey = new Map<string, Row>();
  for (const [projectId, refs] of wanted)
    for (const row of await db
      .select(ROW)
      .from(items)
      .where(and(eq(items.projectId, projectId), inArray(items.ref, [...refs]), isNull(items.deletedAt))))
      rowsByKey.set(`${row.projectId}:${row.ref}`, row);
  for (const target of scoped) {
    const row = rowsByKey.get(`${idOfKey.get(target.targetProject)}:${target.targetRef}`);
    if (row !== undefined) add(out, row, target.kind);
  }

  // Back, within the project.
  for (const row of await db
    .select({ ...ROW, kind: dependencies.kind })
    .from(dependencies)
    .innerJoin(items, eq(dependencies.itemId, items.id))
    .where(and(eq(dependencies.dependsOnId, item.id), isNull(items.deletedAt))))
    add(into, row, row.kind);

  // Back, from the owner's other projects naming it by key. Only the owner's: on the hosted server another person's
  // project can have the same key, and its edges name that project, not this one.
  for (const row of await db
    .select({ ...ROW, kind: scopedDependencies.kind })
    .from(scopedDependencies)
    .innerJoin(items, eq(scopedDependencies.itemId, items.id))
    .where(
      and(
        eq(scopedDependencies.targetProject, project.key),
        eq(scopedDependencies.targetRef, item.ref),
        inArray(
          items.projectId,
          owned.map((p) => p.id),
        ),
        ne(items.projectId, project.id),
        isNull(items.deletedAt),
      ),
    ))
    add(into, row, row.kind);

  const newest = (links: Map<string, Link>) => [...links.values()].sort((a, b) => b.at.localeCompare(a.at) || a.ref.localeCompare(b.ref, undefined, { numeric: true }));
  const forward = newest(out);
  const back = newest(into);
  return { out: forward.slice(0, shown), in: back.slice(0, shown), moreOut: Math.max(0, forward.length - shown), moreIn: Math.max(0, back.length - shown) };
}

/**
 * The order we agreed to work in (`PROJ-8`).
 *
 * Sessions here repeatedly end on a sequence - "search first, then trim the pack, then Hono" - and until this
 * existed that agreement was written down nowhere, so the next session re-derived it or quietly picked
 * something else. None of the fields already present is this: `dependencies` is a hard constraint rather than
 * a preference (sequencing with it would put untrue edges in the graph, and the graph is the product),
 * `priority` is a global integer that cannot be maintained across 157 items, and `status` says "committed or
 * not" without saying in what order.
 *
 * **The ranking is the feature, not the length.** It was "five to ten refs" until `PROJ-13` (2026-11-14): the
 * shortness was meant to force "does this beat what is already third?". The board (`VIEW-46`) made a longer
 * list readable, so the length advice went; what still forces the comparison is that the list is one ordered
 * list per project, replaced whole, most important first.
 *
 * Two rules here are worth stating because neither is obvious:
 *
 * - **Done and soft-deleted items are filtered on read, never removed on write.** Mutating stored state when
 *   a status changes is the stored-derived-state hazard this model refuses everywhere else, and it keeps the
 *   row recoverable if an item is undeleted.
 * - **An item whose dependencies are unmet is flagged, not rejected.** Wanting to do something before it is
 *   unblocked is a real intention, and often the reason to go unblock the dependency. Refusing would make the
 *   list lie about what was agreed.
 */
import { and, asc, eq, inArray, isNull, notInArray } from "drizzle-orm";
import type { Database, Tx } from "../db/client";
import { items, projectNext, projects } from "../db/schema";
import { dependencyRefsByItem } from "./dependencies";
import { mutate, type Actor } from "./events";
import type { OwnedProjectId } from "./owned";
import { nextBoard, type BoardItem, type NextBoard } from "../../scripts/nextBoard";
import { CLOSED_STATUSES, splitScope, type Status } from "../../scripts/tickets";

/**
 * The stored refs in position order, unfiltered: what the event log records, what a rewrite replaces, and what
 * `toggleNext` edits, so a closed item's place is kept.
 */
async function storedRefs(tx: Tx, projectId: OwnedProjectId): Promise<string[]> {
  const rows = await tx
    .select({ ref: items.ref })
    .from(projectNext)
    .innerJoin(items, eq(projectNext.itemId, items.id))
    .where(eq(projectNext.projectId, projectId))
    .orderBy(asc(projectNext.position));
  return rows.map((row) => row.ref);
}

/**
 * The agreed order as it is shown: the open entries, in position order. Done, context and soft-deleted refs drop out
 * on read and are never removed on write, so reopening or undeleting an item restores its place.
 *
 * **An entry in review keeps its numbered place** (`PROJ-16`, Alden 2026-12-14). It used to drop out, as work that
 * had left your hands; but it is still work to see through, drawn in Now with the entries in progress, and dropping it
 * is how a pull request waiting on review gets forgotten. The board (`boardOf`), the viewer's feed (`asPlan`) and the
 * library's `getNext` all read this one filter, so they number Next alike.
 */
export async function nextRefs(db: Database, projectId: OwnedProjectId): Promise<string[]> {
  const rows = await db
    .select({ ref: items.ref })
    .from(projectNext)
    .innerJoin(items, eq(projectNext.itemId, items.id))
    .where(and(eq(projectNext.projectId, projectId), isNull(items.deletedAt), notInArray(items.status, [...CLOSED_STATUSES])))
    .orderBy(asc(projectNext.position));
  return rows.map((row) => row.ref);
}

/**
 * Replace the whole list, in the given order.
 *
 * Declarative rather than add/remove, exactly as `setDependencies` is: an agent that can only append cannot
 * correct its own mistake, and a partial mutation is how a list nobody re-examines accumulates. Passing `[]`
 * clears it.
 *
 * Positions are rewritten wholesale - delete then insert inside the transaction - because ten rows and one
 * call do not justify a fractional-index scheme, and the unique index on `(project_id, position)` would have
 * to be worked around by any scheme that reordered in place.
 *
 * Returns the list as `nextRefs` shows it, which can be shorter than what was written when a closed item is named.
 * The caller is expected to say so rather than let the difference pass silently.
 */
export async function setNext(db: Database, projectId: OwnedProjectId, refs: string[], actor: Actor): Promise<string[]> {
  // Deduplicated rather than refused: the primary key would reject the repeat anyway, and "you listed PROJ-8
  // twice" is not a decision the caller needs to make again.
  const wanted = [...new Set(refs)];

  await mutate(db, actor, async (tx) => {
    const targets =
      wanted.length === 0
        ? []
        : await tx
            .select({ id: items.id, ref: items.ref })
            .from(items)
            .where(and(eq(items.projectId, projectId), inArray(items.ref, wanted)));

    const found = new Map(targets.map((t) => [t.ref, t.id]));
    const missing = wanted.filter((ref) => !found.has(ref));
    if (missing.length > 0) throw new Error(`no item ${missing.map((r) => `"${r}"`).join(", ")} in this project`);

    const before = await storedRefs(tx, projectId);
    await tx.delete(projectNext).where(eq(projectNext.projectId, projectId));
    if (wanted.length > 0) {
      await tx.insert(projectNext).values(wanted.map((ref, index) => ({ projectId, itemId: found.get(ref)!, position: index })));
    }

    return {
      result: wanted,
      event: { projectId, entityType: "project", entityId: projectId, kind: "next-changed", before: { next: before }, after: { next: wanted } },
    };
  });

  return nextRefs(db, projectId);
}

/**
 * Put one item at the end of the agreed order, or take it out (the viewer's "add to next", `VIEW-46`).
 *
 * The one place the list is edited by a single ref rather than replaced whole, because a person clicking a button
 * on one item is not restating the list. It is still `setNext` underneath, so there is one write and one event
 * shape. It works on the *stored* refs rather than the shown ones, so a done item's place is kept and reopening it
 * still restores it. Adding an item already listed leaves it where it is.
 */
export async function toggleNext(db: Database, projectId: OwnedProjectId, ref: string, listed: boolean, actor: Actor): Promise<string[]> {
  const stored = await storedRefs(db, projectId);
  if (listed && stored.includes(ref)) return nextRefs(db, projectId);
  return setNext(db, projectId, listed ? [...stored, ref] : stored.filter((candidate) => candidate !== ref), actor);
}

/**
 * The Next board as `get_project`, `get_next`, `set_next` and the viewer's Next pane draw it (`PROJ-16`): Now, then
 * the Next entries as groups, each item once. The rules are `nextBoard`'s, which the viewer runs over its own feed;
 * this only gathers its input.
 *
 * **Another project's members are resolved among the owner's own projects**, as `get_item`'s links are: on the hosted
 * server another person's project can have the same key, and a dep names the owner's. One the owner has not loaded
 * is drawn as such and counted as open, so a push whose work lives in a nested plan reads as unfinished rather than
 * empty.
 *
 * The Next list is `nextRefs`, so the positions it numbers are the ones a reader can see.
 */
export async function boardOf(db: Database, projectId: OwnedProjectId): Promise<NextBoard> {
  const [self] = await db.select({ key: projects.key, ownerId: projects.ownerId }).from(projects).where(eq(projects.id, projectId));
  if (self === undefined) throw new Error("no such project");

  const rows = await db
    .select({ id: items.id, ref: items.ref, status: items.status, title: items.title })
    .from(items)
    .where(and(eq(items.projectId, projectId), isNull(items.deletedAt)));
  const deps = await dependencyRefsByItem(db, projectId);
  const here: BoardItem[] = rows.map((row) => ({ id: row.ref, status: row.status as Status, title: row.title, deps: deps.get(row.id) ?? [] }));

  const next = await nextRefs(db, projectId);

  const named = new Set(here.flatMap((item) => item.deps.flatMap((dep) => splitScope(dep)?.project ?? [])));
  named.delete(self.key);
  // A dep that names this project by its own key is unusual but valid, and is this project's item.
  const elsewhere = new Map<string, BoardItem[]>([[self.key, here]]);
  if (named.size > 0) {
    const owned = await db
      .select({ id: projects.id, key: projects.key })
      .from(projects)
      .where(and(eq(projects.ownerId, self.ownerId), inArray(projects.key, [...named])));
    // One query for all of them rather than one each, which on the hosted server is a round trip per project on
    // every `get_project`.
    const keyOf = new Map(owned.map((project) => [project.id, project.key]));
    for (const project of owned) elsewhere.set(project.key, []);
    if (owned.length > 0) {
      const theirs = await db
        .select({ projectId: items.projectId, ref: items.ref, status: items.status, title: items.title })
        .from(items)
        .where(and(inArray(items.projectId, [...keyOf.keys()]), isNull(items.deletedAt)));
      // Their deps are not needed: a member is drawn one level deep, with only its children counted.
      for (const row of theirs) elsewhere.get(keyOf.get(row.projectId)!)!.push({ id: row.ref, status: row.status as Status, title: row.title, deps: [] });
    }
  }
  return nextBoard({ next, items: here, elsewhere });
}

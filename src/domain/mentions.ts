/**
 * Mentions as edges (`CTX-18.1`): the items an item's text names, recorded when that text is written.
 *
 * **Written, not searched for.** `get_item`'s links and a rename both need "what names this item?", and answering it
 * from the text means searching every item and comment the owner has, on every read. So each write that changes an
 * item's text (its title or body, or a comment on it) recomputes that item's `mentions` edges, and readers look them
 * up. A comment's mention is its item's: the edge says the item is connected to the target, and the comment is
 * where the reader finds how.
 *
 * **Stored in the plan file and loaded as written**, as `mentions:` beside `deps:`, rather than recomputed on load,
 * since a plan reloads often. The list holds every ref-shaped mention, **resolved or not** (`CTX-18.5`): an unresolved
 * one is a row in the database, and the file is the database's durable copy, so leaving them out would mean parsing
 * every text on each load to put them back. The viewer's feed (`asPlan`) and the links a reader sees show only the
 * resolved ones. A hand edit to the text leaves the list stale until the item's text is next written, or
 * `apm:check --fix` recomputes it.
 *
 * `mentionedRefs` decides what counts as a mention, with the same boundaries a rename rewrites by.
 */
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { Database, Tx } from "../db/client";
import { timestamp } from "../db/ids";
import { comments, dependencies, items, projects, scopedDependencies } from "../db/schema";
import { dependencyRefs } from "./dependencies";
import { mentionedRefs } from "./rename";
import { isRef } from "../../scripts/tickets";
import { mutate, type Actor } from "./events";
import type { OwnedProjectId } from "./owned";

/** What a write linked, for its reply: the refs now mentioned, and those that look like a ref here but name nothing. */
export interface Mentions {
  mentions: string[];
  /** A ref in an area this project has (or in a loaded project) with no live item: probably a typo, so said. A
   *  ref-shaped word in no area here (`ISO-8601`, `UTF-8`) is just a word, and not listed. */
  unknown: string[];
}

/**
 * Replace an item's `mentions` edges with what its title, body and comments name now.
 *
 * **A ref that names no live item is kept, unresolved** (`CTX-18.5`), as a scoped row aimed at the project it names,
 * this one included, as an unresolved scoped dependency is. That is what lets the other end's write fix it by lookup:
 * creating the item (or renaming one onto the ref) turns the rows naming it into links (`relinkArrived`), and deleting
 * one turns its links back into rows (`unlinkDeparted`). So whatever order things are written in, the edges are what
 * writing every text now would give, which is what `apm:check` recomputes. Readers show only the resolved ones; the
 * plan file keeps both. A mention of the item itself is not a link.
 *
 * `about` narrows what `unknown` reports to the refs that text names, for a comment's write: the edges are the
 * whole item's, but a body holding one bad ref would otherwise have every comment on it repeat that ref as though
 * the comment had named it.
 */
export async function setMentions(tx: Tx, itemId: string, about?: string): Promise<Mentions> {
  const item = (await tx.select({ id: items.id, ref: items.ref, projectId: items.projectId, title: items.title, body: items.body }).from(items).where(eq(items.id, itemId)))[0];
  if (item === undefined) return { mentions: [], unknown: [] };
  const self = (await tx.select({ key: projects.key, ownerId: projects.ownerId }).from(projects).where(eq(projects.id, item.projectId)))[0]!;
  const remarks = await tx.select({ body: comments.body }).from(comments).where(eq(comments.itemId, item.id)).orderBy(asc(comments.createdAt));
  const text = [item.title, item.body ?? "", ...remarks.map((remark) => remark.body)].join("\n");

  // Gathered by project, so each is one query however many refs the text names.
  const wanted = new Map<string, Set<string>>(); // project key -> refs
  for (const mention of mentionedRefs(text)) {
    // A token no item could ever hold (`imp-17` from a branch name, `Apache-2.0`, `A-01`) is dropped here, before it
    // can become an unresolved row: nothing can be created or renamed onto it, so it would wait forever. A ref-shaped
    // word (`ISO-8601`) passes and is kept, the accepted cost of not knowing every area a text may yet gain.
    if (!isRef(mention.ref)) continue;
    const key = mention.project ?? self.key;
    if (key === self.key && mention.ref === item.ref) continue;
    wanted.set(key, (wanted.get(key) ?? new Set()).add(mention.ref));
  }

  const local: string[] = [];
  const scoped: { project: string; ref: string }[] = [];
  const unknown: string[] = [];
  /** Unresolved, as `dependencyRefs` names them (`key:REF`, this project's too), to leave out of the reply's list. */
  const unresolved = new Set<string>();
  for (const [key, refs] of wanted) {
    const project = (await tx.select({ id: projects.id }).from(projects).where(and(eq(projects.ownerId, self.ownerId), eq(projects.key, key))))[0];
    // A project that isn't loaded can't be checked, so its mentions are kept as written, as a scoped dependency is.
    if (project === undefined) {
      for (const ref of refs) scoped.push({ project: key, ref });
      continue;
    }
    const found = await tx
      .select({ id: items.id, ref: items.ref })
      .from(items)
      .where(and(eq(items.projectId, project.id), inArray(items.ref, [...refs]), isNull(items.deletedAt)));
    const live = new Map(found.map((row) => [row.ref, row.id]));
    const areas = live.size === refs.size ? new Set<string>() : new Set((await tx.select({ area: items.areaKey }).from(items).where(eq(items.projectId, project.id)).groupBy(items.areaKey)).map((row) => row.area));
    for (const ref of refs) {
      if (!live.has(ref)) {
        if (areas.has(ref.slice(0, ref.indexOf("-")))) unknown.push(key === self.key ? ref : `${key}:${ref}`);
        scoped.push({ project: key, ref });
        unresolved.add(`${key}:${ref}`);
      } else if (key === self.key) local.push(live.get(ref)!);
      else scoped.push({ project: key, ref });
    }
  }

  const now = timestamp();
  await tx.delete(dependencies).where(and(eq(dependencies.itemId, item.id), eq(dependencies.kind, "mentions")));
  if (local.length > 0) await tx.insert(dependencies).values(local.map((dependsOnId) => ({ itemId: item.id, dependsOnId, kind: "mentions" as const, createdAt: now })));
  await tx.delete(scopedDependencies).where(and(eq(scopedDependencies.itemId, item.id), eq(scopedDependencies.kind, "mentions")));
  if (scoped.length > 0) {
    await tx
      .insert(scopedDependencies)
      .values(scoped.map((target) => ({ itemId: item.id, targetProject: target.project, targetRef: target.ref, kind: "mentions" as const, createdAt: now })));
  }
  // Written as `unknown` writes them, a ref in this project bare however it was spelled.
  const named = about === undefined ? undefined : new Set(mentionedRefs(about).map((m) => ((m.project ?? self.key) === self.key ? m.ref : `${m.project}:${m.ref}`)));
  const mentions = (await dependencyRefs(tx, item.id, "mentions")).filter((ref) => !unresolved.has(ref));
  return { mentions, unknown: unknown.filter((ref) => named?.has(ref) ?? true).sort() };
}

/**
 * Items have arrived on these refs (created, or renamed onto them): the mentions in this project waiting on them,
 * stored unresolved, become links. Mentions from other projects stay scoped rows, since a scoped row is how another
 * project's item is named whether or not it resolves.
 */
export async function relinkArrived(tx: Tx, projectId: string, refs: string[]): Promise<void> {
  if (refs.length === 0) return;
  const self = (await tx.select({ key: projects.key }).from(projects).where(eq(projects.id, projectId)))[0];
  if (self === undefined) return;
  const waiting = await tx
    .select({ itemId: scopedDependencies.itemId, ref: scopedDependencies.targetRef })
    .from(scopedDependencies)
    .innerJoin(items, eq(scopedDependencies.itemId, items.id))
    .where(
      and(
        eq(scopedDependencies.kind, "mentions"),
        eq(scopedDependencies.targetProject, self.key),
        inArray(scopedDependencies.targetRef, refs),
        eq(items.projectId, projectId),
        // A deleted item's text is not read any more, so it gains no links, as `links.ts` reads them.
        isNull(items.deletedAt),
      ),
    );
  if (waiting.length === 0) return;
  const arrived = new Map(
    (await tx.select({ id: items.id, ref: items.ref }).from(items).where(and(eq(items.projectId, projectId), inArray(items.ref, refs), isNull(items.deletedAt)))).map(
      (row) => [row.ref, row.id],
    ),
  );
  const now = timestamp();
  for (const row of waiting) {
    const target = arrived.get(row.ref);
    if (target === undefined) continue;
    await tx
      .delete(scopedDependencies)
      .where(and(eq(scopedDependencies.itemId, row.itemId), eq(scopedDependencies.targetProject, self.key), eq(scopedDependencies.targetRef, row.ref), eq(scopedDependencies.kind, "mentions")));
    // An item that arrived on a ref its own text named mentions itself, which `setMentions` never links: the row
    // just goes.
    if (target === row.itemId) continue;
    await tx.insert(dependencies).values({ itemId: row.itemId, dependsOnId: target, kind: "mentions", createdAt: now }).onConflictDoNothing();
  }
}

/**
 * Items have left these refs (deleted, or renamed off them while the text naming them stays as it was): the links in
 * this project that point at them by id become unresolved rows on the refs the text still says. The reverse of
 * `relinkArrived`, so a mention of a deleted item reads as what it is, a ref that names nothing live.
 */
export async function unlinkDeparted(tx: Tx, projectId: string, departed: { id: string; ref: string }[]): Promise<void> {
  if (departed.length === 0) return;
  const self = (await tx.select({ key: projects.key }).from(projects).where(eq(projects.id, projectId)))[0];
  if (self === undefined) return;
  const refOf = new Map(departed.map((item) => [item.id, item.ref]));
  const links = await tx
    .select({ itemId: dependencies.itemId, target: dependencies.dependsOnId })
    .from(dependencies)
    .where(and(eq(dependencies.kind, "mentions"), inArray(dependencies.dependsOnId, [...refOf.keys()])));
  const now = timestamp();
  for (const link of links) {
    await tx.delete(dependencies).where(and(eq(dependencies.itemId, link.itemId), eq(dependencies.dependsOnId, link.target), eq(dependencies.kind, "mentions")));
    await tx
      .insert(scopedDependencies)
      .values({ itemId: link.itemId, targetProject: self.key, targetRef: refOf.get(link.target)!, kind: "mentions", createdAt: now })
      .onConflictDoNothing();
  }
}

/**
 * Recompute the mentions of every project in a database, for a one-off catch-up after a change to what is stored
 * (`CTX-18.5`: text written before unresolved mentions were kept has none, so creating its target links nothing).
 * Every owner's projects, so only for an operator's script against the hosted database (`refresh:mentions:cloud`),
 * never a tool: a local plan gets the same from `apm:check --fix`. Returns each project's key and links made.
 */
export async function refreshAllMentions(db: Database, actor: Actor): Promise<{ key: string; linked: number }[]> {
  const all = await db.select({ id: projects.id, key: projects.key }).from(projects).orderBy(asc(projects.key));
  const done: { key: string; linked: number }[] = [];
  // Unscoped by design, as the header says: an operator's pass over the whole database, so the id is not an owner's.
  for (const project of all) done.push({ key: project.key, linked: await refreshMentions(db, project.id as OwnedProjectId, actor) });
  return done;
}

/**
 * Recompute every item's mentions in a project, for a plan written before mentions were stored, or one whose text
 * was edited by hand. What a write does item by item, all at once.
 */
export async function refreshMentions(db: Database, projectId: OwnedProjectId, actor: Actor): Promise<number> {
  return mutate(db, actor, async (tx) => {
    const rows = await tx.select({ id: items.id }).from(items).where(and(eq(items.projectId, projectId), isNull(items.deletedAt)));
    let linked = 0;
    for (const row of rows) linked += (await setMentions(tx, row.id)).mentions.length;
    return { result: linked, event: { projectId, entityType: "project", entityId: projectId, kind: "mentions-refreshed", after: { linked } } };
  });
}

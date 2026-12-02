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
 * since a plan reloads often. A hand edit to the text leaves them stale until the item's text is next written.
 *
 * `mentionedRefs` decides what counts as a mention, with the same boundaries a rename rewrites by.
 */
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { Database, Tx } from "../db/client";
import { timestamp } from "../db/ids";
import { comments, dependencies, items, projects, scopedDependencies } from "../db/schema";
import { dependencyRefs } from "./dependencies";
import { mentionedRefs } from "./rename";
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
 * Only a live item is linked: deleting one removes the edges into it, so linking to it here would make the same
 * text produce different edges depending on when it was written. A mention of the item itself is not a link.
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
    const key = mention.project ?? self.key;
    if (key === self.key && mention.ref === item.ref) continue;
    wanted.set(key, (wanted.get(key) ?? new Set()).add(mention.ref));
  }

  const local: string[] = [];
  const scoped: { project: string; ref: string }[] = [];
  const unknown: string[] = [];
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
  return { mentions: await dependencyRefs(tx, item.id, "mentions"), unknown: unknown.filter((ref) => named?.has(ref) ?? true).sort() };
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

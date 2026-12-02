/**
 * What an item links to and what links to it (`CTX-18.1`), for `get_item`.
 *
 * **A link is a dependency or a mention**, read both ways: forward, the item's dependencies and the refs its title and
 * body mention; back, its dependents, the items whose title or body mention it, and the comments that do (shown by the
 * item they sit on). Nothing is stored: links are derived on read from the text and the edges, so they can never
 * disagree with what is written, and a rename (which rewrites mentions) carries them along by itself.
 *
 * **Every project the caller owns is searched**, since a mention may name another project (`apm:CTX-18`) and an
 * item in one plan file is often the reason for one in another. A mention without a key names the item's own project.
 *
 * **Newest first, and capped**, because a well-known item (a protocol, an often-cited decision) collects links from
 * everything written about it, and the newest are what a reader is most likely after: the most recent sessions'
 * work. What is left out is counted, so the reader knows there is more and can search for it.
 *
 * Deleted items neither link nor are linked to here: a tombstone is in the plan to keep its ref unused, not as
 * something to read.
 */
import { and, eq, inArray, isNull, like, ne, or } from "drizzle-orm";
import type { Database } from "../db/client";
import { comments, dependencies, items, scopedDependencies } from "../db/schema";
import type { OwnedProject } from "./owned";
import type { Item } from "./items";
import { listProjects } from "./projects";
import { mentionedRefs } from "./rename";

/** How many links each direction shows before counting the rest. */
export const LINKS_SHOWN = 12;

/** How one item links to another; an item linked in two ways is one entry naming both. */
export type LinkKind = "depends on" | "mentions" | "comment mentions";

export interface Link {
  /** `REF` in the item's own project, `key:REF` in another. */
  ref: string;
  title: string;
  status: string;
  /**
   * What the list sorts by, newest first. Forward, the linked item's last update, so recently active targets come
   * first (when this item's own text was written is one date for every forward link, so it would order nothing). Back,
   * the linking item's last update, or the comment's creation.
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

const escapeLike = (text: string) => text.replace(/[\\%_]/g, "\\$&");

/** Does `text` mention `ref`, written from a project keyed `from`, naming the item keyed `key`? */
const mentions = (text: string, ref: string, key: string, from: string): boolean =>
  mentionedRefs(text).some((mention) => mention.ref === ref && (mention.project ?? from) === key);

export async function itemLinks(db: Database, ownerId: string, project: OwnedProject, item: Item, shown = LINKS_SHOWN): Promise<ItemLinks> {
  const owned = await listProjects(db, ownerId);
  const keyOf = new Map<string, string>(owned.map((p) => [p.id, p.key]));
  const idOfKey = new Map<string, string>(owned.map((p) => [p.key, p.id]));
  const named = (row: { projectId: string; ref: string }) => (row.projectId === project.id ? row.ref : `${keyOf.get(row.projectId)}:${row.ref}`);

  const out = new Map<string, Link>();
  const into = new Map<string, Link>();
  const add = (links: Map<string, Link>, row: Row, how: LinkKind, at = row.updatedAt) => {
    const ref = named(row);
    const link = links.get(ref);
    if (link === undefined) links.set(ref, { ref, title: row.title, status: row.status, at, how: [how] });
    else {
      if (!link.how.includes(how)) link.how.push(how);
      if (at > link.at) link.at = at;
    }
  };

  // Forward: dependencies in this project.
  for (const row of await db
    .select(ROW)
    .from(dependencies)
    .innerJoin(items, eq(dependencies.dependsOnId, items.id))
    .where(and(eq(dependencies.itemId, item.id), isNull(items.deletedAt))))
    add(out, row, "depends on");

  // Forward: dependencies named across projects, and what the title and body mention where it names an item. Gathered
  // first and fetched one query per project rather than one per ref, since a long body holds dozens of ref-shaped
  // tokens and on the hosted server each query is a network round trip.
  const scopedTargets: { projectId: string; ref: string }[] = [];
  for (const target of await db.select().from(scopedDependencies).where(eq(scopedDependencies.itemId, item.id))) {
    const projectId = idOfKey.get(target.targetProject);
    if (projectId !== undefined) scopedTargets.push({ projectId, ref: target.targetRef }); // one not loaded: the "depends on" line still names it
  }
  const mentioned: { projectId: string; ref: string }[] = [];
  for (const mention of mentionedRefs(`${item.title}\n${item.body ?? ""}`)) {
    const projectId = mention.project === null ? project.id : idOfKey.get(mention.project);
    if (projectId !== undefined && !(projectId === project.id && mention.ref === item.ref)) mentioned.push({ projectId, ref: mention.ref });
  }
  const wanted = new Map<string, Set<string>>(); // project id -> refs
  for (const { projectId, ref } of [...scopedTargets, ...mentioned]) wanted.set(projectId, (wanted.get(projectId) ?? new Set()).add(ref));
  const rowsByKey = new Map<string, Row>();
  for (const [projectId, refs] of wanted)
    for (const row of await db
      .select(ROW)
      .from(items)
      .where(and(eq(items.projectId, projectId), inArray(items.ref, [...refs]), isNull(items.deletedAt))))
      rowsByKey.set(`${row.projectId}:${row.ref}`, row);
  for (const [list, how] of [[scopedTargets, "depends on"], [mentioned, "mentions"]] as const)
    for (const { projectId, ref } of list) {
      const row = rowsByKey.get(`${projectId}:${ref}`);
      if (row !== undefined) add(out, row, how);
    }

  // Back: dependents, in this project and from others naming it.
  for (const row of await db
    .select(ROW)
    .from(dependencies)
    .innerJoin(items, eq(dependencies.itemId, items.id))
    .where(and(eq(dependencies.dependsOnId, item.id), isNull(items.deletedAt))))
    add(into, row, "depends on");
  for (const row of await db
    .select(ROW)
    .from(scopedDependencies)
    .innerJoin(items, eq(scopedDependencies.itemId, items.id))
    .where(and(eq(scopedDependencies.targetProject, project.key), eq(scopedDependencies.targetRef, item.ref), isNull(items.deletedAt))))
    if (row.projectId !== project.id) add(into, row, "depends on");

  // Back: items and comments whose text mentions it. Postgres narrows to text containing the ref (a superset: `MCP-2`
  // is in `MCP-21`), then the same parser as the forward direction decides what is a mention.
  const projectIds = owned.map((p) => p.id);
  const pattern = `%${escapeLike(item.ref)}%`;
  for (const row of await db
    .select({ ...ROW, body: items.body })
    .from(items)
    .where(and(inArray(items.projectId, projectIds), isNull(items.deletedAt), ne(items.id, item.id), or(like(items.title, pattern), like(items.body, pattern)))))
    if (mentions(`${row.title}\n${row.body ?? ""}`, item.ref, project.key, keyOf.get(row.projectId)!)) add(into, row, "mentions");
  for (const row of await db
    .select({ ...ROW, body: comments.body, createdAt: comments.createdAt })
    .from(comments)
    .innerJoin(items, eq(comments.itemId, items.id))
    .where(and(inArray(comments.projectId, projectIds), isNull(items.deletedAt), like(comments.body, pattern))))
    if (mentions(row.body, item.ref, project.key, keyOf.get(row.projectId)!) && row.id !== item.id) add(into, row, "comment mentions", row.createdAt);

  const newest = (links: Map<string, Link>) => [...links.values()].sort((a, b) => b.at.localeCompare(a.at) || a.ref.localeCompare(b.ref, undefined, { numeric: true }));
  const forward = newest(out);
  const back = newest(into);
  return { out: forward.slice(0, shown), in: back.slice(0, shown), moreOut: Math.max(0, forward.length - shown), moreIn: Math.max(0, back.length - shown) };
}

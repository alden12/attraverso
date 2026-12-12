/**
 * The plan as data: the YAML schema, and the round trip between it and the database (`exportStore`, `importStore`,
 * `parseStore`, `stringifyStore`). Everything about *where* a plan lives - paths, discovery, atomic writes, the
 * stale-write guard - stays in `store.ts`. The split is `DIST-6`'s: nothing here imports Node, so the in-process
 * library can open a plan in a browser, and `store.ts` re-exports all of it so no existing import moves.
 *
 * The two rules that make the YAML trustworthy are in `store.ts`'s header, and hold for every function here.
 */
import { asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { parse, stringify } from "yaml";
import { clearAll, type Database, type Tx } from "../db/client";
import { sortPath } from "../db/ids";
import { areas, attachments, comments, dependencies, items, layoutPositions, projectNext, projects, scopedDependencies, sourceReferences } from "../db/schema";
import { ensureUserIn, LOCAL_IDENTITY } from "../domain/users";
import { loadMeasurements, type MeasurementRecord } from "./measurementRecords";
import { NOT_ACTIONABLE } from "../domain/next";
import { YAML_FORMAT } from "./format";
import { isRef, splitScope } from "../../scripts/tickets";
import { contextAsItems } from "./contextItems";

const areaSchema = z.object({
  key: z.string(),
  name: z.string(),
  description: z.string().optional(),
  colour: z.string().optional(),
  // The file refuses only what can never be a limit (a fraction, zero, a negative), named rather than failing at insert
  // or refusing every body in the area. The policy minimum, `MIN_AREA_BODY`, stays a write-time rule in `setArea`, as
  // the comment cap does, so a committed plan keeps loading whatever that minimum later becomes. Bodies past the
  // limit are not checked either: that rule is about the bodies, so a file written before the limit still loads
  // (`CTX-18.2`).
  max_body: z.number().int().positive().optional(),
  // Likewise only what can never be a count; `MAX_SHOW_RECENT` is `setArea`'s rule, and get_project clamps to it on
  // read, so a larger one here loads and shows no more (`CTX-18.3`).
  show_recent: z.number().int().positive().optional(),
  sort_order: z.number(),
  id: z.string(),
  created_at: z.string(),
});

// Comments are written **where they belong**: a comment about a ticket nests under that ticket's `comments:`,
// and only project-level ones sit in the project's own list. Reading the file directly then shows a ticket
// and what was said about it together, rather than making the reader join a flat list back up by ref - the
// same reason context sections are a heading map rather than a table.
//
// A comment carries its `id`: comments can be edited and deleted, and are addressed by the tail of that id,
// so regenerating it on load would break every reference the moment the server restarts - which, since the
// database is rebuilt from this file on every start, is constantly.
const commentSchema = z.object({
  body: z.string(),
  audience: z.string(),
  id: z.string(),
  at: z.string(),
  actor: z.string(),
});

/** An attachment carries only the reference: the hash is the blob's identity and the bytes live under
 *  `.apm/media/`. Putting them here instead would end deterministic diffs and could not survive a rebuild. */
const attachmentSchema = z.object({
  hash: z.string(),
  mime: z.string(),
  bytes: z.number(),
  caption: z.string().optional(),
  id: z.string(),
  at: z.string(),
  actor: z.string(),
});

/**
 * One source behind a source reference (`CTX-13`). References are written where their pointer is - under the item
 * whose body holds it, keyed by the pointer's key - so reading the file shows a claim's sources beside the item,
 * as comments are. The row's `id` rides along like a comment's, so a round trip keeps it and an edit can address it.
 * `text` is the exact text this source vouched for; `retired` is set when its pointer was removed.
 */
const referenceSchema = z.object({
  source: z.string(),
  detail: z.string(),
  text: z.string(),
  id: z.string(),
  at: z.string(),
  actor: z.string(),
  retired: z.string().optional(),
});
/** Pointer key -> its sources, oldest first. */
// The key grammar the parser reads (`scripts/references.ts`): a key it cannot see would sit there with no pointer.
const referencesSchema = z.record(z.string().regex(/^[a-z0-9]+$/, "a reference key is lowercase letters and digits"), z.array(referenceSchema));

/** One project's layout: node id -> "x,y", whole numbers on the layout's grid. */
const layoutSchema = z.record(z.string(), z.string().regex(/^-?\d+,-?\d+$/, "a layout position is \"x,y\" in whole numbers"));

const itemSchema = z.object({
  ref: z.string(),
  area: z.string(),
  title: z.string(),
  status: z.string(),
  sort_path: z.string(),
  /**
   * Accepted for old plan files, never written (`PROJ-8`). It was an integer read by nothing, and the
   * ordered `next` list is what actually answers the question it was there for - a global priority over
   * 159 items cannot be maintained, and it conflates *important* with *next*. Kept parseable rather than
   * deleted, for the same reason `sessions:` and `notes:` are: a plan file is committed history, and an
   * older checkout has to keep loading. The first export retires the key by itself.
   */
  priority: z.number().optional(),
  parent: z.string().optional(),
  deps: z.array(z.string()).optional(),
  /** The refs the item's title, body or comments name (`CTX-18.1`), written by the tools when that text is and loaded as
   *  written, never recomputed, so a hand edit to the text can leave them stale. Scoped refs as in `deps`. */
  mentions: z.array(z.string()).optional(),
  /** Planned dates, `YYYY-MM-DD` (`CAL-1`). Not validated here: the importer restores rows rather than
   *  judging them, so a hand-edited date loads and `edit_item` is where it gets corrected. */
  start: z.string().optional(),
  due: z.string().optional(),
  body: z.string().optional(),
  id: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
  closed_at: z.string().optional(),
  deleted_at: z.string().optional(),
  comments: z.array(commentSchema).optional(),
  /** Accepted for old plan files, never written: see `readComments` (CTX-2). */
  notes: z.array(commentSchema).optional(),
  attachments: z.array(attachmentSchema).optional(),
  references: referencesSchema.optional(),
});

// Sessions were removed with the concept (CTX-10). The key stays *parseable* rather than being deleted,
// because a plan file is committed history: checking out a branch from before the removal, or pulling one,
// must still load. Zod strips unknown keys silently, so this is belt and braces - but the belt is what stops
// someone later switching the schema to `.strict()` and turning every old checkout into a parse error.
// Deliberately not typed field-by-field: nothing reads it, and describing a shape we no longer honour would
// invite someone to start honouring it again.
const retiredSessionSchema = z.array(z.unknown());


const projectSchema = z.object({
  key: z.string(),
  name: z.string(),
  type: z.string(),
  status: z.string(),
  direction: z.string().optional(),
  // The agreed work order (`PROJ-8`), as item refs. A join table underneath (`project_next`, with real
  // foreign keys), one readable line here - exactly as `dependencies` exports as `deps:`. Storage shape and
  // serialisation shape are independent, which is what lets integrity and a one-line diff both hold.
  next: z.array(z.string()).optional(),
  id: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
  archived_at: z.string().optional(),
  // The ref of the item holding the project's protocol (`CTX-19.2`), which `get_project` puts first.
  protocol: z.string().optional(),
  // Context sections, from before they became context items (`CTX-19.2`): a heading -> prose map, and their
  // source references keyed by heading. Never written, and since 1.0 read only by `npx attraverso upgrade`
  // (`DIST-17`, the loader refuses them through `formatProblem`), where `contextAsItems` turns them into items.
  context: z.record(z.string(), z.string()).optional(),
  context_references: z.record(z.string(), referencesSchema).optional(),
  areas: z.array(areaSchema),
  items: z.array(itemSchema),
  // Accepted and ignored, never written: see `retiredSessionSchema` (CTX-10).
  sessions: retiredSessionSchema.optional(),
  // Comments (CTX-2). Must be exported or they are lost: the database is rebuilt from this file on every
  // start, so anything not written here does not survive a restart.
  comments: z.array(commentSchema).optional(),
  /** Accepted for old plan files, never written: see `readComments` (CTX-2). */
  notes: z.array(commentSchema).optional(),
  attachments: z.array(attachmentSchema).optional(),
  /**
   * The graph layout's memory (`VIEW-23.1`): node id -> "x,y", relative to the node's container.
   *
   * **Part of the plan as data, not of the plan file.** It travels with a project wherever the plan does - the
   * database, the cloud import, the library - but a plan *file* never carries it: `splitLayout` moves it to
   * `.attraverso/layout.yaml` on every write (`VIEW-23.2`), because positions churn on every drag and a new
   * item, and that churn would bury the edits a reviewer reads the plan file for. Still read here, so a plan
   * written in the few days the layout lived inline loads, and the next save moves it out.
   */
  layout: layoutSchema.optional(),
});

/**
 * Comments under either key, because they were `notes:` until 2026-09-01 (`CTX-2`).
 *
 * **Only `comments:` is written, and since 1.0 `notes:` is read only by `npx attraverso upgrade`** (`DIST-17`): the
 * loader refuses a file still holding it (`formatProblem`) and names that command, which reads it here and writes it
 * back as `comments:`. Through 0.x both were accepted on every load, retired by the first export.
 *
 * Both present would mean a hand-merged file or a half-finished edit. Concatenating is the safe reading:
 * ids are preserved on import, so a row appearing under both keys would collide on the primary key and fail
 * loudly rather than silently keeping one copy.
 */
const readComments = (owner: { comments?: Comment[]; notes?: Comment[] }): Comment[] => [...(owner.comments ?? []), ...(owner.notes ?? [])];

type Comment = z.infer<typeof commentSchema>;

/**
 * A plan file's own settings (`IMP-21`): about the folder the file sits in, not any one project in it, so a top-level
 * key beside `projects`, never a project field. The start of `attraverso.yaml` as the config file, with the data
 * moving to `.attraverso/` (Alden, 2026-12-04), as the layout and the references already have.
 *
 * **Not data, so never in the database.** The store file keeps what it read and writes it back on every save
 * (`planText` in `store.ts`, which every writer and `apm:check` go through), so nothing the tools do can change or
 * lose it; it is edited by hand. A key here that this version does not know is one a newer attraverso wrote, and is
 * dropped on load like any unknown key until `IMP-22`'s guard (on its own branch, PR #203) lands and refuses to save
 * over it; merging the two must keep `settings` in what that guard compares against.
 */
export const settingsSchema = z.object({
  /**
   * How plans below this one are found (`findStoresDown`). Applies to the folders below this file, whoever started
   * the walk: a repo's own settings hold when it is reached from an org folder above it.
   */
  nested: z
    .object({
      /** Folders below this file to leave unsearched, relative to it (`universes`, `apps/legacy`). */
      ignore: z.array(z.string().min(1)).optional(),
      /**
       * How many folders below this file the search goes. Resets the budget from here (Alden, 2026-12-04): a root's
       * `depth: 1` and a child's `depth: 1` reach two below the root. A plan without one extends nothing and gets
       * what remains from above; the plan where the search starts defaults to `DEFAULT_DEPTH`.
       */
      depth: z.number().int().min(0).optional(),
    })
    .optional(),
});
export type Settings = z.infer<typeof settingsSchema>;

/**
 * The plan file's format (`DIST-17`): which shape of file this code reads and writes. A number of its own rather than
 * the package version, which moves every release and would put a one-line diff in every plan on every upgrade; this
 * moves only when the shape does. Every save writes it, and it stands for the plan's `.attraverso/` side files too.
 * A file without one is refused (`formatProblem`), even one in today's shape: only 0.x and hand-written files lack it,
 * and `npx attraverso upgrade` adds the line to a file that needs nothing else.
 */
export const PLAN_FORMAT = 1;

// `format` then `settings` first, so they read as the file's header, and so a key order the serialiser keeps puts
// them there.
const storeSchema = z.object({
  format: z.number().int().min(1).optional(),
  settings: settingsSchema.optional(),
  projects: z.array(projectSchema),
});

export type Store = z.infer<typeof storeSchema>;

/**
 * Items whose `sort_path` doesn't agree with their ref's numbers (`MCP-31`). The importer takes both as written, so
 * a hand rename that changed the ref and missed the path loads fine and then breaks the next allocation, which reads
 * the highest path in an area: #156's text rename did exactly that, and `create_item` handed out a number already
 * taken. `apm:check` reports these rather than the importer refusing them, so such a file still opens to be fixed.
 */
export const misnumberedItems = (store: Store): string[] =>
  store.projects.flatMap((project) =>
    project.items
      .filter((item) => item.sort_path !== sortPath(item.ref))
      .map((item) => `${project.key}: ${item.ref} has sort_path ${item.sort_path}, but its ref's is ${sortPath(item.ref)}`),
  );

/**
 * The store as a *plan*, with soft-deleted items and every reference to them removed (VIEW-15).
 *
 * The export keeps deleted rows because it is the durable copy: `deleted_at` has to round-trip or a restart
 * would resurrect a deleted ticket, and `IMP-8` fails the build on a column the YAML does not carry. A feed
 * for rendering wants the opposite, and conflating the two is why `/api/store` was shipping deleted tickets
 * with their full bodies - the viewer maps whatever it is given, so they drew on the graph as live work.
 *
 * "A deleted ticket still resolves by ref" is a lookup guarantee, which `get_ticket` provides against the
 * database. It was never a reason to put them in the graph feed.
 *
 * References to a dropped item are stripped rather than trusted to be absent. `deleteItem` does remove
 * dependency edges in both directions and refuses a parent with live children, so today there is nothing to
 * strip - but this file can also be hand-edited or merged, and a projection whose correctness depends on an
 * invariant enforced somewhere else is one refactor from drawing an edge to a node that is not there.
 */
export function asPlan(store: Store): Store {
  return {
    projects: (store.projects ?? []).map((raw) => {
      // An older file's sections as the context items they are now (`CTX-19.2`), for a feed built straight from
      // the YAML (the dev server's) as for one built from the database, which converted them on load.
      const project = contextAsItems(raw);
      const live = (project.items ?? []).filter((item) => item.deleted_at === undefined);
      const present = new Set(live.map((item) => item.ref));
      // The agreed order carries only *actionable* items - the same `NOT_ACTIONABLE` rule `getNext` applies on
      // the read side (`PROJ-8`), imported rather than restated so the viewer and the pack cannot disagree
      // about what is next. Filtered for display and never cleaned up on write, so reopening an item restores
      // its place. It belongs here rather than in the viewer, because this is already the projection that
      // strips references to dropped items.
      const actionable = new Set(live.filter((item) => !NOT_ACTIONABLE.includes(item.status)).map((item) => item.ref));
      // **What the graph draws, and nothing the pane draws** (`VIEW-29`). Bodies, comments and attachments are
      // the detail pane's, one item at a time, through `/api/item` (`itemFeed`): they were 89% of an 806 kB feed,
      // and the comments were never rendered at all. Project-level comments go too, since nothing shows them.
      const { comments: _projectComments, notes: _projectNotes, ...rest } = project;
      return {
        ...rest,
        next: project.next?.filter((ref) => actionable.has(ref)),
        // An item's source references (`CTX-13`) are the pane's too: they explain its body, which travels with them.
        items: live.map(({ body: _body, comments: _comments, notes: _notes, attachments: _attachments, references: _references, ...item }) => ({
          ...item,
          // A scoped ref (`PROJ-11`) names an item in another project, so `present` never holds it: keeping it
          // is the point, since an unresolved edge is what the viewer draws as a placeholder.
          deps: item.deps?.filter((ref) => splitScope(ref) !== null || present.has(ref)),
          mentions: item.mentions?.filter((ref) => splitScope(ref) !== null || present.has(ref)),
          parent: item.parent !== undefined && present.has(item.parent) ? item.parent : undefined,
        })),
      };
    }),
  };
}

/** Drop a null/empty optional so it is omitted from the YAML entirely (undefined is skipped by stringify). */
const opt = <T>(value: T | null | undefined): T | undefined => (value === null || value === undefined ? undefined : value);

export async function exportStore(db: Database, ownerId: string): Promise<Store> {
  const projectRows = await db
    .select()
    .from(projects)
    .where(eq(projects.ownerId, ownerId))
    .orderBy(asc(projects.key));
  const out: Store = { projects: [] };

  for (const p of projectRows) {
    const areaRows = await db.select().from(areas).where(eq(areas.projectId, p.id)).orderBy(asc(areas.key));
    const itemRows = await db
      .select()
      .from(items)
      .where(eq(items.projectId, p.id))
      .orderBy(asc(items.areaKey), asc(items.sortPath));

    const idToRef = new Map(itemRows.map((i) => [i.id, i.ref]));
    const depRows = await db
      .select({ itemId: dependencies.itemId, dependsOnId: dependencies.dependsOnId, kind: dependencies.kind })
      .from(dependencies)
      .innerJoin(items, eq(dependencies.itemId, items.id))
      .where(eq(items.projectId, p.id));
    const scopedDepRows = await db
      .select({ itemId: scopedDependencies.itemId, project: scopedDependencies.targetProject, ref: scopedDependencies.targetRef, kind: scopedDependencies.kind })
      .from(scopedDependencies)
      .innerJoin(items, eq(scopedDependencies.itemId, items.id))
      .where(eq(items.projectId, p.id));

    // Each kind of edge is a key of its own (`deps:`, `mentions:`), since a dependency is set by hand and a mention
    // follows the text: one list holding both would be edited as if they were the same thing.
    const edgesByRef = { depends: new Map<string, string[]>(), mentions: new Map<string, string[]>() };
    const addEdge = (kind: keyof typeof edgesByRef, ref: string, target: string) => {
      const byRef = edgesByRef[kind];
      (byRef.get(ref) ?? byRef.set(ref, []).get(ref)!).push(target);
    };
    for (const d of depRows) {
      const ref = idToRef.get(d.itemId);
      const dependsOn = idToRef.get(d.dependsOnId);
      if (ref === undefined || dependsOn === undefined) continue;
      addEdge(d.kind, ref, dependsOn);
    }
    // Written into the same list as the kind's local refs rather than a key of their own: a scoped ref is an edge
    // that happens to name a project, and a second key would make every reader handle two shapes of one idea.
    for (const d of scopedDepRows) {
      const ref = idToRef.get(d.itemId);
      if (ref === undefined) continue;
      // An unresolved mention in this project (`CTX-18.5`) is written bare, as its text wrote it.
      addEdge(d.kind, ref, d.project === p.key ? d.ref : `${d.project}:${d.ref}`);
    }

    // Position order, not sorted: here the order *is* the data, unlike `deps`, which is sorted for a stable
    // diff because a dependency set has no meaningful order of its own.
    const nextRows = await db
      .select({ ref: items.ref })
      .from(projectNext)
      .innerJoin(items, eq(projectNext.itemId, items.id))
      .where(eq(projectNext.projectId, p.id))
      .orderBy(asc(projectNext.position));

    // Ordered by (created_at, body) so the round trip is byte-identical regardless of insertion order, then
    // split: item-attached comments go out under their item, the rest under the project.
    const commentRows = await db.select().from(comments).where(eq(comments.projectId, p.id)).orderBy(asc(comments.createdAt), asc(comments.body));
    const commentsByItem = new Map<string, typeof commentRows>();
    const projectComments: typeof commentRows = [];
    for (const n of commentRows) {
      if (n.itemId === null) projectComments.push(n);
      else (commentsByItem.get(n.itemId) ?? commentsByItem.set(n.itemId, []).get(n.itemId)!).push(n);
    }
    // Same treatment as comments: a stable order so the round trip is byte-identical, then split by whether the
    // attachment hangs off an item.
    const attachmentRows = await db
      .select()
      .from(attachments)
      .where(eq(attachments.projectId, p.id))
      .orderBy(asc(attachments.createdAt), asc(attachments.hash));
    const attachmentsByItem = new Map<string, typeof attachmentRows>();
    const projectAttachments: typeof attachmentRows = [];
    for (const a of attachmentRows) {
      if (a.itemId === null) projectAttachments.push(a);
      else (attachmentsByItem.get(a.itemId) ?? attachmentsByItem.set(a.itemId, []).get(a.itemId)!).push(a);
    }
    const fmtAttachments = (rows: typeof attachmentRows) =>
      rows.length > 0
        ? rows.map((a) => ({ hash: a.hash, mime: a.mime, bytes: a.bytes, caption: opt(a.caption), id: a.id, at: a.createdAt, actor: a.actor }))
        : undefined;

    const layoutRows = await db.select().from(layoutPositions).where(eq(layoutPositions.projectId, p.id)).orderBy(asc(layoutPositions.node));

    // Source references (`CTX-13`), grouped by item and then by pointer key, keys sorted and each key's sources
    // oldest first, so the file is deterministic and a new source is a few lines appended under its key.
    const referenceRows = await db
      .select()
      .from(sourceReferences)
      .where(eq(sourceReferences.projectId, p.id))
      .orderBy(asc(sourceReferences.key), asc(sourceReferences.recordedAt), asc(sourceReferences.id));
    const referencesByItem = new Map<string, Record<string, z.infer<typeof referenceSchema>[]>>();
    for (const r of referenceRows) {
      const byKey = referencesByItem.get(r.itemId) ?? referencesByItem.set(r.itemId, {}).get(r.itemId)!;
      (byKey[r.key] ??= []).push({ source: r.source, detail: r.detail, text: r.quotedText, id: r.id, at: r.recordedAt, actor: r.actor, retired: opt(r.retiredAt) });
    }

    const fmtComments = (rows: typeof commentRows) =>
      rows.length > 0 ? rows.map((n) => ({ body: n.body, audience: n.audience, id: n.id, at: n.createdAt, actor: n.actor })) : undefined;

    out.projects.push({
      key: p.key,
      name: p.name,
      type: p.type,
      status: p.status,
      direction: opt(p.direction),
      next: nextRows.length > 0 ? nextRows.map((row) => row.ref) : undefined,
      id: p.id,
      created_at: p.createdAt,
      updated_at: p.updatedAt,
      archived_at: opt(p.archivedAt),
      protocol: p.protocolItemId !== null ? idToRef.get(p.protocolItemId) : undefined,
      comments: fmtComments(projectComments),
      attachments: fmtAttachments(projectAttachments),
      areas: areaRows.map((a) => ({
        key: a.key,
        name: a.name,
        description: opt(a.description),
        colour: opt(a.colour),
        max_body: opt(a.maxBody),
        show_recent: opt(a.showRecent),
        sort_order: a.sortOrder,
        id: a.id,
        created_at: a.createdAt,
      })),
      items: itemRows.map((i) => {
        const deps = edgesByRef.depends.get(i.ref);
        const mentions = edgesByRef.mentions.get(i.ref);
        return {
          ref: i.ref,
          area: i.areaKey,
          title: i.title,
          status: i.status,
          sort_path: i.sortPath,
          parent: i.parentId ? opt(idToRef.get(i.parentId)) : undefined,
          deps: deps && deps.length > 0 ? [...deps].sort() : undefined,
          mentions: mentions && mentions.length > 0 ? [...mentions].sort() : undefined,
          // Above the body, beside the other one-line fields, so a dated item reads its dates before its prose.
          start: opt(i.startOn),
          due: opt(i.dueOn),
          body: opt(i.body),
          id: i.id,
          created_at: i.createdAt,
          updated_at: i.updatedAt,
          closed_at: opt(i.closedAt),
          deleted_at: opt(i.deletedAt),
          comments: fmtComments(commentsByItem.get(i.id) ?? []),
          attachments: fmtAttachments(attachmentsByItem.get(i.id) ?? []),
          references: referencesByItem.get(i.id),
        };
      }),
      layout: layoutRows.length > 0 ? Object.fromEntries(layoutRows.map((row) => [row.node, `${row.x},${row.y}`])) : undefined,
    });
  }
  return out;
}

/** Rebuild a fresh database from a store. Not through the domain layer: this is a restore of exact rows
 *  (ids, timestamps, no new events), so identity and history survive. Expects an empty database. */
export async function importStore(db: Database, store: Store): Promise<void> {
  await db.transaction((tx) => insertStore(tx, store));
}

/**
 * A re-import of something the caller already has, refused so it can be confirmed and retried (`OPS-19.3`).
 *
 * Its own type because the route has to tell it from every other refusal: a malformed file is a dead end, but
 * this one has an answer the person can give, and the viewer turns it into "overwrite <key>?" rather than an
 * error message they can only read. `keys` is what that question names.
 */
export class ImportConflict extends Error {
  constructor(readonly keys: string[]) {
    super(
      keys.length === 1
        ? `you already have a project called "${keys[0] as string}"`
        : `you already have projects called ${keys.map((key) => `"${key}"`).join(", ")}`,
    );
    this.name = "ImportConflict";
  }
}

/**
 * Add a plan file to an existing database, owned by the caller (`VIEW-24`).
 *
 * Distinct from `importStore`, which rebuilds an empty database from the one file that owns it. This adds to a
 * populated one, so it has to answer questions that path never faces.
 *
 * **A key the caller already uses is refused**, rather than renamed. Keys are unique per owner, so a rename
 * would work - and would leave someone with two projects called nearly the same thing and no idea which is
 * which. Refusing is the answer they can act on.
 *
 * **A project id already present is refused the same way.** The YAML carries the id of every row, and
 * preserving them is what makes a round trip exact - but it also means uploading the same file twice
 * collides. Re-keying on import would silently end the property that the file and the database agree, so the
 * collision is surfaced instead.
 *
 * **`replace` is how the caller answers that**, after confirming (`OPS-19.3`). It deletes their copy and
 * inserts this one, which is a whole-project overwrite and not a merge: the file wins entirely. Two things
 * that overwrite is *right* about are worth stating, because they are what make it safe to offer at all -
 * ids are preserved by the file, so the rebuilt rows are the same rows rather than lookalikes; and a scoped
 * dependency in *another* project points at `(key, ref)` as text rather than a foreign key (`PROJ-11`), so
 * replacing one half of a split plan never dangles an edge in the other.
 *
 * **What overwrite destroys and cannot restore is the event log.** `IMP-7`'s `.apm/events.jsonl` is unbuilt,
 * so events live only in the database and no bundle carries them. Measurements *are* carried, so passing
 * them here is not optional politeness: a replace with an empty list is how a year of readings disappears
 * behind a routine-looking confirm.
 *
 * **The move is one-way.** Once a project is here the database is its source of truth; there is no
 * write-through in this mode, so the file that was uploaded is a stale copy from the first edit onwards.
 * Nothing enforces that - it is a fact about the mode, and the surface offering the upload should say it.
 */
export async function adoptStore(
  db: Database,
  ownerId: string,
  store: Store,
  options: { replace?: boolean; measurements?: MeasurementRecord[] } = {},
): Promise<{ keys: string[]; replaced: string[]; measurements: { loaded: number; skipped: number } }> {
  const { replace = false, measurements = [] } = options;
  return db.transaction(async (tx) => {
    // Ids are checked against every project in the database, not just the caller's, because they are globally
    // unique - a collision with a stranger's row is still a collision, and would surface as a constraint
    // violation with nothing readable in it. Keys are checked only against the caller's, because they are
    // unique per owner: another person having a project called `apm` is not a reason to refuse yours, and
    // saying so would disclose that they have one.
    const existing = await tx.select({ id: projects.id, key: projects.key, ownerId: projects.ownerId }).from(projects);
    const byId = new Map(existing.map((row) => [row.id, row]));
    const mine = new Map(existing.filter((row) => row.ownerId === ownerId).map((row) => [row.key, row]));

    const clashes = new Map<string, string>(); // project id to delete -> the key it is known by here
    for (const project of store.projects) {
      const sameId = byId.get(project.id);
      // A stranger holding this id is not something `replace` may act on: it is their data, and deleting it
      // is exactly the thing owner scoping exists to prevent. Refused in both modes, and phrased as the
      // collision it is rather than disclosing whose it is.
      if (sameId !== undefined && sameId.ownerId !== ownerId) {
        throw new Error(`"${project.key}" cannot be imported - its id is already in use here`);
      }
      if (sameId !== undefined) clashes.set(sameId.id, sameId.key);
      const sameKey = mine.get(project.key);
      if (sameKey !== undefined) clashes.set(sameKey.id, sameKey.key);
    }

    if (clashes.size > 0) {
      if (!replace) throw new ImportConflict([...new Set(clashes.values())].sort());
      // One statement, and the cascades do the rest: every table hanging off a project carries
      // `onDelete: "cascade"`, so items, comments, context, measurements and events go with it. Inside the
      // same transaction as the insert, so a file that fails to validate leaves the old copy untouched.
      await tx.delete(projects).where(inArray(projects.id, [...clashes.keys()]));
    }

    await insertStore(tx, store, ownerId);
    // After the plan, always: a measurement names its subject by item ref, so the items have to be there for
    // it to resolve (and a row that does not resolve is skipped rather than fatal - see `loadMeasurements`).
    const loaded = await loadMeasurements(tx, measurements);
    return { keys: store.projects.map((project) => project.key), replaced: [...new Set(clashes.values())].sort(), measurements: loaded };
  });
}

/**
 * Replace everything in the database with `store`: the reload path, for a file that changed under a running
 * server (IMP-10).
 *
 * Clear and insert in **one transaction**, so a store that fails to insert - a dangling ref in a hand edit, a
 * merge left half-resolved - leaves the loaded plan exactly as it was. A server still serving the last good
 * plan is a server someone can fix the file from; one holding an empty database is not.
 */
export async function replaceStore(db: Database, store: Store): Promise<void> {
  await db.transaction(async (tx) => {
    // Identity survives: `users` is not plan data, and the caller is holding an `ownerId` from before this.
    await clearAll(tx, { keepIdentity: true });
    await insertStore(tx, store);
  });
}

async function insertStore(tx: Tx, store: Store, owner?: string): Promise<void> {
  // A plan loads whatever state its source references are in (`CTX-13`): a hand edit that removed a pointer must
  // still load, and `apm:check` is what reports it. The commit-time check in migration 0016 reads this setting and
  // stands aside for this transaction only; every write after the load is checked as usual.
  await tx.execute(sql`select set_config('attraverso.loading_plan', 'on', true)`);
  // Everything in a plan file belongs to one account, and never one named in the file: identity belongs to a
  // deployment, not to a plan, or a clone would import whoever committed it. File mode resolves the single
  // local account; `adoptStore` passes the caller's, which is the only difference between loading a store and
  // importing someone's (`VIEW-24`).
  const ownerId = owner ?? (await ensureUserIn(tx, LOCAL_IDENTITY)).id;
  for (const plan of store.projects) {
    // Sections in an older plan file become context items here, so every way a plan comes in converts alike.
    const p = contextAsItems(plan);
    await tx.insert(projects).values({
      id: p.id,
      ownerId,
      key: p.key,
      name: p.name,
      type: p.type,
      direction: p.direction ?? null,
      status: p.status,
      createdAt: p.created_at,
      updatedAt: p.updated_at,
      archivedAt: p.archived_at ?? null,
    });

    if (p.areas.length > 0) {
      await tx.insert(areas).values(
        p.areas.map((a) => ({
          id: a.id,
          projectId: p.id,
          key: a.key,
          name: a.name,
          description: a.description ?? null,
          colour: a.colour ?? null,
          maxBody: a.max_body ?? null,
          showRecent: a.show_recent ?? null,
          sortOrder: a.sort_order,
          createdAt: a.created_at,
        })),
      );
    }

    const refToId = new Map(p.items.map((i) => [i.ref, i.id]));
    // The protocol's item, by ref (`CTX-19.2`). A ref the file does not have is left unset rather than refused,
    // as a dependency on a missing ref is: the file still loads, and `get_project` simply has no protocol.
    const protocolItemId = p.protocol !== undefined ? refToId.get(p.protocol) : undefined;
    if (protocolItemId !== undefined) await tx.update(projects).set({ protocolItemId }).where(eq(projects.id, p.id));
    // Inserted in `sort_path` order, so a parent (MCP-3, `000003`) always precedes its child (MCP-3.1,
    // `000003.000001`) - the parent's path is a prefix of the child's - and the self-referencing FK is
    // satisfied without deferral.
    //
    // **Sorted here rather than trusted from the file** (`IMP-19`). A file the exporter wrote is already in
    // this order, but a hand edit need not be - one real plan's hand-added tickets went in newest-first - and a
    // child listed above its parent made the whole file unloadable. That turned a cosmetic drift into an
    // outage, and it also meant `apm:check --fix`, which rewrites through this path, could not repair the
    // one kind of file it most needs to. Order in the file is layout; `apm:check` enforces it, this tolerates it.
    const inInsertOrder = [...p.items].sort((a, b) => (a.sort_path < b.sort_path ? -1 : a.sort_path > b.sort_path ? 1 : 0));
    for (const i of inInsertOrder) {
      await tx.insert(items).values({
        id: i.id,
        projectId: p.id,
        ref: i.ref,
        areaKey: i.area,
        sortPath: i.sort_path,
        parentId: i.parent ? (refToId.get(i.parent) ?? null) : null,
        title: i.title,
        body: i.body ?? null,
        status: i.status,
        createdAt: i.created_at,
        updatedAt: i.updated_at,
        closedAt: i.closed_at ?? null,
        deletedAt: i.deleted_at ?? null,
        startOn: i.start ?? null,
        dueOn: i.due ?? null,
      });
    }

    // Split by whether the ref names another project (`PROJ-11`). A scope naming *this* project is
    // normalised back to a local ref, matching `setDependencies`, so a file written by hand the long way
    // loads as the same graph as one written by the tools.
    const liveRefToId = new Map(p.items.filter((i) => !i.deleted_at).flatMap((i) => (refToId.has(i.ref) ? [[i.ref, refToId.get(i.ref)!] as const] : [])));
    // A ref listed twice (a merge, a hand edit) loads as one edge, since a second would break the primary key.
    for (const [kind, listed] of [
      ["depends", (i: (typeof p.items)[number]) => i.deps],
      ["mentions", (i: (typeof p.items)[number]) => i.mentions],
    ] as const) {
      const scopedInFile = new Map<string, Map<string, { project: string; ref: string }>>();
      const localInFile = new Map<string, { itemId: string; dependsOnId: string; kind: typeof kind; createdAt: string }>();
      for (const i of p.items) {
        const itemId = refToId.get(i.ref);
        if (itemId === undefined) continue;
        for (const target of listed(i) ?? []) {
          const split = splitScope(target);
          if (split !== null && split.project !== p.key) {
            const scoped = scopedInFile.get(itemId) ?? scopedInFile.set(itemId, new Map()).get(itemId)!;
            scoped.set(target, split);
            continue;
          }
          const dependsOnId = kind === "mentions" ? liveRefToId.get(split?.ref ?? target) : refToId.get(split?.ref ?? target);
          // A mention naming no live item here is kept, unresolved, as `setMentions` keeps it (`CTX-18.5`), so a
          // later item on that ref can link it; a dependency's is dropped, as it always was.
          if (dependsOnId === undefined && kind === "mentions") {
            const ownRef = split?.ref ?? target;
            // A token no item could hold is dropped as `setMentions` drops it, so a hand-written file loads the same.
            if (!isRef(ownRef)) continue;
            const scoped = scopedInFile.get(itemId) ?? scopedInFile.set(itemId, new Map()).get(itemId)!;
            scoped.set(`${p.key}:${ownRef}`, { project: p.key, ref: ownRef });
            continue;
          }
          if (dependsOnId === undefined) continue;
          // Edge rows carry a created_at not stored in YAML; use the dependent item's, so load stays Date-free
          // and deterministic (it is not exported, so it never affects the round trip anyway).
          localInFile.set(`${itemId} ${dependsOnId}`, { itemId, dependsOnId, kind, createdAt: i.created_at });
        }
      }
      if (localInFile.size > 0) await tx.insert(dependencies).values([...localInFile.values()]);

      const scopedValues = [...scopedInFile].flatMap(([itemId, targets]) =>
        [...targets.values()].map((target) => ({ itemId, targetProject: target.project, targetRef: target.ref, kind, createdAt: p.created_at })),
      );
      if (scopedValues.length > 0) await tx.insert(scopedDependencies).values(scopedValues);
    }

    // The agreed order, positions renumbered from the array so the file's order is the stored order. A ref
    // naming no item is skipped rather than refused, matching how `deps` handles the same hand-edit: the FK
    // would reject the row, and the plan file is a text file people merge.
    const nextValues = (p.next ?? []).flatMap((ref) => {
      const itemId = refToId.get(ref);
      return itemId === undefined ? [] : [itemId];
    });
    if (nextValues.length > 0) {
      await tx.insert(projectNext).values(nextValues.map((itemId, position) => ({ projectId: p.id, itemId, position })));
    }

    // The layout's memory, verbatim: nothing about a position refers to a row, so there is nothing to resolve.
    const layoutValues = Object.entries(p.layout ?? {}).map(([node, at]) => {
      const [x, y] = at.split(",").map(Number) as [number, number];
      return { projectId: p.id, node, x, y };
    });
    if (layoutValues.length > 0) await tx.insert(layoutPositions).values(layoutValues);

    // Source references (`CTX-13`), restored as rows. One naming an item this file does not have is skipped rather
    // than refused, as `next` and `deps` treat the same hand edit: the plan file is a text file people merge. A
    // section's references arrive here already on its item (`contextAsItems`).
    const referenceValues = p.items
      .flatMap((i) => Object.entries(i.references ?? {}).map(([key, rows]) => ({ key, rows, itemId: refToId.get(i.ref) ?? null })))
      .flatMap(({ key, rows, itemId }) =>
        itemId === null
          ? []
          : rows.map((r) => ({
              id: r.id,
              projectId: p.id,
              key,
              itemId,
              source: r.source,
              detail: r.detail,
              quotedText: r.text,
              actor: r.actor,
              recordedAt: r.at,
              retiredAt: r.retired ?? null,
            })),
      );
    if (referenceValues.length > 0) await tx.insert(sourceReferences).values(referenceValues);

    // Comments come from two places: the project's own list, and nested under each item. The attachment is
    // positional in the YAML rather than a ref field, so there is nothing to resolve and nothing that can
    // dangle - an item's comments cascade with it.
    const commentValues = [
      ...readComments(p).map((c) => ({ comment: c, itemId: null as string | null })),
      ...p.items.flatMap((i) => readComments(i).map((c) => ({ comment: c, itemId: refToId.get(i.ref) ?? null }))),
    ];
    if (commentValues.length > 0) {
      // No `MAX_BODY` check here, deliberately (CTX-2): the cap governs what is written from now on, and
      // enforcing it on import would make the 64 long comments written before the rename unloadable.
      await tx.insert(comments).values(
        commentValues.map(({ comment, itemId }) => ({
          id: comment.id,
          projectId: p.id,
          itemId,
          body: comment.body,
          audience: comment.audience,
          actor: comment.actor,
          createdAt: comment.at,
        })),
      );
    }

    const attachmentValues = [
      ...(p.attachments ?? []).map((a) => ({ attachment: a, itemId: null as string | null })),
      ...p.items.flatMap((i) => (i.attachments ?? []).map((a) => ({ attachment: a, itemId: refToId.get(i.ref) ?? null }))),
    ];
    if (attachmentValues.length > 0) {
      await tx.insert(attachments).values(
        attachmentValues.map(({ attachment: a, itemId }) => ({
          id: a.id,
          projectId: p.id,
          itemId,
          hash: a.hash,
          mime: a.mime,
          bytes: a.bytes,
          caption: a.caption ?? null,
          actor: a.actor,
          createdAt: a.at,
        })),
      );
    }
  }
}

/** The plan as text, in the one layout every writer shares (`IMP-19`, see `format.ts`), stamped with the format this
 *  code writes whatever the store says: a store is always written in this code's shape. */
export const stringifyStore = ({ format: _format, ...store }: Store): string =>
  stringify({ format: PLAN_FORMAT, ...store }, YAML_FORMAT);

/**
 * The layout file (`VIEW-23.2`): every project's layout, keyed by project key, in `.attraverso/layout.yaml`
 * beside the plan file.
 *
 * Keyed by key rather than id because the file is read by people too, and a key is what they know a project by;
 * two plan files can share one data folder (legacy `*.apm.yaml` side by side share `.apm/`), and project keys
 * are already unique across the files a process loads (`assertDistinctProjects`), so one file holds them all
 * without collision.
 */
const layoutFileSchema = z.record(z.string(), layoutSchema);
export type LayoutFile = z.infer<typeof layoutFileSchema>;

/** A plan, with its layouts taken out to be written to their own file. The plan keeps every other key as it was. */
export function splitLayout(store: Store): { plan: Store; layouts: LayoutFile } {
  const layouts: LayoutFile = {};
  const projects = store.projects.map(({ layout, ...rest }) => {
    if (layout !== undefined) layouts[rest.key] = layout;
    return rest;
  });
  return { plan: { projects }, layouts };
}

/**
 * Put a layout file's positions back into the plan they belong to. **The file wins** over a layout still inline in
 * the plan (one written before `VIEW-23.2`), since the file is where every save since has gone. A project the
 * file does not mention keeps what it had: a layout is memory, not something a missing entry should erase.
 */
export const mergeLayout = (store: Store, layouts: LayoutFile): Store => ({
  projects: store.projects.map((project) => (layouts[project.key] === undefined ? project : { ...project, layout: layouts[project.key] })),
});

export const stringifyLayout = (layouts: LayoutFile): string => stringify(layouts, YAML_FORMAT);

/** A layout file's contents. An empty file is no layouts, the way an empty plan file is no projects. */
export function parseLayout(text: string): LayoutFile {
  return layoutFileSchema.parse(parse(text) ?? {});
}

/**
 * A plan's source references (`CTX-13`), kept in their own file beside it (`references.yaml`): per project key, its
 * items' references by ref and its context sections' by heading, each a pointer key to its sources. Keyed the way
 * the plan names things, by key, ref and heading, so the file reads beside the plan it explains.
 */
const referencesFileSchema = z.record(
  z.string(),
  z.object({ items: z.record(z.string(), referencesSchema).optional(), context: z.record(z.string(), referencesSchema).optional() }),
);
export type ReferencesFile = z.infer<typeof referencesFileSchema>;

/** A plan, with its source references taken out to be written to their own file. Everything else stays as it was. */
export function splitReferences(store: Store): { plan: Store; references: ReferencesFile } {
  const references: ReferencesFile = {};
  const projects = store.projects.map(({ context_references, ...project }) => {
    const items: Record<string, z.infer<typeof referencesSchema>> = {};
    const stripped = project.items.map(({ references: refs, ...item }) => {
      if (refs !== undefined) items[item.ref] = refs;
      return item;
    });
    const entry = { ...(Object.keys(items).length > 0 ? { items } : {}), ...(context_references !== undefined ? { context: context_references } : {}) };
    if (Object.keys(entry).length > 0) references[project.key] = entry;
    return { ...project, items: stripped };
  });
  return { plan: { projects }, references };
}

/**
 * Put a references file's sources back into the plan they belong to. **The file wins** for a project it names, over
 * references still inline in the plan (a plan saved before they had a file of their own), since every save since
 * has gone to the file; a project it does not name keeps what it had, so an inline plan loads, and its next save
 * moves them out. An entry naming an item or a heading the plan does not have is left out here and reported by
 * `apm:check` (`orphanedReferences`), rather than refusing the load.
 */
export const mergeReferences = (store: Store, references: ReferencesFile): Store => ({
  projects: store.projects.map((project) => {
    const entry = references[project.key];
    if (entry === undefined) return project;
    const items = project.items.map(({ references: _inline, ...item }) => {
      const refs = entry.items?.[item.ref];
      return refs === undefined ? item : { ...item, references: refs };
    });
    const context = Object.fromEntries(Object.entries(entry.context ?? {}).filter(([heading]) => heading in (project.context ?? {})));
    return { ...project, items, context_references: Object.keys(context).length > 0 ? context : undefined };
  }),
});

/** Entries in a references file that name a project, item or section the plans do not have: sources with nowhere
 *  to go, which a save would drop. `apm:check` reports them, since loading never refuses over a reference. */
export function orphanedReferences(stores: Store[], references: ReferencesFile): string[] {
  const projects = new Map(stores.flatMap((store) => store.projects).map((project) => [project.key, project]));
  return Object.entries(references).flatMap(([key, entry]) => {
    const project = projects.get(key);
    if (project === undefined) return [`references for project ${key}, which no plan file holds`];
    const refs = new Set(project.items.map((item) => item.ref));
    return [
      ...Object.keys(entry.items ?? {})
        .filter((ref) => !refs.has(ref))
        .map((ref) => `${key}: references under ${ref}, which has no item`),
      ...Object.keys(entry.context ?? {})
        .filter((heading) => !(heading in (project.context ?? {})))
        .map((heading) => `${key}: references under context "${heading}", which has no section`),
    ];
  });
}

export const stringifyReferences = (references: ReferencesFile): string => stringify(references, YAML_FORMAT);

/** A references file's contents. An empty file is no references. */
export function parseReferences(text: string): ReferencesFile {
  return referencesFileSchema.parse(parse(text) ?? {});
}

/**
 * The 0.x shapes a plan file can still hold (`DIST-17`), by where they sit. 1.0 reads none of them: `npx attraverso
 * upgrade` converts a file once, and the loader refuses one that still has any, naming the command, rather than
 * carrying a reader for every old shape forever. **Inline `layout` and item `references` are not on the list**,
 * though 0.x files had them before their side files: the library's single document (`openPlan`, `toYaml`) still
 * carries both inline, since it has no folder, so the loader keeps reading them, and the upgrade's save moves a plan
 * file's out to `.attraverso/` as any save does.
 */
const OLD_PROJECT_KEYS = ["notes", "sessions", "context", "context_references"];
const OLD_ITEM_KEYS = ["notes", "priority"];

/** Why this code won't load a raw plan file, or null when it will: a newer format, a 0.x shape still in it, or no
 *  format number at all. */
export function formatProblem(raw: unknown): { newer: boolean; problem: string } | null {
  if (raw === null || typeof raw !== "object") return null;
  const { format, projects } = raw as { format?: unknown; projects?: unknown };
  if (typeof format === "number" && format > PLAN_FORMAT)
    return {
      newer: true,
      problem: `it was written by a newer attraverso (plan format ${format}; this one reads format ${PLAN_FORMAT}), so update attraverso to open it`,
    };
  const found = new Set<string>();
  const objects = (list: unknown): object[] => (Array.isArray(list) ? list.filter((entry) => entry !== null && typeof entry === "object") : []);
  for (const project of objects(projects)) {
    for (const key of OLD_PROJECT_KEYS) if (key in project) found.add(`\`${key}\``);
    for (const item of objects((project as { items?: unknown }).items)) for (const key of OLD_ITEM_KEYS) if (key in item) found.add(`an item's \`${key}\``);
  }
  if (found.size > 0)
    return {
      newer: false,
      problem: `it was written by attraverso 0.x and still holds ${[...found].join(", ")}; run \`npx attraverso upgrade\` in its folder once to convert it`,
    };
  // No number at all is refused too, even on a file in today's shape (Alden, 2026-12-12): a 1.0 save always writes
  // one, so only a 0.x save or a hand-written file lacks it, and the refusal names the command that adds it.
  if (format === undefined)
    return {
      newer: false,
      problem: `it has no \`format\` line, so it was written by attraverso 0.x or by hand; run \`npx attraverso upgrade\` in its folder once to add it`,
    };
  return null;
}

/** A plan file this code won't load (`formatProblem`), named by `source` when the caller knows where it came from. */
export class PlanFormatError extends Error {
  /** The problem without the source, for a caller that names the file itself (a skipped plan's startup line). */
  readonly problem: string;
  constructor(problem: string, source = "this plan") {
    super(`${source}: ${problem}`);
    this.problem = problem;
    this.name = "PlanFormatError";
  }
}

/**
 * Parse a plan file's text. `upgrading` is `npx attraverso upgrade`'s alone: it reads a 0.x file's shapes as the
 * loader did through 0.x, so it can write the file back in the current one. Everything else refuses them.
 */
export function parseStore(text: string, options: { source?: string; upgrading?: boolean } = {}): Store {
  return parseStoreReporting(text, options).store;
}

/**
 * The keys zod dropped on the way from `raw` to `parsed`, as paths (`projects.0.areas.3.show_recent`), first few only.
 *
 * **Why it matters** (`IMP-22`): the schemas strip unknown keys on purpose, so an older plan always loads. But a key
 * this code doesn't know is usually one a *newer* attraverso wrote, and a process that then writes the file exports
 * without it, deleting data. Recording what was dropped is what lets `save` refuse instead. Generic over the shape,
 * because the schemas have no transforms: every key either survives with its name or was stripped, and a record's
 * keys always survive.
 */
export function droppedKeys(raw: unknown, parsed: unknown, path = "", out: string[] = [], limit = 5): string[] {
  if (out.length >= limit || raw === null || parsed === null || typeof raw !== "object" || typeof parsed !== "object") return out;
  if (Array.isArray(raw)) {
    if (Array.isArray(parsed)) raw.forEach((value, index) => droppedKeys(value, parsed[index], `${path}${index}.`, out, limit));
    return out;
  }
  const kept = parsed as Record<string, unknown>;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (out.length >= limit) break;
    if (!(key in kept)) out.push(`${path}${key}`);
    else droppedKeys(value, kept[key], `${path}${key}.`, out, limit);
  }
  return out;
}

/** `parseStore`, saying which keys it dropped: what a process that will write the file back needs to know. */
export function parseStoreReporting(text: string, options: { source?: string; upgrading?: boolean } = {}): { store: Store; dropped: string[] } {
  const raw: unknown = parse(text);
  // Upgrading reads a 0.x file, never a newer one: that is for a newer attraverso, not an older one's conversion.
  const found = formatProblem(raw);
  if (found !== null && (found.newer || options.upgrading !== true)) throw new PlanFormatError(found.problem, options.source);
  const store = storeSchema.parse(raw);
  return { store, dropped: droppedKeys(raw, store) };
}

/** `parseReferences`, saying which keys it dropped, for the same reason. */
export function parseReferencesReporting(text: string): { side: ReferencesFile; dropped: string[] } {
  const raw: unknown = parse(text) ?? {};
  const side = referencesFileSchema.parse(raw);
  return { side, dropped: droppedKeys(raw, side) };
}

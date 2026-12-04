/**
 * Renaming refs (`MCP-31`): moving items to another area, renumbering them, nesting one under another or lifting one
 * out, which are all the same operation, since nesting and area are both derived from the ref.
 *
 * **Most of what an item is never sees its ref.** Every row that points at an item (dependencies, the next list,
 * comments, source references, measurements, attachments, events) points at its uuid, which is stable through a
 * rename by design. The YAML writes refs, but it is regenerated from the database, so all of those carry over on the
 * next save. What does hold the ref as text, and so moves here:
 *
 * - the item's own `ref`, `area_key`, `parent_id` and `sort_path`, for it and every descendant. `sort_path` is the
 *   one a hand rename forgets, and then the next `create_item` allocates a number already taken;
 * - **scoped dependencies** in other loaded projects (`apm-cloud:OPS-1` depending on `apm:DIST-1`), whose target
 *   is text by design because the project they name may not be loaded;
 * - **the layout**, keyed by node id, which for an item is its ref;
 * - optionally, **mentions in prose**: refs written in this project's titles, bodies (context items' included) and comments,
 *   bare or keyed (`apm:MCP-3`), and keyed ones in the same places in the owner's other projects. Found through the
 *   mention edges (`CTX-18.1`), not by searching the text, so text edited by hand whose `mentions:` list is stale is
 *   missed until `apm:check --fix` corrects the list. **Project-level comments are not rewritten**: they are legacy
 *   history (a comment has needed an item since `CTX-15`) and carry no mention edges, so an old ref in one is answered
 *   by its tombstone, one hop away.
 *
 * **A batch, applied at once.** Reorganising a board is many renames, and a swap (`A` to `B` while `B` goes to `A`)
 * cannot be done one at a time without a spare ref. So the whole list is checked as one and written in one
 * transaction, through temporary refs so the unique index never sees two items on one ref mid-way.
 *
 * **An old ref is never reused.** `allocate` counts deleted rows so that `MCP-3` stays spent and every mention of it
 * keeps meaning what it said. A rename would free it, so it leaves a **tombstone** behind: a deleted row on the old
 * ref titled `Renamed to <new ref>`. That spends the number, travels in the plan file like any deleted item, and is
 * what an alias (an old ref resolving to its new one) will be read from. A tombstone is the one deleted row a rename
 * may take over, when following its chain ends at the item being renamed, so a rename can be undone.
 */
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { Database, Tx } from "../db/client";
import { sortPath, timestamp, uuidv7 } from "../db/ids";
import { comments, dependencies, items, layoutPositions, projects, scopedDependencies, sourceReferences } from "../db/schema";
import { mutate, type Actor, type EventInput } from "./events";
import { ALLOCATION_LOCK, type Item } from "./items";
import type { OwnedProjectId } from "./owned";
import { listProjects } from "./projects";
import { relinkArrived, setMentions, unlinkDeparted } from "./mentions";
import { areaOf, isNestedUnder, isRef, parentRef } from "../../scripts/tickets";

export interface Rename {
  from: string;
  to: string;
}

export interface RenameInput {
  projectId: OwnedProjectId;
  renames: Rename[];
  /**
   * Rewrite the renamed refs where prose mentions them: bare or keyed in this project, keyed (`apm:MCP-3`) in the owner's
   * other projects, whose plan files then change too. On by default: links within and across plans stay whole.
   */
  rewriteMentions?: boolean;
}

/**
 * Where a mention was rewritten: an item, a context item among them (by its new ref), or a comment (by id, with its item's
 * ref). A ref in another of the owner's projects is written with its key (`cloud:OPS-1`).
 */
export type Mention = { item: string; times: number } | { comment: string; on: string; times: number };

export interface Renamed {
  /** Every item that moved, the named ones and their descendants, oldest ref order. */
  moved: Rename[];
  /** Old refs left behind as tombstones, so they are never reused. */
  tombstones: string[];
  mentions: Mention[];
  /** Scoped dependencies in other projects that named a moved ref, now naming its new one. */
  scopedEdges: number;
  /** Moved items whose place on the map was dropped, because they now sit in a different container. */
  unplaced: string[];
}

const TOMBSTONE = /^Renamed to (\S+)$/;

/** How far a chain of tombstones is followed. A rename never makes a cycle, but a hand edit can, and must not hang one. */
const MAX_RENAME_CHAIN = 50;

/** The ref a tombstone points on to, or null when the row is not one. */
export const renamedTo = (item: Pick<Item, "title" | "deletedAt">): string | null =>
  item.deletedAt === null ? null : (TOMBSTONE.exec(item.title)?.[1] ?? null);

/** What a rename needs of each item in the project: where it sits, whether it is spent, and a tombstone's title. */
const PLACE = { id: items.id, ref: items.ref, title: items.title, parentId: items.parentId, deletedAt: items.deletedAt } as const;
type Placed = Pick<Item, keyof typeof PLACE>;

/** The container a ref sits in on the map: its parent, or its area at the top level (the layout's node ids). */
const containerOf = (ref: string): string => parentRef(ref) ?? `area:${areaOf(ref)}`;

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * What may sit either side of a ref for it to be a whole mention, shared by `rewriteRefs` and `mentionedRefs` so what
 * a rename rewrites and what counts as a link (`CTX-18.1`) are one definition rather than two copies.
 */
const REF_BEFORE = "(?<![\\w\\-.:])";
const REF_AFTER = "(?![\\w]|\\.\\d)";

/**
 * Replace whole-ref mentions in `text` by `map`. A mention is the ref with no word character, `-` or `.` before it
 * (so `MCP-3` is not found inside `XMCP-3` or `apm:MCP-3`, which names a project and is left alone), and no word
 * character or `.digit` after it (so `MCP-3` is not found in `MCP-31` or `MCP-3.1`, which have their own entries).
 * Longest first, so the alternation prefers `MCP-3.1` over `MCP-3`.
 */
export function rewriteRefs(text: string, map: ReadonlyMap<string, string>): { text: string; times: number } {
  return rewriteWith(text, map, null);
}

/**
 * Replace keyed mentions (`apm:MCP-3`, naming project `key`) by `map`, keeping the key: the form `rewriteRefs` leaves
 * alone on purpose, since a bare ref there would name the text's own project. Same boundaries, applied before the key.
 */
export function rewriteKeyedRefs(text: string, key: string, map: ReadonlyMap<string, string>): { text: string; times: number } {
  return rewriteWith(text, map, key);
}

/**
 * The one body behind both rewrites, so the alternation, its longest-first order and the lookup are written once and
 * a change to any of them cannot reach one form and miss the other. `key` null is the bare form; a key goes between
 * `REF_BEFORE` and the ref, so the boundary still applies to the whole `key:REF` token, and is put back on the way out.
 */
function rewriteWith(text: string, map: ReadonlyMap<string, string>, key: string | null): { text: string; times: number } {
  if (map.size === 0) return { text, times: 0 };
  const refs = [...map.keys()].sort((a, b) => b.length - a.length).map(escape);
  const prefix = key === null ? "" : `${key}:`;
  const pattern = new RegExp(`${REF_BEFORE}${escape(prefix)}(${refs.join("|")})${REF_AFTER}`, "g");
  let times = 0;
  const out = text.replace(pattern, (_whole, ref: string) => {
    times += 1;
    return `${prefix}${map.get(ref) ?? ref}`;
  });
  return { text: out, times };
}

/** A ref mentioned in some prose: `project` is the key when it was written `apm:MCP-3`, which names another project. */
export interface MentionedRef {
  project: string | null;
  ref: string;
}

/** A ref-shaped token, with an optional `key:` before it naming a project. */
const MENTION = new RegExp(`${REF_BEFORE}(?:([a-z][a-z0-9-]*):)?([A-Za-z][A-Za-z0-9]*-\\d+(?:\\.\\d+)*)${REF_AFTER}`, "g");

/**
 * Every ref-shaped mention in `text`, by the boundaries `rewriteRefs` uses, so what counts as a link (`CTX-18.1`) and
 * what a rename rewrites cannot differ. Ref-shaped is all it can know: `ISO-8601` looks like a ref, so a caller keeps
 * only the mentions that name an item. A key prefix (`apm:`, `pr-reviewer:`) is read as naming that project.
 */
export function mentionedRefs(text: string): MentionedRef[] {
  const found = new Map<string, MentionedRef>();
  for (const match of text.matchAll(MENTION)) {
    const mention = { project: match[1] ?? null, ref: match[2]! };
    found.set(`${mention.project ?? ""}:${mention.ref}`, mention);
  }
  return [...found.values()];
}

export async function renameItems(db: Database, input: RenameInput, actor: Actor): Promise<Renamed> {
  const renames = input.renames.map(({ from, to }) => ({ from: from.trim(), to: to.trim() }));
  if (renames.length === 0) throw new Error("nothing to rename: give at least one { from, to }");
  for (const { from, to } of renames) {
    if (!isRef(to)) throw new Error(`"${to}" is not a valid ref: expected an area prefix and dotted numbers, like AREA-3 or AREA-3.1`);
    if (from === to) throw new Error(`${from} is renamed to itself`);
    if (isNestedUnder(from, to)) throw new Error(`${from} can't move under itself (to ${to})`);
  }
  const twice = (list: string[]) => list.find((ref, index) => list.indexOf(ref) !== index);
  const fromTwice = twice(renames.map((r) => r.from));
  if (fromTwice) throw new Error(`${fromTwice} is renamed twice`);
  const toTwice = twice(renames.map((r) => r.to));
  if (toTwice) throw new Error(`two items are renamed to ${toTwice}`);
  for (const a of renames) {
    const outer = renames.find((b) => b !== a && isNestedUnder(b.from, a.from));
    if (outer) throw new Error(`${a.from} moves with ${outer.from} already; rename it in a second call once ${outer.from} has moved`);
  }

  // This project's key and owner, and the projects a retargeted scoped edge can belong to, for logging it there.
  // Read before the transaction, since
  // the embedded engine has one connection and a read on `db` inside it would wait on the transaction itself; and
  // through `listProjects`, the resolver that mints their ids, rather than a cast on a row's.
  const [self] = await db.select({ key: projects.key, ownerId: projects.ownerId }).from(projects).where(eq(projects.id, input.projectId));
  if (self === undefined) throw new Error("no such project");
  const owned = await listProjects(db, self.ownerId);
  const ownProjects = new Map(owned.map((p) => [p.id as string, p.id] as const));
  const keyOf = new Map(owned.map((p) => [p.id as string, p.key]));

  return mutate(db, actor, async (tx) => {
    // The same lock `allocate` takes: a rename frees and takes refs, so it must not interleave with a create.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${ALLOCATION_LOCK}, hashtext(${input.projectId}))`);
    // Every row's place in the tree, and nothing else: a rename never reads a body here, and the bodies are most of a
    // project's size (about 600 kB of `apm`'s 283 items), which on the hosted server would cross the network per call.
    const all = await tx.select(PLACE).from(items).where(eq(items.projectId, input.projectId));
    const byRef = new Map(all.map((item) => [item.ref, item]));

    // Every row that moves, deleted descendants included, so the subtree's refs stay consistent with its parent's.
    const map = new Map<string, string>();
    for (const { from, to } of renames) {
      const root = byRef.get(from);
      if (root === undefined || root.deletedAt !== null) throw new Error(`no item "${from}" in this project`);
      for (const item of all) {
        if (item.ref === from || isNestedUnder(from, item.ref)) map.set(item.ref, `${to}${item.ref.slice(from.length)}`);
      }
    }
    // The named targets were checked for duplicates above, but a descendant's new ref is only known here, and it can
    // land on another rename's target (`MCP-2` to `TOOL-1` carries `MCP-2.1` onto a `TOOL-1.1` named for `DATA-1`).
    // Two rows on one new ref would leave one of them stranded on its temporary ref below.
    const claimedBy = new Map<string, string>();
    for (const [from, to] of map) {
      const other = claimedBy.get(to);
      if (other !== undefined) throw new Error(`${other} and ${from} would both become ${to}`);
      claimedBy.set(to, from);
    }
    const moving = new Set(map.keys());
    /** A ref as it will be once this call is done. */
    const after = (ref: string) => map.get(ref) ?? ref;
    const id = (ref: string) => byRef.get(ref)!.id;

    // A tombstone in a target's place may be taken over when its chain of renames ends at the item moving into it.
    const endOf = (ref: string): string => {
      let at = ref;
      for (let hops = 0; hops < MAX_RENAME_CHAIN; hops += 1) {
        const row = byRef.get(at);
        const next = row === undefined ? null : renamedTo(row);
        if (next === null) return at;
        at = next;
      }
      return at;
    };
    const reclaimed: Placed[] = [];
    for (const [from, to] of map) {
      const held = byRef.get(to);
      if (held === undefined || moving.has(to)) continue;
      if (renamedTo(held) !== null && endOf(to) === from) {
        reclaimed.push(held);
        continue;
      }
      throw new Error(`${to} is already taken by: ${held.title}${held.deletedAt === null ? "" : " (deleted; a ref is never reused)"}`);
    }
    const newRefs = new Set(map.values());
    for (const to of newRefs) {
      const parent = parentRef(to);
      if (parent === null || newRefs.has(parent)) continue;
      // Three causes, told apart, because "isn't in this project" sends a reader looking for an item that is there.
      if (moving.has(parent)) throw new Error(`${to} needs a parent ${parent}, which moves to ${map.get(parent)} in this call; target its new ref instead`);
      const row = byRef.get(parent);
      // Only point on to where a chain of renames ends when that is a live item, followed through this call too, so
      // the suggestion is one a retry accepts. A chain ending at a deleted row or cut short reads as not there.
      if (row !== undefined && renamedTo(row) !== null) {
        const end = endOf(parent);
        const endRow = byRef.get(end);
        if (endRow !== undefined && endRow.deletedAt === null) throw new Error(`${to} needs a parent ${parent}, which was renamed to ${after(end)}; target that instead`);
      }
      if (row === undefined || row.deletedAt !== null) throw new Error(`${to} needs a parent ${parent}, which isn't in this project`);
    }

    // `dependencies.ts` refuses an edge between an item and its own ancestor or descendant, since nesting already
    // says it and the viewer never draws one. A rename changes nesting without touching edges, so it could make that
    // state too: check every live edge with a moving end against both ends' refs as they will be.
    const rowById = new Map(all.map((row) => [row.id, row]));
    const movingIds = [...moving].map(id);
    const edges = await tx
      .select()
      .from(dependencies)
      .where(and(eq(dependencies.kind, "depends"), or(inArray(dependencies.itemId, movingIds), inArray(dependencies.dependsOnId, movingIds))));
    for (const edge of edges) {
      const item = rowById.get(edge.itemId);
      const target = rowById.get(edge.dependsOnId);
      if (item === undefined || target === undefined || item.deletedAt !== null || target.deletedAt !== null) continue;
      const [a, b] = [after(item.ref), after(target.ref)];
      if (isNestedUnder(a, b) || isNestedUnder(b, a)) {
        throw new Error(`${a} and ${b} would be related by nesting, so a dependency between them would never be drawn: remove ${item.ref}'s dependency on ${target.ref} first`);
      }
    }

    // Through temporary refs first, so a swap never puts two items on one ref; then each to its new place, parents
    // before children (shorter refs first) so a child's parent row is already where it resolves.
    const now = timestamp();
    for (const from of moving) await tx.update(items).set({ ref: `~${id(from)}` }).where(eq(items.id, id(from)));
    // A reclaimed tombstone goes for good (it was only ever a marker). Anything still nested under it that isn't
    // moving is detached first, so the parent key's cascade can't take it, and re-attached below to whatever then
    // holds its parent's ref.
    const reclaimedIds = reclaimed.map((row) => row.id);
    const orphans = all.filter((row) => row.parentId !== null && reclaimedIds.includes(row.parentId) && !moving.has(row.ref) && !reclaimedIds.includes(row.id));
    if (orphans.length > 0) await tx.update(items).set({ parentId: null }).where(inArray(items.id, orphans.map((row) => row.id)));
    if (reclaimedIds.length > 0) await tx.delete(items).where(inArray(items.id, reclaimedIds));
    const idOfNew = new Map([...map].map(([from, to]) => [to, id(from)]));
    const ordered = [...map].sort(([, a], [, b]) => a.split(".").length - b.split(".").length || a.localeCompare(b, undefined, { numeric: true }));
    for (const [, to] of ordered) {
      const parent = parentRef(to);
      const parentId = parent === null ? null : (idOfNew.get(parent) ?? byRef.get(parent)!.id);
      await tx.update(items).set({ ref: to, areaKey: areaOf(to), sortPath: sortPath(to), parentId, updatedAt: now }).where(eq(items.id, idOfNew.get(to)!));
    }

    for (const orphan of orphans) {
      const parent = parentRef(orphan.ref)!;
      await tx.update(items).set({ parentId: idOfNew.get(parent) ?? byRef.get(parent)!.id }).where(eq(items.id, orphan.id));
    }

    // Tombstones on the old refs nothing moved into, parents first, under whatever now holds their parent's ref.
    const tombstones = [...moving].filter((from) => !newRefs.has(from)).sort((a, b) => a.split(".").length - b.split(".").length || a.localeCompare(b, undefined, { numeric: true }));
    const tombIds = new Map<string, string>();
    for (const from of tombstones) {
      const parent = parentRef(from);
      const parentId = parent === null ? null : (tombIds.get(parent) ?? idOfNew.get(parent) ?? byRef.get(parent)?.id ?? null);
      const tombId = uuidv7();
      tombIds.set(from, tombId);
      await tx.insert(items).values({ id: tombId, projectId: input.projectId, ref: from, areaKey: areaOf(from), sortPath: sortPath(from), parentId, title: `Renamed to ${map.get(from)}`, status: "done", createdAt: now, updatedAt: now, closedAt: now, deletedAt: now });
    }

    // Other loaded projects of the same owner that name a moved ref through a scope.
    const ownedItems = tx.select({ id: items.id }).from(items).innerJoin(projects, eq(items.projectId, projects.id)).where(eq(projects.ownerId, self.ownerId));
    // Each retarget is logged in the project that owns the edge, so that project's history says why its dependency
    // changed.
    const edgeEvents: Omit<EventInput, "actor">[] = [];
    // All at once, not one rename at a time: updating edge by edge, a swap's second update would move the first's
    // edges straight back (`A` to `B`, then every `B`, those included, to `A`). Read every edge naming a moved ref,
    // delete them, and insert each with its new ref, so the primary key never sees two rows on one key mid-swap, which
    // a single `UPDATE ... CASE` would when an item names both sides.
    //
    // A dependency always follows the item. A mention follows only when its text is rewritten to match; left alone
    // (`rewriteMentions: false`), it stays on the old ref its text still names, a tombstone now, and reads as
    // unresolved, which is what `apm:check` recomputes from that text (`CTX-18.5`).
    const scopedOwned = and(
      eq(scopedDependencies.targetProject, self.key),
      inArray(scopedDependencies.targetRef, [...map.keys()]),
      inArray(scopedDependencies.itemId, ownedItems),
      input.rewriteMentions === false ? eq(scopedDependencies.kind, "depends") : undefined,
    );
    const named = await tx.select().from(scopedDependencies).where(scopedOwned);
    if (named.length > 0) {
      await tx.delete(scopedDependencies).where(scopedOwned);
      // An item may already hold an unresolved mention of the new ref, waiting for something to arrive on it
      // (`CTX-18.5`): that row says what the moved one would, so the move adds nothing.
      await tx
        .insert(scopedDependencies)
        .values(named.map((row) => ({ ...row, targetRef: map.get(row.targetRef)! })))
        .onConflictDoNothing();
    }
    // A mention's edge moves with it here, and its text is rewritten with the other mentions; only a dependency's
    // retarget is logged, as its own change.
    const retargeted = named.filter((row) => row.kind === "depends");
    const owners = retargeted.length === 0 ? [] : await tx.select({ id: items.id, projectId: items.projectId }).from(items).where(inArray(items.id, retargeted.map((row) => row.itemId)));
    const projectOf = new Map(owners.map((owner) => [owner.id, owner.projectId]));
    for (const row of retargeted) {
      edgeEvents.push({ projectId: ownProjects.get(projectOf.get(row.itemId)!)!, entityType: "item", entityId: row.itemId, kind: "dependency-retargeted", before: { dependsOn: `${self.key}:${row.targetRef}` }, after: { dependsOn: `${self.key}:${map.get(row.targetRef)}` } });
    }
    const scopedEdges = edgeEvents.length;

    // The map keeps a moved item's place while it stays in the same container (a renumber); one that changed
    // container has a position relative to the old one, which means nothing in the new, so it goes and the viewer
    // places it. Descendants keep theirs, since their container moved with them.
    const positions = await tx.select().from(layoutPositions).where(eq(layoutPositions.projectId, input.projectId));
    const unplaced: string[] = [];
    for (const row of positions) {
      const to = map.get(row.node);
      if (to === undefined) continue;
      await tx.delete(layoutPositions).where(and(eq(layoutPositions.projectId, input.projectId), eq(layoutPositions.node, row.node)));
      const root = renames.some((r) => r.from === row.node);
      if (root && containerOf(row.node) !== containerOf(to)) unplaced.push(to);
      else await tx.insert(layoutPositions).values({ projectId: input.projectId, node: to, x: row.x, y: row.y });
    }

    // Mentions in prose, each rewrite logged in the project whose text changed, with its before and after so it can be
    // undone. In this project both forms are mentions of the moved items: a bare ref, and a keyed one (`apm:MCP-3`),
    // since a plan can name its own items with its key too. In the owner's other projects only the keyed form is,
    // which is the prose counterpart of the scoped dependencies retargeted above: without it a link written across
    // plans (`CTX-18.1`) would point at the tombstone. Another owner's text is never read, since keys are unique per
    // owner and their `apm:` names their own project.
    const mentions: Mention[] = [];
    const proseEvents: Omit<EventInput, "actor">[] = [];
    if (input.rewriteMentions !== false) {
      const bothForms = (text: string) => {
        const bare = rewriteRefs(text, map);
        const keyed = rewriteKeyedRefs(bare.text, self.key, map);
        return { text: keyed.text, times: bare.times + keyed.times };
      };
      const keyedOnly = (text: string) => rewriteKeyedRefs(text, self.key, map);
      // A ref as the reply names it: bare in this project, with its key in another.
      const named = (projectId: string, ref: string) => (projectId === input.projectId ? ref : `${keyOf.get(projectId)}:${ref}`);

      // The text to rewrite is found through the mention edges (`CTX-18.1`), never by searching it: the items whose
      // title, body or comments name a moved item, plus the moved items themselves, since an item naming itself has no
      // edge. In this project an edge points at the item's id, which a rename keeps; from another project it names the
      // ref, already retargeted above, so both the old and the new ref are asked for (the rewrite decides what is
      // really a mention). Only the owner's items, since another person's `apm:` names their own project.
      const fromHere = await tx
        .select({ id: dependencies.itemId })
        .from(dependencies)
        .where(and(eq(dependencies.kind, "mentions"), inArray(dependencies.dependsOnId, movingIds)));
      const fromElsewhere = await tx
        .select({ id: scopedDependencies.itemId })
        .from(scopedDependencies)
        .where(
          and(
            eq(scopedDependencies.kind, "mentions"),
            eq(scopedDependencies.targetProject, self.key),
            inArray(scopedDependencies.targetRef, [...map.keys(), ...map.values()]),
            inArray(scopedDependencies.itemId, ownedItems),
          ),
        );
      const candidates = [...new Set([...movingIds, ...fromHere.map((row) => row.id), ...fromElsewhere.map((row) => row.id)])];
      const liveItems = await tx
        .select()
        .from(items)
        .where(and(inArray(items.id, candidates), isNull(items.deletedAt)));
      const rewriteFor = (projectId: string) => (projectId === input.projectId ? bothForms : keyedOnly);
      for (const item of liveItems) {
        const rewrite = rewriteFor(item.projectId);
        const title = rewrite(item.title);
        const body = rewrite(item.body ?? "");
        if (title.times + body.times === 0) continue;
        const text = { title: title.text, body: item.body === null ? null : body.text };
        await tx.update(items).set(text).where(eq(items.id, item.id));
        await rewriteQuotes(tx, { itemId: item.id }, rewrite);
        // Read after the move above, so a moved item is already on its new ref.
        mentions.push({ item: named(item.projectId, item.ref), times: title.times + body.times });
        proseEvents.push({ projectId: ownProjects.get(item.projectId)!, entityType: "item", entityId: item.id, kind: "mentions-renamed", before: { title: item.title, body: item.body }, after: text });
      }
      // A comment's mentions are its item's edges, so the comments to read are the same items'.
      const on = new Map(liveItems.map((item) => [item.id, named(item.projectId, item.ref)]));
      const remarks = liveItems.length === 0 ? [] : await tx.select().from(comments).where(inArray(comments.itemId, [...on.keys()]));
      for (const { itemId, ...comment } of remarks) {
        // Every comment here was fetched through its item, so it has one.
        const item = on.get(itemId ?? "");
        if (item === undefined) continue;
        const body = rewriteFor(comment.projectId)(comment.body);
        if (body.times === 0) continue;
        await tx.update(comments).set({ body: body.text }).where(eq(comments.id, comment.id));
        mentions.push({ comment: comment.id, on: item, times: body.times });
        proseEvents.push({ projectId: ownProjects.get(comment.projectId)!, entityType: "comment", entityId: comment.id, kind: "mentions-renamed", before: { body: comment.body }, after: { body: body.text } });
      }
    }

    // The mention edges end as writing every text now would leave them (`CTX-18.5`), which is what `apm:check`
    // recomputes. Text left naming the old refs no longer names a live item (each is a tombstone now), so its links
    // become unresolved rows on those refs; and the new refs may be ones a text named before anything held them.
    if (input.rewriteMentions === false) await unlinkDeparted(tx, input.projectId, [...map.keys()].map((from) => ({ id: id(from), ref: from })));
    await relinkArrived(tx, input.projectId, [...map.values()]);
    // A moved item's own text may name its old ref (now a tombstone, so unresolved) or its new one (itself, so no
    // edge), which neither pass above sees, since both read other items' edges. Recomputing the moved items from their
    // text applies `setMentions`' rules by construction, and a rename moves a handful of items. Only the live ones: a
    // deleted descendant moves with its parent, but its text is no longer read, so its edges stay as deletion left them.
    for (const from of map.keys()) if (byRef.get(from)!.deletedAt === null) await setMentions(tx, id(from));

    const moved = [...map].map(([from, to]) => ({ from, to })).sort((a, b) => a.from.localeCompare(b.from, undefined, { numeric: true }));
    const correlationId = uuidv7();
    return {
      result: { moved, tombstones: [...tombstones].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })), mentions, scopedEdges, unplaced },
      event: [
        ...moved.map(({ from, to }) => ({ projectId: input.projectId, entityType: "item", entityId: idOfNew.get(to)!, kind: "renamed", correlationId, before: { ref: from }, after: { ref: to } })),
        ...proseEvents.map((event) => ({ ...event, correlationId })),
        ...edgeEvents.map((event) => ({ ...event, correlationId })),
      ],
    };
  });
}

/**
 * The quoted text a live source vouched for, with the same refs rewritten: a rename changes how a claim names
 * something, not what it claims, so leaving the old wording would report every sourced claim mentioning a moved
 * item as "text changed since". The rename is recorded in the event log, which is where that history belongs.
 */
async function rewriteQuotes(tx: Tx, owner: { itemId: string }, rewrite: (text: string) => { text: string; times: number }): Promise<void> {
  const ownedBy = eq(sourceReferences.itemId, owner.itemId);
  const rows = await tx.select().from(sourceReferences).where(and(ownedBy, isNull(sourceReferences.retiredAt)));
  for (const row of rows) {
    const quoted = rewrite(row.quotedText);
    if (quoted.times > 0) await tx.update(sourceReferences).set({ quotedText: quoted.text }).where(eq(sourceReferences.id, row.id));
  }
}

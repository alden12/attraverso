/**
 * `resumeProject` assembles what a returning session opens with (MCP-8): one read, deliberately small.
 *
 * **It is a composition, not a bespoke assembly (CTX-4).** What it returns is the protocol plus `list_tickets` plus
 * the context items' titles plus the project header, and that is the whole design. Two things follow
 * from saying it that way rather than hand-picking fields:
 *
 * - **One formatter per thing.** The pack used to render sections, items and comments its own way while each
 *   tool rendered the same rows differently, which is how two renderings of one row drift. Now improving
 *   `list_tickets` improves the pack for free.
 * - **Nothing is reachable only through resume.** Whatever a session learns at startup it can re-derive by
 *   calling the parts, so there is no privileged data path.
 *
 * **The pack is an index, not content.** Measured 2026-09-01 it was 55kB: 28kB of comments selected by
 * recency alone, 21kB of context sections carried in full, and 6kB of ticket titles for 122 items. The titles
 * were by far the best value per byte and the only part that is genuinely a board. So sections are now
 * *named* and opened on demand (now with `get_item`, since `CTX-19.2` made them items: the pattern tickets used - titles in the
 * pack, bodies on demand), comments are dropped entirely, and only `protocol` is carried in full because
 * `CTX-9` makes it read-every-session by design.
 *
 * **What a returning session loses, asked deliberately before cutting 85%:** "what happened last time" is
 * `git log` and the `in-progress` statuses already here; "what did we decide about X" is `search_plan`; "how
 * do I operate here" is the protocol. Nothing was left uncovered, which is what makes the cut defensible
 * rather than reckless.
 *
 * **So the pack has to say what it is not showing, and how to reach it** - `held` exists for that line. With
 * this much held back, an agent that does not know to look is the exact failure `MCP-24` was filed about, and
 * this ticket's standing rule is that truncation is always announced, never silent.
 *
 * **The board is the part that grows without bound, so `PROJ-8` bounded it.** Measured 2026-09-02, the open
 * listing was 7.6kB of titles over 126 items - the largest single thing here, and the only one with no
 * ceiling. Every pack leads with what was agreed next (Next); past `FULL_BOARD_LIMIT` it counts the rest by status
 * instead of listing it. A threshold and not a truncation: slicing the first 30 by (area, sort_path) would be an
 * alphabetical prefix presented as a board.
 *
 * **What was worked on lately is the one exception to "named, not carried"** (`CTX-18.3`): an area that sets
 * `show_recent` (a LOG, one item per compaction) has its newest few items carried with their bodies, since "what did
 * we do last time" is the question a returning session asks first, and `git log` answers it only for code. Bounded
 * on read, not only where it is set, so it cannot grow the way comments did: at most `MAX_SHOW_RECENT` items, each
 * body cut to its area's limit and never past `MAX_RECENT_BODY`, and each item's newest `MAX_RECENT_COMMENTS`
 * comments cut to `MAX_RECENT_COMMENT`. The comments are there because a LOG item's links live in one (its refs,
 * uncapped by the body's limit), and a session should see what the last compaction touched without a `get_item`
 * per item. A plan file loads whatever it says (a hand edit, a merge, a body written before its area was capped), and
 * every session pays for this block on its first read.
 *
 * There is no `checkpointSession` counterpart any more (`CTX-10`): a call that only fires at a tidy ending
 * never fires, so everything that matters is written when it happens.
 */
import { and, asc, desc, eq, inArray, isNotNull, isNull, notExists, notInArray } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { CLOSED_STATUSES, parentRef } from "../../scripts/tickets";
import type { Database } from "../db/client";
import { maybeOne } from "../db/rows";
import { areas, comments, items, projects } from "../db/schema";
import type { OwnedProjectId } from "./owned";
import { listSections, protocolItem } from "./context";
import { countComments } from "./comments";
import { boardOf } from "./next";
import type { NextBoard } from "../../scripts/nextBoard";
import { listAreas, MAX_SHOW_RECENT, type AreaSummary } from "./areas";

/** One board line. The same three fields `list_items` renders, because the pack must not be a second
 *  rendering of the same row (`CTX-4`). */
export interface PackItem {
  ref: string;
  status: string;
  title: string;
}

/**
 * How many open items the pack will carry in full.
 *
 * **A threshold, not a truncation.** Showing the first N of 128 by (area, sort_path) would be an alphabetical
 * prefix dressed up as a board - it would read as "here is what matters" while meaning "here is area A". So
 * the rest of the board, after the Next every pack leads with, is either listed whole or counted, and never
 * sliced.
 *
 * 30 lines is roughly 2.5kB, about what the protocol costs, and about where a board stops being scannable
 * anyway. Under it, trimming saves nothing worth the ambiguity; over it, the listing is the only part of the
 * pack that grows without bound (measured 2026-09-02: 128 open items, 10.8kB of a 13.8kB pack).
 */
export const FULL_BOARD_LIMIT = 30;

export type PackBoard =
  /**
   * A small project: the board a session acts on, then every other open item. `items` leaves out what `groups`
   * draws, so nothing is listed twice; a small project loses nothing here.
   */
  | { kind: "full"; groups: NextBoard; items: PackItem[] }
  /**
   * A project too big to carry whole: the same board, then a count of the rest by status.
   */
  | {
      kind: "trimmed";
      groups: NextBoard;
      /**
       * The project's areas, named and counted - the map that the full listing used to convey by accident.
       * Carried only here, because while every title is shown the areas are already visible in them.
       */
      areas: AreaSummary[];
      /** Open items not listed above. By status, because `list_items` filters by status, so "24 to-do" plus
       *  that tool is a decision a caller can act on where a bare total is only a number. */
      held: { total: number; byStatus: { status: string; count: number }[] };
    };

/**
 * `groups` on either kind is the board a session acts on (`PROJ-16`): the Next entries in order, an entry with open
 * deps or children drawn as a group of them, each item once. It is `nextBoard`'s, as `set_next`'s reply, `get_next`
 * and the viewer's pane are, so every one of them draws Next alike; only what follows it depends on the project's size.
 */
export interface ContextPack {
  project: { key: string; name: string; type: string; direction: string | null };
  /** The protocol item, its body in full (`CTX-19.2`). Null for a project that has none. */
  protocol: { ref: string; title: string; content: string } | null;
  /** Every *other* context item, named only, as a tree. A table of contents, read with `get_item`. `depth` counts
   *  the item's ancestors that are listed here too, not the dots in its ref: context nests freely under open work,
   *  and an `MCP-3.1` whose `MCP-3` is a ticket indented by its ref would sit under whatever context item happened
   *  to be listed above it, reading as that one's child. */
  contextItems: { ref: string; title: string; depth: number }[];
  board: PackBoard;
  /** The newest items of each area that sets `show_recent`, newest first, with their bodies (`CTX-18.3`). */
  recent: { area: string; name: string; items: { ref: string; title: string; body: string; createdAt: string; comments: string[] }[] }[];
  /** What the pack deliberately does not carry, so the reply can name it and say how to reach it. */
  held: { sections: number; comments: number };
}

/** How many of a ref's ancestors are in `listed`: its depth in a tree drawn of those refs alone. Listed in ref order,
 *  each counted ancestor is above it, so the indent always lands under a real parent. */
function listedAncestors(ref: string, listed: ReadonlySet<string>): number {
  let depth = 0;
  for (let up = parentRef(ref); up !== null; up = parentRef(up)) if (listed.has(up)) depth++;
  return depth;
}

export async function resumeProject(db: Database, projectId: OwnedProjectId): Promise<ContextPack> {
  const project = maybeOne(await db.select().from(projects).where(eq(projects.id, projectId)));
  if (project === null) throw new Error("no such project");

  const protocol = await protocolItem(db, projectId);
  const rest = (await listSections(db, projectId)).filter((s) => s.id !== protocol?.id);
  const listed = new Set(rest.map((s) => s.ref));
  // Open = not done or `context` (`CLOSED_STATUSES`), not soft-deleted. Ordered like the board (area, then
  // sort_path), which is the same order `list_items` returns - the pack and the tool must not disagree about
  // what the board is.
  //
  // Fetched whole even when most of it is about to be discarded, because the counting has to be exact: the
  // held line subtracts what is shown from what exists, and doing that with a GROUP BY plus a second query
  // would be two roundtrips to answer what one array already answers. Three columns over a few hundred rows,
  // on an in-memory database.
  const open = await db
    .select({ ref: items.ref, status: items.status, title: items.title })
    .from(items)
    .where(and(eq(items.projectId, projectId), isNull(items.deletedAt), notInArray(items.status, [...CLOSED_STATUSES])))
    .orderBy(asc(items.areaKey), asc(items.sortPath));

  return {
    project: { key: project.key, name: project.name, type: project.type, direction: project.direction },
    protocol: protocol === null ? null : { ref: protocol.ref, title: protocol.title, content: protocol.body ?? "" },
    contextItems: rest.map((s) => ({ ref: s.ref, title: s.heading, depth: listedAncestors(s.ref, listed) })),
    board: await packBoard(db, projectId, open),
    recent: await recentItems(db, projectId),
    // A count, not the rows: it is one integer that turns "nothing is shown" into "31 comments are not shown,
    // here is the tool". Cheap enough to run on the first call of every session.
    held: { sections: rest.length, comments: await countComments(db, projectId) },
  };
}

/**
 * The most of one item's body the recent block carries, for an area with no body limit of its own (or a larger one).
 * A LOG item's body is a few sentences on what happened, which the LOG areas cap at 500 too; an uncapped area
 * showing its newest five should cost about what three LOG items do, not double it.
 */
export const MAX_RECENT_BODY = 500;

/** How many of each recent item's comments the block carries, newest first, and how much of each. A LOG item has
 *  one, its refs, which 200 characters holds about 25 of; past that it is cut and `get_item` has the rest. */
export const MAX_RECENT_COMMENTS = 2;
export const MAX_RECENT_COMMENT = 200;

/** A body cut to `limit` characters, saying so and where the rest is, so a cut one is not read as the whole. */
const clip = (body: string, limit: number): string => (body.length <= limit ? body : `${body.slice(0, limit).trimEnd()} [cut: get_item for the rest]`);

/** A comment on one line, cut at a word within `MAX_RECENT_COMMENT` and ending in an ellipsis when cut: a comment is a
 *  remark rather than a statement of where things stand, so a shorter marker than a body's is enough. */
const clipComment = (body: string): string => {
  const line = body.replace(/\s+/g, " ").trim();
  if (line.length <= MAX_RECENT_COMMENT) return line;
  const cut = line.slice(0, MAX_RECENT_COMMENT - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > 0 ? cut.slice(0, space) : cut).replace(/[\s,;:]+$/, "")}…`;
};

/** The newest items of each area that asks for them with `show_recent`, in the areas' display order. Any status: a
 *  LOG item is done the moment it is written, and that is the point of it. One with sub-items is left out, being the
 *  heading they are filed under (a LOG's week) rather than something that happened. */
async function recentItems(db: Database, projectId: OwnedProjectId): Promise<ContextPack["recent"]> {
  const child = alias(items, "child");
  const shown = await db
    .select({ key: areas.key, name: areas.name, count: areas.showRecent, maxBody: areas.maxBody })
    .from(areas)
    .where(and(eq(areas.projectId, projectId), isNotNull(areas.showRecent)))
    .orderBy(asc(areas.sortOrder));
  const recent: ContextPack["recent"] = [];
  for (const area of shown) {
    const rows = await db
      .select({ id: items.id, ref: items.ref, title: items.title, body: items.body, createdAt: items.createdAt })
      .from(items)
      .where(
        and(
          eq(items.projectId, projectId),
          eq(items.areaKey, area.key),
          isNull(items.deletedAt),
          notExists(db.select({ id: child.id }).from(child).where(and(eq(child.parentId, items.id), isNull(child.deletedAt)))),
        ),
      )
      .orderBy(desc(items.createdAt), desc(items.sortPath))
      .limit(Math.min(area.count ?? 0, MAX_SHOW_RECENT));
    const limit = Math.min(area.maxBody ?? MAX_RECENT_BODY, MAX_RECENT_BODY);
    if (rows.length === 0) continue;
    // One query for every shown item's comments, newest first, then each item keeps its newest few.
    const said = await db
      .select({ itemId: comments.itemId, body: comments.body })
      .from(comments)
      .where(inArray(comments.itemId, rows.map((row) => row.id)))
      .orderBy(desc(comments.createdAt), desc(comments.id));
    const byItem = new Map<string, string[]>();
    for (const comment of said) {
      const list = byItem.get(comment.itemId!) ?? [];
      if (list.length < MAX_RECENT_COMMENTS) byItem.set(comment.itemId!, [...list, clipComment(comment.body)]);
    }
    recent.push({
      area: area.key,
      name: area.name,
      items: rows.map(({ id, ...row }) => ({ ...row, body: clip(row.body ?? "", limit), comments: byItem.get(id) ?? [] })),
    });
  }
  return recent;
}

/**
 * The board: Next for every project, then the other open items, listed while there are few and counted by
 * status past `FULL_BOARD_LIMIT`.
 *
 * The rest is derived by subtracting the drawn refs from `open` rather than queried separately, so the two can never
 * disagree - "113 more" that overlaps the list printed above it is the kind of thing that gets misread once and then
 * distrusted. The limit is on every open item, not on the rest, so whether a project is carried whole does not change
 * with how much of it happens to be on Next.
 */
async function packBoard(db: Database, projectId: OwnedProjectId, open: PackItem[]): Promise<PackBoard> {
  const groups = await boardOf(db, projectId);
  // Every ref drawn, tiles and members alike; members from other projects are not this project's open items, and so
  // never in `open` to subtract.
  const shown = new Set(groups.next.flatMap((tile) => [tile.ref, ...tile.members.map((m) => m.ref)]));
  const rest = open.filter((item) => !shown.has(item.ref));
  if (open.length <= FULL_BOARD_LIMIT) return { kind: "full", groups, items: rest };

  const counts = new Map<string, number>();
  for (const item of rest) counts.set(item.status, (counts.get(item.status) ?? 0) + 1);

  return {
    kind: "trimmed",
    groups,
    areas: await listAreas(db, projectId),
    held: {
      total: rest.length,
      // Descending, so the biggest pile leads: that is the one a caller is most likely to want a tool for.
      byStatus: [...counts].map(([status, count]) => ({ status, count })).sort((a, b) => b.count - a.count || a.status.localeCompare(b.status)),
    },
  };
}

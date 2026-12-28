/**
 * Where each item is drawn on the Next board (`PROJ-16`): the Next list as groups, each item once.
 *
 * Node-free, beside `tickets.ts`, because more than one thing draws this board: `get_project` and `set_next`'s reply,
 * and the viewer's Next pane (`VIEW-75.1`). Each deciding the groups for itself is how they would come to disagree.
 *
 * **A push is an ordinary item whose deps are its work**, so nothing here marks one: any entry with open deps or
 * open children is drawn as a group of them, one level deep, and an entry with neither is a plain row. A member that
 * is a parent stands for its open children and shows as one row with their count, not as its subtree.
 *
 * **Each item is drawn once, in the highest place it would show**: the Next entries in order, each taking its open
 * members not already drawn. An entry already drawn higher up is hidden as an entry but keeps its place, so it comes
 * back when what drew it leaves; a lane's member drawn higher up is named with where it is, since the lane's progress
 * still counts it.
 *
 * **There is no Now section** (Alden, 2026-12-21). It drew the Next entries in progress or in review above the list,
 * and a status says what was started, not what is being worked on: an entry left in progress by an earlier push that
 * never finished jumped above the order that was agreed. The order is the agreement, so it wins; a tile's status icon
 * still says what is under way. Before that it was every item in progress or in review anywhere, 17 tiles on this
 * plan, which is the same problem larger.
 */
import { parentRef, splitScope, STATUS_ORDER, STATUS_VALUES, STATUSES, type RoadmapItem } from "./tickets";

/** What the board needs of an item. `deps` may name another project's item as `key:REF`. */
export type BoardItem = Pick<RoadmapItem, "id" | "status" | "title" | "deps">;

/** Where an item is drawn: the tile it is in, its own ref when it is a tile. */
export interface Place {
  tile: string;
}

export interface BoardMember {
  /** As its tile names it: bare for this project's items, `key:REF` for another's. */
  ref: string;
  /** Null when its plan is not loaded: drawn as such, and counted as open, since nothing says it is done. */
  item: BoardItem | null;
  /** Its own members, the children and deps it would lane as an entry, context ones aside: done, of all of them, as
   *  the viewer's row counts them. Null when it has none. One of another plan counts in that plan, and one whose plan
   *  is not loaded counts as not done. */
  members: { done: number; total: number } | null;
  /** Its own place on Next when it is an entry there too, so the number is drawn where the item is (it is hidden as
   *  an entry, being drawn here); null when it is not on Next. */
  position: number | null;
}

/** How far along some items are: done, in review, in progress, and all of them (context ones aside). One shape for a tile's bar
 *  and the item pane's rings, which `progressTitle` words alike. */
export interface Progress {
  done: number;
  review: number;
  inProgress: number;
  total: number;
}

/** How many of an item's members are done, in words, for the button that lists them below a tile or an opened row:
 *  they take one line until asked for (Alden, 2026-12-23). "+" for more than what is shown, and "items" for sub-items
 *  and deps alike, the product's own word for both, since a row has no room for "2 sub-items, 1 dep" and "parts" or
 *  "steps" each fit one kind only. Null when none is done. */
export const doneWords = (count: number): string | null =>
  count === 0 ? null : `+${count} ${count === 1 ? "item" : "items"} done`;

export interface BoardTile {
  ref: string;
  item: BoardItem;
  /** Its place on Next, from 1. */
  position: number;
  /** Its open members not drawn higher up: in review, then in progress, then by their own place on Next, then by ref. */
  members: BoardMember[];
  /** Its open members drawn higher up, and where. */
  elsewhere: (Place & { ref: string })[];
  /** Its members done and in review, of all of them (context ones aside), each counted once however many children it
   *  has. Null when none is open, so a plain row has no progress to draw. */
  progress: Progress | null;
  /** Its members that are done, by ref: never in the lane, listed only when its "+N items done" is opened. */
  done: BoardMember[];
}

export interface NextBoard {
  next: BoardTile[];
  /** Next entries drawn higher up rather than as their own tile, with their place kept. */
  hidden: (Place & { ref: string; position: number })[];
}

/** How many of a group's members are listed before the rest become a count: get_project's pack has a budget, and
 *  the viewer's pane draws the same lane, so both stop at the same place. The item itself lists every link. */
export const MEMBERS_SHOWN = 6;

/** A tile's members drawn higher up, as one note each: those sitting in the same tile together, each entry of its own
 *  alone, in the order first met (Alden, 2026-12-24, after one run-on line of "; "-joined places read as a wall). */
export interface PlaceGroup {
  tile: string;
  refs: string[];
}

export const groupPlaces = (places: readonly (Place & { ref: string })[]): PlaceGroup[] => {
  const groups = new Map<string, PlaceGroup>();
  for (const { ref, tile } of places) {
    // Keyed apart from the tile's own members, since an entry of its own reads differently from one inside it.
    const key = tile === ref ? `own:${ref}` : `in:${tile}`;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, { tile, refs: [ref] });
    else group.refs.push(ref);
  }
  return [...groups.values()];
};

/** A group in words: one wording for the pack and the pane, saying they are listed rather than missing (Alden's
 *  wording, 2026-12-23). In pieces, each ref drawn by `refOf`, so the pane can make them links to their items while
 *  the reply keeps them as text. */
export const describeGroupWith = <T>(group: PlaceGroup, refOf: (ref: string) => T): (string | T)[] => {
  const refs = group.refs.flatMap((ref, index) => (index === 0 ? [refOf(ref)] : [", ", refOf(ref)]));
  if (group.refs[0] === group.tile) return [...refs, " already appears above as its own entry"];
  return [...refs, group.refs.length === 1 ? " already appears above in " : " already appear above in ", refOf(group.tile)];
};

/** `describeGroupWith` as one line of text. */
export const describeGroup = (group: PlaceGroup): string => describeGroupWith(group, (ref) => ref).join("");

const isOpen = (item: BoardItem | null): boolean => item === null || STATUSES[item.status].open;

/**
 * By `STATUS_ORDER`, as every listing: review first (Alden, 2026-12-15), since what is up for review is waiting on
 * someone now and leaving it under work still being built is how a pull request sits unread, then in progress, to-do
 * and planning. Ties fall to the place on Next, then the ref. Orders every lane's members, which are all open, so
 * done and context never meet it here.
 *
 * An item that can't be found (its plan isn't loaded) goes after every status, having none.
 */
const statusRank = (item: BoardItem | null): number => (item === null ? STATUS_VALUES.length : STATUS_ORDER[item.status]);

/** Refs in reading order: this project's before another's, then by area, then numerically part by part, so
 *  `MCP-9` comes before `MCP-10`. */
export function compareRefs(a: string, b: string): number {
  const split = (ref: string) => {
    const scope = splitScope(ref);
    const bare = scope?.ref ?? ref;
    const cut = bare.indexOf("-");
    return { project: scope?.project ?? "", area: bare.slice(0, cut), parts: bare.slice(cut + 1).split(".").map(Number) };
  };
  const x = split(a);
  const y = split(b);
  if (x.project !== y.project) return x.project < y.project ? -1 : 1;
  if (x.area !== y.area) return x.area < y.area ? -1 : 1;
  for (let i = 0; i < Math.max(x.parts.length, y.parts.length); i++) {
    const diff = (x.parts[i] ?? -1) - (y.parts[i] ?? -1);
    if (diff !== 0) return diff;
  }
  return 0;
}

interface Plan {
  byRef: Map<string, BoardItem>;
  children: Map<string, BoardItem[]>;
}

const indexPlan = (items: readonly BoardItem[]): Plan => {
  const byRef = new Map(items.map((item) => [item.id, item]));
  const children = new Map<string, BoardItem[]>();
  for (const item of items) {
    const parent = parentRef(item.id);
    if (parent !== null) children.set(parent, [...(children.get(parent) ?? []), item]);
  }
  return { byRef, children };
};

/**
 * The board for one project.
 *
 * @param next the Next list as stored, in order; closed and unknown refs are skipped, their positions kept.
 * @param items every item of the project, closed ones included, since a group's progress counts its done members.
 * @param elsewhere the items of the other loaded projects by key, for members named `key:REF`. A key absent here is
 *   a plan that is not loaded, and its members are drawn as such.
 */
export function nextBoard({
  next,
  items,
  elsewhere = new Map(),
}: {
  next: readonly string[];
  items: readonly BoardItem[];
  elsewhere?: ReadonlyMap<string, readonly BoardItem[]>;
}): NextBoard {
  const here = indexPlan(items);
  const plans = new Map<string, Plan | null>();
  const planOf = (project: string | null): Plan | null => {
    if (project === null) return here;
    if (!plans.has(project)) {
      const found = elsewhere.get(project);
      plans.set(project, found === undefined ? null : indexPlan(found));
    }
    return plans.get(project)!;
  };
  const lookup = (ref: string): { plan: Plan | null; bare: string; item: BoardItem | null } => {
    const scope = splitScope(ref);
    const plan = planOf(scope?.project ?? null);
    const bare = scope?.ref ?? ref;
    return { plan, bare, item: plan?.byRef.get(bare) ?? null };
  };

  const position = new Map<string, number>();
  next.forEach((ref, index) => position.has(ref) || position.set(ref, index + 1));

  // Every member of one of this project's items, closed ones included, context ones not (known rather than to do,
  // so never part of a push's work): its direct children, then its deps, each once.
  const membersCache = new Map<string, BoardMember[]>();
  const membersOf = (ref: string): BoardMember[] => {
    const cached = membersCache.get(ref);
    if (cached !== undefined) return cached;
    const seen = new Set<string>([ref]);
    const members: BoardMember[] = [];
    const add = (memberRef: string) => {
      if (seen.has(memberRef)) return;
      seen.add(memberRef);
      const { plan, bare, item } = lookup(memberRef);
      if (item?.status === "context") return;
      // A known project that lacks the ref is a dangling dep, which `apm:check` reports; only an unloaded plan's
      // members are drawn without their item.
      if (item === null && plan !== null) return;
      // Its own children and deps, each once, read in its own plan (a bare dep of another plan's item is that plan's),
      // skipping a dangling one as a tile does.
      const own = new Map<string, BoardItem | null>();
      for (const child of plan?.children.get(bare) ?? []) own.set(child.id, child);
      for (const dep of item?.deps ?? []) {
        if (own.has(dep)) continue;
        const found = splitScope(dep) === null ? { plan, item: plan?.byRef.get(dep) ?? null } : lookup(dep);
        if (found.item !== null || found.plan === null) own.set(dep, found.item);
      }
      const counted = [...own.values()].filter((member) => member?.status !== "context");
      const memberDone = counted.filter((member) => member?.status === "done").length;
      members.push({
        ref: memberRef,
        item,
        members: counted.length === 0 ? null : { done: memberDone, total: counted.length },
        position: position.get(memberRef) ?? null,
      });
    };
    for (const child of here.children.get(ref) ?? []) add(child.id);
    for (const dep of here.byRef.get(ref)?.deps ?? []) add(dep);
    membersCache.set(ref, members);
    return members;
  };
  const entries = next.flatMap((ref) => {
    const item = here.byRef.get(ref);
    return item !== undefined && isOpen(item) ? [item] : [];
  });

  const drawn = new Map<string, Place>();
  const tile = (item: BoardItem): BoardTile => {
    const all = membersOf(item.id);
    const members: BoardMember[] = [];
    const away: BoardTile["elsewhere"] = [];
    const ordered = all
      .filter((member) => isOpen(member.item))
      .sort(
        (a, b) =>
          statusRank(a.item) - statusRank(b.item) ||
          (position.get(a.ref) ?? Infinity) - (position.get(b.ref) ?? Infinity) ||
          compareRefs(a.ref, b.ref),
      );
    for (const member of ordered) {
      const place = drawn.get(member.ref);
      if (place !== undefined) away.push({ ref: member.ref, ...place });
      else {
        drawn.set(member.ref, { tile: item.id });
        members.push(member);
      }
    }
    // Nothing open, nothing to show progress on: an item whose members are all done is a plain row, its own icon
    // saying what it is (Alden, 2026-12-23, after a full bar and then a full ring both read as puzzles).
    const finished = all.filter((member) => member.item?.status === "done").sort((a, b) => compareRefs(a.ref, b.ref));
    const done = finished.length;
    const review = all.filter((member) => member.item?.status === "review").length;
    const inProgress = all.filter((member) => member.item?.status === "in-progress").length;
    const anyOpen = members.length + away.length > 0;
    return {
      ref: item.id,
      item,
      position: position.get(item.id)!,
      members,
      elsewhere: away,
      progress: anyOpen ? { done, review, inProgress, total: all.length } : null,
      done: finished,
    };
  };

  const lanes: BoardTile[] = [];
  const hidden: NextBoard["hidden"] = [];
  for (const entry of entries) {
    const place = drawn.get(entry.id);
    if (place !== undefined) hidden.push({ ref: entry.id, position: position.get(entry.id)!, ...place });
    else {
      drawn.set(entry.id, { tile: entry.id });
      lanes.push(tile(entry));
    }
  }
  return { next: lanes, hidden };
}


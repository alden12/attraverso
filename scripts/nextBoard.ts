/**
 * Where each item is drawn on the Next board (`PROJ-16`): Now, then the Next list as groups, each item once.
 *
 * Node-free, beside `tickets.ts`, because more than one thing draws this board: `get_project` and `set_next`'s reply,
 * and the viewer's Next pane (`VIEW-75.1`). Each deciding the groups for itself is how they would come to disagree.
 *
 * **A push is an ordinary item whose deps are its work**, so nothing here marks one: any entry with open deps or
 * open children is drawn as a group of them, one level deep, and an entry with neither is a plain row. A member that
 * is a parent stands for its open children and shows as one row with their count, not as its subtree.
 *
 * **Each item is drawn once, in the highest place it would show.** Now comes first: the Next entries in review, then
 * those in progress, derived from status, so it cannot drift. Then the other Next entries in order. An entry already
 * drawn higher up is hidden as an entry but keeps its place, so it comes back when what drew it leaves; a lane's
 * member drawn higher up is named with where it is, since the lane's progress still counts it.
 *
 * **Now holds only what is on Next** (Alden, 2026-12-14). It was every item in progress or in review anywhere in the
 * project, which on this repo's plan was 17 tiles, mostly reviews long merged and never closed, and buried the list it
 * sat above. An in-progress item that is not on Next is in the lane of an entry that holds it, or not on the board:
 * putting it on Next is how it gets into Now, which keeps Now a choice rather than whatever a status still says. A
 * member in progress or in review stays in its entry's lane, where it is drawn first.
 *
 * **Review is part of Now** (Alden, 2026-12-14): "Now" means what is being looked at, and an entry whose pull request
 * is up is exactly that, even when not all of it has been looked at yet. A Review section of its own was weighed and
 * dropped, because a push in review drew its to-do members under a "Review" heading, which read wrong. Once Now held
 * only Next entries, the stale reviews that had buried it could no longer get in.
 */
import { parentRef, splitScope, STATUS_ORDER, STATUS_VALUES, STATUSES, type RoadmapItem } from "./tickets";

/** What the board needs of an item. `deps` may name another project's item as `key:REF`. */
export type BoardItem = Pick<RoadmapItem, "id" | "status" | "title" | "deps">;

/** Where an item is drawn: the tile it is in (its own ref when it is a tile) and which section that tile is in. */
export interface Place {
  tile: string;
  section: "now" | "next";
}

export interface BoardMember {
  /** As its tile names it: bare for this project's items, `key:REF` for another's. */
  ref: string;
  /** Null when its plan is not loaded: drawn as such, and counted as open, since nothing says it is done. */
  item: BoardItem | null;
  /** For a member that is a parent, its children: open, of all of them. */
  children: { open: number; total: number } | null;
  /** Its own place on Next when it is an entry there too, so the number is drawn where the item is (it is hidden as
   *  an entry, being drawn here); null when it is not on Next. */
  position: number | null;
}

export interface BoardTile {
  ref: string;
  item: BoardItem;
  /** Its place on Next, from 1: every tile, Now's included, is a Next entry. */
  position: number;
  /** Its open members not drawn higher up: in review, then in progress, then by their own place on Next, then by ref. */
  members: BoardMember[];
  /** Its open members drawn higher up, and where. */
  elsewhere: (Place & { ref: string })[];
  /** Its members done, of all of them (context ones aside), each counted once however many children it has.
   *  Null when none is open, so a plain row has no progress to draw. */
  progress: { done: number; total: number } | null;
}

export interface NextBoard {
  now: BoardTile[];
  next: BoardTile[];
  /** Next entries drawn higher up rather than as their own tile, with their place kept. */
  hidden: (Place & { ref: string; position: number })[];
}

/** How many of a group's members are listed before the rest become a count: get_project's pack has a budget, and
 *  the viewer's pane draws the same lane, so both stop at the same place. The item itself lists every link. */
export const MEMBERS_SHOWN = 6;

/** Where an item is drawn, in words, for a lane naming a member that shows higher up: one wording for the pack and
 *  the pane. */
export const describePlace = (place: Place & { ref: string }): string =>
  place.tile === place.ref
    ? `${place.ref} is ${place.section === "now" ? "in Now" : "its own entry on Next"}`
    : `${place.ref} is under ${place.tile}${place.section === "now" ? " in Now" : ""}`;

const isOpen = (item: BoardItem | null): boolean => item === null || STATUSES[item.status].open;
/** The statuses that put a Next entry in Now. */
const ACTIVE = new Set<string>(["in-progress", "review"]);

/**
 * By `STATUS_ORDER`, as every listing: review first (Alden, 2026-12-15), since what is up for review is waiting on
 * someone now and leaving it under work still being built is how a pull request sits unread, then in progress, to-do
 * and planning. Ties fall to the place on Next, then the ref. Orders Now's tiles and every lane's members, which are
 * all open, so done and context never meet it here.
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
      const kids = (plan?.children.get(bare) ?? []).filter((child) => child.status !== "context");
      members.push({
        ref: memberRef,
        item,
        children: kids.length === 0 ? null : { open: kids.filter(isOpen).length, total: kids.length },
        position: position.get(memberRef) ?? null,
      });
    };
    for (const child of here.children.get(ref) ?? []) add(child.id);
    for (const dep of here.byRef.get(ref)?.deps ?? []) add(dep);
    membersCache.set(ref, members);
    return members;
  };
  const openMembers = (ref: string) => membersOf(ref).filter((member) => isOpen(member.item));

  const entries = next.flatMap((ref) => {
    const item = here.byRef.get(ref);
    return item !== undefined && isOpen(item) ? [item] : [];
  });
  const active = entries.filter((entry) => ACTIVE.has(entry.status));
  // An entry in Now drawn under another's tile is not a tile of its own, unless that other one is itself drawn
  // under a third: then it is the nearest one kept that holds it. A cycle (two entries each the other's member) keeps
  // the one asked about first.
  const holds = new Map(active.map((c) => [c.id, new Set(openMembers(c.id).map((m) => m.ref))]));
  const kept = new Map<string, boolean>();
  const asking = new Set<string>();
  const isKept = (ref: string): boolean => {
    const known = kept.get(ref);
    if (known !== undefined) return known;
    if (asking.has(ref)) return true;
    asking.add(ref);
    const held = active.some((c) => c.id !== ref && holds.get(c.id)!.has(ref) && isKept(c.id));
    asking.delete(ref);
    kept.set(ref, !held);
    return !held;
  };
  // Review before in progress, each in Next order (`entries` is, and the sort is stable). Drawn in this order too, so
  // a member two of them hold goes to the one drawn first.
  const roots = active.filter((c) => isKept(c.id)).sort((a, b) => statusRank(a) - statusRank(b));

  const drawn = new Map<string, Place>();
  for (const root of roots) drawn.set(root.id, { tile: root.id, section: "now" });
  const tile = (item: BoardItem, section: Place["section"]): BoardTile => {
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
        drawn.set(member.ref, { tile: item.id, section });
        members.push(member);
      }
    }
    // Nothing open, nothing to show progress on: an item whose one blocker is done is a plain row.
    const done = all.filter((member) => member.item?.status === "done").length;
    const anyOpen = members.length + away.length > 0;
    return {
      ref: item.id,
      item,
      position: position.get(item.id)!,
      members,
      elsewhere: away,
      progress: anyOpen ? { done, total: all.length } : null,
    };
  };

  const now = roots.map((root) => tile(root, "now"));
  const lanes: BoardTile[] = [];
  const hidden: NextBoard["hidden"] = [];
  for (const entry of entries) {
    const place = drawn.get(entry.id);
    if (place !== undefined) hidden.push({ ref: entry.id, position: position.get(entry.id)!, ...place });
    else {
      drawn.set(entry.id, { tile: entry.id, section: "next" });
      lanes.push(tile(entry, "next"));
    }
  }
  return { now, next: lanes, hidden };
}


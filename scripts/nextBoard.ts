/**
 * Where each item is drawn on the Next board (`PROJ-16`): Now, then the Next list as groups, each item once.
 *
 * Node-free, beside `tickets.ts`, because three things are to draw this board: `get_project` does today, and the
 * viewer's Next pane and board view move onto it in `VIEW-75.1`. Each deciding the groups for itself is how they
 * would come to disagree.
 *
 * **A push is an ordinary item whose deps are its work**, so nothing here marks one: any entry with open deps or
 * open children is drawn as a group of them, one level deep, and an entry with neither is a plain row. A member that
 * is a parent stands for its open children and shows as one row with their count, not as its subtree.
 *
 * **Each item is drawn once, in the highest place it would show.** Now comes first: what is in progress or in
 * review, derived from status, so it cannot drift. Then the Next entries in order. An entry already drawn higher up
 * is hidden as an entry but keeps its place, so it comes back when what drew it leaves; a lane's member drawn higher
 * up is named with where it is, since the lane's progress still counts it.
 *
 * Two rules keep Now about what is actually being done rather than every status that says so:
 * - **A member of a Next entry stays in that entry's lane**, unless the entry is itself in progress or in review
 *   (and so in Now with its lane), or the member is on Next above it. Otherwise every in-progress piece of a release
 *   would leave the release.
 * - **A parent whose active children all show in a lane is left out of Now**, unless it is on Next itself: an
 *   in-progress parent mostly means "a child is under way", and that child is already drawn.
 */
import { parentRef, splitScope, STATUSES, type RoadmapItem } from "./tickets";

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
}

export interface BoardTile {
  ref: string;
  item: BoardItem;
  /** Its place on Next, from 1, or null for an item in Now that is not on it. */
  position: number | null;
  /** Its open members not drawn higher up: in progress, then review, then by their own place on Next, then by ref. */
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

const ACTIVE = new Set<string>(["in-progress", "review"]);
const isOpen = (item: BoardItem | null): boolean => item === null || STATUSES[item.status].open;
const statusRank = (item: BoardItem | null): number => (item?.status === "in-progress" ? 0 : item?.status === "review" ? 1 : 2);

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
  const layout = (unlaned: ReadonlySet<string>): NextBoard => {
    // What a Next entry keeps in its lane: the open members of each entry not itself in Now nor drawn under another
    // (`unlaned`, below), except one on Next above it, which is drawn at its own place (and so in Now when active). A
    // blocker is a member too, so without that an in-progress item would leave Now because something ranked below it
    // depends on it.
    const inLane = new Set(
      entries
        .filter((entry) => !ACTIVE.has(entry.status) && !unlaned.has(entry.id))
        .flatMap((entry) =>
          openMembers(entry.id)
            .filter((m) => (position.get(m.ref) ?? Infinity) > position.get(entry.id)!)
            .map((m) => m.ref),
        ),
    );

    const candidates = items.filter((item) => {
      if (!ACTIVE.has(item.status) || inLane.has(item.id)) return false;
      if (item.status !== "in-progress" || position.has(item.id)) return true;
      const active = (here.children.get(item.id) ?? []).filter((child) => ACTIVE.has(child.status));
      return !(active.length > 0 && active.every((child) => inLane.has(child.id)));
    });
    // A candidate drawn under another candidate's tile is not a tile of its own, unless that other one is itself drawn
    // under a third: then it is the nearest one kept that holds it. A cycle (two items each the other's member) keeps
    // the one asked about first.
    const holds = new Map(candidates.map((c) => [c.id, new Set(openMembers(c.id).map((m) => m.ref))]));
    const kept = new Map<string, boolean>();
    const asking = new Set<string>();
    const isKept = (ref: string): boolean => {
      const known = kept.get(ref);
      if (known !== undefined) return known;
      if (asking.has(ref)) return true;
      asking.add(ref);
      const held = candidates.some((c) => c.id !== ref && holds.get(c.id)!.has(ref) && isKept(c.id));
      asking.delete(ref);
      kept.set(ref, !held);
      return !held;
    };
    const roots = candidates
      .filter((c) => isKept(c.id))
      .sort(
        (a, b) =>
          (position.get(a.id) ?? Infinity) - (position.get(b.id) ?? Infinity) || statusRank(a) - statusRank(b) || compareRefs(a.id, b.id),
      );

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
        position: position.get(item.id) ?? null,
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
  };

  // Laid out until no entry drawn higher up keeps members back for a lane: an entry hidden under a higher one is
  // never drawn as a lane, so its members must not be held back for one, or an in-progress member of it would be
  // drawn nowhere (`PUSH-1` depending on `DIST-17`, both on Next, and `DIST-17` on an in-progress `IMP-21`). Which
  // entries are hidden depends on what is in Now, which depends on what the lanes keep, so it is found by repeating:
  // each round only adds to the entries kept out of lanes, so it ends within one round per entry, and in practice in
  // one or two.
  const unlaned = new Set<string>();
  for (;;) {
    const board = layout(unlaned);
    const fresh = board.hidden.filter((entry) => !unlaned.has(entry.ref));
    if (fresh.length === 0) return board;
    for (const entry of fresh) unlaned.add(entry.ref);
  }
}


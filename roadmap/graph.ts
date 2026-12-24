import dagre from "@dagrejs/dagre";
import type { Edge, Node } from "@xyflow/react";
import { areasOf, STATUSES, type RoadmapItem, type Status, splitScope } from "../scripts/tickets";
import type { Picture } from "./picture";
import { estimateEms } from "./textWidth";

export type ColourMode = "status" | "area";

/** Leaf ticket card payload. `colour` is the primary hue (status or area, per mode); `statusColour` always
 *  tracks status so the glyph stays a status signal even in area mode. */
export interface ItemNodeData extends Record<string, unknown> {
  item: RoadmapItem;
  colour: string;
  statusColour: string;
  selected: boolean;
  /** This ticket has a dependency edge not drawn at rest (a filtered-out or satisfied cross-group link), so its
   *  handle carries a hint: `In` on the target (left) side, `Out` on the source (right) side. */
  hiddenLinkIn: boolean;
  hiddenLinkOut: boolean;
}
export type ItemNode = Node<ItemNodeData, "item">;

/** A parent ticket rendered as a container box (title bar + its child tickets inside). Selectable like a
 *  leaf (opens its doc block), but also frames its children. */
export interface TicketNodeData extends Record<string, unknown> {
  item: RoadmapItem;
  colour: string;
  statusColour: string;
  count: number;
  selected: boolean;
  hiddenLinkIn: boolean;
  hiddenLinkOut: boolean;
}
export type TicketNode = Node<TicketNodeData, "ticket">;

/** An area (epic) container box. */
export interface AreaNodeData extends Record<string, unknown> {
  area: string;
  colour: string;
  count: number;
  /** True for a box holding another project's placeholders, which is styled as absent rather than as an area. */
  foreign?: boolean;
  /** For a box holding a nested plan's own graph (`VIEW-63.2`), that project's key: drawn as present, and clicking
   *  it opens that project. */
  nested?: string;
  /** On a nested plan's box, where each box of placeholders for links to that plan, or to one nested in it, is held
   *  while the plan is drawn in its place (`VIEW-63.2.1`), by box id: packed but not drawn, so `memoryOf` keeps it
   *  from here. Empty with no such link. */
  held?: Record<string, { x: number; y: number }>;
  /** Collapsed (`VIEW-34`): drawn as a summary of its open work instead of its cards, with their edges ending on it. */
  collapsed?: { byStatus: [Status, number][] };
  /** Its items counted by status, in workflow order, for the overview an open area fades to when zoomed out
   *  (`VIEW-52`). Absent on a box of another project's placeholders. */
  byStatus?: [Status, number][];
  /** What the plan calls it and says it holds (`PROJ-3`), where somebody has said. Laid on by the viewer. */
  name?: string;
  description?: string;
  /** Zoomed far out, its cards drawn as one picture in place of the cards themselves (`VIEW-78`). Laid on by the viewer. */
  picture?: Picture;
}
export type AreaNode = Node<AreaNodeData, "area">;

/**
 * A dependency that names another project (`PROJ-11`), drawn as a placeholder rather than a real node.
 *
 * The item it names is not in this graph - the viewer renders one project at a time, and the other half of a
 * split plan may not even be loaded - so there is nothing to draw and nothing to select. A placeholder answers
 * the only question the edge raises: where does it go.
 */
export interface GhostNodeData extends Record<string, unknown> {
  project: string;
  ref: string;
}
export type GhostNode = Node<GhostNodeData, "ghost">;

/**
 * An open area's zoomed-out overview (`VIEW-52`), as a node of its own over the area's frame rather than drawn
 * inside it: React Flow always draws a container's children above the container, so inside the frame the nested
 * boxes covered it partway through the fade. As a sibling layer at the top of the stack it covers them instead.
 * Same size and place as the frame, never selected, dragged or clicked.
 */
export type OverviewNode = Node<AreaNodeData, "overview">;

/**
 * A border round the plan shown, drawn only while a nested plan is ticked (Alden, 2026-12-11): the satellites are
 * packed round the plan and never into its free space, which read as odd until the plan had an edge of its own to
 * stay outside. Behind everything, and never selected, dragged, clicked or remembered.
 */
export type FrameNode = Node<Record<string, never>, "frame">;

/**
 * The node-id namespaces. A bare ref is one of this plan's cards; the rest are prefixed, so no id of one kind can
 * collide with another's: an area's frame (`area:KEY`), its zoomed-out overview (`overview:KEY`), and anything from
 * another project (`elsewhere:key:REF`: a placeholder card, or since `VIEW-63.2` a nested plan's own nodes, its box
 * being `elsewhere:key` as an area). Spelled once here, with what builds and reads them, so the readers can't drift
 * from the builders. `VIEW-63.5`'s scoped ids (`key:REF`) will replace most of this.
 */
const AREA = "area:";
const OVERVIEW = "overview:";
const ELSEWHERE = "elsewhere:";
/** The border round the plan shown, the one node of its kind. */
export const PLAN_FRAME_ID = "frame:plan";
/** An area's frame, by area key (a foreign box's key being `elsewhere:key`). */
export const areaIdFor = (area: string): string => `${AREA}${area}`;
export const isAreaId = (id: string): boolean => id.startsWith(AREA);
/** The area key an `area:` id is for. */
export const areaOfId = (id: string): string => id.slice(AREA.length);
export const overviewIdFor = (area: string): string => `${OVERVIEW}${area}`;
/** Whether a node is another project's: a placeholder, or a nested plan's own node. */
export const isElsewhere = (id: string): boolean => id.startsWith(ELSEWHERE);
/** The project an `elsewhere:` node is from (`elsewhere:key:...`), or undefined for this plan's own. */
export const elsewhereProjectOf = (id: string): string | undefined => (isElsewhere(id) ? id.slice(ELSEWHERE.length).split(":")[0] : undefined);
/** The ref a card's item goes by in the viewer's lookups (`resolveRef`, a row's `itemRef`): bare for this plan's own,
 *  `key:REF` for a nested plan's, whose node is `elsewhere:key:REF` but whose item still carries its bare id. Reading
 *  the bare id would find this plan's item of the same ref, which is common, since plans share area prefixes. */
export const scopedRefOf = (nodeId: string, ref: string): string => {
  const project = elsewhereProjectOf(nodeId);
  return project === undefined ? ref : `${project}:${ref}`;
};
export type RoadmapNode = AreaNode | TicketNode | ItemNode | GhostNode | OverviewNode | FrameNode;

/** A line's muted resting grey, and the brighter grey it lights to when it has no hue of its own. Named because App
 *  tells a resting line apart by its stroke when it lights the hovered or clicked one. */
export const EDGE_REST = "#7c8aa0";
export const EDGE_LIT = "#cbd5e1";

/** The placeholder's node id, namespaced so it can never collide with a ref in this project. */
export const ghostIdFor = (project: string, ref: string): string => `${ELSEWHERE}${project}:${ref}`;

/** The pseudo-area one foreign project's placeholders are boxed in. */
const foreignArea = (project: string): string => `${ELSEWHERE}${project}`;
/** That pseudo-area's box: another project's placeholders, or a nested plan drawn whole (`VIEW-63.2`). */
export const foreignBoxIdFor = (project: string): string => areaIdFor(foreignArea(project));

/** Every dependency in this plan that names another project, paired with the item that declares it. */
export function foreignLinks(items: RoadmapItem[]): { ghostId: string; project: string; ref: string; dependent: string }[] {
  return items.flatMap((item) =>
    item.deps.flatMap((dep) => {
      const scope = splitScope(dep);
      return scope === null ? [] : [{ ghostId: ghostIdFor(scope.project, scope.ref), ...scope, dependent: item.id }];
    }),
  );
}

/**
 * The colours an area can have (`VIEW-51`): ten picked to be told apart on the dark canvas, then the same ten
 * lighter for a plan with more areas than that. A fixed palette rather than any hue on the wheel, because much of
 * the wheel - the yellows and greens - is near indistinguishable, and a hash landing anywhere on it clumped:
 * one plan came out almost all yellow and green, another everything but yellow.
 */
const AREA_PALETTE = [
  "#4f9dff", // blue
  "#f472b6", // pink
  "#34d399", // green
  "#fb923c", // orange
  "#a884f3", // violet
  "#22d3ee", // cyan
  "#fbbf24", // amber
  "#f87171", // red
  "#a3e635", // lime
  "#e879f9", // fuchsia
];
// The same ten mixed 55/45 with white, written out rather than as `color-mix()`: the minimap paints with SVG
// `fill` attributes, which want a plain colour.
const LIGHTER = [
  "#9ec9ff", // blue, lighter
  "#f9b1d7", // pink, lighter
  "#8fe7c7", // green, lighter
  "#fdc394", // orange, lighter
  "#cfbbf8", // violet, lighter
  "#85e7f6", // cyan, lighter
  "#fddc87", // amber, lighter
  "#fbb1b1", // red, lighter
  "#ccf190", // lime, lighter
  "#f2b5fc", // fuchsia, lighter
];

/** Where an area would like to sit in the palette: a hash of its key, so it is the same every time. */
function preferredSlot(key: string): number {
  // FNV-1a: tiny, and spreads short similar keys (VIEW, VIEW2) apart, which a plain character sum does not.
  let hash = 0x811c9dc5;
  for (let index = 0; index < key.length; index++) hash = Math.imul(hash ^ key.charCodeAt(index), 0x01000193);
  return (hash >>> 0) % AREA_PALETTE.length;
}

/**
 * Each area's colour (`VIEW-36`, `VIEW-51`): its preferred palette colour, unless an older area in the plan has it,
 * in which case the next free one round the palette, then round the lighter ring.
 *
 * **Older areas choose first**, `order` being oldest first (the viewer passes each area's earliest item), so
 * adding an area never recolours an existing one: only the newcomer moves, and it lands on a free colour while
 * there is one. That keeps an area the same colour in its plan from one day to the next, which is what makes
 * colour the fastest way to find it. What it gives up is the same key meaning the same colour in every plan:
 * `VIEW` may be pink here and blue elsewhere. A stored colour (`PROJ-3`) would override all of this.
 */
export function areaColours(areas: string[], order: readonly string[] = []): Record<string, string> {
  const wanted = new Set(areas);
  const ordered = [...order.filter((key) => wanted.has(key)), ...areas.filter((key) => !order.includes(key))];
  const ring = [...AREA_PALETTE, ...LIGHTER];
  const taken = new Set<number>();
  const colours: Record<string, string> = {};
  for (const key of new Set(ordered)) {
    const preferred = preferredSlot(key);
    // Round the first ring from the preferred colour, then round the lighter one from its lighter twin.
    const candidates = Array.from({ length: ring.length }, (_, step) =>
      step < AREA_PALETTE.length ? (preferred + step) % AREA_PALETTE.length : AREA_PALETTE.length + ((preferred + step) % AREA_PALETTE.length),
    );
    const slot = candidates.find((candidate) => !taken.has(candidate)) ?? preferred; // past twenty, sharing is fine
    taken.add(slot);
    colours[key] = ring[slot]!;
  }
  return colours;
}

const ITEM_WIDTH = 212;
const ITEM_HEIGHT = 62; // the shortest card: one line of title

/**
 * How many lines a card's title wraps to, at most `TITLE_MAX_LINES` (`VIEW-43`).
 *
 * The layout needs every card's height before anything is drawn, and a fixed height cut titles off: the card
 * was one line tall and most titles here need three. So the wrap is estimated here, word by word against
 * approximate glyph widths of the viewer's sans-serif at the title's size (`estimateEms`), rather than measured -
 * this module is pure, and runs in tests and in Node. The viewer uses the system font, which varies by
 * platform, so the widths lean wide: an estimate one line too many leaves a little air under a title, one line
 * too few cuts it off again, which is the bug this exists to fix.
 */
const TITLE_MAX_LINES = 3;
const TITLE_SIZE = 13; // px, `.item-node__title`
export const TITLE_LINE = 17; // px, 13px at line-height 1.3; `picture.ts` spaces its title bars by it too
const TITLE_WIDTH = ITEM_WIDTH - 2 - 4 - 22; // border, rail, padding
const CARD_CHROME = 42; // border, padding, the ref/status row and the gap below it
// The 1.06 is calibrated, not guessed: against Chromium's own wrap of all 196 titles in this repo's plan (in a
// Linux container, whose fallback sans is wider than macOS's), it is the smallest margin that never comes up a
// line short, at the cost of a spare line under 8% of them.
const textWidth = (text: string): number => estimateEms(text) * TITLE_SIZE * 1.06;

export function titleLines(title: string): number {
  let lines = 1;
  let used = 0;
  for (const word of title.split(/\s+/).filter(Boolean)) {
    const width = textWidth(word);
    const needed = used === 0 ? width : used + textWidth(" ") + width;
    if (needed <= TITLE_WIDTH) {
      used = needed;
      continue;
    }
    // A word longer than a line breaks across lines on its own.
    lines += used === 0 ? 0 : 1;
    lines += Math.floor(width / TITLE_WIDTH);
    used = width % TITLE_WIDTH;
  }
  return Math.min(lines, TITLE_MAX_LINES);
}

/** A leaf card's height: tall enough for its whole title, up to `TITLE_MAX_LINES` and then an ellipsis. */
const itemHeight = (item: RoadmapItem): number => Math.max(ITEM_HEIGHT, CARD_CHROME + titleLines(item.title) * TITLE_LINE);
/** Space between two boxes, per axis. */
interface Gap {
  x: number;
  y: number;
}
// Between packed cards. Wider side to side than top to bottom (`VIEW-55`): a link leaves a card and enters the next
// with a short straight run at each end, and at 34px those two runs met, so a link to a card beside its source
// doubled back over itself. 64px clears both with room for the bend; vertically 34 was never the problem.
const GAP: Gap = { x: 64, y: 34 };
const PAD_X = 18; // box inner side padding
const PAD_TOP = 46; // box title bar
// An area frame's title bar, taller than a parent item's: its title is bigger (18px, so it reads as the place you
// find your way by), and the extra height is given back above it so it does not sit cramped against the cards.
const AREA_PAD_TOP = 52;
/** The title bar above a container's children: an area frame's (`area:KEY`) or a parent item's box. */
const padTopOf = (containerId: string | undefined): number => (containerId !== undefined && isAreaId(containerId) ? AREA_PAD_TOP : PAD_TOP);
const PAD_BOTTOM = 20;
const AREA_GAP: Gap = { x: 68, y: 68 };
/** How far the plan's border (`FrameNode`) sits outside its areas: about half the gutter, so it reads as round them. */
const FRAME_PAD = 28; // between area boxes - a wide gutter so cross-area links have room to run
// The width slack the area boxes are packed to, and the satellites round them (`VIEW-63.2.1`) to match. Skyline
// packing backfills the gaps shelf packing left, so it needs far less than shelf packing did: ~1.6 lands the densest,
// roughly-landscape block (empirically ~88% filled).
const AREA_SPREAD = 1.6;
// A collapsed area's summary box (`VIEW-34`): one card wide, so it sits in the map at the scale of what it stands
// for, and tall enough for the title bar and a row of status counts.
const COLLAPSED_SIZE = { width: ITEM_WIDTH + 2 * PAD_X, height: 104 };
export const collapsedNodeId = areaIdFor;
const GHOST_HEIGHT = 34; // a placeholder carries a ref and nothing else, so it needs no room for a title
const GHOST_GAP = 12;
const RANKSEP = 92; // dagre horizontal rank spacing (the flow direction)
/** The layout's memory snaps to this grid (`VIEW-23.1`), so two nodes a pixel or two apart count as level
 *  rather than one being permanently "after" the other, and a small nudge or a card resize changes nothing. */
const GRID = 10;
const snap = (value: number): number => Math.round(value / GRID) * GRID;
const snapUp = (value: number): number => Math.ceil(value / GRID) * GRID;
const NODESEP = 30; // dagre spacing within a rank

interface Size {
  width: number;
  height: number;
}
export interface Placement extends Size {
  x: number;
  y: number;
}
/** One horizontal run of the skyline packer: the filled height `y` across [x, x + width). */
interface Segment {
  x: number;
  y: number;
  width: number;
}

const childrenOf = (items: RoadmapItem[], parentId: string | null): RoadmapItem[] =>
  items.filter((item) => item.parent === parentId);

/**
 * Which items the toolbar's filters hide. A leaf hides on its own area or status. A parent hides only when it is
 * hidden itself *and* everything inside it is: the second half so filtering never orphans a visible child, the
 * first because a parent is an item too (`VIEW-65`) - an open parent whose children are all done is still work
 * to do, and used to vanish with them, drawn only once done items were shown.
 */
export function filteredOut(items: RoadmapItem[], hiddenAreas: ReadonlySet<string>, hiddenStatuses: ReadonlySet<Status>): Set<string> {
  const childrenByParent = new Map<string, RoadmapItem[]>();
  for (const item of items) {
    if (item.parent) childrenByParent.set(item.parent, [...(childrenByParent.get(item.parent) ?? []), item]);
  }
  const memo = new Map<string, boolean>();
  const isHidden = (item: RoadmapItem): boolean => {
    const cached = memo.get(item.id);
    if (cached !== undefined) return cached;
    const children = childrenByParent.get(item.id) ?? [];
    const hidden = (hiddenAreas.has(item.area) || hiddenStatuses.has(item.status)) && children.every(isHidden);
    memo.set(item.id, hidden);
    return hidden;
  };
  return new Set(items.filter(isHidden).map((item) => item.id));
}

/** True when one id is an ancestor of the other (dotted nesting, e.g. `AGENT-10` and `AGENT-10.1`). A declared
 *  dependency between a ticket and its own ancestor is already expressed by the nesting, so we don't draw it -
 *  it would render as a box linked to a card sitting inside itself. */
const structuralEdge = (a: string, b: string): boolean => a === b || a.startsWith(`${b}.`) || b.startsWith(`${a}.`);

/** The rendered size of one item: a leaf card, or (if it has children) the box that frames them. */
function sizeOf(item: RoadmapItem, items: RoadmapItem[], memory: LayoutMemory, order: Order): Size {
  const kids = childrenOf(items, item.id);
  if (kids.length === 0) return { width: ITEM_WIDTH, height: itemHeight(item) };
  const box = layoutSiblings(kids, items, memory, order).box;
  return { width: box.width, height: box.height };
}

/** A box carrying its own id, the unit both packers work on. */
type Boxed = { id: string } & Size;

/** Lay a connected set of tickets out left-to-right by dependency (dagre), normalised so the content's
 *  top-left sits at (0,0). Returns content-relative placements and the flow's extent. */
function flowLayout(
  nodes: RoadmapItem[],
  edges: ReadonlyArray<readonly [string, string]>,
  sizes: Map<string, Size>,
): { placements: Map<string, Placement>; extent: Size } {
  const graph = new dagre.graphlib.Graph();
  graph.setGraph({ rankdir: "LR", nodesep: NODESEP, ranksep: RANKSEP });
  graph.setDefaultEdgeLabel(() => ({}));
  // Pass dagre a fresh label object per node - dagre mutates it with the computed centre, and reusing the
  // `sizes` object would then leak that centre back into our placements.
  for (const node of nodes) {
    const size = sizes.get(node.id)!;
    graph.setNode(node.id, { width: size.width, height: size.height });
  }
  for (const [from, to] of edges) graph.setEdge(from, to);
  dagre.layout(graph);

  const placements = new Map<string, Placement>();
  let minX = Infinity;
  let minY = Infinity;
  for (const node of nodes) {
    const laid = graph.node(node.id);
    const size = sizes.get(node.id)!;
    const x = laid.x - size.width / 2;
    const y = laid.y - size.height / 2;
    placements.set(node.id, { x, y, width: size.width, height: size.height });
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
  }
  let width = 0;
  let height = 0;
  for (const placement of placements.values()) {
    placement.x -= minX;
    placement.y -= minY;
    width = Math.max(width, placement.x + placement.width);
    height = Math.max(height, placement.y + placement.height);
  }
  return { placements, extent: { width, height } };
}

/** Pack boxes into left-to-right shelves (rows), wrapping to a new shelf when the next box would exceed
 *  `maxRowWidth`. Order is preserved (cards stay in document order), and each shelf is as tall as its tallest
 *  box. Returns content-relative placements (origin 0,0) and the packed extent. */
function shelfPack(
  boxes: Boxed[],
  maxRowWidth: number,
  gap: Gap,
): { placements: Map<string, Placement>; extent: Size } {
  const placements = new Map<string, Placement>();
  let x = 0;
  let y = 0;
  let shelfHeight = 0;
  let width = 0;
  for (const box of boxes) {
    if (x > 0 && x + box.width > maxRowWidth) {
      y += shelfHeight + gap.y;
      x = 0;
      shelfHeight = 0;
    }
    placements.set(box.id, { x, y, width: box.width, height: box.height });
    x += box.width + gap.x;
    width = Math.max(width, x - gap.x);
    shelfHeight = Math.max(shelfHeight, box.height);
  }
  return { placements, extent: { width, height: y + shelfHeight } };
}

/**
 * Pack boxes into a compact block with a bottom-left skyline heuristic: place each box (tallest first) at the
 * lowest - then leftmost - position where it fits within `maxWidth`. Unlike shelf packing, this backfills the
 * vertical gaps a tall box leaves beside shorter ones, so a set of very differently-sized boxes (the area
 * boxes) packs tight instead of leaving big empty bands under the short ones. Returns content-relative
 * placements (origin 0,0) and the packed extent.
 */
function packBoxes(
  boxes: Boxed[],
  maxWidth: number,
  gap: Gap,
  { pinned }: { pinned?: Boxed } = {},
): { placements: Map<string, Placement>; extent: Size } {
  const width = Math.max(maxWidth, ...[...boxes, ...(pinned === undefined ? [] : [pinned])].map((box) => box.width)); // never narrower than the widest box
  // The skyline is a left-to-right list of segments; `y` is the filled height across each segment's span.
  let skyline: Segment[] = [{ x: 0, y: 0, width }];
  const placements = new Map<string, Placement>();
  // A pinned box takes the top-left corner before the rest are sorted in round it (the plan shown, when its nested
  // plans pack round it, `VIEW-63.2.1`).
  if (pinned !== undefined) {
    placements.set(pinned.id, { x: 0, y: 0, width: pinned.width, height: pinned.height });
    skyline = raiseSkyline(skyline, 0, pinned.width + gap.x, pinned.height + gap.y);
  }
  const order = [...boxes].sort((first, second) => second.height - first.height || second.width - first.width);

  for (const box of order) {
    // Rest the box on each segment's left edge (on the highest skyline it would span) and keep the lowest such
    // rest, ties broken leftmost - the classic bottom-left fill.
    let best: { x: number; y: number } | null = null;
    for (const segment of skyline) {
      const x = segment.x;
      if (x + box.width > width) continue; // would overflow the block
      let restY = 0;
      for (const other of skyline) {
        if (other.x + other.width <= x || other.x >= x + box.width) continue; // no horizontal overlap
        restY = Math.max(restY, other.y);
      }
      if (best === null || restY < best.y || (restY === best.y && x < best.x)) best = { x, y: restY };
    }
    const spot = best ?? { x: 0, y: 0 };
    placements.set(box.id, { x: spot.x, y: spot.y, width: box.width, height: box.height });
    skyline = raiseSkyline(skyline, spot.x, box.width + gap.x, spot.y + box.height + gap.y);
  }

  let extentWidth = 0;
  let extentHeight = 0;
  for (const placement of placements.values()) {
    extentWidth = Math.max(extentWidth, placement.x + placement.width);
    extentHeight = Math.max(extentHeight, placement.y + placement.height);
  }
  return { placements, extent: { width: extentWidth, height: extentHeight } };
}

/** Raise the skyline over [x, x + width) to height `y`, clipping the segments it covers and merging equal-height
 *  neighbours so the segment list stays minimal. Segments outside the range are untouched. */
function raiseSkyline(skyline: Segment[], x: number, width: number, y: number): Segment[] {
  const end = x + width;
  const kept: Segment[] = [];
  for (const segment of skyline) {
    const segmentEnd = segment.x + segment.width;
    if (segmentEnd <= x || segment.x >= end) {
      kept.push(segment);
      continue;
    }
    if (segment.x < x) kept.push({ x: segment.x, y: segment.y, width: x - segment.x });
    if (segmentEnd > end) kept.push({ x: end, y: segment.y, width: segmentEnd - end });
  }
  kept.push({ x, y, width });
  kept.sort((first, second) => first.x - second.x);
  const merged: Segment[] = [];
  for (const segment of kept) {
    const last = merged[merged.length - 1];
    if (last && last.y === segment.y && last.x + last.width === segment.x) last.width += segment.width;
    else merged.push({ ...segment });
  }
  return merged;
}

/** A row-width budget for shelf-packing `boxes` into a compact, roughly landscape block. Targets total area
 *  rather than a column count, so a set that mixes small cards with a few large boxes packs the cards tightly
 *  and lets each big box take its own shelf (a column count off the widest box would instead inflate every row
 *  to that width). Never narrower than the widest box, so nothing is forced to overflow its row.
 *
 *  `spread` biases the budget wider: it is NOT the resulting aspect ratio but a slack factor for the vertical
 *  space shelf-packing wastes when box heights vary. ~2.8 empirically lands both the area boxes and the whole
 *  map near a 3:2 landscape; raise it for wider/shorter, lower it for taller/narrower. */
function packWidth(boxes: Size[], gap: Gap, spread = 2.8): number {
  const totalArea = boxes.reduce((sum, box) => sum + (box.width + gap.x) * (box.height + gap.y), 0);
  const widest = Math.max(...boxes.map((box) => box.width));
  return Math.max(widest, Math.sqrt(totalArea * spread));
}

/**
 * The layout a set of siblings gets with nothing remembered (first open, or a reset), relative to a (0,0)
 * content origin, in two zones: siblings joined by
 * dependencies flow left-to-right (dagre), and the dependency-free remainder packs into a compact grid below
 * them. `arrange` then tidies it like any other frame (`VIEW-23.1`). Splitting the two matters because dagre lays disconnected nodes out as separate components and
 * strands them in half-empty ranks - feeding it the loose cards is what made mixed areas sprawl. A group with
 * no dependencies at all is just the grid; a fully-connected group is just the flow.
 */
function freshSiblings(siblings: RoadmapItem[], sizes: Map<string, Size>): Map<string, Placement> {
  const siblingIds = new Set(siblings.map((sibling) => sibling.id));
  const intraEdges = siblings.flatMap((sibling) =>
    sibling.deps.filter((dep) => siblingIds.has(dep)).map((dep) => [dep, sibling.id] as const),
  );
  const connectedIds = new Set(intraEdges.flat());
  const connected = siblings.filter((sibling) => connectedIds.has(sibling.id));
  const loose = siblings.filter((sibling) => !connectedIds.has(sibling.id));

  const placements = new Map<string, Placement>();

  // Zone A: the dependency-connected siblings, ranked left-to-right so links point forward.
  const flow =
    connected.length > 0
      ? flowLayout(connected, intraEdges, sizes)
      : { placements: new Map<string, Placement>(), extent: { width: 0, height: 0 } };
  for (const [id, placement] of flow.placements) placements.set(id, placement);

  // Zone B: the dependency-free siblings, packed into a compact grid below the flow (or on their own when
  // there is no flow). The grid is at least as wide as the flow so the two zones share a left edge.
  if (loose.length > 0) {
    const looseBoxes: Boxed[] = loose.map((sibling) => ({ id: sibling.id, ...sizes.get(sibling.id)! }));
    const rowWidth = Math.max(flow.extent.width, packWidth(looseBoxes, GAP));
    const packed = shelfPack(looseBoxes, rowWidth, GAP);
    const offsetY = connected.length > 0 ? flow.extent.height + GAP.y : 0;
    for (const [id, placement] of packed.placements) {
      placements.set(id, { ...placement, y: placement.y + offsetY });
    }
  }

  return placements;
}

/**
 * Lay a set of sibling tickets out relative to a (0,0) content origin: from memory where there is one, from
 * `freshSiblings` where there is none. Returns each sibling's placement (top-left, content-relative) and the
 * enclosing box (content extent + container title/side/bottom padding), computed from the actual placements so a
 * box always frames its children.
 */
function layoutSiblings(
  siblings: RoadmapItem[],
  items: RoadmapItem[],
  memory: LayoutMemory,
  order: Order,
): { placements: Map<string, Placement>; box: Size } {
  const sizes = new Map(siblings.map((sibling) => [sibling.id, sizeOf(sibling, items, memory, order)]));
  const siblingIds = new Set(siblings.map((sibling) => sibling.id));
  const placements = arrange(
    siblings.map((sibling) => ({ id: sibling.id, ...sizes.get(sibling.id)!, deps: sibling.deps.filter((dep) => siblingIds.has(dep)) })),
    (id) => memory[id],
    GAP,
    2.8,
    () => freshSiblings(siblings, sizes),
    "after-previous",
    order,
  );
  return { placements, box: boxOf(placements) };
}

/**
 * Where each node sat when the layout last ran (`VIEW-23.1`), keyed by node id (a ref, or `area:KEY`) and
 * relative to its container's content origin - the top-left inside the padding - so moving a box never rewrites
 * anything inside it. The layout reads it back on the next run, which is what makes the map stay put.
 */
export type LayoutMemory = Record<string, { x: number; y: number }>;

/** One box being arranged: its size, its dependencies among the same siblings, and (once placed) its position. */
type Arranged = Boxed & { deps: string[] };
interface Placed extends Placement {
  id: string;
}

type Axis = "x" | "y";

/**
 * Which pairs compaction keeps in order. **`every-pair`** is `VIEW-23.1`'s rule, for the layout that is remembered:
 * no two boxes ever swap sides, however far apart, which is what keeps the map recognisable as the plan grows.
 * **`neighbours`** keeps order only between boxes that shared a row or a column in the remembered layout, for a
 * view drawn from that memory and never saved (a filter, a collapsed area). Every pair there would hold a column
 * out past a box it was never beside: with done items hidden, a wide row at the bottom kept the whole column
 * above it away from the area to its left, leaving a gap the width of what was hidden. Boxes that were beside
 * each other still never swap, so the arrangement reads as the full map's, closed up. Nothing drawn this way is
 * remembered, so switching the filter off still restores the full map exactly.
 */
export type Order = "every-pair" | "neighbours";
const extentOf = (axis: Axis): "width" | "height" => (axis === "x" ? "width" : "height");
const across = (axis: Axis): Axis => (axis === "x" ? "y" : "x");

/** Closer than `gap` on this axis - which, on both axes at once, is an overlap. */
const crowded = (a: Placed, b: Placed, axis: Axis, gap: Gap): boolean =>
  a[axis] + a[extentOf(axis)] + gap[axis] > b[axis] && b[axis] + b[extentOf(axis)] + gap[axis] > a[axis];

/**
 * Lay a set of sibling boxes out with a memory (`VIEW-23.1`): remembered boxes start where they were, new ones
 * are seeded beside what they belong to, overlaps are pushed apart and the result is compacted - and neither of
 * the last two steps can reverse the left/right or above/below order of any pair, which is the property the
 * whole thing exists for. With nothing remembered at all, `fresh` supplies the starting frame (the layout a
 * first open or a reset shows), and it is tidied the same way.
 *
 * `spread` is `packWidth`'s, and sets the row width past which a new box starts a new row instead of joining
 * the end of its predecessor's.
 */
function arrange(
  boxes: Arranged[],
  remembered: (id: string) => { x: number; y: number } | undefined,
  gap: Gap,
  spread: number,
  fresh: () => Map<string, Placement>,
  newcomers: "after-previous" | "best-fit" = "after-previous",
  order: Order = "every-pair",
): Map<string, Placement> {
  const known = boxes.some((box) => remembered(box.id) !== undefined);
  const start = known ? null : fresh();
  const placed = new Map<string, Placed>();
  for (const box of boxes) {
    const at = start ? start.get(box.id) : remembered(box.id);
    if (at) placed.set(box.id, { id: box.id, x: snap(at.x), y: snap(at.y), width: box.width, height: box.height });
  }

  // Seed the newcomers, in list order so a run of new siblings lines up behind one another.
  const fresher = new Set<string>();
  const budget = packWidth(boxes, gap, spread);
  boxes.forEach((box, index) => {
    if (placed.has(box.id)) return;
    fresher.add(box.id);
    const at = newcomers === "best-fit" ? bestFit(box, placed, gap, budget) : seed(box, boxes.slice(0, index), placed, gap, budget);
    placed.set(box.id, { id: box.id, x: snapUp(at.x), y: snapUp(at.y), width: box.width, height: box.height });
  });

  const all = [...placed.values()];
  pushApart(all, gap, fresher);
  compact(all, gap, order);
  return new Map(all.map(({ id, ...placement }) => [id, placement]));
}

/** Where a box nobody has placed before goes: just right of its rightmost dependency, so a link points forward
 *  and stays short; otherwise just after the sibling listed before it (the end of the list, for a new ref); and
 *  when that row is already full, the start of a new row along the bottom. */
function seed(box: Arranged, before: Arranged[], placed: Map<string, Placed>, gap: Gap, budget: number): { x: number; y: number } {
  const deps = box.deps.flatMap((dep) => placed.get(dep) ?? []);
  if (deps.length > 0) {
    const rightmost = deps.reduce((best, dep) => (dep.x + dep.width > best.x + best.width ? dep : best));
    return { x: rightmost.x + rightmost.width + gap.x, y: rightmost.y };
  }
  const previous = [...before].reverse().flatMap((sibling) => placed.get(sibling.id) ?? [])[0];
  if (previous && previous.x + previous.width + gap.x + box.width <= budget) return { x: previous.x + previous.width + gap.x, y: previous.y };
  const bottom = Math.max(-gap.y, ...[...placed.values()].map((other) => other.y + other.height));
  return { x: 0, y: bottom + gap.y };
}

/**
 * Where a new box fits with the least growth of the whole, for siblings whose order carries no meaning for a
 * newcomer (the area boxes: a new area has no neighbours yet to be found beside). It takes a free spot - beside
 * or below some box already placed - rather than pushing anything, so placing it moves nothing else. Among the
 * spots that fit, the one whose bounding box is smallest wins, with anything past `budget` wide penalised so
 * the map keeps its landscape shape; ties go to the highest, then leftmost.
 */
function bestFit(box: Arranged, placed: Map<string, Placed>, gap: Gap, budget: number): { x: number; y: number } {
  const others = [...placed.values()];
  const right = Math.max(0, ...others.map((other) => other.x + other.width));
  const bottom = Math.max(0, ...others.map((other) => other.y + other.height));
  const candidates = [{ x: 0, y: 0 }, ...others.flatMap((other) => [
    { x: other.x + other.width + gap.x, y: other.y },
    { x: other.x, y: other.y + other.height + gap.y },
  ])];
  let best: { x: number; y: number; score: number } | null = null;
  for (const spot of candidates) {
    const probe = { id: box.id, ...spot, width: box.width, height: box.height };
    if (others.some((other) => crowded(probe, other, "x", gap) && crowded(probe, other, "y", gap))) continue;
    const width = Math.max(right, spot.x + box.width);
    const height = Math.max(bottom, spot.y + box.height);
    const score = width * height * (width > budget ? 4 : 1);
    if (best === null || score < best.score || (score === best.score && (spot.y < best.y || (spot.y === best.y && spot.x < best.x)))) {
      best = { ...spot, score };
    }
  }
  return best ?? { x: 0, y: bottom + gap.y };
}

/**
 * Resolve every overlap by **shifting a half-plane**: pick the axis the overlapping pair sits apart on, and move the box
 * further along it - with everything at or beyond it on that axis - by just enough. Everything shifted moves by
 * the same amount and everything else stays, so no pair's order on either axis can reverse, and a shift only
 * ever widens the space between the two sides, so it cannot create a new overlap. Each round clears at least
 * one pair, which bounds the loop.
 *
 * When the pair is level on that axis, the newcomer is the one that stays, so a new box claims the spot it was
 * seeded into and the existing ones make room - insertion, rather than the newcomer being shunted to the end.
 */
function pushApart(boxes: Placed[], gap: Gap, fresher: Set<string>): void {
  for (let round = 0; round <= boxes.length * boxes.length; round++) {
    let pair: [Placed, Placed] | null = null;
    search: for (let a = 0; a < boxes.length; a++) {
      for (let b = a + 1; b < boxes.length; b++) {
        if (crowded(boxes[a]!, boxes[b]!, "x", gap) && crowded(boxes[a]!, boxes[b]!, "y", gap)) {
          pair = [boxes[a]!, boxes[b]!];
          break search;
        }
      }
    }
    if (pair === null) return;
    const [a, b] = pair;
    const plan = (axis: Axis) => {
      const aFirst = a[axis] < b[axis] || (a[axis] === b[axis] && (fresher.has(a.id) || !fresher.has(b.id)));
      const [stays, moves] = aFirst ? [a, b] : [b, a];
      return { axis, stays, moves, by: snapUp(stays[axis] + stays[extentOf(axis)] + gap[axis] - moves[axis]) };
    };
    // Push along the axis they overlap *less* on, as a share of their size: a pair overlapping slightly
    // side to side and almost entirely top to bottom is a pair sitting side by side, so it is pushed sideways.
    // The cheaper push is the wrong test: a box grown wider into its neighbour would drop below it instead
    // whenever it happened to sit a pixel lower, turning "beside" into "under".
    const share = (axis: Axis) =>
      (Math.min(a[axis] + a[extentOf(axis)], b[axis] + b[extentOf(axis)]) + gap[axis] - Math.max(a[axis], b[axis])) /
      (Math.min(a[extentOf(axis)], b[extentOf(axis)]) + gap[axis]);
    const { axis, stays, moves, by } = share("x") <= share("y") ? plan("x") : plan("y");
    const line = moves[axis];
    for (const box of boxes) if (box !== stays && box[axis] >= line) box[axis] += by;
  }
}

/**
 * Slide everything toward the origin, one axis at a time, as far as two rules allow: a box keeps `gap` from any
 * box beside it on the other axis, and (`every-pair`, see `Order`) it never passes a box that was before it on this axis (and stays strictly
 * after one it was strictly after - by a grid step - so a pair cannot reverse over two runs by way of a tie). Every
 * position lands on the grid, rounding up so a gap is never short. Repeated until
 * nothing moves, which is what makes running the layout again on its own output a no-op: each pass only ever
 * lowers a coordinate, so it settles.
 */
function compact(boxes: Placed[], gap: Gap, order: Order): void {
  // Where each box started, which is the remembered layout: `neighbours` reads its rows and columns from this,
  // not from where the passes have moved things, so the pairs it keeps in order do not change as it goes.
  const origin = new Map(boxes.map((box) => [box, { ...box }]));
  for (let pass = 0; pass < 32; pass++) {
    const before = boxes.map((box) => box.x + box.y * 1e6);
    compactAxis(boxes, "x", gap, order, origin);
    compactAxis(boxes, "y", gap, order, origin);
    if (boxes.every((box, index) => box.x + box.y * 1e6 === before[index])) return;
  }
}

function compactAxis(boxes: Placed[], axis: Axis, gap: Gap, order: Order, origin: Map<Placed, Placed>): void {
  const other = across(axis);
  const sorted = [...boxes].sort((a, b) => a[axis] - b[axis]);
  const was = new Map(sorted.map((box) => [box, box[axis]]));
  const done: Placed[] = [];
  for (const box of sorted) {
    let at = 0;
    for (const earlier of done) {
      const keepsOrder = order === "every-pair" || crowded(origin.get(box)!, origin.get(earlier)!, other, gap);
      if (keepsOrder) at = Math.max(at, earlier[axis] + (was.get(earlier)! < was.get(box)! ? GRID : 0));
      if (crowded(box, earlier, other, gap)) at = Math.max(at, earlier[axis] + earlier[extentOf(axis)] + gap[axis]);
    }
    box[axis] = snapUp(at);
    done.push(box);
  }
}

/** The box that encloses a set of placed children: their extent plus the container padding (title bar on
 *  top, PAD_X either side, PAD_BOTTOM below). Children are positioned at PAD_X/PAD_TOP + placement, so this
 *  guarantees the frame always contains them. */
function boxOf(placements: Map<string, Placement>): Size {
  let right = 0;
  let bottom = 0;
  for (const placement of placements.values()) {
    right = Math.max(right, placement.x + placement.width);
    bottom = Math.max(bottom, placement.y + placement.height);
  }
  return { width: right + 2 * PAD_X, height: bottom + PAD_TOP + PAD_BOTTOM };
}

/** A built area: its name, its inner nodes (already laid out relative to the box), and the box size. */
interface BuiltArea {
  area: string;
  inner: { nodes: RoadmapNode[]; box: Size };
  size: Size;
  /** The other project this box stands in for, when it holds placeholders rather than items (`PROJ-11`). */
  foreign?: string;
  /** With `foreign`, the project's name, when the box holds that nested plan's whole graph (`VIEW-63.2`). */
  nestedName?: string;
}

/**
 * A plan nested below the one shown (`VIEW-63.2`), drawn as a box on its graph holding the nested plan's own graph.
 * Everything a graph of its own needs, since it is laid out exactly as it would be on its own page, from its own
 * layout memory; and its own nested plans, which become boxes inside its box.
 */
export interface NestedPlan {
  key: string;
  name: string;
  items: RoadmapItem[];
  colours: Record<string, string>;
  memory: LayoutMemory;
  hiddenIds: Set<string>;
  nested: NestedPlan[];
}

/**
 * A nested plan's box: its graph built as on its own page, then every node id put under the project's placeholder
 * namespace (`elsewhere:key:REF`). That is the whole trick: refs repeat across projects, and scoping every id in the
 * viewer is a large change (`VIEW-63.5`), but scoping only this graph's output is a rename at the end, and the
 * placeholder namespace is what this plan's cross-project edges already point at, so they land on the real cards.
 *
 * Its own placeholders are dropped: a link back to the plan it sits in, or to a sibling, is drawn to the real card by
 * `nestedEdges`, and one to a project that isn't loaded would duplicate a placeholder the outer graph may also draw.
 * Ids already in the namespace are a nested plan's own nested plan's, scoped one level down, and kept as they are.
 */
function nestedBox(plan: NestedPlan, colourMode: ColourMode): BuiltArea {
  // Only its visible cards, closed up from its memory as its own page draws them with a filter on (App's compact
  // pass), so the box is sized to what is drawn rather than leaving holes where the hidden (done) work would sit.
  const visible = plan.hiddenIds.size === 0 ? plan.items : plan.items.filter((item) => !plan.hiddenIds.has(item.id));
  const order: Order = visible.length === plan.items.length ? "every-pair" : "neighbours";
  const compact = buildGraph(visible, areasOf(visible), plan.colours, colourMode, { memory: plan.memory, order, nested: plan.nested });
  // Data from a full pass when anything is hidden, by id, as App's compact pass takes it: only that pass knows which
  // links lead to filtered-out work (the handle hints) and counts an area's hidden items. Positions and sizes stay
  // the compact pass's.
  const full =
    visible.length === plan.items.length
      ? null
      : new Map(
          buildGraph(plan.items, areasOf(plan.items), plan.colours, colourMode, { hiddenIds: plan.hiddenIds, memory: plan.memory, nested: plan.nested }).map(
            (node) => [node.id, node],
          ),
        );
  const built = full === null ? compact : compact.map((node) => ({ ...node, data: full.get(node.id)?.data ?? node.data }) as RoadmapNode);
  // Not its placeholders, nor its own border round its areas: the box it is drawn in is that border here.
  const kept = built.filter(
    (node) => node.type !== "ghost" && node.type !== "frame" && !(node.type === "area" && node.data.foreign === true && node.data.nested === undefined),
  );
  const prefix = ghostIdFor(plan.key, "");
  // A deeper nested plan's box and name label (`area:elsewhere:key`, `overview:elsewhere:key`) are namespaced already,
  // and keep their ids, which `endOnBoxes` ends lines on and a click reads the plan's key from.
  const namespaced = (id: string): boolean => [ELSEWHERE, areaIdFor(ELSEWHERE), overviewIdFor(ELSEWHERE)].some((prefix) => id.startsWith(prefix));
  const scoped = (id: string): string => (namespaced(id) ? id : `${prefix}${id}`);
  const boxId = foreignBoxIdFor(plan.key);
  // What is drawn, moved up and left to the box's edge: the placeholder box left out above held space in its own
  // plan's layout, often down the left side, and the box was an empty column wide there.
  const placed = boundsOf(
    kept.filter((node) => node.parentId === undefined).map((node) => ({ x: node.position.x, y: node.position.y, width: Number(node.style?.width ?? 0), height: Number(node.style?.height ?? 0) })),
  );
  const { width, height } = placed;
  const nodes = kept.map(
    (node) =>
      ({
        ...node,
        id: scoped(node.id),
        parentId: node.parentId === undefined ? boxId : scoped(node.parentId),
        position: node.parentId === undefined ? { x: PAD_X + node.position.x - placed.x, y: AREA_PAD_TOP + node.position.y - placed.y } : node.position,
        // Its layout is its own plan's, saved from its own page: a drag here would have nowhere to go.
        draggable: false,
      }) as RoadmapNode,
  );
  const size = { width: Math.max(width, ITEM_WIDTH) + PAD_X * 2, height: Math.max(height, GHOST_HEIGHT) + AREA_PAD_TOP + PAD_BOTTOM };
  return { area: foreignArea(plan.key), foreign: plan.key, nestedName: plan.name, inner: { nodes, box: size }, size };
}

/** The box around some placed boxes, or a point at the origin when there are none. */
export function boundsOf(placed: Placement[]): Placement {
  if (placed.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
  const left = Math.min(...placed.map((at) => at.x));
  const top = Math.min(...placed.map((at) => at.y));
  return { x: left, y: top, width: Math.max(...placed.map((at) => at.x + at.width)) - left, height: Math.max(...placed.map((at) => at.y + at.height)) - top };
}

/** The plan shown, as the one block its satellites are packed round. Not an id any area can have. */
const PLAN_BLOCK = "";

/**
 * Where nested plans' boxes go (`VIEW-63.2.1`): satellites around the plan shown, never packed among its areas, so
 * ticking one never moves a root area and nothing about it is remembered. Their places are derived from the plan's
 * drawn areas every time, so a box goes wherever the plan's edge has moved to.
 *
 * **Packed as areas are** (Alden, 2026-12-11, after a ring and a spiral round the plan's hull, which left a big plan
 * lopsided): the plan's bounds are one block pinned top left, and the nested plans are skyline-packed round it with
 * `packBoxes`, the packer a fresh map's areas get, to the same landscape width. So a satellite goes right of the plan
 * or below it, never above or left, and a big one is just another tile. `bestFit`, which places a new area, was tried
 * first: it grows the bounding box least each time, which for boxes of one width is always below, so it built a
 * tower. Tallest first, as `packBoxes` orders them, ties by size; each plan's place is the same on every load.
 */
function satellitePlaces(plan: Placement, boxes: { area: string; size: Size }[]): Map<string, Placement> {
  const pinned = { id: PLAN_BLOCK, width: plan.width, height: plan.height };
  const satellites = boxes.map(({ area, size }) => ({ id: area, ...size }));
  const { placements } = packBoxes(satellites, packWidth([pinned, ...satellites], AREA_GAP, AREA_SPREAD), AREA_GAP, { pinned });
  // Packed with the plan's block at the origin, then moved to where the plan really is.
  return new Map(satellites.map(({ id }) => {
    const at = placements.get(id)!;
    return [id, { ...at, x: plan.x + at.x, y: plan.y + at.y }];
  }));
}

/**
 * Lines to a nested plan's cards (`VIEW-63.2`), settled once the cards are known. A line to a card the filters hide
 * is hidden, as a line to one of this plan's own hidden cards is: the nested plan's statuses are known here, unlike a
 * placeholder's, so a line to a done item is no longer drawn just in case. A line to a card that plan doesn't have (a
 * stale ref) ends on the plan's box, since the link is real even if its card is gone. Lines that end up joining the
 * same two ends are merged, keeping the first.
 */
export function endOnBoxes(edges: Edge[], nested: NestedPlan[], hiddenIds: Set<string>): Edge[] {
  const plans = new Map<string, NestedPlan>();
  const walk = (list: NestedPlan[]): void => list.forEach((plan) => (plans.set(plan.key, plan), walk(plan.nested)));
  walk(nested);
  const filtered = (id: string): boolean => {
    if (!isElsewhere(id)) return false;
    const [, key = "", ...rest] = id.split(":");
    return plans.get(key)?.hiddenIds.has(rest.join(":")) === true;
  };
  const end = (id: string): string => {
    if (!isElsewhere(id)) return id;
    const [, key = "", ...rest] = id.split(":");
    const plan = plans.get(key);
    if (plan === undefined) return id;
    const ref = rest.join(":");
    return plan.items.some((item) => item.id === ref) ? id : foreignBoxIdFor(key);
  };
  const seen = new Set<string>();
  return edges.flatMap((edge) => {
    if (filtered(edge.source) || filtered(edge.target)) return [{ ...edge, hidden: true }];
    const [source, target] = [end(edge.source), end(edge.target)];
    if (source === edge.source && target === edge.target) return [edge];
    const pair = `${source} ${target}`;
    // A box joined to a card inside itself says nothing: the line is about crossing into the box.
    const within = (box: string, other: string) => box.startsWith(areaIdFor(ELSEWHERE)) && other.startsWith(`${areaOfId(box)}:`);
    if (source === target || within(source, target) || within(target, source) || seen.has(pair)) return [];
    seen.add(pair);
    // Hidden only by this plan's own end, as `hiddenIds` filters it: the hidden card it now skips is not the reason.
    const hidden = [source, target].some((id) => !isElsewhere(id) && !isAreaId(id) && hiddenIds.has(id));
    return [{ ...edge, id: `${edge.id}@box`, source, target, hidden }];
  });
}

/** Every project key in a nested tree, for telling a link to a drawn project from one to a project not loaded. */
const keysOf = (nested: NestedPlan[]): string[] => nested.flatMap((plan) => [plan.key, ...keysOf(plan.nested)]);

/**
 * The edges inside nested plans' boxes (`VIEW-63.2`): each plan's own edges, as `buildEdges` draws them on its page,
 * scoped as `nestedBox` scopes its nodes. A link from a nested plan to the plan shown (`rootKey`) goes to the real card
 * there, and one to another drawn nested plan to its card in its box; a link to a project not loaded is dropped with
 * its placeholder. Not lit by hover or selection: those act on the plan shown, and a nested card opens its own page.
 */
export function nestedEdges(nested: NestedPlan[], rootKey: string, colourMode: ColourMode, showMentions: boolean, drawn: Set<string> = new Set([rootKey, ...keysOf(nested)])): Edge[] {
  const root = ghostIdFor(rootKey, "");
  return nested.flatMap((plan) => {
    const prefix = ghostIdFor(plan.key, "");
    const end = (id: string): string | null => {
      if (id.startsWith(root)) return id.slice(root.length);
      if (!isElsewhere(id)) return `${prefix}${id}`;
      return drawn.has(id.split(":")[1] ?? "") ? id : null;
    };
    const own = buildEdges(plan.items, plan.colours, colourMode, { hiddenIds: plan.hiddenIds, showMentions }).flatMap((edge) => {
      const [source, target] = [end(edge.source), end(edge.target)];
      return source === null || target === null ? [] : [{ ...edge, id: `${prefix}${edge.id}`, source, target }];
    });
    return [...own, ...nestedEdges(plan.nested, rootKey, colourMode, showMentions, drawn)];
  });
}

/** Order the built areas so a dependency area precedes the areas that depend on it (a post-order over the
 *  cross-area dependency graph, driven by the incoming area order). Packed in sequence, this keeps the few
 *  cross-area links pointing forward (dependency on the left) and adjacent, rather than backwards or spanning
 *  the map. Areas with no cross-area link keep their original order. */
function orderAreasByLinkage(built: BuiltArea[], items: RoadmapItem[]): BuiltArea[] {
  const areaOf = (id: string): string => id.split("-")[0] ?? id;
  // Directed: `dependsOn[area]` is the set of areas whose tickets `area`'s tickets depend on.
  const dependsOn = new Map<string, Set<string>>();
  for (const item of items) {
    for (const dep of item.deps) {
      // A dependency in another project orders by the box its placeholder sits in, so that box lands to the
      // left of everything depending on it like any other dependency. `areaOf` alone would read `apm:DIST-1`
      // as an area called `apm:DIST` - a phantom node in the ordering graph (`PROJ-11`).
      const scope = splitScope(dep);
      const [dependency, dependent] = [scope === null ? areaOf(dep) : foreignArea(scope.project), areaOf(item.id)];
      if (dependency !== dependent) {
        const deps = dependsOn.get(dependent) ?? new Set<string>();
        deps.add(dependency);
        dependsOn.set(dependent, deps);
      }
    }
  }
  const byArea = new Map(built.map((entry) => [entry.area, entry]));
  const seen = new Set<string>();
  const order: BuiltArea[] = [];
  const emit = (area: string): void => {
    const entry = byArea.get(area);
    if (!entry || seen.has(area)) return;
    seen.add(area); // set before recursing so a dependency cycle can't loop forever
    for (const dependency of dependsOn.get(area) ?? []) emit(dependency); // dependency areas first
    order.push(entry);
  };
  for (const entry of built) emit(entry.area);
  return order;
}

/**
 * Build the React Flow graph: one box per area, tickets laid out inside by dependency flow, parent tickets
 * framing their sub-tickets (nested boxes). Every container's children - the area boxes included - are placed by
 * `arrange` from `memory`, the previous layout (`memoryOf`), so the map keeps its shape as the plan changes: a new
 * item makes room for itself and a growing box pushes its neighbours aside, and no two siblings ever swap sides.
 * With no memory (a first open, or a reset) the starting frame is the dependency flow inside a box and the
 * skyline-packed area boxes, with dependency-linked areas ordered adjacent. Dependency edges are drawn at the
 * ticket level and flow forward (dep -> dependent). `colourMode` chooses the item hue; `selectedId` drives the
 * selection glow and the lit edges.
 *
 * The layout always covers the FULL item set; filtering marks nodes `hidden` (via `hiddenIds`) rather than
 * removing them, so a filter change never re-flows the map - visible nodes keep their exact positions.
 *
 * Edges are built separately (`buildEdges`) so hover/selection restyling updates only the edge layer and
 * never has to rebuild - and repaint - a single node.
 */
/**
 * What a graph is built with beyond its items, named so a call says what each is: several were positional of the
 * same type (two `Set<string>`s side by side), which a swap would have passed through the type check unnoticed.
 */
export interface GraphOptions {
  selectedId?: string | null;
  /** Filtered out: drawn hidden, never re-flowed. */
  hiddenIds?: Set<string>;
  memory?: LayoutMemory;
  /** Collapsed areas, by key (`VIEW-34`). */
  collapsed?: Set<string>;
  order?: Order;
  /** Plans nested below this one, drawn as boxes (`VIEW-63.2`). */
  nested?: NestedPlan[];
}

export function buildGraph(
  items: RoadmapItem[],
  areas: string[],
  colours: Record<string, string>,
  colourMode: ColourMode,
  { selectedId = null, hiddenIds = new Set(), memory = {}, collapsed = new Set(), order = "every-pair", nested = [] }: GraphOptions = {},
): RoadmapNode[] {
  const visibleIds = new Set(items.map((item) => item.id));
  const depEdges = items.flatMap((item) =>
    item.deps
      .filter((dep) => visibleIds.has(dep) && !structuralEdge(dep, item.id))
      .map((dep) => ({ id: `${dep}->${item.id}`, source: dep, target: item.id })),
  );
  // Dependencies naming another project (`PROJ-11`), grouped by the placeholder they point at. Only links
  // whose *dependent* is on screen count: a placeholder with nothing pointing at it says nothing.
  const dependentsByGhost = new Map<string, string[]>();
  for (const link of foreignLinks(items)) {
    if (!visibleIds.has(link.dependent)) continue;
    dependentsByGhost.set(link.ghostId, [...(dependentsByGhost.get(link.ghostId) ?? []), link.dependent]);
  }

  // A selection marks its own card and lights its edges, and dims nothing else (VIEW-76): with the rest faded, it
  // was hard to read anything but the selection while an item was open, which is most of the time spent here.

  // A ticket carries a "hidden connection" hint on a handle when it has an edge not drawn at rest - because the
  // other end is filtered out (`hiddenIds`), or because it is a satisfied cross-group link (its source is done,
  // hidden to cut clutter and revealed on hover). Left handle = an incoming such edge, right = an outgoing one.
  const areaOf = (id: string): string => id.split("-")[0] ?? id;
  const doneIds = new Set(items.filter((item) => item.status === "done").map((item) => item.id));
  const hiddenLinkIn = new Set<string>();
  const hiddenLinkOut = new Set<string>();
  for (const edge of depEdges) {
    const filteredOut = hiddenIds.has(edge.source) || hiddenIds.has(edge.target);
    const staleHidden = areaOf(edge.source) !== areaOf(edge.target) && doneIds.has(edge.source);
    if (!filteredOut && !staleHidden) continue;
    if (!hiddenIds.has(edge.source)) hiddenLinkOut.add(edge.source);
    if (!hiddenIds.has(edge.target)) hiddenLinkIn.add(edge.target);
  }

  const hueOf = (item: RoadmapItem): string =>
    colourMode === "area" ? (colours[item.area] ?? "#94a3b8") : (STATUSES[item.status]?.colour ?? "#94a3b8");
  const nodeDataFor = (item: RoadmapItem) => ({
    item,
    colour: hueOf(item),
    statusColour: STATUSES[item.status]?.colour ?? "#94a3b8",
    selected: item.id === selectedId,
    hiddenLinkIn: hiddenLinkIn.has(item.id),
    hiddenLinkOut: hiddenLinkOut.has(item.id),
  });

  // Lay a container's children out once and emit their nodes (positions relative to the container). A child
  // that has children of its own becomes a nested ticket-box and recurses. `parentId` (without `extent`)
  // keeps children moving with their box when it is dragged, but doesn't clamp the auto-layout into overlap.
  const buildContainer = (containerId: string, siblings: RoadmapItem[]): { nodes: RoadmapNode[]; box: Size } => {
    const { placements, box } = layoutSiblings(siblings, items, memory, order);
    const nodes = siblings.flatMap((sibling): RoadmapNode[] => {
      const placement = placements.get(sibling.id)!;
      const position = { x: PAD_X + placement.x, y: padTopOf(containerId) + placement.y };
      const kids = childrenOf(items, sibling.id);
      if (kids.length > 0) {
        const inner = buildContainer(sibling.id, kids);
        const ticketBox: TicketNode = {
          id: sibling.id,
          type: "ticket",
          parentId: containerId,
          position,
          hidden: hiddenIds.has(sibling.id),
          style: { width: inner.box.width, height: inner.box.height },
          data: { ...nodeDataFor(sibling), count: kids.length },
          zIndex: 1,
        };
        return [ticketBox, ...inner.nodes];
      }
      const leaf: ItemNode = {
        id: sibling.id,
        type: "item",
        parentId: containerId,
        position,
        hidden: hiddenIds.has(sibling.id),
        style: { width: ITEM_WIDTH, height: itemHeight(sibling) },
        data: nodeDataFor(sibling),
        // z 3 (area box 0, nested ticket box 1, leaf card 3) leaves room for edges to resolve to effective z 2:
        // above nested boxes so a link reaches a node inside one, still below leaf cards so it never occludes one.
        zIndex: 3,
      };
      return [leaf];
    });
    return { nodes, box };
  };

  // Build each area's inner layout once, then pack the area boxes with the skyline packer so short areas
  // backfill the vertical gaps beside the tall ones (the areas vary a lot in height), keeping the map compact.
  const built: BuiltArea[] = areas.flatMap((area) => {
    const topTickets = items.filter((item) => item.area === area && item.parent === null);
    if (topTickets.length === 0) return [];
    if (collapsed.has(area)) return [{ area, inner: { nodes: [], box: COLLAPSED_SIZE }, size: COLLAPSED_SIZE }];
    const inner = buildContainer(areaIdFor(area), topTickets);
    // `boxOf` sizes every container for a parent item's title bar; an area's is taller.
    const size = { ...inner.box, height: inner.box.height + AREA_PAD_TOP - PAD_TOP };
    return [{ area, inner: { ...inner, box: size }, size }];
  });

  // One box per foreign project, holding a placeholder for each of its refs this plan points at. A box rather
  // than a node beside each dependent: the layout places boxes and has nowhere to put a loose node, and
  // grouping by project is also what makes the picture readable - "these four come from apm-cloud".
  // A nested plan drawn here has its own box with its real cards in (`VIEW-63.2`), which these links reach instead,
  // so its placeholders' box isn't drawn; it is still packed, below, holding its place (`VIEW-63.2.1`).
  const nestedKeys = new Set(keysOf(nested));
  const ghostAreas: BuiltArea[] = [...new Set([...dependentsByGhost.keys()].map((id) => id.split(":")[1]!))]
    .sort()
    .map((project) => {
      const refs = [...dependentsByGhost.keys()]
        .filter((id) => id.startsWith(ghostIdFor(project, "")))
        .map((id) => id.slice(ghostIdFor(project, "").length))
        .sort();
      const nodes: RoadmapNode[] = refs.map((ref, index) => {
        const ghostId = ghostIdFor(project, ref);
        return {
          id: ghostId,
          type: "ghost",
          parentId: foreignBoxIdFor(project),
          position: { x: PAD_X, y: AREA_PAD_TOP + index * (GHOST_HEIGHT + GHOST_GAP) },
          // Hidden with the last item that referenced it, matching the rule for an area box.
          hidden: (dependentsByGhost.get(ghostId) ?? []).every((id) => hiddenIds.has(id)),
          data: { project, ref },
          style: { width: ITEM_WIDTH, height: GHOST_HEIGHT },
          zIndex: 3,
        } satisfies GhostNode;
      });
      const size = {
        width: ITEM_WIDTH + PAD_X * 2,
        height: AREA_PAD_TOP + refs.length * GHOST_HEIGHT + (refs.length - 1) * GHOST_GAP + PAD_BOTTOM,
      };
      return { area: foreignArea(project), foreign: project, inner: { nodes, box: size }, size };
    });

  // The area boxes are arranged like any siblings (`VIEW-23.1`): from memory, so a growing area pushes its
  // neighbours aside instead of the map being re-packed around it. The skyline packer, ordered so linked areas
  // sit together, is only the starting frame when nothing is remembered. Only this plan's own areas and its
  // placeholder boxes are packed: a nested plan is a satellite placed around them afterwards (`VIEW-63.2.1`). The
  // placeholders' box for a plan drawn as a satellite is packed too, though not drawn, so its space is held and
  // ticking the plan moves nothing: without it, compaction closed the root's areas up into the gap it left.
  const packedAreas = orderAreasByLinkage([...ghostAreas, ...built], items);
  const areaBoxes = packedAreas.map((entry) => ({ id: entry.area, ...entry.size }));
  const placements = arrange(
    areaBoxes.map((box) => ({ ...box, deps: [] })),
    (area) => memory[areaIdFor(area)],
    AREA_GAP,
    AREA_SPREAD,
    () => packBoxes(areaBoxes, packWidth(areaBoxes, AREA_GAP, AREA_SPREAD), AREA_GAP).placements,
    "best-fit",
    order,
  );
  const drawnAreas = packedAreas.filter((entry) => entry.foreign === undefined || !nestedKeys.has(entry.foreign));
  // The satellites go round what is drawn: a held, undrawn placeholder box would stretch the plan's block out to an
  // empty corner (it can sit anywhere on the plan's edge), and one landing over that gap covers nothing.
  const drawnBoxes = drawnAreas.flatMap((entry) => placements.get(entry.area) ?? []);
  // With a nested plan ticked, the plan gets a border (`FrameNode`) a little outside its areas, and the satellites
  // are packed round the border rather than the areas, so the usual gap is kept between it and them.
  const bounds = boundsOf(drawnBoxes);
  const frame = { x: bounds.x - FRAME_PAD, y: bounds.y - FRAME_PAD, width: bounds.width + FRAME_PAD * 2, height: bounds.height + FRAME_PAD * 2 };
  const satellites = [...nested].sort((a, b) => a.key.localeCompare(b.key)).map((plan) => nestedBox(plan, colourMode));
  // Where each held placeholder box was packed, handed to `memoryOf` on the satellite drawn for its plan (or for the
  // plan that plan is nested in), since no node of its own carries it. Read off before the satellites are placed: a
  // satellite shares its id with its own plan's placeholder box, and its place overwrites that one's.
  const held = new Map(
    nested.map((plan) => {
      const keys = new Set(keysOf([plan]));
      const boxes = packedAreas.flatMap((entry) => {
        const at = entry.foreign !== undefined && keys.has(entry.foreign) ? placements.get(entry.area) : undefined;
        return at === undefined ? [] : [[areaIdFor(entry.area), { x: at.x, y: at.y }] as const];
      });
      return [foreignArea(plan.key), Object.fromEntries(boxes)] as const;
    }),
  );
  for (const [area, position] of satellitePlaces(frame, satellites)) placements.set(area, position);
  const ordered = [...drawnAreas, ...satellites];

  const nodes: RoadmapNode[] = ordered.flatMap((entry) => {
    const position = placements.get(entry.area)!;
    if (entry.foreign !== undefined) {
      const foreignBox: AreaNode = {
        id: areaIdFor(entry.area),
        type: "area",
        position: { x: position.x, y: position.y },
        hidden: entry.inner.nodes.every((node) => node.hidden === true),
        // The project's own name as the title, so the box reads as "these live in apm-cloud".
        data:
          entry.nestedName === undefined
            ? { area: entry.foreign, colour: "#64748b", count: entry.inner.nodes.length, foreign: true }
            : {
                area: entry.foreign,
                name: entry.nestedName,
                colour: "#94a3b8",
                count: entry.inner.nodes.filter((node) => node.type === "item" || node.type === "ticket").length,
                foreign: true,
                nested: entry.foreign,
                held: held.get(entry.area) ?? {},
              },
        style: { width: entry.size.width, height: entry.size.height },
        zIndex: 0,
      };
      if (entry.nestedName === undefined) return [foreignBox, ...entry.inner.nodes];
      // A satellite's place is derived from the root's edge every time (`VIEW-63.2.1`), so a drag would only snap back.
      foreignBox.draggable = false;
      // Its name as a layer above everything in it (`VIEW-63.2`), as an area's overview is.
      const label: OverviewNode = {
        id: overviewIdFor(entry.area),
        type: "overview",
        parentId: foreignBox.id,
        position: { x: 0, y: 0 },
        hidden: foreignBox.hidden,
        data: foreignBox.data,
        style: { width: entry.size.width, height: AREA_PAD_TOP },
        selectable: false,
        draggable: false,
        focusable: false,
        zIndex: 2000,
      };
      return [foreignBox, ...entry.inner.nodes, label];
    }
    const areaItems = items.filter((item) => item.area === entry.area);
    const counted = new Map<Status, number>();
    for (const item of areaItems) counted.set(item.status, (counted.get(item.status) ?? 0) + 1);
    const byStatus = (Object.keys(STATUSES) as Status[]).flatMap((status): [Status, number][] => (counted.has(status) ? [[status, counted.get(status)!]] : []));
    if (collapsed.has(entry.area)) {
      const summary: AreaNode = {
        id: collapsedNodeId(entry.area),
        type: "area",
        position: { x: position.x, y: position.y },
        hidden: areaItems.every((item) => hiddenIds.has(item.id)),
        data: {
          area: entry.area,
          colour: colours[entry.area] ?? "#94a3b8",
          count: areaItems.length,
          collapsed: { byStatus },
        },
        style: { width: COLLAPSED_SIZE.width, height: COLLAPSED_SIZE.height },
        // Above the cards' z, since it is the endpoint of edges now and must take their clicks like a card does.
        zIndex: 3,
      };
      return [summary];
    }
    const areaBox: AreaNode = {
      id: areaIdFor(entry.area),
      type: "area",
      position: { x: position.x, y: position.y },
      hidden: areaItems.every((item) => hiddenIds.has(item.id)), // hide the box only when nothing in it shows
      data: { area: entry.area, colour: colours[entry.area] ?? "#94a3b8", count: areaItems.length, byStatus },
      style: { width: entry.size.width, height: entry.size.height },
      zIndex: 0,
    };
    const overview: OverviewNode = {
      id: overviewIdFor(entry.area),
      type: "overview",
      parentId: areaBox.id,
      position: { x: 0, y: 0 },
      hidden: areaBox.hidden,
      data: areaBox.data,
      style: { width: entry.size.width, height: entry.size.height },
      selectable: false,
      draggable: false,
      focusable: false,
      // Above everything the area holds, however deep it nests.
      zIndex: 1000,
    };
    return [areaBox, ...entry.inner.nodes, overview];
  });

  if (satellites.length === 0 || drawnBoxes.length === 0) return nodes;
  const planFrame: FrameNode = {
    id: PLAN_FRAME_ID,
    type: "frame",
    position: { x: frame.x, y: frame.y },
    data: {},
    style: { width: frame.width, height: frame.height },
    selectable: false,
    draggable: false,
    focusable: false,
    zIndex: -1,
  };
  return [planFrame, ...nodes];
}

/**
 * What to remember of a layout for next time (`VIEW-23.1`): each node's position relative to its container's
 * content origin, which is how `buildGraph` reads it back. Placeholders are left out, because their box lays
 * them out as a fixed list and nothing about them is worth keeping.
 *
 * A ticked plan's box replaces the box of placeholders this plan draws for links to it, so that box isn't drawn, but
 * it is still packed where it was, and kept from the satellite's `held`: otherwise ticking a plan would drop it from
 * the committed layout, and unticking would put it back somewhere new (`VIEW-63.2.1`).
 */
export function memoryOf(nodes: RoadmapNode[]): LayoutMemory {
  const memory: LayoutMemory = {};
  // Not placeholders, which are a fixed list, nor overviews, which sit wherever their area does, nor the plan's border,
  // drawn round its areas each time.
  // Nor a nested plan's cards (`VIEW-63.2`), whose layout is their own plan's, nor its box, a satellite placed around
  // this plan every time (`VIEW-63.2.1`): ticking one is a view choice kept in this browser, never the committed layout.
  for (const node of nodes) {
    if (node.type === "ghost" || node.type === "overview" || node.type === "frame" || isElsewhere(node.id)) continue;
    if (node.type === "area" && node.data.nested !== undefined) {
      for (const [id, at] of Object.entries(node.data.held ?? {})) memory[id] = remembered(undefined, at);
      continue;
    }
    memory[node.id] = remembered(node.parentId, node.position);
  }
  return memory;
}

/** A node's position as the memory holds it: relative to its container's content origin, inside the padding
 *  React Flow's own position includes. Also how a drag is recorded, so a dropped node becomes its new place. */
export const remembered = (parentId: string | undefined, position: { x: number; y: number }): { x: number; y: number } =>
  parentId ? { x: snap(position.x - PAD_X), y: snap(position.y - padTopOf(parentId)) } : { x: snap(position.x), y: snap(position.y) };

/** What lines are drawn with beyond the items, named for the same reason as `GraphOptions`: three ids side by side. */
export interface EdgeOptions {
  selectedId?: string | null;
  hoveredId?: string | null;
  hoveredEdgeId?: string | null;
  hiddenIds?: Set<string>;
  collapsed?: Set<string>;
  showMentions?: boolean;
}

/**
 * Build the dependency edges as a layer independent of the node layout, so hover and selection restyle them
 * (via `setEdges` alone) without rebuilding - or repainting - a single node.
 *
 * Every edge sits at z-index -1, which resolves to effective z 2 (React Flow adds the endpoint cards' z of 3):
 * above the area-box backgrounds (z 0) and nested ticket boxes (z 1) - so the line stays visible in the gaps
 * and reaches a node sitting inside a nested box - but below every leaf card (z 3) so it never occludes a
 * ticket. A cross-area edge is additionally de-emphasised - thinner, fainter,
 * and dashed (so it reads at a glance as a link that does not apply inside the group) - since it cannot route
 * cleanly between separate boxes. An edge is "lit" (full colour) when selected,
 * when either of its endpoint tickets is hovered, or when the edge itself is hovered - so a connection surfaces
 * from its own nodes or line, not from the surrounding box. Selecting also dims the edges it does not touch;
 * hovering only brightens, to stay calm. (Lit edges stay behind the cards too - they brighten in place.)
 *
 * A satisfied cross-group link - one that crosses groups and whose source is already `done` - is hidden at rest
 * (its dependency is met, so it is just clutter) and revealed only when lit. The endpoints still flag it with a
 * handle hint (see `buildGraph`), so you can tell there is something to hover for.
 */
export function buildEdges(
  items: RoadmapItem[],
  colours: Record<string, string>,
  colourMode: ColourMode,
  { selectedId = null, hoveredId = null, hoveredEdgeId = null, hiddenIds = new Set(), collapsed = new Set(), showMentions = false }: EdgeOptions = {},
): Edge[] {
  const visibleIds = new Set(items.map((item) => item.id));
  // Where an edge ends when its item's area is collapsed (`VIEW-34`): on the area's summary box instead.
  const endOf = (id: string): string => (collapsed.has(id.split("-")[0] ?? id) ? collapsedNodeId(id.split("-")[0] ?? id) : id);
  const doneIds = new Set(items.filter((item) => item.status === "done").map((item) => item.id));
  const areaOf = (id: string): string => id.split("-")[0] ?? id;
  const hueOf = (item: RoadmapItem): string =>
    colourMode === "area" ? (colours[item.area] ?? "#94a3b8") : (STATUSES[item.status]?.colour ?? "#94a3b8");

  // An edge to another project's placeholder (`PROJ-11`). Dashed like any cross-group link, and **never
  // hidden as satisfied**: this graph has no idea whether the other project's item is done, and hiding it
  // would be a claim we cannot make. Muted rather than area-coloured, since it belongs to no area here.
  const ghostEdges: Edge[] = foreignLinks(items)
    .filter((link) => visibleIds.has(link.dependent))
    .map((link) => {
      const id = `${link.ghostId}->${link.dependent}`;
      const selectedEnd = selectedId === link.ghostId || selectedId === link.dependent;
      const hoveredEnd = hoveredId != null && (link.ghostId === hoveredId || link.dependent === hoveredId);
      const lit = selectedEnd || hoveredEnd || id === hoveredEdgeId;
      const filteredHidden = hiddenIds.has(link.dependent);
      return {
        id,
        source: link.ghostId,
        target: endOf(link.dependent),
        type: "smoothstep",
        pathOptions: { borderRadius: 12 },
        hidden: filteredHidden && !hoveredEnd,
        animated: selectedEnd,
        zIndex: -1,
        style: {
          stroke: lit ? EDGE_LIT : EDGE_REST,
          strokeWidth: lit ? 2.5 : 1.2,
          strokeDasharray: "6 5",
          opacity: lit ? 1 : 0.4, // a selection lights its own edges, and leaves the rest as they were (VIEW-76)
        },
      };
    });

  const withinPlan = items.flatMap((item) =>
    item.deps
      .filter((dep) => visibleIds.has(dep) && !structuralEdge(dep, item.id))
      .map((dep) => {
        const id = `${dep}->${item.id}`;
        const selectedEnd = selectedId === dep || selectedId === item.id;
        const hoveredEnd = hoveredId != null && (dep === hoveredId || item.id === hoveredId);
        const crossArea = areaOf(dep) !== areaOf(item.id);
        const lit = selectedEnd || hoveredEnd || id === hoveredEdgeId;
        const staleHidden = crossArea && doneIds.has(dep); // satisfied cross-group link: hide until lit
        const filteredHidden = hiddenIds.has(dep) || hiddenIds.has(item.id);
        // Hovering a filtered-out node's still-visible neighbour previews the hidden node as a ghost (App), so
        // reveal its edge too.
        const ghostRevealed = hoveredEnd && filteredHidden;
        return {
          id,
          source: dep,
          target: item.id,
          type: "smoothstep",
          pathOptions: { borderRadius: 12 },
          hidden: (filteredHidden && !ghostRevealed) || (staleHidden && !lit),
          animated: selectedEnd,
          zIndex: -1, // -> effective z 2: above box backgrounds (0) and nested boxes (1), below leaf cards (3)
          style: {
            stroke: lit ? hueOf(item) : EDGE_REST,
            strokeWidth: lit ? 2.5 : crossArea ? 1.2 : 1.5,
            // Solid, so a dependency never reads as a mention's dotted line; a cross-group one is told apart by being
            // thinner and fainter instead.
            opacity: lit ? 1 : crossArea ? 0.4 : 0.6,
          },
        };
      }),
  );

  // Mentions (`CTX-18.1`): an item's text naming another, a link rather than an order, so hidden unless asked for, as
  // done items are, and lit by a selection or hover at either end so an open item still shows what it names. Dotted
  // and thin, so a dependency (which says what waits on what) still reads first; and not drawn where a drawn dependency
  // already joins the two, either way round (smoothstep paths between one pair of cards draw on top of each other
  // whichever end they start from), nor to another project, whose placeholders are for dependencies. Drawn, not merely
  // declared: a satisfied cross-group dependency is hidden until lit, and counting it would leave the pair joined by
  // nothing at all with mentions on. Lighting an end shows that dependency and drops the mention, one line for the other
  // on the same path.
  const drawnPairs = new Set(withinPlan.filter((edge) => !edge.hidden).flatMap((edge) => [`${edge.source} ${edge.target}`, `${edge.target} ${edge.source}`]));
  const mentionEdges: Edge[] = items.flatMap((item) =>
    (item.mentions ?? [])
      .filter((target) => visibleIds.has(target) && !structuralEdge(target, item.id) && !drawnPairs.has(`${item.id} ${target}`))
      .map((target) => {
        const id = `${item.id}~>${target}`;
        const lit = selectedId === item.id || selectedId === target || (hoveredId != null && (item.id === hoveredId || target === hoveredId)) || id === hoveredEdgeId;
        return {
          id,
          source: item.id,
          target,
          type: "smoothstep",
          pathOptions: { borderRadius: 12 },
          hidden: hiddenIds.has(item.id) || hiddenIds.has(target) || (!showMentions && !lit),
          zIndex: -1,
          style: { stroke: lit ? hueOf(item) : EDGE_REST, strokeWidth: lit ? 1.8 : 1, strokeDasharray: "2 4", opacity: lit ? 0.75 : 0.3 },
        };
      }),
  );

  // Merged apart, so a summary line's count is of one kind: mixed in, the hidden mentions between two collapsed areas
  // would swell the number on the dependency line with the toggle off. Merging apart loses the item-level rule above,
  // though, so the same rule is applied again to the merged lines: a mention line is dropped where a shown dependency
  // line joins the same two boxes, either way round, for the same overlap, and a box-to-box dependency hidden as all
  // satisfied takes no mention with it, as an item's does not. Only once collapsed, which leaves the uncollapsed graph
  // exactly as the rule above draws it.
  const any = collapsed.size > 0;
  const depLines = aggregate(withinPlan, endOf, any);
  const joined = new Set(depLines.filter((edge) => !edge.hidden).flatMap((edge) => [`${edge.source} ${edge.target}`, `${edge.target} ${edge.source}`]));
  const mentionLines = aggregate(mentionEdges, endOf, any, "~>").filter((edge) => !any || !joined.has(`${edge.source} ${edge.target}`));
  return [...depLines, ...mentionLines, ...ghostEdges.filter((edge, index, all) => all.findIndex((other) => other.source === edge.source && other.target === edge.target) === index)];
}

/**
 * Reroute edges into collapsed areas onto their summary boxes, merging the ones that now join the same two nodes
 * so a collapsed area is one line per neighbour rather than a hairball hub (`VIEW-34`'s first open question). A
 * merged line is hidden only when every edge in it would be, lit when any is, and labelled with how many it holds.
 * An edge inside one collapsed area joins the box to itself and is dropped. `arrow` joins the ends in a merged id, so
 * each kind of edge merged in its own call keeps ids apart from the other's.
 */
function aggregate(edges: Edge[], endOf: (id: string) => string, any: boolean, arrow = "->"): Edge[] {
  if (!any) return edges;
  const merged = new Map<string, { edge: Edge; count: number; allHidden: boolean }>();
  for (const edge of edges) {
    const [source, target] = [endOf(edge.source), endOf(edge.target)];
    if (source === target) continue;
    const key = `${source}${arrow}${target}`;
    const lit = (edge.style?.opacity ?? 0) === 1;
    const existing = merged.get(key);
    if (existing === undefined) {
      merged.set(key, { edge: { ...edge, id: key, source, target }, count: 1, allHidden: edge.hidden === true });
      continue;
    }
    existing.count += 1;
    existing.allHidden &&= edge.hidden === true;
    if (lit) existing.edge = { ...edge, id: key, source, target };
  }
  return [...merged.values()].map(({ edge, count, allHidden }) => ({
    ...edge,
    hidden: allHidden,
    ...(count > 1 ? { label: String(count), labelBgPadding: [4, 2] as [number, number], labelBgBorderRadius: 4, labelStyle: { fill: "#dce3ec", fontSize: 11 }, labelBgStyle: { fill: "#1e2836" } } : {}),
  }));
}

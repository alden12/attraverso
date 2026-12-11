import { STATUSES } from "../scripts/tickets";
import { TITLE_LINE, titleLines, type RoadmapNode } from "./graph";

/**
 * An area's cards as one cheap picture, for when the graph is zoomed out too far to read them (`VIEW-78`).
 *
 * **Why a picture.** Every card is a React node with a DOM subtree, and React Flow keeps one per card. Measured on this
 * repo's three plans with done items shown (344 nodes) and the CPU slowed 4x (2026-12-05): every zoom step in the fade
 * band cost ~35ms of style recalc, because the fade's CSS variables are inherited by every element of every card, and
 * every step that brought cards back on screen added 30 to 140ms of script mounting them. Far out, a card's text is a
 * pixel or two high, so what it shows is its shape, its colour and where it sits; an SVG of a rectangle per card says
 * the same with one node per area. Zoomed back in past the swap, the real cards return, and culling
 * (`onlyRenderVisibleElements`) mounts only the ones on screen.
 *
 * **Drawn like the cards, so the swap is hard to see.** Each card keeps its laid-out place and size, its rail in the
 * card's colour, a short bar where its ref is, and a grey bar per line of title (struck-through titles fainter), at the
 * opacity the cards had faded to. A parent ticket's box is its frame and title bar. No lines: see `picturesOf`.
 *
 * **The selected item is marked** (#208's review, Alden 2026-12-11): an item picked from Next or search while far out
 * is centred, but its card is hidden behind the picture, so the picture draws it filled in its area's colour with a
 * wide halo, which reads at any zoom where a card's 1px selected border would not. The selection is already on each
 * node's data, so it comes with the nodes; a pick rebuilds only the pictures, never the layout.
 *
 * Pure, from the nodes as laid out, so it follows whatever the layout, a filter or a drag did to them.
 */

/** One card as drawn: its place in the area and size, its area's colour, how many lines its title wraps to, whether
 *  its status strikes the title through, and whether it is the selected item. */
export interface PictureCard {
  x: number;
  y: number;
  width: number;
  height: number;
  colour: string;
  lines: number;
  strike: boolean;
  selected: boolean;
}
export interface PictureBox {
  x: number;
  y: number;
  width: number;
  height: number;
  colour: string;
  selected: boolean;
}
export interface Picture {
  width: number;
  height: number;
  cards: PictureCard[];
  boxes: PictureBox[];
}

/** A node's size, the laid-out one first: a card culled off screen has never been measured, but the layout always
 *  sets its `style` size. Also the canvas's fallback for a card it centres on that has never been measured. */
export const sizeOf = (node: RoadmapNode): { width: number; height: number } => ({
  width: Number(node.style?.width ?? node.width ?? node.measured?.width ?? 0),
  height: Number(node.style?.height ?? node.height ?? node.measured?.height ?? 0),
});

/**
 * Every open area's picture, keyed by the area node's id: the visible cards and parent boxes inside it, placed relative
 * to it. A card goes to its nearest area, so a nested plan's cards are drawn by that plan's own areas rather than by
 * the box framing the plan. An area with nothing visible inside gets no picture.
 *
 * No lines between its cards: at the zoom a picture is drawn they were under half a pixel wide, a haze rather than
 * links (#208's review). The selected item's lines are still drawn far out, by the graph (`graph--far` in styles.css).
 */
export function picturesOf(nodes: RoadmapNode[]): Map<string, Picture> {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  // The nearest area above a node, and the node's place relative to it, found by walking up its parents.
  const placed = new Map<string, { area: string; x: number; y: number }>();
  const place = (node: RoadmapNode): { area: string; x: number; y: number } | undefined => {
    const known = placed.get(node.id);
    if (known !== undefined) return known;
    const parent = node.parentId === undefined ? undefined : byId.get(node.parentId);
    if (parent === undefined) return undefined;
    const spot =
      parent.type === "area"
        ? { area: parent.id, x: node.position.x, y: node.position.y }
        : (() => {
            const up = place(parent);
            return up === undefined ? undefined : { area: up.area, x: up.x + node.position.x, y: up.y + node.position.y };
          })();
    if (spot !== undefined) placed.set(node.id, spot);
    return spot;
  };

  const pictures = new Map<string, Picture>();
  const pictureFor = (area: string): Picture => {
    let picture = pictures.get(area);
    if (picture === undefined) {
      const { width, height } = sizeOf(byId.get(area)!);
      picture = { width, height, cards: [], boxes: [] };
      pictures.set(area, picture);
    }
    return picture;
  };

  for (const node of nodes) {
    if (node.hidden === true || (node.type !== "item" && node.type !== "ticket")) continue;
    const spot = place(node);
    if (spot === undefined) continue;
    const { width, height } = sizeOf(node);
    if (node.type === "ticket") {
      pictureFor(spot.area).boxes.push({ x: spot.x, y: spot.y, width, height, colour: node.data.colour, selected: node.data.selected });
      continue;
    }
    const { item, colour } = node.data;
    const card = { x: spot.x, y: spot.y, width, height, colour, lines: titleLines(item.title), strike: STATUSES[item.status]?.strike ?? false, selected: node.data.selected };
    pictureFor(spot.area).cards.push(card);
  }

  return pictures;
}

/**
 * The colours of a card, as `styles.css` draws one (`--panel`, `--line`, `--text`): an image can't read the
 * page's CSS variables, so they are written in, and `styles.css` says beside them that they are copied here.
 */
export const PANEL = "#131922";
export const LINE = "#232c38";
export const TEXT = "#dce3ec";

/**
 * Where a card's parts sit, from `styles.css`'s `.item-node` (radius 9, a 4px rail, 8px by 11px of padding) and
 * `.ticket-box` (radius 10), kept in step by `picture.test.ts`, which reads them from the stylesheet: the ref bar and the title's first line sit where the ref row's and the title's text do,
 * and each further line is the layout's own `TITLE_LINE` down.
 */
export const CARD_RADIUS = 9;
export const RAIL = 4;
export const CARD_PADDING_X = 11;
const CARD_INSET = RAIL + CARD_PADDING_X; // the rail and the body's side padding, where the text starts
const REF_TOP = 11;
const TITLE_TOP = 28;
export const BOX_RADIUS = 10;
const BOX_INSET = 14; // the ticket box's title text, from its top left
const BOX_TITLE_MAX = 150;

/** The selected item's mark, in layout units, so drawn far out at a tenth of its size it still shows: a border several
 *  times a card's, and a soft halo around it wider still. */
const SELECTED_STROKE = 6;
const HALO = 28;

/** The soft ring drawn under a selected card or box, in its colour. */
const halo = (shape: { x: number; y: number; width: number; height: number; colour: string }, radius: number): string =>
  `<rect x="${n(shape.x)}" y="${n(shape.y)}" width="${n(shape.width)}" height="${n(shape.height)}" rx="${radius}" fill="none" stroke="${colour(shape.colour)}" stroke-width="${HALO}" opacity="0.35"/>`;

/** Short enough for an attribute; a picture's numbers are layout positions, so whole pixels lose nothing. */
const n = (value: number): string => String(Math.round(value * 10) / 10);
/** A colour as an attribute, escaped though it only ever comes from the plan's palette. */
const colour = (value: string): string => value.replace(/[^#\w(),.% -]/g, "");

/**
 * A picture as an SVG document, drawn like the cards (see `picturesOf`): each card's frame and rail, a bar for its ref
 * and one per line of title, and a parent ticket's frame and title bar.
 */
export function pictureSvg(picture: Picture): string {
  const parts: string[] = [];
  for (const box of picture.boxes) {
    if (box.selected) parts.push(halo(box, BOX_RADIUS));
    parts.push(`<rect x="${n(box.x)}" y="${n(box.y)}" width="${n(box.width)}" height="${n(box.height)}" rx="${BOX_RADIUS}" fill="${PANEL}" fill-opacity="0.55" stroke="${LINE}"/>`);
    parts.push(`<rect x="${n(box.x + BOX_INSET)}" y="${n(box.y + BOX_INSET)}" width="${n(Math.min(BOX_TITLE_MAX, box.width - 2 * BOX_INSET))}" height="9" rx="4" fill="${colour(box.colour)}" opacity="0.7"/>`);
  }
  for (const card of picture.cards) {
    if (card.selected) parts.push(halo(card, CARD_RADIUS));
    parts.push(`<rect x="${n(card.x)}" y="${n(card.y)}" width="${n(card.width)}" height="${n(card.height)}" rx="${CARD_RADIUS}" fill="${card.selected ? colour(card.colour) : PANEL}" fill-opacity="${card.selected ? 0.45 : 1}" stroke="${card.selected ? colour(card.colour) : LINE}" stroke-width="${card.selected ? SELECTED_STROKE : 1}"/>`);
    parts.push(`<rect x="${n(card.x + 0.5)}" y="${n(card.y + 0.5)}" width="${RAIL}" height="${n(card.height - 1)}" fill="${colour(card.colour)}"/>`);
    parts.push(`<rect x="${n(card.x + CARD_INSET)}" y="${n(card.y + REF_TOP)}" width="46" height="8" rx="3" fill="${colour(card.colour)}" opacity="0.85"/>`);
    for (let line = 0; line < card.lines; line++) {
      const width = (card.width - 2 * CARD_INSET) * (line === card.lines - 1 ? 0.6 : 0.92);
      parts.push(`<rect x="${n(card.x + CARD_INSET)}" y="${n(card.y + TITLE_TOP + line * TITLE_LINE)}" width="${n(width)}" height="9" rx="3" fill="${TEXT}" opacity="${card.strike ? 0.16 : 0.32}"/>`);
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${n(picture.width)}" height="${n(picture.height)}" viewBox="0 0 ${n(picture.width)} ${n(picture.height)}">${parts.join("")}</svg>`;
}

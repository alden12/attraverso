import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { RoadmapItem } from "../scripts/tickets";
import type { RoadmapNode } from "./graph";
import { BOX_RADIUS, CARD_PADDING_X, CARD_RADIUS, LINE, PANEL, RAIL, TEXT, pictureSvg, picturesOf } from "./picture";

const item = (id: string, deps: string[] = [], status: RoadmapItem["status"] = "to-do"): RoadmapItem => ({
  id,
  area: id.split("-")[0]!,
  status,
  title: `Item ${id}`,
  deps,
  parent: null,
});
const area = (id: string, width = 600, height = 400): RoadmapNode =>
  ({ id, type: "area", position: { x: 1000, y: 1000 }, style: { width, height }, data: { area: id.slice(5), colour: "#f00", count: 0 } }) as RoadmapNode;
const card = (id: string, parentId: string, x: number, y: number, extra: Partial<RoadmapItem> & { hidden?: boolean } = {}): RoadmapNode =>
  ({
    id,
    type: "item",
    parentId,
    position: { x, y },
    hidden: extra.hidden ?? false,
    style: { width: 212, height: 62 },
    data: { item: { ...item(id), ...extra }, colour: "#0f0", statusColour: "#0f0", selected: false, hiddenLinkIn: false, hiddenLinkOut: false },
  }) as RoadmapNode;
const box = (id: string, parentId: string, x: number, y: number): RoadmapNode =>
  ({
    id,
    type: "ticket",
    parentId,
    position: { x, y },
    style: { width: 300, height: 200 },
    data: { item: item(id), colour: "#00f", statusColour: "#00f", count: 1, selected: false, hiddenLinkIn: false, hiddenLinkOut: false },
  }) as RoadmapNode;

describe("picturesOf (VIEW-78)", () => {
  it("places each visible card relative to its area, through any parent boxes, and skips hidden ones", () => {
    const pictures = picturesOf([
      area("area:A"),
      card("A-1", "area:A", 20, 40),
      box("A-2", "area:A", 100, 100),
      card("A-2.1", "A-2", 10, 30),
      card("A-3", "area:A", 300, 40, { hidden: true }),
    ]);
    const picture = pictures.get("area:A")!;
    expect(picture.width).toBe(600);
    expect(picture.cards.map(({ x, y }) => [x, y])).toEqual([
      [20, 40],
      [110, 130],
    ]);
    expect(picture.boxes).toEqual([{ x: 100, y: 100, width: 300, height: 200, colour: "#00f", selected: false }]);
  });

  it("gives an area with nothing visible no picture", () => {
    expect(picturesOf([area("area:A"), card("A-1", "area:A", 0, 0, { hidden: true })]).size).toBe(0);
  });

  it("counts a card's title lines and marks a struck-through one", () => {
    const [done] = picturesOf([area("area:A"), card("A-1", "area:A", 0, 0, { status: "done" })]).get("area:A")!.cards;
    expect(done).toMatchObject({ lines: 1, strike: true });
  });
});

describe("pictureSvg (VIEW-78)", () => {
  it("is one SVG document of the area's size, a frame per card and per box, and no lines, even between its cards", () => {
    const picture = picturesOf([area("area:A"), card("A-1", "area:A", 0, 0), card("A-2", "area:A", 300, 0, { deps: ["A-1"] }), box("A-3", "area:A", 0, 200)]).get("area:A")!;
    const svg = pictureSvg(picture);
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" width="600" height="400" viewBox="0 0 600 400">/);
    expect(svg).not.toContain("<path");
    expect(svg.match(/rx="9"/g)).toHaveLength(2); // the two cards' frames
    expect(svg.match(/rx="10"/g)).toHaveLength(1); // the box's frame
  });

  it("keeps a colour from breaking out of its attribute", () => {
    const picture = { width: 10, height: 10, cards: [], boxes: [{ x: 0, y: 0, width: 5, height: 5, colour: '#fff"/><script>', selected: false }] };
    expect(pictureSvg(picture)).not.toContain("<script>");
  });

  it("marks the selected item, so one picked while far out can be found (#208's review)", () => {
    const picked = card("A-2", "area:A", 300, 0);
    (picked.data as { selected: boolean }).selected = true;
    const picture = picturesOf([area("area:A"), card("A-1", "area:A", 0, 0), picked]).get("area:A")!;
    expect(picture.cards.map((drawn) => drawn.selected)).toEqual([false, true]);
    const svg = pictureSvg(picture);
    // A halo and a filled, thick-bordered card for the picked one, in its colour; the other card is drawn as before.
    expect(svg).toContain('stroke-width="28"');
    expect(svg.match(/fill="#0f0" fill-opacity="0.45"/g)).toHaveLength(1);
  });
});

// The picture copies a card's shape and colours from the stylesheet, since an image can't read the page's CSS; this
// reads them back from it, so a restyled card fails here rather than drawing far out as it used to look.
describe("the picture's copy of the stylesheet", () => {
  const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
  /** A declaration's value in the first rule for `selector`, exactly as written. */
  const declared = (selector: string, property: string): string | undefined => {
    const rule = css.match(new RegExp(`(?:^|\\n)${selector.replace(/[.]/g, "\\.")} \\{([^}]*)\\}`))?.[1] ?? "";
    return rule.match(new RegExp(`(?:^|[;\\s])${property}:\\s*([^;]+);`))?.[1]?.trim();
  };

  it("draws a card's corners, rail and padding as styles.css does", () => {
    expect(declared(".item-node", "border-radius")).toBe(`${CARD_RADIUS}px`);
    expect(declared(".item-node__rail", "width")).toBe(`${RAIL}px`);
    expect(declared(".item-node__body", "padding")).toBe(`8px ${CARD_PADDING_X}px`);
    expect(declared(".ticket-box", "border-radius")).toBe(`${BOX_RADIUS}px`);
  });

  it("paints in the page's colours", () => {
    expect(declared(":root", "--panel")).toBe(PANEL);
    expect(declared(":root", "--line")).toBe(LINE);
    expect(declared(":root", "--text")).toBe(TEXT);
  });
});

import { describe, expect, it } from "vitest";
import type { RoadmapItem } from "../scripts/tickets";
import { areaColours, boundsOf, buildEdges, buildGraph, elsewhereProjectOf, endOnBoxes, scopedRefOf, filteredOut, memoryOf, nestedEdges, PLAN_FRAME_ID, titleLines, type LayoutMemory, type NestedPlan, type RoadmapNode } from "./graph";

const item = (id: string, deps: string[] = []): RoadmapItem => {
  const parent = id.includes(".") ? id.slice(0, id.lastIndexOf(".")) : null;
  return { id, area: id.split("-")[0]!, status: "to-do", title: id, deps, parent };
};

describe("a selection marks itself and dims nothing (VIEW-76)", () => {
  // VIEW-1 frames VIEW-1.1 (no dependencies at all) and VIEW-1.2; VIEW-2.1 depends on VIEW-1.2.
  const items = [item("VIEW-1"), item("VIEW-1.1"), item("VIEW-1.2"), item("VIEW-2"), item("VIEW-2.1", ["VIEW-1.2"]), item("VIEW-3")];
  const nodes = (selected: string) =>
    buildGraph(items, ["VIEW"], {}, "area", { selectedId: selected }).filter((node) => node.type === "item" || node.type === "ticket");

  it("marks only the selection as selected", () => {
    expect(nodes("VIEW-1.2").filter((node) => (node.data as { selected: boolean }).selected).map((node) => node.id)).toEqual(["VIEW-1.2"]);
  });

  it("leaves every other card as it was: nothing is faded, related or not", () => {
    // Fading the rest made anything but the selection hard to read while an item was open, which is most of
    // the time spent on the graph; and the boxes greying out around a selection (VIEW-35, VIEW-70) went with it.
    for (const node of nodes("VIEW-1.2")) expect(node.data).not.toHaveProperty("dimmed");
  });
});

describe("card height follows the title (VIEW-43)", () => {
  it("gives a long title more lines, up to three", () => {
    expect(titleLines("Short")).toBe(1);
    expect(titleLines("Selecting an item greys out the box it sits in, and the items inside with it")).toBe(3);
    expect(titleLines("word ".repeat(80))).toBe(3);
  });

  it("makes the card tall enough for the lines it estimated", () => {
    const short = buildGraph([item("VIEW-1")], ["VIEW"], {}, "area").find((node) => node.id === "VIEW-1")!;
    const long = buildGraph([{ ...item("VIEW-1"), title: "Selecting an item greys out the box it sits in, and the items inside with it" }], ["VIEW"], {}, "area").find((node) => node.id === "VIEW-1")!;
    expect(Number(long.style!.height)).toBeGreaterThan(Number(short.style!.height));
  });
});

describe("area colours (VIEW-36, VIEW-51)", () => {
  const many = ["VIEW", "MCP", "DATA", "PLAT", "PROJ", "CTX", "IMP", "OPS", "SCHED", "METRIC", "CAL", "DIST", "MEDIA", "LEARN"];

  it("gives every area its own colour while the palette lasts", () => {
    const ten = areaColours(many.slice(0, 10), many);
    expect(new Set(Object.values(ten)).size).toBe(10);
    // And past ten, the lighter ring, still all different.
    expect(new Set(Object.values(areaColours(many, many))).size).toBe(many.length);
  });

  it("never recolours an older area when a newer one arrives", () => {
    const before = areaColours(many.slice(0, 6), many);
    const after = areaColours(many, many);
    for (const area of many.slice(0, 6)) expect(after[area]).toBe(before[area]);
  });

  it("is the same answer whatever order the areas are listed in, given the same age order", () => {
    expect(areaColours([...many].reverse(), many)).toEqual(areaColours(many, many));
  });

  it("lets an older area keep a colour a newer one also wanted", () => {
    // Two keys that hash to the same preferred colour: whichever is older keeps it.
    const pair = findClash();
    const olderFirst = areaColours(pair, pair);
    const newerFirst = areaColours(pair, [...pair].reverse());
    expect(olderFirst[pair[0]!]).toBe(newerFirst[pair[1]!]);
    expect(olderFirst[pair[0]!]).not.toBe(olderFirst[pair[1]!]);
  });
});

/** Two keys whose preferred colours are the same: alone, each gets its preferred one. */
function findClash(): [string, string] {
  const alone = (key: string) => areaColours([key])[key];
  const seen = new Map<string, string>();
  for (let index = 0; ; index++) {
    const key = `A${index}`;
    const colour = alone(key)!;
    const other = seen.get(colour);
    if (other !== undefined) return [other, key];
    seen.set(colour, key);
  }
}

describe("what the filters hide (VIEW-65)", () => {
  const done = (id: string): RoadmapItem => ({ ...item(id), status: "done" });
  const hidingDone = (items: RoadmapItem[]) => filteredOut(items, new Set(), new Set(["done"]));

  it("keeps an open parent whose children are all done", () => {
    expect(hidingDone([item("VIEW-1"), done("VIEW-1.1"), done("VIEW-1.2")])).toEqual(new Set(["VIEW-1.1", "VIEW-1.2"]));
  });

  it("keeps a done parent while anything inside it is still showing", () => {
    expect(hidingDone([done("VIEW-1"), item("VIEW-1.1"), done("VIEW-1.2")])).toEqual(new Set(["VIEW-1.2"]));
  });

  it("hides a done parent with everything inside it", () => {
    expect(hidingDone([done("VIEW-1"), done("VIEW-1.1")])).toEqual(new Set(["VIEW-1", "VIEW-1.1"]));
  });
});

describe("a filtered view closes up around far boxes", () => {
  // A tall area on the left, a wide one under it with a small one to its right, and a fourth top right. With
  // every pair kept in order, TOP must stay right of SIDE, which the wide row holds out past the tall area's
  // edge; drawn as a filtered view, only boxes beside each other keep their order, so TOP closes up to TALL.
  const items = [
    ...["TALL-1", "TALL-2", "TALL-3", "TALL-4", "TALL-5", "TALL-6"].map((id) => item(id)),
    ...["WIDE-1", "WIDE-2", "WIDE-3", "WIDE-4", "WIDE-5"].map((id) => item(id)),
    item("SIDE-1"),
    item("TOP-1"),
  ];
  const areas = ["TALL", "WIDE", "SIDE", "TOP"];
  const memory: LayoutMemory = {
    "area:TALL": { x: 0, y: 0 },
    "area:WIDE": { x: 0, y: 2000 },
    "area:SIDE": { x: 2000, y: 2000 },
    "area:TOP": { x: 2100, y: 0 },
    ...Object.fromEntries(["TALL-1", "TALL-2", "TALL-3", "TALL-4", "TALL-5", "TALL-6"].map((id, index) => [id, { x: 0, y: index * 200 }])),
    ...Object.fromEntries(["WIDE-1", "WIDE-2", "WIDE-3", "WIDE-4", "WIDE-5"].map((id, index) => [id, { x: index * 300, y: 0 }])),
  };
  const xOf = (order: "every-pair" | "neighbours") => {
    const at = memoryOf(buildGraph(items, areas, {}, "area", { memory, order }));
    return { tall: at["area:TALL"]!.x, side: at["area:SIDE"]!.x, top: at["area:TOP"]!.x };
  };

  it("keeps every pair in order in the remembered layout, so TOP stays right of SIDE", () => {
    const { side, top } = xOf("every-pair");
    expect(top).toBeGreaterThan(side);
  });

  it("lets TOP pass SIDE in a filtered view, which it is nowhere near", () => {
    const { side, top } = xOf("neighbours");
    expect(top).toBeLessThan(side);
  });
});

describe("mention edges (CTX-18.1)", () => {
  const mentioning = (id: string, mentions: string[], deps: string[] = []): RoadmapItem => ({ ...item(id, deps), mentions });
  // A-1 mentions B-1 and depends on B-2, which it also mentions; A-2 mentions B-1 too, and B-1 mentions A-2 back,
  // which runs B to A as the dependency does.
  const items = [mentioning("A-1", ["B-1", "B-2"], ["B-2"]), mentioning("A-2", ["B-1"]), mentioning("B-1", ["A-2"]), item("B-2")];
  const edges = (options: { selected?: string; collapsed?: string[]; show?: boolean } = {}) =>
    buildEdges(items, {}, "area", { selectedId: options.selected ?? null, collapsed: new Set(options.collapsed ?? []), showMentions: options.show ?? false });
  const shown = (list: ReturnType<typeof edges>) => list.filter((edge) => !edge.hidden).map((edge) => edge.id).sort();

  it("draws one from the item to what it names, hidden until asked for", () => {
    expect(edges().filter((edge) => edge.id.includes("~>")).map((edge) => edge.id).sort()).toEqual(["A-1~>B-1", "A-2~>B-1", "B-1~>A-2"]);
    expect(shown(edges())).toEqual(["B-2->A-1"]);
    expect(shown(edges({ show: true }))).toEqual(["A-1~>B-1", "A-2~>B-1", "B-1~>A-2", "B-2->A-1"]);
  });

  it("lights the ones at either end of a selection, toggle off", () => {
    expect(shown(edges({ selected: "A-1" }))).toEqual(["A-1~>B-1", "B-2->A-1"]);
    expect(shown(edges({ selected: "B-1" }))).toEqual(["A-1~>B-1", "A-2~>B-1", "B-1~>A-2", "B-2->A-1"]);
  });

  it("draws none where a dependency already joins the pair", () => {
    expect(edges({ show: true }).map((edge) => edge.id)).not.toContain("A-1~>B-2");
    // Either way round: G-1 names F-1, which depends on G-1, so the mention runs with the dependency's direction.
    const reverse = buildEdges([item("F-1", ["G-1"]), mentioning("G-1", ["F-1"])], {}, "area", { showMentions: true });
    expect(reverse.map((edge) => edge.id)).toEqual(["G-1->F-1"]);
    // And a mention with no dependency between the pair is still drawn, so the filter is not dropping every one.
    const loose = buildEdges([item("F-1"), mentioning("G-1", ["F-1"])], {}, "area", { showMentions: true });
    expect(loose.map((edge) => edge.id)).toEqual(["G-1~>F-1"]);
  });

  it("keeps a mention where the dependency joining the pair is hidden as satisfied, until lighting it shows that instead", () => {
    // G-1 names F-1, which depends on a done G-1 across areas: that dependency is hidden at rest, so the mention draws.
    const satisfied = (selected: string | null) =>
      buildEdges([item("F-1", ["G-1"]), { ...mentioning("G-1", ["F-1"]), status: "done" as const }], {}, "area", { selectedId: selected, showMentions: true });
    expect(shown(satisfied(null))).toEqual(["G-1~>F-1"]);
    // Either end lit shows the dependency, and the mention on the same path gives way to it.
    expect(shown(satisfied("F-1"))).toEqual(["G-1->F-1"]);
    expect(shown(satisfied("G-1"))).toEqual(["G-1->F-1"]);
    // The mention running against the dependency's direction (F-1 names G-1) is kept the same way.
    const against = buildEdges([mentioning("F-1", ["G-1"], ["G-1"]), { ...item("G-1"), status: "done" as const }], {}, "area", { showMentions: true });
    expect(shown(against)).toEqual(["F-1~>G-1"]);
    // Within one area a done dependency is drawn, so it still takes the mention.
    const sameArea = buildEdges([item("F-1", ["F-2"]), { ...mentioning("F-2", ["F-1"]), status: "done" as const }], {}, "area", { showMentions: true });
    expect(shown(sameArea)).toEqual(["F-2->F-1"]);
  });

  it("keeps them out of a collapsed area's dependency count, and draws none where that line already joins the boxes", () => {
    const merged = edges({ collapsed: ["A", "B"] });
    const deps = merged.find((edge) => edge.id === "area:B->area:A")!;
    expect(deps.label).toBeUndefined(); // the one dependency, not it and B-1's hidden mention of A-2
    expect(deps.hidden).toBe(false);
    // Both ways round: A's mentions of B run against the dependency's direction, B-1's of A-2 with it.
    expect(shown(edges({ collapsed: ["A", "B"], show: true }))).toEqual(["area:B->area:A"]);
    // One area collapsed: A-1 meets B's box on a dependency, so its mention goes; A-2 does not, so both of its stay.
    expect(shown(edges({ collapsed: ["B"], show: true }))).toEqual(["A-2~>area:B", "area:B->A-1", "area:B~>A-2"]);
    expect(edges({ show: true }).map((edge) => edge.id)).toContain("A-1~>B-1"); // uncollapsed, as the item rule draws
  });

  it("merges mentions between collapsed boxes no dependency joins, counted and hidden until asked for", () => {
    const loose = [mentioning("C-1", ["D-1", "D-2"]), item("D-1"), item("D-2")];
    const merged = (show: boolean) => buildEdges(loose, {}, "area", { collapsed: new Set(["C", "D"]), showMentions: show });
    const line = merged(false).find((edge) => edge.id === "area:C~>area:D")!;
    expect([line.hidden, line.label]).toEqual([true, "2"]);
    expect(merged(true).find((edge) => edge.id === "area:C~>area:D")?.hidden).toBe(false);
  });

  it("keeps a mention where the dependency joining the boxes is hidden as satisfied", () => {
    const satisfied = [mentioning("C-1", ["D-1"], ["D-2"]), { ...item("D-2"), status: "done" as const }, item("D-1")];
    const lines = buildEdges(satisfied, {}, "area", { collapsed: new Set(["C", "D"]), showMentions: true });
    expect(lines.find((edge) => edge.id === "area:D->area:C")?.hidden).toBe(true);
    expect(lines.find((edge) => edge.id === "area:C~>area:D")?.hidden).toBe(false);
  });
});

describe("a nested plan as a box holding its own graph (VIEW-63.2)", () => {
  // The shown plan's MCP-1 depends on the nested plan's (`sub`) SUB-2; the nested plan's SUB-2 depends on MCP-1 back
  // the other way round, and on a project that isn't loaded.
  const shown = [item("MCP-1", ["sub:SUB-2"]), item("MCP-2")];
  const sub: NestedPlan = {
    key: "sub",
    name: "The sub plan",
    items: [item("SUB-1"), item("SUB-2", ["SUB-1", "apm:MCP-2", "gone:X-1"]), item("SUB-2.1")],
    colours: {},
    memory: {},
    hiddenIds: new Set(),
    nested: [],
  };
  const nodes = buildGraph(shown, ["MCP"], {}, "area", { nested: [sub] });

  it("draws the nested plan's cards under its namespace, inside one box named for it", () => {
    const box = nodes.find((node) => node.id === "area:elsewhere:sub")!;
    expect(box.data).toMatchObject({ nested: "sub", name: "The sub plan", count: 3 });
    const ids = nodes.map((node) => node.id);
    expect(ids).toEqual(expect.arrayContaining(["elsewhere:sub:SUB-1", "elsewhere:sub:SUB-2", "elsewhere:sub:SUB-2.1", "elsewhere:sub:area:SUB"]));
    expect(nodes.find((node) => node.id === "elsewhere:sub:area:SUB")!.parentId).toBe("area:elsewhere:sub");
    expect(nodes.find((node) => node.id === "elsewhere:sub:SUB-2.1")!.parentId).toBe("elsewhere:sub:SUB-2");
  });

  it("closes up the space the nested plan's own placeholders held in its layout, so its box has no empty column", () => {
    // In its own plan, the boxes of placeholders for its links out sit down the left, and its area to their right.
    const memory = { "area:elsewhere:apm": { x: 0, y: 0 }, "area:elsewhere:gone": { x: 0, y: 200 }, "area:SUB": { x: 400, y: 0 } };
    const drawn = buildGraph(shown, ["MCP"], {}, "area", { nested: [{ ...sub, memory }] });
    // At the box's padding (18 across, 52 down for its name), as if the placeholders had never been there.
    expect(drawn.find((node) => node.id === "elsewhere:sub:area:SUB")!.position).toEqual({ x: 18, y: 52 });
    const box = drawn.find((node) => node.id === "area:elsewhere:sub")!;
    const area = drawn.find((node) => node.id === "elsewhere:sub:area:SUB")!;
    expect(Number(box.style!.width)).toBe(Number(area.style!.width) + 36);
  });

  it("draws no placeholder for it, nor the nested plan's own placeholders", () => {
    expect(nodes.filter((node) => node.type === "ghost")).toEqual([]);
    expect(nodes.some((node) => node.id.includes("gone"))).toBe(false);
  });

  it("keeps the nested plan out of this plan's layout memory, its box as well as its cards (VIEW-63.2.1)", () => {
    const memory = Object.keys(memoryOf(nodes));
    expect(memory).toContain("area:MCP");
    expect(memory.some((id) => id.startsWith("elsewhere:"))).toBe(false);
    // The one `area:elsewhere:` entry is the held box of placeholders for MCP-1's link to it, not the plan's box.
    expect(memory.filter((id) => id.startsWith("area:elsewhere:"))).toEqual(["area:elsewhere:sub"]);
  });

  it("leaves the plan's own areas where they were and its memory the same whether a nested plan is ticked or not (VIEW-63.2.1)", () => {
    const many = [...shown, item("DATA-1"), item("VIEW-1"), item("OPS-1")];
    const areas = ["MCP", "DATA", "VIEW", "OPS"];
    const alone = buildGraph(many, areas, {}, "area");
    const memory = memoryOf(alone);
    const nested = [sub, { ...sub, key: "other", name: "Other" }];
    const ticked = buildGraph(many, areas, {}, "area", { memory, nested });
    const placeOf = (list: RoadmapNode[], id: string) => list.find((node) => node.id === id)!.position;
    for (const area of areas) expect(placeOf(ticked, `area:${area}`)).toEqual(placeOf(alone, `area:${area}`));
    // MCP-1's link to `sub` drew a box of placeholders while it was unticked; ticked, that box gives way to the plan's
    // own, and its place is carried over rather than forgotten.
    expect(memory).toHaveProperty(["area:elsewhere:sub"]);
    expect(memoryOf(ticked)).toEqual(memory);
  });

  it("remembers the held box of placeholders where it was packed, with nothing remembered to carry over (VIEW-63.2.1)", () => {
    const many = [...shown, item("DATA-1"), item("VIEW-1")];
    const areas = ["MCP", "DATA", "VIEW"];
    // Laid out fresh while ticked (a reset layout), then unticked from that memory: the placeholders come back
    // exactly where their space was held, and the memory is the same as an unticked fresh layout's.
    const ticked = memoryOf(buildGraph(many, areas, {}, "area", { nested: [sub] }));
    const alone = memoryOf(buildGraph(many, areas, {}, "area"));
    expect(ticked).toEqual(alone);
    const unticked = buildGraph(many, areas, {}, "area", { memory: ticked });
    expect(memoryOf(unticked)).toEqual(ticked);
  });

  it("forgets the held box once the last link to the ticked plan goes (VIEW-63.2.1)", () => {
    const unlinked = [item("MCP-1"), item("MCP-2")];
    const memory = { ...memoryOf(nodes) };
    expect(memory).toHaveProperty(["area:elsewhere:sub"]);
    const again = memoryOf(buildGraph(unlinked, ["MCP"], {}, "area", { memory, nested: [sub] }));
    expect(Object.keys(again).filter((id) => id.startsWith("area:elsewhere:"))).toEqual([]);
  });

  it("holds the box of placeholders for a plan nested in the ticked one, and remembers it (VIEW-63.2.1)", () => {
    const deep: NestedPlan = { ...sub, key: "deep", name: "Deep", items: [item("DEEP-1")], nested: [] };
    const outer: NestedPlan = { ...sub, nested: [deep] };
    const linking = [item("MCP-1", ["deep:DEEP-1"]), item("MCP-2")];
    const alone = memoryOf(buildGraph(linking, ["MCP"], {}, "area"));
    expect(alone).toHaveProperty(["area:elsewhere:deep"]);
    expect(memoryOf(buildGraph(linking, ["MCP"], {}, "area", { memory: alone, nested: [outer] }))).toEqual(alone);
  });

  it("names the plan each node is from, a plan nested two deep included, and none for a box or this plan's own", () => {
    // App reads a nested plan's area names and a click's page from this, so a deeper plan's areas must carry its own
    // key rather than the outer plan's: `nestedBox` keeps ids already in the namespace as they are.
    expect(elsewhereProjectOf("elsewhere:sub:area:SUB")).toBe("sub");
    expect(elsewhereProjectOf("elsewhere:sub:SUB-2.1")).toBe("sub");
    expect(elsewhereProjectOf("elsewhere:sub")).toBe("sub");
    expect(elsewhereProjectOf("area:elsewhere:sub")).toBeUndefined();
    expect(elsewhereProjectOf("MCP-1")).toBeUndefined();
    expect(elsewhereProjectOf("area:MCP")).toBeUndefined();

    const deep: NestedPlan = { ...sub, key: "deep", name: "Deep", items: [item("DEEP-1")], nested: [] };
    const drawn = buildGraph(shown, ["MCP"], {}, "area", { nested: [{ ...sub, nested: [deep] }] });
    // Its area, card and area overview, inside the outer plan's box; its own box and name label
    // (`overview:elsewhere:deep`) are boxes, like `area:elsewhere:sub` above, and name none.
    const ids = new Set(drawn.map((node) => node.id));
    for (const id of ["elsewhere:deep:area:DEEP", "elsewhere:deep:DEEP-1", "elsewhere:deep:overview:DEEP"]) {
      expect(ids).toContain(id);
      expect(elsewhereProjectOf(id)).toBe("deep");
    }
    expect(elsewhereProjectOf("overview:elsewhere:deep")).toBeUndefined();
  });

  it("names a card's item as the rows do: bare for this plan's own, by its plan's key for a nested plan's, two deep included", () => {
    // The cards' progress is looked up by this, and a nested card's item still carries its bare id.
    expect(scopedRefOf("MCP-1", "MCP-1")).toBe("MCP-1");
    expect(scopedRefOf("MCP-1.2", "MCP-1.2")).toBe("MCP-1.2");
    expect(scopedRefOf("elsewhere:sub:MCP-1", "MCP-1")).toBe("sub:MCP-1");
    expect(scopedRefOf("elsewhere:sub:SUB-2.1", "SUB-2.1")).toBe("sub:SUB-2.1");
    expect(scopedRefOf("elsewhere:deep:DEEP-1", "DEEP-1")).toBe("deep:DEEP-1");
  });

  // The plan's own boxes and the satellites round it, as drawn.
  type Rect = { x: number; y: number; width: number; height: number };
  const rect = (node: RoadmapNode): Rect => ({ x: node.position.x, y: node.position.y, width: Number(node.style!.width), height: Number(node.style!.height) });
  const apart = (a: Rect, b: Rect) => a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
  const satellitesRound = (keys: string[]) => {
    const drawn = buildGraph([...shown, item("DATA-1"), item("VIEW-1")], ["MCP", "DATA", "VIEW"], {}, "area", {
      nested: keys.map((key) => ({ ...sub, key, name: key })),
    });
    const boxes = drawn.filter((node) => node.type === "area" && node.parentId === undefined);
    const own = boxes.filter((node) => node.data.nested === undefined).map(rect);
    const satellites = boxes.filter((node) => node.data.nested !== undefined);
    const frame = drawn.find((node) => node.id === PLAN_FRAME_ID);
    return { own, satellites, rects: satellites.map(rect), frame: frame === undefined ? undefined : rect(frame) };
  };
  const touchesNothing = ({ own, rects }: { own: Rect[]; rects: Rect[] }) =>
    rects.forEach((one, index) => {
      own.forEach((box) => expect(apart(one, box)).toBe(true));
      rects.slice(index + 1).forEach((other) => expect(apart(one, other)).toBe(true));
    });

  it("packs the nested plans round the plan as areas pack, right of it and below, touching neither it nor each other (VIEW-63.2.1)", () => {
    const keys = Array.from({ length: 16 }, (_, index) => `p${String(index).padStart(2, "0")}`);
    const round = satellitesRound(keys);
    touchesNothing(round);
    // Never above the plan or left of it: the plan (its border) is pinned top left and the rest packed round it.
    const { x: left, y: top } = round.frame!;
    round.rects.forEach((box) => {
      expect(box.x).toBeGreaterThanOrEqual(left);
      expect(box.y).toBeGreaterThanOrEqual(top);
    });
  });

  it("draws a border round the plan's own areas while a plan is ticked, with every satellite outside it, and none without", () => {
    const round = satellitesRound(["p0", "p1", "p2"]);
    const frame = round.frame!;
    round.own.forEach((box) => {
      expect(box.x).toBeGreaterThan(frame.x);
      expect(box.y).toBeGreaterThan(frame.y);
      expect(box.x + box.width).toBeLessThan(frame.x + frame.width);
      expect(box.y + box.height).toBeLessThan(frame.y + frame.height);
    });
    round.rects.forEach((box) => expect(apart(box, frame)).toBe(true));
    expect(memoryOf(buildGraph(shown, ["MCP"], {}, "area", { nested: [sub] }))).not.toHaveProperty([PLAN_FRAME_ID]);
    expect(satellitesRound([]).frame).toBeUndefined();
  });

  it("keeps a plan with satellites roughly landscape, as the packer keeps the map (VIEW-63.2.1)", () => {
    const round = satellitesRound(Array.from({ length: 16 }, (_, index) => `p${index}`));
    const { width, height } = boundsOf([...round.own, ...round.rects]);
    expect(width / height).toBeGreaterThan(0.8);
    expect(width / height).toBeLessThan(4);
  });

  it("joins the nested plan's links to the real cards on both sides, and drops one to a project not loaded", () => {
    const outer = buildEdges(shown, {}, "area").map((edge) => [edge.source, edge.target]);
    expect(outer).toContainEqual(["elsewhere:sub:SUB-2", "MCP-1"]);
    const inner = nestedEdges([sub], "apm", "area", false).map((edge) => [edge.source, edge.target]);
    expect(inner).toEqual(expect.arrayContaining([["elsewhere:sub:SUB-1", "elsewhere:sub:SUB-2"], ["MCP-2", "elsewhere:sub:SUB-2"]]));
    expect(inner.flat().some((id) => id.includes("gone"))).toBe(false);
  });
  it("hides a line to a nested card the filters hide, as it would one of this plan's own", () => {
    const hidden: NestedPlan = { ...sub, hiddenIds: new Set(["SUB-2"]) };
    const edges = endOnBoxes([...buildEdges(shown, {}, "area"), ...nestedEdges([hidden], "apm", "area", false)], [hidden], new Set());
    for (const edge of edges.filter((edge) => edge.source === "elsewhere:sub:SUB-2" || edge.target === "elsewhere:sub:SUB-2")) expect(edge.hidden).toBe(true);
  });

  it("sizes the box to the cards it draws, so hidden work leaves no holes in it", () => {
    const sizeOf = (plan: NestedPlan) => buildGraph(shown, ["MCP"], {}, "area", { nested: [plan] }).find((node) => node.id === "area:elsewhere:sub")!.style;
    const many: NestedPlan = { ...sub, items: [...sub.items, ...["SUB-3", "SUB-4", "SUB-5", "SUB-6", "SUB-7", "SUB-8"].map((id) => item(id))] };
    const done = new Set(["SUB-3", "SUB-4", "SUB-5", "SUB-6", "SUB-7", "SUB-8"]);
    expect(sizeOf({ ...many, hiddenIds: done })).toEqual(sizeOf(sub));
    const drawn = buildGraph(shown, ["MCP"], {}, "area", { nested: [{ ...many, hiddenIds: done }] }).map((node) => node.id);
    expect(drawn.some((id) => id === "elsewhere:sub:SUB-3")).toBe(false);
  });

  it("keeps the hint on a nested card that links to hidden work, with or without its own filter", () => {
    const data = (plan: NestedPlan, id: string) =>
      buildGraph(shown, ["MCP"], {}, "area", { nested: [plan] }).find((node) => node.id === `elsewhere:sub:${id}`)?.data as
        | { hiddenLinkIn: boolean; hiddenLinkOut: boolean }
        | undefined;
    const linked: NestedPlan = { ...sub, items: [item("SUB-1"), item("SUB-2", ["SUB-1"]), item("SUB-3", ["SUB-2"]), item("SUB-4")], hiddenIds: new Set(["SUB-1"]) };
    expect(data(linked, "SUB-2")).toMatchObject({ hiddenLinkIn: true, hiddenLinkOut: false });
    expect(data(linked, "SUB-3")).toMatchObject({ hiddenLinkIn: false, hiddenLinkOut: false });
    expect(data(linked, "SUB-1")).toBeUndefined();
    // Hiding the dependent instead puts the hint on the other handle; hiding nothing puts it on neither.
    expect(data({ ...linked, hiddenIds: new Set(["SUB-3"]) }, "SUB-2")).toMatchObject({ hiddenLinkIn: false, hiddenLinkOut: true });
    expect(data({ ...linked, hiddenIds: new Set() }, "SUB-2")).toMatchObject({ hiddenLinkIn: false, hiddenLinkOut: false });
  });

  describe("two levels deep", () => {
    const subsub: NestedPlan = { key: "subsub", name: "Deeper", items: [item("DEEP-1"), item("DEEP-2")], colours: {}, memory: {}, hiddenIds: new Set(), nested: [] };
    const outer: NestedPlan = { ...sub, nested: [subsub] };
    // The shown plan links straight to the grandchild, and to a card it doesn't have.
    const linked = [...shown, item("MCP-3", ["subsub:DEEP-1"]), item("MCP-4", ["subsub:DEEP-9"])];
    const deep = buildGraph(linked, ["MCP"], {}, "area", { nested: [outer] });

    it("gives every node its own id, with no placeholder for the grandchild", () => {
      const ids = deep.map((node) => node.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(deep.filter((node) => node.type === "ghost")).toEqual([]);
      expect(ids).toEqual(expect.arrayContaining(["area:elsewhere:subsub", "elsewhere:subsub:DEEP-1"]));
    });

    it("keeps the grandchild's box id, inside the child's box, with its cards inside it", () => {
      const box = deep.find((node) => node.id === "area:elsewhere:subsub")!;
      expect(box.parentId).toBe("area:elsewhere:sub");
      expect(box.data).toMatchObject({ nested: "subsub" });
      expect(deep.find((node) => node.id === "elsewhere:subsub:area:DEEP")!.parentId).toBe("area:elsewhere:subsub");
    });

    it("ends a line to the grandchild on its card, and a stale one on its box", () => {
      const ids = new Set(deep.map((node) => node.id));
      const edges = endOnBoxes(buildEdges(linked, {}, "area"), [outer], new Set());
      expect(edges.map((edge) => [edge.source, edge.target])).toEqual(expect.arrayContaining([["elsewhere:subsub:DEEP-1", "MCP-3"], ["area:elsewhere:subsub", "MCP-4"]]));
      for (const edge of edges) expect([ids.has(edge.source), ids.has(edge.target)]).toEqual([true, true]);
    });
  });

  it("ends a line on the box when the plan has no such card", () => {
    const stale = buildEdges([item("MCP-3", ["sub:SUB-9"])], {}, "area");
    expect(endOnBoxes(stale, [sub], new Set()).map((edge) => [edge.source, edge.target, edge.hidden])).toContainEqual(["area:elsewhere:sub", "MCP-3", false]);
  });
});

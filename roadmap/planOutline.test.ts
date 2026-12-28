import { describe, expect, it } from "vitest";
import type { RoadmapItem, Status } from "../scripts/tickets";
import { parentRef } from "../scripts/tickets";
import { planRows, treeKey, unfoldedTo, type TreeProject, type TreeRow } from "./planOutline";

const item = (id: string, status: Status = "to-do"): RoadmapItem => ({ id, area: id.split("-")[0]!, status, title: `title of ${id}`, deps: [], parent: parentRef(id) });
const project = (key: string, items: RoadmapItem[], nestedIn: string | null = null): TreeProject => ({ key, name: `${key} plan`, items, areaInfo: { DIST: { name: "Distribution" } }, nestedIn });

const NONE = new Set<Status>();
const everything = () => true;
/** Each row as one line, indented by its depth, with its fold: what the tree looks like. */
const drawn = (rows: TreeRow[]) =>
  rows.map((row) => {
    const text = row.kind === "item" ? row.item.id : row.kind === "done" ? `+${row.count} done` : row.kind === "area" ? `${row.name} (${row.openItems})` : row.name;
    return `${"  ".repeat(row.depth)}${row.open === null ? "" : row.open ? "v " : "> "}${text}`;
  });

const PLANS = [
  project("web", [item("OPS-1")], "root"),
  project("root", [item("DIST-1"), item("DIST-1.1"), item("DIST-1.2", "done"), item("DIST-2", "done"), item("VIEW-1", "done"), item("VIEW-1.1")]),
];

describe("planRows", () => {
  it("starts with only the top projects unfolded, a nested plan under its own", () => {
    expect(drawn(planRows(PLANS, { hidden: NONE, isOpen: (_id, start) => start }))).toEqual(["v root plan", "  > web plan", "  > Distribution (2)", "  > VIEW (1)"]);
  });

  it("puts sub-items under their parent and finished work last, but keeps a done item with open work in view", () => {
    expect(drawn(planRows(PLANS, { hidden: NONE, isOpen: everything }))).toEqual([
      "v root plan",
      "  v web plan",
      "    v OPS (1)",
      "      OPS-1",
      "  v Distribution (2)",
      "    v DIST-1",
      "      DIST-1.1",
      "      v +1 done",
      "        DIST-1.2",
      "    v +1 done",
      "      DIST-2",
      "  v VIEW (1)",
      "    v VIEW-1",
      "      VIEW-1.1",
    ]);
  });

  it("says how much of each area is done, done items hidden or not, context left out", () => {
    const plan = project("p", [item("A-1", "done"), item("A-1.1"), item("A-2", "review"), item("A-3", "done"), item("A-4", "context"), item("B-1", "context")]);
    for (const hidden of [NONE, new Set<Status>(["done"])]) {
      const shares = planRows([plan], { hidden, isOpen: everything }).flatMap((row) => (row.kind === "area" ? [[row.area, row.doneShare]] : []));
      expect(shares).toEqual([["A", 0.5], ["B", 1]]);
    }
  });

  it("moves a hidden item's sub-items up to what is shown above it", () => {
    const rows = planRows([project("p", [item("A-1", "done"), item("A-1.1", "done"), item("A-1.1.1")])], { hidden: new Set<Status>(["done"]), isOpen: everything });
    expect(drawn(rows)).toEqual(["v p plan", "  v A (1)", "    A-1.1.1"]);
  });

  it("puts a project whose parent isn't loaded at the top, and gives an empty one nothing to unfold", () => {
    expect(drawn(planRows([project("lone", [], "missing")], { hidden: NONE, isOpen: everything }))).toEqual(["lone plan"]);
  });
});

describe("unfoldedTo", () => {
  const to = (id: string, turned: string[]) => [...unfoldedTo(id, new Set(turned), PLANS, NONE)];
  const above = ["done:item:root/DIST-1", "item:root/DIST-1", "area:root/DIST"];

  it("unfolds all an item sits in, the done line and a project folded by hand included", () => {
    expect(to("item:root/DIST-1.2", [])).toEqual(above);
    expect(to("item:root/DIST-1.2", ["project:root"])).toEqual(above);
    expect(to("item:web/OPS-1", [])).toEqual(["area:web/OPS", "project:web"]);
  });

  it("changes nothing the second time, or for a row the tree doesn't have, and leaves other rows alone", () => {
    expect(to("item:root/DIST-1.2", above)).toEqual(above);
    expect(to("item:root/GONE-1", ["project:root"])).toEqual(["project:root"]);
    expect(to("item:web/OPS-1", ["area:root/VIEW"])).toContain("area:root/VIEW");
  });
});

describe("treeKey", () => {
  const rows = planRows(PLANS, { hidden: NONE, isOpen: (id, start) => start || id === "area:root/DIST" });
  // root, web, Distribution (unfolded), DIST-1 (folded), +1 done, VIEW
  it("moves by what is drawn, and stops at the ends", () => {
    expect(treeKey(rows, "area:root/DIST", "ArrowDown")).toEqual({ focus: "item:root/DIST-1" });
    expect(treeKey(rows, "area:root/DIST", "ArrowUp")).toEqual({ focus: "project:web" });
    expect(treeKey(rows, "project:root", "ArrowUp")).toBeNull();
    expect(treeKey(rows, "project:root", "End")).toEqual({ focus: "area:root/VIEW" });
    expect(treeKey(rows, "area:root/VIEW", "ArrowDown")).toBeNull();
  });

  it("unfolds then goes in on the right, folds then goes out on the left", () => {
    expect(treeKey(rows, "item:root/DIST-1", "ArrowRight")).toEqual({ toggle: "item:root/DIST-1" });
    expect(treeKey(rows, "area:root/DIST", "ArrowRight")).toEqual({ focus: "item:root/DIST-1" });
    expect(treeKey(rows, "area:root/DIST", "ArrowLeft")).toEqual({ toggle: "area:root/DIST" });
    expect(treeKey(rows, "item:root/DIST-1", "ArrowLeft")).toEqual({ focus: "area:root/DIST" });
    expect(treeKey(rows, "project:root", "a")).toBeNull();
  });
});

import { describe, expect, it } from "vitest";
import { compareRefs, nextBoard, type BoardItem, type NextBoard } from "./nextBoard";
import type { Status } from "./tickets";

const item = (id: string, status: Status = "to-do", deps: string[] = []): BoardItem => ({ id, status, title: `${id} title`, deps });

/** The board as refs only, which is what most of these tests are about. */
const shape = (board: NextBoard) => ({
  now: board.now.map((t) => [t.ref, t.members.map((m) => m.ref)]),
  next: board.next.map((t) => [t.ref, t.members.map((m) => m.ref)]),
  hidden: board.hidden.map((h) => `${h.ref} in ${h.tile}`),
});

describe("nextBoard", () => {
  it("draws an entry with deps as a lane of its open ones, with progress over all of them", () => {
    const items = [
      item("PUSH-1", "to-do", ["DIST-17", "DIST-8", "IMP-21", "VIEW-79"]),
      item("DIST-17", "in-progress"),
      item("DIST-8"),
      item("IMP-21", "done"),
      item("VIEW-79", "to-do"),
      item("VIEW-79.1", "done"),
      item("VIEW-79.2"),
      item("MCP-3"),
    ];
    const board = nextBoard({ next: ["PUSH-1", "MCP-3"], items });
    expect(shape(board)).toEqual({ now: [], next: [["PUSH-1", ["DIST-17", "DIST-8", "VIEW-79"]], ["MCP-3", []]], hidden: [] });
    const [push, plain] = board.next;
    // A parent member counts once, and shows its children's count.
    expect(push!.progress).toEqual({ done: 1, total: 4 });
    expect(push!.members.find((m) => m.ref === "VIEW-79")!.children).toEqual({ open: 1, total: 2 });
    expect(plain!.progress).toBeNull();
    expect(push!.position).toBe(1);
  });

  it("keeps an in-progress member in its lane, and puts other active items in Now", () => {
    const items = [item("PUSH-1", "to-do", ["DIST-17"]), item("DIST-17", "in-progress"), item("VIEW-76", "review"), item("DIST-9", "in-progress")];
    expect(shape(nextBoard({ next: ["PUSH-1"], items }))).toEqual({
      now: [
        ["DIST-9", []],
        ["VIEW-76", []],
      ],
      next: [["PUSH-1", ["DIST-17"]]],
      hidden: [],
    });
  });

  it("keeps an active item in Now when what holds it ranks below it on Next", () => {
    // A blocker is a member too: VIEW-75 depending on VIEW-74 must not pull an in-progress VIEW-74 out of Now.
    const items = [item("VIEW-74", "in-progress"), item("VIEW-75", "to-do", ["VIEW-74"])];
    const board = nextBoard({ next: ["VIEW-74", "VIEW-75"], items });
    expect(shape(board)).toEqual({ now: [["VIEW-74", []]], next: [["VIEW-75", []]], hidden: ["VIEW-74 in VIEW-74"] });
    expect(board.next[0]!.elsewhere).toEqual([{ ref: "VIEW-74", tile: "VIEW-74", section: "now" }]);
    // Ranked below the entry holding it, it stays in that lane.
    expect(shape(nextBoard({ next: ["VIEW-75", "VIEW-74"], items }))).toEqual({ now: [], next: [["VIEW-75", ["VIEW-74"]]], hidden: ["VIEW-74 in VIEW-75"] });
  });

  it("draws an entry whose members are all done as a plain row", () => {
    const board = nextBoard({ next: ["PROJ-16"], items: [item("PROJ-16", "to-do", ["PROJ-8"]), item("PROJ-8", "done")] });
    expect(board.next[0]!.progress).toBeNull();
  });

  it("moves an active Next entry up to Now with its lane, keeping its place", () => {
    const items = [item("PUSH-1", "in-progress", ["DIST-17"]), item("DIST-17", "in-progress"), item("MCP-3")];
    const board = nextBoard({ next: ["MCP-3", "PUSH-1"], items });
    expect(shape(board)).toEqual({ now: [["PUSH-1", ["DIST-17"]]], next: [["MCP-3", []]], hidden: ["PUSH-1 in PUSH-1"] });
    expect(board.hidden[0]).toMatchObject({ position: 2, section: "now" });
  });

  it("draws an item in two pushes under the higher one, and the lower names where it is", () => {
    const items = [item("PUSH-1", "to-do", ["DIST-8"]), item("PUSH-2", "to-do", ["DIST-8", "MCP-1"]), item("DIST-8"), item("MCP-1")];
    const board = nextBoard({ next: ["PUSH-1", "PUSH-2"], items });
    expect(shape(board).next).toEqual([
      ["PUSH-1", ["DIST-8"]],
      ["PUSH-2", ["MCP-1"]],
    ]);
    expect(board.next[1]!.elsewhere).toEqual([{ ref: "DIST-8", tile: "PUSH-1", section: "next" }]);
    expect(board.next[1]!.progress).toEqual({ done: 0, total: 2 });
  });

  it("hides an entry already in a higher push, and brings it back when the push leaves Next", () => {
    const items = [item("PUSH-1", "to-do", ["DIST-8"]), item("DIST-8")];
    expect(shape(nextBoard({ next: ["PUSH-1", "DIST-8"], items })).hidden).toEqual(["DIST-8 in PUSH-1"]);
    // Ranked above the push, it is its own entry and the push names it.
    const above = nextBoard({ next: ["DIST-8", "PUSH-1"], items });
    expect(shape(above).next).toEqual([
      ["DIST-8", []],
      ["PUSH-1", []],
    ]);
    expect(above.next[1]!.elsewhere).toEqual([{ ref: "DIST-8", tile: "DIST-8", section: "next" }]);
    expect(shape(nextBoard({ next: ["DIST-8"], items })).next).toEqual([["DIST-8", []]]);
  });

  it("never loses an active item under an entry that is itself drawn under a higher one", () => {
    // Every ref drawn anywhere, as a tile or as a member: an active item must be one of them.
    const drawn = (board: NextBoard) => new Set([...board.now, ...board.next].flatMap((t) => [t.ref, ...t.members.map((m) => m.ref)]));
    const items = [item("PUSH-1", "to-do", ["DIST-17"]), item("DIST-17", "to-do", ["IMP-21"]), item("IMP-21", "in-progress")];
    // DIST-17 is drawn in PUSH-1's lane and hidden as an entry, so it has no lane to keep IMP-21 in.
    const board = nextBoard({ next: ["PUSH-1", "DIST-17"], items });
    expect(shape(board)).toEqual({ now: [["IMP-21", []]], next: [["PUSH-1", ["DIST-17"]]], hidden: ["DIST-17 in PUSH-1"] });
    // The same without DIST-17 on Next, and with it ranked first, where its own lane does keep IMP-21.
    expect(shape(nextBoard({ next: ["PUSH-1"], items })).now).toEqual([["IMP-21", []]]);
    expect(shape(nextBoard({ next: ["DIST-17", "PUSH-1"], items }))).toEqual({ now: [], next: [["DIST-17", ["IMP-21"]], ["PUSH-1", []]], hidden: [] });
    // Hidden under an item in Now rather than a lane: the same holds.
    const underNow = [item("VIEW-1", "in-progress", ["DIST-17"]), ...items.slice(1)];
    const held = nextBoard({ next: ["DIST-17"], items: underNow });
    expect(shape(held)).toEqual({ now: [["IMP-21", []], ["VIEW-1", ["DIST-17"]]], next: [], hidden: ["DIST-17 in VIEW-1"] });
    // Two levels of hiding, and a review item at the bottom.
    const deep = [item("PUSH-1", "to-do", ["PUSH-2"]), item("PUSH-2", "to-do", ["DIST-17"]), item("DIST-17", "to-do", ["IMP-21"]), item("IMP-21", "review")];
    const both = nextBoard({ next: ["PUSH-1", "PUSH-2", "DIST-17"], items: deep });
    expect(drawn(both).has("IMP-21")).toBe(true);
    expect(drawn(both).has("DIST-17")).toBe(true);
  });

  it("draws a member of an item in Now under it, and the push it belongs to names that", () => {
    const items = [item("VIEW-74", "in-progress"), item("VIEW-74.1", "done"), item("VIEW-74.2"), item("PUSH-1", "to-do", ["VIEW-74.2", "DIST-8"]), item("DIST-8")];
    const board = nextBoard({ next: ["PUSH-1"], items });
    expect(shape(board).now).toEqual([["VIEW-74", ["VIEW-74.2"]]]);
    expect(board.next[0]!.elsewhere).toEqual([{ ref: "VIEW-74.2", tile: "VIEW-74", section: "now" }]);
  });

  it("leaves out an in-progress parent whose active children all show in a lane", () => {
    const items = [item("CTX-19", "in-progress"), item("CTX-19.2", "in-progress"), item("PUSH-1", "to-do", ["CTX-19.2"])];
    expect(shape(nextBoard({ next: ["PUSH-1"], items })).now).toEqual([]);
    // On Next itself, it is in Now, and draws the child there.
    expect(shape(nextBoard({ next: ["PUSH-1", "CTX-19"], items })).now).toEqual([["CTX-19", ["CTX-19.2"]]]);
    // With nothing drawing the child, the parent is in Now and holds it.
    expect(shape(nextBoard({ next: [], items })).now).toEqual([["CTX-19", ["CTX-19.2"]]]);
  });

  it("draws an active item under the nearest active one kept, not under one that is itself held", () => {
    const items = [item("A-1", "in-progress", ["B-1"]), item("B-1", "in-progress", ["C-1"]), item("C-1", "review")];
    expect(shape(nextBoard({ next: [], items })).now).toEqual([
      ["A-1", ["B-1"]],
      ["C-1", []],
    ]);
  });

  it("orders a lane in progress, then review, then by place on Next, then by ref", () => {
    const items = [
      item("PUSH-1", "to-do", ["MCP-10", "MCP-9", "MCP-2", "MCP-5", "MCP-7"]),
      item("MCP-10"),
      item("MCP-9"),
      item("MCP-2", "review"),
      item("MCP-5", "in-progress"),
      item("MCP-7"),
    ];
    expect(shape(nextBoard({ next: ["PUSH-1", "MCP-10"], items })).next[0]![1]).toEqual(["MCP-5", "MCP-2", "MCP-10", "MCP-7", "MCP-9"]);
  });

  it("resolves another project's members in its plan, and draws an unloaded one as open", () => {
    const items = [item("PUSH-2", "to-do", ["reviewer:ARCH-1", "reviewer:ARCH-2", "gone:OPS-1", "reviewer:ARCH-99"])];
    const elsewhere = new Map([["reviewer", [item("ARCH-1", "done"), item("ARCH-2", "in-progress"), item("ARCH-2.1")]]]);
    const [push] = nextBoard({ next: ["PUSH-2"], items, elsewhere }).next;
    expect(push!.members.map((m) => [m.ref, m.item?.status ?? null, m.children])).toEqual([
      ["reviewer:ARCH-2", "in-progress", { open: 1, total: 1 }],
      ["gone:OPS-1", null, null],
    ]);
    // A dangling ref into a loaded plan is not counted; an unloaded one is, as open.
    expect(push!.progress).toEqual({ done: 1, total: 3 });
  });

  it("skips closed and unknown entries, and context members", () => {
    const items = [item("PUSH-1", "to-do", ["CTX-1"]), item("CTX-1", "context"), item("MCP-1", "done")];
    const board = nextBoard({ next: ["MCP-1", "NOPE-1", "PUSH-1"], items });
    expect(shape(board).next).toEqual([["PUSH-1", []]]);
    expect(board.next[0]!.position).toBe(3);
    expect(board.next[0]!.progress).toBeNull();
  });
});

describe("compareRefs", () => {
  it("orders numerically part by part, this project first", () => {
    expect(["MCP-10", "x:A-1", "MCP-9.2", "MCP-9", "CTX-3"].sort(compareRefs)).toEqual(["CTX-3", "MCP-9", "MCP-9.2", "MCP-10", "x:A-1"]);
  });
});

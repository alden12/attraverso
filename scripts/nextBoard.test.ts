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

  it("keeps an in-progress member in its lane, puts entries in progress or review in Now, and leaves others out", () => {
    const items = [item("PUSH-1", "to-do", ["DIST-17"]), item("DIST-17", "in-progress"), item("VIEW-76", "review"), item("DIST-9", "in-progress")];
    expect(shape(nextBoard({ next: ["PUSH-1"], items }))).toEqual({ now: [], next: [["PUSH-1", ["DIST-17"]]], hidden: [] });
    // On Next, both are in Now: review is current work too, so it is drawn with what is in progress, and first.
    expect(shape(nextBoard({ next: ["PUSH-1", "VIEW-76", "DIST-9"], items }))).toEqual({
      now: [
        ["VIEW-76", []],
        ["DIST-9", []],
      ],
      next: [["PUSH-1", ["DIST-17"]]],
      hidden: ["VIEW-76 in VIEW-76", "DIST-9 in DIST-9"],
    });
    // Review leads Now whatever their Next order, since it is waiting on someone: DIST-9 ranks higher, VIEW-76 is
    // drawn first.
    expect(shape(nextBoard({ next: ["DIST-9", "VIEW-76"], items })).now.map(([ref]) => ref)).toEqual(["VIEW-76", "DIST-9"]);
  });

  it("puts an in-progress entry in Now wherever it ranks, and the entry holding it names that", () => {
    // A blocker is a member too: VIEW-75 depending on VIEW-74 must not pull an in-progress VIEW-74 out of Now.
    const items = [item("VIEW-74", "in-progress"), item("VIEW-75", "to-do", ["VIEW-74"])];
    for (const next of [
      ["VIEW-74", "VIEW-75"],
      ["VIEW-75", "VIEW-74"],
    ]) {
      const board = nextBoard({ next, items });
      expect(shape(board)).toEqual({ now: [["VIEW-74", []]], next: [["VIEW-75", []]], hidden: ["VIEW-74 in VIEW-74"] });
      expect(board.next[0]!.elsewhere).toEqual([{ ref: "VIEW-74", tile: "VIEW-74", section: "now" }]);
    }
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

  it("lets a Now tile hold a member ranked above it on Next, since Now is drawn above every Next position", () => {
    const items = [item("B-1"), item("A-1", "in-progress", ["B-1"]), item("C-1", "to-do", ["B-1"])];
    const board = nextBoard({ next: ["B-1", "A-1", "C-1"], items });
    // B-1 ranks first on Next, but A-1 is in progress, so B-1 is drawn under it in Now and only there.
    expect(shape(board)).toEqual({ now: [["A-1", ["B-1"]]], next: [["C-1", []]], hidden: ["B-1 in A-1", "A-1 in A-1"] });
    expect(board.hidden[0]).toMatchObject({ position: 1, section: "now" });
    expect(board.next[0]!.elsewhere).toEqual([{ ref: "B-1", tile: "A-1", section: "now" }]);
  });

  it("holds a member in a Next lane only when the lane's entry ranks above it", () => {
    const items = [item("B-1"), item("C-1", "to-do", ["B-1"])];
    // Ranked below its member, the entry names where the member is rather than drawing it again.
    const below = nextBoard({ next: ["B-1", "C-1"], items });
    expect(shape(below)).toEqual({ now: [], next: [["B-1", []], ["C-1", []]], hidden: [] });
    expect(below.next[1]!.elsewhere).toEqual([{ ref: "B-1", tile: "B-1", section: "next" }]);
    // Ranked above it, the entry draws it and its own entry is hidden.
    expect(shape(nextBoard({ next: ["C-1", "B-1"], items }))).toEqual({ now: [], next: [["C-1", ["B-1"]]], hidden: ["B-1 in C-1"] });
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

  it("leaves an in-progress item off the board when it is neither on Next nor in an entry's lane", () => {
    const items = [item("PUSH-1", "to-do", ["DIST-17"]), item("DIST-17", "to-do", ["IMP-21"]), item("IMP-21", "in-progress")];
    // DIST-17 is drawn in PUSH-1's lane and hidden as an entry, so nothing draws IMP-21.
    expect(shape(nextBoard({ next: ["PUSH-1", "DIST-17"], items }))).toEqual({ now: [], next: [["PUSH-1", ["DIST-17"]]], hidden: ["DIST-17 in PUSH-1"] });
    // Ranked first, DIST-17's own lane holds it; on Next itself, it is in Now.
    expect(shape(nextBoard({ next: ["DIST-17", "PUSH-1"], items }))).toEqual({ now: [], next: [["DIST-17", ["IMP-21"]], ["PUSH-1", []]], hidden: [] });
    expect(shape(nextBoard({ next: ["PUSH-1", "IMP-21"], items })).now).toEqual([["IMP-21", []]]);
  });

  it("draws a member of an item in Now under it, and the push it belongs to names that", () => {
    const items = [item("VIEW-74", "in-progress"), item("VIEW-74.1", "done"), item("VIEW-74.2"), item("PUSH-1", "to-do", ["VIEW-74.2", "DIST-8"]), item("DIST-8")];
    const board = nextBoard({ next: ["VIEW-74", "PUSH-1"], items });
    expect(shape(board).now).toEqual([["VIEW-74", ["VIEW-74.2"]]]);
    expect(board.next[0]!.elsewhere).toEqual([{ ref: "VIEW-74.2", tile: "VIEW-74", section: "now" }]);
  });

  it("draws an in-progress entry under the nearest one kept, not under one that is itself held", () => {
    const items = [item("A-1", "in-progress", ["B-1"]), item("B-1", "in-progress", ["C-1"]), item("C-1", "in-progress")];
    expect(shape(nextBoard({ next: ["A-1", "B-1", "C-1"], items }))).toEqual({
      now: [
        ["A-1", ["B-1"]],
        ["C-1", []],
      ],
      next: [],
      hidden: ["A-1 in A-1", "B-1 in A-1", "C-1 in C-1"],
    });
  });

  it("orders a lane by status in workflow order, then by place on Next, then by ref", () => {
    const items = [
      item("PUSH-1", "to-do", ["MCP-10", "MCP-9", "MCP-2", "MCP-5", "MCP-7", "MCP-1", "MCP-3"]),
      item("MCP-10"),
      item("MCP-9"),
      item("MCP-2", "review"),
      item("MCP-5", "in-progress"),
      item("MCP-7"),
      item("MCP-1", "planning"),
      item("MCP-3", "planning"),
    ];
    // Planning after every to-do, MCP-1 first by ref included, and within it MCP-3 first for its place on Next.
    expect(shape(nextBoard({ next: ["PUSH-1", "MCP-10", "MCP-3"], items })).next[0]![1]).toEqual([
      "MCP-2",
      "MCP-5",
      "MCP-10",
      "MCP-7",
      "MCP-9",
      "MCP-3",
      "MCP-1",
    ]);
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

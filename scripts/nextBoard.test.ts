import { describe, expect, it } from "vitest";
import { compareRefs, describeGroup, doneWords, groupPlaces, nextBoard, type BoardItem, type NextBoard } from "./nextBoard";
import type { Status } from "./tickets";

const item = (id: string, status: Status = "to-do", deps: string[] = []): BoardItem => ({ id, status, title: `${id} title`, deps });

/** The board as refs only, which is what most of these tests are about. */
const shape = (board: NextBoard) => ({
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
    expect(shape(board)).toEqual({ next: [["PUSH-1", ["DIST-17", "DIST-8", "VIEW-79"]], ["MCP-3", []]], hidden: [] });
    const [push, plain] = board.next;
    // A parent member counts once, and shows its own members' done count.
    expect(push!.progress).toEqual({ done: 1, review: 0, inProgress: 1, total: 4 });
    expect(push!.members.find((m) => m.ref === "VIEW-79")!.members).toEqual({ done: 1, total: 2 });
    expect(push!.members.find((m) => m.ref === "DIST-8")!.members).toBeNull();
    expect(plain!.progress).toBeNull();
    expect(push!.position).toBe(1);
  });

  it("keeps every entry at its place on Next, in progress or in review too, and an in-progress member in its lane", () => {
    // No Now section above Next (Alden, 2026-12-21): a status left from an earlier push must not outrank the order.
    const items = [item("PUSH-1", "to-do", ["DIST-17"]), item("DIST-17", "in-progress"), item("VIEW-76", "review"), item("DIST-9", "in-progress")];
    expect(shape(nextBoard({ next: ["PUSH-1", "DIST-9", "VIEW-76"], items }))).toEqual({
      next: [
        ["PUSH-1", ["DIST-17"]],
        ["DIST-9", []],
        ["VIEW-76", []],
      ],
      hidden: [],
    });
  });

  it("draws an in-progress entry under an entry ranked above it that holds it, and the place it is drawn names that", () => {
    const items = [item("VIEW-74", "in-progress"), item("VIEW-75", "to-do", ["VIEW-74"])];
    const above = nextBoard({ next: ["VIEW-75", "VIEW-74"], items });
    expect(shape(above)).toEqual({ next: [["VIEW-75", ["VIEW-74"]]], hidden: ["VIEW-74 in VIEW-75"] });
    const below = nextBoard({ next: ["VIEW-74", "VIEW-75"], items });
    expect(shape(below)).toEqual({ next: [["VIEW-74", []], ["VIEW-75", []]], hidden: [] });
    expect(below.next[1]!.elsewhere).toEqual([{ ref: "VIEW-74", tile: "VIEW-74" }]);
  });

  it("draws an entry whose members are all done as a plain row, counting them for its caption", () => {
    const items = [item("PROJ-16", "to-do", ["PROJ-8", "PROJ-9"]), item("PROJ-8", "done"), item("PROJ-9", "done"), item("PROJ-16.1", "done")];
    const board = nextBoard({ next: ["PROJ-16"], items });
    expect(board.next[0]!.progress).toBeNull();
    expect(board.next[0]!.done.map((member) => member.ref)).toEqual(["PROJ-8", "PROJ-9", "PROJ-16.1"]);
  });

  it("words done members as items, sub-items and deps alike", () => {
    expect(doneWords(3)).toBe("+3 items done");
    expect(doneWords(1)).toBe("+1 item done");
    expect(doneWords(0)).toBeNull();
  });

  it("holds a member in a Next lane only when the lane's entry ranks above it", () => {
    const items = [item("B-1"), item("C-1", "to-do", ["B-1"])];
    // Ranked below its member, the entry names where the member is rather than drawing it again.
    const below = nextBoard({ next: ["B-1", "C-1"], items });
    expect(shape(below)).toEqual({ next: [["B-1", []], ["C-1", []]], hidden: [] });
    expect(below.next[1]!.elsewhere).toEqual([{ ref: "B-1", tile: "B-1" }]);
    // Ranked above it, the entry draws it and its own entry is hidden.
    expect(shape(nextBoard({ next: ["C-1", "B-1"], items }))).toEqual({ next: [["C-1", ["B-1"]]], hidden: ["B-1 in C-1"] });
  });

  it("draws an item in two pushes under the higher one, and the lower names where it is", () => {
    const items = [item("PUSH-1", "to-do", ["DIST-8"]), item("PUSH-2", "to-do", ["DIST-8", "MCP-1"]), item("DIST-8"), item("MCP-1")];
    const board = nextBoard({ next: ["PUSH-1", "PUSH-2"], items });
    expect(shape(board).next).toEqual([
      ["PUSH-1", ["DIST-8"]],
      ["PUSH-2", ["MCP-1"]],
    ]);
    expect(board.next[1]!.elsewhere).toEqual([{ ref: "DIST-8", tile: "PUSH-1" }]);
    expect(board.next[1]!.progress).toEqual({ done: 0, review: 0, inProgress: 0, total: 2 });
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
    expect(above.next[1]!.elsewhere).toEqual([{ ref: "DIST-8", tile: "DIST-8" }]);
    expect(shape(nextBoard({ next: ["DIST-8"], items })).next).toEqual([["DIST-8", []]]);
  });

  it("leaves an in-progress item off the board when it is neither on Next nor in an entry's lane", () => {
    const items = [item("PUSH-1", "to-do", ["DIST-17"]), item("DIST-17", "to-do", ["IMP-21"]), item("IMP-21", "in-progress")];
    // DIST-17 is drawn in PUSH-1's lane and hidden as an entry, so nothing draws IMP-21.
    expect(shape(nextBoard({ next: ["PUSH-1", "DIST-17"], items }))).toEqual({ next: [["PUSH-1", ["DIST-17"]]], hidden: ["DIST-17 in PUSH-1"] });
    // Ranked first, DIST-17's own lane holds it; on Next itself, it is an entry like any other.
    expect(shape(nextBoard({ next: ["DIST-17", "PUSH-1"], items }))).toEqual({ next: [["DIST-17", ["IMP-21"]], ["PUSH-1", []]], hidden: [] });
    expect(shape(nextBoard({ next: ["PUSH-1", "IMP-21"], items })).next).toEqual([["PUSH-1", ["DIST-17"]], ["IMP-21", []]]);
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
    const board = nextBoard({ next: ["PUSH-1", "MCP-10", "MCP-3"], items });
    // Its progress counts the one in review apart, for the pane's bar.
    expect(board.next[0]!.progress).toEqual({ done: 0, review: 1, inProgress: 1, total: 7 });
    // Planning after every to-do, MCP-1 first by ref included, and within it MCP-3 first for its place on Next.
    expect(shape(board).next[0]![1]).toEqual([
      "MCP-2",
      "MCP-5",
      "MCP-10",
      "MCP-7",
      "MCP-9",
      "MCP-3",
      "MCP-1",
    ]);
  });

  it("resolves another project's members in its plan, and ignores an unloaded one", () => {
    const items = [item("PUSH-2", "to-do", ["reviewer:ARCH-1", "reviewer:ARCH-2", "gone:OPS-1", "reviewer:ARCH-99"])];
    const elsewhere = new Map([["reviewer", [item("ARCH-1", "done"), item("ARCH-2", "in-progress"), item("ARCH-2.1")]]]);
    const [push] = nextBoard({ next: ["PUSH-2"], items, elsewhere }).next;
    expect(push!.members.map((m) => [m.ref, m.item.status, m.members])).toEqual([
      ["reviewer:ARCH-2", "in-progress", { done: 0, total: 1 }],
    ]);
    // Neither a dangling ref into a loaded plan nor an unloaded one is counted.
    expect(push!.progress).toEqual({ done: 1, review: 0, inProgress: 1, total: 2 });
  });

  it("keeps finished work finished when a plan it also needed isn't loaded", () => {
    const items = [item("PUSH-1", "to-do", ["MCP-1", "gone:OPS-1"]), item("MCP-1", "done")];
    const [push] = nextBoard({ next: ["PUSH-1"], items }).next;
    expect(push).toMatchObject({ members: [], progress: null, done: [{ ref: "MCP-1" }] });
  });

  it("counts a member's deps with its children, read in its own plan, context, dangling and unloaded ones aside", () => {
    const items = [
      item("PUSH-1", "to-do", ["MCP-1", "reviewer:ARCH-1"]),
      item("MCP-1", "to-do", ["DATA-1", "DATA-2", "CTX-1", "NOPE-1", "gone:OPS-1"]),
      item("MCP-1.1", "done"),
      item("DATA-1", "done"),
      item("DATA-2"),
      item("CTX-1", "context"),
    ];
    // ARCH-1's bare dep is its own plan's ARCH-2, not this plan's.
    const elsewhere = new Map([["reviewer", [item("ARCH-1", "to-do", ["ARCH-2"]), item("ARCH-2", "done")]]]);
    const [push] = nextBoard({ next: ["PUSH-1"], items, elsewhere }).next;
    expect(push!.members.map((m) => [m.ref, m.members])).toEqual([
      ["MCP-1", { done: 2, total: 3 }],
      ["reviewer:ARCH-1", { done: 1, total: 1 }],
    ]);
  });

  it("skips closed and unknown entries, and context members", () => {
    const items = [item("PUSH-1", "to-do", ["CTX-1"]), item("CTX-1", "context"), item("MCP-1", "done")];
    const board = nextBoard({ next: ["MCP-1", "NOPE-1", "PUSH-1"], items });
    expect(shape(board).next).toEqual([["PUSH-1", []]]);
    expect(board.next[0]!.position).toBe(3);
    expect(board.next[0]!.progress).toBeNull();
  });
});

describe("groupPlaces", () => {
  it("puts members of the same tile on one line and each entry of its own on its own, in the order first met", () => {
    const groups = groupPlaces([
      { ref: "MCP-3", tile: "PUSH-1" },
      { ref: "VIEW-5", tile: "VIEW-5" },
      { ref: "DATA-2", tile: "PUSH-1" },
      { ref: "PUSH-1", tile: "PUSH-1" },
      { ref: "CTX-4", tile: "PUSH-3" },
    ]);
    expect(groups.map(describeGroup)).toEqual([
      "MCP-3, DATA-2 already appear above in PUSH-1",
      "VIEW-5 already appears above as its own entry",
      "PUSH-1 already appears above as its own entry",
      "CTX-4 already appears above in PUSH-3",
    ]);
  });
});

describe("compareRefs", () => {
  it("orders numerically part by part, this project first", () => {
    expect(["MCP-10", "x:A-1", "MCP-9.2", "MCP-9", "CTX-3"].sort(compareRefs)).toEqual(["CTX-3", "MCP-9", "MCP-9.2", "MCP-10", "x:A-1"]);
  });
});

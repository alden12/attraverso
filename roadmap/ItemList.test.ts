import { describe, expect, it } from "vitest";
import type { RoadmapItem, Status } from "../scripts/tickets";
import type { Missing } from "./ItemRow";
import { foldText, tally } from "./ItemList";

const item = (id: string, status: Status): RoadmapItem => ({
  id,
  area: id.split("-")[0]!,
  status,
  title: id,
  deps: [],
  parent: null,
});

/** A plan of the given statuses by ref; any other ref is not in it. */
const resolver = (statuses: Record<string, Status>) => (ref: string): RoadmapItem | Missing =>
  statuses[ref] === undefined ? "not-in-plan" : item(ref, statuses[ref]);

describe("an item list's fold count (VIEW-85)", () => {
  it("counts done of all, with every status in the hover", () => {
    const counts = tally(["A-1.1", "A-1.2"], resolver({ "A-1.1": "done", "A-1.2": "to-do" }));
    expect(counts).toEqual({ done: 1, total: 2, breakdown: "1 done, 1 to-do" });
    expect(foldText(false, counts)).toBe("▸ 1/2");
    expect(foldText(true, counts)).toBe("▾ 1/2");
  });

  it("leaves context out of the count but names it in the hover", () => {
    const counts = tally(["A-1.1", "A-1.2"], resolver({ "A-1.1": "context", "A-1.2": "done" }));
    expect(counts).toEqual({ done: 1, total: 1, breakdown: "1 context, 1 done" });
    expect(foldText(false, counts)).toBe("▸ 1/1");
  });

  it("shows the arrow alone when every sub-item is context, rather than 0/0", () => {
    const counts = tally(["A-1.1", "A-1.2"], resolver({ "A-1.1": "context", "A-1.2": "context" }));
    expect(counts).toEqual({ done: 0, total: 0, breakdown: "2 context" });
    expect(foldText(false, counts)).toBe("▸");
    expect(foldText(true, counts)).toBe("▾");
  });

  it("skips a sub-item that can't be found, in the count and the hover", () => {
    const counts = tally(["A-1.1", "A-1.2"], resolver({ "A-1.1": "in-progress" }));
    expect(counts).toEqual({ done: 0, total: 1, breakdown: "1 in-progress" });
    expect(foldText(false, counts)).toBe("▸ 0/1");
  });

  it("orders the hover by status, not by the order the refs came in", () => {
    const statuses = { "A-1.1": "planning", "A-1.2": "done", "A-1.3": "review" } as const;
    expect(tally(["A-1.1", "A-1.2", "A-1.3"], resolver(statuses)).breakdown).toBe("1 done, 1 review, 1 planning");
  });
});

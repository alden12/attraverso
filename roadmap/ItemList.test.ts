import { describe, expect, it } from "vitest";
import type { RoadmapItem, Status } from "../scripts/tickets";
import type { Missing } from "./ItemRow";
import { progressOf, progressTitle } from "./ItemList";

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

describe("a row's sub-items' progress (VIEW-85)", () => {
  it("counts done and in review of all, and says both in the hover", () => {
    const progress = progressOf(["A-1.1", "A-1.2", "A-1.3"], resolver({ "A-1.1": "done", "A-1.2": "review", "A-1.3": "to-do" }));
    expect(progress).toEqual({ done: 1, review: 1, total: 3 });
    expect(progressTitle(progress)).toBe("1 of 3 done, 1 of 3 in review");
  });

  it("names review in the hover only when something is in it", () => {
    expect(progressTitle({ done: 2, review: 0, total: 5 })).toBe("2 of 5 done");
  });

  it("leaves context out, so sub-items all context have nothing to draw", () => {
    expect(progressOf(["A-1.1", "A-1.2"], resolver({ "A-1.1": "context", "A-1.2": "done" }))).toEqual({ done: 1, review: 0, total: 1 });
    expect(progressOf(["A-1.1"], resolver({ "A-1.1": "context" })).total).toBe(0);
  });

  it("skips a sub-item that can't be found, having no status to count", () => {
    expect(progressOf(["A-1.1", "A-1.9"], resolver({ "A-1.1": "in-progress" }))).toEqual({ done: 0, review: 0, total: 1 });
  });
});

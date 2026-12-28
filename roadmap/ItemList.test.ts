import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { STATUSES, type RoadmapItem, type Status } from "../scripts/tickets";
import type { Missing } from "./ItemRow";
import { depsNamedFrom, membersOf, ProgressRing, progressOf, progressTitle, ringStandsIn } from "./ItemList";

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
    expect(progress).toEqual({ done: 1, review: 1, inProgress: 0, total: 3 });
    expect(progressTitle(progress)).toBe("1 of 3 done, 1 of 3 in review");
  });

  it("names review in the hover only when something is in it", () => {
    expect(progressTitle({ done: 2, review: 0, inProgress: 0, total: 5 })).toBe("2 of 5 done");
  });

  it("counts in progress, named in the hover only when something is in it", () => {
    const progress = progressOf(["A-1.1", "A-1.2"], resolver({ "A-1.1": "in-progress", "A-1.2": "to-do" }));
    expect(progress).toEqual({ done: 0, review: 0, inProgress: 1, total: 2 });
    expect(progressTitle(progress)).toBe("0 of 2 done, 1 of 2 in progress");
  });

  it("leaves context out, so sub-items all context have nothing to draw", () => {
    expect(progressOf(["A-1.1", "A-1.2"], resolver({ "A-1.1": "context", "A-1.2": "done" }))).toEqual({ done: 1, review: 0, inProgress: 0, total: 1 });
    expect(progressOf(["A-1.1"], resolver({ "A-1.1": "context" })).total).toBe(0);
  });

  it("skips a sub-item that can't be found, having no status to count", () => {
    expect(progressOf(["A-1.1", "A-1.9"], resolver({ "A-1.1": "in-progress" }))).toEqual({ done: 0, review: 0, inProgress: 1, total: 1 });
  });
});

describe("what a row opens (VIEW-85)", () => {
  const statuses: Record<string, Status> = { "A-1.1": "to-do", "A-1.2": "done", "A-2": "done", "A-3": "in-progress", "A-4": "context" };
  const rows = (children: string[], deps: string[]) => ({
    resolve: (ref: string): RoadmapItem | Missing =>
      ref.startsWith("gone:") ? "plan-not-loaded" : statuses[ref] === undefined ? "not-in-plan" : item(ref, statuses[ref]),
    childrenOf: () => children,
    depsOf: () => deps,
  });

  it("lists its open sub-items and deps, as a Next lane does, and counts done ones too in its progress", () => {
    const members = membersOf("A-1", rows(["A-1.1", "A-1.2"], ["A-2", "A-3", "A-4"]));
    expect(members.children).toEqual(["A-1.1"]);
    expect(members.deps).toEqual(["A-3"]);
    expect(members.progress).toEqual({ done: 2, review: 0, inProgress: 1, total: 4 });
    // The done ones, not listed, counted for the row's caption.
    expect(members.done).toEqual(["A-1.2", "A-2"]);
  });

  it("opens only its done ones when every member is done", () => {
    const members = membersOf("A-1", rows(["A-1.2"], ["A-2"]));
    expect([...members.children, ...members.deps]).toEqual([]);
    expect(members.done).toEqual(["A-1.2", "A-2"]);
    expect(members.progress).toEqual({ done: 2, review: 0, inProgress: 0, total: 2 });
  });

  it("lists a dep that is also a sub-item once, as a sub-item", () => {
    expect(membersOf("A-1", rows(["A-1.1"], ["A-1.1", "A-3"])).deps).toEqual(["A-3"]);
  });

  it("keeps an unloaded plan's dep, which may be open, and drops a dangling one", () => {
    expect(membersOf("A-1", rows([], ["gone:B-1", "A-9"])).deps).toEqual(["gone:B-1"]);
  });
});

describe("an item's deps, named from the plan open here (VIEW-85)", () => {
  it("leaves this plan's own item's bare deps bare", () => {
    expect(depsNamedFrom("A-1", ["A-2", "other:B-1"], "apm")).toEqual(["A-2", "other:B-1"]);
  });

  it("scopes another plan's item's bare deps by that plan", () => {
    expect(depsNamedFrom("other:B-1", ["B-2", "B-3"], "apm")).toEqual(["other:B-2", "other:B-3"]);
  });

  it("unscopes a dep naming this plan by its key, and keeps one naming a third plan", () => {
    expect(depsNamedFrom("other:B-1", ["apm:A-2", "third:C-1"], "apm")).toEqual(["A-2", "third:C-1"]);
    expect(depsNamedFrom("A-1", ["apm:A-2"], "apm")).toEqual(["A-2"]);
  });

  it("keeps every scoped dep when no plan is open", () => {
    expect(depsNamedFrom("other:B-1", ["apm:A-2"], undefined)).toEqual(["apm:A-2"]);
  });
});

describe("ringStandsIn", () => {
  const some = { done: 1, review: 0, inProgress: 0, total: 3 };

  it("stands in for a to-do item's icon once a member is done, in review or in progress", () => {
    expect(ringStandsIn("to-do", { done: 0, review: 0, inProgress: 1, total: 2 })).toBe(true);
    expect(ringStandsIn("to-do", some)).toBe(true);
    expect(ringStandsIn("to-do", { done: 0, review: 1, inProgress: 0, total: 2 })).toBe(true);
  });

  it("leaves the icon when the ring would be empty, or there is nothing to count", () => {
    expect(ringStandsIn("to-do", { done: 0, review: 0, inProgress: 0, total: 2 })).toBe(false);
    expect(ringStandsIn("to-do", { done: 0, review: 0, inProgress: 0, total: 0 })).toBe(false);
    expect(ringStandsIn("to-do", null)).toBe(false);
  });

  it("stays once every member is done", () => {
    expect(ringStandsIn("to-do", { done: 2, review: 0, inProgress: 0, total: 2 })).toBe(true);
  });

  it("stands in for every status's icon but context's, done with members open included", () => {
    for (const status of ["planning", "in-progress", "review", "done"] as const) expect(ringStandsIn(status, some)).toBe(true);
    expect(ringStandsIn("context", some)).toBe(false);
  });
});

describe("ProgressRing's pieces (VIEW-91)", () => {
  const colours = (progress: Parameters<typeof progressTitle>[0]) =>
    [...renderToStaticMarkup(createElement(ProgressRing, { progress, status: "to-do" })).matchAll(/__piece"[^>]* stroke="([^"]+)"/g)].map(([, colour]) => colour);
  const [done, review, inProgress, rest] = [STATUSES.done.colour, STATUSES.review.colour, STATUSES["in-progress"].colour, "var(--line)"];

  it("draws one for each member, in its status's colour", () => {
    expect(colours({ done: 2, review: 1, inProgress: 1, total: 5 })).toEqual([done, done, review, inProgress, rest]);
  });

  it("keeps eight past eight members, a colour changing partway through one", () => {
    expect(colours({ done: 16, review: 0, inProgress: 0, total: 16 })).toEqual(Array(8).fill(done));
    // 3 of 12 is two pieces; 3 of 10 is two and a bit of the third.
    expect(colours({ done: 3, review: 0, inProgress: 0, total: 12 })).toEqual([done, done, ...Array(6).fill(rest)]);
    expect(colours({ done: 3, review: 0, inProgress: 0, total: 10 })).toEqual([done, done, done, ...Array(6).fill(rest)]);
  });
});

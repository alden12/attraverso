/** Mentions as edges (`CTX-18.1`): written when the text is, kept in the plan file, and never a dependency. */
import { describe, expect, it } from "vitest";
import { freshDb } from "../db/testing";
import { createProject } from "./projects";
import { createItem, deleteItem, editItem, getItem, getItemDetail } from "./items";
import { addComment, deleteComment, editComment, shortCommentId } from "./comments";
import { dependencyRefs } from "./dependencies";
import { refreshMentions } from "./mentions";
import { getNext, setNext } from "./next";
import { exportStore, importStore } from "../serialise/plan";
import type { Database } from "../db/client";
import type { OwnedProject } from "./owned";

const ACTOR = "test";

const mentionsOf = async (db: Database, project: OwnedProject, ref: string) => dependencyRefs(db, (await getItem(db, project.id, ref))!.id, "mentions");

async function plan() {
  const { db, ownerId } = await freshDb();
  const apm = await createProject(db, { key: "apm", name: "AI PM", type: "software", ownerId }, ACTOR);
  await createItem(db, { projectId: apm.id, area: "A", title: "one" }, ACTOR);
  await createItem(db, { projectId: apm.id, area: "A", title: "two" }, ACTOR);
  return { db, ownerId, apm };
}

describe("mentions are written with the text", () => {
  it("links what a new item's title and body name, and says what names nothing", async () => {
    const { db, apm } = await plan();
    const made = await createItem(db, { projectId: apm.id, area: "B", title: "after A-1", body: "Then A-2, not A-9, dated ISO-8601, and B-1 is itself." }, ACTOR);
    expect(made.linked).toEqual({ mentions: ["A-1", "A-2"], unknown: ["A-9"] }); // ISO is no area here, so just a word
    expect(await mentionsOf(db, apm, "B-1")).toEqual(["A-1", "A-2"]);
  });

  it("follows an edit to the title or body, and leaves them alone otherwise", async () => {
    const { db, apm } = await plan();
    await createItem(db, { projectId: apm.id, area: "B", title: "b", body: "A-1" }, ACTOR);
    expect((await editItem(db, { projectId: apm.id, ref: "B-1", body: "A-2 now" }, ACTOR)).linked?.mentions).toEqual(["A-2"]);
    expect((await editItem(db, { projectId: apm.id, ref: "B-1", start: "2026-12-03" }, ACTOR)).linked).toBeUndefined();
    expect(await mentionsOf(db, apm, "B-1")).toEqual(["A-2"]);
  });

  it("counts a comment's mentions as its item's, and drops them with the comment", async () => {
    const { db, apm } = await plan();
    const b = await createItem(db, { projectId: apm.id, area: "B", title: "b" }, ACTOR);
    const comment = await addComment(db, { projectId: apm.id, itemId: b.id, body: "Blocked on A-1." }, ACTOR);
    expect(comment.linked?.mentions).toEqual(["A-1"]);
    await editComment(db, apm.id, shortCommentId(comment.id), "Blocked on A-2.", ACTOR);
    expect(await mentionsOf(db, apm, "B-1")).toEqual(["A-2"]);
    await deleteComment(db, apm.id, shortCommentId(comment.id), ACTOR);
    expect(await mentionsOf(db, apm, "B-1")).toEqual([]);
  });

  it("tells a comment only of the refs it named that match nothing, not its item's", async () => {
    const { db, ownerId, apm } = await plan();
    const cloud = await createProject(db, { key: "cloud", name: "Cloud", type: "software", ownerId }, ACTOR);
    await createItem(db, { projectId: cloud.id, area: "B", title: "an area there" }, ACTOR);
    await createItem(db, { projectId: apm.id, area: "B", title: "b", body: "A-9 and cloud:B-7, neither there" }, ACTOR);
    const b = (await getItem(db, apm.id, "B-1"))!;
    // Naming only a live item: no line for the body's two bad refs, though the edges are still the whole item's.
    const fine = await addComment(db, { projectId: apm.id, itemId: b.id, body: "Done after A-1." }, ACTOR);
    expect(fine.linked).toEqual({ mentions: ["A-1"], unknown: [] });
    // Naming one of them, in this project the long way and in the other one: its own, written as the item's are.
    const repeated = await editComment(db, apm.id, shortCommentId(fine.id), "Still apm:A-9, and cloud:B-7.", ACTOR);
    expect(repeated.linked).toEqual({ mentions: [], unknown: ["A-9", "cloud:B-7"] });
    // Its own new bad ref, beside the body's.
    const typo = await addComment(db, { projectId: apm.id, itemId: b.id, body: "Or A-8?" }, ACTOR);
    expect(typo.linked?.unknown).toEqual(["A-8"]);
    // A deletion named nothing that still stands.
    expect((await deleteComment(db, apm.id, shortCommentId(typo.id), ACTOR)).linked?.unknown).toEqual([]);
  });

  it("keeps a mention of a project that isn't loaded, and checks one that is", async () => {
    const { db, ownerId, apm } = await plan();
    await createProject(db, { key: "cloud", name: "Cloud", type: "software", ownerId }, ACTOR);
    const made = await createItem(db, { projectId: apm.id, area: "B", title: "b", body: "elsewhere:X-1, apm:A-1 and cloud:OPS-1" }, ACTOR);
    // `apm:A-1` is this project written the long way; cloud is loaded and has no OPS-1.
    expect(made.linked).toEqual({ mentions: ["A-1", "elsewhere:X-1"], unknown: [] });
  });

  it("does not link a deleted item", async () => {
    const { db, apm } = await plan();
    await deleteItem(db, { projectId: apm.id, ref: "A-2" }, ACTOR);
    const made = await createItem(db, { projectId: apm.id, area: "B", title: "b", body: "A-1 and A-2" }, ACTOR);
    expect(made.linked).toEqual({ mentions: ["A-1"], unknown: ["A-2"] });
  });
});

describe("a mention is never a dependency", () => {
  it("leaves deps, Next's blockers and the cycle check to dependencies", async () => {
    const { db, apm } = await plan();
    // A-1 mentions A-2 and A-2 mentions A-1: a cycle of mentions, which is fine.
    await editItem(db, { projectId: apm.id, ref: "A-1", body: "See A-2." }, ACTOR);
    await editItem(db, { projectId: apm.id, ref: "A-2", body: "See A-1." }, ACTOR);
    // So A-1 may depend on A-2, though A-2 mentions A-1.
    await editItem(db, { projectId: apm.id, ref: "A-1", deps: ["A-2"] }, ACTOR);
    const detail = (await getItemDetail(db, apm.id, "A-2"))!;
    expect(detail.deps).toEqual([]);
    await setNext(db, apm.id, ["A-2", "A-1"], ACTOR);
    expect((await getNext(db, apm.id)).map((item) => [item.ref, item.blockedBy.map((b) => b.ref)])).toEqual([
      ["A-2", []], // mentions A-1, which is open, and is not blocked by it
      ["A-1", ["A-2"]],
    ]);
  });

  it("survives a dependency edit, and a dependency survives a mention edit", async () => {
    const { db, apm } = await plan();
    const b = await createItem(db, { projectId: apm.id, area: "B", title: "b", body: "A-1", deps: ["A-1"] }, ACTOR);
    await editItem(db, { projectId: apm.id, ref: "B-1", deps: [] }, ACTOR);
    expect(await mentionsOf(db, apm, "B-1")).toEqual(["A-1"]);
    await editItem(db, { projectId: apm.id, ref: "B-1", deps: ["A-1"] }, ACTOR);
    await editItem(db, { projectId: apm.id, ref: "B-1", body: "nothing" }, ACTOR);
    expect(await dependencyRefs(db, b.id)).toEqual(["A-1"]);
  });
});

describe("mentions in the plan file", () => {
  it("round-trip as their own key, loaded as written even when the text says otherwise", async () => {
    const origin = await plan();
    await createItem(origin.db, { projectId: origin.apm.id, area: "B", title: "b", body: "A-1, other:Z-1", deps: ["A-2"] }, ACTOR);
    const [exported] = (await exportStore(origin.db, origin.ownerId)).projects;
    const b = exported!.items.find((item) => item.ref === "B-1")!;
    expect([b.deps, b.mentions]).toEqual([["A-2"], ["A-1", "other:Z-1"]]);

    // A hand edit: the body changed, the list didn't. Loaded as written; the next write of the text corrects it.
    b.body = "A-2";
    const target = await freshDb();
    await importStore(target.db, { projects: [exported!] });
    const [loaded] = (await exportStore(target.db, target.ownerId)).projects;
    expect(loaded!.items.find((item) => item.ref === "B-1")!.mentions).toEqual(["A-1", "other:Z-1"]);
  });

  it("are filled in for a plan written before they were stored", async () => {
    const { db, ownerId, apm } = await plan();
    await createItem(db, { projectId: apm.id, area: "B", title: "b", body: "A-1" }, ACTOR);
    await editItem(db, { projectId: apm.id, ref: "A-1", body: "A-2" }, ACTOR);
    const [exported] = (await exportStore(db, ownerId)).projects;
    const target = await freshDb();
    await importStore(target.db, { projects: [{ ...exported!, items: exported!.items.map(({ mentions: _mentions, ...item }) => item) }] });
    const [project] = (await exportStore(target.db, target.ownerId)).projects;
    expect(project!.items.some((item) => item.mentions !== undefined)).toBe(false);
    const loaded = { ...apm, id: project!.id } as OwnedProject;
    expect(await refreshMentions(target.db, loaded.id, ACTOR)).toBe(2);
    expect(await mentionsOf(target.db, loaded, "B-1")).toEqual(["A-1"]);
  });
});

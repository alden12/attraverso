/** Mentions as edges (`CTX-18.1`): written when the text is, kept in the plan file, and never a dependency. */
import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { scopedDependencies } from "../db/schema";
import { freshDb } from "../db/testing";
import { createProject } from "./projects";
import { createItem, deleteItem, editItem, getItem, getItemDetail } from "./items";
import { addComment, deleteComment, editComment, shortCommentId } from "./comments";
import { dependencyRefs } from "./dependencies";
import { refreshAllMentions, refreshMentions } from "./mentions";
import { renameItems } from "./rename";
import { boardOf, setNext } from "./next";
import { exportStore, importStore } from "../serialise/plan";
import type { Database } from "../db/client";
import type { OwnedProject } from "./owned";

const ACTOR = "test";

/** The links a reader sees: the stored mentions that resolve, as `get_item` and the reply list them. */
const linkedOf = async (db: Database, project: OwnedProject, ref: string) =>
  (await mentionsOf(db, project, ref)).filter((mention) => !mention.startsWith(`${project.key}:`));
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
    // Stored, the unresolved ones too (`CTX-18.5`), so an item arriving on one of those refs can link it.
    expect(await mentionsOf(db, apm, "B-1")).toEqual(["A-1", "A-2", "apm:A-9", "apm:ISO-8601"]);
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
    const board = await boardOf(db, apm.id);
    // A-2 mentions A-1, which is open, and is not drawn as its work; A-1's dep is A-2, drawn higher up.
    expect(board.next.map((tile) => [tile.ref, tile.members.map((member) => member.ref), tile.elsewhere.map((away) => away.ref)])).toEqual([
      ["A-2", [], []],
      ["A-1", [], ["A-2"]],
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

describe("refreshAllMentions", () => {
  it("catches up every project's mentions, an unresolved one written before they were kept included", async () => {
    const { db, ownerId, apm } = await plan();
    await createProject(db, { key: "cloud", name: "Cloud", type: "software", ownerId }, ACTOR);
    const b = await createItem(db, { projectId: apm.id, area: "B", title: "b", body: "to follow in A-9" }, ACTOR);
    // As text written before this change left it: no row waiting on A-9.
    await db.delete(scopedDependencies).where(eq(scopedDependencies.itemId, b.id));
    expect(await refreshAllMentions(db, ACTOR)).toEqual([expect.objectContaining({ key: "apm" }), { key: "cloud", linked: 0 }]);
    await createItem(db, { projectId: apm.id, ref: "A-9", title: "nine" }, ACTOR);
    expect(await linkedOf(db, apm, "B-1")).toEqual(["A-9"]);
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

/**
 * `CTX-18.5`: whatever order things are written in, the edges end as writing every text now would leave them, which is
 * what `apm:check` recomputes, so a plan only the tools wrote is canonical. Each case compares the export before and
 * after that recompute.
 */
describe("the other end's write keeps mentions canonical", () => {
  async function canonical(db: Database, ownerId: string, projectIds: string[]) {
    const before = JSON.stringify(await exportStore(db, ownerId));
    for (const id of projectIds) await refreshMentions(db, id as OwnedProject["id"], ACTOR);
    expect(JSON.stringify(await exportStore(db, ownerId))).toEqual(before);
  }

  it("links a ref written before its item existed, once the item is created", async () => {
    const { db, ownerId, apm } = await plan();
    await createItem(db, { projectId: apm.id, area: "B", title: "b", body: "to follow in A-3" }, ACTOR);
    await createItem(db, { projectId: apm.id, area: "A", title: "three" }, ACTOR);
    expect(await linkedOf(db, apm, "B-1")).toEqual(["A-3"]);
    await canonical(db, ownerId, [apm.id]);
  });

  it("unlinks a deleted item, leaving its ref unresolved", async () => {
    const { db, ownerId, apm } = await plan();
    await createItem(db, { projectId: apm.id, area: "B", title: "b", body: "A-2" }, ACTOR);
    await deleteItem(db, { projectId: apm.id, ref: "A-2" }, ACTOR);
    expect(await linkedOf(db, apm, "B-1")).toEqual([]);
    await canonical(db, ownerId, [apm.id]);
  });

  it("keeps another project's mention of a deleted item as written", async () => {
    const { db, ownerId, apm } = await plan();
    const cloud = await createProject(db, { key: "cloud", name: "Cloud", type: "software", ownerId }, ACTOR);
    await createItem(db, { projectId: cloud.id, area: "OPS", title: "ops", body: "needs apm:A-2" }, ACTOR);
    await deleteItem(db, { projectId: apm.id, ref: "A-2" }, ACTOR);
    await canonical(db, ownerId, [apm.id, cloud.id]);
  });

  it("follows a rename that leaves the text as it was, and one whose new ref a text was waiting for", async () => {
    const { db, ownerId, apm } = await plan();
    await createItem(db, { projectId: apm.id, area: "B", title: "b", body: "A-1, and C-1 once it exists" }, ACTOR);
    await renameItems(db, { projectId: apm.id, renames: [{ from: "A-1", to: "C-1" }], rewriteMentions: false }, ACTOR);
    // The text still says A-1, now a tombstone, and C-1, which the moved item now holds.
    expect(await linkedOf(db, apm, "B-1")).toEqual(["C-1"]);
    await canonical(db, ownerId, [apm.id]);
  });

  it("moves another project's mention with its rewritten text in a default rename, onto a ref it was already waiting for", async () => {
    const { db, ownerId, apm } = await plan();
    const cloud = await createProject(db, { key: "cloud", name: "Cloud", type: "software", ownerId }, ACTOR);
    // Names the ref that moves and the one it moves onto, which nothing holds yet: two rows that become one.
    const ops = await createItem(db, { projectId: cloud.id, area: "OPS", title: "ops", body: "needs apm:A-2, then apm:C-1", deps: ["apm:A-2"] }, ACTOR);
    await createItem(db, { projectId: apm.id, area: "B", title: "b", body: "after A-2" }, ACTOR);
    await renameItems(db, { projectId: apm.id, renames: [{ from: "A-2", to: "C-1" }] }, ACTOR);
    expect(await linkedOf(db, apm, "B-1")).toEqual(["C-1"]);
    expect((await getItem(db, cloud.id, "OPS-1"))?.body).toBe("needs apm:C-1, then apm:C-1");
    expect(await dependencyRefs(db, ops.id)).toEqual(["apm:C-1"]);
    expect(await dependencyRefs(db, ops.id, "mentions")).toEqual(["apm:C-1"]);
    await canonical(db, ownerId, [apm.id, cloud.id]);
  });

  it("leaves another project's mention on the old ref when prose is left alone, while its dependency follows", async () => {
    const { db, ownerId, apm } = await plan();
    const cloud = await createProject(db, { key: "cloud", name: "Cloud", type: "software", ownerId }, ACTOR);
    const ops = await createItem(db, { projectId: cloud.id, area: "OPS", title: "ops", body: "needs apm:A-2", deps: ["apm:A-2"] }, ACTOR);
    await renameItems(db, { projectId: apm.id, renames: [{ from: "A-2", to: "C-1" }], rewriteMentions: false }, ACTOR);
    expect(await dependencyRefs(db, ops.id)).toEqual(["apm:C-1"]);
    expect(await dependencyRefs(db, ops.id, "mentions")).toEqual(["apm:A-2"]);
    await canonical(db, ownerId, [apm.id, cloud.id]);
  });

  it("follows a chain of renames that leaves the text naming the middle ref", async () => {
    const { db, ownerId, apm } = await plan();
    await createItem(db, { projectId: apm.id, area: "B", title: "b", body: "A-1 then A-2" }, ACTOR);
    await renameItems(db, { projectId: apm.id, renames: [{ from: "A-1", to: "A-2" }, { from: "A-2", to: "A-3" }], rewriteMentions: false }, ACTOR);
    // A-2 now holds what was A-1, and A-1 is a tombstone.
    expect(await linkedOf(db, apm, "B-1")).toEqual(["A-2"]);
    await canonical(db, ownerId, [apm.id]);
  });

  it("links a rename onto a ref a text was waiting for, with the text rewritten", async () => {
    const { db, ownerId, apm } = await plan();
    await createItem(db, { projectId: apm.id, area: "B", title: "b", body: "A-2 now, C-1 later" }, ACTOR);
    await renameItems(db, { projectId: apm.id, renames: [{ from: "A-1", to: "C-1" }] }, ACTOR);
    expect(await linkedOf(db, apm, "B-1")).toEqual(["A-2", "C-1"]);
    await canonical(db, ownerId, [apm.id]);
  });

  it("never links a renamed item to itself, whichever of its refs its own text names", async () => {
    const { db, ownerId, apm } = await plan();
    // Arriving on a ref its own text was waiting for, in both modes.
    await createItem(db, { projectId: apm.id, area: "B", title: "b", body: "will be C-1" }, ACTOR);
    await createItem(db, { projectId: apm.id, area: "B", title: "b", body: "will be C-2" }, ACTOR);
    // A deleted child moves with it, and its text is not read again, so it keeps no edges.
    await createItem(db, { projectId: apm.id, parent: "B-1", title: "gone", body: "see A-1 and Z-9" }, ACTOR);
    await deleteItem(db, { projectId: apm.id, ref: "B-1.1" }, ACTOR);
    await renameItems(db, { projectId: apm.id, renames: [{ from: "B-1", to: "C-1" }] }, ACTOR);
    const [exported] = (await exportStore(db, ownerId)).projects;
    expect(exported!.items.find((item) => item.ref === "C-1.1")!.mentions).toBeUndefined();
    await renameItems(db, { projectId: apm.id, renames: [{ from: "B-2", to: "C-2" }], rewriteMentions: false }, ACTOR);
    expect(await mentionsOf(db, apm, "C-1")).toEqual([]);
    expect(await mentionsOf(db, apm, "C-2")).toEqual([]);
    // Leaving a ref its own text names: it is a tombstone now, so the mention is unresolved.
    await createItem(db, { projectId: apm.id, area: "D", title: "D-1: d" }, ACTOR);
    await renameItems(db, { projectId: apm.id, renames: [{ from: "D-1", to: "E-1" }], rewriteMentions: false }, ACTOR);
    expect(await mentionsOf(db, apm, "E-1")).toEqual(["apm:D-1"]);
    await canonical(db, ownerId, [apm.id]);
  });

  it("gives a deleted item no links later, nor keeps the refs it was waiting on", async () => {
    const { db, ownerId, apm } = await plan();
    await createItem(db, { projectId: apm.id, area: "B", title: "b", body: "A-3 later" }, ACTOR);
    await deleteItem(db, { projectId: apm.id, ref: "B-1" }, ACTOR);
    await createItem(db, { projectId: apm.id, area: "A", title: "three" }, ACTOR);
    const [exported] = (await exportStore(db, ownerId)).projects;
    expect(exported!.items.find((item) => item.ref === "B-1")!.mentions).toBeUndefined();
    await canonical(db, ownerId, [apm.id]);
  });

  it("keeps no token that could never be a ref, written or loaded", async () => {
    const { db, ownerId, apm } = await plan();
    await createItem(db, { projectId: apm.id, area: "B", title: "b", body: "branch `imp-17-multi`, Apache-2.0, A-01, cloud:ops-3 and A-9" }, ACTOR);
    expect(await mentionsOf(db, apm, "B-1")).toEqual(["apm:A-9"]);
    // A hand-written file loads the same.
    const [exported] = (await exportStore(db, ownerId)).projects;
    const edited = { ...exported!, items: exported!.items.map((item) => (item.ref === "B-1" ? { ...item, mentions: ["A-9", "imp-17", "A-01"] } : item)) };
    const target = await freshDb();
    await importStore(target.db, { projects: [edited] });
    expect(await mentionsOf(target.db, { ...apm, id: exported!.id } as OwnedProject, "B-1")).toEqual(["apm:A-9"]);
    await canonical(db, ownerId, [apm.id]);
  });

  it("round-trips an unresolved mention through the plan file, written bare", async () => {
    const origin = await plan();
    await createItem(origin.db, { projectId: origin.apm.id, area: "B", title: "b", body: "A-1 and A-9" }, ACTOR);
    const [exported] = (await exportStore(origin.db, origin.ownerId)).projects;
    expect(exported!.items.find((item) => item.ref === "B-1")!.mentions).toEqual(["A-1", "A-9"]);
    const target = await freshDb();
    await importStore(target.db, { projects: [exported!] });
    await createItem(target.db, { projectId: exported!.id as OwnedProject["id"], area: "A", ref: "A-9", title: "nine" }, ACTOR);
    const loaded = { ...origin.apm, id: exported!.id } as OwnedProject;
    expect(await linkedOf(target.db, loaded, "B-1")).toEqual(["A-1", "A-9"]);
  });
});

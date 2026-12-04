/**
 * Renaming refs (`MCP-31`): a subtree moves with everything that points at it, a batch can swap, an old ref is never
 * reused (and a rename can be undone), and the prose, the map and other projects' edges follow.
 */
import { describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { freshDb } from "../db/testing";
import { events, items, sourceReferences } from "../db/schema";
import { createProject } from "./projects";
import { createItem, deleteItem, editItem, getItem, getItemDetail, listItems } from "./items";
import { addComment, listComments } from "./comments";
import { getSection, setSection } from "./context";
import { getNext, setNext } from "./next";
import { getLayout, setLayout } from "./layout";
import { renameItems, renamedTo, rewriteKeyedRefs, rewriteRefs } from "./rename";
import { dependencyRefs } from "./dependencies";
import { exportStore, importStore, misnumberedItems } from "../serialise/store";
import { ensureUser } from "./users";

const ACTOR = "test";

async function board() {
  const { db, ownerId, close } = await freshDb();
  const p = await createProject(db, { key: "apm", name: "AI PM", type: "software", ownerId }, ACTOR);
  const make = (input: { area?: string; parent?: string; title: string; deps?: string[]; body?: string }) => createItem(db, { projectId: p.id, ...input }, ACTOR);
  await make({ area: "MCP", title: "server" }); // MCP-1
  await make({ area: "MCP", title: "tools" }); // MCP-2
  await make({ parent: "MCP-2", title: "read tools" }); // MCP-2.1
  await make({ parent: "MCP-2", title: "write tools", deps: ["MCP-1"] }); // MCP-2.2
  await make({ area: "DATA", title: "schema", deps: ["MCP-2.1"] }); // DATA-1
  return { db, ownerId, close, p };
}

const refs = async (db: Awaited<ReturnType<typeof board>>["db"], projectId: Awaited<ReturnType<typeof board>>["p"]["id"]) =>
  (await listItems(db, { projectId })).map((item) => `${item.ref}:${item.title}`);

describe("renaming refs", () => {
  it("moves an item and its subtree to another area, with area, parent and sort path, and keeps what points at them", async () => {
    const { db, close, p } = await board();
    const before = await getItem(db, p.id, "MCP-2.2");
    await addComment(db, { projectId: p.id, itemId: before!.id, body: "careful with the schema" }, ACTOR);
    await setNext(db, p.id, ["MCP-2.2"], ACTOR);

    const result = await renameItems(db, { projectId: p.id, renames: [{ from: "MCP-2", to: "TOOL-1" }] }, ACTOR);

    expect(result.moved).toEqual([
      { from: "MCP-2", to: "TOOL-1" },
      { from: "MCP-2.1", to: "TOOL-1.1" },
      { from: "MCP-2.2", to: "TOOL-1.2" },
    ]);
    const after = await getItem(db, p.id, "TOOL-1.2");
    expect(after?.id).toBe(before?.id); // the same row, so its history is its own
    expect(after).toMatchObject({ areaKey: "TOOL", sortPath: "000001.000002", parentId: (await getItem(db, p.id, "TOOL-1"))!.id });
    expect(await dependencyRefs(db, after!.id)).toEqual(["MCP-1"]);
    expect(await dependencyRefs(db, (await getItem(db, p.id, "DATA-1"))!.id)).toEqual(["TOOL-1.1"]);
    expect((await listComments(db, { projectId: p.id, itemId: after!.id })).map((c) => c.body)).toEqual(["careful with the schema"]);
    expect((await getNext(db, p.id)).map((n) => n.ref)).toEqual(["TOOL-1.2"]);
    expect(await refs(db, p.id)).toEqual(["DATA-1:schema", "MCP-1:server", "TOOL-1:tools", "TOOL-1.1:read tools", "TOOL-1.2:write tools"]);
    // One event per item moved, as one operation.
    const renamed = await db.select().from(events).where(eq(events.kind, "renamed"));
    expect(renamed).toHaveLength(3);
    expect(new Set(renamed.map((e) => e.correlationId)).size).toBe(1);
    await close();
  });

  it("nests an item under another and lifts one out, which are the same operation", async () => {
    const { db, close, p } = await board();
    await renameItems(db, { projectId: p.id, renames: [{ from: "DATA-1", to: "MCP-2.3" }, { from: "MCP-2.1", to: "MCP-3" }] }, ACTOR);
    expect(await refs(db, p.id)).toEqual(["MCP-1:server", "MCP-2:tools", "MCP-2.2:write tools", "MCP-2.3:schema", "MCP-3:read tools"]);
    expect((await getItem(db, p.id, "MCP-3"))?.parentId).toBeNull();
    await close();
  });

  it("swaps two refs in one call", async () => {
    const { db, close, p } = await board();
    await renameItems(db, { projectId: p.id, renames: [{ from: "MCP-1", to: "MCP-2" }, { from: "MCP-2", to: "MCP-1" }] }, ACTOR);
    expect(await refs(db, p.id)).toEqual(["DATA-1:schema", "MCP-1:tools", "MCP-1.1:read tools", "MCP-1.2:write tools", "MCP-2:server"]);
    // MCP-1 and MCP-2 were each moved into; MCP-2's children's old refs weren't, so they stay spent under it.
    const deleted = (await db.select().from(items).where(eq(items.projectId, p.id))).filter((row) => row.deletedAt !== null);
    expect(deleted.map((row) => `${row.ref}:${row.title}`).sort()).toEqual(["MCP-2.1:Renamed to MCP-1.1", "MCP-2.2:Renamed to MCP-1.2"]);
    await close();
  });

  it("leaves a tombstone on an old ref, so the next item in that area doesn't reuse it", async () => {
    const { db, close, p } = await board();
    const result = await renameItems(db, { projectId: p.id, renames: [{ from: "MCP-2", to: "TOOL-1" }] }, ACTOR);
    expect(result.tombstones).toEqual(["MCP-2", "MCP-2.1", "MCP-2.2"]);
    const tomb = await getItem(db, p.id, "MCP-2");
    expect(tomb?.deletedAt).not.toBeNull();
    expect(renamedTo(tomb!)).toBe("TOOL-1");
    expect((await createItem(db, { projectId: p.id, area: "MCP", title: "next" }, ACTOR)).ref).toBe("MCP-3");
    await close();
  });

  it("can be undone: a rename may take back the tombstone its own chain left", async () => {
    const { db, close, p } = await board();
    await renameItems(db, { projectId: p.id, renames: [{ from: "MCP-2", to: "TOOL-1" }] }, ACTOR);
    await renameItems(db, { projectId: p.id, renames: [{ from: "TOOL-1", to: "TOOL-5" }] }, ACTOR);
    await renameItems(db, { projectId: p.id, renames: [{ from: "TOOL-5", to: "MCP-2" }] }, ACTOR);
    expect(await refs(db, p.id)).toEqual(["DATA-1:schema", "MCP-1:server", "MCP-2:tools", "MCP-2.1:read tools", "MCP-2.2:write tools"]);
    // TOOL-1 and TOOL-5 stay spent; MCP-2's own tombstones were taken back, not left beside it.
    const deleted = (await db.select().from(items).where(eq(items.projectId, p.id))).filter((row) => row.deletedAt !== null).map((row) => row.ref).sort();
    expect(deleted).toEqual(["TOOL-1", "TOOL-1.1", "TOOL-1.2", "TOOL-5", "TOOL-5.1", "TOOL-5.2"]);
    await close();
  });

  it("refuses a target that is taken, live or spent, and a move under itself, and changes nothing", async () => {
    const { db, close, p } = await board();
    await expect(renameItems(db, { projectId: p.id, renames: [{ from: "MCP-1", to: "DATA-1" }] }, ACTOR)).rejects.toThrow(/DATA-1 is already taken by: schema/);
    await renameItems(db, { projectId: p.id, renames: [{ from: "DATA-1", to: "DATA-2" }] }, ACTOR);
    await expect(renameItems(db, { projectId: p.id, renames: [{ from: "MCP-1", to: "DATA-1" }] }, ACTOR)).rejects.toThrow(/a ref is never reused/);
    await expect(renameItems(db, { projectId: p.id, renames: [{ from: "MCP-2", to: "MCP-2.1.1" }] }, ACTOR)).rejects.toThrow(/under itself/);
    await expect(renameItems(db, { projectId: p.id, renames: [{ from: "MCP-1", to: "NOPE-1.4" }] }, ACTOR)).rejects.toThrow(/needs a parent NOPE-1/);
    await expect(renameItems(db, { projectId: p.id, renames: [{ from: "MCP-2", to: "X-1" }, { from: "MCP-2.1", to: "Y-1" }] }, ACTOR)).rejects.toThrow(/moves with MCP-2/);
    expect(await refs(db, p.id)).toEqual(["DATA-2:schema", "MCP-1:server", "MCP-2:tools", "MCP-2.1:read tools", "MCP-2.2:write tools"]);
    await close();
  });

  it("refuses two rows landing on one ref, where one is a descendant carried by another rename", async () => {
    const { db, close, p } = await board();
    const both = /MCP-2.1 and DATA-1 would both become TOOL-1.1|DATA-1 and MCP-2.1 would both become TOOL-1.1/;
    await expect(renameItems(db, { projectId: p.id, renames: [{ from: "MCP-2", to: "TOOL-1" }, { from: "DATA-1", to: "TOOL-1.1" }] }, ACTOR)).rejects.toThrow(both);
    // The same with the order of the list reversed, and with the carried descendant a level deeper.
    await expect(renameItems(db, { projectId: p.id, renames: [{ from: "DATA-1", to: "TOOL-1.1" }, { from: "MCP-2", to: "TOOL-1" }] }, ACTOR)).rejects.toThrow(both);
    await createItem(db, { projectId: p.id, parent: "MCP-2.1", title: "list" }, ACTOR); // MCP-2.1.1
    await expect(renameItems(db, { projectId: p.id, renames: [{ from: "MCP-2", to: "TOOL-1" }, { from: "MCP-1", to: "TOOL-1.1.1" }] }, ACTOR)).rejects.toThrow(/MCP-2.1.1 and MCP-1 would both become TOOL-1.1.1|MCP-1 and MCP-2.1.1 would both become TOOL-1.1.1/);
    expect(await refs(db, p.id)).toEqual(["DATA-1:schema", "MCP-1:server", "MCP-2:tools", "MCP-2.1:read tools", "MCP-2.1.1:list", "MCP-2.2:write tools"]);
    await close();
  });

  it("refuses a rename that would nest an item and its dependency, in either direction", async () => {
    const { db, close, p } = await board();
    const nesting = /would be related by nesting.*remove DATA-1's dependency on MCP-2.1 first/;
    // A dependent moved under what it depends on, and the dependency moved under its dependent.
    await expect(renameItems(db, { projectId: p.id, renames: [{ from: "DATA-1", to: "MCP-2.1.1" }] }, ACTOR)).rejects.toThrow(nesting);
    await expect(renameItems(db, { projectId: p.id, renames: [{ from: "MCP-2", to: "DATA-1.1" }] }, ACTOR)).rejects.toThrow(nesting);
    // Both ends moving in one call, and a parent moved under its own child's dependency.
    await expect(renameItems(db, { projectId: p.id, renames: [{ from: "MCP-2", to: "TOOL-1" }, { from: "DATA-1", to: "TOOL-1.1.1" }] }, ACTOR)).rejects.toThrow(/TOOL-1.1.1 and TOOL-1.1 would be related by nesting/);
    await expect(renameItems(db, { projectId: p.id, renames: [{ from: "MCP-2", to: "MCP-1.1" }] }, ACTOR)).rejects.toThrow(/remove MCP-2.2's dependency on MCP-1 first/);
    expect(await refs(db, p.id)).toEqual(["DATA-1:schema", "MCP-1:server", "MCP-2:tools", "MCP-2.1:read tools", "MCP-2.2:write tools"]);
    await close();
  });

  it("says why a target's parent can't hold it: moving away, renamed, or not there", async () => {
    const { db, close, p } = await board();
    await expect(renameItems(db, { projectId: p.id, renames: [{ from: "MCP-2", to: "TOOL-1" }, { from: "MCP-1", to: "MCP-2.5" }] }, ACTOR)).rejects.toThrow(/MCP-2, which moves to TOOL-1 in this call; target its new ref instead/);
    await renameItems(db, { projectId: p.id, renames: [{ from: "MCP-2", to: "TOOL-1" }] }, ACTOR);
    await renameItems(db, { projectId: p.id, renames: [{ from: "TOOL-1", to: "TOOL-2" }] }, ACTOR);
    // A chain of two renames is followed to its end.
    await expect(renameItems(db, { projectId: p.id, renames: [{ from: "MCP-1", to: "MCP-2.5" }] }, ACTOR)).rejects.toThrow(/MCP-2, which was renamed to TOOL-2; target that instead/);
    // The chain's end moving in the same call: the suggestion is where it is going, which a retry accepts.
    await expect(renameItems(db, { projectId: p.id, renames: [{ from: "TOOL-2", to: "TOOL-3" }, { from: "MCP-1", to: "MCP-2.5" }] }, ACTOR)).rejects.toThrow(/MCP-2, which was renamed to TOOL-3; target that instead/);
    // A chain ending at a deleted item suggests nothing, since that end would be refused too.
    for (const ref of ["TOOL-2.1", "TOOL-2.2", "TOOL-2"]) await deleteItem(db, { projectId: p.id, ref }, ACTOR);
    await expect(renameItems(db, { projectId: p.id, renames: [{ from: "MCP-1", to: "MCP-2.5" }] }, ACTOR)).rejects.toThrow(/MCP-2, which isn't in this project/);
    await expect(renameItems(db, { projectId: p.id, renames: [{ from: "MCP-1", to: "NOPE-1.4" }] }, ACTOR)).rejects.toThrow(/NOPE-1, which isn't in this project/);
    await close();
  });

  it("rewrites mentions in this project's prose, and the quotes its sources vouched for", async () => {
    const { db, close, p } = await board();
    await editItem(db, { projectId: p.id, ref: "DATA-1", body: "Built on MCP-2 and MCP-2.1 [ref a1]; not MCP-21, nor apm:MCP-2." , sources: { a1: { source: "user", detail: "Alden" } } }, ACTOR);
    await addComment(db, { projectId: p.id, itemId: (await getItem(db, p.id, "MCP-1"))!.id, body: "see MCP-2." }, ACTOR);

    const result = await renameItems(db, { projectId: p.id, renames: [{ from: "MCP-2", to: "TOOL-1" }] }, ACTOR);

    // A keyed mention of this project's own item is rewritten too, keeping its key (MCP-31.1).
    expect((await getItem(db, p.id, "DATA-1"))?.body).toBe("Built on TOOL-1 and TOOL-1.1 [ref a1]; not MCP-21, nor apm:TOOL-1.");
    expect((await getItemDetail(db, p.id, "MCP-1"))?.comments.map((c) => c.body)).toEqual(["see TOOL-1."]);
    const [quote] = await db.select().from(sourceReferences).where(and(eq(sourceReferences.projectId, p.id), eq(sourceReferences.key, "a1")));
    expect(quote?.quotedText).not.toMatch(/MCP-2\b/);
    expect(result.mentions).toEqual(expect.arrayContaining([{ item: "DATA-1", times: 3 }, expect.objectContaining({ on: "MCP-1", times: 1 })]));
    await close();
  });

  it("reports a comment on a moved item by its new ref, and leaves prose that doesn't mention one untouched", async () => {
    const { db, close, p } = await board();
    // On MCP-2.2, which moves with MCP-2: the reply has to name where the item went, not where it was.
    await addComment(db, { projectId: p.id, itemId: (await getItem(db, p.id, "MCP-2.2"))!.id, body: "blocked on MCP-2.1" }, ACTOR);
    // Also on MCP-2.2, so it is a candidate and really reaches `rewriteRefs` (an item with no edge to a moved one is
    // never read): `MCP-21` must not be taken for `MCP-2` followed by a `1`, so it stays and is not counted.
    await addComment(db, { projectId: p.id, itemId: (await getItem(db, p.id, "MCP-2.2"))!.id, body: "nothing to do with it; MCP-21 is another item" }, ACTOR);

    const result = await renameItems(db, { projectId: p.id, renames: [{ from: "MCP-2", to: "TOOL-1" }] }, ACTOR);

    expect(result.mentions).toEqual([expect.objectContaining({ on: "TOOL-1.2", times: 1 })]);
    expect((await getItemDetail(db, p.id, "TOOL-1.2"))?.comments.map((c) => c.body).sort()).toEqual(["blocked on TOOL-1.1", "nothing to do with it; MCP-21 is another item"]);
    await close();
  });

  it("rewrites a mention in a context item, as in any other item", async () => {
    const { db, close, p } = await board();
    const architecture = await setSection(db, { projectId: p.id, heading: "Architecture", content: "The tools live under MCP-2, the server under MCP-1." }, ACTOR);
    await setSection(db, { projectId: p.id, heading: "Unrelated", content: "Nothing about tools here." }, ACTOR);

    const result = await renameItems(db, { projectId: p.id, renames: [{ from: "MCP-2", to: "TOOL-1" }] }, ACTOR);

    expect(await getSection(db, p.id, "Architecture")).toMatchObject({ content: "The tools live under TOOL-1, the server under MCP-1." });
    expect(await getSection(db, p.id, "Unrelated")).toMatchObject({ content: "Nothing about tools here." });
    expect(result.mentions).toEqual([{ item: architecture.ref, times: 1 }]);
    await close();
  });

  it("leaves prose alone when asked to", async () => {
    const { db, close, p } = await board();
    await editItem(db, { projectId: p.id, ref: "DATA-1", body: "Built on MCP-2." }, ACTOR);
    const result = await renameItems(db, { projectId: p.id, renames: [{ from: "MCP-2", to: "TOOL-1" }], rewriteMentions: false }, ACTOR);
    expect((await getItem(db, p.id, "DATA-1"))?.body).toBe("Built on MCP-2.");
    expect(result.mentions).toEqual([]);
    await close();
  });

  it("moves the edges other projects scope at a moved ref", async () => {
    const { db, ownerId, close, p } = await board();
    const cloud = await createProject(db, { key: "cloud", name: "Cloud", type: "software", ownerId }, ACTOR);
    await createItem(db, { projectId: cloud.id, area: "OPS", title: "deploy", deps: ["apm:MCP-2.1"] }, ACTOR);
    const result = await renameItems(db, { projectId: p.id, renames: [{ from: "MCP-2", to: "TOOL-1" }] }, ACTOR);
    expect(result.scopedEdges).toBe(1);
    expect(await dependencyRefs(db, (await getItem(db, cloud.id, "OPS-1"))!.id)).toEqual(["apm:TOOL-1.1"]);
    // Logged in the project that owns the edge, under the rename's correlation id.
    const ops = (await getItem(db, cloud.id, "OPS-1"))!;
    const [logged] = await db.select().from(events).where(and(eq(events.projectId, cloud.id), eq(events.kind, "dependency-retargeted")));
    expect(logged?.entityId).toBe(ops.id);
    const [renamed] = await db.select().from(events).where(and(eq(events.projectId, p.id), eq(events.kind, "renamed")));
    expect(logged?.correlationId).toBe(renamed?.correlationId);
    await close();
  });

  it("swaps the edges other projects scope at two swapped refs, dependencies and keyed mentions alike", async () => {
    const { db, ownerId, close, p } = await board();
    const cloud = await createProject(db, { key: "cloud", name: "Cloud", type: "software", ownerId }, ACTOR);
    const one = await createItem(db, { projectId: cloud.id, area: "OPS", title: "on one", deps: ["apm:MCP-1"], body: "Uses apm:MCP-1." }, ACTOR);
    const two = await createItem(db, { projectId: cloud.id, area: "OPS", title: "on two", deps: ["apm:MCP-2"], body: "Uses apm:MCP-2." }, ACTOR);
    // Names both sides, which is what a single UPDATE ... CASE would trip over on the primary key mid-swap.
    const both = await createItem(db, { projectId: cloud.id, area: "OPS", title: "on both", deps: ["apm:MCP-1", "apm:MCP-2"] }, ACTOR);

    const result = await renameItems(db, { projectId: p.id, renames: [{ from: "MCP-1", to: "MCP-2" }, { from: "MCP-2", to: "MCP-1" }] }, ACTOR);

    expect(await dependencyRefs(db, one.id)).toEqual(["apm:MCP-2"]);
    expect(await dependencyRefs(db, two.id)).toEqual(["apm:MCP-1"]);
    expect(await dependencyRefs(db, both.id)).toEqual(["apm:MCP-1", "apm:MCP-2"]);
    // A keyed mention's edge follows the item, and agrees with its rewritten text.
    expect(await dependencyRefs(db, one.id, "mentions")).toEqual(["apm:MCP-2"]);
    expect((await getItem(db, cloud.id, one.ref))?.body).toBe("Uses apm:MCP-2.");
    expect(await dependencyRefs(db, two.id, "mentions")).toEqual(["apm:MCP-1"]);
    expect((await getItem(db, cloud.id, two.ref))?.body).toBe("Uses apm:MCP-1.");
    expect(result.scopedEdges).toBe(4); // the dependencies only; mentions move with their text
    await close();
  });

  it("rewrites keyed mentions in the owner's other projects and its own, logged where the text changed", async () => {
    const { db, ownerId, close, p } = await board();
    const cloud = await createProject(db, { key: "cloud", name: "Cloud", type: "software", ownerId }, ACTOR);
    const ops = await createItem(db, { projectId: cloud.id, area: "OPS", title: "deploy", body: "Needs apm:MCP-2.1, not cloud:MCP-2 or MCP-2." }, ACTOR);
    await addComment(db, { projectId: cloud.id, itemId: ops.id, body: "Blocked on apm:MCP-2." }, ACTOR);
    await createItem(db, { projectId: p.id, area: "DOC", title: "notes", body: "See apm:MCP-2 and MCP-2." }, ACTOR);
    const result = await renameItems(db, { projectId: p.id, renames: [{ from: "MCP-2", to: "TOOL-1" }] }, ACTOR);

    expect((await getItem(db, cloud.id, "OPS-1"))?.body).toBe("Needs apm:TOOL-1.1, not cloud:MCP-2 or MCP-2.");
    expect((await listComments(db, { projectId: cloud.id, itemId: ops.id }))[0]?.body).toBe("Blocked on apm:TOOL-1.");
    expect((await getItem(db, p.id, "DOC-1"))?.body).toBe("See apm:TOOL-1 and TOOL-1.");
    expect(result.mentions).toEqual(expect.arrayContaining([expect.objectContaining({ item: "cloud:OPS-1" }), expect.objectContaining({ on: "cloud:OPS-1" })]));
    const logged = await db.select().from(events).where(and(eq(events.projectId, cloud.id), eq(events.kind, "mentions-renamed")));
    expect(logged).toHaveLength(2);
    await close();
  });

  it("rewrites both forms in this project in one pass: one reply entry and one event per row", async () => {
    const { db, close, p } = await board();
    const doc = await createItem(db, { projectId: p.id, area: "DOC", title: "notes", body: "See apm:MCP-2 and MCP-2." }, ACTOR);
    const comment = await addComment(db, { projectId: p.id, itemId: doc.id, body: "MCP-2, or apm:MCP-2.1" }, ACTOR);
    const result = await renameItems(db, { projectId: p.id, renames: [{ from: "MCP-2", to: "TOOL-1" }] }, ACTOR);

    expect((await listComments(db, { projectId: p.id, itemId: doc.id }))[0]?.body).toBe("TOOL-1, or apm:TOOL-1.1");
    expect(result.mentions.filter((m) => "item" in m && m.item === "DOC-1")).toEqual([{ item: "DOC-1", times: 2 }]);
    expect(result.mentions.filter((m) => "comment" in m && m.comment === comment.id)).toEqual([{ comment: comment.id, on: "DOC-1", times: 2 }]);
    const logged = await db.select().from(events).where(and(eq(events.projectId, p.id), eq(events.kind, "mentions-renamed")));
    expect(logged.filter((e) => e.entityId === doc.id || e.entityId === comment.id)).toHaveLength(2);
    await close();
  });

  it("never touches another owner's project, whose own key may be the same", async () => {
    const { db, close, p } = await board();
    const stranger = await ensureUser(db, { issuer: "https://idp.example/auth/v1", subject: "sub-stranger" });
    const theirs = await createProject(db, { key: "apm", name: "Theirs", type: "software", ownerId: stranger.id }, ACTOR);
    const item = await createItem(db, { projectId: theirs.id, area: "OPS", title: "apm:MCP-2", body: "Needs apm:MCP-2 and MCP-2." }, ACTOR);
    await addComment(db, { projectId: theirs.id, itemId: item.id, body: "apm:MCP-2" }, ACTOR);
    await renameItems(db, { projectId: p.id, renames: [{ from: "MCP-2", to: "TOOL-1" }] }, ACTOR);

    expect(await getItem(db, theirs.id, "OPS-1")).toMatchObject({ title: "apm:MCP-2", body: "Needs apm:MCP-2 and MCP-2." });
    expect((await listComments(db, { projectId: theirs.id, itemId: item.id }))[0]?.body).toBe("apm:MCP-2");
    await close();
  });

  it("leaves keyed mentions alone when asked to leave prose alone", async () => {
    const { db, ownerId, close, p } = await board();
    const cloud = await createProject(db, { key: "cloud", name: "Cloud", type: "software", ownerId }, ACTOR);
    await createItem(db, { projectId: cloud.id, area: "OPS", title: "deploy", body: "Needs apm:MCP-2." }, ACTOR);
    await renameItems(db, { projectId: p.id, renames: [{ from: "MCP-2", to: "TOOL-1" }], rewriteMentions: false }, ACTOR);
    expect((await getItem(db, cloud.id, "OPS-1"))?.body).toBe("Needs apm:MCP-2.");
    await close();
  });

  it("nests an item under one it mentions, or one that mentions it: a mention is not a dependency", async () => {
    const { db, close, p } = await board();
    await editItem(db, { projectId: p.id, ref: "MCP-1", body: "Serves DATA-1." }, ACTOR);
    await editItem(db, { projectId: p.id, ref: "DATA-1", body: "Read by MCP-1, and MCP-2.1 is its dependency." }, ACTOR);
    // DATA-1 under MCP-1, which mentions it and which it mentions; the dependency on MCP-2.1 still refuses one there.
    await renameItems(db, { projectId: p.id, renames: [{ from: "DATA-1", to: "MCP-1.1" }] }, ACTOR);
    expect(await refs(db, p.id)).toContain("MCP-1.1:schema");
    await expect(renameItems(db, { projectId: p.id, renames: [{ from: "MCP-1.1", to: "MCP-2.1.1" }] }, ACTOR)).rejects.toThrow(/would be related by nesting/);
    await close();
  });

  it("keeps a place on the map through a renumber, drops it on a change of container, and keeps descendants'", async () => {
    const { db, close, p } = await board();
    await setLayout(db, p.id, { "area:MCP": { x: 0, y: 0 }, "MCP-1": { x: 10, y: 20 }, "MCP-2": { x: 200, y: 20 }, "MCP-2.1": { x: 5, y: 5 } }, ACTOR);
    const result = await renameItems(db, { projectId: p.id, renames: [{ from: "MCP-1", to: "MCP-7" }, { from: "MCP-2", to: "TOOL-1" }] }, ACTOR);
    expect(result.unplaced).toEqual(["TOOL-1"]);
    expect(await getLayout(db, p.id)).toEqual({ "area:MCP": { x: 0, y: 0 }, "MCP-7": { x: 10, y: 20 }, "TOOL-1.1": { x: 5, y: 5 } });
    await close();
  });

  it("round-trips through the plan file, tombstones included", async () => {
    const { db, ownerId, close, p } = await board();
    await renameItems(db, { projectId: p.id, renames: [{ from: "MCP-2", to: "TOOL-1" }] }, ACTOR);
    const exported = await exportStore(db, ownerId);
    await close();

    const second = await freshDb();
    await importStore(second.db, { ...exported, projects: exported.projects.map((project) => ({ ...project })) });
    expect(await exportStore(second.db, second.ownerId)).toEqual(exported);
    await second.close();
  });
});

describe("rename order", () => {
  it("lists tombstones by number, not as text: MCP-2 and its sub-items before MCP-10", async () => {
    const { db, close, p } = await board();
    for (let n = 3; n <= 10; n += 1) await createItem(db, { projectId: p.id, area: "MCP", title: `item ${n}` }, ACTOR);
    const result = await renameItems(db, { projectId: p.id, renames: [{ from: "MCP-10", to: "TOOL-1" }, { from: "MCP-2", to: "TOOL-2" }] }, ACTOR);
    expect(result.tombstones).toEqual(["MCP-2", "MCP-2.1", "MCP-2.2", "MCP-10"]);
    await close();
  });
});

describe("misnumberedItems", () => {
  it("names an item whose sort path a hand rename left behind, and passes one the tool renamed", async () => {
    const { db, ownerId, close, p } = await board();
    await renameItems(db, { projectId: p.id, renames: [{ from: "MCP-2", to: "TOOL-1" }] }, ACTOR);
    const store = await exportStore(db, ownerId);
    await close();
    expect(misnumberedItems(store)).toEqual([]);
    const hand = { ...store, projects: store.projects.map((project) => ({ ...project, items: project.items.map((item) => (item.ref === "MCP-1" ? { ...item, ref: "MCP-9" } : item)) })) };
    expect(misnumberedItems(hand)).toEqual(["apm: MCP-9 has sort_path 000001, but its ref's is 000009"]);
  });
});

describe("rewriteRefs", () => {
  const map = new Map([
    ["MCP-3", "X-1"],
    ["MCP-3.1", "X-1.1"],
  ]);
  it("rewrites whole refs only, the nested one by its own entry", () => {
    expect(rewriteRefs("MCP-3, MCP-3.1, MCP-31, MCP-3.12, XMCP-3, apm:MCP-3, (MCP-3). `MCP-3`", map)).toEqual({
      text: "X-1, X-1.1, MCP-31, MCP-3.12, XMCP-3, apm:MCP-3, (X-1). `X-1`",
      times: 4,
    });
  });
});

describe("rewriteKeyedRefs", () => {
  const map = new Map([
    ["MCP-3", "X-1"],
    ["MCP-3.1", "X-1.1"],
  ]);
  it("rewrites the key's mentions only, keeping the key, by rewriteRefs' boundaries", () => {
    expect(rewriteKeyedRefs("apm:MCP-3, apm:MCP-3.1, apm:MCP-31, xapm:MCP-3, other:MCP-3, MCP-3, (apm:MCP-3).", "apm", map)).toEqual({
      text: "apm:X-1, apm:X-1.1, apm:MCP-31, xapm:MCP-3, other:MCP-3, MCP-3, (apm:X-1).",
      times: 3,
    });
  });
});

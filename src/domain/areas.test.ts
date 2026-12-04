/**
 * Areas as the project's map (`PROJ-8`/`VIEW-26` follow-on). The rule under test is that the *set* of areas
 * comes from the items and the metadata only decorates it - because filing an item writes no `areas` row (only
 * `setArea` does), so a listing driven by that table would omit every area nobody has named.
 */
import { describe, expect, it } from "vitest";
import { freshDb } from "../db/testing";
import { areas } from "../db/schema";
import { createProject } from "./projects";
import { createItem, deleteItem, editItem, setStatus } from "./items";
import { stringify } from "yaml";
import { exportStore, importStore, parseStore } from "../serialise/plan";
import { listAreas, MAX_AREA_DESCRIPTION, MAX_AREA_NAME, MAX_SHOW_RECENT, MIN_AREA_BODY, setArea } from "./areas";

const ACTOR = "test";
const project = (db: Awaited<ReturnType<typeof freshDb>>["db"], ownerId: string) =>
  createProject(db, { key: "apm", name: "AI PM", type: "software", ownerId }, ACTOR);

describe("listAreas", () => {
  it("lists an area that has no metadata row, because creating an item does not create one", async () => {
    // The finding this module exists for: `createItem` sets `areaKey` on the item and stops. Listing the
    // `areas` table would have returned nothing at all here.
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    await createItem(db, { projectId: p.id, area: "MCP", title: "server" }, ACTOR);
    expect(await db.select().from(areas)).toHaveLength(0);

    expect(await listAreas(db, p.id)).toEqual([{ key: "MCP", name: null, description: null, maxBody: null, showRecent: null, open: 1, total: 1 }]);
    await close();
  });

  it("counts open separately from total, and drops soft-deleted items from both", async () => {
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    for (const title of ["one", "two", "three"]) await createItem(db, { projectId: p.id, area: "MCP", title }, ACTOR);
    await setStatus(db, { projectId: p.id, ref: "MCP-1", status: "done" }, ACTOR);
    await deleteItem(db, { projectId: p.id, ref: "MCP-3" }, ACTOR);

    // A deleted item is in neither count: it is not work left, and it is not work that was done.
    expect(await listAreas(db, p.id)).toEqual([{ key: "MCP", name: null, description: null, maxBody: null, showRecent: null, open: 1, total: 2 }]);
    await close();
  });

  it("does not count a context item as open, since it is known rather than to do (CTX-19)", async () => {
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    await createItem(db, { projectId: p.id, area: "DATA", title: "schema" }, ACTOR);
    await createItem(db, { projectId: p.id, area: "DATA", title: "the storage model", status: "context" }, ACTOR);

    expect(await listAreas(db, p.id)).toEqual([{ key: "DATA", name: null, description: null, maxBody: null, showRecent: null, open: 1, total: 2 }]);
    await close();
  });

  it("puts named areas in their stated order and unnamed ones after, alphabetically", async () => {
    // The named ones are the project's declared structure; an unnamed one is a prefix that appeared. Sorting
    // the declared ones first is the right way round.
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    for (const area of ["MCP", "DATA", "ZZZ", "AAA"]) await createItem(db, { projectId: p.id, area, title: "t" }, ACTOR);
    await db.insert(areas).values([
      { projectId: p.id, key: "DATA", name: "Storage", sortOrder: 1 },
      { projectId: p.id, key: "MCP", name: "The server", sortOrder: 2 },
    ]);

    expect((await listAreas(db, p.id)).map((a) => a.key)).toEqual(["DATA", "MCP", "AAA", "ZZZ"]);
    expect((await listAreas(db, p.id))[0]!.name).toBe("Storage");
    await close();
  });
});

describe("setArea (PROJ-3)", () => {
  it("names an area the first time, keeps what is not passed after that, and clears a description with null", async () => {
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    await createItem(db, { projectId: p.id, area: "VIEW", title: "graph" }, ACTOR);

    expect(await setArea(db, p.id, { key: "view", name: "Viewer" }, ACTOR)).toEqual({ key: "VIEW", name: "Viewer", description: null, maxBody: null, showRecent: null });
    await setArea(db, p.id, { key: "VIEW", description: "Everything you see in the browser." }, ACTOR);
    expect(await listAreas(db, p.id)).toEqual([
      { key: "VIEW", name: "Viewer", description: "Everything you see in the browser.", maxBody: null, showRecent: null, open: 1, total: 1 },
    ]);
    await setArea(db, p.id, { key: "VIEW", description: null }, ACTOR);
    expect((await listAreas(db, p.id))[0]).toMatchObject({ name: "Viewer", description: null });
    await close();
  });

  it("takes the key as the name when a first call only describes, and puts a new row after the named ones", async () => {
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    for (const area of ["MCP", "DATA"]) await createItem(db, { projectId: p.id, area, title: "x" }, ACTOR);
    await setArea(db, p.id, { key: "MCP", name: "The tools" }, ACTOR);
    await setArea(db, p.id, { key: "DATA", description: "Storage." }, ACTOR);
    // MCP was named first, so it still leads, rather than DATA's alphabetical place.
    expect((await listAreas(db, p.id)).map((a) => [a.key, a.name])).toEqual([
      ["MCP", "The tools"],
      ["DATA", "DATA"],
    ]);
    await close();
  });

  it("refuses a key that is not a prefix, an empty or overlong name, and a description past the cap, naming where a longer account goes", async () => {
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    await expect(setArea(db, p.id, { key: "VIEW-1", name: "x" }, ACTOR)).rejects.toThrow(/not an area key/);
    await expect(setArea(db, p.id, { key: "VIEW", name: "  " }, ACTOR)).rejects.toThrow(/cannot be empty/);
    await expect(setArea(db, p.id, { key: "VIEW", name: "x".repeat(MAX_AREA_NAME + 1) }, ACTOR)).rejects.toThrow(/description/);
    await expect(setArea(db, p.id, { key: "VIEW", description: "x".repeat(MAX_AREA_DESCRIPTION + 1) }, ACTOR)).rejects.toThrow(/context item/);
    await close();
  });
});

describe("an area's body limit (CTX-18.2)", () => {
  it("refuses a longer body on create and edit, naming where the rest goes, and allows one that fits", async () => {
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    expect(await setArea(db, p.id, { key: "LOG", maxBody: 60 }, ACTOR)).toMatchObject({ key: "LOG", maxBody: 60 });
    await createItem(db, { projectId: p.id, area: "LOG", title: "Memory design", body: "CTX-18, CTX-18.1" }, ACTOR);
    await expect(createItem(db, { projectId: p.id, area: "LOG", title: "too long", body: "x".repeat(61) }, ACTOR)).rejects.toThrow(
      /at most 60 characters \(this is 61\).*add_comment/,
    );
    await expect(editItem(db, { projectId: p.id, ref: "LOG-1", body: "y".repeat(61) }, ACTOR)).rejects.toThrow(/at most 60/);
    // A title edit never meets it, and other areas have no limit.
    await editItem(db, { projectId: p.id, ref: "LOG-1", title: "Medium-term memory design" }, ACTOR);
    await createItem(db, { projectId: p.id, area: "CTX", title: "long", body: "z".repeat(500) }, ACTOR);
    await close();
  });

  it("is removed with null, refuses a limit below the minimum, and lists with the area", async () => {
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    await expect(setArea(db, p.id, { key: "LOG", maxBody: MIN_AREA_BODY - 1 }, ACTOR)).rejects.toThrow(/at least/);
    await expect(setArea(db, p.id, { key: "LOG", maxBody: 50.5 }, ACTOR)).rejects.toThrow(/whole number/);
    await setArea(db, p.id, { key: "LOG", maxBody: 50 }, ACTOR);
    await createItem(db, { projectId: p.id, area: "LOG", title: "one" }, ACTOR);
    expect((await listAreas(db, p.id))[0]).toMatchObject({ key: "LOG", maxBody: 50 });
    // Naming it later leaves the limit alone; null removes it.
    await setArea(db, p.id, { key: "LOG", name: "Log" }, ACTOR);
    expect((await listAreas(db, p.id))[0]).toMatchObject({ name: "Log", maxBody: 50 });
    await setArea(db, p.id, { key: "LOG", maxBody: null }, ACTOR);
    await editItem(db, { projectId: p.id, ref: "LOG-1", body: "w".repeat(200) }, ACTOR);
    await close();
  });

  it("round-trips through the plan file, and a body already past it still loads", async () => {
    const origin = await freshDb();
    const p = await project(origin.db, origin.ownerId);
    await createItem(origin.db, { projectId: p.id, area: "LOG", title: "written before the limit", body: "v".repeat(100) }, ACTOR);
    await setArea(origin.db, p.id, { key: "LOG", maxBody: 50 }, ACTOR);
    const store = await exportStore(origin.db, origin.ownerId);
    expect(store.projects[0]?.areas).toMatchObject([{ key: "LOG", max_body: 50 }]);
    await origin.close();

    const target = await freshDb();
    await importStore(target.db, store);
    const [loaded] = (await exportStore(target.db, target.ownerId)).projects;
    expect(loaded?.areas).toMatchObject([{ key: "LOG", max_body: 50 }]);
    expect(loaded?.items.find((item) => item.ref === "LOG-1")?.body).toBe("v".repeat(100));
    await target.close();
  });

  it("refuses a limit in the plan file that can never be one, by name, and loads one under today's minimum", async () => {
    const { db, ownerId, close } = await freshDb();
    const p = await project(db, ownerId);
    await setArea(db, p.id, { key: "LOG", maxBody: 50 }, ACTOR);
    const store = await exportStore(db, ownerId);
    await close();
    const withLimit = (maxBody: number) =>
      stringify({ ...store, projects: store.projects.map((proj) => ({ ...proj, areas: proj.areas.map((a) => ({ ...a, max_body: maxBody })) })) });

    expect(parseStore(withLimit(MIN_AREA_BODY)).projects[0]?.areas).toMatchObject([{ max_body: MIN_AREA_BODY }]);
    for (const bad of [50.5, 0, -1]) expect(() => parseStore(withLimit(bad))).toThrow(/max_body/);
    // Below the minimum `setArea` enforces, but a whole positive number: a committed plan must keep loading if that
    // minimum is ever raised, so the policy is a write-time rule and the file only refuses what can't be a limit.
    expect(parseStore(withLimit(MIN_AREA_BODY - 1)).projects[0]?.areas).toMatchObject([{ max_body: MIN_AREA_BODY - 1 }]);
  });
});

describe("an area's show_recent (CTX-18.3)", () => {
  it("is set and cleared, refuses a count outside 1 to the maximum, lists with the area, and round-trips through the plan file", async () => {
    const origin = await freshDb();
    const p = await project(origin.db, origin.ownerId);
    await createItem(origin.db, { projectId: p.id, area: "LOG", title: "a compaction" }, ACTOR);
    await expect(setArea(origin.db, p.id, { key: "LOG", showRecent: 0 }, ACTOR)).rejects.toThrow(/whole number from 1/);
    await expect(setArea(origin.db, p.id, { key: "LOG", showRecent: MAX_SHOW_RECENT + 1 }, ACTOR)).rejects.toThrow(/whole number from 1/);
    expect(await setArea(origin.db, p.id, { key: "LOG", showRecent: 3 }, ACTOR)).toMatchObject({ key: "LOG", showRecent: 3 });
    expect((await listAreas(origin.db, p.id))[0]).toMatchObject({ key: "LOG", showRecent: 3 });
    const store = await exportStore(origin.db, origin.ownerId);
    expect(store.projects[0]?.areas).toMatchObject([{ key: "LOG", show_recent: 3 }]);
    await setArea(origin.db, p.id, { key: "LOG", showRecent: null }, ACTOR);
    expect((await listAreas(origin.db, p.id))[0]).toMatchObject({ showRecent: null });
    await origin.close();

    const target = await freshDb();
    await importStore(target.db, store);
    expect((await exportStore(target.db, target.ownerId)).projects[0]?.areas).toMatchObject([{ key: "LOG", show_recent: 3 }]);
    await target.close();
  });
});

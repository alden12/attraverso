/**
 * Context sections become context items as a plan loads (`CTX-19.2`). The rules under test: an old plan file's
 * sections all land in `ABOUT`, the protocol first and named; nothing already in `ABOUT` is renumbered; a section's
 * references follow it; and a load then save writes items, never the old keys, so the conversion happens once.
 */
import { describe, expect, it } from "vitest";
import { freshDb } from "../db/testing";
import { createItem } from "../domain/items";
import { createProject } from "../domain/projects";
import { contextAsItems, CONTEXT_AREA, PROTOCOL_TITLE } from "./contextItems";
import { exportStore, importStore, type Store } from "./plan";

type Project = Store["projects"][number];

const AT = "2026-11-30T12:00:00.000Z";
const source = { source: "user", detail: "the words", text: "a claim", id: "r1", at: AT, actor: "test" };

/** A plan as an older file had it: no items, three sections, one of them with a source reference. */
const oldPlan = (overrides: Partial<Project> = {}): Project => ({
  key: "apm",
  name: "AI PM",
  type: "software",
  status: "active",
  id: "p1",
  created_at: AT,
  updated_at: AT,
  areas: [],
  items: [],
  context: { Goal: "Durable memory.", protocol: "Call get_project first.", "The storage model": "YAML is the source of truth [ref yaml1]." },
  context_references: { "The storage model": { yaml1: [source] } },
  ...overrides,
});

describe("contextAsItems", () => {
  it("turns every section into a context item in ABOUT, the protocol first and named, the rest in file order", () => {
    const project = contextAsItems(oldPlan());
    expect(project.items.map(({ ref, title, status, area }) => ({ ref, title, status, area }))).toEqual([
      { ref: "ABOUT-1", title: PROTOCOL_TITLE, status: "context", area: CONTEXT_AREA },
      { ref: "ABOUT-2", title: "Goal", status: "context", area: CONTEXT_AREA },
      { ref: "ABOUT-3", title: "The storage model", status: "context", area: CONTEXT_AREA },
    ]);
    expect(project.items[0]?.body).toBe("Call get_project first.");
    expect(project.protocol).toBe("ABOUT-1");
    // The old keys are gone, so a save cannot write them back.
    expect(project.context).toBeUndefined();
    expect(project.context_references).toBeUndefined();
  });

  it("moves a section's references onto its item, keyed as they were", () => {
    const storage = contextAsItems(oldPlan()).items.find((item) => item.title === "The storage model");
    expect(storage?.references).toEqual({ yaml1: [source] });
  });

  it("numbers after whatever ABOUT already holds, a tombstone included, and keeps a protocol already set", () => {
    const existing = { ref: "ABOUT-4", area: "ABOUT", title: "Renamed to PROJ-9", status: "done", sort_path: "0004", id: "i4", created_at: AT, updated_at: AT };
    const project = contextAsItems(oldPlan({ items: [existing], protocol: "ABOUT-4" }));
    expect(project.items.map((item) => item.ref)).toEqual(["ABOUT-4", "ABOUT-5", "ABOUT-6", "ABOUT-7"]);
    expect(project.protocol).toBe("ABOUT-4");
  });

  it("names the ABOUT area the first time, and leaves one already named alone", () => {
    expect(contextAsItems(oldPlan()).areas.map((area) => [area.key, area.name])).toEqual([["ABOUT", "About"]]);
    const named = { key: "ABOUT", name: "Background", sort_order: 0, id: "a1", created_at: AT };
    expect(contextAsItems(oldPlan({ areas: [named] })).areas).toEqual([named]);
  });

  it("leaves a project with no sections as it was", () => {
    const project = oldPlan({ context: undefined, context_references: undefined });
    expect(contextAsItems(project)).toEqual(project);
  });
});

describe("loading an older plan file", () => {
  it("writes items and the protocol's ref on the next save, and never the old keys", async () => {
    // A real project's export as the base, so every field the importer needs is genuine.
    const origin = await freshDb();
    const created = await createProject(origin.db, { key: "apm", name: "AI PM", type: "software", ownerId: origin.ownerId }, "test");
    await createItem(origin.db, { projectId: created.id, area: "DATA", title: "schema" }, "test");
    const [exported] = (await exportStore(origin.db, origin.ownerId)).projects;
    await origin.close();

    const target = await freshDb();
    await importStore(target.db, { projects: [{ ...exported!, ...oldPlan({ id: exported!.id, areas: exported!.areas, items: exported!.items }) }] });
    const [saved] = (await exportStore(target.db, target.ownerId)).projects;
    expect(saved?.protocol).toBe("ABOUT-1");
    expect(saved?.items.map((item) => item.ref)).toEqual(["ABOUT-1", "ABOUT-2", "ABOUT-3", "DATA-1"]);
    expect(saved?.items.find((item) => item.ref === "ABOUT-3")?.references).toMatchObject({ yaml1: [{ source: "user", detail: "the words", text: "a claim" }] });
    expect(saved?.context).toBeUndefined();
    expect(saved?.context_references).toBeUndefined();
    await target.close();
  });
});

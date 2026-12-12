/**
 * The 0.x shapes, converted once by `npx attraverso upgrade` (`DIST-17`). The rules under test: `notes:` becomes
 * `comments:`, `sessions:` and `priority:` go; an old plan's sections all land in `ABOUT`, the protocol first and
 * named, nothing already there renumbered; a section's references follow it, from the plan or the references file;
 * and what comes out loads and saves as items, never the old keys.
 */
import { describe, expect, it } from "vitest";
import { freshDb } from "../db/testing";
import { createItem } from "../domain/items";
import { createProject } from "../domain/projects";
import { CONTEXT_AREA, PROTOCOL_TITLE } from "./contextItems";
import { exportStore, formatProblem, importStore, OLD_ITEM_KEYS, OLD_PROJECT_KEYS, PLAN_FORMAT, readStore, stringifyStore } from "./plan";
import { upgradeShapes } from "./upgradeShapes";

const AT = "2026-11-30T12:00:00.000Z";
const source = { source: "user", detail: "the words", text: "a claim", id: "r1", at: AT, actor: "test" };
const comment = (body: string) => ({ body, audience: "user", id: `c-${body}`, at: AT, actor: "test" });
const item = (ref: string, fields: Record<string, unknown> = {}) => ({
  ref,
  area: ref.split("-")[0],
  title: ref,
  status: "to-do",
  sort_path: "0001",
  id: `i-${ref}`,
  created_at: AT,
  updated_at: AT,
  ...fields,
});

/** A project as an older file had it: three sections, one of them with a source reference. */
const oldProject = (overrides: Record<string, unknown> = {}) => ({
  key: "apm",
  name: "AI PM",
  type: "software",
  status: "active",
  id: "p1",
  created_at: AT,
  updated_at: AT,
  areas: [] as { key: string; name: string; sort_order: number; id: string; created_at: string }[],
  items: [] as ReturnType<typeof item>[],
  context: { Goal: "Durable memory.", protocol: "Call get_project first.", "The storage model": "YAML is the source of truth [ref yaml1]." },
  context_references: { "The storage model": { yaml1: [source] } },
  ...overrides,
});

/** Upgrade one project, with no references file, and read it back through the current schema. */
const upgraded = (project: Record<string, unknown>, references: unknown = {}) => {
  const out = upgradeShapes({ projects: [project] }, references);
  return { project: readStore(out.plan).store.projects[0]!, references: out.references };
};

describe("upgradeShapes", () => {
  it("turns every section into a context item in ABOUT, the protocol first and named, the rest in file order", () => {
    const { project } = upgraded(oldProject());
    expect(project.items.map(({ ref, title, status, area }) => ({ ref, title, status, area }))).toEqual([
      { ref: "ABOUT-1", title: PROTOCOL_TITLE, status: "context", area: CONTEXT_AREA },
      { ref: "ABOUT-2", title: "Goal", status: "context", area: CONTEXT_AREA },
      { ref: "ABOUT-3", title: "The storage model", status: "context", area: CONTEXT_AREA },
    ]);
    expect(project.items[0]?.body).toBe("Call get_project first.");
    expect(project.protocol).toBe("ABOUT-1");
  });

  it("moves a section's inline references onto its item, keyed as they were", () => {
    expect(upgraded(oldProject()).project.items.find((i) => i.title === "The storage model")?.references).toEqual({ yaml1: [source] });
  });

  it("moves a section's references from the references file into the file's entry for its item, keeping the rest", () => {
    const filed = { apm: { items: { "MCP-1": { m1: [source] } }, context: { "The storage model": { yaml1: [source] } } } };
    const { project, references } = upgraded(oldProject({ items: [item("MCP-1")], context_references: undefined }), filed);
    expect(references).toEqual({ apm: { items: { "MCP-1": { m1: [source] }, "ABOUT-3": { yaml1: [source] } } } });
    // Inline, the loader would drop them for the file's entry, so they go only to the file.
    expect(project.items.find((i) => i.ref === "ABOUT-3")?.references).toBeUndefined();
  });

  it("numbers after whatever ABOUT already holds, a tombstone included, and keeps a protocol already set", () => {
    const { project } = upgraded(oldProject({ items: [item("ABOUT-4", { status: "done" })], protocol: "ABOUT-4" }));
    expect(project.items.map((i) => i.ref)).toEqual(["ABOUT-4", "ABOUT-5", "ABOUT-6", "ABOUT-7"]);
    expect(project.protocol).toBe("ABOUT-4");
  });

  it("names the ABOUT area the first time, and leaves one already named alone", () => {
    expect(upgraded(oldProject()).project.areas.map((area) => [area.key, area.name])).toEqual([["ABOUT", "About"]]);
    const named = { key: "ABOUT", name: "Background", sort_order: 0, id: "a1", created_at: AT };
    expect(upgraded(oldProject({ areas: [named] })).project.areas).toEqual([named]);
  });

  it("folds `notes:` into `comments:`, and drops `sessions:` and an item's `priority:`", () => {
    const old = oldProject({
      context: undefined,
      context_references: undefined,
      notes: [comment("old")],
      comments: [comment("new")],
      sessions: [{ summary: "built the schema" }],
      items: [item("MCP-1", { priority: 7, notes: [comment("on the item")] })],
    });
    const out = upgradeShapes({ projects: [old] }, {});
    // Through the current loader, which refuses every one of the old keys, so none is left.
    const { project } = upgraded(old);
    expect(project.comments?.map((c) => c.body)).toEqual(["new", "old"]);
    expect(project.items[0]?.comments?.map((c) => c.body)).toEqual(["on the item"]);
    expect(formatProblem(out.plan)).toBeNull();
  });

  it("converts every key the loader refuses, so the refusal and the upgrade cannot drift apart", () => {
    // A value of each listed key's 0.x shape; a key added to the refusal with no sample here fails the lookup.
    const samples: Record<string, unknown> = {
      notes: [comment("old")],
      sessions: [{ summary: "built the schema" }],
      context: { Goal: "Durable memory." },
      context_references: {},
      priority: 3,
    };
    const sample = (key: string): unknown => {
      expect(samples, `no 0.x sample for \`${key}\``).toHaveProperty(key);
      return samples[key];
    };
    const project = oldProject({
      ...Object.fromEntries(OLD_PROJECT_KEYS.map((key) => [key, sample(key)])),
      items: [item("MCP-1", Object.fromEntries(OLD_ITEM_KEYS.map((key) => [key, sample(key)])))],
    });
    expect(formatProblem({ projects: [project] })).not.toBeNull();
    expect(formatProblem(upgradeShapes({ projects: [project] }, {}).plan)).toBeNull();
  });

  it("leaves a project with nothing old as it was, and stamps the format", () => {
    const project = oldProject({ context: undefined, context_references: undefined, items: [item("MCP-1")] });
    const { context: _c, context_references: _r, ...current } = project;
    expect(upgradeShapes({ projects: [project] }, {}).plan).toEqual({ format: PLAN_FORMAT, projects: [current] });
  });

  it("refuses a file that isn't shaped like a plan, before converting anything", () => {
    expect(() => upgradeShapes({ projects: [{ key: "apm" }] }, {})).toThrow();
  });
});

describe("an upgraded plan", () => {
  it("loads and saves as items and the protocol's ref, never the old keys", async () => {
    // A real project's export as the base, so every field the importer needs is genuine.
    const origin = await freshDb();
    const created = await createProject(origin.db, { key: "apm", name: "AI PM", type: "software", ownerId: origin.ownerId }, "test");
    await createItem(origin.db, { projectId: created.id, area: "DATA", title: "schema" }, "test");
    const [exported] = (await exportStore(origin.db, origin.ownerId)).projects;
    await origin.close();

    const target = await freshDb();
    const { plan } = upgradeShapes({ projects: [{ ...exported!, ...oldProject({ id: exported!.id, areas: exported!.areas, items: exported!.items }) }] }, {});
    await importStore(target.db, readStore(plan).store);
    const saved = await exportStore(target.db, target.ownerId);
    const [project] = saved.projects;
    expect(project?.protocol).toBe("ABOUT-1");
    expect(project?.items.map((i) => i.ref)).toEqual(["ABOUT-1", "ABOUT-2", "ABOUT-3", "DATA-1"]);
    expect(project?.items.find((i) => i.ref === "ABOUT-3")?.references).toMatchObject({ yaml1: [{ source: "user", detail: "the words", text: "a claim" }] });
    expect(stringifyStore(saved)).not.toMatch(/^\s*(context|context_references):/m);
    await target.close();
  });
});

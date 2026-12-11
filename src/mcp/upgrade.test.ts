/**
 * `attraverso upgrade` (`DIST-17`): a 0.x plan converts once, in place, renamed when it has an old name, and the
 * loader then reads it; a plan that is already current is left alone; anything that would need a person's judgement
 * (merging two plans, a newer format) is left untouched and named.
 */
import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { PROTOCOL_TITLE } from "../serialise/contextItems";
import { parseStore, PLAN_FORMAT } from "../serialise/plan";
import { upgradePlan } from "./upgrade";

const AT = "2026-11-30T12:00:00.000Z";

/** A plan file as 0.x wrote it: a project comment under `notes:`, a retired `sessions:`, and two context sections. */
const OLD = `projects:
  - key: apm
    name: AI PM
    type: software
    status: active
    id: p1
    created_at: ${AT}
    updated_at: ${AT}
    areas: []
    items:
      - ref: MCP-1
        area: MCP
        title: server
        status: to-do
        sort_path: "000001"
        priority: 3
        id: i1
        created_at: ${AT}
        updated_at: ${AT}
    context:
      protocol: Call get_project first.
      Goal: Durable memory.
    sessions:
      - summary: built the schema
        started_at: ${AT}
        actor: claude
    notes:
      - body: written before the rename
        audience: user
        id: c1
        at: ${AT}
        actor: claude
`;

const folder = () => mkdtemp(join(tmpdir(), "apm-upgrade-"));

describe("attraverso upgrade", () => {
  it("converts a 0.x plan in place, renames it and its data folder, and the loader then reads it", async () => {
    const dir = await folder();
    const old = join(dir, "roadmap.apm.yaml");
    await writeFile(old, OLD);
    await mkdir(join(dir, ".apm", "measurements"), { recursive: true });
    await writeFile(join(dir, ".apm", "measurements", "2026-11.yaml"), "[]\n");
    expect(() => parseStore(OLD)).toThrow(/run `npx attraverso upgrade`/);

    const result = await upgradePlan(old);
    const now = join(dir, "attraverso.yaml");
    expect(result).toEqual({ path: old, outcome: "upgraded", renamedTo: now });
    expect(existsSync(old)).toBe(false);
    expect(existsSync(join(dir, ".apm"))).toBe(false);
    expect(existsSync(join(dir, ".attraverso", "measurements", "2026-11.yaml"))).toBe(true);

    const text = await readFile(now, "utf8");
    expect(text.startsWith(`format: ${PLAN_FORMAT}\n`)).toBe(true);
    const [project] = parseStore(text).projects; // the loader's own read, which refuses any 0.x shape
    expect(project?.comments?.map((comment) => comment.body)).toEqual(["written before the rename"]);
    expect(project?.items.filter((item) => item.status === "context").map((item) => item.title)).toEqual([PROTOCOL_TITLE, "Goal"]);
    expect(project?.protocol).toBe("ABOUT-1");
    expect(text).not.toMatch(/priority|sessions|notes:|context:/);
  });

  it("upgrades a plan already named attraverso.yaml where it is", async () => {
    const dir = await folder();
    const path = join(dir, "attraverso.yaml");
    await writeFile(path, OLD);
    expect(await upgradePlan(path)).toEqual({ path, outcome: "upgraded" });
    const text = await readFile(path, "utf8");
    expect(() => parseStore(text)).not.toThrow();
  });

  it("leaves a current plan alone", async () => {
    const dir = await folder();
    const path = join(dir, "attraverso.yaml");
    await writeFile(path, OLD);
    await upgradePlan(path);
    const once = await readFile(path, "utf8");
    expect(await upgradePlan(path)).toEqual({ path, outcome: "current" });
    expect(await readFile(path, "utf8")).toBe(once);
  });

  it("stamps a plan with nothing older in it but no format yet, which the loader already reads", async () => {
    const dir = await folder();
    const path = join(dir, "attraverso.yaml");
    await writeFile(path, "projects: []\n");
    expect(() => parseStore("projects: []\n")).not.toThrow();
    expect(await upgradePlan(path)).toEqual({ path, outcome: "upgraded" });
    expect((parse(await readFile(path, "utf8")) as { format: number }).format).toBe(PLAN_FORMAT);
  });

  it("won't merge: two old plans in one folder, or one beside an attraverso.yaml, are left as they are", async () => {
    const dir = await folder();
    await writeFile(join(dir, "a.apm.yaml"), OLD);
    await writeFile(join(dir, "b.apm.yaml"), OLD.replace("key: apm", "key: other"));
    const result = await upgradePlan(join(dir, "a.apm.yaml"));
    expect(result).toMatchObject({ outcome: "skipped", reason: expect.stringMatching(/b\.apm\.yaml share its folder, so merge them/) });
    expect(await readFile(join(dir, "a.apm.yaml"), "utf8")).toBe(OLD);

    const beside = await folder();
    await writeFile(join(beside, "a.apm.yaml"), OLD);
    await writeFile(join(beside, "attraverso.yaml"), "projects: []\n");
    expect(await upgradePlan(join(beside, "a.apm.yaml"))).toMatchObject({ outcome: "skipped", reason: expect.stringMatching(/already beside it/) });
  });

  it("refuses a plan in a newer format, whether loading or upgrading, and touches nothing", async () => {
    const newer = `format: ${PLAN_FORMAT + 1}\nprojects: []\n`;
    expect(() => parseStore(newer)).toThrow(/written by a newer attraverso/);
    expect(() => parseStore(newer, { upgrading: true })).toThrow(/written by a newer attraverso/);
    const dir = await folder();
    const path = join(dir, "attraverso.yaml");
    await writeFile(path, newer);
    expect(await upgradePlan(path)).toMatchObject({ outcome: "skipped", reason: expect.stringMatching(/newer attraverso/) });
    expect(await readFile(path, "utf8")).toBe(newer);
  });
});

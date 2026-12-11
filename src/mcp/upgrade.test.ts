/**
 * `attraverso upgrade` (`DIST-17`): a 0.x plan converts once, in place, renamed when it has an old name, and the
 * loader then reads it; a plan that is already current is left alone; anything that would need a person's judgement
 * (merging two plans, a newer format) is left untouched and named.
 */
import { describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import { PROTOCOL_TITLE } from "../serialise/contextItems";
import { parseStore, PLAN_FORMAT } from "../serialise/plan";
import { resolveStores } from "../serialise/store";
import { plansToUpgrade, runUpgrade, upgradePlan } from "./upgrade";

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

/** `body` run as if started in `cwd`, with no `APM_STORE_PATH` to name the files instead, and what it wrote to stderr. */
async function from<T>(cwd: string, body: () => T | Promise<T>): Promise<{ value: T; stderr: string }> {
  const cwdSpy = vi.spyOn(process, "cwd").mockReturnValue(cwd);
  const stderrSpy = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  const stored = process.env.APM_STORE_PATH;
  const exitCode = process.exitCode;
  delete process.env.APM_STORE_PATH;
  try {
    const value = await body();
    return { value, stderr: stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join("") };
  } finally {
    cwdSpy.mockRestore();
    stderrSpy.mockRestore();
    if (stored !== undefined) process.env.APM_STORE_PATH = stored;
    process.exitCode = exitCode;
  }
}

/** A git repo holding a current plan at its root and a 0.x one nested below it, the shape the server would skip. */
async function repoWithNestedOldPlan(): Promise<{ repo: string; root: string; nested: string }> {
  const repo = realpathSync(await folder());
  const init = spawnSync("git", ["init", "-q", repo]);
  if (init.status !== 0) throw new Error(`git init failed: ${init.stderr}`);
  const root = join(repo, "attraverso.yaml");
  await writeFile(root, `format: ${PLAN_FORMAT}\nprojects: []\n`);
  await mkdir(join(repo, "apps", "x"), { recursive: true });
  const nested = join(repo, "apps", "x", "roadmap.apm.yaml");
  await writeFile(nested, OLD);
  return { repo, root, nested };
}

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

  it("stamps a plan with nothing older in it but no format yet, which the loader refuses until it does", async () => {
    const dir = await folder();
    const path = join(dir, "attraverso.yaml");
    await writeFile(path, "projects: []\n");
    expect(() => parseStore("projects: []\n")).toThrow(/no `format` line.*npx attraverso upgrade/);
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

  it("finds, with nothing named, the nested 0.x plans the server skips, and says on its startup line to upgrade them", async () => {
    const { repo, root, nested } = await repoWithNestedOldPlan();
    const { value: resolved } = await from(repo, () => resolveStores());
    expect(resolved.paths).toEqual([root]);
    expect(resolved.skipped).toEqual([{ path: nested, kind: "parse", reason: expect.stringMatching(/^it has the name 0\.x plans had; run `npx attraverso upgrade`/) }]);
    expect((await from(repo, () => plansToUpgrade([]))).value).toEqual([root, nested]);
    // From inside the nested folder the old plan is the nearest up, and the walk down from it finds itself only once.
    expect((await from(join(repo, "apps", "x"), () => plansToUpgrade([]))).value).toEqual([nested]);
  });

  it("names its plans bare, and refuses an option such as the server's `--store` by saying so", () => {
    expect(() => plansToUpgrade(["--store", "x.yaml"])).toThrow("--store is not an option here");
  });

  it("upgrades them through the command, and says there is a diff only when it wrote one", async () => {
    const { repo, nested } = await repoWithNestedOldPlan();
    const first = await from(repo, () => runUpgrade([]));
    expect(first.stderr).toMatch(/^attraverso\.yaml: already current\napps\/x\/roadmap\.apm\.yaml: upgraded, now apps\/x\/attraverso\.yaml\nLook the changes over/);
    expect(existsSync(nested)).toBe(false);
    expect(() => parseStore(readFileSync(join(repo, "apps", "x", "attraverso.yaml"), "utf8"))).not.toThrow();
    const again = await from(repo, () => runUpgrade([]));
    expect(again.stderr).toBe("attraverso.yaml: already current\napps/x/attraverso.yaml: already current\nNothing was changed.\n");
  });

  it("refuses a plan in a newer format, whether loading or upgrading, and touches nothing", async () => {
    const newer = `format: ${PLAN_FORMAT + 1}\nprojects: []\n`;
    expect(() => parseStore(newer)).toThrow(/written by a newer attraverso/);
    const dir = await folder();
    const path = join(dir, "attraverso.yaml");
    await writeFile(path, newer);
    expect(await upgradePlan(path)).toMatchObject({ outcome: "skipped", reason: expect.stringMatching(/newer attraverso/) });
    expect(await readFile(path, "utf8")).toBe(newer);
    // One whose project has moved a field the 0.x shapes require is still told to update, not shown a schema error.
    const moved = `format: ${PLAN_FORMAT + 1}\nprojects:\n  - key: apm\n    areas: []\n    items: []\n`;
    await writeFile(path, moved);
    expect(await upgradePlan(path)).toMatchObject({ outcome: "skipped", reason: expect.stringMatching(/newer attraverso/) });
    expect(await readFile(path, "utf8")).toBe(moved);
  });

  it("moves a section's sources from the old folder's references file onto its item, in the renamed folder", async () => {
    const dir = await folder();
    const old = join(dir, "roadmap.apm.yaml");
    await writeFile(old, OLD.replace("Goal: Durable memory.", "Goal: Durable memory [ref k1]."));
    await mkdir(join(dir, ".apm"));
    const source = { source: "user", detail: "the words", text: "Durable memory", id: "r1", at: AT, actor: "test" };
    await writeFile(join(dir, ".apm", "references.yaml"), stringify({ apm: { context: { Goal: { k1: [source] } } } }));

    expect(await upgradePlan(old)).toMatchObject({ outcome: "upgraded" });
    const [project] = parseStore(await readFile(join(dir, "attraverso.yaml"), "utf8")).projects;
    const goal = project?.items.find((item) => item.title === "Goal");
    expect(goal?.ref).toBe("ABOUT-2");
    const filed = parse(await readFile(join(dir, ".attraverso", "references.yaml"), "utf8")) as Record<string, Record<string, unknown>>;
    expect(filed.apm).toEqual({ items: { "ABOUT-2": { k1: [expect.objectContaining({ id: "r1", detail: "the words" })] } } });
  });

  it("names the references file when it is the one that won't parse, and touches nothing", async () => {
    const dir = await folder();
    const old = join(dir, "roadmap.apm.yaml");
    await writeFile(old, OLD);
    await mkdir(join(dir, ".apm"));
    await writeFile(join(dir, ".apm", "references.yaml"), "apm: [unclosed\n");
    expect(await upgradePlan(old)).toMatchObject({ outcome: "skipped", reason: expect.stringMatching(/\.apm\/references\.yaml is not a references file/) });
    expect(await readFile(old, "utf8")).toBe(OLD);
  });

  // The layout is the one side file read from `.apm/` only through `withSides`' `dataDir` (the references are
  // converted from there before it). Written in flow style, so a layout that reached the save comes out rewritten in
  // block style: one carried only by the folder rename would still read `{`, and would pass the first case unread.
  it("reads the layout from the old folder, and writes it in the renamed one as the save writes it", async () => {
    const dir = await folder();
    const old = join(dir, "roadmap.apm.yaml");
    await writeFile(old, OLD);
    await mkdir(join(dir, ".apm"));
    await writeFile(join(dir, ".apm", "layout.yaml"), 'apm: { ABOUT-1: "10,20" }\n');

    expect(await upgradePlan(old)).toMatchObject({ outcome: "upgraded" });
    expect(await readFile(join(dir, ".attraverso", "layout.yaml"), "utf8")).toBe("apm:\n  ABOUT-1: 10,20\n");
  });

  it("names the old folder's layout file when it won't parse, and touches nothing", async () => {
    const dir = await folder();
    const old = join(dir, "roadmap.apm.yaml");
    await writeFile(old, OLD);
    await mkdir(join(dir, ".apm"));
    await writeFile(join(dir, ".apm", "layout.yaml"), "apm: [unclosed\n");
    expect(await upgradePlan(old)).toMatchObject({ outcome: "skipped", reason: expect.stringMatching(/\.apm\/layout\.yaml is not a layout file/) });
    expect(await readFile(old, "utf8")).toBe(OLD);
    expect(existsSync(join(dir, ".attraverso"))).toBe(false);
  });
});

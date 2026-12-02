/**
 * `apm:check`'s mention refresh (`CTX-18.1`), run as the command is: mentions are loaded as written, so a body edited
 * by hand leaves its `mentions:` list stale, which the check reports and `--fix` rewrites. Spawned rather than called,
 * since the script is its `main` and its exit code is what CI and the pre-push hook read.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { freshDb } from "../src/db/testing";
import { createProject } from "../src/domain/projects";
import { createItem } from "../src/domain/items";
import { saveStore } from "../src/serialise/store";

const core = resolve(__dirname, "..");
// vite-node found the way Node finds the package, then its `bin` run on this Node, rather than a `.bin` at a fixed depth:
// core is `packages/core` here but the repo root in the public mirror (`DIST-3`), and the package is hoisted to
// whichever `node_modules` the install chose, so no one relative path holds in both.
const require = createRequire(import.meta.url);
const viteNodePackage = require.resolve("vite-node/package.json");
const viteNode = resolve(dirname(viteNodePackage), (require(viteNodePackage) as { bin: Record<string, string> }).bin["vite-node"]!);
const check = (plan: string, ...args: string[]) => {
  const result = spawnSync(process.execPath, [viteNode, "scripts/checkStore.ts", "--store", plan, ...args], { cwd: core, encoding: "utf8" });
  // A spawn that never ran has a null status, which would read as a wrong exit code; say what failed instead.
  if (result.error) throw result.error;
  return result;
};

describe("apm:check and mentions (CTX-18.1)", () => {
  let dir: string;
  let plan: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "attraverso-check-"));
    plan = join(dir, "attraverso.yaml");
    const { db, ownerId, close } = await freshDb();
    const p = await createProject(db, { key: "apm", name: "AI PM", type: "software", ownerId }, "test");
    await createItem(db, { projectId: p.id, area: "A", title: "one" }, "test");
    await createItem(db, { projectId: p.id, area: "A", title: "two" }, "test");
    await createItem(db, { projectId: p.id, area: "B", title: "b", body: "Built on A-1." }, "test");
    await saveStore(db, plan);
    await close();
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("passes a plan only the tools wrote, reports a hand edit that left the list stale, and fixes it", { timeout: 60_000 }, async () => {
    expect(check(plan).status).toBe(0);

    const written = await readFile(plan, "utf8");
    expect(written).toContain("Built on A-1.");
    await writeFile(plan, written.replace("Built on A-1.", "Built on A-2."));
    const stale = check(plan);
    expect(stale.status).toBe(1);
    expect(stale.stderr).toMatch(/NOT CANONICAL[\s\S]*names other items than its `mentions:` list says/);

    expect(check(plan, "--fix").status).toBe(0);
    const fixed = await readFile(plan, "utf8");
    expect(fixed).toContain("Built on A-2.");
    expect(fixed.replace("Built on A-2.", "")).toMatch(/mentions:\s*\n\s*- A-2\b/);
    expect(fixed).not.toMatch(/mentions:\s*\n\s*- A-1\b/);
    expect(check(plan).status).toBe(0);
  });
});

/** Finding every plan below where the server starts (`IMP-21`), over real git repos so git's ignore rules are git's. */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findStoresDown, MAX_PLANS, walkRootFor } from "./discover";
import { resolveStores } from "./store";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A scratch folder, by its real path: macOS's tmpdir is a symlink, and git reports real paths. */
const scratch = (): string => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "attraverso-discover-")));
  dirs.push(dir);
  return dir;
};
const file = (path: string, text = "projects: []\n"): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const gitInit = (dir: string): void => {
  mkdirSync(dir, { recursive: true });
  const result = spawnSync("git", ["init", "-q", dir]);
  if (result.status !== 0) throw new Error(`git init failed: ${result.stderr}`);
};

describe("findStoresDown", () => {
  it("finds a repo's nested plans by git's rules, and walks a nested repo the outer one ignores", () => {
    const repo = scratch();
    gitInit(repo);
    file(join(repo, ".gitignore"), "vendor/\nclones/\n");
    file(join(repo, "attraverso.yaml"));
    file(join(repo, "packages", "cloud", "attraverso.yaml"));
    file(join(repo, "packages", "old", "legacy.apm.yaml"));
    // Not anyone's plan: an ignored folder that isn't a repo, dependencies, a dot-folder and a test fixture.
    file(join(repo, "vendor", "attraverso.yaml"));
    file(join(repo, "node_modules", "pkg", "attraverso.yaml"));
    file(join(repo, ".cache", "attraverso.yaml"));
    file(join(repo, "packages", "core", "e2e", "fixture", "demo.apm.yaml"));
    // A repo cloned into an ignored folder, with its own ignore rules inside it.
    const billing = join(repo, "clones", "billing");
    gitInit(billing);
    file(join(billing, ".gitignore"), "scratch/\n");
    file(join(billing, "attraverso.yaml"));
    file(join(billing, "scratch", "attraverso.yaml"));

    const found = findStoresDown(repo);
    expect(found.capped).toBe(false);
    expect([...found.paths].sort()).toEqual(
      [
        join(repo, "attraverso.yaml"),
        join(repo, "packages", "cloud", "attraverso.yaml"),
        join(repo, "packages", "old", "legacy.apm.yaml"),
        join(billing, "attraverso.yaml"),
      ].sort(),
    );
  });

  it("walks an org folder that isn't a repo, and skips a worktree's second copy of a plan", () => {
    const org = scratch();
    gitInit(join(org, "web"));
    file(join(org, "web", "attraverso.yaml"));
    gitInit(join(org, "api"));
    file(join(org, "api", "attraverso.yaml"));
    file(join(org, "notes", "attraverso.yaml")); // a plain folder's plan counts outside any repo
    // A worktree of `web`: the same plan again, which would load every project twice.
    file(join(org, "web-feature", ".git"), `gitdir: ${join(org, "web", ".git", "worktrees", "web-feature")}\n`);
    file(join(org, "web-feature", "attraverso.yaml"));

    expect([...findStoresDown(org).paths].sort()).toEqual(
      [join(org, "api", "attraverso.yaml"), join(org, "notes", "attraverso.yaml"), join(org, "web", "attraverso.yaml")].sort(),
    );
  });

  it("walks a worktree it starts in", () => {
    const outer = scratch();
    gitInit(join(outer, "main"));
    file(join(outer, "main", "attraverso.yaml"));
    const added = spawnSync("git", ["-C", join(outer, "main"), "worktree", "add", "-q", "--orphan", "-b", "side", join(outer, "side")]);
    if (added.status !== 0) throw new Error(`git worktree add failed: ${added.stderr}`);
    file(join(outer, "side", "attraverso.yaml"));
    file(join(outer, "side", "packages", "cloud", "attraverso.yaml"));
    expect([...findStoresDown(join(outer, "side")).paths].sort()).toEqual(
      [join(outer, "side", "attraverso.yaml"), join(outer, "side", "packages", "cloud", "attraverso.yaml")].sort(),
    );
  });

  it("stops at its bound and says so", () => {
    const org = scratch();
    for (let index = 0; index <= MAX_PLANS; index++) file(join(org, `team${index}`, "attraverso.yaml"));
    const found = findStoresDown(org);
    expect(found.paths).toHaveLength(MAX_PLANS);
    expect(found.capped).toBe(true);
  });
});

describe("walkRootFor", () => {
  it("walks from the repo's root, or the folder outside one, but never the disk or home", () => {
    expect(walkRootFor("/work/org/web/src", "/work/org/web", "/Users/me")).toBe("/work/org/web");
    expect(walkRootFor("/work/org", undefined, "/Users/me")).toBe("/work/org");
    expect(walkRootFor("/Users/me/code", undefined, "/Users/me")).toBe("/Users/me/code");
    // Claude Desktop starts at `/`; home, or above it, holds everything.
    expect(walkRootFor("/", undefined, "/Users/me")).toBeUndefined();
    expect(walkRootFor("/Users/me", undefined, "/Users/me")).toBeUndefined();
    expect(walkRootFor("/Users", undefined, "/Users/me")).toBeUndefined();
  });
});

describe("resolveStores", () => {
  const from = <T>(cwd: string, body: () => T): T => {
    const original = process.cwd;
    process.cwd = () => cwd;
    try {
      return body();
    } finally {
      process.cwd = original;
    }
  };

  it("keeps the nearest plan up as primary, and adds every plan below the repo's root", () => {
    const repo = scratch();
    gitInit(repo);
    file(join(repo, "attraverso.yaml"));
    file(join(repo, "packages", "cloud", "attraverso.yaml"));
    file(join(repo, "packages", "reviewer", "attraverso.yaml"));
    // From deep inside a package with its own plan, that plan is the nearest, and so where a new project lands.
    const { paths } = from(join(repo, "packages", "reviewer", "src"), () => resolveStores());
    expect(paths[0]).toBe(join(repo, "packages", "reviewer", "attraverso.yaml"));
    expect([...paths].sort()).toEqual(
      [join(repo, "attraverso.yaml"), join(repo, "packages", "cloud", "attraverso.yaml"), join(repo, "packages", "reviewer", "attraverso.yaml")].sort(),
    );
  });

  it("walks nothing when the files are named", () => {
    const repo = scratch();
    gitInit(repo);
    file(join(repo, "attraverso.yaml"));
    file(join(repo, "packages", "cloud", "attraverso.yaml"));
    expect(from(repo, () => resolveStores([join(repo, "attraverso.yaml")])).paths).toEqual([join(repo, "attraverso.yaml")]);
  });

  it("skips a found plan whose project is already loaded, or that does not parse, and says why", () => {
    // An app keeping a plan per session under one key, and a second clone: either would stop the server starting.
    const repo = scratch();
    gitInit(repo);
    const plan = (key: string, id: string) =>
      `projects:\n  - key: ${key}\n    name: ${key}\n    type: software\n    status: active\n    id: ${id}\n    created_at: "2026-12-04T00:00:00.000Z"\n    updated_at: "2026-12-04T00:00:00.000Z"\n    areas: []\n    items: []\n`;
    file(join(repo, "attraverso.yaml"), plan("game", "id-game"));
    file(join(repo, "sessions", "a", "attraverso.yaml"), plan("story", "id-a"));
    file(join(repo, "sessions", "b", "attraverso.yaml"), plan("story", "id-b"));
    file(join(repo, "broken", "attraverso.yaml"), "projects: [not, a, plan\n");
    const { paths, skipped } = from(repo, () => resolveStores());
    expect(paths).toEqual([join(repo, "attraverso.yaml"), join(repo, "sessions", "a", "attraverso.yaml")]);
    expect(skipped).toEqual([
      { path: join(repo, "broken", "attraverso.yaml"), reason: "does not parse" },
      { path: join(repo, "sessions", "b", "attraverso.yaml"), reason: "its project story is already loaded from sessions/a/attraverso.yaml" },
    ]);
  });

  it("keeps the plain-named repo over a throwaway copy of it, whichever is found first", () => {
    const org = scratch();
    const plan = (id: string) =>
      `projects:\n  - key: web\n    name: web\n    type: software\n    status: active\n    id: ${id}\n    created_at: "2026-12-04T00:00:00.000Z"\n    updated_at: "2026-12-04T00:00:00.000Z"\n    areas: []\n    items: []\n`;
    // `a-web-copy` sorts first and is not named as a copy of `web` (no shared stem), so plain order decides it.
    for (const name of ["web-test", "web", "a-web-copy"]) {
      gitInit(join(org, name));
      file(join(org, name, "attraverso.yaml"), plan(`id-${name}`));
    }
    const original = process.cwd;
    process.cwd = () => org;
    try {
      const { paths, skipped } = resolveStores();
      expect(paths).toEqual([join(org, "a-web-copy", "attraverso.yaml")]);
      expect(skipped.map(({ path }) => path).sort()).toEqual([join(org, "web", "attraverso.yaml"), join(org, "web-test", "attraverso.yaml")].sort());
    } finally {
      process.cwd = original;
    }
    rmSync(join(org, "a-web-copy"), { recursive: true, force: true });
    process.cwd = () => org;
    try {
      const { paths, skipped } = resolveStores();
      expect(paths).toEqual([join(org, "web", "attraverso.yaml")]);
      expect(skipped).toEqual([{ path: join(org, "web-test", "attraverso.yaml"), reason: "its project web is already loaded from web/attraverso.yaml" }]);
    } finally {
      process.cwd = original;
    }
  });

  it("makes the first plan found below primary in an org folder with none of its own", () => {
    const org = scratch();
    gitInit(join(org, "web"));
    file(join(org, "web", "attraverso.yaml"));
    expect(from(org, () => resolveStores()).paths).toEqual([join(org, "web", "attraverso.yaml")]);
  });
});

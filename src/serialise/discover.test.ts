/** Finding every plan below where the server starts (`IMP-21`), over real git repos so git's ignore rules are git's. */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findStoresDown, MAX_PLANS, walkRootFor } from "./discover";
import { canonicalForms, createStoreFile, importStore, resolveStores } from "./store";
import { parseStore } from "./plan";
import { freshDb } from "../db/testing";
import { createProject } from "../domain/projects";
import { readFileSync } from "node:fs";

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
const file = (path: string, text = "format: 1\nprojects: []\n"): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const gitInit = (dir: string): void => {
  mkdirSync(dir, { recursive: true });
  const result = spawnSync("git", ["init", "-q", dir]);
  if (result.status !== 0) throw new Error(`git init failed: ${result.stderr}`);
};
/** A git command in `dir` that must succeed, with an identity for commits and local submodule URLs allowed. */
const run = (dir: string, ...args: string[]): void => {
  const result = spawnSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "protocol.file.allow=always", ...args]);
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
};
/** A plan holding one project per `[key, id]`. */
const plan = (...projects: [string, string][]): string =>
  `format: 1\nprojects:\n${projects
    .map(
      ([key, id]) =>
        `  - key: ${key}\n    name: ${key}\n    type: software\n    status: active\n    id: ${id}\n    created_at: "2026-12-04T00:00:00.000Z"\n    updated_at: "2026-12-04T00:00:00.000Z"\n    areas: []\n    items: []\n`,
    )
    .join("")}`;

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

  it("walks an initialised submodule, from the repo and from a worktree it starts in, and passes an uninitialised one", () => {
    const outer = scratch();
    for (const name of ["lib", "docs"]) {
      gitInit(join(outer, name));
      file(join(outer, name, "attraverso.yaml"));
      run(join(outer, name), "add", "attraverso.yaml");
      run(join(outer, name), "commit", "-qm", "plan");
    }
    const main = join(outer, "main");
    gitInit(main);
    file(join(main, "attraverso.yaml"));
    run(main, "submodule", "add", "-q", join(outer, "lib"), "lib");
    run(main, "submodule", "add", "-q", join(outer, "docs"), "docs");
    run(main, "add", "attraverso.yaml");
    run(main, "commit", "-qm", "submodules");
    run(main, "submodule", "deinit", "-q", "-f", "docs"); // a gitlink with an empty folder: nothing to walk
    expect([...findStoresDown(main).paths].sort()).toEqual([join(main, "attraverso.yaml"), join(main, "lib", "attraverso.yaml")].sort());

    // In a worktree the submodule's gitdir is under `main/.git/worktrees/wt/modules/`, which is a submodule all the same.
    const wt = join(outer, "wt");
    run(main, "worktree", "add", "-q", wt);
    run(wt, "submodule", "update", "-q", "--init", "lib");
    expect([...findStoresDown(wt).paths].sort()).toEqual([join(wt, "attraverso.yaml"), join(wt, "lib", "attraverso.yaml")].sort());
  });

  it("names a repo git cannot list rather than reading it as one with no plans", () => {
    const org = scratch();
    mkdirSync(join(org, "broken", ".git"), { recursive: true }); // a `.git` folder git does not recognise
    file(join(org, "broken", "attraverso.yaml"));
    gitInit(join(org, "web"));
    file(join(org, "web", "attraverso.yaml"));
    const found = findStoresDown(org);
    expect(found.paths).toEqual([join(org, "web", "attraverso.yaml")]);
    expect(found.unlisted).toEqual([join(org, "broken")]);
  });

  it("stops at its bound and says so", () => {
    const org = scratch();
    for (let index = 0; index <= MAX_PLANS; index++) file(join(org, `team${index}`, "attraverso.yaml"));
    const found = findStoresDown(org);
    expect(found.paths).toHaveLength(MAX_PLANS);
    expect(found.capped).toBe(true);
  });
});

describe("settings.nested", () => {
  it("leaves a folder a plan's settings ignore unsearched, from that repo or from an org folder above it", () => {
    const org = scratch();
    const game = join(org, "game");
    gitInit(game);
    file(join(game, "attraverso.yaml"), "format: 1\nsettings:\n  nested:\n    ignore: [universes]\nprojects: []\n");
    file(join(game, "universes", "a", "sessions", "s1", "attraverso.yaml"));
    file(join(game, "tools", "attraverso.yaml"));
    expect([...findStoresDown(game).paths].sort()).toEqual([join(game, "attraverso.yaml"), join(game, "tools", "attraverso.yaml")].sort());
    expect([...findStoresDown(org).paths].sort()).toEqual([join(game, "attraverso.yaml"), join(game, "tools", "attraverso.yaml")].sort());
  });

  it("finds plans three folders down by default, and as deep as the starting plan's depth says", () => {
    const repo = scratch();
    gitInit(repo);
    file(join(repo, "a", "b", "c", "attraverso.yaml"));
    file(join(repo, "a", "b", "c", "d", "attraverso.yaml"));
    expect(findStoresDown(repo).paths).toEqual([join(repo, "a", "b", "c", "attraverso.yaml")]);
    file(join(repo, "attraverso.yaml"), "format: 1\nsettings:\n  nested:\n    depth: 1\nprojects: []\n");
    expect(findStoresDown(repo).paths).toEqual([join(repo, "attraverso.yaml")]);
  });

  it("restarts the depth at a plan that sets its own, and a plan without one extends nothing", () => {
    // Alden's rule: a root at depth 1 and a child at depth 1 reach two below the root, that child and its children.
    const repo = scratch();
    gitInit(repo);
    const depth1 = "format: 1\nsettings:\n  nested:\n    depth: 1\nprojects: []\n";
    file(join(repo, "attraverso.yaml"), depth1);
    file(join(repo, "game", "attraverso.yaml"), depth1);
    file(join(repo, "game", "tools", "attraverso.yaml"));
    file(join(repo, "game", "tools", "deep", "attraverso.yaml")); // three below the root, two below `game`
    file(join(repo, "other", "nested", "attraverso.yaml")); // `other` has no plan, so the root's budget holds
    expect([...findStoresDown(repo).paths].sort()).toEqual(
      [join(repo, "attraverso.yaml"), join(repo, "game", "attraverso.yaml"), join(repo, "game", "tools", "attraverso.yaml")].sort(),
    );

    // Without a depth of its own, `game` gets what is left of the root's one folder, which ends at `game` itself.
    file(join(repo, "game", "attraverso.yaml"));
    expect([...findStoresDown(repo).paths].sort()).toEqual([join(repo, "attraverso.yaml"), join(repo, "game", "attraverso.yaml")].sort());

    // And a plan out of reach cannot extend the search, whatever it says.
    file(join(repo, "game", "tools", "attraverso.yaml"), "format: 1\nsettings:\n  nested:\n    depth: 5\nprojects: []\n");
    expect([...findStoresDown(repo).paths].sort()).toEqual([join(repo, "attraverso.yaml"), join(repo, "game", "attraverso.yaml")].sort());
  });
});

describe("a plan file's settings", () => {
  it("survive every save, though no tool can see or change them", async () => {
    const dir = scratch();
    const path = join(dir, "attraverso.yaml");
    file(path, "format: 1\nsettings:\n  nested:\n    ignore:\n      - universes\nprojects: []\n");
    const { db, ownerId, close } = await freshDb();
    try {
      const store = createStoreFile(path);
      await store.open(db);
      await createProject(db, { key: "game", name: "Game", type: "software", ownerId }, "test");
      await store.save(db);
      const text = readFileSync(path, "utf8");
      expect(text.startsWith("format: 1\nsettings:\n  nested:\n    ignore:\n      - universes\nprojects:\n")).toBe(true);
      expect(text).toContain("key: game");

      // A hand edit of them under the running store is picked up by `refresh`, and the next save keeps the edit.
      file(path, text.replace("- universes", "- universes\n      - archive"));
      expect(await store.refresh(db)).toBe(true);
      await createProject(db, { key: "tools", name: "Tools", type: "software", ownerId }, "test");
      await store.save(db);
      const edited = readFileSync(path, "utf8");
      expect(edited.startsWith("format: 1\nsettings:\n  nested:\n    ignore:\n      - universes\n      - archive\nprojects:\n")).toBe(true);
      expect(edited).toContain("key: tools");
    } finally {
      await close();
    }
  });

  it("are part of the canonical form `apm:check` holds a file to, so a check passes them and `--fix` keeps them", async () => {
    const dir = scratch();
    const path = join(dir, "attraverso.yaml");
    file(path, "format: 1\nsettings:\n  nested:\n    depth: 2\nprojects: []\n");
    const first = await freshDb();
    try {
      const store = createStoreFile(path);
      await store.open(first.db);
      await createProject(first.db, { key: "game", name: "Game", type: "software", ownerId: first.ownerId }, "test");
      await store.save(first.db);
    } finally {
      await first.close();
    }
    const text = readFileSync(path, "utf8");
    const second = await freshDb();
    try {
      const parsed = parseStore(text);
      await importStore(second.db, parsed);
      expect((await canonicalForms(second.db, [{ path, store: parsed }])).get(path)).toBe(text);
    } finally {
      await second.close();
    }
  });
});

describe("walkRootFor", () => {
  it("walks from the plan's folder, but never the disk or home", () => {
    expect(walkRootFor("/work/org/web", "/Users/me")).toBe("/work/org/web");
    expect(walkRootFor("/Users/me/code", "/Users/me")).toBe("/Users/me/code");
    // Home, or above it, holds everything.
    expect(walkRootFor("/", "/Users/me")).toBeUndefined();
    expect(walkRootFor("/Users/me", "/Users/me")).toBeUndefined();
    expect(walkRootFor("/Users", "/Users/me")).toBeUndefined();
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

  it("keeps the nearest plan up as primary, and adds every plan below its folder", () => {
    const repo = scratch();
    gitInit(repo);
    file(join(repo, "attraverso.yaml"));
    file(join(repo, "packages", "cloud", "attraverso.yaml"));
    file(join(repo, "packages", "reviewer", "attraverso.yaml"));
    const { paths } = from(join(repo, "src"), () => resolveStores());
    expect(paths[0]).toBe(join(repo, "attraverso.yaml"));
    expect([...paths].sort()).toEqual(
      [join(repo, "attraverso.yaml"), join(repo, "packages", "cloud", "attraverso.yaml"), join(repo, "packages", "reviewer", "attraverso.yaml")].sort(),
    );
    // From inside a package with its own plan, that plan is the nearest, and what is below it is all that loads.
    expect(from(join(repo, "packages", "reviewer", "src"), () => resolveStores()).paths).toEqual([join(repo, "packages", "reviewer", "attraverso.yaml")]);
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
    file(join(repo, "attraverso.yaml"), plan(["game", "id-game"]));
    file(join(repo, "sessions", "a", "attraverso.yaml"), plan(["story", "id-a"]));
    file(join(repo, "sessions", "b", "attraverso.yaml"), plan(["story", "id-b"]));
    file(join(repo, "broken", "attraverso.yaml"), "projects: [not, a, plan\n");
    const { paths, skipped } = from(repo, () => resolveStores());
    expect(paths).toEqual([join(repo, "attraverso.yaml"), join(repo, "sessions", "a", "attraverso.yaml")]);
    expect(skipped).toEqual([
      { path: join(repo, "broken", "attraverso.yaml"), kind: "parse", reason: "does not parse" },
      { path: join(repo, "sessions", "b", "attraverso.yaml"), kind: "clash", reason: "its project story is already loaded from sessions/a/attraverso.yaml" },
    ]);
  });

  it("keeps the plain-named repo over a throwaway copy of it, whichever is found first", () => {
    const org = scratch();
    file(join(org, "attraverso.yaml"));
    // `a-web-copy` sorts first and is not named as a copy of `web` (no shared stem), so plain order decides it.
    for (const name of ["web-test", "web", "a-web-copy"]) {
      gitInit(join(org, name));
      file(join(org, name, "attraverso.yaml"), plan(["web", `id-${name}`]));
    }
    const original = process.cwd;
    process.cwd = () => org;
    try {
      const { paths, skipped } = resolveStores();
      expect(paths).toEqual([join(org, "attraverso.yaml"), join(org, "a-web-copy", "attraverso.yaml")]);
      expect(skipped.map(({ path }) => path).sort()).toEqual([join(org, "web", "attraverso.yaml"), join(org, "web-test", "attraverso.yaml")].sort());
    } finally {
      process.cwd = original;
    }
    rmSync(join(org, "a-web-copy"), { recursive: true, force: true });
    process.cwd = () => org;
    try {
      const { paths, skipped } = resolveStores();
      expect(paths).toEqual([join(org, "attraverso.yaml"), join(org, "web", "attraverso.yaml")]);
      expect(skipped).toEqual([{ path: join(org, "web-test", "attraverso.yaml"), kind: "clash", reason: "its project web is already loaded from web/attraverso.yaml" }]);
    } finally {
      process.cwd = original;
    }
  });

  it("skips a plan that clashes with a copy and with another plan, rather than swapping out the copy alone", () => {
    // `web` holds both `web`'s project and `shared`'s: replacing `web-test` would still leave `shared` loaded twice.
    const org = scratch();
    file(join(org, "attraverso.yaml"));
    const repos: [string, string][] = [
      [join(org, "a", "web-test"), plan(["web", "id-web-test"])],
      [join(org, "b", "other"), plan(["shared", "id-shared"])],
      [join(org, "c", "web"), plan(["web", "id-web"], ["shared", "id-shared-web"])],
    ];
    for (const [dir, text] of repos) {
      gitInit(dir);
      file(join(dir, "attraverso.yaml"), text);
    }
    const { paths, skipped } = from(org, () => resolveStores());
    expect(paths).toEqual([join(org, "attraverso.yaml"), join(org, "a", "web-test", "attraverso.yaml"), join(org, "b", "other", "attraverso.yaml")]);
    expect(skipped).toEqual([{ path: join(org, "c", "web", "attraverso.yaml"), kind: "clash", reason: "its project shared is already loaded from b/other/attraverso.yaml" }]);
  });

  it("takes the place of every copy it clashes with when all of them are copies", () => {
    const org = scratch();
    file(join(org, "attraverso.yaml"));
    const repos: [string, string][] = [
      [join(org, "a", "web-test"), plan(["web", "id-web-test"])],
      [join(org, "b", "web-old"), plan(["shared", "id-shared"])],
      [join(org, "c", "web"), plan(["web", "id-web"], ["shared", "id-shared-web"])],
    ];
    for (const [dir, text] of repos) {
      gitInit(dir);
      file(join(dir, "attraverso.yaml"), text);
    }
    const { paths, skipped } = from(org, () => resolveStores());
    expect(paths).toEqual([join(org, "attraverso.yaml"), join(org, "c", "web", "attraverso.yaml")]);
    expect(skipped.map(({ path }) => path).sort()).toEqual([join(org, "a", "web-test", "attraverso.yaml"), join(org, "b", "web-old", "attraverso.yaml")].sort());
  });

  it("keeps a copy that holds a project the original lacks, and skips the original instead", () => {
    // Swapping `web-test` out would drop `notes`, which no other plan holds, without naming it anywhere.
    const org = scratch();
    file(join(org, "attraverso.yaml"));
    const repos: [string, string][] = [
      [join(org, "a", "web-test"), plan(["web", "id-web-test"], ["notes", "id-notes"])],
      [join(org, "b", "web"), plan(["web", "id-web"])],
    ];
    for (const [dir, text] of repos) {
      gitInit(dir);
      file(join(dir, "attraverso.yaml"), text);
    }
    const { paths, skipped } = from(org, () => resolveStores());
    expect(paths).toEqual([join(org, "attraverso.yaml"), join(org, "a", "web-test", "attraverso.yaml")]);
    expect(skipped).toEqual([{ path: join(org, "b", "web", "attraverso.yaml"), kind: "clash", reason: "its project web is already loaded from a/web-test/attraverso.yaml" }]);
  });

  it("takes the place of a copy holding the same projects as it, or fewer", () => {
    const org = scratch();
    file(join(org, "attraverso.yaml"));
    const repos: [string, string][] = [
      [join(org, "a", "web-test"), plan(["web", "id-web-test"], ["notes", "id-notes-test"])],
      [join(org, "b", "web"), plan(["web", "id-web"], ["notes", "id-notes"], ["extra", "id-extra"])],
    ];
    for (const [dir, text] of repos) {
      gitInit(dir);
      file(join(dir, "attraverso.yaml"), text);
    }
    const { paths, skipped } = from(org, () => resolveStores());
    expect(paths).toEqual([join(org, "attraverso.yaml"), join(org, "b", "web", "attraverso.yaml")]);
    expect(skipped).toEqual([{ path: join(org, "a", "web-test", "attraverso.yaml"), kind: "clash", reason: "its project web is already loaded from b/web/attraverso.yaml" }]);
  });

  it("skips the plans inside a skipped copy's folder too, but not inside a plan that only fails to parse", () => {
    const org = scratch();
    file(join(org, "attraverso.yaml"));
    gitInit(join(org, "web"));
    file(join(org, "web", "attraverso.yaml"), plan(["web", "id-web"]));
    gitInit(join(org, "web-test"));
    file(join(org, "web-test", "attraverso.yaml"), plan(["web", "id-web-test"]));
    // Nothing `web` holds, but it belongs to the copy, so it goes with it.
    file(join(org, "web-test", "packages", "billing", "attraverso.yaml"), plan(["billing", "id-billing"]));
    gitInit(join(org, "api"));
    file(join(org, "api", "attraverso.yaml"), "projects: [not, a, plan\n");
    file(join(org, "api", "packages", "auth", "attraverso.yaml"), plan(["auth", "id-auth"]));

    const { paths, skipped } = from(org, () => resolveStores());
    expect([...paths].sort()).toEqual(
      [join(org, "attraverso.yaml"), join(org, "api", "packages", "auth", "attraverso.yaml"), join(org, "web", "attraverso.yaml")].sort(),
    );
    expect(skipped).toEqual(
      expect.arrayContaining([
        { path: join(org, "web-test", "attraverso.yaml"), kind: "clash", reason: "its project web is already loaded from web/attraverso.yaml" },
        { path: join(org, "web-test", "packages", "billing", "attraverso.yaml"), kind: "clash", reason: "it is inside web-test, which was skipped" },
        { path: join(org, "api", "attraverso.yaml"), kind: "parse", reason: "does not parse" },
      ]),
    );
    expect(skipped).toHaveLength(3);
  });

  it("drops a copy's plans already taken when the plan replacing the copy is found deeper than they are", () => {
    // Shallowest first puts `web-test/x` (two folders down) before `z/web` (also two), so it is in by the time
    // `z/web` swaps out `web-test`.
    const org = scratch();
    file(join(org, "attraverso.yaml"));
    gitInit(join(org, "web-test"));
    file(join(org, "web-test", "attraverso.yaml"), plan(["web", "id-web-test"]));
    file(join(org, "web-test", "x", "attraverso.yaml"), plan(["experiment", "id-experiment"]));
    gitInit(join(org, "z", "web"));
    file(join(org, "z", "web", "attraverso.yaml"), plan(["web", "id-web"]));

    const { paths, skipped } = from(org, () => resolveStores());
    expect(paths).toEqual([join(org, "attraverso.yaml"), join(org, "z", "web", "attraverso.yaml")]);
    expect(skipped.map(({ path, reason }) => [path, reason])).toEqual([
      [join(org, "web-test", "attraverso.yaml"), "its project web is already loaded from z/web/attraverso.yaml"],
      [join(org, "web-test", "x", "attraverso.yaml"), "it is inside web-test, which was skipped"],
    ]);
  });

  it("looks for nothing below without a plan up: a repo gets its own at its root, and a folder outside one the home store", () => {
    // Nested plans are found from a plan, never instead of one (Alden, 2026-12-04).
    const repo = scratch();
    gitInit(repo);
    file(join(repo, "packages", "web", "attraverso.yaml"));
    expect(from(join(repo, "src"), () => resolveStores()).paths).toEqual([join(repo, "attraverso.yaml")]);

    const org = scratch();
    gitInit(join(org, "web"));
    file(join(org, "web", "attraverso.yaml"));
    const home = scratch();
    const originalHome = process.env.HOME;
    process.env.HOME = home;
    try {
      expect(from(org, () => resolveStores()).paths).toEqual([join(home, ".ai-project-manager", "attraverso.yaml")]);
    } finally {
      process.env.HOME = originalHome;
    }
  });
});

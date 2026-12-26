/** A plan is opened only by a version inside the range its repo pins (`IMP-28`): the pin found, judged, and applied. */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkPin, pinFor, RUNNING_VERSION } from "./pins";
import { PinError, resolveStores } from "./store";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A scratch folder, by its real path: macOS's tmpdir is a symlink, and git reports real paths. */
const scratch = (): string => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "attraverso-pins-")));
  dirs.push(dir);
  return dir;
};
const file = (path: string, text: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const gitInit = (dir: string): void => {
  mkdirSync(dir, { recursive: true });
  const result = spawnSync("git", ["init", "-q", dir]);
  if (result.status !== 0) throw new Error(`git init failed: ${result.stderr}`);
};
const packageJson = (dir: string, body: object): void => file(join(dir, "package.json"), JSON.stringify(body));
const PLAN = "format: 1\nprojects: []\n";
/** A plan holding one project, so two found plans don't clash. */
const planWith = (key: string): string =>
  `format: 1\nprojects:\n  - key: ${key}\n    name: ${key}\n    type: software\n    status: active\n    id: id-${key}\n    created_at: "2026-12-26T00:00:00.000Z"\n    updated_at: "2026-12-26T00:00:00.000Z"\n    areas: []\n    items: []\n`;

/** `resolveStores` as a server started in `cwd` runs it. */
const from = <T>(cwd: string, body: () => T): T => {
  const original = process.cwd;
  process.cwd = () => cwd;
  try {
    return body();
  } finally {
    process.cwd = original;
  }
};

describe("pinFor", () => {
  it("takes the nearest package.json listing attraverso, up to the repo's root", () => {
    const repo = scratch();
    gitInit(repo);
    packageJson(repo, { devDependencies: { attraverso: "^1.0.0" } });
    // A package between with no pin of its own is passed over; one with a pin governs the plans below it.
    packageJson(join(repo, "apps", "web"), { dependencies: { react: "^19" } });
    packageJson(join(repo, "apps", "api"), { dependencies: { attraverso: "1.2.0" } });
    expect(pinFor(join(repo, "apps", "web", "attraverso.yaml"))).toEqual({ kind: "range", file: join(repo, "package.json"), spec: "^1.0.0" });
    expect(pinFor(join(repo, "apps", "api", "attraverso.yaml"))).toEqual({ kind: "range", file: join(repo, "apps", "api", "package.json"), spec: "1.2.0" });
  });

  it("stops at the repo's root, so a nested repo with no pin isn't governed by the one around it", () => {
    const outer = scratch();
    gitInit(outer);
    packageJson(outer, { devDependencies: { attraverso: "^1.0.0" } });
    gitInit(join(outer, "clones", "inner"));
    expect(pinFor(join(outer, "clones", "inner", "attraverso.yaml"))).toBeUndefined();
  });

  it("reads only the plan's own folder outside any repo", () => {
    const home = scratch();
    packageJson(home, { devDependencies: { attraverso: "^0.1.0" } });
    expect(pinFor(join(home, "plans", "attraverso.yaml"))).toBeUndefined();
    packageJson(join(home, "plans"), { devDependencies: { attraverso: "^1.0.0" } });
    expect(pinFor(join(home, "plans", "attraverso.yaml"))).toMatchObject({ spec: "^1.0.0" });
  });

  it("knows attraverso's own package, and reads a broken package.json as no pin", () => {
    const repo = scratch();
    gitInit(repo);
    packageJson(join(repo, "packages", "core"), { name: "attraverso", version: "1.1.1" });
    expect(pinFor(join(repo, "packages", "core", "attraverso.yaml"))).toEqual({ kind: "self", file: join(repo, "packages", "core", "package.json") });
    file(join(repo, "broken", "package.json"), "{ not json");
    expect(pinFor(join(repo, "broken", "attraverso.yaml"))).toBeUndefined();
  });
});

describe("checkPin", () => {
  const pinned = (spec: string): string => {
    const repo = scratch();
    gitInit(repo);
    packageJson(repo, { devDependencies: { attraverso: spec } });
    return join(repo, "attraverso.yaml");
  };

  it("opens a plan whose pin the version is inside, and refuses one it is outside, either way", () => {
    expect(checkPin(pinned("^1.1.0"), { version: "1.4.2" })).toBeNull();
    // Newer than the pin: the case that would stamp the plan with a format its own copy can't read.
    expect(checkPin(pinned("^1.1.0"), { version: "2.0.0" })).toMatchObject({ kind: "refused", reason: expect.stringContaining("pins attraverso ^1.1.0") });
    // Older than the pin: the case that would write the plan without fields it doesn't know (IMP-22).
    expect(checkPin(pinned("^1.3.0"), { version: "1.1.1" })).toMatchObject({ kind: "refused", reason: expect.stringContaining("this is 1.1.1") });
  });

  it("opens a plan whose pin isn't a version range, with a warning that it wasn't checked", () => {
    expect(checkPin(pinned("file:../attraverso"), { version: "1.1.1" })).toMatchObject({ kind: "warning", reason: expect.stringContaining('"file:../attraverso"') });
  });

  it("checks against the version running by default", () => {
    expect(checkPin(pinned(RUNNING_VERSION))).toBeNull();
  });
});

describe("resolveStores", () => {
  it("skips a found plan pinned to a range this version is outside, naming why, and still judges the repos inside it", () => {
    const repo = scratch();
    gitInit(repo);
    file(join(repo, "attraverso.yaml"), planWith("root"));
    file(join(repo, "old", "attraverso.yaml"), planWith("old"));
    packageJson(join(repo, "old"), { devDependencies: { attraverso: "^0.9.0" } });
    // A repo cloned inside the refused one, pinning a range that fits: it loads, unlike a clash's folder.
    gitInit(join(repo, "old", "vendor", "lib"));
    file(join(repo, "old", "vendor", "lib", "attraverso.yaml"), planWith("lib"));
    packageJson(join(repo, "old", "vendor", "lib"), { devDependencies: { attraverso: RUNNING_VERSION } });

    const { paths, skipped } = from(repo, () => resolveStores());
    expect(paths).toEqual([join(repo, "attraverso.yaml"), join(repo, "old", "vendor", "lib", "attraverso.yaml")]);
    expect(skipped).toEqual([{ path: join(repo, "old", "attraverso.yaml"), kind: "pin", reason: expect.stringContaining("pins attraverso ^0.9.0 (old/package.json)") }]);
  });

  it("refuses to start on a primary plan pinned elsewhere, rather than serving without it", () => {
    const repo = scratch();
    gitInit(repo);
    file(join(repo, "attraverso.yaml"), PLAN);
    packageJson(repo, { devDependencies: { attraverso: "^0.9.0" } });
    expect(() => from(repo, () => resolveStores())).toThrow(PinError);
    // A plan named outright is held to its pin too.
    expect(() => from(repo, () => resolveStores([join(repo, "attraverso.yaml")]))).toThrow(/pins attraverso \^0\.9\.0/);
  });

  it("passes an unjudged pin's warning on for the startup line", () => {
    const repo = scratch();
    gitInit(repo);
    file(join(repo, "attraverso.yaml"), PLAN);
    packageJson(repo, { devDependencies: { attraverso: "workspace:*" } });
    expect(from(repo, () => resolveStores()).warnings).toEqual([expect.stringContaining('"workspace:*"')]);
  });
});

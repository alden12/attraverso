/**
 * Finding every plan below where the server starts (`IMP-21`): this repo's nested plans, and an org's repos cloned
 * side by side or inside one another, each committing its own `attraverso.yaml`, so a session started anywhere in
 * that tree reads all of it.
 *
 * **What is walked.** Inside a git repo, git itself says which files count (`git ls-files`, tracked and untracked,
 * minus what it ignores), so the ignore rules are git's exactly, nested `.gitignore`s and all, with nothing parsed
 * here. **A nested git repo is walked even when the outer one ignores it**: a repo cloned into another is usually
 * gitignored by it, and is exactly the plan wanted. So the ignored folders git reports are searched for repos, and
 * only repos; inside each, its own git decides again. Outside any repo (an org folder) the folders are walked
 * directly, skipping `node_modules` and dot-folders.
 *
 * **What is skipped.** A worktree (its `.git` is a file naming a gitdir with a `commondir` in it): it is a second
 * checkout of a repo whose plan is already somewhere, and loading both would load each project twice. And a test
 * fixture's plan (a path through a `fixture`, `fixtures`, `__fixtures__` or `testdata` folder), which is data for a
 * test rather than anyone's plan: this repo's own e2e suite keeps two.
 *
 * **Settings** (`settings.nested` in a plan file, `IMP-21`). `ignore` names folders below that plan to leave
 * unsearched, and holds below it whoever started the walk, so an app keeping a plan per game session (law-and-lore's
 * `universes/`) says so once in its own plan. `depth` is how many folders below that plan's own folder the search
 * goes, and **a plan that sets it resets the budget** (Alden, 2026-12-04): a root with `depth: 1` reaches a child
 * one folder down, and that child's own `depth: 1` reaches one further, two below the root in all. A plan that
 * sets no `depth` extends nothing and gets what remains from above, so only a plan that asks searches deeper, and a
 * chain of plans cannot walk forever. Where the search starts, the budget is `DEFAULT_DEPTH` unless the plan there
 * says otherwise: three reaches an org folder's `web/packages/cloud`.
 *
 * **Bounded**, because the folder above a company's repos can be large: at most `MAX_PLANS` plans and `MAX_REPOS`
 * repos. Hitting a bound is reported, so a missing plan is visible rather than silently absent; and so is a repo git
 * could not list (git missing, a broken repo), which would otherwise read as a repo with no plans.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { parse } from "yaml";
import { isStoreFile } from "./names";
import { settingsSchema, type Settings } from "./plan";

export const MAX_PLANS = 50;
export const MAX_REPOS = 100;
export const DEFAULT_DEPTH = 3;

const FIXTURE_DIRS = new Set(["fixture", "fixtures", "__fixtures__", "testdata"]);

/** A folder never worth entering: dependencies, and dot-folders (`.git` included). */
const skippedDir = (name: string): boolean => name === "node_modules" || name.startsWith(".");

/**
 * Whether a path git listed, relative to its repo, runs through a folder to skip: a test fixture's, or one
 * `skippedDir` names, which git lists whenever the repo doesn't happen to ignore it.
 */
const skippedPath = (relativePath: string): boolean =>
  relativePath
    .split(/[\\/]/)
    .slice(0, -1)
    .some((part) => FIXTURE_DIRS.has(part) || skippedDir(part));

/**
 * Whether `dir` is the root of a repo to walk: it has a `.git`, and it is not a worktree. A submodule's `.git` is a
 * file too, pointing into the outer repo's `modules/`, and is walked: its plan is its own.
 *
 * Told apart by what git keeps in the gitdir the file names, not by its path: a linked worktree's gitdir holds a
 * `commondir` file (pointing at the repo it is a checkout of) and a submodule's never does. A path test would call a
 * submodule checked out inside a worktree a worktree, since its gitdir is `<main>/.git/worktrees/<wt>/modules/<name>`.
 */
function repoKind(dir: string): "repo" | "worktree" | null {
  const dotGit = join(dir, ".git");
  let isFile: boolean;
  try {
    isFile = statSync(dotGit).isFile();
  } catch {
    return null;
  }
  if (!isFile) return "repo";
  try {
    const gitdir = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dotGit, "utf8"))?.[1];
    return gitdir !== undefined && existsSync(join(resolve(dir, gitdir), "commondir")) ? "worktree" : "repo";
  } catch {
    return "repo";
  }
}

/**
 * `git <args>` in `repo`, its NUL-separated output split, or null when git fails (not installed, a broken repo, or
 * output past the buffer), which the caller reports rather than reading as "nothing here".
 */
function git(repo: string, args: string[]): string[] | null {
  const result = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.error !== undefined || result.status !== 0 || typeof result.stdout !== "string") return null;
  return result.stdout.split("\0").filter((entry) => entry !== "");
}

/**
 * The plan files git lists, by pathspec, so a big monorepo's listing is its plans rather than every file in it. A glob
 * pathspec's leading any-depth folder matches zero folders too, so the repo's own plan is included.
 */
const PLAN_PATHSPECS = [":(glob)**/attraverso.yaml", ":(glob)**/*.apm.yaml"];

/** Every plan found below `root`, in the order found, whether a bound stopped the search short, and any repo git could not list. */
export interface Discovery {
  paths: string[];
  capped: boolean;
  unlisted: string[];
}

/**
 * Every plan file below `root`: walked by git's rules when `root` is in a repo (pass the repo's root), directly
 * otherwise. `root`'s own plan is included when it has one.
 */
export function findStoresDown(root: string): Discovery {
  const found: string[] = [];
  const seenRepos = new Set<string>();
  const unlisted: string[] = [];
  let capped = false;

  /** The settings of the plan in `dir`, if it has one with any. Read once per folder. */
  const settingsCache = new Map<string, Settings | undefined>();
  const settingsAt = (dir: string): Settings | undefined => {
    if (settingsCache.has(dir)) return settingsCache.get(dir);
    let settings: Settings | undefined;
    try {
      for (const name of readdirSync(dir).filter(isStoreFile)) {
        const raw = (parse(readFileSync(join(dir, name), "utf8")) as { settings?: unknown } | null)?.settings;
        const read = raw === undefined ? undefined : settingsSchema.safeParse(raw);
        // A plan whose settings don't parse searches as if it had none: whether it loads is `open`'s to say.
        if (read?.success) settings = read.data;
      }
    } catch {
      settings = undefined;
    }
    settingsCache.set(dir, settings);
    return settings;
  };
  /**
   * Whether the folder `dir` may hold a plan, or be searched: within the depth budget, and not inside a folder that
   * the plan of any folder above it, up to the root, says to ignore.
   *
   * The budget is a limit on how many folders below the root, walked down from it: the root's plan's `depth`
   * (`DEFAULT_DEPTH` without one), reset at each folder on the way whose plan sets its own, to that folder's level
   * plus its `depth`. A folder past the limit is refused before its plan is read, so only a plan that was itself
   * within reach can extend it.
   */
  const searchable = (dir: string): boolean => {
    const below = relative(root, dir);
    if (below.startsWith("..")) return true; // not below the root: nothing here governs it
    const parts = below === "" ? [] : below.split(sep);
    let limit = settingsAt(root)?.nested?.depth ?? DEFAULT_DEPTH;
    for (let index = 0; index < parts.length; index++) {
      const ancestor = join(root, ...parts.slice(0, index));
      if (index > 0) {
        if (index > limit) return false;
        const reset = settingsAt(ancestor)?.nested?.depth;
        if (reset !== undefined) limit = index + reset;
      }
      const rest = parts.slice(index);
      for (const ignored of settingsAt(ancestor)?.nested?.ignore ?? []) {
        const pattern = ignored.split(/[\\/]/).filter((part) => part !== "" && part !== ".");
        if (pattern.length > 0 && pattern.length <= rest.length && pattern.every((part, at) => part === rest[at])) return false;
      }
    }
    return parts.length <= limit;
  };

  const add = (path: string): void => {
    if (found.includes(path) || !searchable(dirname(path))) return;
    if (found.length >= MAX_PLANS) {
      capped = true;
      return;
    }
    found.push(path);
  };

  const visitRepo = (repo: string): void => {
    if (seenRepos.has(repo) || !searchable(repo)) return;
    if (seenRepos.size >= MAX_REPOS) {
      capped = true;
      return;
    }
    seenRepos.add(repo);
    const tracked = git(repo, ["ls-files", "-z", "--", ...PLAN_PATHSPECS]);
    const untracked = git(repo, ["ls-files", "-z", "--others", "--exclude-standard"]);
    const ignored = git(repo, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"]);
    if (tracked === null || untracked === null || ignored === null) {
      unlisted.push(repo);
      return;
    }
    for (const path of tracked) if (isStoreFile(basename(path)) && !skippedPath(path)) add(join(repo, path));
    // Submodules: the paths `.gitmodules` names, kept only where the index really holds a gitlink (mode 160000), so a
    // stale entry is not walked. Asked for by path rather than read off a listing of every tracked file, which in a
    // big monorepo is most of the walk's cost. No `.gitmodules` (the usual case) is git exiting 1: no submodules.
    const modules = (git(repo, ["config", "-z", "-f", ".gitmodules", "--get-regexp", "\\.path$"]) ?? []).map((entry) => entry.slice(entry.indexOf("\n") + 1));
    const gitlinks = modules.length === 0 ? [] : (git(repo, ["ls-files", "-z", "--stage", "--", ...modules.map((path) => `:(literal)${path}`)]) ?? []);
    for (const entry of gitlinks) {
      const path = entry.slice(entry.indexOf("\t") + 1);
      if (entry.startsWith("160000 ") && !skippedPath(path) && repoKind(join(repo, path)) === "repo") visitRepo(join(repo, path));
    }
    // Untracked files git does not ignore. A nested repo shows as its folder with a trailing slash, since git does
    // not look inside another repo.
    for (const path of untracked) {
      if (path.endsWith("/")) {
        if (!skippedPath(path) && repoKind(join(repo, path)) === "repo") visitRepo(join(repo, path.slice(0, -1)));
      } else if (isStoreFile(basename(path)) && !skippedPath(path)) add(join(repo, path));
    }
    // What git ignores, collapsed to folders: searched for repos and nothing else.
    for (const path of ignored) {
      if (!path.endsWith("/") || skippedPath(path)) continue;
      const dir = join(repo, path.slice(0, -1));
      if (skippedDir(basename(dir))) continue;
      walk(dir, true);
    }
  };

  /** Folders outside git's say. `reposOnly` inside an ignored folder, where only a repo of its own counts. */
  const walk = (dir: string, reposOnly: boolean): void => {
    const kind = repoKind(dir);
    if (kind === "repo") return visitRepo(dir);
    if (kind === "worktree" || !searchable(dir)) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return; // unreadable: nothing to find there
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!skippedDir(entry.name) && !FIXTURE_DIRS.has(entry.name)) walk(join(dir, entry.name), reposOnly);
      } else if (!reposOnly && entry.isFile() && isStoreFile(entry.name)) add(join(dir, entry.name));
    }
  };

  // Where the walk starts is walked whatever its `.git` is: a session working in a worktree wants that checkout's
  // plans. Only a worktree found *below* is a second copy of something.
  if (repoKind(root) !== null) visitRepo(root);
  else walk(root, false);
  return { paths: found, capped, unlisted };
}

/**
 * Where to walk down from: the folder of the plan found up from the working directory, unless it is the filesystem
 * root, the home folder or above it. A plan sitting there would make the walk search the whole disk for what is
 * really one personal plan.
 */
export function walkRootFor(planDir: string, home: string): string | undefined {
  const withSep = (path: string) => (path.endsWith(sep) ? path : `${path}${sep}`);
  if (planDir === sep || withSep(home).startsWith(withSep(planDir))) return undefined;
  return planDir;
}

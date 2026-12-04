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
 * **What is skipped.** A worktree (its `.git` is a file pointing into another repo's `worktrees/`): it is a second
 * checkout of a repo whose plan is already somewhere, and loading both would load each project twice. And a test
 * fixture's plan (a path through a `fixture`, `fixtures`, `__fixtures__` or `testdata` folder), which is data for a
 * test rather than anyone's plan: this repo's own e2e suite keeps two.
 *
 * **Bounded**, because the folder above a company's repos can be large: at most `MAX_PLANS` plans and `MAX_REPOS`
 * repos, and folders outside a repo at most `MAX_DEPTH` deep. Hitting a bound is reported, so a missing plan is
 * visible rather than silently absent.
 */
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, sep } from "node:path";
import { isStoreFile } from "./names";

export const MAX_PLANS = 50;
export const MAX_REPOS = 100;
export const MAX_DEPTH = 6;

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
    return /[\\/]worktrees[\\/]/.test(readFileSync(dotGit, "utf8")) ? "worktree" : "repo";
  } catch {
    return "repo";
  }
}

/** `git ls-files` in `repo`, its NUL-separated output split, or empty when git fails (not installed, a broken repo). */
function gitLsFiles(repo: string, args: string[]): string[] {
  const result = spawnSync("git", ["-C", repo, "ls-files", "-z", ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0 || typeof result.stdout !== "string") return [];
  return result.stdout.split("\0").filter((entry) => entry !== "");
}

/** Every plan found below `root`, in the order found, and whether a bound stopped the search short. */
export interface Discovery {
  paths: string[];
  capped: boolean;
}

/**
 * Every plan file below `root`: walked by git's rules when `root` is in a repo (pass the repo's root), directly
 * otherwise. `root`'s own plan is included when it has one.
 */
export function findStoresDown(root: string): Discovery {
  const found: string[] = [];
  const seenRepos = new Set<string>();
  let capped = false;

  const add = (path: string): void => {
    if (found.includes(path)) return;
    if (found.length >= MAX_PLANS) {
      capped = true;
      return;
    }
    found.push(path);
  };

  const visitRepo = (repo: string): void => {
    if (seenRepos.has(repo)) return;
    if (seenRepos.size >= MAX_REPOS) {
      capped = true;
      return;
    }
    seenRepos.add(repo);
    // Tracked files with their modes, so a submodule (mode 160000, a "gitlink") is found without a stat per file.
    for (const entry of gitLsFiles(repo, ["--stage"])) {
      const tab = entry.indexOf("\t");
      const path = entry.slice(tab + 1);
      if (entry.startsWith("160000 ")) {
        if (!skippedPath(path) && repoKind(join(repo, path)) === "repo") visitRepo(join(repo, path));
      } else if (isStoreFile(basename(path)) && !skippedPath(path)) add(join(repo, path));
    }
    // Untracked files git does not ignore. A nested repo shows as its folder with a trailing slash, since git does
    // not look inside another repo.
    for (const path of gitLsFiles(repo, ["--others", "--exclude-standard"])) {
      if (path.endsWith("/")) {
        if (!skippedPath(path) && repoKind(join(repo, path)) === "repo") visitRepo(join(repo, path.slice(0, -1)));
      } else if (isStoreFile(basename(path)) && !skippedPath(path)) add(join(repo, path));
    }
    // What git ignores, collapsed to folders: searched for repos and nothing else.
    for (const path of gitLsFiles(repo, ["--others", "--ignored", "--exclude-standard", "--directory"])) {
      if (!path.endsWith("/") || skippedPath(path)) continue;
      const dir = join(repo, path.slice(0, -1));
      if (skippedDir(basename(dir))) continue;
      walk(dir, 0, true);
    }
  };

  /** Folders outside git's say. `reposOnly` inside an ignored folder, where only a repo of its own counts. */
  const walk = (dir: string, depth: number, reposOnly: boolean): void => {
    const kind = repoKind(dir);
    if (kind === "repo") return visitRepo(dir);
    if (kind === "worktree") return;
    if (depth > MAX_DEPTH) {
      capped = true;
      return;
    }
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return; // unreadable: nothing to find there
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!skippedDir(entry.name) && !FIXTURE_DIRS.has(entry.name)) walk(join(dir, entry.name), depth + 1, reposOnly);
      } else if (!reposOnly && entry.isFile() && isStoreFile(entry.name)) add(join(dir, entry.name));
    }
  };

  // Where the walk starts is walked whatever its `.git` is: a session working in a worktree wants that checkout's
  // plans. Only a worktree found *below* is a second copy of something.
  if (repoKind(root) !== null) visitRepo(root);
  else walk(root, 0, false);
  return { paths: found, capped };
}

/**
 * Where to walk down from: the repo's root inside one; outside, the working directory, unless it is the filesystem
 * root, the home folder or above it. Claude Desktop starts the server at `/`, and a walk from there, or from home,
 * would search the whole disk for what is really one personal plan.
 */
export function walkRootFor(cwd: string, repo: string | undefined, home: string): string | undefined {
  if (repo !== undefined) return repo;
  const withSep = (path: string) => (path.endsWith(sep) ? path : `${path}${sep}`);
  if (cwd === sep || withSep(home).startsWith(withSep(cwd))) return undefined;
  return cwd;
}

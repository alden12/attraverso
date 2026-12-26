/**
 * The plan layer as YAML: the durable, human-readable, committable form of a project (IMP-3/4). After the
 * storage pivot this is the *source of truth* - the in-memory PGlite database is rebuilt from it on load
 * (`importStore`) and written back on every mutation (`saveStore`). SQLite is gone; nothing here is a second
 * query engine, only a serialisation of the same rows.
 *
 * Two rules make it trustworthy:
 *
 * - **Deterministic.** Projects by key, areas by key, items by (area, sort_path), deps sorted; timestamps
 *   verbatim; nothing re-derived. So a one-field change is a one-line diff and committing it is meaningful.
 *   `importStore(export)` then `exportStore` round-trips byte-identical (proved in the test).
 * - **Readable, but stable.** Items reference each other by human ref (`parent: MCP-3`, `deps: [DATA-1]`),
 *   which reads well in a diff, while the uuid rides along as `id` so identity survives a rename. On load
 *   the refs are resolved back to ids.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, sep } from "node:path";
import { dataDirFor, isLegacyStore, isStoreFile, layoutPathFor, LEGACY_STORE_SUFFIX, referencesPathFor, STORE_FILE } from "./paths";
import { findStoresDown, walkRootFor, type Discovery } from "./discover";
import { checkPin } from "./pins";
import type { Database } from "../db/client";
import { ensureUser, LOCAL_IDENTITY } from "../domain/users";
import { appendMeasurements, loadMeasurements, measurementsDirFor, readMeasurements, type MeasurementRecord } from "./measurements";
import {
  exportStore,
  importStore,
  mergeLayout,
  mergeReferences,
  parseLayout,
  parseReferencesReporting,
  parseStoreReporting,
  PlanFormatError,
  replaceStore,
  splitLayout,
  splitReferences,
  stringifyLayout,
  stringifyReferences,
  stringifyStore,
  type Settings,
  type Store,
} from "./plan";

// The plan as data is `plan.ts`, split out so it loads without Node (`DIST-6`). Re-exported, so no import moves.
export * from "./plan";



/**
 * Where the project's YAML lives (IMP-5, repo file mode). In precedence:
 *   1. `explicit` (the server's `--store` CLI arg) or `APM_STORE_PATH` - a file path, absolute or relative to
 *      the working directory. This names the file, so a project can be `spanish.yaml`, anywhere.
 *   2. the nearest `attraverso.yaml` (or a 0.x `*.apm.yaml`, to be refused, `IMP-20`) found by walking up from the working
 *      directory - a repo-embedded project, committed at the repo root. Auto-discovery like tsconfig/yarn.lock,
 *      so there is usually nothing to specify. Inside a git repo the walk stops at the repo's root.
 *   3. inside a git repo with no plan yet, `attraverso.yaml` at the repo's root, created on first run - the main
 *      use, so it needs nothing configured (`IMP-20`, the user's call: a plan wanted somewhere else, such as one
 *      shared across repos, is named with `--store`).
 *   4. outside any repo, the home dir - a personal project (a language, houseplants) with no repo to live in,
 *      and where Claude Desktop lands, since launchd starts it at `/`.
 * A missing file at the resolved path is a first run, handled by `openStore`, not an error here.
 *
 * The primary store, when there are several (`IMP-17`): see `resolveStorePaths`.
 */
export function resolveStorePath(explicit?: string): string {
  const [primary] = resolveStorePaths(explicit === undefined ? undefined : [explicit]);
  return primary;
}

/**
 * Every store file to load, primary first (`IMP-17`).
 *
 * One file already holds many projects, so this is not how a second project is added - it is how a project's
 * plan comes from a *different place*, which is what `DIST-3`'s split needs: the open core's plan in the
 * public repo, the commercial plan in the private one, both open at once or the tool is worse at managing
 * its own project than it was before.
 *
 * **Primary is the first entry, and it is where a new project lands**, since `create_project` names no file.
 * That wants to be an explicit answer rather than an accident of iteration order, so it is the one the
 * existing single-file resolution would have picked.
 *
 * `APM_STORE_PATH` splits on the platform's path delimiter, the same convention as `PATH` itself, which
 * carries the same caveat: a POSIX filename may legally contain a colon and one here would be read as two
 * paths. Repeating `--store` avoids the question entirely.
 */
export function resolveStorePaths(explicit?: string[]): [string, ...string[]] {
  return resolveStores(explicit).paths;
}

/**
 * `resolveStorePaths`, saying whether finding the plans below stopped at a bound (`IMP-21`), for the startup line.
 *
 * **Discovered, the plans are the nearest up and every one below it** (`IMP-21`): the nearest plan up from the
 * working directory (as ever, never past the repo's root), then every plan below that plan's folder
 * (`findStoresDown`), so a repo's nested plans and an org folder's cloned repos load with nothing named. **The nearest
 * up stays primary**, so a project created at runtime lands where it always did.
 *
 * **Nothing below is looked for unless a plan was found up** (Alden, 2026-12-04): with none, it is
 * as it always was, a new plan at the repo's root or the home store outside one, so a repo or folder with plans only
 * further down still gets its own rather than borrowing whichever one a walk finds first. Nested plans are found from
 * a plan, never instead of one.
 *
 * `--store` and `APM_STORE_PATH` still win outright and walk nothing, so a setup that names its files is unchanged.
 */
export function resolveStores(explicit?: string[]): ResolvedStores {
  const listed = pathList(explicit) ?? pathList([process.env.APM_STORE_PATH]);
  if (listed !== undefined) return { paths: listed, found: [], capped: false, unlisted: [], skipped: [], warnings: pinsOfRequired(listed) };
  const { kept, down } = storesHere();
  const warnings = pinsOfRequired(kept);
  const { extra, skipped } = keepDistinct(kept, down.paths.filter((path) => !kept.includes(path)), warnings);
  const [first, ...rest] = [...kept, ...extra] as [string, ...string[]];
  return { paths: [first, ...rest], found: extra, capped: down.capped, unlisted: down.unlisted, skipped, warnings };
}

/** Thrown when a plan that must load (named, or the nearest up) is pinned to a range this version is outside. */
export class PinError extends Error {}

/**
 * The pin check (`IMP-28`, `pins.ts`) over the plans that always load: one refused stops the server with the reason,
 * as any required plan that can't load does, since quietly serving without the plan asked for would be worse. The
 * warnings (a pin that isn't a range) come back for the startup line.
 */
function pinsOfRequired(paths: string[]): string[] {
  const warnings: string[] = [];
  for (const path of paths) {
    const verdict = checkPin(path, { describe: fromHere });
    if (verdict === null) continue;
    if (verdict.kind === "refused") throw new PinError(`${fromHere(path)} can't be opened: ${verdict.reason}`);
    warnings.push(verdict.reason);
  }
  return warnings;
}

/**
 * Every plan file `resolveStores` would consider from the working directory, before `keepDistinct` rules any out:
 * `kept` (the primary, then the rest of the nearest up, which always load) and `down` (every plan found below).
 */
function storesHere(): { kept: [string, ...string[]]; down: Discovery } {
  const cwd = process.cwd();
  const repo = repoRootAbove(cwd);
  const up = findStoreUp(cwd, repo);
  const root = up[0] === undefined ? undefined : walkRootFor(dirname(up[0]), homedir());
  const down = root === undefined ? { paths: [], capped: false, unlisted: [] } : findStoresDown(root);
  const primary = up[0] ?? (repo !== undefined ? join(repo, STORE_FILE) : homeStorePath());
  return { kept: [...new Set([primary, ...up])] as [string, ...string[]], down };
}

/**
 * Every plan file on disk that the server would look at from here (`APM_STORE_PATH` as ever), **none left out for
 * failing to parse or for a clash**: what `npx attraverso upgrade` converts (`DIST-17`). `resolveStores`
 * skips a found plan that won't load, and a 0.x one is exactly that, so upgrading what it returns would pass over
 * every nested old plan, the ones the command exists for. There is no `--store` here, unlike `resolveStores`: the
 * upgrade takes the plans it names as bare arguments, which `plansToUpgrade` handles before this is reached.
 */
export function storePathsOnDisk(): string[] {
  const listed = pathList([process.env.APM_STORE_PATH]);
  if (listed !== undefined) return listed.filter((path) => existsSync(path));
  const { kept, down } = storesHere();
  return [...new Set([...kept, ...down.paths])].filter((path) => existsSync(path));
}

/**
 * A found plan left out, and why: `parse` for a file that does not parse, `clash` for one holding a project already
 * loaded, `pin` for one whose repo pins a version range this one is outside (`IMP-28`).
 */
export interface SkippedStore {
  path: string;
  kind: "parse" | "clash" | "pin";
  reason: string;
}

/** What `resolveStores` found: the paths to load, primary first, and what the search could not cover or left out. */
export interface ResolvedStores {
  paths: [string, ...string[]];
  /** Which of `paths` were found below rather than named or up, and so are optional to `createStoreFile`. */
  found: string[];
  /** A bound stopped the search below short (`MAX_PLANS`, `MAX_REPOS`). */
  capped: boolean;
  /** Repos below that git could not list, so any plans in them are missing. */
  unlisted: string[];
  skipped: SkippedStore[];
  /** Pins that couldn't be judged (`pins.ts`): a spec that isn't a version range, for the startup line. */
  warnings: string[];
}

/**
 * The plans found below, less any that would stop the server starting (`IMP-21`): one holding a project already
 * loaded (a second clone of a repo, or an app that keeps a plan per session under one key), or one that does not
 * parse. **Found plans are optional, named ones are not**: a plan nobody asked for must never take the server down,
 * so each is skipped with its reason, for the startup line, where a named file that clashes still fails loudly in
 * `open`. First found wins, after the plans up from the working directory, which always load.
 */
function keepDistinct(kept: string[], found: string[], warnings: string[]): { extra: string[]; skipped: SkippedStore[] } {
  const owner = new Map<string, string>();
  const handlesOf = (path: string): ProjectHandle[] => (existsSync(path) ? projectHandles(readPlanFile(readFileSync(path, "utf8"), path).store) : []);
  for (const path of kept) {
    try {
      for (const { handle } of handlesOf(path)) owner.set(handle, path);
    } catch {
      // A named or nearest plan that does not parse fails in `open`, with its own message.
    }
  }
  const extra: string[] = [];
  const keysOf = new Map<string, Set<string>>(); // each plan in `extra` -> its project keys
  const skipped: SkippedStore[] = [];
  const clash = (path: string, key: string, holder: string): SkippedStore => ({
    path,
    kind: "clash",
    reason: `its project ${key} is already loaded from ${fromHere(holder)}`,
  });
  // A copy owns the plans in its folder (Alden, 2026-12-04): when `web-test` is skipped, so is
  // `web-test/packages/billing`, even holding nothing `web` has, since a plan the real copy lacks is an experiment or
  // an older branch, not the org's context. Only a clash does this; a plan that won't parse is a typo, and its healthy
  // children still load. Shallowest folders first, since git lists by name (`apps/x/attraverso.yaml` before the root's
  // `attraverso.yaml`), and a child must not be taken before its parent is ruled out.
  const skippedDirs: string[] = [];
  const skipFolder = (entry: SkippedStore): SkippedStore => {
    skippedDirs.push(dirname(entry.path));
    return entry;
  };
  const depth = (path: string) => dirname(path).split(sep).length;
  for (const path of [...found].sort((a, b) => depth(a) - depth(b))) {
    const inside = skippedDirs.find((dir) => path.startsWith(`${dir}${sep}`));
    if (inside !== undefined) {
      skipped.push(skipFolder({ path, kind: "clash", reason: `it is inside ${fromHere(inside)}, which was skipped` }));
      continue;
    }
    // Before its projects are read, so a plan pinned elsewhere never takes a key from one that could load. Its folder
    // is not skipped with it, unlike a clash's: a repo nested inside pins its own version, and is judged by that.
    const pinned = checkPin(path, { describe: fromHere });
    if (pinned?.kind === "refused") {
      skipped.push({ path, kind: "pin", reason: pinned.reason });
      continue;
    }
    if (pinned?.kind === "warning") warnings.push(pinned.reason);
    let handles: ProjectHandle[];
    try {
      handles = handlesOf(path);
    } catch (error) {
      // A 0.x plan's refusal names the command that converts it, which is worth more on the startup line than "does
      // not parse"; any other failure keeps the short form, since a zod dump would bury the line.
      skipped.push({ path, kind: "parse", reason: error instanceof PlanFormatError ? error.problem : "does not parse" });
      continue;
    }
    // Every plan this one clashes with, not just the first: it can hold one project another plan has and a second
    // that a third has, and swapping out only the first would leave the other clash for `open` to throw on.
    const incumbents = new Map<string, string>(); // holder -> the key of the first project it shares with this plan
    for (const { handle, key } of handles) {
      const holder = owner.get(handle);
      if (holder !== undefined && !incumbents.has(holder)) incumbents.set(holder, key);
    }
    // This one takes their places only when every one is a found plan that is a throwaway copy of it (`web-test`
    // beside `web`) and holds no project this one lacks: a swap drops the copy whole, so a project only the copy has
    // would leave the session unnamed. Anything else it clashes with was here first, or is a plan up from the working
    // directory.
    const keys = new Set(handles.map(({ key }) => key));
    const replaceable = (holder: string): boolean =>
      extra.includes(holder) && isCopyOf(holder, path) && [...keysOf.get(holder)!].every((key) => keys.has(key));
    const blocker = [...incumbents].find(([holder]) => !replaceable(holder));
    if (blocker !== undefined) {
      const [holder, key] = blocker;
      skipped.push(skipFolder(clash(path, key, holder)));
      continue;
    }
    for (const [holder, key] of incumbents) {
      extra.splice(extra.indexOf(holder), 1);
      keysOf.delete(holder);
      for (const [handle, held] of owner) if (held === holder) owner.delete(handle);
      skipped.push(skipFolder(clash(holder, key, path)));
      // Its own plans may already be in: they sort by depth, and the plan replacing it can sit deeper than they do.
      const folder = dirname(holder);
      for (const child of extra.filter((kept) => kept.startsWith(`${folder}${sep}`))) {
        extra.splice(extra.indexOf(child), 1);
        keysOf.delete(child);
        for (const [handle, held] of owner) if (held === child) owner.delete(handle);
        skipped.push(skipFolder({ path: child, kind: "clash", reason: `it is inside ${fromHere(folder)}, which was skipped` }));
      }
    }
    for (const { handle } of handles) owner.set(handle, path);
    extra.push(path);
    keysOf.set(path, keys);
  }
  return { extra, skipped };
}

/**
 * A found plan as a person reads it on the startup line: relative to where the server started, since plans from
 * several repos are told apart by their folders, which `displayPath` (relative to each one's own repo) drops.
 */
export const fromHere = (path: string): string => relative(process.cwd(), path) || path;

/**
 * Whether the repo holding `copy` looks like a throwaway copy of the one holding `original`: its folder's name is
 * the original's plus a suffix (`web-test`, `web_old`, `web.bak` beside `web`), which is how a second clone gets
 * named. Alden's rule (2026-12-04), for when two found plans hold the same project; plain lengths would not do, since
 * an unrelated repo's name can be shorter than the real one's.
 */
function isCopyOf(copy: string, original: string): boolean {
  const name = (path: string) => basename(repoRootAbove(dirname(path)) ?? dirname(path));
  const [c, o] = [name(copy), name(original)];
  return c.length > o.length && c.startsWith(o) && /^[-_.]/.test(c.slice(o.length));
}

/**
 * The root of the git repo `start` is in, or undefined outside one. `.git` is a directory in a clone and a file
 * in a worktree or submodule, and either marks the root.
 */
export function repoRootAbove(start: string): string | undefined {
  for (let dir = start; ; ) {
    if (existsSync(join(dir, ".git"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/**
 * How a plan file is named to a person (`VIEW-48`): relative to the root of the repo it is in
 * (`packages/cloud/attraverso.yaml`), which is what tells two plan files in one repo apart where the basename
 * cannot; `~/...` for one in the home directory; the absolute path otherwise.
 */
export function displayPath(path: string): string {
  const root = repoRootAbove(dirname(path));
  if (root !== undefined) return relative(root, path);
  const home = homedir();
  return path.startsWith(`${home}/`) ? `~/${path.slice(home.length + 1)}` : path;
}

/**
 * The home store: `attraverso.yaml`, unless only the pre-rename `project.apm.yaml` is there (`IMP-20`), which is
 * then the one found, so it is refused naming the upgrade rather than a new, empty plan made beside it.
 */
export function homeStorePath(): string {
  // The directory keeps its pre-rename name for now: moving it is a migration of its own. Read on each call
  // rather than once at import, so a test can point `HOME` somewhere disposable.
  const dir = join(homedir(), ".ai-project-manager");
  const current = join(dir, STORE_FILE);
  const legacy = join(dir, `project${LEGACY_STORE_SUFFIX}`);
  return !existsSync(current) && existsSync(legacy) ? legacy : current;
}

/**
 * The `--store` values in an argv, in order, or undefined if there are none.
 *
 * Repeatable, because a plan can span several files (`IMP-17`), and the first is the primary. A pure
 * function of an argv rather than a reader of `process.argv`, so the server, `apm:check` and the viewer's dev
 * server share one definition instead of three that drift.
 */
export function storePathsIn(argv: string[]): string[] | undefined {
  const found = argv.flatMap((arg, index) => {
    const value = argv[index + 1];
    return arg === "--store" && value !== undefined ? [value] : [];
  });
  return found.length > 0 ? found : undefined;
}

/** The usable paths in a list of possibly-delimited values, or undefined if there are none - so an unset or
 *  entirely placeholder value falls through to the next source rather than resolving to an empty list. */
function pathList(values: (string | undefined)[] | undefined): [string, ...string[]] | undefined {
  const out = (values ?? [])
    .flatMap((value) => (value ?? "").split(delimiter))
    .map((value) => usable(value))
    .filter((value): value is string => value !== undefined)
    .map((path) => (isAbsolute(path) ? path : join(process.cwd(), path)));
  const [first, ...rest] = [...new Set(out)];
  return first === undefined ? undefined : [first, ...rest];
}

/**
 * A path we should actually act on, or undefined. Blank is unset, which matters because the `.mcpb` manifest
 * wires `APM_STORE_PATH` to an optional `user_config` field and an unfilled one arrives as an empty string.
 *
 * The `${` check is the defensive half: if a host ever passes a config placeholder through unsubstituted, we
 * would otherwise try to create a file literally named `${user_config.store_path}` - at `cwd: /` under
 * launchd, which fails with a permission error, kills the server on boot, and presents to the user as "the
 * tools did not appear" with nothing pointing at the cause. Falling back to the default is the better failure.
 */
function usable(path: string | undefined): string | undefined {
  const trimmed = path?.trim();
  if (!trimmed || trimmed.includes("${")) return undefined;
  return trimmed;
}

/**
 * Walk up from `start` for the nearest directory holding plan files - `attraverso.yaml`, or a 0.x `*.apm.yaml`
 * (`IMP-20`), found so it is refused naming the upgrade - and return **all** of them. Empty if none exists up to the filesystem root.
 *
 * All of them, not the first alphabetically, because a split plan is two files side by side in one repo
 * (`DIST-3`) and picking one of them would silently serve half a plan - which is what happened the moment
 * `cloud.apm.yaml` appeared beside `roadmap.apm.yaml`: `yarn apm:check` reported the cloud half and nothing
 * else, cheerfully. A tool that finds a plan by looking around it should find the plan, not a file from it.
 * The same goes for a directory holding both namings, which is one in the middle of moving to the new one.
 *
 * It stops at the first directory with any match rather than collecting up the whole tree, so a nested
 * checkout does not silently absorb its parent's plan. And it never walks above `ceiling`, the repo's root
 * when there is one: a repo without a plan gets one of its own (`resolveStorePaths`) rather than quietly using a
 * plan file that happens to sit in a folder above it.
 *
 * **`attraverso.yaml` comes first, then the rest alphabetically**, so the primary is the new file wherever there
 * is one - which decides only where a project created at runtime lands. Where that matters, name the files
 * with `--store` and the given order wins.
 */
function findStoreUp(start: string, ceiling?: string): string[] {
  for (let dir = start; ; ) {
    let names: string[] = [];
    try {
      names = readdirSync(dir);
    } catch {
      names = []; // an unreadable directory just means "keep walking up"
    }
    const matches = names
      .filter(isStoreFile)
      .sort((a, b) => Number(b === STORE_FILE) - Number(a === STORE_FILE) || a.localeCompare(b));
    if (matches.length > 0) return matches.map((name) => join(dir, name));
    const parent = dirname(dir);
    if (dir === ceiling || parent === dir) return []; // reached the repo's root, or the filesystem's
    dir = parent;
  }
}

/** Distinguishes one writer's scratch file from another's. Process id and a counter rather than a random
 *  name, so a stray one left by a crash says who wrote it and roughly when. */
let scratch = 0;

/**
 * Write `text` over `path` atomically (temp + rename), so a reader or a crash never sees a half-written file.
 * This IS the durability: the write is the commit.
 *
 * **The temp path is per-writer** (`IMP-15`). It was a fixed `<path>.tmp`, which meant concurrent saves all
 * wrote the same scratch file and raced the rename: the first consumed it and the rest failed with `ENOENT`.
 * Within one process `createStoreFile` now serialises saves so they cannot overlap at all, but the unique
 * name is still what makes this safe between *two* processes on one file - `IMP-13` refuses that case, and
 * refusing it depends on reading a hash that a foreign writer has not just truncated under us.
 *
 * A failed rename leaves the scratch file behind, so it is removed on the way out. Best-effort: a store that
 * could not be written is the error worth reporting, not the tidying that also failed.
 */
async function writeAtomic(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${++scratch}.tmp`;
  try {
    await writeFile(tmp, text);
    await rename(tmp, path);
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {});
    throw error;
  }
}

/**
 * Serialise the database to `path`, atomically. `only` restricts it to those project ids, which is how one
 * file of several is written without the others' projects leaking into it (`IMP-17`); omitted, it is the
 * whole database, which is what a single-file store always wants. `settings` is the file's own, written ahead of
 * its projects through `planText` like every other writer's, so a caller holding them cannot drop them.
 */
export async function saveStore(db: Database, path: string, only?: ReadonlySet<string>, settings?: Settings): Promise<string> {
  // The local account's projects, which in file mode is all of them: `insertStore` stamps that owner on
  // everything it imports, and nothing else can create a project in this process. Passing an owner anyway,
  // rather than exporting the table, keeps one rule - a project is reached through its owner or not at all.
  const { id: ownerId } = await ensureUser(db, LOCAL_IDENTITY);
  const { plan, sides } = splitSides(restrict(await exportStore(db, ownerId), only));
  const text = planText(plan, settings);
  // References before the plan, as `save` does (see there); a side file only when it has something in it.
  for (const kind of SIDE_KINDS) if (!kind.empty(sides.get(kind)!)) await writeAtomic(kind.pathFor(path), kind.stringify(sides.get(kind)!));
  await writeAtomic(path, text);
  return hashOf(text); // so a caller tracking freshness knows exactly what it left on disk
}

/**
 * Each file as the server would write it, keyed by path (`IMP-19`) - the reference `apm:check` holds a
 * committed file to.
 *
 * **Canonical means "what a save would produce", and nothing else.** Not a separate normaliser with its own
 * rules, which would be a second definition of the layout and would drift from the first; this is the save
 * path's own export and partition, so a file that passes is by construction a file the next save leaves
 * alone. That is the property sync needs: an export differs from what is committed only by what changed.
 *
 * Expects every file already imported into `db`, as `apm:check` does - one runtime, as the server holds it.
 */
export async function canonicalForms(db: Database, loaded: { path: string; store: Store }[]): Promise<Map<string, string>> {
  const { id: ownerId } = await ensureUser(db, LOCAL_IDENTITY);
  const full = await exportStore(db, ownerId);
  const forms = new Map<string, string>();
  for (const { path, store } of loaded) {
    const { plan, sides } = splitSides(restrict(full, new Set(store.projects.map((p) => p.id))));
    forms.set(path, planText(plan, store.settings));
    // The references file too, which is real data and so held to the same standard; the layout is the viewer's
    // memory, rewritten on every draw, so a hand-edited one is not worth failing a build over.
    const references = sides.get(REFERENCES)!;
    if (!REFERENCES.empty(references)) forms.set(referencesPathFor(path), stringifyReferences(references as never));
  }
  return forms;
}

/**
 * A plan file's text: its projects, after the file's own `settings` when it has any (`IMP-21`). The one place they
 * are written back, so a save, `saveStore` and `canonicalForms` (what `apm:check` and its `--fix` hold a file to)
 * cannot disagree about them, and a check never calls a file with settings non-canonical or `--fix` drops them.
 */
const planText = (plan: Store, settings: Settings | undefined): string =>
  stringifyStore(settings === undefined ? plan : { settings, ...plan });

/** Rewrite a file atomically: temp file, then rename. Exported for `apm:check --fix`, which rewrites a file
 *  exactly as a save would and so should fail exactly as a save would. */
export { writeAtomic };

/** The store narrowed to some project ids, preserving `exportStore`'s order so the result stays deterministic. */
export const restrict = (store: Store, only?: ReadonlySet<string>): Store =>
  only === undefined ? store : { projects: store.projects.filter((project) => only.has(project.id)) };

/** Content hash of the store, as the identity of a particular version of the file. Cheap: these files are
 *  tens of kilobytes and this runs once per mutation, next to a full serialise and a rename. */
const hashOf = (text: string): string => createHash("sha256").update(text).digest("hex");

/** The hash of what is on disk now, or null if there is no file there. */
async function hashOnDisk(path: string): Promise<string | null> {
  try {
    return hashOf(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}

/**
 * A cheap identity for the file, so the common case - nobody touched it - costs one `stat` and no read.
 *
 * Size rides along with the mtime because a same-millisecond rewrite is not impossible, but neither is the
 * authority here: this only decides whether hashing is worth doing, and the hash decides whether to reload.
 */
async function stampOf(path: string): Promise<string | null> {
  try {
    const info = await stat(path);
    return `${info.mtimeMs}:${info.size}`;
  } catch {
    return null;
  }
}

/** The side files' names, spelled once: `withSides`' `given` is keyed by them, so a misspelt key is a type error
 *  rather than a lookup that misses and quietly reads the file on disk instead. */
export type SideName = "references" | "layout";

/**
 * A file beside the plan in its data folder, holding one part of it so that part stays out of the plan's diffs:
 * the layout (`VIEW-23.2`) and the source references (`CTX-13`). In memory each is part of the plan as ever, so the
 * database, the tools and the hosted import never see the split; only reading and writing the files do.
 *
 * **`guarded` is the one real difference.** References are data, so a save refuses to overwrite a foreign change
 * to them exactly as it refuses for the plan. The layout is memory the viewer recomputes and saves on every draw,
 * so overwriting a foreign change costs a map that settles back, and refusing would fail an unrelated tool call
 * over a position.
 */
interface SideKind {
  name: SideName;
  pathFor: (storePath: string) => string;
  guarded: boolean;
  /** The file's part, and the keys its schema dropped (`IMP-22`; see `droppedKeys`). */
  parse: (text: string) => { side: Record<string, unknown>; dropped: string[] };
  stringify: (side: Record<string, unknown>) => string;
  split: (store: Store) => { plan: Store; side: Record<string, unknown> };
  merge: (store: Store, side: Record<string, unknown>) => Store;
  empty: (side: Record<string, unknown>) => boolean;
}
const LAYOUT: SideKind = {
  name: "layout",
  pathFor: layoutPathFor,
  guarded: false,
  // A position map is records all the way down, so nothing in it can be an unknown key.
  parse: (text) => ({ side: parseLayout(text), dropped: [] }),
  stringify: (side) => stringifyLayout(side as never),
  split: (store) => {
    const { plan, layouts } = splitLayout(store);
    return { plan, side: layouts };
  },
  merge: (store, side) => mergeLayout(store, side as never),
  empty: (side) => Object.keys(side).length === 0,
};
const REFERENCES: SideKind = {
  name: "references",
  pathFor: referencesPathFor,
  guarded: true,
  parse: parseReferencesReporting,
  stringify: (side) => stringifyReferences(side as never),
  split: (store) => {
    const { plan, references } = splitReferences(store);
    return { plan, side: references };
  },
  merge: (store, side) => mergeReferences(store, side as never),
  empty: (side) => Object.keys(side).length === 0,
};
/** References first: `save` writes them before the plan, so a save cut short leaves sources whose pointers are not
 *  written yet (loaded as they are, and retired, never lost, by the next edit) rather than pointers with nothing
 *  behind them. */
const SIDE_KINDS: readonly SideKind[] = [REFERENCES, LAYOUT];

/** A plan with every side file's part taken out, and each part by kind. */
function splitSides(store: Store): { plan: Store; sides: Map<SideKind, Record<string, unknown>> } {
  const sides = new Map<SideKind, Record<string, unknown>>();
  let plan = store;
  for (const kind of SIDE_KINDS) {
    const split = kind.split(plan);
    plan = split.plan;
    sides.set(kind, split.side);
  }
  return { plan, sides };
}

/**
 * A side file as read from disk, or null when there is none. Parse failures throw, naming the file: a half-merged
 * layout or references file should fail as loudly as a half-merged plan rather than quietly dropping its part.
 */
async function readSideFile(
  kind: SideKind,
  path: string,
  given?: string,
): Promise<{ side: Record<string, unknown>; dropped: string[]; hash: string; stamp: string | null } | null> {
  let text: string;
  if (given !== undefined) text = given;
  else
    try {
      text = await readFile(path, "utf8");
    } catch {
      return null;
    }
  try {
    return { ...kind.parse(text), hash: hashOf(text), stamp: await stampOf(path) };
  } catch (cause) {
    throw sideFileError(kind.name, path, cause);
  }
}

/** A side file that would not parse, named as every reader of one names it (the loader's, and the upgrade's own read
 *  of the old references file). */
export function sideFileError(name: SideName, path: string, cause: unknown): Error {
  return new Error(`${path} is not a ${name} file: ${cause instanceof Error ? cause.message : String(cause)}`);
}

/**
 * A plan file's text, read as the loader reads it: `parseStoreReporting`, and **refused under the name 0.x plans had**
 * (`<name>.apm.yaml`), naming the upgrade, which renames it and its `.apm/` folder (`DIST-17`). Discovery still finds
 * that name for exactly this, so an old plan is refused out loud rather than passed over for a new, empty
 * `attraverso.yaml` beside it, and so `npx attraverso upgrade` finds it.
 */
export function readPlanFile(text: string, path: string): { store: Store; dropped: string[] } {
  if (isLegacyStore(path))
    throw new PlanFormatError(`it has the name 0.x plans had; run \`npx attraverso upgrade\` in its folder once to rename it to ${STORE_FILE}`, path);
  return parseStoreReporting(text, { source: path });
}

/**
 * Refuse to create a plan under the name 0.x plans had. Only an explicit `--store` (or `APM_STORE_PATH`) can ask for
 * one, since discovery never creates a file it did not find; without this the server would write it, and its next
 * load would refuse it through `readPlanFile`, so the refusal is moved to the moment the name is chosen.
 */
export function refuseNewLegacyPlan(path: string): void {
  if (isLegacyStore(path))
    throw new PlanFormatError(`a new plan cannot take the name 0.x plans had, which 1.0 refuses to load; name it ${STORE_FILE}`, path);
}

/** Where a side file of the plan at `path` is when its data folder is `dataDir` rather than the plan's own: the same
 *  place relative to the folder (not only the same file name, so a kind kept in a subfolder of it keeps that
 *  subfolder), and its usual path without one. The one spelling of that remap, so the file `withSides` reads and
 *  the one the upgrade names in an error are always the same file. */
function sidePathIn(kind: SideKind, path: string, dataDir?: string): string {
  return dataDir === undefined ? kind.pathFor(path) : join(dataDir, relative(dataDirFor(path), kind.pathFor(path)));
}

/** `sidePathIn` by kind name, for the upgrade, which reads its 0.x references file itself before converting it. */
export const sidePathFor = (name: SideName, path: string, dataDir?: string): string =>
  sidePathIn(SIDE_KINDS.find((kind) => kind.name === name)!, path, dataDir);

/**
 * A plan file's text with its side files laid over it, as `openStore` and `apm:check` load one.
 *
 * `given` is a side file's text by kind name, read in place of the file's own: the upgrade's, which converts the old
 * references file before it is read. Taken here rather than the upgrade reading that file itself, so every kind still
 * comes through `SIDE_KINDS` (a kind added later is read by the upgrade too, not dropped by its save) and a failure
 * still names the file it belongs to. `dataDir` reads the side files from another folder than the plan's own: the
 * upgrade's again, since a 0.x `<name>.apm.yaml` keeps them in `.apm/`, which 1.0's `dataDirFor` no longer names.
 */
export async function withSides(path: string, store: Store, { given = {}, dataDir }: { given?: Readonly<Partial<Record<SideName, string>>>; dataDir?: string } = {}): Promise<Store> {
  let out = store;
  for (const kind of SIDE_KINDS) {
    const read = await readSideFile(kind, sidePathIn(kind, path, dataDir), given[kind.name]);
    if (read !== null) out = kind.merge(out, read.side);
  }
  return out;
}

/**
 * Open the store: rebuild the database from the file, or create it empty if this is a first run. Reports which
 * happened, so the caller can say so.
 *
 * Creating it eagerly rather than leaving the first mutation to write it is what makes a fresh install legible:
 * the file exists to be opened, committed or pointed at from the moment the server starts, instead of a path
 * that only materialises once you happen to write something. It cannot scatter stray stores through a tree,
 * because the only paths that reach here without existing are an explicit `--store` (deliberate) and the
 * home-dir fallback; discovery only ever returns a file it just found.
 */
export async function openStore(db: Database, path: string): Promise<{ created: boolean; hash: string }> {
  if (existsSync(path)) {
    const text = await readFile(path, "utf8");
    await importStore(db, await withSides(path, readPlanFile(text, path).store));
    return { created: false, hash: hashOf(text) };
  }
  refuseNewLegacyPlan(path);
  // an empty database serialises to `projects: []`, which loads back cleanly
  return { created: true, hash: await saveStore(db, path) };
}

/**
 * Refuse two store files that hold the same project, by name.
 *
 * Left to the database this surfaces as a unique-index violation naming a column and two uuids, which says
 * nothing about which files are involved - and the files are the only thing that can say. The mistake is a
 * plausible one: copy a plan file to start a second one, forget to re-key it.
 *
 * Shared by every loader rather than owned by `createStoreFile`, because `apm:check` is where a person most
 * likely meets it, and a check that reported the raw constraint error would be the least helpful place for
 * the readable version to be missing.
 */
export function assertDistinctProjects(loaded: { path: string; store: Store }[]): void {
  const seen = new Map<string, string>();
  for (const { path, store } of loaded) {
    for (const { handle } of projectHandles(store)) {
      const first = seen.get(handle);
      if (first !== undefined && first !== path) {
        throw new Error(`${path} and ${first} both hold project ${handle} - two store files cannot share a project`);
      }
      seen.set(handle, path);
    }
  }
}

/** A way two files can hold one project: the same key, or the same id. */
interface ProjectHandle {
  handle: string;
  key: string;
}

/**
 * Each project's two handles, the one rule for what makes two files clash, shared by the refusal here and by
 * `keepDistinct`, which skips a found plan for the same reason rather than letting `open` refuse it.
 */
const projectHandles = (store: Store): ProjectHandle[] =>
  store.projects.flatMap((project) => [
    { handle: `key "${project.key}"`, key: project.key },
    { handle: `id ${project.id}`, key: project.key },
  ]);

/**
 * The store file with the one piece of state that makes writing to it safe: the hash of the version this
 * process last read or wrote (`IMP-13`).
 *
 * **Why a guard is needed at all.** A mutation rewrites the *whole* file, so two processes on one store do not
 * interleave, they overwrite - the later write silently discards everything the other did since it last
 * loaded. That is not hypothetical: on 2026-07-30 two Claude Code windows on one repo destroyed a ticket that
 * had been created, acknowledged and correctly written minutes earlier. Nothing errored, and the window that
 * lost the ticket went on reporting it as present, because it was still in that process's memory.
 *
 * **The fix is on the second writer, not the first.** The bug report's instinct was to confirm the flush
 * before reporting success; that would have changed nothing, since the flush happened and was correct. What is
 * missing is that the *next* process to write never checks whether the file is still the one it read.
 *
 * **This is a guard, not a mutex.** Two processes can still race between the check and the rename, and no
 * amount of checking closes that without a lock (`IMP-13` step 3). It closes the case that actually occurs -
 * writes minutes apart from two windows a person is switching between - and it converts a silent destruction
 * into a refusal, which is the difference that matters.
 *
 * **A refused save leaves the database ahead of the file**, so the error says so plainly. The server cannot
 * quietly reconcile: re-applying an arbitrary mutation onto a reloaded database is not generally possible, and
 * merging two whole-file writes is a merge algorithm over a format git already merges better. What `IMP-10`
 * changed is the ending: `refresh` reloads before the next call does anything, so the process recovers by
 * itself instead of refusing every write until someone reconnects it. The one mutation caught in between is
 * still lost, and the error is what says so.
 *
 * **`refresh` is the other half, and the more important one** (`IMP-10`). The file changes under a running
 * server constantly - a `git pull`, a branch switch, a hand edit, the other window - and a process that keeps
 * answering from the copy it booted with returns wrong answers rather than errors, which for a memory tool is
 * the worst failure shape there is. Checked on read rather than watched: `fs.watch` is inconsistent across
 * platforms and misses exactly the rename-based replacement git does, whereas a check on the read path has no
 * window in which a change can have happened and the check not run.
 */
export interface StoreFile {
  /** The primary store: where a project created at runtime lands, and what the viewer resolves media against. */
  path: string;
  /** Every store file this process loaded, primary first (`IMP-17`), less any optional one `open` skipped. */
  readonly paths: string[];
  /** Load the files into `db` (creating an empty one on a first run), remembering what was read. */
  open(db: Database): Promise<{ created: boolean; skipped: { path: string; reason: string }[] }>;
  /**
   * Rebuild `db` from the files if something else changed one since we last read or wrote it. True when the rebuild
   * changed something an agent reads (a plan file or a guarded side file); a layout-only rebuild still happens and
   * counts in `reloads`, but returns false, since announcing it would follow every viewer redraw (`IMP-22`).
   */
  refresh(db: Database): Promise<boolean>;
  /** Serialise `db` over the files, refusing if one is no longer the version we last read or wrote. */
  save(db: Database): Promise<void>;
  /**
   * Append newly recorded measurements to their month files (`METRIC-2`).
   *
   * Separate from `save` on purpose: `save` re-serialises the whole plan, which is exactly what these rows are
   * kept out of. An append costs the new rows and nothing else, and it is why a year of readings does not make
   * recording one number expensive.
   */
  appendMeasurements(records: MeasurementRecord[]): Promise<void>;
  /** How many times `refresh` has rebuilt the database from changed files since boot (`VIEW-7`). */
  reloads(): number;
  /**
   * The file a project lives in, by key: the one that supplied it, or the primary for a project created since,
   * which is where a save puts it. Runtime knowledge rather than anything a file records about itself.
   */
  fileOf(key: string): string;
  /** The primary file's own `settings`, as last read or written (`IMP-21`): config the store already holds parsed. */
  settings(): Settings | undefined;
}

/**
 * One store file's place in this process: the version it is working from, and which projects came out of it.
 *
 * **`ids` and `keys` are runtime state and are never serialised.** A file that recorded its own path or its
 * own membership would be wrong the moment a checkout moved or a project was migrated between halves of the
 * split, and the file is the source of truth precisely because it holds no facts about its environment.
 */
interface Tracked {
  path: string;
  /** Content hash of the version this process last read or wrote, or null before it has seen one. */
  known: string | null;
  /** `stat` identity of that version, so the untouched case costs one syscall and no read. */
  stamp: string | null;
  /** Project ids this file supplied. */
  ids: Set<string>;
  /** Project keys this file supplied, for routing a measurement to the right month directory. */
  keys: Set<string>;
  /** The file's own `settings`, as last read: not data, so kept here and written back on every save (`IMP-21`). */
  settings: Settings | undefined;
  /** Keys the schema dropped from the version last read: written by a newer attraverso, so never written back (`IMP-22`). */
  dropped: string[];
  /**
   * With `dropped`, the hash of what this process would write for the file as it read it: its export always differs
   * from the file (it lacks the dropped keys), so this is what tells "nothing of mine changed here" from a change.
   */
  baseline: string | null;
  /** A save was refused over `dropped`, so the next refresh rebuilds from the file even though it hasn't moved. */
  reloadNext: boolean;
}

/** One side file's place in this process, as `Tracked` is a plan file's: shared by the plans whose data folder holds it. */
interface SideEntry {
  kind: SideKind;
  known: string | null;
  stamp: string | null;
  owners: Tracked[];
  /** As on `Tracked`: keys the schema dropped from the version last read. */
  dropped: string[];
  /** As on `Tracked`: with `dropped`, the hash of what this process would write for the file as it read it. */
  baseline: string | null;
}

/**
 * `optional` names files found rather than asked for (`IMP-21`): one that fails to load (its plan, its side files, an
 * import refusing a dangling ref, its measurements) is left out with its reason instead of stopping `open`, since a
 * cloned repo's broken plan must not keep a session in an unrelated repo from starting. Left out for the life of the
 * process: a fix to it needs a restart, which the startup line naming it says.
 */
export function createStoreFile(where: string | string[], optional: readonly string[] = []): StoreFile {
  const files: Tracked[] = (typeof where === "string" ? [where] : where).map((path) => ({
    path,
    known: null,
    stamp: null,
    ids: new Set(),
    keys: new Set(),
    settings: undefined,
    dropped: [],
    baseline: null,
    reloadNext: false,
  }));
  const primary = files[0];
  // Not reachable through `resolveStorePaths`, which always yields one; a direct caller passing `[]` would
  // otherwise get a store that silently holds nothing.
  if (primary === undefined) throw new Error("a store needs at least one file path");

  const claim = (file: Tracked, store: Store): void => {
    file.ids = new Set(store.projects.map((project) => project.id));
    file.keys = new Set(store.projects.map((project) => project.key));
  };

  /**
   * The side files (the layout, `VIEW-23.2`; the references, `CTX-13`), one of each kind per data folder, with the
   * version this process last read or wrote. Keyed by path rather than hung off each plan file, because two plan
   * files can share a data folder (two named with `--store` in one folder share its `.attraverso/`) and so share one of each.
   */
  const sideFiles = new Map<string, SideEntry>();
  for (const kind of SIDE_KINDS) {
    for (const file of files) {
      const path = kind.pathFor(file.path);
      const entry = sideFiles.get(path) ?? { kind, known: null, stamp: null, owners: [], dropped: [], baseline: null };
      entry.owners.push(file);
      sideFiles.set(path, entry);
    }
  }

  /**
   * Read every side file from disk and lay it over the plans it belongs to, recording what was read. Runs on open
   * and on every rebuild, so the database's layout and references are always the files' - a branch switch that
   * changes only the map, or only a source, reloads it like any other change.
   */
  const overlaySides = async (loaded: { file: Tracked; store: Store }[]): Promise<{ file: Tracked; store: Store }[]> => {
    const out = [...loaded];
    for (const [path, entry] of sideFiles) {
      if (!entry.owners.some((owner) => out.some(({ file }) => file === owner))) continue;
      const read = await readSideFile(entry.kind, path);
      if (read === null) continue; // none yet: whatever the plans carry inline (from before the split) stands
      entry.known = read.hash;
      entry.stamp = read.stamp;
      entry.dropped = read.dropped;
      for (let index = 0; index < out.length; index++) {
        const one = out[index]!;
        if (entry.owners.includes(one.file)) out[index] = { file: one.file, store: entry.kind.merge(one.store, read.side) };
      }
    }
    return out;
  };

  /** Measurements for every store, read once per directory: two plan files side by side in one folder
   *  share a `.attraverso/measurements`, and reading it twice would double every reading it holds. */
  const loadAllMeasurements = async (db: Database, of: readonly Tracked[] = files): Promise<void> => {
    const dirs = [...new Set(of.map((file) => measurementsDirFor(file.path)))];
    const records: MeasurementRecord[] = [];
    for (const dir of dirs) records.push(...(await readMeasurements(dir)));
    await loadMeasurements(db, records);
  };

  const remember = async (file: Tracked, hash: string): Promise<void> => {
    file.known = hash;
    file.stamp = await stampOf(file.path);
  };

  /**
   * The database exported once and partitioned into each file's plan text and side parts, as `save` writes them.
   * One query, so the files cannot disagree about a project that changed between two reads of the database.
   */
  const partition = async (db: Database) => {
    const { id: ownerId } = await ensureUser(db, LOCAL_IDENTITY);
    const full = await exportStore(db, ownerId);
    const claimed = new Set(files.flatMap((file) => [...file.ids]));
    const sidesOf = new Map<Tracked, Map<SideKind, Record<string, unknown>>>();
    const plans: { file: Tracked; mine: Store["projects"]; text: string; hash: string }[] = [];
    for (const file of files) {
      const mine = full.projects.filter((p) => file.ids.has(p.id) || (file === primary && !claimed.has(p.id)));
      const { plan, sides } = splitSides({ projects: mine });
      sidesOf.set(file, sides);
      const text = planText(plan, file.settings);
      plans.push({ file, mine, text, hash: hashOf(text) });
    }
    // Each side file's text is the union of its owners' parts, since plans sharing a data folder share the file.
    // Left out when it has nothing to hold and no file yet: a store never drawn, or never sourced, gets no empty file.
    const sides: { path: string; entry: SideEntry; text: string; hash: string }[] = [];
    for (const [path, entry] of sideFiles) {
      const side: Record<string, unknown> = Object.assign({}, ...entry.owners.map((owner) => sidesOf.get(owner)?.get(entry.kind) ?? {}));
      if (entry.kind.empty(side) && entry.known === null) continue;
      const text = entry.kind.stringify(side);
      sides.push({ path, entry, text, hash: hashOf(text) });
    }
    return { plans, sides };
  };

  /**
   * Every file's `baseline`, plan and side alike, after a load: only for a file that dropped keys, which is rare, so
   * the export is too. A side file needs one as much as a plan does, or a references file a newer version wrote would
   * differ from its export forever, and every save, an old viewer's layout save included, would be refused over it.
   */
  const settleBaselines = async (db: Database): Promise<void> => {
    const entries = [...sideFiles.values()];
    for (const file of files) file.baseline = null;
    for (const entry of entries) entry.baseline = null;
    if (!files.some((file) => file.dropped.length > 0) && !entries.some((entry) => entry.dropped.length > 0)) return;
    const { plans, sides } = await partition(db);
    for (const { file, hash } of plans) if (file.dropped.length > 0) file.baseline = hash;
    for (const { entry, hash } of sides) if (entry.dropped.length > 0) entry.baseline = hash;
  };

  /**
   * One file operation at a time (`IMP-15`). Both `refresh` and `save` read the files and then update `known`
   * and `stamp` from what they found, and neither is atomic, so overlapping them corrupts the pair.
   *
   * Overlapping saves was the loud half: they used to race one scratch file and fail with `ENOENT`. The quiet
   * half is worse and is why this covers `refresh` too. Between a save's `rename` and its `remember` the file
   * on disk is new while `known` still holds the previous hash, so a refresh landing in that window reads a
   * hash it does not recognise, concludes a foreign process wrote the file, and runs `replaceStore` - clearing
   * the database and rebuilding it from a snapshot that predates any insert committed since. A dropped
   * ticket, no error, nothing to notice.
   *
   * This is reachable in normal use rather than exotic: `guarded` refreshes at the start of every tool call
   * and persists at the end, and Claude Code fans out independent tool calls by design.
   *
   * **Honest about the evidence**: the overlapping-save half is covered by a test that was proved to fail
   * without this. The refresh half is not - the window is a single `stat` wide, and removing the queue while
   * keeping the per-writer temp name leaves every test passing (measured 2026-08-09). Hitting it reliably
   * would need a seam existing only to slow the save down. Kept on the argument rather than the test, because
   * the cost is one promise chain and the failure it prevents is a silently dropped ticket.
   *
   * One queue across every file rather than one each, because `refresh` and `save` both span all of them: a
   * per-file lock would let a save of one interleave with a reload of another, which is the same torn state
   * the queue exists to prevent.
   *
   * A queue rather than a lock, because the work is already promise-shaped. Failures do not poison it - the
   * chain continues either way, and each caller still sees its own outcome.
   */
  let queue: Promise<unknown> = Promise.resolve();
  let reloads = 0;
  function exclusive<T>(work: () => Promise<T>): Promise<T> {
    // `work` in both slots so a failure does not poison the chain: the next queued call runs either way,
    // and each caller still gets its own outcome from `run`.
    const run = queue.then(work, work);
    // The no-ops change no ordering whatsoever (verified) - they exist to attach a rejection handler to `run`
    // *now*. Chaining `queue = run` attaches nothing, so `run` stays an orphan until the next call happens to
    // handle it, and if none comes a failure becomes an unhandled rejection, which Node terminates the process
    // for by default. That combination is reachable: an `IMP-13` refusal is an expected failure, this server is
    // long-lived, and one missed `await` on a persist would turn a refused save into a dead server mid-session.
    queue = run.then(
      () => {},
      () => {},
    );
    return run;
  }

  return {
    path: primary.path,
    get paths() {
      return files.map((file) => file.path);
    },
    reloads: () => reloads,
    fileOf: (key) => (files.find((file) => file.keys.has(key)) ?? primary).path,
    settings: () => primary.settings,

    // Not queued: this runs once at boot, before the server accepts a call, so there is nothing to race.
    async open(db) {
      // The optional files first, each loaded alone and left out if any of it fails, before the rest: they only add.
      const optionals = files.filter((file) => optional.includes(file.path));
      const required = files.filter((file) => !optional.includes(file.path));
      // Every required file is read and parsed before any of it is inserted, so a second store that does not parse
      // fails with nothing loaded rather than with half a plan in the database.
      const loaded: { file: Tracked; store: Store }[] = [];
      for (const file of required) {
        if (!existsSync(file.path)) {
          refuseNewLegacyPlan(file.path);
          loaded.push({ file, store: { projects: [] } });
          continue;
        }
        const text = await readFile(file.path, "utf8");
        const { store, dropped } = readPlanFile(text, file.path);
        loaded.push({ file, store });
        file.settings = store.settings;
        file.known = hashOf(text);
        file.dropped = dropped;
      }
      assertDistinctProjects(loaded.map(({ file, store }) => ({ path: file.path, store })));

      let created = false;
      for (const { file, store } of await overlaySides(loaded)) {
        claim(file, store);
        await importStore(db, store);
      }
      for (const { file } of loaded) {
        // A first run writes the empty file eagerly, for the reason `openStore` gives: a path that only
        // materialises once you happen to write something is not a path you can commit or point at.
        if (file.known === null) {
          created = true;
          await remember(file, await saveStore(db, file.path, file.ids, file.settings));
        } else {
          file.stamp = await stampOf(file.path);
        }
      }
      // After the plan, always: a measurement names its subject by item ref, so the items have to be there
      // for it to resolve (METRIC-2).
      await loadAllMeasurements(db, required);
      const skipped: { path: string; reason: string }[] = [];
      const measured = new Set(required.map((file) => measurementsDirFor(file.path)));
      for (const file of optionals) {
        try {
          const text = await readFile(file.path, "utf8");
          const { store, dropped } = readPlanFile(text, file.path);
          assertDistinctProjects([...loaded, { file, store }].map((one) => ({ path: one.file.path, store: one.store })));
          const [overlaid] = await overlaySides([{ file, store }]);
          const dir = measurementsDirFor(file.path);
          // One transaction, so a plan whose readings fail to load leaves none of its projects behind either.
          await db.transaction(async (tx) => {
            await importStore(tx, overlaid!.store);
            if (!measured.has(dir)) await loadAllMeasurements(tx, [file]);
          });
          measured.add(dir);
          claim(file, overlaid!.store);
          loaded.push({ file, store });
          file.settings = store.settings;
          file.known = hashOf(text);
          file.dropped = dropped;
          file.stamp = await stampOf(file.path);
        } catch (error) {
          skipped.push({ path: file.path, reason: `it does not load: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}` });
          files.splice(files.indexOf(file), 1);
          for (const [path, entry] of sideFiles) {
            entry.owners = entry.owners.filter((owner) => owner !== file);
            if (entry.owners.length === 0) sideFiles.delete(path);
          }
        }
      }
      await settleBaselines(db);
      return { created, skipped };
    },

    // Not queued either: an append touches only the month files, which `save` and `refresh` never read or
    // write, so there is nothing here for them to race with.
    async appendMeasurements(records) {
      // Routed by the project key the record already carries, so a reading lands beside the plan that owns
      // its subject. An unrecognised key goes to the primary, which is where its project would have been
      // created moments earlier.
      const byPath = new Map<string, MeasurementRecord[]>();
      for (const record of records) {
        const owner = files.find((file) => file.keys.has(record.project)) ?? primary;
        const dir = measurementsDirFor(owner.path);
        (byPath.get(dir) ?? byPath.set(dir, []).get(dir)!).push(record);
      }
      for (const [dir, rows] of byPath) await appendMeasurements(dir, rows);
    },

    refresh: (db) => exclusive(async () => {
      const fresh = new Map<Tracked, { store: Store; dropped: string[]; hash: string; stamp: string }>();
      for (const file of files) {
        const current = await stampOf(file.path);
        // Untouched, or gone. A missing file is deliberately **not** a reload: there is nothing to load, and
        // emptying the plan because someone checked out a branch that predates it would be the worst available
        // reading of "the file changed". `save` still refuses, so nothing is written over whatever did that.
        if (current === null || (current === file.stamp && !file.reloadNext)) continue;

        const text = await readFile(file.path, "utf8");
        const hash = hashOf(text);
        if (hash === file.known && !file.reloadNext) {
          file.stamp = current; // our own write seen again, or a touch that changed no bytes
          continue;
        }
        // Parsed before anything is cleared, and nothing is recorded until every file has parsed: a
        // half-written or badly-merged file must leave the loaded plan intact, and must keep failing on every
        // call rather than once. A server serving a plan it can no longer re-read should say so every time it
        // is asked.
        fresh.set(file, { ...readPlanFile(text, file.path), hash, stamp: current });
      }
      // The side files by the same test, so a pull that moved only the map, or only a source, still reloads it.
      // A layout-only change reloads without saying so (`IMP-22`): nothing an agent reads is drawn from it, and the
      // viewer saves the layout every time its page places a new item, so announcing it told every agent with a
      // viewer open that the plan had changed under it, after nearly every create_item.
      let sideMoved = false;
      let guardedMoved = false;
      for (const [path, entry] of sideFiles) {
        const current = await stampOf(path);
        if (current === null || current === entry.stamp) continue;
        if ((await hashOnDisk(path)) === entry.known) entry.stamp = current;
        else {
          sideMoved = true;
          if (entry.kind.guarded) guardedMoved = true;
        }
      }
      if (fresh.size === 0 && !sideMoved) return false;

      // The runtime holds the *union* of the files, so a change in one rebuilds from all of them. Reloading
      // only the file that moved would mean clearing part of the database, and a partial clear is a second
      // way for the two to disagree; the files are tens of kilobytes, so re-reading them is not worth
      // inventing one for. Files that did not move (or have gone missing) contribute what is already loaded.
      const { id: ownerId } = await ensureUser(db, LOCAL_IDENTITY);
      const loadedNow = await exportStore(db, ownerId);
      const claimed = new Set(files.flatMap((file) => [...file.ids]));
      const union = await overlaySides(
        files.map((file) => {
          const moved = fresh.get(file);
          if (moved !== undefined) return { file, store: moved.store };
          // A project created since the last save belongs to nobody yet; it is the primary's, which is where a
          // save would have put it.
          const mine = loadedNow.projects.filter((p) => file.ids.has(p.id) || (file === primary && !claimed.has(p.id)));
          return { file, store: { projects: mine } };
        }),
      );
      assertDistinctProjects(union.map(({ file, store }) => ({ path: file.path, store })));

      await replaceStore(db, { projects: union.flatMap(({ store }) => store.projects) });
      for (const { file, store } of union) {
        claim(file, store);
        const moved = fresh.get(file);
        if (moved !== undefined) {
          file.known = moved.hash;
          file.settings = moved.store.settings;
          file.stamp = moved.stamp;
          file.dropped = moved.dropped;
          file.reloadNext = false;
        }
      }
      // `clearAll` truncates every table, measurements included, so a reload has to bring them back or a
      // branch switch would silently empty a year of readings that no plan file ever held.
      await loadAllMeasurements(db);
      await settleBaselines(db);
      reloads += 1;
      return fresh.size > 0 || guardedMoved;
    }),

    save: (db) => exclusive(async () => {
      // Every file is checked before any is written: a refusal must leave the whole set as it was, or a
      // mutation spanning two plans would land in one of them and be refused by the other. A guarded side file -
      // the references, which are data - is held to the same rule as the plan it belongs to.
      const refuse = (path: string, gone: boolean): never => {
        throw new Error(
          `refusing to save: ${path} ${gone ? "has been deleted" : "has changed"} since this server loaded it, ` +
            "so writing would overwrite whatever changed it (another apm server, a git checkout, or a hand edit). " +
            "This change was applied in memory but NOT saved. " +
            (gone
              ? "Restore the file, or reconnect the apm server to start a fresh one, then make the change again."
              : "The next call reloads the file, which discards this change, so make it again after that."),
        );
      };
      for (const file of files) {
        const current = await hashOnDisk(file.path);
        if (file.known !== null && current !== file.known) refuse(file.path, current === null);
      }
      for (const [path, entry] of sideFiles) {
        if (!entry.kind.guarded || entry.known === null) continue;
        const current = await hashOnDisk(path);
        if (current !== entry.known) refuse(path, current === null);
      }

      const { plans, sides } = await partition(db);
      // A file is unchanged when its export is what was last read or written, or, for one that dropped keys, what
      // this process would have written for it as read (`baseline`). The same rule for plan and side files.
      const unchanged = ({ file, hash }: { file: Tracked | SideEntry; hash: string }) => hash === file.known || (file.baseline !== null && hash === file.baseline);

      // Worked out before anything is written, so the refusal below can stop the whole save.
      const sideWrites = sides.filter(({ entry, hash }) => !unchanged({ file: entry, hash }));

      // A file this process read with keys it doesn't know was written by a newer attraverso (`IMP-22`): rewriting it
      // would delete them, so the save is refused, and only when this process changed something in that file. An
      // old viewer saving its layout changes no plan or references file, so it keeps working. The next refresh rebuilds from the
      // files, so the refused change is dropped rather than left in memory, served but never saved.
      const stripping = [
        ...plans.filter((plan) => plan.file.dropped.length > 0 && !unchanged(plan)).map(({ file }) => ({ path: file.path, dropped: file.dropped })),
        ...sideWrites.filter(({ entry }) => entry.kind.guarded && entry.dropped.length > 0).map(({ path, entry }) => ({ path, dropped: entry.dropped })),
      ];
      if (stripping.length > 0) {
        for (const file of files) file.reloadNext = true;
        const { path, dropped } = stripping[0]!;
        throw new Error(
          `refusing to save: ${path} has fields this version of attraverso doesn't know (${dropped.join(", ")}), so a ` +
            "newer version wrote it, and saving would delete them. Restart this server (reconnect it, or restart the " +
            "viewer) so it runs the newer code. This change was applied in memory but NOT saved, and the next call " +
            "reloads the file, which discards it.",
        );
      }

      // The references before the plans (so a save cut short between them loses nothing; see `SIDE_KINDS`) and the
      // layout after.
      const writeSides = async (kind: SideKind) => {
        for (const { path, entry, text, hash } of sideWrites) {
          if (entry.kind !== kind) continue;
          await writeAtomic(path, text);
          entry.known = hash;
          entry.stamp = await stampOf(path);
        }
      };
      await writeSides(REFERENCES);
      for (const plan of plans) {
        const { file, mine, text, hash } = plan;
        // Nothing of this file's changed, so it is not rewritten at all. That is what keeps a mutation to one
        // half of a split plan out of the other half's git history, and it is why `persist()` can stay
        // argumentless: the files work out for themselves which of them a change belonged to. A layout or a
        // references-only change lands here too, and changes nothing in the plan file, which is the point of the
        // split (`VIEW-23.2`, `CTX-13`).
        if (unchanged(plan)) continue;
        await writeAtomic(file.path, text);
        claim(file, { projects: mine });
        await remember(file, hash);
      }
      await writeSides(LAYOUT);
    }),
  };
}

/**
 * The store's two side effects with a database already bound, as the transport layer sees them: write through
 * after a mutation, refresh before a read.
 *
 * One value rather than two loose callbacks, so nothing can be handed the ability to write without the ability
 * to notice it is out of date - which is precisely the pair the viewer host and the tool layer each need.
 */
export interface StoreAccess {
  persist(): Promise<void>;
  refresh(): Promise<boolean>;
  /** How many times the files have been reloaded from disk since boot, for the viewer's version token (`VIEW-7`).
   *  Optional: a store with no files to reload (database mode, a test's stub) has none. */
  reloads?(): number;
  /** The plan files, for the viewer to watch (`VIEW-7`). Optional for the same reason as `reloads`. */
  paths?(): readonly string[];
  /**
   * The plan file a project lives in, so a `code` source is checked against that file's own checkout (`CTX-13`).
   * **Absent on a host with no checkout, and that absence is what keeps git off the hosted server**: the code
   * check runs only where this answers.
   */
  planFileOf?(projectKey: string): string;
  /** Append recorded measurements to their month files, without re-serialising the plan (`METRIC-2`). */
  appendMeasurements(records: MeasurementRecord[]): Promise<void>;
  /** The primary plan file's `settings` (`IMP-21`). Optional, as `reloads` is: a store with no file has none. */
  settings?(): Settings | undefined;
}

export const accessTo = (store: StoreFile, db: Database): StoreAccess => ({
  persist: () => store.save(db),
  refresh: () => store.refresh(db),
  reloads: () => store.reloads(),
  paths: () => store.paths,
  planFileOf: (key) => store.fileOf(key),
  settings: () => store.settings(),
  appendMeasurements: (records) => store.appendMeasurements(records),
});

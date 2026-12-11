/**
 * `attraverso upgrade` (`DIST-17`): convert 0.x plan files to the current format, once, in place.
 *
 * 1.0 reads only the current shape: the loader refuses a file that still holds a 0.x one (`formatProblem`) and names
 * this command, rather than carrying a reader for every old shape forever. Decided with Alden (2026-12-11) over the
 * earlier design of an upgrade run on every load, renames included: that was most of a thousand review lines for a
 * case only his own plans were known to hit.
 *
 * **What it does to each plan:** converts every 0.x shape in it and its references file (`upgradeShapes`), reads the
 * result as the loader does, then writes it back as a save would, stamped with the format. A `<name>.apm.yaml` becomes `attraverso.yaml`
 * and its `.apm/` folder `.attraverso/`, measurements and media with it. **No merging**: a folder holding more than
 * one old plan, or an old plan beside an `attraverso.yaml`, is left alone and named, to merge by hand. Nothing is
 * committed: the changes are the user's to look at and commit, as any other edit.
 *
 * Each file loads into a database of its own, so two plans that share a project key can still be upgraded one by one.
 */
import { existsSync, readdirSync, readFileSync, renameSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { createInMemoryDb } from "../db/memory";
import { findStoresDown } from "../serialise/discover";
import { formatProblem, importStore, PLAN_FORMAT, PlanFormatError, readStore, type Store } from "../serialise/plan";
import { dataDirFor, isLegacyStore, LEGACY_STORE_SUFFIX, STORE_FILE } from "../serialise/paths";
import { saveStore, sideFileError, sidePathFor, storePathsOnDisk, withSides } from "../serialise/store";
import { upgradeShapes } from "../serialise/upgradeShapes";
import { parse, stringify } from "yaml";
import { ZodError } from "zod";

/** What happened to one plan file. */
export type Upgraded =
  | { path: string; outcome: "current" }
  | { path: string; outcome: "upgraded"; renamedTo?: string }
  | { path: string; outcome: "skipped"; reason: string };

/** The data folder a plan has before its upgrade: `.apm/` beside a `<name>.apm.yaml`, which 1.0 no longer reads, and
 *  otherwise `dataDirFor`'s, so the current folder's name is spelled in one place. */
const oldDataDir = (path: string): string => (isLegacyStore(path) ? join(dirname(path), ".apm") : dataDirFor(path));

/** Where an old-named plan goes, or why it can't go there without a merge only a person should do. */
function renameTarget(path: string): { to: string } | { reason: string } {
  const dir = dirname(path);
  const to = join(dir, STORE_FILE);
  if (existsSync(to)) return { reason: `${STORE_FILE} is already beside it, so merge the two by hand, then run this again` };
  const others = readdirSync(dir).filter((name) => name.endsWith(LEGACY_STORE_SUFFIX) && name !== basename(path));
  if (others.length > 0) return { reason: `${others.join(", ")} share its folder, so merge them into one ${STORE_FILE} by hand, then run this again` };
  const data = dataDirFor(to);
  if (existsSync(oldDataDir(path)) && existsSync(data)) return { reason: `${basename(data)}/ is already beside its ${basename(oldDataDir(path))}/, so merge the two by hand` };
  return { to };
}

/** The old references file's parsed YAML, or `{}` when there is none, a failure naming the file as the loader's do. */
function readOldReferences(path: string): unknown {
  if (!existsSync(path)) return {};
  try {
    return parse(readFileSync(path, "utf8")) ?? {};
  } catch (cause) {
    throw sideFileError("references", path, cause);
  }
}

/** A 0.x plan in the current shape, its side files laid over it as the loader lays them. Throws when it won't load. */
async function readPlan(path: string, raw: unknown): Promise<Store> {
  // Before converting: a newer plan may have moved a field the old shapes require, and should be told to update
  // attraverso rather than shown the schema error that would make.
  const newer = formatProblem(raw);
  if (newer?.newer === true) throw new PlanFormatError(newer.problem, path);
  const referencesPath = sidePathFor("references", path, oldDataDir(path));
  let converted;
  try {
    converted = upgradeShapes(raw, readOldReferences(referencesPath));
  } catch (cause) {
    // Its zod error says which key; only the plan or its references file can be the one at fault, so name both.
    if (cause instanceof ZodError) throw new Error(`${path} or ${referencesPath} is not shaped like a 0.x plan: ${cause.message}`);
    throw cause;
  }
  const { plan, references } = converted;
  // The converted references go through the loader's side-file reading, as text, for its schema and its errors.
  return withSides(path, readStore(plan, { source: path }).store, { given: { references: stringify(references) }, dataDir: oldDataDir(path) });
}

/** Upgrade one plan file in place. */
export async function upgradePlan(path: string): Promise<Upgraded> {
  const text = readFileSync(path, "utf8");
  const raw: unknown = parse(text);
  const old = isLegacyStore(path);
  if (!old && formatProblem(raw) === null && (raw as { format?: unknown } | null)?.format === PLAN_FORMAT) return { path, outcome: "current" };

  // Read before anything moves, so a file that won't parse (or is a newer format) is reported with nothing renamed.
  let store;
  try {
    store = await readPlan(path, raw);
  } catch (error) {
    return { path, outcome: "skipped", reason: error instanceof Error ? error.message : String(error) };
  }
  const target = old ? renameTarget(path) : { to: path };
  if ("reason" in target) return { path, outcome: "skipped", reason: target.reason };

  const { db, close } = await createInMemoryDb();
  try {
    await importStore(db, store);
    if (old) {
      // The data folder first: the side files are written into the new one by the save below.
      if (existsSync(oldDataDir(path))) renameSync(oldDataDir(path), dataDirFor(target.to));
      renameSync(path, target.to);
    }
    await saveStore(db, target.to, undefined, store.settings);
  } finally {
    await close();
  }
  return old ? { path, outcome: "upgraded", renamedTo: target.to } : { path, outcome: "upgraded" };
}

/**
 * The plans to upgrade: each named file, every plan below each named folder, or with nothing named every plan the
 * server would look at from here (the nearest up and every one below it), **including the ones it would skip**
 * (`storePathsOnDisk`): the server leaves out a found plan that won't load, and a 0.x one is exactly that.
 */
export function plansToUpgrade(args: string[]): string[] {
  if (args.length === 0) return storePathsOnDisk();
  return args.flatMap((arg) => {
    // The server's `--store` would otherwise read as a file called "--store" that does not exist; the upgrade takes
    // its plans bare, so say that instead.
    if (arg.startsWith("--")) throw new Error(`${arg} is not an option here: name the plan files or folders directly`);
    const path = resolve(arg);
    if (!existsSync(path)) throw new Error(`${arg} does not exist`);
    return statSync(path).isDirectory() ? findStoresDown(path).paths : [path];
  });
}

export async function runUpgrade(args: string[]): Promise<void> {
  const paths = plansToUpgrade(args);
  if (paths.length === 0) {
    process.stderr.write("attraverso upgrade: no plan found here\n");
    return;
  }
  const shown = (path: string): string => relative(process.cwd(), path) || path;
  let skipped = false;
  let changed = false;
  for (const path of paths) {
    const result = await upgradePlan(path);
    if (result.outcome === "current") process.stderr.write(`${shown(path)}: already current\n`);
    else if (result.outcome === "upgraded") {
      changed = true;
      process.stderr.write(`${shown(path)}: upgraded${result.renamedTo === undefined ? "" : `, now ${shown(result.renamedTo)}`}\n`);
    } else {
      skipped = true;
      process.stderr.write(`${shown(path)}: not upgraded: ${result.reason}\n`);
    }
  }
  // Only a run that wrote something has a diff to look over.
  process.stderr.write(changed ? "Look the changes over with git diff, then commit them.\n" : "Nothing was changed.\n");
  if (skipped) process.exitCode = 1;
}

/**
 * Validate the project store (the `apm:check` in `yarn verify`, replacing the old `roadmap:check` now that
 * the store, not `ROADMAP.md`, is the source of truth). It resolves the store the same way the server does
 * (the nearest `attraverso.yaml`, or `--store <path>`; a 0.x `*.apm.yaml` is found only to be refused), parses it against the store schema, and loads it into a
 * throwaway in-memory database via `importStore` - the boot path - so a schema violation, a duplicate ref, or
 * a dependency/parent pointing at no item fails here, in CI, rather than at read time. A CLI, so stdout is fine.
 *
 * **Every store, not the first one** (`IMP-17`). A plan can span several files, and the server holds their
 * union, so a check that read one of them would validate a graph the server never loads - and once `DIST-3`
 * splits this plan in two, the half it skipped is the half nobody is checking. Loading them all into one
 * database also catches what only the union can show: two files claiming the same project.
 *
 * **And every file must already be in the layout a save would write** (`IMP-19`). A file edited by hand keeps
 * its own layout until the next save rewrites it, so that save's diff buries its one real change under
 * everything the hand edit left behind - 1,740 lines around two in one project's first cloud round trip. Sync
 * cannot tell those apart, so it is refused here, where a person is looking. `--fix` rewrites each file
 * through the save path itself; commit that on its own, so the reformatting is one reviewable step rather than
 * noise inside the next real change.
 *
 * **The plans it checks are the ones the server loads** (`IMP-21`): the nearest up and every plan found below, or
 * `--store`'s files. The server skips a found plan that does not parse, so a plan nobody asked for cannot stop it
 * starting; a validator must not, since a skipped file is one nobody is checking, so that fails here with the parse
 * error. A found plan skipped for holding a project already loaded is named but passes, because the server skips it
 * the same way (a second clone, a plan per session); a search cut short by a bound or a git failure is named too.
 */
import { existsSync, readFileSync } from "node:fs";
import { relative } from "node:path";
import { createInMemoryDb } from "../src/db/memory";
import { checkReferences } from "../src/serialise/referenceCheck";
import {
  assertDistinctProjects,
  canonicalForms,
  importStore,
  misnumberedItems,
  orphanedReferences,
  parseReferences,
  readPlanFile,
  resolveStores,
  storePathsIn,
  withSides,
  writeAtomic,
} from "../src/serialise/store";
import { referencesPathFor } from "../src/serialise/paths";
import { refreshMentions } from "../src/domain/mentions";
import type { OwnedProjectId } from "../src/domain/owned";

async function main(): Promise<void> {
  const { paths, capped, unlisted, skipped, warnings } = resolveStores(storePathsIn(process.argv));
  for (const { path, reason } of skipped.filter(({ kind }) => kind === "clash")) console.error(`store: skipped ${shown(path)}: ${reason}, as the server does`);
  if (capped) console.error("store: stopped looking for plans at a bound, so some may be unchecked: name them with --store");
  for (const repo of unlisted) console.error(`store: git could not list ${shown(repo)}, so plans there are unchecked`);
  for (const warning of warnings) console.error(`store: ${warning}`);
  // A plan pinned to a range this version is outside is skipped by the server too (`IMP-28`), but unlike a clash it
  // is nobody's duplicate: it is a plan going unchecked, so it fails, naming the version to run it with.
  const pinned = skipped.filter(({ kind }) => kind === "pin");
  if (pinned.length > 0) {
    console.error(`store: FAILED, a plan found below is pinned to another attraverso, so the server skips it\n${pinned.map(({ path, reason }) => `  - ${shown(path)}: ${reason}`).join("\n")}`);
    process.exit(1);
  }
  const unparsed = skipped.filter(({ kind }) => kind === "parse");
  if (unparsed.length > 0) {
    // Parsed again for the error itself, which the server's skip only summarises.
    const errors = unparsed.map(({ path }) => {
      try {
        readPlanFile(readFileSync(path, "utf8"), path);
        return `  - ${shown(path)}: does not parse`;
      } catch (error) {
        return `  - ${shown(path)}: ${error instanceof Error ? error.message : String(error)}`;
      }
    });
    console.error(`store: FAILED, a plan found below does not parse, so the server skips it\n${errors.join("\n")}`);
    process.exit(1);
  }
  const missing = paths.filter((path) => !existsSync(path));
  if (missing.length > 0) {
    console.error(`store: FAILED\n${missing.map((path) => `  - ${path} does not exist`).join("\n")}`);
    process.exit(1);
  }
  // Parsed before anything is loaded, so a schema error names its own file rather than surfacing as a
  // failure to insert whichever file happened to be read first.
  // With their side files laid over them, layout and source references, as the server loads them.
  const stores = await Promise.all(
    paths.map(async (path) => {
      const text = readFileSync(path, "utf8");
      return { path, text, store: await withSides(path, readPlanFile(text, path).store) };
    }),
  );
  // Named before the insert that would otherwise report it as a unique-index violation on two uuids.
  assertDistinctProjects(stores);
  const fix = process.argv.includes("--fix");
  const drifted: string[] = [];
  const { db, close } = await createInMemoryDb();
  try {
    // FK-validates every dependency and parent, and rejects two files that hold the same project.
    for (const { store } of stores) await importStore(db, store);
    // Mentions are loaded as written (`CTX-18.1`), so text edited by hand can leave them stale, and a plan written
    // before they were stored has none. Recomputed here, a stale list is a file that differs from what a save writes,
    // and `--fix` writes the right one.
    for (const { store } of stores) for (const project of store.projects) await refreshMentions(db, project.id as OwnedProjectId, "apm:check");

    const canonical = await canonicalForms(db, stores);
    // The plan files and their references files (real data, so held to the same standard): every one a save
    // would write, and every one on disk, so a references file the plan no longer needs is caught too.
    const onDisk = new Map(stores.map(({ path, text }) => [path, text]));
    for (const { path } of stores) {
      const references = referencesPathFor(path);
      if (existsSync(references)) onDisk.set(references, readFileSync(references, "utf8"));
      else if (canonical.has(references)) onDisk.set(references, "");
    }
    for (const [path, text] of onDisk) {
      const expected = canonical.get(path) ?? (path.endsWith("references.yaml") ? "{}\n" : undefined);
      if (expected === undefined || expected === text) continue;
      if (fix) {
        await writeAtomic(path, expected);
        console.log(`store: rewrote ${shown(path)} in the layout a save writes`);
      } else {
        drifted.push(`${shown(path)}: differs from what a save would write, from line ${firstDifference(text, expected)}`);
      }
    }
  } finally {
    await close();
  }
  if (drifted.length > 0) {
    console.error(
      `store: NOT CANONICAL\n${drifted.map((line) => `  - ${line}`).join("\n")}\n` +
        "  Edited outside the tools, so the next save would rewrite it and bury its real change in the diff;\n" +
        "  or text edited by hand names other items than its `mentions:` list says.\n" +
        "  Run `yarn apm:check --fix` and commit the result on its own.",
    );
    process.exit(1);
  }
  // A ref and its sort path that disagree load fine, and then the next allocation in that area hands out a taken number.
  const misnumbered = stores.flatMap(({ path, store }) => misnumberedItems(store).map((line) => `${shown(path)}: ${line}`));
  if (misnumbered.length > 0) {
    console.error(`store: MISNUMBERED\n${misnumbered.map((line) => `  - ${line}`).join("\n")}\n  Rename refs with rename_items, which moves the sort path with them.`);
    process.exit(1);
  }
  // Source references (CTX-13): what loading let through, and what only a parse of the prose can see.
  const references = stores.map(({ path, store }) => ({ path, ...checkReferences(store) }));
  const referenceErrors = references.flatMap(({ path, errors }) => errors.map((error) => `${shown(path)}: ${error}`));
  // And sources in a references file with nowhere to go: a project, item or heading no plan has, which a save drops.
  for (const path of new Set(paths.map(referencesPathFor))) {
    if (!existsSync(path)) continue;
    for (const orphan of orphanedReferences(stores.map(({ store }) => store), parseReferences(readFileSync(path, "utf8")))) {
      referenceErrors.push(`${shown(path)}: ${orphan}`);
    }
  }
  if (referenceErrors.length > 0) {
    console.error(`store: REFERENCES\n${referenceErrors.map((line) => `  - ${line}`).join("\n")}`);
    process.exit(1);
  }
  const changed = references.reduce((sum, { changed }) => sum + changed, 0);
  if (changed > 0) console.log(`store: ${changed} source${changed === 1 ? "" : "s"} vouched for text that has changed since (advisory)`);
  const totals = stores
    .flatMap(({ store }) => store.projects)
    .map((p) => `${p.key}: ${p.items.length} items, ${p.areas.length} areas`)
    .join("; ");
  console.log(`store: OK (${totals}) in ${paths.length === 1 ? paths[0] : `${paths.length} files`}.`);
}

/** A path relative to where the command ran when it is inside it, absolute otherwise - `../../..` is not a
 *  location anyone can act on. */
function shown(path: string): string {
  const near = relative(process.cwd(), path);
  return near === "" || near.startsWith("..") ? path : near;
}

/** The 1-based line where two texts first disagree, so the report points somewhere a person can look. */
function firstDifference(a: string, b: string): number {
  const left = a.split("\n");
  const right = b.split("\n");
  const at = left.findIndex((line, index) => line !== right[index]);
  return (at === -1 ? Math.min(left.length, right.length) : at) + 1;
}

main().catch((error) => {
  console.error(`store: FAILED\n  - ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});

/**
 * A one-time conversion of this repo's own plan files (`CTX-19.2`): their context sections become context items,
 * each in the area it is about rather than in `ABOUT` where an unattended load puts them.
 *
 * Any plan file converts by itself as it loads (`contextAsItems`), into `ABOUT`, and `rename_items` moves each item
 * on from there. This repo's sections were placed by hand instead, in the PR that made the change, so their refs are
 * right from the first commit: a ref is permanent, and moving them afterwards would leave a tombstone for every
 * `ABOUT` ref, refs that never existed anywhere but in that commit. The mapping is the one in CTX-19.2, by title.
 *
 *   node_modules/.bin/vite-node packages/core/scripts/convertContext.ts
 *
 * Run from the repo root. Kept beside the other plan scripts as the record of how it was done, not run again: a
 * converted plan has no sections left, so a second run changes nothing.
 */
import { and, eq } from "drizzle-orm";
import { createInMemoryDb } from "../src/db/memory";
import { sortPath } from "../src/db/ids";
import { items, projects } from "../src/db/schema";
import { openStore, saveStore } from "../src/serialise/store";
import { PROTOCOL_TITLE } from "../src/serialise/contextItems";

/** Plan file -> section title -> the area it belongs in. Anything unlisted stays in `ABOUT`. */
const AREAS: Record<string, Record<string, string>> = {
  "attraverso.yaml": {
    "Where the model bends": "PROJ",
    "The one-session assumption": "CTX",
    "The storage model: project-management-as-code": "DATA",
    "Assumption to revisit": "DATA",
    "Prompt rendering examples (for testing)": "MCP",
    "Tool surface: what was deliberately not built": "MCP",
    "Licensing and the open-core line": "DIST",
    "Review rules": "PLAT",
  },
  "packages/reviewer/attraverso.yaml": {
    "Review pipeline": "ARCH",
    "Review format (draft)": "FLOW",
    "Reading preferences": "KNOW",
  },
  "packages/cloud/attraverso.yaml": {},
};

for (const [path, areas] of Object.entries(AREAS)) {
  // One database per file: each holds its own projects, and a cross-project dependency is by key, so nothing
  // here reaches across files.
  const { db, close } = await createInMemoryDb();
  await openStore(db, path); // the load converts the sections into ABOUT
  for (const project of await db.select().from(projects)) {
    const converted = await db
      .select()
      .from(items)
      .where(and(eq(items.projectId, project.id), eq(items.areaKey, "ABOUT")));
    // Highest top-level number per area, so each move takes the next free ref there. ABOUT starts empty: every
    // item in it came from this conversion, and the ones that stay are renumbered from 1 in their file order.
    const taken = new Map<string, number>();
    for (const item of await db.select({ ref: items.ref, area: items.areaKey }).from(items).where(eq(items.projectId, project.id))) {
      if (item.area === "ABOUT" || item.ref.includes(".")) continue;
      taken.set(item.area, Math.max(taken.get(item.area) ?? 0, Number(item.ref.split("-")[1])));
    }
    const ordered = converted.sort((a, b) => a.sortPath.localeCompare(b.sortPath));
    for (const item of ordered) {
      const area = item.title === PROTOCOL_TITLE ? "ABOUT" : (areas[item.title] ?? "ABOUT");
      const number = (taken.get(area) ?? 0) + 1;
      taken.set(area, number);
      const ref = `${area}-${number}`;
      // Moved in place: references, comments and the protocol pointer are all by the item's id, so they follow.
      await db.update(items).set({ ref, areaKey: area, sortPath: sortPath(ref) }).where(eq(items.id, item.id));
      console.log(`${path}: ${item.title} -> ${ref}`);
    }
  }
  await saveStore(db, path);
  await close();
}

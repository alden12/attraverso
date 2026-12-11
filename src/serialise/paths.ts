/**
 * What a plan file is called, and where the files that belong to it live (`IMP-20`).
 *
 * The plan is `attraverso.yaml`, one fixed name like `package.json`, so a repo needs nothing configured for the
 * server to find it. It replaced `<name>.apm.yaml`, which 1.0 still finds but refuses to load (`readPlanFile`),
 * naming `npx attraverso upgrade`, which renames it and its `.apm/` folder (`DIST-17`).
 *
 * Kept apart from `store.ts` so `media/` and `measurements.ts` can share the one rule without importing the
 * whole store layer.
 */
import { basename, join } from "node:path";

import { LEGACY_STORE_SUFFIX } from "./names";

// The names themselves are Node-free, in `names.ts`, so the library can export them.
export { isStoreFile, LEGACY_STORE_SUFFIX, STORE_FILE } from "./names";

/** Whether this plan file uses the pre-`IMP-20` name, which only the upgrade reads. */
export const isLegacyStore = (storePath: string): boolean => basename(storePath).endsWith(LEGACY_STORE_SUFFIX);

/** The folder beside a plan file that holds its measurements, media, layout and references, whatever the file's name. */
export const dataDirFor = (storePath: string): string => join(storePath, "..", ".attraverso");

/**
 * Where a plan file's graph layout lives (`VIEW-23.2`): `layout.yaml` in its data folder. Out of the plan file
 * because positions change on every drag and every new item, and the plan file is the one a reviewer reads.
 */
export const layoutPathFor = (storePath: string): string => join(dataDirFor(storePath), "layout.yaml");

/**
 * Where a plan's source references live (`CTX-13`): beside it in its data folder, like its layout, because a source
 * carries a verbatim quote or a URL and a copy of the claim it vouched for - bulk a reader of the plan never reads,
 * and which would bury the items in it. Unlike the layout it is real data, so a save guards it like the plan.
 */
export const referencesPathFor = (storePath: string): string => join(dataDirFor(storePath), "references.yaml");

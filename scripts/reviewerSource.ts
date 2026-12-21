/**
 * Where the reviewer's source is, for the builds that compile it into core (VIEW-74.2): its app (`src`), which the
 * local viewer draws as its Reviews page, and its read-only server (`host`), which the viewer host serves that page's
 * data from. In the monorepo they are `packages/reviewer/src` and `packages/reviewer/host`, beside core; in the public
 * repo, which holds only core, the export copies them to `reviewer/src` and `reviewer/host`
 * (`scripts/public/mirrors.json`), so core builds there on its own too. The copy is looked for first.
 *
 * Imported as `@reviewer-ui/...` and `@reviewer-host/...`, which every config that compiles core resolves through
 * `reviewerAliases` (the viewer's, the server's and vitest's, the standalone build, cloud's, and the monorepo root's
 * for vite-node), and `tsconfig.json`'s `paths` resolve the same way for the type check. Node-only, for configs.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";

/** The reviewer's folder holding `src` and `host`, for core's root folder. */
export function reviewerRoot(coreRoot: string): string {
  const found = [join(coreRoot, "reviewer"), join(coreRoot, "..", "reviewer")].find((folder) =>
    existsSync(join(folder, "src", "embed.tsx")),
  );
  if (found === undefined) throw new Error(`The reviewer's source was not found, at reviewer/ or ../reviewer/ from ${coreRoot}.`);
  return found;
}

/** The import aliases, for a vite config's `resolve.alias`. */
export function reviewerAliases(coreRoot: string): Record<string, string> {
  const root = reviewerRoot(coreRoot);
  return { "@reviewer-ui": join(root, "src"), "@reviewer-host": join(root, "host") };
}

/**
 * Where vite-node's CLI is, for core's places that launch it by path: `setup:desktop` (written into Claude Desktop's
 * config), and `checkStore.test.ts` and `compacted.test.ts` (spawned on this Node). One lookup so they cannot drift
 * apart. Not the only one in the repo: the reviewer's `grammarLoad.test.ts` keeps its own copy, because another package
 * may import only `attraverso/library` from core, so it cannot call this.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

/**
 * Found by resolution, not by path: hoisted to the workspace root's `node_modules` in development, beside this package
 * in a checkout of the public repo (`DIST-3`), so no one relative path holds in both. And the entry is read from the
 * package's own `bin` rather than named: it was `vite-node.mjs` until vite-node 6 moved it to `dist/cli.mjs`, and a
 * hardcoded name wrote a Desktop config pointing at a file that no longer existed. `bin` may be a string or a map by
 * npm's rules, so both are read; a map without the entry throws here, rather than handing a caller an undefined path.
 */
export function viteNodeBin(): string {
  const manifest = createRequire(import.meta.url).resolve("vite-node/package.json");
  const bin = (JSON.parse(readFileSync(manifest, "utf8")) as { bin: string | Record<string, string> }).bin;
  const entry = typeof bin === "string" ? bin : bin["vite-node"];
  if (!entry) throw new Error(`vite-node's package.json (${manifest}) names no "vite-node" bin`);
  return join(dirname(manifest), entry);
}

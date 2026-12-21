import { defineConfig, type Plugin, type ViteDevServer } from "vite";
import react from "@vitejs/plugin-react";
import { readFile, stat } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { asPlan, displayPath, mergeLayout, mergeReferences, parseLayout, parseReferences, readPlanFile, resolveStorePaths } from "../src/serialise/store";
import { nestingOf } from "../src/serialise/nesting";
import { layoutPathFor, referencesPathFor } from "../src/serialise/paths";
import type { Database } from "../src/db/client";
import { summariseFromFiles } from "../src/serialise/measurements";
import { createChangeFeed } from "../src/mcp/changes";
import { scopeStyles } from "./scopeStyles";

// The viewer's Vite root is this folder, set explicitly rather than left to the invocation: `vite --config
// roadmap/vite.config.ts` would otherwise leave the root at the repo root and never find index.html. It reads
// scripts/tickets.ts from the repo root by relative path, so widen the fs allow-list to the repo root. This is
// a dev-only tool, so it keeps its own config apart from the server's build config at the repo root.
const viewerRoot = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = fileURLToPath(new URL("..", import.meta.url));

/**
 * Serves the plan at `/api/store` (VIEW-11), so the viewer fetches its data at runtime instead of having
 * the plan inlined into the bundle at build time.
 *
 * The path is resolved exactly as the MCP server resolves it (`APM_STORE_PATH`, else the nearest
 * `attraverso.yaml` walking up from the working directory), so `yarn viewer` and Claude Desktop never disagree
 * about which file is "the" store, and `APM_STORE_PATH=~/.ai-project-manager/attraverso.yaml yarn viewer`
 * renders a personal project with nothing to configure.
 *
 * **Several stores serve as their union** (`IMP-17`), which is what the server holds, so a split plan renders
 * as one graph here too. Any of them changing refreshes the page, because the viewer's job is to show what the
 * plan currently is and it cannot know which file a reader is watching.
 *
 * An edit to the YAML - by the MCP server writing through, or by hand - is pushed down `/api/changes` to an open
 * page, which refetches the plan in place (VIEW-7), keeping its selection, filters and layout.
 */
function servePlan(): Plugin {
  const storePaths = resolveStorePaths();
  let search: ReturnType<typeof buildSearch> | null = null;
  let dev: ViteDevServer | null = null;
  const searchable = () => (search ??= buildSearch(dev!));
  const forgetSearch = () => {
    const stale = search;
    search = null;
    void stale?.then(({ close }) => close()).catch(() => {});
  };
  // Loaded through Vite rather than imported at the top: the in-memory database bundles its migrations with
  // `import.meta.glob`, which only exists in code Vite has transformed, and this config file is not.
  const load = <T,>(server: ViteDevServer, path: string) => server.ssrLoadModule(fileURLToPath(new URL(path, import.meta.url))) as Promise<T>;
  async function buildSearch(server: ViteDevServer) {
    const { createInMemoryDb } = await load<typeof import("../src/db/memory")>(server, "../src/db/memory.ts");
    const { importStore, withSides } = await load<typeof import("../src/serialise/store")>(server, "../src/serialise/store.ts");
    const { ensureUser, LOCAL_IDENTITY } = await load<typeof import("../src/domain/users")>(server, "../src/domain/users.ts");
    const { searchFeed } = await load<typeof import("../src/mcp/searchFeed")>(server, "../src/mcp/searchFeed.ts");
    const { itemFeed } = await load<typeof import("../src/mcp/itemFeed")>(server, "../src/mcp/itemFeed.ts");
    const { codeDrift } = await load<typeof import("../src/mcp/codeDrift")>(server, "../src/mcp/codeDrift.ts");
    const { db, close } = await createInMemoryDb();
    // With each plan's side files laid over it, its source references above all (`CTX-13`), which the pane reads.
    const stores = await Promise.all(storePaths.map(async (path) => withSides(path, readPlanFile(await readFile(path, "utf8"), path).store)));
    await importStore(db, { projects: stores.flatMap((store) => store.projects ?? []) });
    const { id: ownerId } = await ensureUser(db, LOCAL_IDENTITY);
    return { db: db as Database, ownerId, close, searchFeed, itemFeed, codeDrift };
  }
  const described = storePaths.join(", ");
  return {
    name: "apm-serve-store",
    configureServer(server: ViteDevServer) {
      dev = server;
      for (const path of storePaths) server.watcher.add([path, referencesPathFor(path)]);
      // A changed plan file reaches an open page through `/api/changes` below (VIEW-7), rather than
      // a full page reload over Vite's socket: that threw away the selection, the open pane and the filters, which
      // is exactly what a live refresh has to keep.
      server.watcher.on("change", (file) => {
        if (!storePaths.includes(file) && !storePaths.map(referencesPathFor).includes(file)) return;
        forgetSearch();
        void searchable().catch(() => {}); // rebuilt from the changed files straight away, for the same reason
      });
      // Live refresh (VIEW-7), through the same change feed the MCP server's host uses. The token is the files'
      // modification times: this server never writes, so anything that moves them is a change.
      // The layout files as well: a `git stash` can move only the map, and the page must adopt that, not save over it.
      const watched = storePaths.flatMap((path) => [path, layoutPathFor(path), referencesPathFor(path)]);
      const changes = createChangeFeed(watched, async () =>
        (await Promise.all(watched.map((path) => stat(path).then((info) => `${info.mtimeMs}:${info.size}`, () => "-")))).join("|"),
      );
      server.httpServer?.on("close", () => changes.close());
      server.middlewares.use("/api/changes", (_request, response) => {
        void changes.subscribe(response).catch(() => response.end());
      });
      // The search box (VIEW-25). This server has no database, and search is a Postgres query, so it builds one
      // from the plan files the first time someone searches - the same in-memory engine the MCP server runs, and
      // the same `searchFeed`, so the dev server matches exactly as the real hosts do rather than imitating them.
      // One item for the detail pane (VIEW-29), from the same database as search: the bulk feed below no longer
      // carries bodies or comments, so this server needs the per-item route the real hosts have.
      // **Built as the server starts, and again as soon as a plan file changes**, not on the first request. It was
      // lazy while only search used it, since PGlite takes most of a second to start and most sessions never
      // search; but every item opened now asks it, so the first one paid that second, and under a loaded e2e run
      // that was long enough for a test waiting on the item's prose to give up.
      server.httpServer?.once("listening", () => void searchable().catch(() => {}));
      server.middlewares.use("/api/item", async (request, response) => {
        response.setHeader("Content-Type", "application/json");
        try {
          const { db, ownerId, itemFeed, codeDrift } = await searchable();
          const params = new URL(request.url ?? "/", "http://localhost").searchParams;
          const key = params.get("project") ?? "";
          // The plan file holding this project, so a `code` source is checked against that file's own checkout.
          const holding = async () => {
            for (const path of storePaths) {
              const store = readPlanFile(await readFile(path, "utf8"), path).store;
              if ((store.projects ?? []).some((project) => project.key === key)) return path;
            }
            return storePaths[0];
          };
          const found = await itemFeed(db, ownerId, key, params.get("ref") ?? "", async (sources) => codeDrift(await holding(), sources));
          if (found === null) response.statusCode = 404;
          response.end(JSON.stringify(found ?? { error: `no item "${params.get("ref") ?? ""}"` }));
        } catch (error) {
          response.statusCode = 500;
          response.end(JSON.stringify({ error: `item failed: ${String(error)}` }));
        }
      });
      server.middlewares.use("/api/search", async (request, response) => {
        response.setHeader("Content-Type", "application/json");
        try {
          const { db, ownerId, searchFeed } = await searchable();
          const params = new URL(request.url ?? "/", "http://localhost").searchParams;
          const found = await searchFeed(db, ownerId, params.get("project") ?? "", params.get("q") ?? "");
          if (found === null) response.statusCode = 404;
          response.end(JSON.stringify(found ?? { error: `no project "${params.get("project") ?? ""}"` }));
        } catch (error) {
          response.statusCode = 500;
          response.end(JSON.stringify({ error: `search failed: ${String(error)}` }));
        }
      });
      server.middlewares.use("/api/store", async (_request, response) => {
        response.setHeader("Content-Type", "application/json");
        try {
          // Parsed, not validated: the writer (importStore/saveStore) already enforces the schema, and a dev
          // server that refuses to serve a store the real server accepts would be a second source of truth.
          // Projected through the same `asPlan` the real server uses, though - the two routes must agree
          // about what a plan is, or the graph differs between `yarn viewer` and open_viewer (VIEW-15).
          // With each plan's layout file laid back over it (`VIEW-23.2`), so this server draws the same shared map,
          // and its references file (`CTX-13`), since a context section's sources ride in this feed.
          const loaded = await Promise.all(
            storePaths.map(async (path) => {
              let store = readPlanFile(await readFile(path, "utf8"), path).store;
              const layoutPath = layoutPathFor(path);
              if (existsSync(layoutPath)) store = mergeLayout(store, parseLayout(await readFile(layoutPath, "utf8")));
              const referencesPath = referencesPathFor(path);
              if (existsSync(referencesPath)) store = mergeReferences(store, parseReferences(await readFile(referencesPath, "utf8")));
              return { path, store };
            }),
          );
          const store = asPlan({ projects: loaded.flatMap(({ store: one }) => one.projects ?? []) });
          // Summarised from the month files rather than a database, because this server has none. The call is
          // one function for the same reason the other two hosts share `storeFeed`: the shape of this reply
          // must not be assembled by hand in three places (`METRIC-4`). Per store, because a reading lives
          // beside the plan that owns its subject; keyed by project key, so the results merge without
          // collision - two store files cannot hold the same project.
          const metrics = Object.assign(
            {},
            ...(await Promise.all(loaded.map(({ path, store: one }) => summariseFromFiles(path, (one.projects ?? []).map((project) => project.key))))),
          );
          // Each project's own plan file, relative to its repo (VIEW-48), the same as the real hosts send.
          const files = Object.fromEntries(loaded.flatMap(({ path, store: one }) => (one.projects ?? []).map((project) => [project.key, displayPath(path)])));
          const nesting = nestingOf(loaded.flatMap(({ path, store: one }) => (one.projects ?? []).map((project) => [project.key, path] as const)));
          response.end(JSON.stringify({ path: described, store, metrics, files, nesting }));
        } catch (error) {
          // Report it as data rather than crashing the request: a missing store is the ordinary first-run
          // state, and the viewer turns this message into something the user can act on.
          response.statusCode = 500;
          response.end(JSON.stringify({ error: `cannot read ${described}: ${String(error)}` }));
        }
      });
    },
  };
}

/** The package's version, which the viewer shows (`VIEWER_VERSION` in `App.tsx`). */
const version = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string })
  .version;

/**
 * The reviewer's app, which the local viewer builds in as its Reviews page (VIEW-74.2), from source: `../reviewer/src`
 * in the monorepo, and in the public repo the copy the export puts at `reviewer/` (`scripts/public/mirrors.json`), so
 * core builds on its own there too. Imported as `@reviewer-ui/...` (`tsconfig.json`'s `paths` find it the same way).
 */
const reviewerUi = [join(repoRoot, "reviewer"), join(repoRoot, "..", "reviewer", "src")].find((folder) => existsSync(join(folder, "embed.tsx")));
if (reviewerUi === undefined) throw new Error("The reviewer's app was not found, at reviewer/ or ../reviewer/src.");
const { SCOPE, ROOT_CLASSES } = (await import(pathToFileURL(join(reviewerUi, "scope.ts")).href)) as typeof import("@reviewer-ui/scope");

export default defineConfig({
  root: viewerRoot,
  plugins: [react(), servePlan()],
  resolve: { alias: { "@reviewer-ui": reviewerUi } },
  // The reviewer's stylesheet under the element its page is drawn in, so it and the viewer's don't restyle each other.
  css: { postcss: { plugins: [scopeStyles({ scope: SCOPE, rootClasses: ROOT_CLASSES, applies: (file) => file.startsWith(reviewerUi) })] } },
  define: { __ATTRAVERSO_VERSION__: JSON.stringify(version) },
  server: {
    // 5176, not the 5175 this config was copied in with: the project it came from still runs its own viewer
    // there. strictPort makes a future collision fail loudly rather than letting Vite drift to another port,
    // which is how the e2e suite ended up testing a different application entirely.
    port: 5176,
    strictPort: true,
    fs: { allow: [repoRoot, reviewerUi] },
    // Off under the e2e suite, as the site's is (`site/vite.config.ts` says why). Live refresh is its own event
    // stream (`CHANGES_ENDPOINT`), so nothing here rides on Vite's socket.
    ws: process.env.E2E_NO_WS ? false : undefined,
  },
});

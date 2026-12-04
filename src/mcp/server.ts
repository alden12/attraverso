/**
 * The stdio MCP server (MCP-1): what Claude Desktop launches and talks to. It boots one in-memory database
 * for the process, registers the tools, and connects a stdio transport.
 *
 * The cardinal rule of a stdio server: **nothing may be written to stdout except protocol frames**, or the
 * JSON-RPC stream corrupts and the server "works then mysteriously breaks". So all logging goes to stderr,
 * and the SDK owns stdout. (PGlite's boot is stdout-clean, verified in the DATA-14 spike.)
 */
import "../env"; // load a dev .env (e.g. APM_STORE_PATH) before anything reads it; quiet, writes to neither stream
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import pkg from "../../package.json" with { type: "json" };
import { ensureUser, LOCAL_IDENTITY } from "../domain/users";
import { databaseBacked, fileBacked } from "./runtime";
import { INSTRUCTIONS, registerTools } from "./tools";
import { createViewerHost } from "./viewer";
import { runViewer } from "./viewerCommand";
import { runCompacted } from "./compacted";
import { runInstallHooks } from "./installHooks";

async function main(): Promise<void> {
  const url = process.env.APM_DATABASE_URL;
  const { db, access, sources, describe } = url === undefined || url === "" ? await fileBacked() : await databaseBacked(url);

  // Version from package.json rather than a literal: the bundle manifest already reads it from there
  // (buildBundle.ts), and two copies of a version number drift the moment one of them is bumped.
  const server = new McpServer({ name: pkg.name, version: pkg.version }, { instructions: INSTRUCTIONS });

  // stdio has no credential to present and never will: it is launched by Claude Desktop as one person, on one
  // machine, over a pipe. So it acts as the single local account (`OPS-4`) rather than acquiring a "no caller"
  // path of its own - which would be an unscoped code path, and therefore the untested one.
  //
  // With `APM_DATABASE_URL` set this same local account is used against a real Postgres, which is deliberate:
  // an unauthenticated process gets its *own* account there, not everyone's projects. Pointed at the deployed
  // database it will look empty, and that is the correct answer rather than a bug.
  const caller = { ownerId: (await ensureUser(db, LOCAL_IDENTITY)).id };

  // Constructed here but not bound: the viewer only takes a port when `open_viewer` is first called (VIEW-12).
  registerTools(server, db, access, createViewerHost(db, sources, access, caller), caller);
  await server.connect(new StdioServerTransport());
  process.stderr.write(`${pkg.name} MCP server ready on stdio (${describe})\n`);
}

// `attraverso viewer` (VIEW-47) serves the graph from a terminal instead; with no subcommand this is the stdio
// server Claude launches, as it always was. Only the first argument is a subcommand: `--store` and the rest are
// read by whichever mode runs. `compacted` and `install-hooks` are the after-compaction hook and its installer
// (CTX-18.3).
const subcommand = process.argv[2];
const viewer = subcommand === "viewer";
const run =
  subcommand === "compacted"
    ? async () => runCompacted(await readStdin())
    : subcommand === "install-hooks"
      ? async () => runInstallHooks(process.argv.slice(3))
      : viewer
        ? () => runViewer(process.argv.slice(3))
        : main;

/** All of stdin, for the hook, which Claude Code hands the session as JSON; empty at a terminal. */
async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return "";
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

run().catch((error) => {
  // A person at a terminal gets the reason, not a stack: in viewer mode the likely failure is no plan here, which
  // is theirs to fix. The server keeps the stack, since its stderr is a log someone reads when it broke.
  const detail = error instanceof Error ? (viewer ? error.message : (error.stack ?? error.message)) : String(error);
  process.stderr.write(`${viewer ? "attraverso viewer" : "fatal"}: ${detail}\n`);
  process.exit(1);
});

/** The after-compaction hook (`CTX-18.3`): the checklist and its installer. */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { viteNodeBin } from "../../scripts/viteNode";
import { CHECKLIST } from "./compacted";
import { HOOK_COMMAND, installHook, runInstallHooks } from "./installHooks";

const dirs: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "attraverso-compacted-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("the checklist", () => {
  it("sets the LOG area up only where there isn't one, leaving an existing one's settings alone", () => {
    expect(CHECKLIST).toContain('has no LOG area yet, set it up first with set_area: key "LOG", name "Log", max_body 500 and show_recent 3');
    expect(CHECKLIST).toContain("an existing LOG area's settings are the owner's, so leave them");
  });

  it("says to file before anything else, and into this checkout's plan", () => {
    expect(CHECKLIST).toContain("Do this first, before carrying on with anything else");
    expect(CHECKLIST).toContain("File into this checkout's plan");
    expect(CHECKLIST).toContain("commit and push the plan files you changed");
    expect(CHECKLIST.indexOf("Do this first")).toBeLessThan(CHECKLIST.indexOf("1. Update what exists"));
  });

  it("asks for one LOG item for the compaction under its week's, with its refs in a comment", () => {
    expect(CHECKLIST).toContain('"Week of 2026-12-28"');
    expect(CHECKLIST).toContain("create_item with that item as its parent");
    expect(CHECKLIST).toContain('a title starting "Compaction: "');
    expect(CHECKLIST).toContain("in the past tense");
    expect(CHECKLIST).toContain("add_comment on it listing the refs");
  });

  // The hook depends on the dispatch: were `compacted` to fall through to the stdio server, every compaction would
  // wait on stdin until the hook timed out, and the checklist would stop arriving with nothing to say so. Spawned with
  // stdin closed, as the hook runs it.
  it("is what `server.ts compacted` prints, and all it does", () => {
    const core = resolve(__dirname, "../..");
    const result = spawnSync(process.execPath, [viteNodeBin(), "src/mcp/server.ts", "compacted"], { cwd: core, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30_000 });
    if (result.error) throw result.error;
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(CHECKLIST);
  }, 40_000);
});

describe("installHook", () => {
  const settingsIn = (dir: string) => join(dir, ".claude", "settings.json");
  const read = (path: string) => JSON.parse(readFileSync(path, "utf8")) as { hooks: { SessionStart: { matcher: string; hooks: { command: string }[] }[] } } & Record<string, unknown>;

  it("adds the hook beside the settings and hooks already there, and is a no-op the second time", () => {
    const path = settingsIn(scratch());
    expect(installHook(path, HOOK_COMMAND, false)).toBe("written");
    const backup = { matcher: "compact", hooks: [{ type: "command", command: "backup.sh" }] };
    writeFileSync(path, JSON.stringify({ model: "opus", hooks: { SessionStart: [backup], Stop: [] } }));
    expect(installHook(path, HOOK_COMMAND, false)).toBe("written");
    const written = read(path);
    expect(written.model).toBe("opus");
    expect(written.hooks).toHaveProperty("Stop");
    expect(written.hooks.SessionStart).toEqual([backup, { matcher: "compact", hooks: [{ type: "command", command: HOOK_COMMAND }] }]);
    expect(installHook(path, HOOK_COMMAND, false)).toBe("unchanged");
  });

  it("refuses to replace a different attraverso hook without force, and replaces it with", () => {
    const path = settingsIn(scratch());
    const mine = '"$CLAUDE_PROJECT_DIR"/node_modules/.bin/vite-node "$CLAUDE_PROJECT_DIR"/packages/core/src/mcp/server.ts compacted';
    installHook(path, mine, false);
    expect(installHook(path, HOOK_COMMAND, false)).toBe("refused");
    expect(read(path).hooks.SessionStart[0]!.hooks[0]!.command).toBe(mine);
    expect(installHook(path, HOOK_COMMAND, true)).toBe("written");
    expect(read(path).hooks.SessionStart).toEqual([{ matcher: "compact", hooks: [{ type: "command", command: HOOK_COMMAND }] }]);
  });

  it("takes the hook from before 1.0, run by npx, for its own: refused without force, replaced with", () => {
    const path = settingsIn(scratch());
    installHook(path, "npx -y attraverso compacted", false);
    expect(installHook(path, HOOK_COMMAND, false)).toBe("refused");
    expect(installHook(path, HOOK_COMMAND, true)).toBe("written");
    expect(read(path).hooks.SessionStart).toEqual([{ matcher: "compact", hooks: [{ type: "command", command: HOOK_COMMAND }] }]);
  });

  it("leaves a hook that only looks like ours, and adds its own beside it", () => {
    const path = settingsIn(scratch());
    const stranger = { matcher: "compact", hooks: [{ type: "command", command: "node server.ts compacted" }] };
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ hooks: { SessionStart: [stranger] } }));
    expect(installHook(path, HOOK_COMMAND, true)).toBe("written");
    expect(read(path).hooks.SessionStart).toEqual([stranger, { matcher: "compact", hooks: [{ type: "command", command: HOOK_COMMAND }] }]);
  });
});

describe("runInstallHooks", () => {
  it("writes at the root of the git repo it is run in, not the directory it is run from", () => {
    const root = scratch();
    mkdirSync(join(root, ".git"));
    const nested = join(root, "packages", "app");
    mkdirSync(nested, { recursive: true });
    const out = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      runInstallHooks([], nested);
    } finally {
      out.mockRestore();
    }
    expect(existsSync(join(root, ".claude", "settings.json"))).toBe(true);
    expect(existsSync(join(nested, ".claude"))).toBe(false);
  });

  it("writes in the directory itself outside a repo, and exits 1 when refused", () => {
    const dir = scratch();
    const path = join(dir, ".claude", "settings.json");
    installHook(path, "vite-node packages/core/src/mcp/server.ts compacted", false);
    const err = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      runInstallHooks([], dir);
      expect(process.exitCode).toBe(1);
    } finally {
      err.mockRestore();
      process.exitCode = undefined;
    }
    expect(JSON.parse(readFileSync(path, "utf8")).hooks.SessionStart[0].hooks[0].command).toBe("vite-node packages/core/src/mcp/server.ts compacted");
  });
});

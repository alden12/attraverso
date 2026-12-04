/** The after-compaction hook (`CTX-18.3`): the checklist and its installer. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CHECKLIST } from "./compacted";
import { HOOK_COMMAND, installHook } from "./installHooks";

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
  it("asks for one LOG item for the compaction, with its refs in a comment", () => {
    expect(CHECKLIST).toContain('create_item in area "LOG"');
    expect(CHECKLIST).toContain("add_comment on it listing the refs");
  });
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
});

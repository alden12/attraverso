/** The after-compaction hook (`CTX-18.3`): the checklist, the LOG items it finds in a transcript, and its installer. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checklist, logItemsIn } from "./compacted";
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

const use = (id: string, name: string, input: object) => JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } });
const result = (id: string, text: string) => JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: [{ type: "text", text }] }] } });

describe("logItemsIn", () => {
  it("finds the LOG items a session created, by the ref its reply allocated, whatever the server is called", async () => {
    const path = join(scratch(), "session.jsonl");
    writeFileSync(
      path,
      [
        use("a", "mcp__attraverso__create_item", { project: "apm", area: "LOG", title: "Mentions as edges", status: "done" }),
        result("a", "created LOG-3 [done] Mentions as edges"),
        // Not LOG, so not listed.
        use("b", "mcp__attraverso__create_item", { project: "apm", area: "CTX", title: "a ticket" }),
        result("b", "created CTX-30 [to-do] a ticket"),
        // Refused, so nothing was made.
        use("c", "mcp__attraverso__create_item", { project: "apm", area: "LOG", title: "too long" }),
        result("c", "that body is 900 characters, over the LOG area's 400"),
        "not json at all, create_item",
        use("d", "mcp__plan__create_item", { project: "pr-reviewer", ref: "LOG-1", title: "Reviews of #199" }),
        result("d", "created LOG-1 [done] Reviews of #199"),
      ].join("\n"),
    );
    expect(await logItemsIn(path)).toEqual([
      { project: "apm", ref: "LOG-3", title: "Mentions as edges" },
      { project: "pr-reviewer", ref: "LOG-1", title: "Reviews of #199" },
    ]);
  });

  it("is empty for a transcript that isn't there", async () => {
    expect(await logItemsIn(join(scratch(), "missing.jsonl"))).toEqual([]);
  });
});

describe("checklist", () => {
  it("lists the LOG items to edit rather than add to, or says there are none", () => {
    expect(checklist([])).toContain("hasn't written any LOG items yet");
    expect(checklist([{ project: "apm", ref: "LOG-3", title: "Mentions as edges" }])).toContain("  - apm:LOG-3 Mentions as edges");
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

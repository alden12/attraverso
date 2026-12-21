/**
 * `attraverso install-hooks`: add the after-compaction hook (`attraverso compacted`) to a project's Claude Code
 * settings, so a session there files what it learned each time it compacts (`CTX-18.3`).
 *
 * The project's `.claude/settings.json`, not the user's: the checklist tells a session to use the attraverso tools,
 * which only a project with a plan has. **Merged, never overwritten**: the file holds the project's other settings and
 * hooks. An attraverso hook already there that differs (another command, someone's edit) is refused without `--force`,
 * as the reviewer's `install-skill` refuses, since telling an older install from a deliberate change would be a guess.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { repoRootAbove } from "../serialise/store";

/**
 * What a project's hook runs: its own installed copy, by `node`, never `npx`. Where the package isn't installed and
 * nothing can answer a prompt, which is how a hook runs, `npx` downloads the latest release rather than failing, so a
 * pinned project would float (`DIST-18`). From `$CLAUDE_PROJECT_DIR`, the repo root Claude Code gives every hook, so it
 * resolves wherever in the repo the session was started.
 */
export const HOOK_COMMAND = 'node "$CLAUDE_PROJECT_DIR/node_modules/attraverso/server.js" compacted';

type Hook = { type?: string; command?: string };
type Matcher = { matcher?: string; hooks?: Hook[] };
type Settings = { hooks?: Record<string, Matcher[] | undefined> } & Record<string, unknown>;

/**
 * Whether a hook is this one, in any install: `attraverso compacted` covers `npx` (the hook before 1.0) and a local
 * bin, the installed server's path covers the hook now, and the source path covers this repo running it from source.
 * Exact phrases rather than loose words, so a stranger's hook that happens to say `compacted` is never taken for ours
 * and removed by `--force`.
 */
const OUR_COMMANDS = ["attraverso compacted", "attraverso/server.js\" compacted", "packages/core/src/mcp/server.ts compacted"];
const isOurs = (hook: Hook): boolean => typeof hook.command === "string" && OUR_COMMANDS.some((ours) => hook.command!.includes(ours));

/**
 * Adds the hook to the settings file at `path`, or says why not. `unchanged` when the same hook is there already;
 * `refused` when a different attraverso hook is there and `force` is off; `written` otherwise, with the file's other
 * settings and hooks kept as they were.
 */
export function installHook(path: string, command: string, force: boolean): "written" | "unchanged" | "refused" {
  const settings: Settings = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Settings) : {};
  const starts = settings.hooks?.SessionStart ?? [];
  const ours = starts.flatMap((matcher) => (matcher.hooks ?? []).filter(isOurs).map((hook) => ({ matcher, hook })));
  if (ours.length === 1 && ours[0]!.matcher.matcher === "compact" && ours[0]!.hook.command === command) return "unchanged";
  if (ours.length > 0 && !force) return "refused";

  // Ours removed wherever it was, then added once under `compact`; a matcher left with no hooks goes too.
  const kept = starts
    .map((matcher) => ({ ...matcher, hooks: (matcher.hooks ?? []).filter((hook) => !isOurs(hook)) }))
    .filter((matcher) => matcher.hooks.length > 0);
  const next: Settings = { ...settings, hooks: { ...settings.hooks, SessionStart: [...kept, { matcher: "compact", hooks: [{ type: "command", command }] }] } };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`);
  return "written";
}

/**
 * The command line: `attraverso install-hooks [--force]`. Written at the root of the git repo `cwd` is in, since that
 * is where Claude Code reads a project's settings: run from `packages/app`, a file there would report success and
 * never fire. The same notion of "the project" the server's plan discovery stops at; outside a repo, `cwd` itself.
 */
export function runInstallHooks(args: string[], cwd: string = process.cwd()): void {
  const path = join(repoRootAbove(cwd) ?? cwd, ".claude", "settings.json");
  const outcome = installHook(path, HOOK_COMMAND, args.includes("--force"));
  if (outcome === "refused") {
    process.stderr.write(`${path} already has a different attraverso compaction hook: rerun with --force to replace it\n`);
    process.exitCode = 1;
    return;
  }
  process.stdout.write(
    outcome === "unchanged"
      ? `${path} already has the compaction hook\n`
      : `compaction hook added to ${path}: after each compaction, a session here gets a checklist for filing what it learned\n`,
  );
}

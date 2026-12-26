/**
 * Whether this attraverso may open a plan, by the version its repo pins (`IMP-28`).
 *
 * **Why it is needed.** The plan file's format number guards one way only: an older attraverso refuses a plan stamped
 * newer (`formatProblem`, `plan.ts`). The other way went unchecked: a newer server (a root plan's loading a nested
 * repo, the VS Code extension's bundled copy, a stray `npx attraverso`) loads a plan whose repo pins an older version
 * and stamps every save with its own format, so once the format moves, that repo's own pinned copy and its CI refuse
 * its plan. And a server older than the pin writes the plan without the fields it doesn't know (`IMP-22`). So a plan
 * is opened only by a version inside the range its repo pins.
 *
 * **Which pin.** The nearest `package.json` listing `attraverso` (dependencies, devDependencies or peerDependencies),
 * from the plan's folder up to its repo's root, so a nested repo, or a package in a monorepo, pins its own. Outside any
 * repo only the plan's own folder is read: a personal plan in the home folder must not pick up whatever pin sits above.
 * The package that *is* attraverso (core's own folder, run from source) pins nothing.
 *
 * **Why a range check is enough: the plan format changes only in a major release** (CLAUDE.md, versions), so a repo
 * pinning `^1.1.1` never meets a server that writes a format it can't read. A spec that isn't a semver range
 * (`file:`, `workspace:`, a git URL, `latest`) can't be judged, so it opens, with a warning to say it wasn't checked.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { satisfies, validRange } from "semver";
import { z } from "zod";
import pkg from "../../package.json" with { type: "json" };

/** The version running now: what every pin is checked against. */
export const RUNNING_VERSION: string = pkg.version;

const PACKAGE = z.object({
  name: z.string().optional(),
  dependencies: z.record(z.string(), z.string()).optional(),
  devDependencies: z.record(z.string(), z.string()).optional(),
  peerDependencies: z.record(z.string(), z.string()).optional(),
});

/** The `package.json` that pins attraverso for a plan, and the spec it gives; or `self` inside attraverso's own package. */
export type Pin = { kind: "range"; file: string; spec: string } | { kind: "self"; file: string };

/** Read `dir/package.json` for a pin, or undefined when it has none (or none parses: a broken file pins nothing). */
function pinIn(dir: string): Pin | undefined {
  const file = join(dir, "package.json");
  if (!existsSync(file)) return undefined;
  let read: z.infer<typeof PACKAGE>;
  try {
    const parsed = PACKAGE.safeParse(JSON.parse(readFileSync(file, "utf8")));
    if (!parsed.success) return undefined;
    read = parsed.data;
  } catch {
    return undefined;
  }
  if (read.name === pkg.name) return { kind: "self", file };
  const spec = read.dependencies?.[pkg.name] ?? read.devDependencies?.[pkg.name] ?? read.peerDependencies?.[pkg.name];
  return spec === undefined ? undefined : { kind: "range", file, spec };
}

/** The pin that governs the plan at `planPath` (whether or not the file exists yet), or undefined for none. */
export function pinFor(planPath: string): Pin | undefined {
  const from = dirname(planPath);
  // The last folder read: the repo's root, or outside a repo the plan's own folder.
  const ceiling = repoRoot(from) ?? from;
  for (let dir = from; ; dir = dirname(dir)) {
    const pin = pinIn(dir);
    if (pin !== undefined) return pin;
    if (dir === ceiling || dirname(dir) === dir) return undefined;
  }
}

/** The nearest folder at or above `dir` holding a `.git`, or undefined outside any repo. */
function repoRoot(dir: string): string | undefined {
  for (let at = dir; ; at = dirname(at)) {
    if (existsSync(join(at, ".git"))) return at;
    if (dirname(at) === at) return undefined;
  }
}

/** What the pin check says about one plan: nothing, a refusal, or a warning that its pin couldn't be judged. */
export type PinVerdict = { kind: "refused"; reason: string } | { kind: "warning"; reason: string } | null;

/**
 * Whether `version` may open the plan at `planPath`. `describe` names a file as a person reads it (the startup
 * line's relative path), so a refusal says which `package.json` pins it.
 */
export function checkPin(planPath: string, { version = RUNNING_VERSION, describe = (path: string) => path } = {}): PinVerdict {
  const pin = pinFor(planPath);
  if (pin === undefined || pin.kind === "self") return null;
  if (validRange(pin.spec) === null) return { kind: "warning", reason: `${describe(pin.file)} pins attraverso as "${pin.spec}", which isn't a version range, so this attraverso (${version}) didn't check it` };
  if (satisfies(version, pin.spec, { includePrerelease: true })) return null;
  return {
    kind: "refused",
    reason: `its repo pins attraverso ${pin.spec} (${describe(pin.file)}) and this is ${version}, so it is left for the version it pins: run that one, or move the pin`,
  };
}

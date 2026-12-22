/**
 * Whether a newer attraverso is out, for the viewer's toast (`VIEW-82`). The version is pinned since `DIST-18`, so
 * nothing else tells a user one exists. The local viewer host answers `/api/update` from here; the browser has no
 * network of its own to ask npm, and a hosted plan has no install to upgrade, so the hosted server has no such route.
 *
 * **Asked at most once a day**, kept in memory and, where the plan has a `node_modules`, in its `.cache` too, so a
 * restarted server doesn't ask again. A failed ask (offline, a proxy) is kept for an hour, so the viewer stays quiet
 * rather than asking on every page load.
 *
 * **Two ways off** (Alden, 2026-12-22): `ATTRAVERSO_NO_UPDATE_CHECK` for a machine (and off whenever `CI` is set),
 * and `settings.updateCheck: false` in the plan file for a project that pins its version on purpose, committed so the
 * whole team gets it.
 *
 * **On the installed version's channel**: a prerelease (`1.0.0-alpha.4`) is offered its own tag (`alpha`) and
 * `latest`, so a stable release supersedes the alphas; a stable install only `latest`. No `semver` dependency for
 * one comparison: `compareVersions` is semver's precedence, tested.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, parse as parsePath } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import pkg from "../../package.json" with { type: "json" };
import { settingsSchema } from "../serialise/plan";

/** What the toast shows: the newest release on the installed version's channel, and how many came out since. */
export interface UpdateNotice {
  installed: string;
  latest: string;
  /** The dist-tag that names `latest`, for the command (`attraverso@alpha`). */
  tag: string;
  /** Releases on the channel after the installed one, up to and including `latest`. */
  behind: number;
  /** The upgrade command for the package manager the plan's folder uses. */
  command: string;
}

/** What the registry says, the part of it used here. */
export interface Registry {
  distTags: Record<string, string>;
  versions: string[];
}

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

interface Version {
  core: [number, number, number];
  pre: (string | number)[];
}

export function parseVersion(text: string): Version | null {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(text);
  if (match === null) return null;
  const pre = match[4] === undefined ? [] : match[4].split(".").map((part) => (/^\d+$/.test(part) ? Number(part) : part));
  return { core: [Number(match[1]), Number(match[2]), Number(match[3])], pre };
}

/** Semver precedence: by major, minor, patch, then a release above its prereleases, and prereleases field by field. */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (x === null || y === null) return 0;
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i]! - y.core[i]!;
  if (x.pre.length === 0 || y.pre.length === 0) return y.pre.length - x.pre.length;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    if (typeof p === "number" && typeof q === "number") return p - q;
    // A numeric field sorts below a named one.
    if (typeof p === "number") return -1;
    if (typeof q === "number") return 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

/** A prerelease's channel (`alpha` of `1.0.0-alpha.4`), or null for a release. */
const channelOf = (version: string): string | null => {
  const parsed = parseVersion(version);
  return parsed === null || parsed.pre.length === 0 ? null : String(parsed.pre[0]);
};

/** The newest release offered to `installed`, from what the registry says, or null when it is current. */
export function newerRelease(installed: string, registry: Registry): Omit<UpdateNotice, "command" | "installed"> | null {
  if (parseVersion(installed) === null) return null;
  const channel = channelOf(installed);
  const offered = Object.entries(registry.distTags).filter(([tag]) => tag === "latest" || (channel !== null && tag === channel));
  let best: { tag: string; version: string } | null = null;
  for (const [tag, version] of offered) {
    if (parseVersion(version) === null || compareVersions(version, installed) <= 0) continue;
    // `latest` wins a tie, as the tag a user would rather follow.
    const order = best === null ? 1 : compareVersions(version, best.version);
    if (order > 0 || (order === 0 && tag === "latest")) best = { tag, version };
  }
  if (best === null) return null;
  const newest = best;
  const onChannel = (version: string) => {
    const c = channelOf(version);
    return c === null || c === channel;
  };
  const behind = registry.versions.filter(
    (version) => onChannel(version) && compareVersions(version, installed) > 0 && compareVersions(version, newest.version) <= 0,
  ).length;
  return { latest: newest.version, tag: newest.tag, behind: Math.max(behind, 1) };
}

/** The upgrade command for the package manager whose lockfile is nearest above `dir`, npm when there is none. */
export function upgradeCommand(dir: string | null, tag: string, exists: (path: string) => boolean = existsSync): string {
  const spec = `${pkg.name}@${tag}`;
  for (let at = dir; at !== null; at = parsePath(at).root === at ? null : dirname(at)) {
    if (exists(join(at, "yarn.lock"))) return `yarn add --dev ${spec}`;
    if (exists(join(at, "pnpm-lock.yaml"))) return `pnpm add -D ${spec}`;
    if (exists(join(at, "bun.lock")) || exists(join(at, "bun.lockb"))) return `bun add -d ${spec}`;
    if (exists(join(at, "package-lock.json"))) break;
  }
  return `npm install --save-dev ${spec}`;
}

/** A flag that is set: present, and not `0` or `false`. */
const isSet = (value: string | undefined) => value !== undefined && value !== "" && value !== "0" && value.toLowerCase() !== "false";

/** Whether the check is off for this machine or this plan. */
export function updateCheckOff(env: Record<string, string | undefined>, planPath: string | null): boolean {
  if (isSet(env.ATTRAVERSO_NO_UPDATE_CHECK) || isSet(env.CI)) return true;
  if (planPath === null) return false;
  try {
    const raw = (parse(readFileSync(planPath, "utf8")) as { settings?: unknown } | null)?.settings;
    const settings = raw === undefined ? undefined : settingsSchema.safeParse(raw);
    return settings?.success === true && settings.data.updateCheck === false;
  } catch {
    return false;
  }
}

const registrySchema = z.object({ "dist-tags": z.record(z.string(), z.string()), versions: z.record(z.string(), z.unknown()) });
const cacheSchema = z.object({ at: z.number(), registry: z.object({ distTags: z.record(z.string(), z.string()), versions: z.array(z.string()) }).nullable() });

/** Ask npm, by its abbreviated metadata (dist-tags and version names, not every README). Null on any failure. */
async function askRegistry(fetchImpl: typeof fetch): Promise<Registry | null> {
  try {
    const response = await fetchImpl(`https://registry.npmjs.org/${pkg.name}`, {
      headers: { accept: "application/vnd.npm.install-v1+json" },
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return null;
    const parsed = registrySchema.safeParse(await response.json());
    return parsed.success ? { distTags: parsed.data["dist-tags"], versions: Object.keys(parsed.data.versions) } : null;
  } catch {
    return null;
  }
}

export interface UpdateCheckOptions {
  /** The plan file served, whose settings and folder are read; null when there is none. */
  planPath: string | null;
  installed?: string;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** Where the answer is kept between runs; by default the plan's `node_modules/.cache`, when it has one. */
  cacheFile?: string | null;
}

/** `/api/update`'s answer, asking npm at most once a day. */
export function createUpdateCheck({
  planPath,
  installed = pkg.version,
  env = process.env,
  fetchImpl = fetch,
  now = Date.now,
  cacheFile,
}: UpdateCheckOptions): () => Promise<UpdateNotice | null> {
  const dir = planPath === null ? null : dirname(planPath);
  const file =
    cacheFile !== undefined ? cacheFile : dir !== null && existsSync(join(dir, "node_modules")) ? join(dir, "node_modules", ".cache", "attraverso", "update-check.json") : null;
  let kept: z.infer<typeof cacheSchema> | null = null;
  if (file !== null) {
    try {
      const parsed = cacheSchema.safeParse(JSON.parse(readFileSync(file, "utf8")));
      if (parsed.success) kept = parsed.data;
    } catch {
      // No cache yet, or one this version can't read: ask afresh.
    }
  }
  const fresh = (entry: z.infer<typeof cacheSchema>) => now() - entry.at < (entry.registry === null ? HOUR : DAY);
  let asking: Promise<Registry | null> | null = null;

  return async () => {
    if (updateCheckOff(env, planPath)) return null;
    if (kept === null || !fresh(kept)) {
      // One ask at a time: two tabs loading together share it.
      asking ??= askRegistry(fetchImpl).then((registry) => {
        kept = { at: now(), registry };
        asking = null;
        if (file !== null) {
          try {
            mkdirSync(dirname(file), { recursive: true });
            writeFileSync(file, JSON.stringify(kept));
          } catch {
            // A read-only folder: kept in memory only.
          }
        }
        return registry;
      });
      await asking;
    }
    const registry = kept?.registry ?? null;
    if (registry === null) return null;
    const newer = newerRelease(installed, registry);
    return newer === null ? null : { installed, ...newer, command: upgradeCommand(dir, newer.tag) };
  };
}

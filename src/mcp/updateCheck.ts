/**
 * Whether a newer attraverso is out, for the viewer's toast (`VIEW-82`). The version is pinned since `DIST-18`, so
 * nothing else tells a user one exists. The local viewer host answers `/api/update` from here: npm's registry sends no
 * CORS header, so the browser can't ask it, and a hosted plan has no install to upgrade, so the hosted server has no
 * such route.
 *
 * **Kept small on purpose** (Alden, 2026-12-22): the installed version against npm's `latest` tag, and nothing else.
 * Commit 3ab1170 had more, to come back to if it is wanted: how many releases behind, a prerelease offered its own
 * channel's tag, an answer kept on disk across restarts, and a copy button with the command for the plan's package
 * manager.
 *
 * **Asked at most once a day**, kept in this process's memory, so every tab and reload shares one answer and a
 * restart asks again. A failed ask (offline, a proxy) is kept for an hour, so the viewer stays quiet rather than
 * asking on every page load.
 *
 * **Two ways off** (Alden, 2026-12-22): `ATTRAVERSO_NO_UPDATE_CHECK` for a machine (and off whenever `CI` is set),
 * and `settings.updateCheck: false` in the plan file for a project that pins its version on purpose, committed so the
 * whole team gets it.
 */
import { z } from "zod";
import pkg from "../../package.json" with { type: "json" };
import type { Settings } from "../serialise/plan";

/** What the toast shows. */
export interface UpdateNotice {
  installed: string;
  latest: string;
}

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
/**
 * How long a page's `/api/update` waits on npm before saying nothing. The toast is a nicety, so a slow registry costs
 * it rather than the page; five seconds is long enough for a slow network and short enough that the failure (kept
 * for `HOUR`) lands while the page is still open.
 */
const REGISTRY_TIMEOUT_MS = 5_000;

/** `1.2.3` or `1.2.3-alpha.4`, as its three numbers and whether it is a prerelease; null for anything else. */
function parseVersion(text: string): { core: number[]; pre: boolean } | null {
  const match = /^(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.exec(text);
  return match === null ? null : { core: [Number(match[1]), Number(match[2]), Number(match[3])], pre: match[4] !== undefined };
}

/**
 * Whether `a` is a newer version than `b`. Semver's order, cut to what comparing against `latest` needs: by major,
 * minor and patch, then a release above its own prereleases. Two prereleases of one version count as level, so an
 * alpha install is told about the release and not about the next alpha. Either unreadable is never newer.
 */
export function isNewer(a: string, b: string): boolean {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (x === null || y === null) return false;
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i]! > y.core[i]!;
  return !x.pre && y.pre;
}

/** A flag that is set: present, and not `0` or `false`. */
const isSet = (value: string | undefined) => value !== undefined && value !== "" && value !== "0" && value.toLowerCase() !== "false";

/**
 * Whether the check is off for this machine or this plan. `settings` is the plan's as the store last read it, never a
 * read of the file: the store already parsed it, and `/api/update` runs on every page load.
 */
export function updateCheckOff(env: Record<string, string | undefined>, settings: Settings | undefined): boolean {
  return isSet(env.ATTRAVERSO_NO_UPDATE_CHECK) || isSet(env.CI) || settings?.updateCheck === false;
}

const distTagsSchema = z.object({ latest: z.string() });

/** npm's `latest` for this package, from its dist-tags alone (a few bytes, not the package's metadata). Null on any failure. */
async function askLatest(fetchImpl: typeof fetch): Promise<string | null> {
  try {
    const response = await fetchImpl(`https://registry.npmjs.org/-/package/${pkg.name}/dist-tags`, { signal: AbortSignal.timeout(REGISTRY_TIMEOUT_MS) });
    if (!response.ok) return null;
    const parsed = distTagsSchema.safeParse(await response.json());
    return parsed.success ? parsed.data.latest : null;
  } catch {
    return null;
  }
}

export interface UpdateCheckOptions {
  /**
   * The primary plan's `settings`, as the store holds them now, asked on every request so a reload (`IMP-10`) is
   * followed. The primary plan's only: the install that would be upgraded is the one beside it, so a nested plan's
   * `updateCheck: false` doesn't silence the root's.
   */
  settings?: () => Settings | undefined;
  installed?: string;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

/** `/api/update`'s answer, asking npm at most once a day. */
export function createUpdateCheck({
  settings = () => undefined,
  installed = pkg.version,
  env = process.env,
  fetchImpl = fetch,
  now = Date.now,
}: UpdateCheckOptions = {}): () => Promise<UpdateNotice | null> {
  let kept: { at: number; latest: string | null } | null = null;
  let asking: Promise<unknown> | null = null;

  return async () => {
    if (updateCheckOff(env, settings())) return null;
    if (kept === null || now() - kept.at >= (kept.latest === null ? HOUR : DAY)) {
      // One ask at a time: two tabs loading together share it.
      asking ??= askLatest(fetchImpl).then((latest) => {
        kept = { at: now(), latest };
        asking = null;
      });
      await asking;
    }
    const latest = kept?.latest ?? null;
    return latest !== null && isNewer(latest, installed) ? { installed, latest } : null;
  };
}

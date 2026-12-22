import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compareVersions, createUpdateCheck, newerRelease, updateCheckOff, upgradeCommand, type Registry } from "./updateCheck";

describe("comparing versions (VIEW-82)", () => {
  it("orders by semver's precedence", () => {
    const sorted = ["1.0.0", "1.0.0-alpha.10", "0.9.0", "1.0.0-alpha.2", "1.0.0-beta.1", "1.0.0-alpha", "1.1.0", "0.10.0"].sort(compareVersions);
    expect(sorted).toEqual(["0.9.0", "0.10.0", "1.0.0-alpha", "1.0.0-alpha.2", "1.0.0-alpha.10", "1.0.0-beta.1", "1.0.0", "1.1.0"]);
  });
});

describe("the newer release offered (VIEW-82)", () => {
  const registry = (distTags: Record<string, string>, versions: string[]): Registry => ({ distTags, versions });

  it("offers a prerelease its own channel's newer release, counting how far behind it is", () => {
    const r = registry({ latest: "0.9.0", alpha: "1.0.0-alpha.6" }, ["0.9.0", "1.0.0-alpha.3", "1.0.0-alpha.4", "1.0.0-alpha.5", "1.0.0-alpha.6"]);
    expect(newerRelease("1.0.0-alpha.4", r)).toEqual({ latest: "1.0.0-alpha.6", tag: "alpha", behind: 2 });
  });

  it("offers a prerelease the stable release that supersedes it", () => {
    const r = registry({ latest: "1.0.0", alpha: "1.0.0-alpha.6" }, ["1.0.0-alpha.4", "1.0.0-alpha.5", "1.0.0-alpha.6", "1.0.0"]);
    expect(newerRelease("1.0.0-alpha.4", r)).toEqual({ latest: "1.0.0", tag: "latest", behind: 3 });
  });

  it("offers a release only latest, and counts no other channel's prereleases", () => {
    const r = registry({ latest: "1.2.0", beta: "2.0.0-beta.1" }, ["1.0.0", "1.1.0", "1.2.0", "2.0.0-beta.1"]);
    expect(newerRelease("1.0.0", r)).toEqual({ latest: "1.2.0", tag: "latest", behind: 2 });
  });

  it("offers nothing to a current install, or one ahead of the registry", () => {
    const r = registry({ latest: "0.9.0", alpha: "1.0.0-alpha.3" }, ["0.9.0", "1.0.0-alpha.3"]);
    expect(newerRelease("1.0.0-alpha.3", r)).toBeNull();
    expect(newerRelease("1.0.0-alpha.4", r)).toBeNull();
  });
});

describe("the upgrade command (VIEW-82)", () => {
  const has = (...paths: string[]) => (path: string) => paths.includes(path);

  it("follows the nearest lockfile above the plan, npm when there is none", () => {
    expect(upgradeCommand("/a/b", "alpha", has("/a/yarn.lock"))).toBe("yarn add --dev attraverso@alpha");
    expect(upgradeCommand("/a/b", "latest", has("/a/b/pnpm-lock.yaml", "/a/yarn.lock"))).toBe("pnpm add -D attraverso@latest");
    expect(upgradeCommand("/a/b", "latest", has("/a/b/package-lock.json", "/yarn.lock"))).toBe("npm install --save-dev attraverso@latest");
    expect(upgradeCommand(null, "latest", has())).toBe("npm install --save-dev attraverso@latest");
  });
});

describe("turning the check off (VIEW-82)", () => {
  it("is off by the env var, under CI, or by the plan's setting", () => {
    expect(updateCheckOff({ ATTRAVERSO_NO_UPDATE_CHECK: "1" }, undefined)).toBe(true);
    expect(updateCheckOff({ CI: "true" }, undefined)).toBe(true);
    expect(updateCheckOff({ CI: "false", ATTRAVERSO_NO_UPDATE_CHECK: "0" }, undefined)).toBe(false);
    expect(updateCheckOff({}, { updateCheck: false })).toBe(true);
    expect(updateCheckOff({}, { updateCheck: true })).toBe(false);
    expect(updateCheckOff({}, { nested: { depth: 1 } })).toBe(false);
    expect(updateCheckOff({}, undefined)).toBe(false);
  });
});

describe("asking npm (VIEW-82)", () => {
  const answer = (distTags: Record<string, string>, versions: string[]) =>
    new Response(JSON.stringify({ "dist-tags": distTags, versions: Object.fromEntries(versions.map((v) => [v, {}])) }));

  it("asks once a day, keeps the answer on disk for the next run, and stays quiet when off", async () => {
    const dir = mkdtempSync(join(tmpdir(), "apm-update-"));
    mkdirSync(join(dir, "node_modules"));
    const planPath = join(dir, "attraverso.yaml");
    writeFileSync(planPath, "format: 1\nprojects: []\n");
    let asked = 0;
    let time = 0;
    const fetchImpl = (async () => {
      asked++;
      return answer({ latest: "1.0.0" }, ["0.9.0", "1.0.0"]);
    }) as typeof fetch;
    const options = { planPath, installed: "0.9.0", env: {}, fetchImpl, now: () => time };

    const check = createUpdateCheck(options);
    expect(await check()).toEqual({ installed: "0.9.0", latest: "1.0.0", tag: "latest", behind: 1, command: "npm install --save-dev attraverso@latest" });
    await check();
    expect(asked).toBe(1);
    // A restarted server reads the answer kept on disk.
    expect(await createUpdateCheck(options)()).not.toBeNull();
    expect(asked).toBe(1);
    time += 25 * 60 * 60 * 1000;
    await check();
    expect(asked).toBe(2);

    expect(await createUpdateCheck({ ...options, env: { ATTRAVERSO_NO_UPDATE_CHECK: "1" } })()).toBeNull();
  });

  it("follows the plan's settings as the store holds them, asked on every request", async () => {
    let settings: { updateCheck?: boolean } | undefined = { updateCheck: false };
    let asked = 0;
    const check = createUpdateCheck({
      planPath: null,
      settings: () => settings,
      installed: "0.9.0",
      env: {},
      cacheFile: null,
      fetchImpl: (async () => {
        asked++;
        return answer({ latest: "1.0.0" }, ["0.9.0", "1.0.0"]);
      }) as typeof fetch,
    });
    expect(await check()).toBeNull();
    expect(asked).toBe(0);
    // A reload that dropped the setting turns it back on, with no restart.
    settings = undefined;
    expect(await check()).not.toBeNull();
    expect(asked).toBe(1);
  });

  it("says nothing when npm can't be reached, and waits an hour before asking again", async () => {
    let asked = 0;
    let time = 0;
    const check = createUpdateCheck({
      planPath: null,
      installed: "0.9.0",
      env: {},
      cacheFile: null,
      now: () => time,
      fetchImpl: (async () => {
        asked++;
        throw new Error("offline");
      }) as typeof fetch,
    });
    expect(await check()).toBeNull();
    time += 30 * 60 * 1000;
    await check();
    expect(asked).toBe(1);
    time += 31 * 60 * 1000;
    await check();
    expect(asked).toBe(2);
  });
});

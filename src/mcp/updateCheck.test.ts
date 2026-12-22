import { describe, expect, it } from "vitest";
import { createUpdateCheck, isNewer, updateCheckOff } from "./updateCheck";

describe("comparing versions (VIEW-82)", () => {
  it("is newer by major, minor and patch, numerically", () => {
    expect(isNewer("1.0.0", "0.9.0")).toBe(true);
    expect(isNewer("0.10.0", "0.9.0")).toBe(true);
    expect(isNewer("0.9.1", "0.9.0")).toBe(true);
    expect(isNewer("0.9.0", "0.9.0")).toBe(false);
    expect(isNewer("0.9.0", "0.10.0")).toBe(false);
  });

  it("puts a release above its own prereleases, and an install ahead of latest is never behind", () => {
    expect(isNewer("1.0.0", "1.0.0-alpha.4")).toBe(true);
    expect(isNewer("1.0.0-alpha.4", "1.0.0")).toBe(false);
    // Today's case: an alpha of 1.0 installed while latest is still 0.9.
    expect(isNewer("0.9.0", "1.0.0-alpha.4")).toBe(false);
    expect(isNewer("1.0.0-alpha.6", "1.0.0-alpha.4")).toBe(false);
  });

  it("never calls something unreadable newer", () => {
    expect(isNewer("next", "0.9.0")).toBe(false);
    expect(isNewer("1.0.0", "workspace")).toBe(false);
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
  const npm = (latest: string) => {
    const calls = { count: 0 };
    const fetchImpl = (async () => {
      calls.count++;
      return new Response(JSON.stringify({ latest, alpha: "9.9.9-alpha.1" }));
    }) as typeof fetch;
    return { calls, fetchImpl };
  };

  it("asks once a day, shares the answer, and stays quiet when current or off", async () => {
    let time = 0;
    const { calls, fetchImpl } = npm("1.0.0");
    const check = createUpdateCheck({ installed: "0.9.0", env: {}, fetchImpl, now: () => time });
    expect(await check()).toEqual({ installed: "0.9.0", latest: "1.0.0" });
    await check();
    expect(calls.count).toBe(1);
    time += 25 * 60 * 60 * 1000;
    await check();
    expect(calls.count).toBe(2);

    expect(await createUpdateCheck({ installed: "1.0.0", env: {}, fetchImpl })()).toBeNull();
    expect(await createUpdateCheck({ installed: "0.9.0", env: { ATTRAVERSO_NO_UPDATE_CHECK: "1" }, fetchImpl })()).toBeNull();
  });

  it("follows the plan's settings as the store holds them, asked on every request", async () => {
    let settings: { updateCheck?: boolean } | undefined = { updateCheck: false };
    const { calls, fetchImpl } = npm("1.0.0");
    const check = createUpdateCheck({ settings: () => settings, installed: "0.9.0", env: {}, fetchImpl });
    expect(await check()).toBeNull();
    expect(calls.count).toBe(0);
    // A reload that dropped the setting turns it back on, with no restart.
    settings = undefined;
    expect(await check()).not.toBeNull();
    expect(calls.count).toBe(1);
  });

  it("says nothing when npm can't be reached, and waits an hour before asking again", async () => {
    let asked = 0;
    let time = 0;
    const check = createUpdateCheck({
      installed: "0.9.0",
      env: {},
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

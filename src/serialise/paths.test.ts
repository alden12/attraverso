/**
 * What a plan file is called, and where its data folder is (`IMP-20`).
 */
import { describe, expect, it } from "vitest";
import { dataDirFor, isLegacyStore, isStoreFile } from "./paths";

describe("plan file names (IMP-20)", () => {
  it("recognises the new name and the legacy suffix (found, to be refused), and nothing else", () => {
    expect(isStoreFile("attraverso.yaml")).toBe(true);
    expect(isStoreFile("roadmap.apm.yaml")).toBe(true);
    // Discovery walks up a whole tree, so an ordinary YAML file must never read as a plan.
    expect(isStoreFile("docker-compose.yml")).toBe(false);
    expect(isStoreFile("config.yaml")).toBe(false);
  });

  it("gives every plan .attraverso/, an old name included, which only the upgrade reads (DIST-17)", () => {
    expect(dataDirFor("/repo/attraverso.yaml")).toBe("/repo/.attraverso");
    expect(dataDirFor("/repo/spanish.yaml")).toBe("/repo/.attraverso");
    expect(isLegacyStore("/repo/roadmap.apm.yaml")).toBe(true);
    expect(isLegacyStore("/repo/attraverso.yaml")).toBe(false);
  });
});

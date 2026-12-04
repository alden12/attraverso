import { describe, expect, it } from "vitest";
import { nestingOf } from "./nesting";

describe("which plan is nested in which (VIEW-63.2)", () => {
  it("puts a plan under the nearest plan above its folder", () => {
    expect(
      nestingOf([
        ["org", "/code/attraverso.yaml"],
        ["app", "/code/app/attraverso.yaml"],
        ["cloud", "/code/app/packages/cloud/attraverso.yaml"],
      ]),
    ).toEqual({ app: "org", cloud: "app" });
  });

  it("nests nothing in a folder that only shares a prefix, and leaves projects in one file as siblings", () => {
    expect(nestingOf([["app", "/code/app/attraverso.yaml"], ["app2", "/code/app2/attraverso.yaml"]])).toEqual({});
    expect(nestingOf([["a", "/code/attraverso.yaml"], ["b", "/code/attraverso.yaml"], ["c", "/code/c/attraverso.yaml"]])).toEqual({ c: "a" });
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod/mini";
import { readStored, readStoredText } from "./stored";
import { loadMemory, loadSizes } from "./positions";

describe("reading what the browser kept", () => {
  // The tests run in Node, which has no browser storage: a Map stands in for it.
  beforeEach(() => {
    const kept = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
      removeItem: (key: string) => void kept.delete(key),
      clear: () => kept.clear(),
    });
  });

  it("returns what fits the schema, and the fallback for what is missing, unparseable or the wrong shape", () => {
    const list = z.array(z.string());
    expect(readStored("k", list, [])).toEqual([]);
    localStorage.setItem("k", '["a","b"]');
    expect(readStored("k", list, [])).toEqual(["a", "b"]);
    localStorage.setItem("k", "not json");
    expect(readStored("k", list, ["fallback"])).toEqual(["fallback"]);
    localStorage.setItem("k", '["a", 2]');
    expect(readStored("k", list, [])).toEqual([]);
  });

  it("checks a plain-text preference", () => {
    const view = z.enum(["graph", "board"]);
    localStorage.setItem("view", "board");
    expect(readStoredText("view", view, "graph")).toBe("board");
    localStorage.setItem("view", "calendar-of-doom");
    expect(readStoredText("view", view, "graph")).toBe("graph");
    localStorage.removeItem("view");
    expect(readStoredText("view", view, "graph")).toBe("graph");
  });

  it("drops a layout memory that isn't places, rather than laying out from it", () => {
    localStorage.setItem("roadmap.layout.v1:apm", JSON.stringify({ "MCP-1": { x: 10, y: 20 } }));
    expect(loadMemory("apm")).toEqual({ "MCP-1": { x: 10, y: 20 } });
    localStorage.setItem("roadmap.layout.v1:apm", JSON.stringify({ "MCP-1": { x: "10" } }));
    expect(loadMemory("apm")).toEqual({});
    localStorage.setItem("roadmap.sizes.v2:apm", JSON.stringify({ "area:MCP": { width: 300 } }));
    expect(loadSizes("apm")).toEqual({});
  });
});

/** The install dialog's tool list (`BUNDLE_TOOLS`) names exactly what the server registers, so a tool added or removed
 *  without the manifest fails here rather than shipping a dialog that misdescribes what a user is granting. */
import { describe, expect, it } from "vitest";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { freshDb } from "../src/db/testing";
import { registerTools } from "../src/mcp/tools";
import { BUNDLE_TOOLS } from "./bundleTools";

describe("the .mcpb manifest's tools", () => {
  it("are the tools the server registers, no more and no fewer", async () => {
    const { db, ownerId } = await freshDb();
    const registered: string[] = [];
    const stub = { registerTool: (name: string) => registered.push(name) } as unknown as McpServer;
    registerTools(
      stub,
      db,
      { persist: async () => {}, refresh: async () => false, appendMeasurements: async () => {} },
      { open: async () => "", close: async () => {} },
      { ownerId },
    );
    expect(BUNDLE_TOOLS.map((tool) => tool.name).sort()).toEqual(registered.sort());
  });
});
